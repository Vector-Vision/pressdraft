import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ConvertOptions, MediaItem } from '../convert.js';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import type { WpClient } from '../wp/client.js';
import { currentUser } from '../wp/connection.js';
import { WpError } from '../wp/errors.js';
import { decodeEntities } from '../wp/html.js';
import { listAuthors, listCategories, listTags } from '../wp/taxonomies.js';
import type { Author, Term } from '../wp/taxonomies.js';
import { convertArticle, readArticle } from './article.js';
import type { Article, ArticleImage, KnownTerms } from './article.js';
import { compareBlocks, sameContent } from './blocks.js';
import type { BlockDifferences, StoredBlocks } from './blocks.js';
import { WorkflowError } from './errors.js';
import { assertDraftStatus, describeEdit, isPublished, readPost } from './post.js';
import type { Post, PostData, WordpressEdit } from './post.js';
import type { ArticleRules } from './rules.js';
import { ArticleState } from './state.js';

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

  const post = state.postId === undefined ? undefined : await readPost(client, state.postId);
  if (!post || !isPublished(post.status)) assertDraftStatus(article.status);
  if (!post) await assertSlugFree(client, article.slug);

  // --- categories, tags, author ---
  const categories = await listCategories(client);
  const categoryIds = new Set<number>();
  for (const name of article.categories) {
    const term = findTerm(categories, name, 'category');
    if (!term) throw new WorkflowError('category-missing', message('term.category-missing', { name }));
    categoryIds.add(term.id);
    add('use', message('item.category', { name: term.name }), message('detail.id', { id: term.id }));
  }
  const tags = article.tags.length > 0 ? await listTags(client) : [];
  const tagIds = new Set<number>();
  const newTags: string[] = [];
  for (const name of article.tags) {
    const term = findTerm(tags, name, 'tag');
    if (term) {
      tagIds.add(term.id);
      add('use', message('item.tag', { name: term.name }), message('detail.id', { id: term.id }));
    } else if (!options.createTags) {
      throw new WorkflowError('tag-missing', message('term.tag-missing', { name }));
    } else if (!newTags.some((tag) => sameName(tag, name))) {
      newTags.push(name);
      add('create', message('item.tag', { name }));
    }
  }
  // Always a line: who the author is matters, also when it is the signed-in account.
  const author = await planAuthor(target, post);
  add(author.action, message('item.author', { name: author.name }), author.detail);
  if (author.warning) warnings.push(author.warning);

  // --- images: only new and changed files are uploaded ---
  const uploads: ArticleImage[] = [];
  const resolveImage = async (image: ArticleImage): Promise<MediaItem | undefined> => {
    const known = state.media.get(image.path);
    const stored = [known, ...state.media.values()].find((item) => item?.sha256 === image.sha256);
    const current = stored && (await findMedia(client, stored.id));
    if (current) {
      add('unchanged', message('item.image', { file: image.path }), message('detail.id', { id: current.id }));
      return { ...current, animated: image.animated };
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
    if (id !== undefined && (await findMedia(client, id))) {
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
    if (post.modified !== state.modified || state.wordpressEdit !== undefined) edit = await describeEdit(client, post);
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
    },
    work: { article, state, post, data, media, uploads, featuredUpload, tagIds: [...tagIds], newTags },
  };
}

export const describeEditor = ({ at, by }: WordpressEdit): Message =>
  by ? message('detail.edit', { at, by }) : message('detail.edit-time', { at });

/** Short fingerprint of what would be written. The caller fixes the order of the keys. */
export function planCode(content: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16).toUpperCase();
}

/** Compares the code a person approved with the current plan. */
export function assertPlanCode(given: string, current: string): void {
  if (!given) {
    throw new WorkflowError('plan-code-missing', message('plan.code-missing'));
  }
  if (given !== current) {
    throw new WorkflowError('plan-changed', message('plan.code-differs', { given, current }));
  }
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
async function planAuthor({ client, author: slug }: Target, post: Post | undefined): Promise<PlannedAuthor> {
  const me = await currentUser(client);
  const myName = decodeEntities(me.name);
  let authors: Author[] | undefined;
  const all = async (): Promise<Author[]> => (authors ??= await listAuthors(client));
  const nameOf = async (id: number): Promise<string> =>
    id === me.id ? myName : ((await all()).find((user) => user.id === id)?.name ?? userNumber(id));
  const wanted = slug && slug !== me.slug ? (await all()).find((user) => user.slug === slug) : undefined;
  if (slug && slug !== me.slug && !wanted) throw new WorkflowError('author-missing', message('term.author-missing', { slug }));

  if (!wanted) {
    // Nothing is sent: the signed-in user for a new post, the author it has for an existing one.
    const detail = message(slug ? 'detail.author-self' : 'detail.author-default');
    if (!post) return { name: myName, action: 'use', detail };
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
