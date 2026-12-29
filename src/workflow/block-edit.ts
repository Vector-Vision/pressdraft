import path from 'node:path';
import { convert } from '../convert.js';
import type { MediaItem } from '../convert.js';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { defaultAnonymizationRules, scanText } from './anonymization.js';
import { currentUser } from '../wp/connection.js';
import { isAnimatedFile } from './article.js';
import { comparable, splitBlocks, visiblePieces } from './blocks.js';
import type { BlockDifferences, ContentPiece } from './blocks.js';
import { WorkflowError } from './errors.js';
import { approvedCode, assertPlanCode, planCode } from './plan.js';
import type { Target } from './plan.js';
import { assertUnmodified, describeEdit, readPost, writePost } from './post.js';
import type { Post, WordpressEdit, WrittenPost } from './post.js';
import { ArticleState } from './state.js';
import { compareStored } from './upload.js';

export interface BlockEdit {
  /** Text or markup that exactly one top-level block contains. Give either this or `block`. */
  find?: string;
  /** Number of the top-level block from 1, as in the differences of an upload plan. */
  block?: number;
  /** The new content. Its images must have been uploaded with the article. */
  markdown: string;
  /** `replace` by default. */
  action?: 'replace' | 'insert-after';
}

export interface BlockEditPlan {
  target: string;
  postId: number;
  postStatus: string;
  title: string;
  block: { number: number; count: number; type: string };
  action: 'replace' | 'insert-after';
  original: string;
  replacement: string;
  /** Set when the post was edited in WordPress. The edit stays: only the chosen block changes. */
  wordpressEdit: WordpressEdit | undefined;
  /** Possible private data in the new content, and containers that were replaced. */
  warnings: Message[];
  approver: string | undefined;
  code: string;
}

export interface BlockEditResult extends WrittenPost {
  target: string;
  /** Whether the other blocks are the same after WordPress saved the post. */
  otherBlocksUnchanged: boolean;
  /** Blocks that WordPress stored differently from what it was sent. */
  storedDifferently: BlockDifferences;
}

/** Elements that WordPress removes for users without the right to unfiltered HTML. */
const FILTERED = /<(?:script|iframe|style|form|input|select|svg|noscript|embed)\b/i;

interface BlockEditWork {
  state: ArticleState;
  post: Post;
  pieces: ContentPiece[];
  /** Index in `pieces`. */
  index: number;
  content: string;
}

/**
 * Plans the change of one top-level block, the only way to change a published post. It starts from the current content
 * in WordPress, so edits made there stay. Writes nothing.
 */
export async function planBlockEdit(target: Target, folder: string, edit: BlockEdit): Promise<BlockEditPlan> {
  return (await prepareBlockEdit(target, folder, edit)).plan;
}

/** Writes the change when the plan is still the one whose `code` a person approved. */
export async function applyBlockEdit(
  target: Target,
  folder: string,
  edit: BlockEdit,
  code: string,
): Promise<BlockEditResult> {
  // A code of the wrong form is refused before the site is asked; a missing one after the plan, which says more.
  const approved = code.trim() === '' ? '' : approvedCode(code);
  const { plan, work } = await prepareBlockEdit(target, folder, edit);
  assertPlanCode(approved, plan.code);
  const { state, post, pieces, index } = work;
  await assertUnmodified(target.client, post);
  const { post: written, content } = await writePost(target.client, post.id, { content: work.content });
  state.recordPost(written);
  const stored = compareStored(work.content, content);
  state.storedBlocks = new Map([...state.storedBlocks, ...stored.blocks]);
  // This write moved the time of the last change. Remember the edit, or the next upload would overwrite it.
  if (plan.wordpressEdit) state.wordpressEdit = plan.wordpressEdit.at;
  await state.save();

  const otherBlocksUnchanged = othersUnchanged(pieces, index, content);
  return { target: target.name, ...written, otherBlocksUnchanged, storedDifferently: stored.differences };
}

function othersUnchanged(pieces: ContentPiece[], index: number, content: string): boolean {
  let after: ContentPiece[];
  try {
    after = splitBlocks(content);
  } catch (error) {
    if (!(error instanceof WorkflowError)) throw error;
    return false;
  }
  const before = pieces.slice(0, index);
  const behind = pieces.slice(index + 1);
  return (
    after.length >= pieces.length &&
    samePieces(before, after.slice(0, before.length)) &&
    samePieces(behind, after.slice(after.length - behind.length))
  );
}

const samePieces = (a: ContentPiece[], b: ContentPiece[]): boolean =>
  a.length === b.length && a.every((piece, i) => comparable(piece.text) === comparable(b[i]?.text ?? ''));

async function prepareBlockEdit(
  target: Target,
  folder: string,
  edit: BlockEdit,
): Promise<{ plan: BlockEditPlan; work: BlockEditWork }> {
  const { action = 'replace' } = edit;
  if (action !== 'replace' && action !== 'insert-after') {
    throw new WorkflowError('block-request-invalid', message('block.action', { action: String(action) }));
  }
  if ((edit.find === undefined) === (edit.block === undefined) || edit.find === '') {
    throw new WorkflowError('block-request-invalid', message('block.choose'));
  }
  const state = await ArticleState.load(folder, target.name);
  if (state.postId === undefined) {
    throw new WorkflowError('post-missing', message('block.not-uploaded', { target: target.name }));
  }

  const media: Record<string, MediaItem> = {};
  for (const [file, { id, url }] of state.media) media[file] = { id, url, animated: await isAnimatedFile(folder, file) };
  const warnings: Message[] = [];
  const onFallback = (note: Message): void => {
    warnings.push(note);
  };
  const replacement = convert(edit.markdown, media, { ...target.convert, onFallback });
  const problems: Message[] = [];
  const file = message('block.new-content');
  for (const { line, rule } of scanText(edit.markdown, target.rules?.anonymization ?? defaultAnonymizationRules(), '')) {
    if (typeof rule === 'number') problems.push(message('anonymization.found-value', { file, line, number: rule }));
    else warnings.push(message('anonymization.found-pattern', { file, line, kind: rule }));
  }
  if (problems.length > 0) throw new WorkflowError('article-invalid', message('block.private', { problems: { lines: problems } }));
  if (!replacement) {
    throw new WorkflowError('block-request-invalid', message('block.empty'));
  }

  const post = await readPost(target.client, state.postId);
  const pieces = splitBlocks(post.content);
  const visible = visiblePieces(pieces);
  const chosen = chooseBlock(visible, edit);
  const index = pieces.indexOf(chosen);
  const changed = action === 'replace' ? replacement : `${chosen.text}\n\n${replacement}`;
  const content = pieces.map((piece, i) => (i === index ? changed : piece.text)).join('');
  // The whole post is saved, so the filter also goes over the blocks that do not change.
  const endangered = visible.filter((piece) => piece !== chosen && FILTERED.test(piece.text));
  if (endangered.length > 0 && (await currentUser(target.client)).capabilities?.['unfiltered_html'] !== true) {
    const numbers = endangered.map((piece) => String(visible.indexOf(piece) + 1));
    warnings.push(message('block.filtered-others', { numbers }));
  }
  const edited = post.modified !== state.modified || state.wordpressEdit !== undefined;
  return {
    plan: {
      target: target.name,
      postId: post.id,
      postStatus: post.status,
      title: post.title,
      block: { number: visible.indexOf(chosen) + 1, count: visible.length, type: chosen.name ?? '' },
      action,
      original: chosen.text,
      replacement,
      wordpressEdit: edited ? await describeEdit(target.client, post) : undefined,
      warnings,
      approver: target.approver,
      // The folder of the article belongs to the code: a plan of another project must not fit.
      code: planCode({ folder: path.resolve(folder), target: target.name, url: target.client.url, post: post.id, modified: post.modified, content }),
    },
    work: { state, post, pieces, index, content },
  };
}

function chooseBlock(pieces: readonly ContentPiece[], { find, block }: BlockEdit): ContentPiece {
  if (find === undefined) {
    const number = block ?? 0;
    const piece = pieces[number - 1];
    if (!piece) throw new WorkflowError('block-not-found', message('block.no-number', { number, count: pieces.length }));
    if (piece.name === undefined) {
      throw new WorkflowError('block-not-found', message('block.not-block', { number }));
    }
    return piece;
  }
  const matches = pieces.filter((piece) => piece.name !== undefined && piece.text.includes(find));
  if (matches.length > 1) {
    const numbers = matches.map((piece) => String(pieces.indexOf(piece) + 1));
    throw new WorkflowError('block-ambiguous', message('block.several', { text: find, numbers }));
  }
  if (!matches[0]) throw new WorkflowError('block-not-found', message('block.none', { text: find }));
  return matches[0];
}
