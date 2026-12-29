import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { convert, scanImages } from '../convert.js';
import type { ConvertOptions, MediaMap } from '../convert.js';
import { Message, message } from '../messages/message.js';
import { isAnimatedWebp } from '../media.js';
import { WpError } from '../wp/errors.js';
import { mediaType } from '../wp/upload.js';
import { defaultAnonymizationRules, scanScripts, scanText } from './anonymization.js';
import type { AnonymizationFinding } from './anonymization.js';
import { splitBlocks, visiblePieces } from './blocks.js';
import { WorkflowError } from './errors.js';
import { fileInside, missingFile } from './files.js';
import { fieldName, readHeader } from './header.js';
import { checkScript, checkSections, checkTitle, readOpenTasks } from './rules.js';
import type { ArticleRules } from './rules.js';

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

/** Names the site had when they were last read, to check an article without contacting the site. */
export interface KnownTerms {
  /** Date of the reading. */
  read: string;
  categories: readonly { name: string; slug: string }[];
  tags: readonly { name: string; slug: string }[];
}

export interface CheckOptions {
  convert?: ConvertOptions;
  rules?: ArticleRules;
  known?: KnownTerms;
}

export interface ArticleCheck {
  /** Problems that prevent an upload; empty when the article is fine. */
  problems: Message[];
  /** Things a person should look at; they prevent nothing. */
  warnings: Message[];
  /** Places with private data, never the data itself. They are among the problems and warnings too. */
  findings: AnonymizationFinding[];
  /** Open tasks of the checklist. */
  openTasks: string[];
  /** Number of top-level blocks and of images; a person has to look at the images, the scan cannot read them. */
  blocks: number;
  images: number;
  /** Present only without problems. */
  article?: Article;
}

export const ARTICLE_FILES = ['article.md', 'clanek.md'] as const;

/** Reads and checks the article in a folder without contacting WordPress. Reports all problems at once. */
export async function checkArticle(folder: string, options: CheckOptions = {}): Promise<ArticleCheck> {
  const { convert: convertOptions = {}, rules = {}, known } = options;
  const source = await readArticleFile(folder);
  // Problems of the header come with those of the body, so that one correction is enough.
  const { header, body, bodyOffset, problems: headerProblems } = readHeader(source.text);
  const problems: Message[] = [...headerProblems];
  const noHeader = header.size === 0 && headerProblems.length > 0;
  const warnings: Message[] = [];
  const text = (name: string): string => {
    const value = header.get(name) ?? '';
    return Array.isArray(value) ? value.join(', ') : value;
  };
  const list = (name: string): string[] => {
    const value = header.get(name) ?? [];
    return Array.isArray(value) ? value : value === '' ? [] : [value];
  };

  // Without a header its problem shows the whole header; every field would be missing too.
  for (const name of noHeader ? [] : ['title', 'slug', 'excerpt', 'categories']) {
    if (text(name) === '') problems.push(message('article.field-missing', { field: name }));
  }
  const slug = text('slug');
  if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    problems.push(message('article.slug-invalid', { slug }));
  }
  const longTitle = checkTitle(text('title'), rules.titleMaxLength);
  if (longTitle) warnings.push(longTitle);
  const first = firstHeading(body);
  if (first && first.level > 2) warnings.push(message('article.first-heading', { line: first.line + bodyOffset, level: first.level }));
  if (known) {
    const has = (terms: KnownTerms['tags'], name: string): boolean =>
      terms.some((term) => term.slug === name || term.name.toLowerCase() === name.toLowerCase());
    const date = known.read.slice(0, 10);
    for (const name of list('categories')) {
      if (!has(known.categories, name)) problems.push(message('article.category-not-cached', { name, date }));
    }
    for (const name of list('tags')) {
      if (!has(known.tags, name)) warnings.push(message('article.tag-not-cached', { name, date }));
    }
  }

  const load = async (file: string, alt: string, caption: string): Promise<ArticleImage | undefined> => {
    if (!alt) problems.push(message('article.image-no-alt', { file }));
    const loaded = await loadImage(folder, file);
    if (loaded instanceof Message) {
      problems.push(loaded);
      return undefined;
    }
    return { ...loaded, path: file, alt, caption };
  };

  const onFallback = (note: Message): void => {
    warnings.push(note);
  };
  const scan = scanImages(body, { ...convertOptions, onFallback, lineOffset: bodyOffset });
  if (scan.error) problems.push(scan.error.text);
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

  problems.push(...checkSections(body, rules.requiredSections));
  if (rules.scriptLibrary) {
    const problem = await checkScript(body, rules.scriptLibrary, (field) => text(fieldName(field)));
    if (problem) problems.push(problem);
  }
  const openTasks = await readOpenTasks(folder, rules.checklist);
  if (openTasks.length > 0) warnings.push(message('article.open-tasks', { file: rules.checklist ?? '', count: openTasks.length }));

  const anonymization = rules.anonymization ?? defaultAnonymizationRules();
  const findings = [...scanText(source.text, anonymization, source.file), ...(await scanScripts(folder, anonymization))];
  for (const { file, line, rule } of findings) {
    // A listed value is certainly private; a pattern also matches e.g. a version number that looks like an IP address.
    if (typeof rule === 'number') problems.push(message('anonymization.found-value', { file, line, number: rule }));
    else warnings.push(message('anonymization.found-pattern', { file, line, kind: rule }));
  }

  const checked = {
    problems,
    warnings,
    findings,
    openTasks,
    blocks: scan.error ? 0 : visiblePieces(splitBlocks(scan.content)).length,
    images: images.size + (featuredImage.kind === 'file' && !images.has(featuredImage.image.path) ? 1 : 0),
  };
  if (problems.length > 0) return checked;
  return {
    ...checked,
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
/** The first heading of the body outside code blocks, with its line (counted from 1). */
function firstHeading(body: string): { level: number; line: number } | undefined {
  let fence: string | undefined;
  for (const [index, line] of body.split('\n').entries()) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === undefined || marker.startsWith(fence))) {
      fence = fence === undefined ? marker : undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const heading = /^\s{0,3}(#{1,6})\s/.exec(line);
    if (heading) return { level: heading[1]?.length ?? 0, line: index + 1 };
  }
  return undefined;
}

export async function readArticle(
  folder: string,
  options: CheckOptions = {},
): Promise<{ article: Article; warnings: Message[] }> {
  const { article, problems, warnings, images } = await checkArticle(folder, options);
  if (!article) throw new WorkflowError('article-invalid', message('article.has-problems', { problems: { lines: problems } }));
  if (images > 0) warnings.push(message('anonymization.images', { count: images }));
  return { article, warnings };
}

/** Tells whether an uploaded image is animated, from its local file; false when the file is gone. */
export async function isAnimatedFile(folder: string, file: string): Promise<boolean> {
  const loaded = await loadImage(folder, file);
  return !(loaded instanceof Message) && loaded.animated;
}

export function convertArticle(article: Article, media: MediaMap, options: ConvertOptions = {}): string {
  return convert(article.body, media, { ...options, lineOffset: article.bodyOffset });
}

async function readArticleFile(folder: string): Promise<{ file: string; text: string }> {
  const found: { file: string; text: string }[] = [];
  for (const name of ARTICLE_FILES) {
    const text = await readFile(path.join(folder, name), 'utf8').catch(missingFile);
    if (text !== undefined) found.push({ file: name, text });
  }
  if (found.length > 1) {
    const files = message('text.and', { first: ARTICLE_FILES[0], second: ARTICLE_FILES[1] });
    throw new WorkflowError('article-invalid', message('article.two-files', { files }));
  }
  if (!found[0]) throw new WorkflowError('article-invalid', message('article.no-file', { file: ARTICLE_FILES[0], folder }));
  return found[0];
}

type LoadedFile = Pick<ArticleImage, 'filename' | 'data' | 'sha256' | 'animated'>;

/** Returns the file, or the problem with it. */
async function loadImage(folder: string, file: string): Promise<LoadedFile | Message> {
  if (/^[a-z][a-z0-9+.-]+:/i.test(file)) return message('article.image-url', { file });
  // An article must not be able to publish other files of the computer.
  const target = await fileInside(folder, file);
  if (target === 'missing') return message('article.image-missing', { file });
  if (target === 'outside') return message('article.image-outside', { file });
  const filename = path.basename(file);
  try {
    mediaType(filename);
  } catch (error) {
    if (!(error instanceof WpError)) throw error;
    return error.text;
  }
  const data = await readFile(target.path);
  const sha256 = createHash('sha256').update(data).digest('hex').toUpperCase();
  return { filename, data, sha256, animated: isAnimatedWebp(data) };
}
