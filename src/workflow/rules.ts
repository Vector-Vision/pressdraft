import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import type { AnonymizationRules } from './anonymization.js';
import { fileInside, missingFile } from './files.js';

/** Rules of one site for its articles; all are optional. They come on top of the rules of the tool, which always apply. */
export interface ArticleRules {
  /** The longest title that gives no warning; 70 by default, 0 switches the check off. */
  titleMaxLength?: number;
  /** Titles of H2 sections that every article must have. */
  requiredSections?: readonly string[];
  /** A Markdown file next to the article whose open tasks (`- [ ]`) are reported. */
  checklist?: string;
  scriptLibrary?: ScriptLibrary;
  /** Built-in patterns apply when missing. */
  anonymization?: AnonymizationRules;
}

/** A section of the article must contain a script from the library without any change. */
export interface ScriptLibrary {
  /** Title of the H2 section. */
  section: string;
  /** Absolute path of the library. */
  folder: string;
  /** Header field with the file in the library; `script` by default. */
  field?: string;
}

const DEFAULT_TITLE_LENGTH = 70;
const FENCE = /^```/;

/** Lines of the H2 section with this title, up to the next H2. Headings in code blocks do not count. */
export function findSection(body: string, title: string): string[] | undefined {
  let section: string[] | undefined;
  let inCode = false;
  for (const line of body.replaceAll('\r\n', '\n').split('\n')) {
    if (FENCE.test(line)) inCode = !inCode;
    const heading = inCode ? undefined : /^##\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (heading !== undefined) {
      if (section) return section;
      if (heading === title) section = [];
    } else {
      section?.push(line);
    }
  }
  return section;
}

export function checkTitle(title: string, limit = DEFAULT_TITLE_LENGTH): Message | undefined {
  const { length } = [...title];
  return limit > 0 && length > limit ? message('article.title-long', { length, limit }) : undefined;
}

export function checkSections(body: string, sections: readonly string[] = []): Message[] {
  return sections.filter((section) => !findSection(body, section)).map((section) => message('article.section-missing', { section }));
}

/** Texts of the open tasks in the checklist of the article. */
export async function readOpenTasks(folder: string, checklist: string | undefined): Promise<string[]> {
  if (!checklist) return [];
  const text = (await readFile(path.join(folder, checklist), 'utf8').catch(missingFile)) ?? '';
  return [...text.matchAll(/^[ \t]*[-*] \[ \][ \t]+(.+?)[ \t]*\r?$/gm)].map((match) => match[1] ?? '');
}

/** Header fields that name the script; their values come from `value`. */
export async function checkScript(
  body: string,
  library: ScriptLibrary,
  value: (field: string) => string,
): Promise<Message | undefined> {
  const { section, folder, field = 'script' } = library;
  const lines = findSection(body, section);
  if (!lines) return undefined;
  const file = value(field);
  if (!file) return message('script.no-field', { section, field });
  const found = await fileInside(folder, file);
  if (found === 'missing') return message('script.missing', { file });
  if (found === 'outside') return message('script.outside', { file });
  const start = lines.findIndex((line) => FENCE.test(line));
  const length = start < 0 ? -1 : lines.slice(start + 1).findIndex((line) => /^```\s*$/.test(line));
  if (length < 0) return message('script.no-code', { section });
  const code = lines.slice(start + 1, start + 1 + length).join('\n');
  const script = (await readFile(found.path, 'utf8')).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const trimmed = (text: string): string => text.replace(/[\n ]+$/, '');
  return trimmed(code) === trimmed(script) ? undefined : message('script.differs', { section, file });
}
