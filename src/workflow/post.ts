import { message } from '../messages/message.js';
import type { WpClient } from '../wp/client.js';
import { WpError } from '../wp/errors.js';
import { createHash } from 'node:crypto';
import { decodeEntities } from '../wp/html.js';
import { comparable } from './blocks.js';
import { WorkflowError } from './errors.js';
import type { SentFingerprint } from './state.js';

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

/** Fields of a new post that the fingerprint covers; others (the slug, the status) are checked elsewhere. */
const FINGERPRINT_FIELDS = ['title', 'excerpt', 'content', 'categories', 'tags', 'featured_media', 'author'] as const;
type FingerprintField = (typeof FINGERPRINT_FIELDS)[number];

/** Values as both sides are compared: texts without entities and outer spaces, the content without notation, sets sorted. */
function normalized(field: FingerprintField, value: unknown): unknown {
  if (field === 'content') return comparable(String(value ?? '')).trim();
  if (field === 'title' || field === 'excerpt') return decodeEntities(String(value ?? '')).trim();
  if (field === 'categories' || field === 'tags') return [...new Set((value as number[] | undefined) ?? [])].sort((a, b) => a - b);
  return value ?? 0;
}

const hashOf = (fields: readonly FingerprintField[], value: (field: FingerprintField) => unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(fields.map((field) => [field, normalized(field, value(field))])))
    .digest('hex');

/** A fingerprint of what is sent to create a post: kept while the answer is outstanding. */
export function sentFingerprint(data: PostData): SentFingerprint {
  const fields = FINGERPRINT_FIELDS.filter((field) => data[field] !== undefined);
  return { fields, hash: hashOf(fields, (field) => data[field]) };
}

/**
 * Whether WordPress has exactly what was sent. Anything else, or no fingerprint, counts as an edit: the time of a draft
 * cannot tell (WordPress moves the date of a draft with every save), and an edit must never be overwritten.
 */
export function holdsSent(post: Post, sent: SentFingerprint | undefined): boolean {
  if (!sent) return false;
  const fields = FINGERPRINT_FIELDS.filter((field) => sent.fields.includes(field));
  if (fields.length !== sent.fields.length) return false;
  const value: Record<FingerprintField, unknown> = {
    title: post.title,
    excerpt: post.excerpt,
    content: post.content,
    categories: post.categories,
    tags: post.tags,
    featured_media: post.featuredMedia,
    author: post.author,
  };
  return hashOf(fields, (field) => value[field]) === sent.hash;
}

/** Posts readers may see, now or at a set time. They are never overwritten as a whole. */
export const isPublished = (status: string): boolean => ['publish', 'future', 'private'].includes(status);

/** Reads the post fresh from WordPress; refuses a deleted one and one in the trash. */
export async function readPost(client: WpClient, id: number): Promise<Post> {
  let raw: RawPost;
  try {
    raw = (await client.get<RawPost>(`/wp/v2/posts/${id}`, { context: 'edit', _fields: FIELDS })).data;
  } catch (error) {
    if (!(error instanceof WpError && error.wpCode === 'rest_post_invalid_id')) throw error;
    throw new WorkflowError('post-missing', message('post.missing', { id, url: client.url }));
  }
  if (raw.status === 'trash') {
    throw new WorkflowError('post-trashed', message('post.trashed', { id }));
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

/** The only place that writes posts. `content` is what WordPress stored, which can differ from what it was sent. */
export async function writePost(
  client: WpClient,
  id: number | undefined,
  data: PostData,
): Promise<{ post: WrittenPost; content: string }> {
  assertDraftStatus(data.status);
  const route = id === undefined ? '/wp/v2/posts' : `/wp/v2/posts/${id}`;
  // Without a status WordPress creates a draft too, but the rule should not depend on a default.
  const body = id === undefined ? { ...data, status: 'draft' } : data;
  const { data: raw, status } = await client.post<RawPost | null>(route, body, {
    context: 'edit',
    _fields: 'id,status,link,modified_gmt,content',
  });
  if (typeof raw?.id !== 'number' || typeof raw.modified_gmt !== 'string' || typeof raw.content?.raw !== 'string') {
    throw new WpError('response-invalid', message('wp.not-post', { request: `POST ${route}` }), { status });
  }
  const post = { id: raw.id, status: raw.status, link: raw.link, modified: raw.modified_gmt.slice(0, 19) };
  return { post, content: raw.content.raw };
}

export function assertDraftStatus(status: unknown): void {
  if (status !== undefined && status !== 'draft') {
    throw new WorkflowError('status-not-draft', message('post.status', { status: String(status) }));
  }
}

/** Refuses to write when somebody changed the post since it was read. */
export async function assertUnmodified(client: WpClient, expected: Post): Promise<void> {
  const current = await readPost(client, expected.id);
  if (current.modified !== expected.modified || current.status !== expected.status) {
    throw new WorkflowError('plan-changed', message('post.changed-now', { id: expected.id, at: current.modified }));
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
