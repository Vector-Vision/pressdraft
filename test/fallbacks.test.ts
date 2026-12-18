import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { convert, detectBlocks, USED_BLOCKS } from '../src/index.js';
import type { BlockState, BlockSupport, MediaMap } from '../src/index.js';
import { error, FakeWordPress } from './fake-wordpress.js';

const fixture = (name: string): string => readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), 'utf8');
const all = (state: BlockState): BlockSupport => Object.fromEntries(USED_BLOCKS.map((name) => [name, state]));
const without = (...names: string[]): BlockSupport =>
  Object.fromEntries(USED_BLOCKS.map((name) => [name, names.some((part) => name.startsWith(`core/${part}`)) ? 'missing' : 'available']));
const blocksIn = (html: string): string[] => [...html.matchAll(/<!-- wp:([a-z-]+)/g)].map((match) => match[1] ?? '');
function converted(markdown: string, blocks: BlockSupport): { html: string; notes: string[] } {
  const notes: string[] = [];
  return { html: convert(markdown, {}, { blocks, onFallback: (note) => notes.push(String(note)) }), notes };
}

const TABS = 'Intro.\n\n:::tabs\n::tab A & B\nOne.\n\n### Inner\n\n#### Deeper\n::tab C\nTwo.\n:::';
const ACCORDION = ':::accordion\n::item Q1?\nA1.\n::item Q2?\nA2.\n:::';
const DETAILS = ':::details More\nHidden.\n:::';

describe('conversion for the blocks of a site', () => {
  it('is byte-identical to the reference when the site has them all', () => {
    const media = JSON.parse(fixture('media.json')) as MediaMap;
    const onFallback = (): void => assert.fail('nothing is to be replaced');
    const output = convert(fixture('article.md'), media, { blocks: all('available'), defaultTableLayout: 'fixed', onFallback });
    assert.ok(Buffer.from(output).equals(readFileSync(new URL('../../test/fixtures/expected-blocks.html', import.meta.url))));
  });

  it('turns tabs into groups with headings and moves the headings inside one level down', () => {
    const { html, notes } = converted(TABS, without('tab-', 'tabs'));
    assert.equal(
      html,
      `<!-- wp:paragraph -->
<p>Intro.</p>
<!-- /wp:paragraph -->

<!-- wp:group -->
<div class="wp-block-group"><!-- wp:heading {"level":3} -->
<h3 class="wp-block-heading">A &amp; B</h3>
<!-- /wp:heading -->

<!-- wp:paragraph -->
<p>One.</p>
<!-- /wp:paragraph -->

<!-- wp:heading {"level":4} -->
<h4 class="wp-block-heading">Inner</h4>
<!-- /wp:heading -->

<!-- wp:heading {"level":5} -->
<h5 class="wp-block-heading">Deeper</h5>
<!-- /wp:heading --></div>
<!-- /wp:group -->

<!-- wp:group -->
<div class="wp-block-group"><!-- wp:heading {"level":3} -->
<h3 class="wp-block-heading">C</h3>
<!-- /wp:heading -->

<!-- wp:paragraph -->
<p>Two.</p>
<!-- /wp:paragraph --></div>
<!-- /wp:group -->`,
    );
    assert.deepEqual(notes, ['Line 3: :::tabs becomes headings with their text, because the site does not have the block.']);
  });

  it('turns an accordion into details, or into headings without them', () => {
    const { html, notes } = converted(ACCORDION, without('accordion'));
    assert.deepEqual(blocksIn(html), ['details', 'paragraph', 'details', 'paragraph']);
    assert.match(html, /<summary>Q1\?<\/summary>/);
    assert.match(notes.join(), /becomes collapsible details/);
    assert.deepEqual(blocksIn(converted(ACCORDION, without('accordion', 'details')).html), ['group', 'heading', 'paragraph', 'group', 'heading', 'paragraph']);
  });

  it('gives details that replace an accordion the same form as details of their own', () => {
    const [first] = converted(ACCORDION, without('accordion')).html.split('\n\n');
    assert.ok(converted(':::details Q1?\nA1.\n:::', all('available')).html.startsWith(first ?? ''));
  });

  it('turns details into a heading when they are missing', () => {
    assert.deepEqual(blocksIn(converted(DETAILS, without('details')).html), ['group', 'heading', 'paragraph']);
  });

  it('needs every part of a container', () => {
    assert.ok(!blocksIn(converted(TABS, without('tab-panels')).html).includes('tabs'));
    assert.ok(!blocksIn(converted(ACCORDION, without('accordion-panel')).html).includes('accordion'));
  });

  it('lets a table say that it is fixed where that is not surely the default', () => {
    const table = '| a |\n|---|\n| 1 |';
    for (const defaultTableLayout of ['auto', 'unknown'] as const) {
      const html = convert(table, {}, { defaultTableLayout });
      assert.equal(html, convert(table).replace('wp:table -->', 'wp:table {"hasFixedLayout":true} -->'));
    }
  });

  it('is careful when the blocks are unknown', () => {
    for (const blocks of [all('unknown'), {}]) {
      for (const markdown of [TABS, ACCORDION, DETAILS]) {
        const { html, notes } = converted(markdown, blocks);
        assert.ok(blocksIn(html).every((name) => ['group', 'heading', 'paragraph'].includes(name)));
        assert.match(notes.join(), /it is not known whether/);
      }
    }
  });

  it('refuses a missing block that has no replacement, with the line', () => {
    const blocks = without('table');
    assert.throws(() => convert('a\n\nb\n\n| a |\n|---|\n| 1 |', {}, { blocks }), { code: 'block-unavailable', line: 5 });
    assert.throws(() => convert('a\n\n:::details T\nx\n\n| a |\n|---|\n| 1 |\n:::', {}, { blocks }), { code: 'block-unavailable', line: 6 });
    assert.equal(converted('a', blocks).html, convert('a'));
  });
});

describe('detection of the blocks', () => {
  it('reads them from the site', async () => {
    const wordpress = new FakeWordPress();
    wordpress.blockTypes = ['core/paragraph', 'core/details', 'other/tabs'];
    const { blocks, defaultTableLayout, reason } = await detectBlocks(wordpress.client);
    assert.equal(defaultTableLayout, 'auto'); // the site has no table at all
    assert.deepEqual([blocks['core/details'], blocks['core/tabs'], blocks['core/list'], reason], ['available', 'missing', 'missing', undefined]);
    assert.deepEqual(Object.keys(blocks), [...USED_BLOCKS]);
    wordpress.blockTypes.push('core/table');
    assert.equal((await detectBlocks(wordpress.client)).defaultTableLayout, 'fixed');
    wordpress.fixedTables = false;
    assert.equal((await detectBlocks(wordpress.client)).defaultTableLayout, 'auto');
  });

  it('knows nothing when the site does not tell', async () => {
    const answers = [
      (): Response => error(401, 'rest_block_type_cannot_view'),
      (): Response => error(403, 'rest_forbidden'),
      (): Response => error(404, 'rest_no_route'),
      (): Response => new Response('<html>'),
      (): Response => new Response('[]'),
      (): Response => new Response('[{"name":"core/tabs"}]'),
    ];
    for (const answer of answers) {
      const wordpress = new FakeWordPress();
      wordpress.intercept = (_method, route) => (route === '/wp/v2/block-types' ? answer() : undefined);
      const { blocks, defaultTableLayout, reason } = await detectBlocks(wordpress.client);
      assert.equal(defaultTableLayout, 'unknown');
      assert.deepEqual(new Set(Object.values(blocks)), new Set(['unknown']));
      assert.ok(reason);
    }
  });

  it('fails when the site cannot be reached', async () => {
    const wordpress = new FakeWordPress();
    wordpress.intercept = () => {
      throw new TypeError('fetch failed');
    };
    await assert.rejects(detectBlocks(wordpress.client), { code: 'network' });
  });
});
