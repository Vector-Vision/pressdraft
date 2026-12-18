import type { WpClient } from '../wp/client.js';
import { WpError } from '../wp/errors.js';
import { decodeEntities } from '../wp/html.js';
import { WorkflowError } from './errors.js';

/** A post as stored in WordPress (raw values, not rendered). */
export interface Post {
  id: number;
  status: string;
  link: string;
  slug: string;
  /** `modified_gmt`; tells whether somebody changed the post. */
  modified: string;
  title: string;
  excerpt: string;
  content: string;
  categories: number[];
  tags: number[];
  featuredMedia: number;
  author: number;
  /** Term IDs of the Co-Authors Plus plugin; empty without it. */
  coauthors: number[];
}

/** Fields this tool may write. The only status it knows is `draft`. */
export interface PostData {
  title?: string;
  slug?: string;
  excerpt?: string;
  content?: string;
  status?: 'draft';
  categories?: number[];
  tags?: number[];
  featured_media?: number;
  author?: number;
  coauthors?: number[];
}

interface RawPost {
  id: number;
  status: string;
  link: string;
  slug: string;
  modified_gmt: string;
  title: { raw: string };
  excerpt: { raw: string };
  content: { raw: string };
  categories?: number[];
  tags?: number[];
  featured_media?: number;
  author?: number;
  coauthors?: number[];
}

const FIELDS = 'id,status,link,slug,modified_gmt,title,excerpt,content,categories,tags,featured_media,author,coauthors';

/** Posts readers may see, now or at a set time. They are never overwritten as a whole. */
export const isPublished = (status: string): boolean => ['publish', 'future', 'private'].includes(status);

/** Reads the post fresh from WordPress; refuses a deleted one and one in the trash. */
export async function readPost(client: WpClient, id: number): Promise<Post> {
  let raw: RawPost;
  try {
    raw = (await client.get<RawPost>(`/wp/v2/posts/${id}`, { context: 'edit', _fields: FIELDS })).data;
  } catch (error) {
    if (!(error instanceof WpError && error.wpCode === 'rest_post_invalid_id')) throw error;
    throw new WorkflowError(
      'post-missing',
      `Post ${id} does not exist at ${client.url} any more. If it was deleted on purpose, remove its wp_id from the state file of the article.`,
    );
  }
  if (raw.status === 'trash') {
    throw new WorkflowError(
      'post-trashed',
      `Post ${id} is in the trash. Restore it, or delete it for good and remove its wp_id from the state file.`,
    );
  }
  return {
    id: raw.id,
    status: raw.status,
    link: raw.link,
    slug: raw.slug,
    modified: raw.modified_gmt.slice(0, 19),
    title: raw.title.raw,
    excerpt: raw.excerpt.raw,
    content: raw.content.raw,
    categories: raw.categories ?? [],
    tags: raw.tags ?? [],
    featuredMedia: raw.featured_media ?? 0,
    author: raw.author ?? 0,
    coauthors: (raw.coauthors ?? []).filter(Boolean),
  };
}

/** All values as returned by WordPress. */
export interface WrittenPost {
  id: number;
  status: string;
  link: string;
  modified: string;
}

/** The only place that writes posts. */
export async function writePost(client: WpClient, id: number | undefined, data: PostData): Promise<WrittenPost> {
  assertDraftStatus(data.status);
  const route = id === undefined ? '/wp/v2/posts' : `/wp/v2/posts/${id}`;
  // Without a status WordPress creates a draft too, but the rule should not depend on a default.
  const body = id === undefined ? { ...data, status: 'draft' } : data;
  const { data: raw, status } = await client.post<RawPost | null>(route, body, {
    context: 'edit',
    _fields: 'id,status,link,modified_gmt',
  });
  if (typeof raw?.id !== 'number' || typeof raw.modified_gmt !== 'string') {
    throw new WpError('response-invalid', `POST ${route}: the answer does not describe a post.`, { status });
  }
  return { id: raw.id, status: raw.status, link: raw.link, modified: raw.modified_gmt.slice(0, 19) };
}

export function assertDraftStatus(status: unknown): void {
  if (status !== undefined && status !== 'draft') {
    throw new WorkflowError(
      'status-not-draft',
      `Refusing the status "${String(status)}": this tool writes drafts only. Publish the post yourself in WordPress.`,
    );
  }
}

/** Refuses to write when somebody changed the post since it was read. */
export async function assertUnmodified(client: WpClient, expected: Post): Promise<void> {
  const current = await readPost(client, expected.id);
  if (current.modified !== expected.modified || current.status !== expected.status) {
    throw new WorkflowError(
      'plan-changed',
      `Post ${expected.id} was changed in WordPress a moment ago (${current.modified}) and was not overwritten. Make a new plan.`,
    );
  }
}

/** An edit made in WordPress that the tool did not make. This is a normal state, not an error. */
export interface WordpressEdit {
  /** `modified_gmt` of the post. */
  at: string;
  /** Who saved the last revision; undefined when its time differs from the last change of the post. */
  by: string | undefined;
}

export async function describeEdit(client: WpClient, post: Post): Promise<WordpressEdit> {
  return { at: post.modified, by: await lastEditor(client, post) };
}

async function lastEditor(client: WpClient, post: Post): Promise<string | undefined> {
  try {
    const revisions = await client.get<{ author: number; modified_gmt: string }[]>(`/wp/v2/posts/${post.id}/revisions`, {
      per_page: 1,
      _fields: 'author,modified_gmt',
    });
    const last = revisions.data[0];
    // A change of e.g. categories makes no revision; its author would be a wrong answer.
    if (last?.modified_gmt.slice(0, 19) !== post.modified) return undefined;
    const user = await client.get<{ name: string }>(`/wp/v2/users/${last.author}`, { _fields: 'name' });
    return decodeEntities(user.data.name);
  } catch (error) {
    if (!(error instanceof WpError)) throw error;
    return undefined; // only informative
  }
}
