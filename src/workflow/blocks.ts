import { createHash } from 'node:crypto';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { decodeEntities } from '../wp/html.js';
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
      if (closing) throw new WorkflowError('content-invalid', message('post.block-closing'));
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
  if (depth !== 0) throw new WorkflowError('content-invalid', message('post.block-unclosed'));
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
 * attributes (for users whose HTML it filters also `&` as `&amp;` in them), line ends.
 */
export function comparable(content: string): string {
  return content
    .replaceAll('\r\n', '\n')
    .replace(/&#0*(\d+);/g, '&#$1;')
    .replaceAll('&#91;', '[')
    .replace(BLOCK_JSON, (whole, before: string, json: string, after: string) => {
      try {
        const decode = (_key: string, value: unknown): unknown => (typeof value === 'string' ? decodeEntities(value) : value);
        return before + JSON.stringify(JSON.parse(json, decode)) + after;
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
  /** Empty for text that is in no block. */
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

/**
 * Blocks that WordPress stored differently from what it was sent, e.g. after filtering the HTML of an author:
 * fingerprint of the block as sent → as stored. Without them such a block would look edited for ever.
 */
export type StoredBlocks = ReadonlyMap<string, string>;

const fingerprint = (piece: ContentPiece): string =>
  createHash('sha256').update(comparable(piece.text)).digest('hex').slice(0, 32).toUpperCase();

/** Pairs the blocks of the sent and the stored content; only possible when their number is the same. */
export function findStoredBlocks(sent: string, stored: string): Map<string, string> {
  const pairs = new Map<string, string>();
  const a = visiblePieces(splitBlocks(sent)).map(fingerprint);
  const b = visiblePieces(splitBlocks(stored)).map(fingerprint);
  if (a.length === b.length) {
    a.forEach((own, index) => {
      const other = b[index] ?? own;
      if (own !== other) pairs.set(own, other);
    });
  }
  return pairs;
}

/** Whether the article says the same as the post. */
export function sameContent(wordpress: string, article: string, stored: StoredBlocks = new Map()): boolean {
  if (comparable(wordpress).trim() === comparable(article).trim()) return true;
  if (stored.size === 0) return false;
  const a = visiblePieces(splitBlocks(wordpress)).map(fingerprint);
  const b = visiblePieces(splitBlocks(article)).map(fingerprint);
  return a.length === b.length && b.every((own, index) => (stored.get(own) ?? own) === a[index]);
}

/** Compares top-level blocks by their longest common subsequence. */
export function compareBlocks(wordpress: string, article: string, stored: StoredBlocks = new Map(), max = MAX_DIFFERENCES): BlockDifferences {
  const a = visiblePieces(splitBlocks(wordpress));
  const b = visiblePieces(splitBlocks(article));
  const textA = a.map(fingerprint);
  const textB = b.map(fingerprint).map((own) => stored.get(own) ?? own);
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
      let own = plainText(a[indexA]);
      const position = gapB.findIndex((indexB) => typeOf(b[indexB]) === type);
      const partner = position < 0 ? undefined : gapB.splice(position, 1)[0];
      if (partner === undefined) {
        items.push({ kind: 'only-in-wordpress', block: indexA + 1, type, wordpress: excerpt(own) });
        continue;
      }
      let other = plainText(b[partner]);
      if (own === other) {
        // Only the markup differs.
        own = comparable(a[indexA]?.text ?? '');
        other = comparable(b[partner]?.text ?? '');
      }
      const from = Math.max(0, commonPrefix(own, other) - CONTEXT);
      items.push({ kind: 'changed', block: indexA + 1, type, wordpress: excerpt(own, from), article: excerpt(other, from) });
    }
    for (const indexB of gapB) items.push({ kind: 'only-in-article', type: typeOf(b[indexB]), article: excerpt(plainText(b[indexB])) });
  }
  return { items: items.slice(0, max), omitted: Math.max(0, items.length - max) };
}

/** One line for people. */
export function describeDifference({ kind, block = 0, type, wordpress = '', article = '' }: BlockDifference): Message {
  const name = type || message('difference.no-block');
  if (kind === 'changed') return message('difference.changed', { block, type: name, wordpress, article });
  if (kind === 'only-in-wordpress') return message('difference.only-in-wordpress', { block, type: name, wordpress });
  return message('difference.only-in-article', { type: name, article });
}

const typeOf = (piece: ContentPiece | undefined): string => piece?.name ?? '';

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