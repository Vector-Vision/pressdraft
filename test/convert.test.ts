import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { convert, ConvertError, isAnimatedWebp } from '../src/index.js';
import type { ConvertErrorCode, MediaMap } from '../src/index.js';

// Tests run compiled, from .test-build/test/.
const fixture = (name: string): string =>
  readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), 'utf8');

const media = JSON.parse(fixture('media.json')) as MediaMap;
const lines = (...parts: string[]): string => parts.join('\n');
const count = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length;

describe('sample article', () => {
  const output = convert(fixture('article.md'), media);

  it('is byte-identical to the output of the reference converter', () => {
    const expected = readFileSync(new URL('../../test/fixtures/expected-blocks.html', import.meta.url));
    assert.equal(output, expected.toString('utf8'));
    assert.ok(Buffer.from(output, 'utf8').equals(expected));
  });

  it('has no HTML comment other than block boundaries', () => {
    assert.doesNotMatch(output.replace(/<!-- \/?wp:[^>]*-->/g, ''), /<!--/);
  });

  it('uses core blocks only', () => {
    const foreign = [...output.matchAll(/<!-- wp:([a-z0-9-]+\/)?[a-z0-9-]+/g)].filter((m) => m[1] && m[1] !== 'core/');
    assert.deepEqual(foreign, []);
  });

  it('has no inline styles', () => {
    assert.doesNotMatch(output, /style=/);
  });

  it('has a separator before every H2 and never two in a row', () => {
    const headings = count(output, /<!-- wp:heading -->/g);
    assert.ok(headings > 0);
    assert.equal(count(output, /<!-- \/wp:separator -->\s*<!-- wp:heading -->/g), headings);
    assert.doesNotMatch(output, /<!-- \/wp:separator -->\s*<!-- wp:separator/);
  });

  it('escapes [ in code, so that WordPress sees no shortcode', () => {
    assert.match(output, /&#91;Parameter/);
    assert.doesNotMatch(output, /<code>[^<]*\[/);
  });
});

describe('block attributes', () => {
  it('cannot end the block mark or look like a tag', () => {
    const output = convert(':::tabs\n::tab List<T> --> a--b-c & d\nx\n:::');
    assert.ok(output.includes('{"label":"List\\u003cT\\u003e \\u002d\\u002d\\u003e a\\u002d\\u002db-c & d"}'));
    assert.equal(JSON.parse(/tab-panel (\{.*?\}) -->/.exec(output)?.[1] ?? '').label, 'List<T> --> a--b-c & d');
  });
});

describe('separators', () => {
  it('are not added in front of an H2 that starts the article', () => {
    const output = convert('## First\n\ntext\n\n## Second');
    assert.ok(output.startsWith('<!-- wp:heading'));
    assert.equal(count(output, /<!-- wp:separator/g), 1);
  });
});

describe('images', () => {
  const animated: MediaMap = { 'images/anim.webp': { id: 7, url: 'https://example.invalid/anim.webp', animated: true } };

  it('are centred and link to the original', () => {
    const output = convert('![a](images/01-before.webp)', media);
    assert.match(output, /"align":"center"/);
    assert.match(output, /class="wp-block-image aligncenter size-full"><a href="https:\/\/example\.invalid\/01-before\.webp">/);
  });

  it('have no ID when animated, so that no srcset of still copies is added', () => {
    const output = convert('![a](images/anim.webp "Fig. 1 – x")', animated);
    assert.doesNotMatch(output, /wp-image-7|"id":7/);
    assert.match(output, /<!-- wp:image \{"sizeSlug":"full","linkDestination":"media","align":"center"\} -->/);
  });

  it('are recognized as animated by the ANIM chunk', () => {
    const webp = (chunk: string): Uint8Array =>
      Buffer.from(`RIFF\0\0\0\0WEBPVP8X\n\0\0\0\0\0\0\0\0\0\0\0\0\0${chunk}\0\0\0\0`, 'latin1');
    assert.equal(isAnimatedWebp(webp('ANIM')), true);
    assert.equal(isAnimatedWebp(webp('VP8 ')), false);
    assert.equal(isAnimatedWebp(Buffer.from('not a webp file with ANIM in it')), false);
    assert.equal(isAnimatedWebp(new Uint8Array()), false);
  });

  it('are not looked up among inherited object properties', () => {
    assert.throws(() => convert('![a](constructor)', {}), { code: 'image-not-uploaded' });
  });
});

describe('containers', () => {
  const output = convert(
    lines(
      ':::tabs', '::tab První', 'Text **1**.', '', '![a](images/01-before.webp "Fig. 1 – x")',
      '::tab Druhá', '| a | b |', '|---|---|', '| 1 | 2 |', ':::', '',
      ':::accordion', '::item Question?', 'Answer.', '::item Another?', '```powershell', ':::', '```', ':::', '',
      ':::details More', '- item', ':::',
    ),
    media,
  );

  it('tabs have a tab list and panels', () => {
    assert.ok(
      output.includes(
        '<!-- wp:tabs -->\n<div class="wp-block-tabs"><!-- wp:tab-list -->\n' +
          '<div role="tablist" class="wp-block-tab-list"><button type="button" role="tab">První</button>' +
          '<button type="button" role="tab">Druhá</button></div>',
      ),
    );
    assert.ok(
      output.includes(
        '<!-- wp:tab-panel {"label":"První"} -->\n' +
          '<section role="tabpanel" tabindex="0" class="wp-block-tab-panel"><!-- wp:paragraph -->',
      ),
    );
    assert.match(output, /wp-image-101/);
    assert.match(output, /wp:table/);
  });

  it('accordions have items, and ::: inside code does not close them', () => {
    assert.equal(count(output, /<!-- wp:accordion-item -->/g), 2);
    assert.ok(output.includes('<span class="wp-block-accordion-heading__toggle-title">Question?</span>'));
    assert.ok(
      output.includes(
        '<!-- wp:accordion-heading {"fontSize":"medium"} -->\n' +
          '<h3 class="wp-block-accordion-heading has-icon has-icon-right has-medium-font-size">',
      ),
    );
    assert.ok(output.includes('<code>:::</code>'));
  });

  it('details have a summary and content', () => {
    assert.match(
      output,
      /<!-- wp:details -->\n<details class="wp-block-details"><summary>More<\/summary><!-- wp:list -->.*<\/details>\n<!-- \/wp:details -->/s,
    );
  });

  it('use core blocks without inline styles', () => {
    assert.doesNotMatch(output, /style=/);
    assert.doesNotMatch(output, /<!-- wp:[a-z0-9-]+\//);
  });
});

describe('callouts', () => {
  it('take the class and label of the site', () => {
    const output = convert('> [!TIP]\n> text', {}, { callouts: { TIP: { className: 'my-tip', label: 'Tip' } } });
    assert.ok(output.includes('<!-- wp:group {"className":"my-tip"} -->\n<div class="wp-block-group my-tip">'));
    assert.ok(output.includes('<p><strong>Tip:</strong> text</p>'));
  });
});

describe('refused input', () => {
  const refused: [name: string, code: ConvertErrorCode, line: number, markdown: string][] = [
    ['H1', 'heading-level', 1, '# Title'],
    ['H5', 'heading-level', 1, '##### Too deep'],
    ['code without a language', 'code-without-language', 1, lines('```', '$x = 1', '```')],
    ['unclosed code', 'code-unclosed', 1, lines('```powershell', '$x = 1')],
    ['raw HTML', 'raw-html', 3, 'text\n\n<div class="pasted">text</div>'],
    ['image that was not uploaded', 'image-not-uploaded', 1, '![alt](images/missing.webp)'],
    ['image inside text', 'image-inline', 1, 'Text ![alt](images/a.webp) more'],
    ['unknown callout', 'callout-unknown', 1, '> [!DANGER]\n> careful'],
    ['unknown container', 'container-unknown', 1, ':::columns\ntext\n:::'],
    ['unclosed container', 'container-unclosed', 1, ':::details Title\ntext'],
    ['details without a title', 'details-without-title', 1, ':::details\ntext\n:::'],
    ['nested container', 'container-nested', 3, ':::tabs\n::tab A\n:::details B\nx\n:::\n:::'],
    ['H2 in a container', 'container-h2', 1, ':::tabs\n::tab A\n## Heading\n:::'],
    ['text before the first ::tab', 'container-text-before-item', 1, ':::tabs\ntext\n::tab A\nx\n:::'],
    ['::item in tabs', 'container-wrong-item', 2, ':::tabs\n::item A\nx\n:::'],
    ['error inside a container', 'raw-html', 6, 'a\n\n:::tabs\n::tab A\n\n<div>\n:::'],
  ];
  for (const [name, code, line, markdown] of refused) {
    it(name, () => {
      assert.throws(
        () => convert(markdown),
        (error) => error instanceof ConvertError && error.code === code && error.line === line,
      );
    });
  }
});

describe('edge cases match the reference converter', () => {
  // `expected` was produced by the reference converter; null means that it refuses the input.
  // One difference is on purpose: the signs < and > in block attributes are escaped, see `attributesJson`.
  const ESCAPED = 'tab label is escaped JSON';
  const cases = JSON.parse(fixture('edge-cases.json')) as { name: string; markdown: string; expected: string | null }[];
  for (const { name, markdown, expected } of cases) {
    it(name, () => {
      if (expected === null) assert.throws(() => convert(markdown, media), ConvertError);
      else if (name === ESCAPED) assert.equal(convert(markdown, media), expected.replace('<c> & `', '\\u003cc\\u003e & `'));
      else assert.equal(convert(markdown, media), expected);
    });
  }
});
