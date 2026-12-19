import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { LocalizedError, message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { ARTICLE_FILES } from './article.js';
import { WorkflowError } from './errors.js';
import { fileInside, missingFile } from './files.js';
import { parseArticle } from './header.js';
import { readOpenTasks } from './rules.js';
import { ArticleState } from './state.js';

export type ArticleStage = 'inbox' | 'drafts' | 'published';
export type ArticleFolders = Record<ArticleStage, string>;

export const DEFAULT_FOLDERS: Readonly<ArticleFolders> = { inbox: 'inbox', drafts: 'articles', published: 'published' };
/** The note the setup writes into the inbox. */
export const INBOX_NOTE = 'README.md';
const STAGES = ['drafts', 'published', 'inbox'] as const;
const MAX_FILES = 50;

/** A folder of an article, or of source material without an article yet. */
export interface ListedArticle {
  stage: ArticleStage;
  /** Name of the folder, or of a single file in the inbox. */
  name: string;
  title?: string;
  /** Posts by their targets, as WordPress returned them last time. */
  posts?: Record<string, { id: number; status: string; link: string }>;
  openTasks?: number;
  /** Files of source material, at most 50. */
  files?: string[];
  /** Why the article cannot be read. */
  problem?: Message;
}

interface ListOptions {
  folders?: Partial<ArticleFolders>;
  targets?: readonly string[];
  checklist?: string | undefined;
}

/** Lists the articles of a project. A damaged article is listed with its problem. */
export async function listArticles(project: string, { folders, targets = [], checklist }: ListOptions = {}): Promise<ListedArticle[]> {
  const list: ListedArticle[] = [];
  for (const stage of STAGES) {
    const root = await stageFolder(project, stage, folders);
    if (!root) continue;
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) list.push({ stage, name: entry.name, ...(await describe(path.join(root, entry.name), targets, checklist)) });
      else if (stage === 'inbox' && entry.isFile() && entry.name !== INBOX_NOTE) list.push({ stage, name: entry.name });
    }
  }
  return list;
}

async function describe(
  folder: string,
  targets: readonly string[],
  checklist: string | undefined,
): Promise<Omit<ListedArticle, 'stage' | 'name'>> {
  const file = await articleFile(folder);
  if (!file) {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)));
    return { files: files.map((name) => name.replaceAll('\\', '/')).sort().slice(0, MAX_FILES) };
  }
  try {
    const title = parseArticle(await readFile(file, 'utf8')).header.get('title') ?? '';
    const posts: NonNullable<ListedArticle['posts']> = {};
    for (const target of targets) {
      const post = (await ArticleState.load(folder, target)).lastPost;
      if (post) posts[target] = post;
    }
    return { title: String(title), posts, openTasks: (await readOpenTasks(folder, checklist)).length };
  } catch (error) {
    if (!(error instanceof LocalizedError)) throw error;
    return { problem: error.text };
  }
}

/** Finds the folder of an article by its name. Only a name is accepted, never a path: nothing outside is reachable. */
export async function findArticle(
  project: string,
  name: string,
  folders?: Partial<ArticleFolders>,
  { withoutText = false }: { withoutText?: boolean } = {},
): Promise<string> {
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(name) || /[. ]$/.test(name)) {
    throw new WorkflowError('article-missing', message('articles.name', { name }));
  }
  const found: string[] = [];
  for (const stage of STAGES) {
    const root = await stageFolder(project, stage, folders);
    const inside = root && (await fileInside(root, name));
    if (typeof inside !== 'object') continue;
    // Before the text is written, e.g. for its images, the folder is enough; not in the inbox, which has no articles.
    const folder = withoutText && stage !== 'inbox' && (await stat(inside.path)).isDirectory();
    if (folder || (await articleFile(inside.path))) found.push(inside.path);
  }
  if (found.length > 1) throw new WorkflowError('article-missing', message('articles.twice', { name, folders: found }));
  if (!found[0]) throw new WorkflowError('article-missing', message('articles.missing', { name }));
  return found[0];
}

/** Undefined when the folder does not exist. One outside the project is refused: the profile may be somebody else's. */
async function stageFolder(project: string, stage: ArticleStage, folders: Partial<ArticleFolders> = {}): Promise<string | undefined> {
  const folder = folders[stage] ?? DEFAULT_FOLDERS[stage];
  const found = await fileInside(project, folder);
  if (found === 'outside') throw new WorkflowError('profile-invalid', message('articles.outside', { folder }));
  return found !== 'missing' && (await stat(found.path)).isDirectory() ? found.path : undefined;
}

async function articleFile(folder: string): Promise<string | undefined> {
  for (const name of ARTICLE_FILES) {
    const file = path.join(folder, name);
    if ((await stat(file).catch(missingFile))?.isFile()) return file;
  }
  return undefined;
}
