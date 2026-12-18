import { message } from '../messages/message.js';
import { trim } from '../text.js';
import { WorkflowError } from './errors.js';

export type HeaderValue = string | string[];

export interface ParsedArticle {
  /** Values by their English names. Names the tool does not know are kept and ignored. */
  header: Map<string, HeaderValue>;
  body: string;
  /** Number of lines in front of the body, for error messages. */
  bodyOffset: number;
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

/** Splits an article into its header (a small subset of YAML between `---` lines) and the Markdown body. */
export function parseArticle(text: string): ParsedArticle {
  const source = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const match = /^---\n(?:([\s\S]*?)\n)?---[^\n]*(?:\n+|$)/.exec(source);
  if (!match) throw new WorkflowError('article-invalid', message('article.no-header'));

  const header = new Map<string, HeaderValue>();
  for (const line of (match[1] ?? '').split('\n')) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const field = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!field) throw new WorkflowError('article-invalid', message('article.header-line', { text: line }));
    const name = fieldName(field[1] ?? '');
    if (header.has(name)) throw new WorkflowError('article-invalid', message('article.header-twice', { field: name }));
    header.set(name, parseValue(field[2] ?? ''));
  }
  return { header, body: source.slice(match[0].length), bodyOffset: match[0].split('\n').length - 1 };
}

function parseValue(raw: string): HeaderValue {
  const value = trim(raw);
  if (!value.startsWith('[')) return parseScalar(value);
  const end = value.lastIndexOf(']');
  if (end < 0) throw new WorkflowError('article-invalid', message('article.header-list', { text: value }));
  const items = value.slice(1, end).match(/\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^,])+/g) ?? [];
  return items.map((item) => parseScalar(trim(item))).filter((item) => item !== '');
}

function parseScalar(value: string): string {
  const double = /^"((?:[^"\\]|\\.)*)"/.exec(value);
  if (double) return (double[1] ?? '').replaceAll('\\"', '"');
  const single = /^'([^']*)'/.exec(value);
  if (single) return single[1] ?? '';
  return trim(value.replace(/(?:^|\s+)#.*$/, ''));
}
