import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { ARTICLE_FILES } from '../workflow/article.js';
import { DEFAULT_FOLDERS, findArticle } from '../workflow/articles.js';
import type { ArticleFolders } from '../workflow/articles.js';
import { WorkflowError } from '../workflow/errors.js';
import { missingFile } from '../workflow/files.js';
import { detectFormat, redact } from './image.js';
import type { ImageFormat } from './image.js';

/**
 * Files of the project for chats that have no access to files of their own (Claude Desktop, NEXI Studio without a
 * working folder). Only inside the project: no absolute path, no `..`, no hidden or reserved name, no link or
 * junction that leads out. Text is read and written whole, with a version, so that nothing changed meanwhile is
 * overwritten.
 */
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_WRITE_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 30e6;
const MAX_ENTRIES = 200;
/** Images wider than this are shown smaller; the coordinates for redact_image are those of the original. */
const VIEW_WIDTH = 1568;
const VIEW_BYTES = 3.5e6;

/** Short fingerprint of the content of a file. */
export const versionOf = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

function refuse(given: string, reason: Message, code: 'file-invalid' | 'file-changed' = 'file-invalid'): never {
  throw new WorkflowError(code, message('files.invalid', { path: given, reason }));
}

/** The segments of a relative path; refuses whatever could lead out of the project or to a special file. */
export function pathSegments(given: string): string[] {
  const text = given.trim().replaceAll('\\', '/');
  if (text === '' || text === '.') return [];
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text) || path.isAbsolute(text)) refuse(given, message('files.absolute'));
  const parts = text.replace(/\/+$/, '').split('/');
  for (const part of parts) {
    if (part === '..') refuse(given, message('files.parent'));
    if (part === '' || part === '.') refuse(given, message('files.characters'));
    if (part.startsWith('.')) refuse(given, message('files.hidden'));
    // A colon names a drive or a stream of a file on Windows; the rest are not allowed in names there.
    if (/[\u0000-\u001f<>:"|?*]/.test(part) || /[. ]$/.test(part)) refuse(given, message('files.characters'));
    if (/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\..*)?$/i.test(part)) refuse(given, message('files.reserved'));
  }
  return parts;
}

/** The real path of a file or folder in the project, also for one that does not exist yet. */
async function inside(project: string, given: string): Promise<{ path: string; exists: boolean }> {
  const root = await realpath(project);
  const target = path.join(root, ...pathSegments(given));
  // The nearest part that exists decides where a link or junction leads.
  let existing = target;
  let real: string | undefined;
  for (;;) {
    real = await realpath(existing).catch(missingFile);
    if (real !== undefined || existing === root) break;
    existing = path.dirname(existing);
  }
  const relative = path.relative(root, real ?? root);
  if (relative.startsWith('..') || path.isAbsolute(relative)) refuse(given, message('files.outside'));
  const exists = existing === target;
  return { path: exists && real ? real : path.join(real ?? root, path.relative(existing, target)), exists };
}

export type ReadResult =
  | { kind: 'folder'; path: string; entries: { name: string; folder?: true; size?: number }[]; more: number }
  | { kind: 'text'; path: string; text: string; version: string; size: number }
  | { kind: 'image'; path: string; format: ImageFormat; data: string; size: { width: number; height: number }; shown: { width: number; height: number } };

/** Reads a file of the project, or lists a folder. */
export async function readProjectFile(project: string, given: string): Promise<ReadResult> {
  const shown = pathSegments(given).join('/') || '.';
  const { path: file, exists } = await inside(project, given);
  const info = exists ? await stat(file) : undefined;
  if (!info) return refuse(given, message('files.missing'));
  if (info.isDirectory()) {
    const all = (await readdir(file, { withFileTypes: true })).filter((entry) => !entry.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1));
    const entries = [];
    for (const entry of all.slice(0, MAX_ENTRIES)) {
      if (entry.isDirectory()) entries.push({ name: entry.name, folder: true as const });
      else if (entry.isFile()) entries.push({ name: entry.name, size: (await stat(path.join(file, entry.name))).size });
    }
    return { kind: 'folder', path: shown, entries, more: Math.max(0, all.length - MAX_ENTRIES) };
  }
  if (!info.isFile()) return refuse(given, message('files.missing'));
  const head = await readFile(file).then((bytes) => bytes.subarray(0, 16)).catch(() => Buffer.alloc(0));
  const format = detectFormat(head);
  if (format === 'png' || format === 'jpeg') {
    if (info.size > MAX_IMAGE_BYTES) refuse(given, message('files.too-large', { limit: MAX_IMAGE_BYTES / 1e6 }));
    const bytes = await readFile(file);
    const view = redact(bytes, shown, { format, maxWidth: VIEW_WIDTH });
    const small = view.bytes.length > VIEW_BYTES ? redact(bytes, shown, { format: 'jpeg', maxWidth: 1024 }) : view;
    const kind = small === view ? format : 'jpeg';
    return { kind: 'image', path: shown, format: kind, data: Buffer.from(small.bytes).toString('base64'), size: view.sourceSize, shown: small.size };
  }
  if (format !== undefined) refuse(given, message('files.image-format', { format }));
  if (info.size > MAX_TEXT_BYTES) refuse(given, message('files.too-large', { limit: MAX_TEXT_BYTES / 1e6 }));
  const bytes = await readFile(file);
  const text = bytes.toString('utf8');
  // A document of Word or a PDF is not text; the model would read nonsense.
  if (bytes.includes(0) || text.includes('\uFFFD')) refuse(given, message('files.not-text'));
  return { kind: 'text', path: shown, text: text.replace(/^\uFEFF/, ''), version: versionOf(bytes), size: bytes.length };
}

export interface WriteRequest {
  article: string;
  /** The file in the folder of the article: its text (the default), the checklist, or scripts/<name>. */
  file?: string | undefined;
  text: string;
  /** The version the text is based on; required when the file exists. */
  version?: string | undefined;
  /** Source material in the inbox, moved into source/ of a new article. */
  inbox?: string | undefined;
}

export interface WriteResult {
  folder: string;
  /** The folder of the article, relative to the project. */
  articlePath: string;
  file: string;
  version: string;
  created: boolean;
  folderCreated: boolean;
  moved?: string;
  /** Whether it is the text of the article, which is checked after writing. */
  isArticle: boolean;
  /** A version was given for a file that did not exist: it was not needed, and it was not used. */
  versionIgnored?: boolean;
  /** The source material named was moved into this article already, by an earlier write. */
  alreadyMoved?: string;
}

/**
 * Writes one text file of an article: the article itself, its checklist or an anonymized script in scripts/. A new
 * article gets its folder in the folder for drafts, and the source material named from the inbox moves into its
 * folder source/. Never the profile, the state file or a file of another article.
 */
export async function writeArticleFile(project: string, folders: Partial<ArticleFolders> | undefined, checklist: string | undefined, request: WriteRequest): Promise<WriteResult> {
  const { article, text } = request;
  if (Buffer.byteLength(text, 'utf8') > MAX_WRITE_BYTES) refuse(article, message('files.too-large', { limit: MAX_WRITE_BYTES / 1e6 }));
  let folder = await findArticle(project, article, folders, { withoutText: true }).catch((error: unknown) => {
    if (error instanceof WorkflowError && error.code === 'article-missing' && /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(article) && !/[. ]$/.test(article)) {
      return undefined;
    }
    throw error;
  });
  const drafts = folders?.drafts ?? DEFAULT_FOLDERS.drafts;
  const inboxFolder = folders?.inbox ?? DEFAULT_FOLDERS.inbox;
  const folderCreated = folder === undefined;
  let alreadyMoved: string | undefined;
  let from: { path: string; shown: string } | undefined;
  if (folder === undefined) {
    pathSegments(article); // a reserved name, e.g. con, is not a folder
    const target = await inside(project, `${drafts}/${article}`);
    if (target.exists) refuse(`${drafts}/${article}`, message('files.exists'));
    folder = target.path;
    // The source material is checked before anything is made, so that a refusal leaves nothing behind.
    if (request.inbox !== undefined) from = await inboxItem(project, inboxFolder, request.inbox);
  } else if (request.inbox !== undefined) {
    // A repeated write after the article was made: the material is in its source/ already.
    if (pathSegments(request.inbox).length !== 1) refuse(request.inbox, message('files.inbox-item'));
    const left = await inside(project, `${inboxFolder}/${request.inbox}`);
    const moved = (await stat(path.join(folder, 'source')).catch(missingFile)) !== undefined;
    if (left.exists || !moved) refuse(request.inbox, message('files.inbox-new'));
    alreadyMoved = `${inboxFolder}/${request.inbox}`;
  }

  const textFile = (await firstExisting(folder, ARTICLE_FILES)) ?? ARTICLE_FILES[0];
  const name = (request.file ?? textFile).replaceAll('\\', '/');
  const segments = pathSegments(name);
  const allowed =
    (segments.length === 1 && (segments[0] === textFile || (checklist !== undefined && segments[0] === checklist))) ||
    (segments.length === 2 && segments[0] === 'scripts');
  if (!allowed) refuse(name, message('files.not-allowed', { file: textFile, checklist: checklist ?? '-' }));

  let moved: string | undefined;
  if (folderCreated) {
    await mkdir(folder, { recursive: true });
    if (from) moved = await moveFromInbox(from, folder);
  }
  const target = await inside(folder, segments.join('/'));
  const current = target.exists ? await readFile(target.path) : undefined;
  // The version is not given in the refusal: it comes from read_file, together with the text it belongs to.
  if (current !== undefined && request.version !== versionOf(current)) {
    refuse(name, message(request.version === undefined ? 'files.version-missing' : 'files.changed'), 'file-changed');
  }
  await mkdir(path.dirname(target.path), { recursive: true });
  const temporary = `${target.path}.tmp`;
  await writeFile(temporary, text, 'utf8');
  await rename(temporary, target.path);
  const root = await realpath(project);
  return {
    folder,
    articlePath: path.relative(root, folder).replaceAll('\\', '/'),
    file: segments.join('/'),
    version: versionOf(Buffer.from(text, 'utf8')),
    created: current === undefined,
    folderCreated,
    ...(moved !== undefined && { moved }),
    isArticle: segments.length === 1 && segments[0] === textFile,
    ...(current === undefined && request.version !== undefined && { versionIgnored: true }),
    ...(alreadyMoved !== undefined && { alreadyMoved }),
  };
}

async function firstExisting(folder: string, names: readonly string[]): Promise<string | undefined> {
  for (const name of names) if ((await stat(path.join(folder, name)).catch(missingFile))?.isFile()) return name;
  return undefined;
}

/** Moves a folder or file of the inbox into source/ of a new article. */
/** A folder or file directly in the inbox, which must exist. */
async function inboxItem(project: string, inbox: string, item: string): Promise<{ path: string; shown: string }> {
  if (pathSegments(item).length !== 1) refuse(item, message('files.inbox-item'));
  const found = await inside(project, `${inbox}/${item}`);
  if (!found.exists) refuse(`${inbox}/${item}`, message('files.missing'));
  return { path: found.path, shown: `${inbox}/${item}` };
}

async function moveFromInbox(from: { path: string; shown: string }, folder: string): Promise<string> {
  const source = path.join(folder, 'source');
  if ((await stat(from.path)).isDirectory()) {
    await rename(from.path, source);
  } else {
    await mkdir(source, { recursive: true });
    await rename(from.path, path.join(source, path.basename(from.path)));
  }
  return from.shown;
}
