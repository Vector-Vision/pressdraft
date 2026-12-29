import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ConvertOptions, MediaItem } from '../convert.js';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import type { WpClient } from '../wp/client.js';
import { currentUser } from '../wp/connection.js';
import type { CurrentUser } from '../wp/connection.js';
import { WpError } from '../wp/errors.js';
import { decodeEntities } from '../wp/html.js';
import { early } from '../wp/parallel.js';
import { listAuthors, listCategories, listTags } from '../wp/taxonomies.js';
import type { Author, Term } from '../wp/taxonomies.js';
import { convertArticle, readArticle } from './article.js';
import type { Article, ArticleImage, KnownTerms } from './article.js';
import { compareBlocks, sameContent } from './blocks.js';
import type { BlockDifferences, StoredBlocks } from './blocks.js';
import { WorkflowError } from './errors.js';
import { assertDraftStatus, describeEdit, holdsSent, isPublished, readPost } from './post.js';
import type { Post, PostData, WordpressEdit } from './post.js';
import type { ArticleRules } from './rules.js';
import { ArticleState } from './state.js';
import type { PendingWrite } from './state.js';

/** A WordPress site and how articles are written to it. */
export interface Target {
  /** Name under which the state of articles is kept, e.g. `test` or `production`. */
  name: string;
  client: WpClient;
  /** Slug of the user who is to be the author; the signed-in user when missing. */
  author?: string;
  /** Who approves the plans, as plans should call them; "the user" when missing. */
  approver?: string;
  /** Media IDs of `featured_image: auto`, by the first category of the article. */
  featuredImages?: { byCategory?: Readonly<Record<string, number>>; fallback?: number };
  convert?: ConvertOptions;
  rules?: ArticleRules;
  /** Only for `checkArticle`, which takes a target as its options. Plans always ask the site. */
  known?: KnownTerms;
}

export interface PlanOptions {
  /** Allows tags that the site does not have yet; the plan lists them. */
  createTags?: boolean;
  /**
   * Replaces an edit made in WordPress by the article. It destroys somebody's work: offer it only when a person
   * asks for exactly that, never as a default. Published posts are protected even so.
   */
  overwrite?: boolean;
  /** Only drafts are possible; anything else is refused. */
  status?: 'draft';
  /**
   * Time (ms since 1970) after which an upload starts no write and is refused with `time-short`: for a client that ends
   * the server with its answer, so that a write is not cut off in the middle. Not part of the plan.
   */
  writeBy?: number;
}

/**
 * - `create`, `update`: the upload writes the post.
 * - `unchanged`: WordPress already has the article; the upload at most records the time of an edit.
 * - `edited-in-wordpress`: somebody edited the post in WordPress and that version counts. Nothing is uploaded.
 * - `published`: the post is published, scheduled or private. Only single blocks can be edited.
 */
export type PlanResult = 'create' | 'update' | 'unchanged' | 'edited-in-wordpress' | 'published';

export type Change =
  | 'title'
  | 'content'
  | 'slug'
  | 'excerpt'
  | 'status'
  | 'categories'
  | 'tags'
  | 'featured image'
  | 'author';

export interface PlanItem {
  action: 'use' | 'create' | 'update' | 'upload' | 'keep' | 'skip' | 'unchanged' | 'overwrite';
  subject: Message;
  detail?: Message;
}

export interface UploadPlan {
  target: string;
  url: string;
  approver: string | undefined;
  title: string;
  postId: number | undefined;
  postStatus: string | undefined;
  result: PlanResult;
  changes: Change[];
  /** Set when the post was edited in WordPress, also when the article contains the edit already. */
  wordpressEdit: WordpressEdit | undefined;
  /** Blocks that differ, for `edited-in-wordpress` and `published`. */
  differences: BlockDifferences;
  items: PlanItem[];
  warnings: Message[];
  /** Identifies exactly what the upload would write; empty when nothing may be uploaded. */
  code: string;
  /** WordPress has a post or images an interrupted upload made; the upload records them instead of making them again. */
  takenOver: boolean;
}

/** What the upload needs besides the plan. */
export interface PlanWork {
  article: Article;
  state: ArticleState;
  post: Post | undefined;
  data: PostData;
  media: Record<string, MediaItem>;
  uploads: ArticleImage[];
  /** The featured image, when it is among the uploads. */
  featuredUpload: string | undefined;
  tagIds: number[];
  newTags: string[];
  /** The post was made by an interrupted upload and is taken over. */
  adopted: boolean;
  /** Images an interrupted upload made, by their path in the article; they are taken over. */
  /** Images an interrupted upload made, with the texts WordPress has for them (empty: none). */
  takenMedia: Map<string, TakenMedia>;
}

/**
 * How long WordPress may still be finishing a write whose answer never came, e.g. because the server was ended in
 * the middle. Until then a plan that does not find what it made refuses to make it again.
 */
export const INTERRUPTED_WAIT_MS = 5 * 60_000;

export interface TakenMedia {
  id: number;
  url: string;
  alt: string;
  caption: string;
}

/** Tells what an upload of the article would do. Writes nothing, neither to WordPress nor to the disk. */
export async function planUpload(target: Target, folder: string, options: PlanOptions = {}): Promise<UploadPlan> {
  return (await preparePlan(target, folder, options)).plan;
}

export async function preparePlan(
  target: Target,
  folder: string,
  options: PlanOptions,
): Promise<{ plan: UploadPlan; work: PlanWork }> {
  assertDraftStatus(options.status);
  const { client } = target;
  const { article, warnings } = await readArticle(folder, {
    ...(target.convert && { convert: target.convert }),
    ...(target.rules && { rules: target.rules }),
  });
  const state = await ArticleState.load(folder, target.name);
  const items: PlanItem[] = [];
  const add = (action: PlanItem['action'], subject: Message, detail?: Message): void => {
    items.push({ action, subject, ...(detail && { detail }) });
  };

  // Reads that do not depend on each other start together, at most a few at a time (the client limits them). They are
  // awaited in the order of the plan, so the same error wins as when they ran one after another.
  const postRead = state.postId === undefined ? undefined : early(readPost(client, state.postId));
  const slugRead = state.postId === undefined && state.pendingPost === undefined ? early(assertSlugFree(client, article.slug)) : undefined;
  const categoriesRead = early(listCategories(client));
  const tagsRead = article.tags.length > 0 ? early(listTags(client)) : undefined;
  const people = { me: early(currentUser(client)), authors: early(listAuthors(client)) };
  const mediaReads = new Map<number, Promise<{ id: number; url: string } | undefined>>();
  const readMedia = (id: number): Promise<{ id: number; url: string } | undefined> => {
    let read = mediaReads.get(id);
    if (!read) mediaReads.set(id, (read = early(findMedia(client, id))));
    return read;
  };
  const storedImage = (image: ArticleImage): { id: number } | undefined =>
    [state.media.get(image.path), ...state.media.values()].find((item) => item?.sha256 === image.sha256);
  for (const image of [...article.images, ...(article.featuredImage.kind === 'file' ? [article.featuredImage.image] : [])]) {
    const stored = storedImage(image);
    if (stored) void readMedia(stored.id);
  }
  const featuredMedia = article.featuredImage.kind === 'media' ? article.featuredImage.id : article.featuredImage.kind === 'file' ? undefined : automaticImage(target, article);
  if (featuredMedia !== undefined) void readMedia(featuredMedia);

  let post = postRead === undefined ? undefined : await postRead;
  // An upload interrupted after WordPress made the post: that draft is taken over, never made again.
  const interrupted = post ? undefined : state.pendingPost;
  const adopted = interrupted !== undefined && (post = await findInterruptedPost(client, interrupted)) !== undefined;
  if (adopted && post && interrupted) add('use', message('item.post', { id: post.id, status: post.status }), message('detail.interrupted', { at: shortTime(interrupted.at) }));
  if (!post || !isPublished(post.status)) assertDraftStatus(article.status);
  if (!post) await (slugRead ?? assertSlugFree(client, article.slug));

  // --- categories, tags, author ---
  const categories = await categoriesRead;
  const categoryIds = new Set<number>();
  for (const name of article.categories) {
    const term = findTerm(categories, name, 'category');
    if (!term) throw new WorkflowError('category-missing', message('term.category-missing', { name }));
    categoryIds.add(term.id);
    add('use', message('item.category', { name: term.name }), message('detail.id', { id: term.id }));
  }
  const tags = tagsRead ? await tagsRead : [];
  const tagIds = new Set<number>();
  const newTags: string[] = [];
  const missingTags: string[] = [];
  for (const name of article.tags) {
    const term = findTerm(tags, name, 'tag');
    if (term) {
      tagIds.add(term.id);
      add('use', message('item.tag', { name: term.name }), message('detail.id', { id: term.id }));
    } else if (!options.createTags) {
      if (!missingTags.some((tag) => sameName(tag, name))) missingTags.push(name);
    } else if (!newTags.some((tag) => sameName(tag, name))) {
      newTags.push(name);
      add('create', message('item.tag', { name }));
    }
  }
  // All at once, so that one correction is enough.
  if (missingTags.length > 0) throw new WorkflowError('tag-missing', message('term.tag-missing', { names: missingTags.map((tag) => `"${tag}"`).join(', ') }));
  // Always a line: who the author is matters, also when it is the signed-in account.
  const author = await planAuthor(target, post, people);
  add(author.action, message('item.author', { name: author.name }), author.detail);
  if (author.warning) warnings.push(author.warning);

  // --- images: only new and changed files are uploaded ---
  const uploads: ArticleImage[] = [];
  const takenMedia = new Map<string, TakenMedia>();
  const resolveImage = async (image: ArticleImage): Promise<MediaItem | undefined> => {
    const known = state.media.get(image.path);
    const stored = storedImage(image);
    const current = stored && (await readMedia(stored.id));
    if (current) {
      add('unchanged', message('item.image', { file: image.path }), message('detail.id', { id: current.id }));
      return { ...current, animated: image.animated };
    }
    const pending = state.pendingMedia(image.path);
    const taken = takenMedia.get(image.path) ?? (pending && (await findInterruptedMedia(client, image, pending, state)));
    if (taken && pending) {
      if (!takenMedia.has(image.path)) {
        add('unchanged', message('item.image', { file: image.path }), message('detail.interrupted', { at: shortTime(pending.at) }));
        // The interrupted upload never sent the texts: texts WordPress has were written there, and they are kept.
        const kept = [...(image.alt && taken.alt && taken.alt !== image.alt ? ['alt'] : []), ...(image.caption && taken.caption && taken.caption !== image.caption ? ['caption'] : [])];
        if (kept.length > 0) warnings.push(message('plan.media-texts-kept', { file: image.path, id: taken.id, texts: kept.join(', ') }));
      }
      takenMedia.set(image.path, taken);
      return { id: taken.id, url: taken.url, animated: image.animated };
    }
    if (!uploads.some((upload) => upload.path === image.path)) {
      uploads.push(image);
      const reason = stored ? 'detail.image-gone' : known ? 'detail.image-changed' : 'detail.image-new';
      add('upload', message('item.image', { file: image.path }), message(reason));
    }
    return undefined;
  };
  const media: Record<string, MediaItem> = {};
  for (const image of article.images) {
    // A stand-in: the real ID and URL exist only after the upload.
    const standIn = { id: 0, url: `(after upload) ${image.path}`, animated: image.animated };
    media[image.path] = (await resolveImage(image)) ?? standIn;
  }

  // --- featured image; without one in the article, the image set in WordPress stays ---
  let featuredId: number | undefined;
  let featuredUpload: string | undefined;
  const featured = article.featuredImage;
  if (featured.kind === 'file') {
    const inBody = media[featured.image.path];
    featuredId = (inBody && inBody.id > 0 ? inBody : await resolveImage(featured.image))?.id;
    if (featuredId === undefined) featuredUpload = featured.image.path;
    const detail =
      featuredId === undefined
        ? message('detail.after-upload', { file: featured.image.path })
        : message('detail.id', { id: featuredId });
    add('use', message('item.featured'), detail);
  } else {
    const id = featured.kind === 'media' ? featured.id : automaticImage(target, article);
    if (id !== undefined && (await readMedia(id))) {
      featuredId = id;
      add('use', message('item.featured'), message('detail.id', { id }));
    } else if (id !== undefined) {
      warnings.push(message('plan.featured-missing', { id }));
    }
  }

  const data: PostData = {
    title: article.title,
    slug: article.slug,
    excerpt: article.excerpt,
    content: convertArticle(article, media, target.convert),
    categories: [...categoryIds],
    tags: [...tagIds],
    ...(featuredId === undefined ? {} : { featured_media: featuredId }),
    ...(author?.id === undefined ? {} : { author: author.id }),
    ...(author?.term === undefined ? {} : { coauthors: [author.term] }),
  };

  // --- compare with the post ---
  let result: PlanResult = 'create';
  let changes: Change[] = [];
  let edit: WordpressEdit | undefined;
  let differences: BlockDifferences = { items: [], omitted: 0 };
  if (!post) {
    data.status = 'draft';
    add('create', message('item.new-post'), message('detail.draft', { slug: article.slug }));
  } else {
    const published = isPublished(post.status);
    // E.g. `pending`. The status of a draft is not sent, so that it cannot undo a publication.
    if (!published && post.status !== 'draft') data.status = 'draft';
    changes = findChanges(post, data, state.storedBlocks, newTags.length > 0, featuredUpload !== undefined);
    // A post taken over from an interrupted upload is unedited only when WordPress has exactly what was sent.
    const edited = adopted ? !holdsSent(post, interrupted?.sent) : post.modified !== state.modified || state.wordpressEdit !== undefined;
    if (edited) edit = await describeEdit(client, post);
    if (published) result = 'published';
    else if (changes.length === 0) result = 'unchanged';
    else if (edit && !options.overwrite) result = 'edited-in-wordpress';
    else result = 'update';

    const subject = message('item.post', { id: post.id, status: post.status });
    const who = edit ? describeEditor(edit) : '';
    if (result === 'published') {
      add('keep', subject, message('detail.published'));
    } else if (result === 'edited-in-wordpress') {
      add('keep', subject, message('detail.edited', { edit: who }));
    } else if (result === 'unchanged') {
      add('unchanged', subject, edit && message('detail.taken-over', { edit: who }));
    } else {
      if (edit) add('overwrite', message('item.edit'), describeEditor(edit));
      add('update', subject);
    }
    if (changes.includes('content') && (result === 'published' || result === 'edited-in-wordpress')) {
      differences = compareBlocks(post.content, data.content ?? '', state.storedBlocks);
    }
  }

  const code =
    result === 'published' || result === 'edited-in-wordpress'
      ? ''
      : planCode({
          // The folder of the article belongs to the code: a plan of another project must not fit.
          folder: path.resolve(folder),
          target: target.name,
          url: client.url,
          post: post?.id ?? null,
          modified: post?.modified ?? null,
          data,
          newTags,
          uploads: uploads.map(({ path, sha256, alt, caption }) => [path, sha256, alt, caption]),
          featuredUpload: featuredUpload ?? null,
        });
  return {
    plan: {
      target: target.name,
      url: client.url,
      approver: target.approver,
      title: article.title,
      postId: post?.id,
      postStatus: post?.status,
      result,
      changes,
      wordpressEdit: edit,
      differences,
      items,
      warnings,
      code,
      takenOver: adopted || takenMedia.size > 0,
    },
    work: { article, state, post, data, media, uploads, featuredUpload, tagIds: [...tagIds], newTags, adopted, takenMedia },
  };
}

/** Time of a pending write for the user: UTC without fractions. */
const shortTime = (at: string): string => `${at.slice(0, 19).replace('T', ' ')} UTC`;

/** Refuses while WordPress may still be finishing an interrupted write; says when to try again. */
function assertSettled(pending: PendingWrite, what: Message): void {
  const until = Date.parse(pending.at) + INTERRUPTED_WAIT_MS;
  if (pending.settled !== true && Date.now() < until) {
    throw new WorkflowError('upload-running', message('upload.running', { at: shortTime(pending.at), what, after: shortTime(new Date(until).toISOString()) }));
  }
}

/** The draft an interrupted upload made, found by its slug; none when it made none. */
async function findInterruptedPost(client: WpClient, pending: PendingWrite): Promise<Post | undefined> {
  const slug = pending.slug ?? '';
  const what = message('upload.what-post', { slug });
  const { data } = await client.get<{ id: number }[]>('/wp/v2/posts', { slug, status: ['draft', 'pending'], context: 'edit', _fields: 'id' });
  const ids = data.map((item) => item.id);
  if (ids.length > 1) throw new WorkflowError('upload-interrupted', message('upload.found-several', { at: shortTime(pending.at), what, ids: ids.join(', ') }));
  const [id] = ids;
  if (id !== undefined) return readPost(client, id);
  assertSettled(pending, what);
  return undefined;
}

/**
 * The image an interrupted upload made: an image of the media library named after the file (WordPress may add -1),
 * uploaded since shortly before the upload, of the same size where WordPress tells it, and not used by the article
 * for another file.
 */
async function findInterruptedMedia(client: WpClient, image: ArticleImage, pending: PendingWrite, state: ArticleState): Promise<TakenMedia | undefined> {
  const stem = (pending.filename ?? image.filename).replace(/\.[^.]*$/, '');
  const what = message('upload.what-media', { file: image.path });
  type Found = { id: number; source_url: string; date_gmt?: string; title?: { raw?: string; rendered?: string }; media_details?: { filesize?: number }; alt_text?: string; caption?: { raw?: string } };
  const { data } = await client.get<Found[]>('/wp/v2/media', {
    search: stem,
    media_type: 'image',
    context: 'edit',
    per_page: 20,
    _fields: 'id,source_url,date_gmt,title,media_details,alt_text,caption',
  });
  const since = Date.parse(pending.at) - 60 * 60_000; // the clocks of the site and of this computer may differ
  const name = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:-\\d+)?$`, 'i');
  const used = new Set([...state.media.values()].map((item) => item.id));
  const found = data.filter((item) => {
    const title = decodeEntities(item.title?.raw ?? item.title?.rendered ?? '');
    const date = item.date_gmt ? Date.parse(`${item.date_gmt.slice(0, 19)}Z`) : Number.NaN;
    const size = item.media_details?.filesize;
    return name.test(title) && !(date < since) && (size === undefined || size === image.data.length) && !used.has(item.id);
  });
  if (found.length > 1) throw new WorkflowError('upload-interrupted', message('upload.found-several', { at: shortTime(pending.at), what, ids: found.map((item) => item.id).join(', ') }));
  const [item] = found;
  if (item) return { id: item.id, url: item.source_url, alt: (item.alt_text ?? '').trim(), caption: (item.caption?.raw ?? '').trim() };
  assertSettled(pending, what);
  return undefined;
}

export const describeEditor = ({ at, by }: WordpressEdit): Message =>
  by ? message('detail.edit', { at, by }) : message('detail.edit-time', { at });

/** Short fingerprint of what would be written. The caller fixes the order of the keys. */
export function planCode(content: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16).toUpperCase();
}

const PLAN_CODE = /^[0-9A-F]{16}$/;

/**
 * The code a person approved, checked for its form before anything is read from the site: a code plan_upload never
 * gives is refused at once. Spaces around it and lower case do not count.
 */
export function approvedCode(given: string): string {
  const code = given.trim().toUpperCase();
  if (!code) throw new WorkflowError('plan-code-missing', message('plan.code-missing'));
  if (!PLAN_CODE.test(code)) {
    const shown = given.trim().length > 40 ? `${given.trim().slice(0, 40)}…` : given.trim();
    throw new WorkflowError('plan-code-invalid', message('plan.code-invalid', { given: shown }));
  }
  return code;
}

/** Compares the code a person approved with the current plan. The current code is never told: it needs a new approval. */
export function assertPlanCode(given: string, current: string): void {
  if (approvedCode(given) !== current) throw new WorkflowError('plan-changed', message('plan.code-differs'));
}

function findChanges(
  post: Post,
  data: PostData,
  stored: StoredBlocks,
  hasNewTags: boolean,
  hasNewFeaturedImage: boolean,
): Change[] {
  const sameText = (a: string, b = ''): boolean => decodeEntities(a).trim() === decodeEntities(b).trim();
  const differs: Record<Change, boolean> = {
    title: !sameText(post.title, data.title),
    content: !sameContent(post.content, data.content ?? '', stored),
    slug: post.slug !== data.slug,
    excerpt: !sameText(post.excerpt, data.excerpt),
    status: data.status !== undefined,
    categories: !sameSet(post.categories, data.categories ?? []),
    tags: hasNewTags || !sameSet(post.tags, data.tags ?? []),
    'featured image': hasNewFeaturedImage || (data.featured_media ?? post.featuredMedia) !== post.featuredMedia,
    author:
      (data.author ?? post.author) !== post.author ||
      (data.coauthors !== undefined && data.coauthors.join() !== post.coauthors.join()),
  };
  return (Object.keys(differs) as Change[]).filter((change) => differs[change]);
}

const sameSet = (a: number[], b: number[]): boolean => new Set(a).size === new Set(b).size && a.every((id) => b.includes(id));
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** By name, ignoring case, or else by slug. */
function findTerm<T extends Term>(terms: readonly T[], name: string, kind: 'category' | 'tag'): T | undefined {
  const matches = terms.filter((term) => sameName(term.name, name));
  if (matches.length > 1) {
    const slugs = matches.map((term) => term.slug);
    throw new WorkflowError('term-ambiguous', message(`term.${kind}-ambiguous`, { name, slugs }));
  }
  return matches[0] ?? terms.find((term) => term.slug === name);
}

async function findMedia(client: WpClient, id: number): Promise<{ id: number; url: string } | undefined> {
  try {
    // The default context: authors may read images of others, e.g. a category logo, only this way.
    const { data } = await client.get<{ id: number; source_url: string }>(`/wp/v2/media/${id}`, { _fields: 'id,source_url' });
    return { id: data.id, url: data.source_url };
  } catch (error) {
    if (error instanceof WpError && error.wpCode === 'rest_post_invalid_id') return undefined;
    throw error;
  }
}

function automaticImage(target: Target, article: Article): number | undefined {
  const { byCategory = {}, fallback } = target.featuredImages ?? {};
  const category = Object.keys(byCategory).find((name) => sameName(name, article.categories[0] ?? ''));
  return category === undefined ? fallback : byCategory[category];
}

interface PlannedAuthor {
  /** Who the author of the post will be. */
  name: string;
  action: PlanItem['action'];
  detail: Message;
  warning?: Message;
  /** Set only when the upload sends another user as the author. */
  id?: number;
  /** Term of the Co-Authors Plus plugin, which otherwise overrides the author of the post. */
  term?: number;
}

/**
 * Who the author of the post will be, and whether the upload changes it. Only another user than the signed-in one is
 * sent; without that, a new post is by the signed-in user and an existing one keeps its author.
 */
async function planAuthor(
  { client, author: slug }: Target,
  post: Post | undefined,
  reads: { me: Promise<CurrentUser>; authors: Promise<Author[]> },
): Promise<PlannedAuthor> {
  const me = await reads.me;
  const myName = decodeEntities(me.name);
  const all = (): Promise<Author[]> => reads.authors;
  const nameOf = async (id: number): Promise<string> =>
    id === me.id ? myName : ((await all()).find((user) => user.id === id)?.name ?? userNumber(id));
  const wanted = slug && slug !== me.slug ? (await all()).find((user) => user.slug === slug) : undefined;
  if (slug && slug !== me.slug && !wanted) throw new WorkflowError('author-missing', message('term.author-missing', { slug }));

  if (!wanted) {
    // Nothing is sent: the signed-in user for a new post, the author it has for an existing one.
    const detail = message(slug ? 'detail.author-self' : 'detail.author-default');
    if (!post) {
      // Nobody chose: the draft goes to the account of the tool, often a service account. Choosing it ends this.
      const others = !slug && me.capabilities?.['edit_others_posts'] === true && (await all()).some((user) => user.id !== me.id);
      return { name: myName, action: 'use', detail, ...(others && { warning: message('plan.author-undecided', { name: myName, slug: me.slug }) }) };
    }
    if (post.author === me.id) return { name: myName, action: 'unchanged', detail };
    return { name: await nameOf(post.author), action: 'keep', detail: message('detail.author-kept') };
  }
  if (me.capabilities?.['edit_others_posts'] !== true) {
    const detail = message('detail.author-role');
    if (!post) return { name: wanted.name, action: 'skip', detail, warning: message('plan.author-skipped', { name: wanted.name }) };
    const now = await nameOf(post.author);
    return { name: wanted.name, action: 'skip', detail, warning: message('plan.author-skipped-update', { name: wanted.name, now }) };
  }
  const term = await findCoauthorTerm(client, wanted.slug);
  const { id, name } = wanted;
  const detail = term === undefined ? message('detail.user', { id }) : message('detail.user-coauthor', { id, term });
  const sameTerm = term === undefined || post?.coauthors.join() === String(term);
  if (!post) return { name, id, term, action: 'use', detail };
  if (post.author === id && sameTerm) return { name, id, term, action: 'unchanged', detail };
  const old = await nameOf(post.author);
  return { name, id, term, action: 'update', detail: message('detail.author-change', { detail, old }) };
}

const userNumber = (id: number): string => `#${id}`;

async function findCoauthorTerm(client: WpClient, slug: string): Promise<number | undefined> {
  try {
    const { data } = await client.get<{ id: number }[]>('/wp/v2/coauthors', { slug: `cap-${slug}`, _fields: 'id' });
    return data[0]?.id;
  } catch (error) {
    if (error instanceof WpError && error.wpCode === 'rest_no_route') return undefined; // without the plugin
    throw error;
  }
}

/** A post with this slug may come from an upload whose answer got lost; a second one must not follow. */
async function assertSlugFree(client: WpClient, slug: string): Promise<void> {
  const { data } = await client.get<{ id: number; status: string }[]>('/wp/v2/posts', {
    slug,
    status: ['publish', 'future', 'draft', 'pending', 'private'],
    _fields: 'id,status',
  });
  const other = data[0];
  if (other) {
    throw new WorkflowError('slug-taken', message('post.slug-taken', { id: other.id, status: other.status, slug }));
  }
}
