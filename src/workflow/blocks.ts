import { WorkflowError } from './errors.js';

/** A top-level block, or text between blocks (`name` is then undefined). */
export interface ContentPiece {
  name: string | undefined;
  text: string;
}

const BOUNDARY = /<!--\s+(\/?)wp:([a-z0-9-]+(?:\/[a-z0-9-]+)?)(?:\s+(\{.*?\}))?\s*(\/?)-->/g;

/** Splits post content into top-level blocks. Joining the texts gives the original content, byte for byte. */
export function splitBlocks(content: string): ContentPiece[] {
  const pieces: ContentPiece[] = [];
  let depth = 0;
  let start = 0;
  let end = 0;
  let name = '';
  for (const match of content.matchAll(BOUNDARY)) {
    const closing = match[1] === '/';
    const single = match[4] === '/' && !closing;
    const after = match.index + match[0].length;
    if (depth === 0) {
      if (closing) throw new WorkflowError('content-invalid', 'The post has a closing block mark without an opening one.');
      if (match.index > end) pieces.push({ name: undefined, text: content.slice(end, match.index) });
      if (single) {
        pieces.push({ name: match[2], text: match[0] });
        end = after;
      } else {
        start = match.index;
        name = match[2] ?? '';
        depth = 1;
      }
    } else if (closing) {
      depth--;
      if (depth === 0) {
        pieces.push({ name, text: content.slice(start, after) });
        end = after;
      }
    } else if (!single) {
      depth++;
    }
  }
  if (depth !== 0) throw new WorkflowError('content-invalid', 'The post has a block that is not closed.');
  if (end < content.length) pieces.push({ name: undefined, text: content.slice(end) });
  return pieces;
}

/** Pieces that count as blocks for people: everything but the white space between blocks. */
export function visiblePieces(pieces: readonly ContentPiece[]): ContentPiece[] {
  return pieces.filter((piece) => piece.text.trim() !== '');
}

const TAG = /<([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
const ATTRIBUTE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
const BLOCK_JSON = /(<!--\s+wp:[a-z0-9/-]+\s+)(\{.*?\})(\s*\/?-->)/g;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * One spelling of the content, only for comparing and never for writing. When WordPress saves a post it changes the
 * notation, not the meaning: the order of attributes, `<hr/>` or `<hr />`, `&#91;` or `&#091;`, the escaping of block
 * attributes, line ends.
 */
export function comparable(content: string): string {
  return content
    .replaceAll('\r\n', '\n')
    .replace(/&#0*(\d+);/g, '&#$1;')
    .replaceAll('&#91;', '[')
    .replace(BLOCK_JSON, (whole, before: string, json: string, after: string) => {
      try {
        return before + JSON.stringify(JSON.parse(json)) + after;
      } catch {
        return whole;
      }
    })
    .replace(TAG, (_whole, tag: string, attributes: string, slash: string) => {
      const name = tag.toLowerCase();
      const list = [...attributes.matchAll(ATTRIBUTE)].map(([, key = '', value]) => {
        const attribute = key.toLowerCase();
        return value === undefined ? attribute : `${attribute}="${value.replace(/^(["'])(.*)\1$/s, '$2')}"`;
      });
      return `<${[name, ...list.sort()].join(' ')}${slash || VOID.has(name) ? '/>' : '>'}`;
    });
}

export interface BlockDifference {
  kind: 'changed' | 'only-in-wordpress' | 'only-in-article';
  /** Number of the block in WordPress, from 1. Missing for `only-in-article`. */
  block?: number;
  type: string;
  /** Excerpts of the text, around the first difference for `changed`. */
  wordpress?: string;
  article?: string;
}

export interface BlockDifferences {
  items: BlockDifference[];
  /** How many differences were left out. */
  omitted: number;
}

const MAX_DIFFERENCES = 15;
const EXCERPT = 90;
const CONTEXT = 30;

/** Compares top-level blocks by their longest common subsequence. */
export function compareBlocks(wordpress: string, article: string, max = MAX_DIFFERENCES): BlockDifferences {
  const a = visiblePieces(splitBlocks(wordpress));
  const b = visiblePieces(splitBlocks(article));
  const textA = a.map((piece) => comparable(piece.text));
  const textB = b.map((piece) => comparable(piece.text));
  // common[i][j] = length of the longest common subsequence of a[i…] and b[j…]
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const at = (i: number, j: number): number => common[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      (common[i] as number[])[j] = textA[i] === textB[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const items: BlockDifference[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && textA[i] === textB[j]) {
      i++;
      j++;
      continue;
    }
    // Everything up to the next common block: pair blocks of the same type, in order.
    const gapA: number[] = [];
    const gapB: number[] = [];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && textA[i] === textB[j])) {
      if (j < b.length && (i >= a.length || at(i, j + 1) >= at(i + 1, j))) gapB.push(j++);
      else gapA.push(i++);
    }
    for (const indexA of gapA) {
      const type = typeOf(a[indexA]);
      const own = plainText(a[indexA]);
      const position = gapB.findIndex((indexB) => typeOf(b[indexB]) === type);
      const partner = position < 0 ? undefined : gapB.splice(position, 1)[0];
      if (partner === undefined) {
        items.push({ kind: 'only-in-wordpress', block: indexA + 1, type, wordpress: excerpt(own) });
        continue;
      }
      const other = plainText(b[partner]);
      const from = Math.max(0, commonPrefix(own, other) - CONTEXT);
      items.push({ kind: 'changed', block: indexA + 1, type, wordpress: excerpt(own, from), article: excerpt(other, from) });
    }
    for (const indexB of gapB) items.push({ kind: 'only-in-article', type: typeOf(b[indexB]), article: excerpt(plainText(b[indexB])) });
  }
  return { items: items.slice(0, max), omitted: Math.max(0, items.length - max) };
}

/** One line for people. */
export function describeDifference(difference: BlockDifference): string {
  const { kind, block, type, wordpress, article } = difference;
  if (kind === 'changed') return `changed in WordPress: block ${block} ${type} – WordPress: "${wordpress}" | article: "${article}"`;
  if (kind === 'only-in-wordpress') return `only in WordPress: block ${block} ${type} – "${wordpress}"`;
  return `only in article: ${type} – "${article}"`;
}

const typeOf = (piece: ContentPiece | undefined): string => piece?.name ?? 'text without a block';

function plainText(piece: ContentPiece | undefined): string {
  return (piece?.text ?? '')
    .replace(/<!--.*?-->/gs, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&nbsp;', ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function commonPrefix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length++;
  return length;
}

function excerpt(text: string, from = 0): string {
  const part = text.slice(from);
  return (from > 0 ? '…' : '') + (part.length > EXCERPT ? `${part.slice(0, EXCERPT)}…` : part);
}