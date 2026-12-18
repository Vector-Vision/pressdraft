import { chooseRendering, isMissing } from './block-support.js';
import type { BlockName, BlockSupport, ContainerKind, Rendering, TableLayout } from './block-support.js';
import { ConvertError } from './errors.js';
import type { ConvertErrorCode } from './errors.js';
import { convertInline, escapeHtml } from './inline.js';
import { message } from './messages/message.js';
import type { Message } from './messages/message.js';
import { re, trim, trimEnd } from './text.js';

/** An uploaded image: both values must come from the WordPress response, never from a guess. */
export interface MediaItem {
  id: number;
  url: string;
  /** Animated images are inserted without an ID, so that WordPress adds no `srcset` of still copies. */
  animated?: boolean;
}

/** Image path as written in the Markdown → uploaded image. Without an exact match, letter case is ignored. */
export type MediaMap = Readonly<Record<string, MediaItem>>;

export type CalloutKind = 'TIP' | 'NOTE' | 'WARNING';

export interface CalloutStyle {
  /** CSS classes of the group block; the site's stylesheet gives them their look. */
  className: string;
  /** Bold label in front of the first paragraph. */
  label: string;
}

export interface ConvertOptions {
  callouts?: Partial<Record<CalloutKind, CalloutStyle>>;
  /**
   * Blocks of the site, see `detectBlocks`. A container whose blocks are missing or unknown is replaced: an accordion
   * by details, the others by headings. Without this option all blocks are taken as available.
   */
  blocks?: BlockSupport;
  /**
   * Default layout of tables on the site, `fixed` without this option. With another one the tables say themselves that
   * they are fixed; otherwise the editor would report them as invalid.
   */
  defaultTableLayout?: TableLayout;
  /** Told about every container that was replaced. */
  onFallback?: (note: Message) => void;
  /** Lines in front of the Markdown in its file, e.g. of a header; only for error messages. */
  lineOffset?: number;
}

/** An image as written in the Markdown. */
export interface ImageReference {
  path: string;
  alt: string;
  caption: string;
}

/** Defaults of the reference converter (Czech labels); sites override them through `ConvertOptions`. */
export const DEFAULT_CALLOUTS: Readonly<Record<CalloutKind, CalloutStyle>> = {
  TIP: { className: 'wpw-vsuvka wpw-vsuvka-tip', label: 'Informace navíc' },
  NOTE: { className: 'wpw-vsuvka wpw-vsuvka-poznamka', label: 'Poznámka pod čarou' },
  WARNING: { className: 'wpw-vsuvka wpw-vsuvka-upozorneni', label: 'Upozornění' },
};

interface Context {
  findMedia: (image: ImageReference) => MediaItem | undefined;
  callouts: Readonly<Record<CalloutKind, CalloutStyle>>;
  blocks: BlockSupport | undefined;
  defaultTableLayout: TableLayout;
  onFallback: ((note: Message) => void) | undefined;
  /** Added to the level of headings that end up under the heading of a replaced container. */
  headingShift: number;
}

interface ListItem {
  text: string;
  children: ListItem[];
  childrenOrdered: boolean;
}

interface Section {
  title: string;
  lines: string[];
  /** Index of the first content line. */
  start: number;
}

const BLANK = re('^\\s*$');
const COMMENT_START = re('^\\s*<!--');
const CONTAINER_START = re('^:::(\\w+)\\s*(.*)$');
const CONTAINER_END = re('^:::\\s*$');
const CONTAINER_NESTED = re('^:::\\w');
const CONTAINER_ITEM = re('^::(tab|item)\\s+(.+)$', 'i');
const CONTAINER_H2 = re('^##\\s');
const CODE_START = re('^```\\s*(\\S*)\\s*$');
const CODE_END = re('^```\\s*$');
const HEADING = re('^(#{1,6})\\s+(.+?)\\s*#*\\s*$');
const SEPARATOR_LINE = re('^\\s*(?:-{3,}|\\*{3,})\\s*$');
const IMAGE = re('^\\s*!\\[([^\\]]*)\\]\\(([^\\)\\s]+)(?:\\s+"([^"]*)")?\\)\\s*$');
const TABLE_ROW = re('^\\s*\\|.*\\|\\s*$');
const TABLE_DIVIDER = re('^\\s*\\|?\\s*:?-{3,}');
const QUOTE = re('^\\s*>');
const QUOTE_PREFIX = re('^\\s*>\\s?');
const CALLOUT = re('^\\[!(TIP|NOTE|WARNING)\\]\\s*$', 'i');
const CALLOUT_ANY = re('^\\[!(\\w+)\\]');
const LIST_ITEM = re('^(\\s*)([\\-*]|\\d+[.\\)])\\s+(.*)$');
const LIST_CONTINUATION = re('^\\s{2,}\\S');
const BLOCK_MARK = /<!-- wp:([a-z-]+)/g;
const ORDERED_MARKER = re('^\\d');
const RAW_HTML = re('^\\s*<[A-Za-z\\/]');

/**
 * Serializes block attributes; U+0085, U+2028 and U+2029 are escaped as in the reference converter. The signs `<`, `>`
 * and `--` are escaped as WordPress does it: they could end the comment, and the HTML filter for authors would take
 * e.g. the label `List<T>` for a tag and destroy the block.
 */
function attributesJson(attributes: Record<string, string | number | boolean>): string {
  return JSON.stringify(attributes).replace(
    /[\x85\u2028\u2029<>]|-(?=-)|(?<=-)-/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function block(name: string, attributes: Record<string, string | number | boolean> | null, html: string): string {
  const json = attributes ? ` ${attributesJson(attributes)}` : '';
  return `<!-- wp:${name}${json} -->\n${html}\n<!-- /wp:${name} -->`;
}

const paragraphBlock = (html: string): string => block('paragraph', null, `<p>${html}</p>`);

const SEPARATOR = block('separator', null, '<hr class="wp-block-separator has-alpha-channel-opacity"/>');

/** WordPress puts an empty line between sibling blocks, nested ones included. */
const joinBlocks = (blocks: string[]): string => blocks.join('\n\n');

function listBlock(items: ListItem[], ordered: boolean): string {
  const tag = ordered ? 'ol' : 'ul';
  const inner = items.map((item) => {
    const nested = item.children.length > 0 ? listBlock(item.children, item.childrenOrdered) : '';
    return block('list-item', null, `<li>${convertInline(item.text)}${nested}</li>`);
  });
  return block('list', ordered ? { ordered: true } : null, `<${tag} class="wp-block-list">${joinBlocks(inner)}</${tag}>`);
}

function tableCells(row: string): string[] {
  return trim(row)
    .replace(/^\|+|\|+$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => trim(cell).replaceAll('\\|', '|'));
}

function accordionItemBlock(title: string, content: string): string {
  // Font size is a theme preset: the default H3 of most themes is too large for a question.
  const heading = block(
    'accordion-heading',
    { fontSize: 'medium' },
    '<h3 class="wp-block-accordion-heading has-icon has-icon-right has-medium-font-size">' +
      '<button type="button" class="wp-block-accordion-heading__toggle">' +
      `<span class="wp-block-accordion-heading__toggle-title">${convertInline(title)}</span>` +
      '<span class="wp-block-accordion-heading__toggle-icon" aria-hidden="true">+</span></button></h3>',
  );
  const panel = block('accordion-panel', null, `<div role="region" class="wp-block-accordion-panel">${content}</div>`);
  return block('accordion-item', null, `<div class="wp-block-accordion-item">${joinBlocks([heading, panel])}</div>`);
}

function headingBlock(level: number, text: string): string {
  const html = `<h${level} class="wp-block-heading">${convertInline(text)}</h${level}>`;
  return block('heading', level === 2 ? null : { level }, html);
}

function containerBlocks(rendering: Rendering, items: { title: string; content: string }[]): string {
  switch (rendering) {
    case 'headings':
      return joinBlocks(
        items.map((item) =>
          block('group', null, `<div class="wp-block-group">${joinBlocks([headingBlock(3, item.title), item.content])}</div>`),
        ),
      );
    case 'details':
      return joinBlocks(
        items.map((item) =>
          block(
            'details',
            null,
            `<details class="wp-block-details"><summary>${convertInline(item.title)}</summary>${item.content}</details>`,
          ),
        ),
      );
    case 'accordion': {
      const inner = items.map((item) => accordionItemBlock(item.title, item.content));
      return block('accordion', null, `<div role="group" class="wp-block-accordion">${joinBlocks(inner)}</div>`);
    }
    case 'tabs': {
      const buttons = items.map((item) => `<button type="button" role="tab">${convertInline(item.title)}</button>`);
      const list = block('tab-list', null, `<div role="tablist" class="wp-block-tab-list">${buttons.join('')}</div>`);
      const panels = items.map((item) =>
        block(
          'tab-panel',
          { label: item.title },
          `<section role="tabpanel" tabindex="0" class="wp-block-tab-panel">${item.content}</section>`,
        ),
      );
      const wrapper = block('tab-panels', null, `<div class="wp-block-tab-panels">${joinBlocks(panels)}</div>`);
      return block('tabs', null, `<div class="wp-block-tabs">${joinBlocks([list, wrapper])}</div>`);
    }
  }
}

function imageBlock(item: MediaItem, altText: string, caption: string | undefined): string {
  const alt = escapeHtml(altText).replaceAll('"', '&quot;');
  const figcaption = caption ? `<figcaption class="wp-element-caption">${convertInline(caption)}</figcaption>` : '';
  const common = { sizeSlug: 'full', linkDestination: 'media', align: 'center' };
  const imageClass = item.animated ? '' : ` class="wp-image-${item.id}"`;
  return block(
    'image',
    item.animated ? common : { id: item.id, ...common },
    `<figure class="wp-block-image aligncenter size-full"><a href="${item.url}">` +
      `<img src="${item.url}" alt="${alt}"${imageClass}/></a>${figcaption}</figure>`,
  );
}

/** Converts one Markdown document, or the content of one container item. */
class DocumentConverter {
  private readonly lines: string[];
  private readonly blocks: string[] = [];
  private paragraph: string[] = [];
  private index = 0;
  /** First line of the element being converted. */
  private start = 0;

  constructor(
    markdown: string,
    private readonly context: Context,
    /** Lines of the whole document that precede this Markdown; only for error messages. */
    private readonly lineOffset = 0,
  ) {
    this.lines = markdown.replaceAll('\r\n', '\n').split('\n');
  }

  run(): string {
    while (this.index < this.lines.length) {
      this.start = this.index;
      this.step(this.line());
    }
    this.flushParagraph();
    return joinBlocks(this.blocks);
  }

  private line(index = this.index): string {
    return this.lines[index] ?? '';
  }

  private at(index: number, pattern: RegExp): boolean {
    return index < this.lines.length && pattern.test(this.line(index));
  }

  private fail(code: ConvertErrorCode, problem: Message, index = this.index): never {
    throw new ConvertError(code, this.lineOffset + index + 1, problem);
  }

  private add(html: string): void {
    this.flushParagraph();
    this.push(html);
  }

  private push(html: string): void {
    const { blocks } = this.context;
    if (blocks) {
      for (const [, name] of html.matchAll(BLOCK_MARK)) {
        const block = `core/${name}`;
        if (blocks[block as BlockName] === 'missing') {
          this.fail('block-unavailable', message('convert.block-unavailable', { block }), this.start);
        }
      }
    }
    this.blocks.push(html);
  }

  private flushParagraph(): void {
    if (this.paragraph.length === 0) return;
    const html = this.paragraph
      .map((line) => (line.endsWith('  ') ? `${convertInline(trimEnd(line))}<br>` : convertInline(trim(line))))
      .join(' ')
      .replaceAll('<br> ', '<br>');
    this.paragraph = [];
    this.push(paragraphBlock(trimEnd(html)));
  }

  /** The order of the checks is part of the syntax: the first one that matches wins. */
  private step(line: string): void {
    let match: RegExpExecArray | null;
    if (COMMENT_START.test(line)) return this.comment();
    if (BLANK.test(line)) {
      this.flushParagraph();
      this.index++;
      return;
    }
    if ((match = CONTAINER_START.exec(line))) return this.container(match[1] ?? '', trim(match[2] ?? ''));
    if ((match = CODE_START.exec(line))) return this.code(match[1] ?? '');
    if ((match = HEADING.exec(line))) return this.heading((match[1] ?? '').length, match[2] ?? '');
    if (SEPARATOR_LINE.test(line)) {
      this.add(SEPARATOR);
      this.index++;
      return;
    }
    if ((match = IMAGE.exec(line))) return this.image(match[1] ?? '', match[2] ?? '', match[3]);
    if (line.includes('![')) this.fail('image-inline', message('convert.image-inline', { text: line }));
    if (TABLE_ROW.test(line) && this.at(this.index + 1, TABLE_DIVIDER)) return this.table();
    if (QUOTE.test(line)) return this.quote();
    if ((match = LIST_ITEM.exec(line))) return this.list(ORDERED_MARKER.test(match[2] ?? ''));
    if (RAW_HTML.test(line)) this.fail('raw-html', message('convert.raw-html', { text: line }));
    this.paragraph.push(line);
    this.index++;
  }

  /** HTML comments are author's notes and never reach WordPress. */
  private comment(): void {
    this.flushParagraph();
    while (this.index < this.lines.length && !this.line().includes('-->')) this.index++;
    this.index++;
  }

  private container(name: string, title: string): void {
    const opening = this.index;
    const kind = name.toLowerCase();
    if (kind !== 'details' && kind !== 'tabs' && kind !== 'accordion') {
      this.fail('container-unknown', message('convert.container-unknown', { container: name }));
    }
    if (kind === 'details' && !title) this.fail('details-without-title', message('convert.details-without-title'));

    const rendering = chooseRendering(kind, this.context.blocks);
    const context = rendering === 'headings' ? { ...this.context, headingShift: 1 } : this.context;
    const items = this.containerSections(kind, title, opening).map((section) => {
      const raw = section.lines.join('\n');
      const markdown = trim(raw);
      if (!markdown) this.fail('container-item-empty', message('convert.container-item-empty', { container: kind, item: section.title }), section.start - 1);
      if (markdown.split('\n').some((line) => CONTAINER_H2.test(line))) {
        this.fail('container-h2', message('convert.container-h2', { container: kind }), opening);
      }
      const skipped = raw.slice(0, raw.indexOf(markdown)).split('\n').length - 1;
      const offset = this.lineOffset + section.start + skipped;
      return { title: section.title, content: new DocumentConverter(markdown, context, offset).run() };
    });
    this.add(containerBlocks(rendering, items));
    if (rendering !== kind) this.reportFallback(kind, rendering, opening);
  }

  private reportFallback(kind: ContainerKind, rendering: Rendering, opening: number): void {
    const { blocks = {}, onFallback } = this.context;
    const values = {
      container: kind,
      replacement: message(rendering === 'details' ? 'fallback.details' : 'fallback.headings'),
    };
    const problem = isMissing(kind, blocks) ? message('fallback.missing', values) : message('fallback.unknown', values);
    onFallback?.(message('convert.at-line', { line: this.lineOffset + opening + 1, problem }));
  }

  /** Reads the container up to its closing line and leaves the cursor behind it. */
  private containerSections(kind: ContainerKind, title: string, opening: number): Section[] {
    const itemName = kind === 'tabs' ? 'tab' : 'item';
    const sections: Section[] = [];
    let current: Section = { title, lines: [], start: opening + 1 };
    let inCode = false;

    for (this.index++; this.index < this.lines.length; this.index++) {
      const line = this.line();
      if (line.startsWith('```')) {
        inCode = !inCode;
      } else if (!inCode) {
        if (CONTAINER_END.test(line)) break;
        if (CONTAINER_NESTED.test(line)) this.fail('container-nested', message('convert.container-nested'));
        const item = kind === 'details' ? null : CONTAINER_ITEM.exec(line);
        if (item) {
          if (item[1]?.toLowerCase() !== itemName) {
            this.fail('container-wrong-item', message('convert.container-wrong-item', { container: kind, expected: itemName, item: item[1] ?? '' }));
          }
          if (sections.length === 0 && trim(current.lines.join(''))) {
            this.fail('container-text-before-item', message('convert.container-text-before-item', { item: itemName }), opening);
          }
          current = { title: trim(item[2] ?? ''), lines: [], start: this.index + 1 };
          sections.push(current);
          continue;
        }
      }
      current.lines.push(line);
    }

    if (this.index >= this.lines.length) {
      this.fail('container-unclosed', message('convert.container-unclosed', { container: kind }), opening);
    }
    this.index++;
    if (kind === 'details') return [current];
    if (sections.length === 0) this.fail('container-empty', message('convert.container-empty', { container: kind, item: itemName }), opening);
    return sections;
  }

  private code(language: string): void {
    const opening = this.index;
    if (!language) this.fail('code-without-language', message('convert.code-without-language'));
    const content: string[] = [];
    this.index++;
    while (this.index < this.lines.length && !CODE_END.test(this.line())) content.push(this.lines[this.index++] ?? '');
    if (this.index >= this.lines.length) this.fail('code-unclosed', message('convert.code-unclosed', { language }), opening);
    this.index++;
    // The editor escapes [ too, otherwise WordPress could take e.g. [gallery] for a shortcode.
    const code = escapeHtml(content.join('\n')).replaceAll('[', '&#91;');
    const className = `language-${language}`;
    this.add(block('code', { className }, `<pre class="wp-block-code ${className}"><code>${code}</code></pre>`));
  }

  private heading(level: number, text: string): void {
    if (level < 2 || level > 4) this.fail('heading-level', message('convert.heading-level', { level }));
    this.flushParagraph();
    // Every H2 gets a separator, except at the very start or after one the author wrote.
    if (level === 2 && this.blocks.length > 0 && this.blocks.at(-1) !== SEPARATOR) this.add(SEPARATOR);
    this.add(headingBlock(level + this.context.headingShift, text));
    this.index++;
  }

  private image(alt: string, path: string, caption: string | undefined): void {
    const item = this.context.findMedia({ path, alt, caption: caption ?? '' });
    if (!item) this.fail('image-not-uploaded', message('convert.image-not-uploaded', { path }));
    this.add(imageBlock(item, alt, caption));
    this.index++;
  }

  private table(): void {
    const cells = (tag: string, row: string): string =>
      `<tr>${tableCells(row)
        .map((cell) => `<${tag}>${convertInline(cell)}</${tag}>`)
        .join('')}</tr>`;
    const head = cells('th', this.line());
    let body = '';
    for (this.index += 2; this.at(this.index, TABLE_ROW); this.index++) body += cells('td', this.line());
    this.add(
      block(
        'table',
        this.context.defaultTableLayout === 'fixed' ? null : { hasFixedLayout: true },
        `<figure class="wp-block-table"><table class="has-fixed-layout"><thead>${head}</thead>` +
          `<tbody>${body}</tbody></table></figure>`,
      ),
    );
  }

  /** `> text` is a quote; `> [!TIP]` and its siblings are callouts, i.e. groups styled by the site. */
  private quote(): void {
    const opening = this.index;
    const content: string[] = [];
    for (; this.at(this.index, QUOTE); this.index++) content.push(this.line().replace(QUOTE_PREFIX, ''));

    const first = content[0] ?? '';
    const kind = CALLOUT.exec(first)?.[1]?.toUpperCase() as CalloutKind | undefined;
    if (kind) {
      content.shift();
    } else {
      const unknown = CALLOUT_ANY.exec(first);
      if (unknown) this.fail('callout-unknown', message('convert.callout-unknown', { callout: unknown[1] ?? '' }), opening);
    }

    const paragraphs: string[][] = [[]];
    for (const line of content) {
      if (BLANK.test(line)) paragraphs.push([]);
      else paragraphs.at(-1)?.push(trim(line));
    }
    const html = paragraphs.filter((lines) => lines.length > 0).map((lines) => convertInline(lines.join(' ')));
    if (html.length === 0) this.fail('quote-empty', message('convert.quote-empty'), opening);

    if (!kind) {
      const inner = joinBlocks(html.map(paragraphBlock));
      this.add(block('quote', null, `<blockquote class="wp-block-quote">${inner}</blockquote>`));
      return;
    }
    const { className, label } = this.context.callouts[kind];
    html[0] = `<strong>${label}:</strong> ${html[0]}`;
    const inner = joinBlocks(html.map(paragraphBlock));
    this.add(block('group', { className }, `<div class="wp-block-group ${className}">${inner}</div>`));
  }

  private list(ordered: boolean): void {
    const items: ListItem[] = [];
    let match: RegExpExecArray | null;
    while (this.index < this.lines.length && (match = LIST_ITEM.exec(this.line()))) {
      const item: ListItem = { text: match[3] ?? '', children: [], childrenOrdered: false };
      if ((match[1] ?? '').length >= 2) {
        const parent = items.at(-1);
        if (!parent) this.fail('list-orphan-item', message('convert.list-orphan-item', { text: this.line() }));
        parent.children.push(item);
        parent.childrenOrdered = ORDERED_MARKER.test(match[2] ?? '');
      } else {
        items.push(item);
      }
      this.index++;
      // Indented lines without a marker continue the item.
      while (this.at(this.index, LIST_CONTINUATION) && !LIST_ITEM.test(this.line())) {
        item.text += ` ${trim(this.line())}`;
        this.index++;
      }
    }
    this.add(listBlock(items, ordered));
  }
}

/**
 * Converts the Markdown body of an article to WordPress post content made of core blocks.
 *
 * Throws `ConvertError` on anything outside the supported syntax; it never guesses.
 */
export function convert(markdown: string, media: MediaMap = {}, options: ConvertOptions = {}): string {
  const anyCase = new Map(Object.entries(media).map(([path, item]) => [path.toLowerCase(), item]));
  const findMedia: Context['findMedia'] = ({ path }) =>
    Object.hasOwn(media, path) ? media[path] : anyCase.get(path.toLowerCase());
  return run(markdown, findMedia, options);
}

/**
 * Finds the images `convert` will need, and the error it would end with; images behind the error are not found. The
 * content has paths in place of the URLs of images.
 */
export function scanImages(
  markdown: string,
  options: ConvertOptions = {},
): { images: ImageReference[]; content: string; error: ConvertError | undefined } {
  const images: ImageReference[] = [];
  let content = '';
  try {
    content = run(markdown, (image) => (images.push(image), { id: 0, url: image.path }), options);
  } catch (error) {
    if (!(error instanceof ConvertError)) throw error;
    return { images, content, error };
  }
  return { images, content, error: undefined };
}

function run(markdown: string, findMedia: Context['findMedia'], options: ConvertOptions): string {
  const callouts = { ...DEFAULT_CALLOUTS, ...options.callouts };
  const { blocks, onFallback, defaultTableLayout = 'fixed' } = options;
  const context = { findMedia, callouts, blocks, onFallback, defaultTableLayout, headingShift: 0 };
  return new DocumentConverter(markdown, context, options.lineOffset).run();
}
