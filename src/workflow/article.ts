import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { convert, scanImages } from '../convert.js';
import type { ConvertOptions, MediaMap } from '../convert.js';
import { isAnimatedWebp } from '../media.js';
import { WpError } from '../wp/errors.js';
import { mediaType } from '../wp/upload.js';
import { WorkflowError } from './errors.js';
import { parseArticle } from './header.js';

/** An image file of the article. */
export interface ArticleImage {
  /** Path as written in the article. */
  path: string;
  filename: string;
  data: Uint8Array;
  sha256: string;
  animated: boolean;
  alt: string;
  caption: string;
}

export type FeaturedImage = { kind: 'auto' } | { kind: 'media'; id: number } | { kind: 'file'; image: ArticleImage };

export interface Article {
  title: string;
  slug: string;
  excerpt: string;
  categories: string[];
  tags: string[];
  /** As written in the header; the workflow accepts only `draft`. */
  status: string;
  featuredImage: FeaturedImage;
  body: string;
  /** Lines in front of the body. */
  bodyOffset: number;
  images: ArticleImage[];
}

export interface ArticleCheck {
  /** Problems that prevent an upload; empty when the article is fine. */
  problems: string[];
  /** Present only without problems. */
  article?: Article;
}

const ARTICLE_FILES = ['article.md', 'clanek.md'];

/** Reads and checks the article in a folder without contacting WordPress. Reports all problems at once. */
export async function checkArticle(folder: string, options: ConvertOptions = {}): Promise<ArticleCheck> {
  const { header, body, bodyOffset } = parseArticle(await readArticleFile(folder));
  const problems: string[] = [];
  const text = (name: string): string => {
    const value = header.get(name) ?? '';
    return Array.isArray(value) ? value.join(', ') : value;
  };
  const list = (name: string): string[] => {
    const value = header.get(name) ?? [];
    return Array.isArray(value) ? value : value === '' ? [] : [value];
  };

  for (const name of ['title', 'slug', 'excerpt', 'categories']) {
    if (text(name) === '') problems.push(`The header field "${name}" is missing.`);
  }
  const slug = text('slug');
  if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    problems.push(`The slug "${slug}" may contain only a-z, 0-9 and single hyphens.`);
  }

  const load = async (file: string, alt: string, caption: string): Promise<ArticleImage | undefined> => {
    if (!alt) problems.push(`The image ${file} has no alternative text.`);
    const loaded = await loadImage(folder, file);
    if (typeof loaded === 'string') {
      problems.push(loaded);
      return undefined;
    }
    return { ...loaded, path: file, alt, caption };
  };

  const scan = scanImages(body, { ...options, lineOffset: bodyOffset });
  if (scan.error) problems.push(scan.error.message);
  const images = new Map<string, ArticleImage>();
  for (const { path: file, alt, caption } of scan.images) {
    if (images.has(file)) continue;
    const image = await load(file, alt, caption);
    if (image) images.set(file, image);
  }

  const featured = text('featured_image') || 'auto';
  let featuredImage: FeaturedImage = { kind: 'auto' };
  if (/^\d+$/.test(featured)) {
    featuredImage = { kind: 'media', id: Number(featured) };
  } else if (featured !== 'auto') {
    const image = images.get(featured) ?? (await load(featured, text('featured_image_alt') || text('title'), ''));
    if (image) featuredImage = { kind: 'file', image };
  }


  if (problems.length > 0) return { problems };
  return {
    problems,
    article: {
      title: text('title'),
      slug,
      excerpt: text('excerpt'),
      categories: list('categories'),
      tags: list('tags'),
      status: text('status') || 'draft',
      featuredImage,
      body,
      bodyOffset,
      images: [...images.values()],
    },
  };
}

/** Like `checkArticle`, but refuses an article with problems. */
export async function readArticle(folder: string, options: ConvertOptions = {}): Promise<Article> {
  const { article, problems } = await checkArticle(folder, options);
  if (!article) throw new WorkflowError('article-invalid', `The article has problems:\n- ${problems.join('\n- ')}`);
  return article;
}

/** Tells whether an uploaded image is animated, from its local file; false when the file is gone. */
export async function isAnimatedFile(folder: string, file: string): Promise<boolean> {
  const loaded = await loadImage(folder, file);
  return typeof loaded !== 'string' && loaded.animated;
}

export function convertArticle(article: Article, media: MediaMap, options: ConvertOptions = {}): string {
  return convert(article.body, media, { ...options, lineOffset: article.bodyOffset });
}

async function readArticleFile(folder: string): Promise<string> {
  const found: string[] = [];
  for (const name of ARTICLE_FILES) {
    const content = await readFile(path.join(folder, name), 'utf8').catch(missingFile);
    if (content !== undefined) found.push(content);
  }
  if (found.length > 1) throw new WorkflowError('article-invalid', `The folder has both ${ARTICLE_FILES.join(' and ')}; keep one.`);
  if (found[0] === undefined) throw new WorkflowError('article-invalid', `No ${ARTICLE_FILES[0]} in ${folder}.`);
  return found[0];
}

type LoadedFile = Pick<ArticleImage, 'filename' | 'data' | 'sha256' | 'animated'>;

/** Returns the file, or the problem with it. */
async function loadImage(folder: string, file: string): Promise<LoadedFile | string> {
  if (/^[a-z][a-z0-9+.-]+:/i.test(file)) return `The image ${file} must be a file of the article, not a URL.`;
  const target = await realpath(path.join(folder, file)).catch(missingFile);
  if (target === undefined) return `The image ${file} does not exist in the folder of the article.`;
  // An article must not be able to publish other files of the computer.
  const relative = path.relative(await realpath(folder), target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return `The image ${file} is outside the folder of the article.`;
  const filename = path.basename(file);
  try {
    mediaType(filename);
  } catch (error) {
    if (!(error instanceof WpError)) throw error;
    return error.message;
  }
  const data = await readFile(target);
  const sha256 = createHash('sha256').update(data).digest('hex').toUpperCase();
  return { filename, data, sha256, animated: isAnimatedWebp(data) };
}

export function missingFile(error: unknown): undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  return undefined;
}
