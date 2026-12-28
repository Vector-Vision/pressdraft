import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import type { StoredBlocks } from './blocks.js';
import { WorkflowError } from './errors.js';
import { missingFile } from './files.js';

/** An uploaded image, exactly as WordPress returned it. */
export interface StoredMedia {
  sha256: string;
  id: number;
  url: string;
}

type Json = Record<string, unknown>;

/**
 * A write to WordPress that was sent, but whose answer is not recorded yet: the process may have ended in between,
 * e.g. when a client ends the server after an answer. The next plan looks for what it made instead of making it
 * again: a post by its slug, an image by its file name.
 */
export interface PendingWrite {
  kind: 'post' | 'media';
  /** When it was sent, ISO 8601 in UTC. */
  at: string;
  /** The slug of the post. */
  slug?: string;
  /** The image: its path in the article and its file name on the site. */
  path?: string;
  filename?: string;
  /** WordPress answered, with an error: it is not writing any more, but it may have made the post or image first. */
  settled?: boolean;
  /**
   * The post: a fingerprint of what was sent (sentFingerprint). A draft taken over counts as unedited only when
   * WordPress has exactly this.
   */
  sent?: SentFingerprint;
}

/** Which fields of the post were sent, and a hash of their values. */
export interface SentFingerprint {
  fields: string[];
  hash: string;
}

/**
 * File names and the two field names that differ. The second one is the older Czech format. It stays in use for
 * articles that have it, or whose text is in `clanek.md`, so that older tools can keep working with them.
 */
const FORMATS = [
  { file: 'pressdraft.json', article: 'article.md', uploaded: 'uploaded', wordpressEdit: 'wordpress_edit' },
  { file: 'publikace.json', article: 'clanek.md', uploaded: 'nahrano', wordpressEdit: 'korektura' },
] as const;
type Format = (typeof FORMATS)[number];

/** What the tool remembers about an article on one target: the post and its uploaded images. */
export class ArticleState {
  private constructor(
    private readonly folder: string,
    private readonly format: Format,
    private readonly root: Json,
    private readonly entry: Json,
    /** Uploaded images by their path in the article. */
    readonly media: Map<string, StoredMedia>,
  ) {}

  static async load(folder: string, target: string): Promise<ArticleState> {
    if (!/^[A-Za-z0-9][\w-]*$/.test(target)) throw new WorkflowError('state-invalid', message('state.target-invalid', { target }));
    const found: { format: Format; text: string }[] = [];
    for (const format of FORMATS) {
      const text = await readFile(path.join(folder, format.file), 'utf8').catch(missingFile);
      if (text !== undefined) found.push({ format, text });
    }
    if (found.length > 1) {
      const files = message('text.and', { first: FORMATS[0].file, second: FORMATS[1].file });
      throw new WorkflowError('state-invalid', message('state.two-files', { files }));
    }
    let format: Format = found[0]?.format ?? FORMATS[0];
    if (!found[0] && (await stat(path.join(folder, FORMATS[1].article)).catch(missingFile))) format = FORMATS[1];
    // A damaged file must not look like a new article: that would create the post again.
    const invalid = (problem: Message): never => {
      throw new WorkflowError('state-invalid', message('state.damaged', { file: format.file, problem }));
    };
    let root: unknown = {};
    try {
      if (found[0]) root = JSON.parse(found[0].text.replace(/^\uFEFF/, ''));
    } catch {
      invalid(message('state.not-json'));
    }
    if (!isObject(root)) return invalid(message('state.not-object'));
    const entry = Object.hasOwn(root, target) ? root[target] : {};
    if (!isObject(entry)) return invalid(message('state.target-not-object', { target }));
    if (entry['wp_id'] !== undefined && !isId(entry['wp_id'])) return invalid(message('state.post-id', { target }));
    const stored = entry['media'] ?? {};
    if (!isObject(stored)) return invalid(message('state.media', { target }));
    const media = new Map<string, StoredMedia>();
    for (const [file, item] of Object.entries(stored)) {
      if (!isObject(item) || !isId(item['id']) || typeof item['url'] !== 'string' || typeof item['sha256'] !== 'string') {
        return invalid(message('state.media-item', { file }));
      }
      media.set(file, { sha256: item['sha256'].toUpperCase(), id: item['id'], url: item['url'] });
    }
    const pending = entry['pending'] ?? [];
    if (!Array.isArray(pending) || !pending.every(isPending)) return invalid(message('state.pending', { target }));
    root[target] = entry;
    return new ArticleState(folder, format, root, entry, media);
  }

  get postId(): number | undefined {
    return this.entry['wp_id'] as number | undefined;
  }

  /** The post as WordPress returned it last time; its status may have changed since. */
  get lastPost(): { id: number; status: string; link: string } | undefined {
    const { postId: id } = this;
    return id === undefined ? undefined : { id, status: String(this.entry['status'] ?? ''), link: String(this.entry['link'] ?? '') };
  }

  /** `modified_gmt` of the post after the last write of this tool. */
  get modified(): string | undefined {
    return time(this.entry['modified_gmt']);
  }

  /** Time of an edit in WordPress that the article does not contain yet, although a later write moved `modified`. */
  get wordpressEdit(): string | undefined {
    return time(this.entry[this.format.wordpressEdit]);
  }

  set wordpressEdit(value: string | undefined) {
    if (value === undefined) delete this.entry[this.format.wordpressEdit];
    else this.entry[this.format.wordpressEdit] = value;
  }

  recordPost(post: { id: number; status: string; link: string; modified: string }): void {
    Object.assign(this.entry, { wp_id: post.id, status: post.status, link: post.link, modified_gmt: post.modified });
  }

  /** Blocks that WordPress stored differently from what it was sent. */
  get storedBlocks(): StoredBlocks {
    const stored = this.entry['stored_differently'];
    const pairs = isObject(stored) ? Object.entries(stored) : [];
    return new Map(pairs.filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
  }

  set storedBlocks(pairs: StoredBlocks) {
    if (pairs.size === 0) delete this.entry['stored_differently'];
    else this.entry['stored_differently'] = Object.fromEntries(pairs);
  }

  /** Writes that were sent and whose answer is not recorded. */
  get pending(): PendingWrite[] {
    return [...((this.entry['pending'] as PendingWrite[] | undefined) ?? [])];
  }

  /** The pending creation of the post, if any. */
  get pendingPost(): PendingWrite | undefined {
    return this.pending.find((item) => item.kind === 'post');
  }

  /** The pending upload of an image, by its path in the article. */
  pendingMedia(file: string): PendingWrite | undefined {
    return this.pending.find((item) => item.kind === 'media' && item.path === file);
  }

  /** Records a write before it is sent; it replaces an older one of the same post or image. */
  addPending(write: Omit<PendingWrite, 'at'>): void {
    this.entry['pending'] = [...this.pending.filter((item) => !samePending(item, write)), { ...write, at: new Date().toISOString() }];
  }

  /** WordPress answered the write with an error of the server. */
  settlePending(write: Pick<PendingWrite, 'kind' | 'path'>): void {
    this.entry['pending'] = this.pending.map((item) => (samePending(item, write) ? { ...item, settled: true } : item));
  }

  removePending(write: Pick<PendingWrite, 'kind' | 'path'>): void {
    const left = this.pending.filter((item) => !samePending(item, write));
    if (left.length === 0) delete this.entry['pending'];
    else this.entry['pending'] = left;
  }

  recordUpload(): void {
    this.entry[this.format.uploaded] = `${new Date().toISOString().slice(0, 19)}Z`;
  }

  /** Writes the file through a temporary one, so that an interruption cannot damage it. */
  async save(): Promise<void> {
    this.entry['media'] = Object.fromEntries(this.media);
    const file = path.join(this.folder, this.format.file);
    const temporary = `${file}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.root, null, 2)}\n`, 'utf8');
    await rename(temporary, file);
  }
}

const samePending = (a: Pick<PendingWrite, 'kind' | 'path'>, b: Pick<PendingWrite, 'kind' | 'path'>): boolean =>
  a.kind === b.kind && (a.kind === 'post' || a.path === b.path);

const isSent = (value: unknown): boolean =>
  isObject(value) && typeof value['hash'] === 'string' && Array.isArray(value['fields']) && value['fields'].every((field) => typeof field === 'string');

function isPending(value: unknown): value is PendingWrite {
  if (!isObject(value) || typeof value['at'] !== 'string' || Number.isNaN(Date.parse(value['at']))) return false;
  if (value['settled'] !== undefined && typeof value['settled'] !== 'boolean') return false;
  if (value['kind'] === 'post') return typeof value['slug'] === 'string' && (value['sent'] === undefined || isSent(value['sent']));
  return value['kind'] === 'media' && typeof value['path'] === 'string' && typeof value['filename'] === 'string';
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** Times are compared as text in the form WordPress uses, without fractions and zone. */
function time(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value.slice(0, 19) : undefined;
}
