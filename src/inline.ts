import { re } from './text.js';

/** Escapes text for HTML. Quotes stay as they are: they need no escaping outside attributes. */
export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const MARK = '\uE000'; // private use area; stands for a `code` span while the rest is converted
const CODE = /`([^`]+)`/g;
const CODE_MARK = new RegExp(`${MARK}([0-9]+)${MARK}`, 'g');
const LINK = re('\\[([^\\]]+)\\]\\(([^\\)\\s]+)\\)', 'g');
const STRONG = re('\\*\\*(.+?)\\*\\*', 'g');
const EMPHASIS = re('(?<![\\*\\w])\\*(?!\\s)(.+?)(?<!\\s)\\*(?![\\*\\w])', 'g');

/** Inline Markdown to HTML: `code`, **bold**, *italic* and [text](url). */
export function convertInline(text: string): string {
  const codes: string[] = [];
  const marked = text.replace(CODE, (_match, code: string) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `${MARK}${codes.length - 1}${MARK}`;
  });
  return escapeHtml(marked)
    .replace(LINK, (_match, label: string, url: string) => `<a href="${url.replaceAll('"', '%22')}">${label}</a>`)
    .replace(STRONG, (_match, inner: string) => `<strong>${inner}</strong>`)
    .replace(EMPHASIS, (_match, inner: string) => `<em>${inner}</em>`)
    .replace(CODE_MARK, (match, index: string) => codes[Number(index)] ?? match);
}
