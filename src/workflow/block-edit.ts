import { convert } from '../convert.js';
import type { MediaItem } from '../convert.js';
import { isAnimatedFile } from './article.js';
import { comparable, splitBlocks, visiblePieces } from './blocks.js';
import type { ContentPiece } from './blocks.js';
import { WorkflowError } from './errors.js';
import { assertPlanCode, planCode } from './plan.js';
import type { Target } from './plan.js';
import { assertUnmodified, describeEdit, readPost, writePost } from './post.js';
import type { Post, WordpressEdit, WrittenPost } from './post.js';
import { ArticleState } from './state.js';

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
  code: string;
}

export interface BlockEditResult extends WrittenPost {
  target: string;
  /** Whether the other blocks are the same after WordPress saved the post. */
  otherBlocksUnchanged: boolean;
}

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
  const { plan, work } = await prepareBlockEdit(target, folder, edit);
  assertPlanCode(code, plan.code);
  const { state, post, pieces, index } = work;
  await assertUnmodified(target.client, post);
  const written = await writePost(target.client, post.id, { content: work.content });
  state.recordPost(written);
  // This write moved the time of the last change. Remember the edit, or the next upload would overwrite it.
  if (plan.wordpressEdit) state.wordpressEdit = plan.wordpressEdit.at;
  await state.save();

  const after = splitBlocks((await readPost(target.client, post.id)).content);
  const before = pieces.slice(0, index);
  const behind = pieces.slice(index + 1);
  const otherBlocksUnchanged =
    after.length >= pieces.length &&
    samePieces(before, after.slice(0, before.length)) &&
    samePieces(behind, after.slice(after.length - behind.length));
  return { target: target.name, ...written, otherBlocksUnchanged };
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
    throw new WorkflowError('block-request-invalid', `Unknown action "${String(action)}"; use replace or insert-after.`);
  }
  if ((edit.find === undefined) === (edit.block === undefined) || edit.find === '') {
    throw new WorkflowError('block-request-invalid', 'Say which block to change: either a text it contains, or its number.');
  }
  const state = await ArticleState.load(folder, target.name);
  if (state.postId === undefined) {
    throw new WorkflowError('post-missing', `The article has not been uploaded to "${target.name}" yet.`);
  }

  const media: Record<string, MediaItem> = {};
  for (const [file, { id, url }] of state.media) media[file] = { id, url, animated: await isAnimatedFile(folder, file) };
  const replacement = convert(edit.markdown, media, target.convert);
  if (!replacement) {
    throw new WorkflowError('block-request-invalid', 'The new content is empty; blocks are not deleted this way.');
  }

  const post = await readPost(target.client, state.postId);
  const pieces = splitBlocks(post.content);
  const visible = visiblePieces(pieces);
  const chosen = chooseBlock(visible, edit);
  const index = pieces.indexOf(chosen);
  const changed = action === 'replace' ? replacement : `${chosen.text}\n\n${replacement}`;
  const content = pieces.map((piece, i) => (i === index ? changed : piece.text)).join('');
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
      code: planCode({ target: target.name, url: target.client.url, post: post.id, modified: post.modified, content }),
    },
    work: { state, post, pieces, index, content },
  };
}

function chooseBlock(pieces: readonly ContentPiece[], { find, block }: BlockEdit): ContentPiece {
  if (find === undefined) {
    const piece = pieces[(block ?? 0) - 1];
    if (!piece) throw new WorkflowError('block-not-found', `The post has no block ${block}; it has ${pieces.length}.`);
    if (piece.name === undefined) {
      throw new WorkflowError('block-not-found', `Number ${block} is text without a block; change it in WordPress.`);
    }
    return piece;
  }
  const matches = pieces.filter((piece) => piece.name !== undefined && piece.text.includes(find));
  if (matches.length > 1) {
    const numbers = matches.map((piece) => pieces.indexOf(piece) + 1).join(', ');
    throw new WorkflowError('block-ambiguous', `Several blocks contain "${find}" (${numbers}); use a longer text or a block number.`);
  }
  if (!matches[0]) throw new WorkflowError('block-not-found', `No block contains "${find}".`);
  return matches[0];
}
