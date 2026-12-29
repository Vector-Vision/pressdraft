import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { trim } from '../text.js';
import { WorkflowError } from './errors.js';

export type HeaderValue = string | string[];

export interface ParsedArticle {
  /** Values by their English names. Names the tool does not know are kept and ignored. */
  header: Map<string, HeaderValue>;
  body: string;
  /** Number of lines in front of the body, for error messages. */
  bodyOffset: number;
  /** What is wrong with the header, each with its line; empty when it is fine. */
  problems: Message[];
}

/** Older Czech names of the header fields, still accepted. */
const ALIASES: Readonly<Record<string, string>> = {
  titulek: 'title',
  perex: 'excerpt',
  kategorie: 'categories',
  stitky: 'tags',
  nahled: 'featured_image',
  nahled_alt: 'featured_image_alt',
  stav: 'status',
  datum: 'date',
  skript: 'script',
};

/** The name under which `parseArticle` keeps a field. */
export const fieldName = (written: string): string => (Object.hasOwn(ALIASES, written) ? (ALIASES[written] ?? written) : written);

const FIELD = /^([A-Za-z_][\w-]*)\s*:(.*)$/;
const ITEM = /^\s*-(?:\s+(.*)|\s*)$/;
const BLOCK_TEXT = /^([>|])[-+]?$/;
const skipped = (line: string): boolean => /^\s*(?:#.*)?$/.test(line);
const indented = (line: string): boolean => /^[ \t]/.test(line);

/** Splits an article into its header and the Markdown body; refuses a header with a problem, naming all of them. */
export function parseArticle(text: string): ParsedArticle {
  const parsed = readHeader(text);
  const [first, ...more] = parsed.problems;
  if (first && more.length === 0) throw new WorkflowError('article-invalid', first);
  if (first) throw new WorkflowError('article-invalid', message('article.has-problems', { problems: { lines: parsed.problems } }));
  return parsed;
}

/**
 * Reads the header (a subset of YAML between `---` lines) and the body, and says what is wrong instead of failing, so
 * that a check can report it together with the problems of the body. A value is text, a list in brackets
 * (`[a, b]`), a list of lines (`- a`) under the name, or text over several lines (`>` folds them, `|` keeps them).
 */
export function readHeader(text: string): ParsedArticle {
  const source = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const header = new Map<string, HeaderValue>();
  const match = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[^\n]*(?:\n+|$)/.exec(source);
  if (!match) {
    const open = /^---[ \t]*(?:\n|$)/.test(source);
    return { header, body: source, bodyOffset: 0, problems: [message(open ? 'article.header-open' : 'article.no-header')] };
  }
  const problems: Message[] = [];
  const lines = (match[1] ?? '').split('\n');
  // Line 1 of the file is the first ---.
  const lineOf = (index: number): number => index + 2;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    const at = index;
    index += 1;
    if (skipped(line)) continue;
    const field = FIELD.exec(line);
    if (!field) {
      problems.push(message(ITEM.test(line) ? 'article.header-item' : 'article.header-line', { line: lineOf(at), text: trim(line) }));
      continue;
    }
    const name = fieldName(field[1] ?? '');
    const raw = trim(stripComment(field[2] ?? ''));
    let value: HeaderValue;
    if (raw === '') {
      // A list of lines under the name, or nothing.
      const items: string[] = [];
      let found = false;
      let next = index;
      while (next < lines.length) {
        const candidate = lines[next] ?? '';
        next += 1;
        if (skipped(candidate)) continue;
        const item = ITEM.exec(candidate);
        if (!item) break;
        found = true;
        index = next;
        const scalar = parseScalar(trim(item[1] ?? ''));
        if (scalar !== '') items.push(scalar);
      }
      value = found ? items : '';
    } else if (BLOCK_TEXT.test(raw)) {
      // Text over the indented lines that follow: > joins them with spaces, | keeps the line breaks.
      const kept: string[] = [];
      while (index < lines.length && (indented(lines[index] ?? '') || trim(lines[index] ?? '') === '')) {
        kept.push(trim(lines[index] ?? ''));
        index += 1;
      }
      value = raw.startsWith('|') ? trim(kept.join('\n')) : foldLines(kept);
    } else if (raw.startsWith('[')) {
      const list = parseList(raw);
      if (list === undefined) problems.push(message('article.header-list', { line: lineOf(at), text: raw }));
      value = list ?? [];
    } else {
      // Plain text may go on over indented lines.
      const kept = [raw];
      while (index < lines.length && indented(lines[index] ?? '') && !ITEM.test(lines[index] ?? '') && trim(lines[index] ?? '') !== '') {
        kept.push(trim(lines[index] ?? ''));
        index += 1;
      }
      value = parseScalar(kept.join(' '));
    }
    if (header.has(name)) {
      problems.push(message('article.header-twice', { line: lineOf(at), field: name }));
      continue;
    }
    header.set(name, value);
  }
  return { header, body: source.slice(match[0].length), bodyOffset: match[0].split('\n').length - 1, problems };
}

/** Lines of folded text: one paragraph per run of lines, joined by spaces; an empty line begins a new one. */
function foldLines(lines: string[]): string {
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line === '') {
      if (current.length > 0) paragraphs.push(current.join(' '));
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) paragraphs.push(current.join(' '));
  return paragraphs.join('\n');
}

/** `[a, "b, c"]`; undefined when the bracket is not closed. */
function parseList(value: string): string[] | undefined {
  const end = value.lastIndexOf(']');
  if (end < 0) return undefined;
  const items = value.slice(1, end).match(/\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^,])+/g) ?? [];
  return items.map((item) => parseScalar(trim(item))).filter((item) => item !== '');
}

/** A comment after a plain value: `#` after a space. Quoted text and lists end at their quote or bracket instead. */
function stripComment(value: string): string {
  if (/^["'[]/.test(trim(value))) return value;
  return value.replace(/(?:^|\s+)#.*$/, '');
}

function parseScalar(value: string): string {
  const double = /^"((?:[^"\\]|\\.)*)"/.exec(value);
  if (double) return (double[1] ?? '').replaceAll('\\"', '"');
  const single = /^'([^']*)'/.exec(value);
  if (single) return single[1] ?? '';
  return trim(value.replace(/(?:^|\s+)#.*$/, ''));
}
