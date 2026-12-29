import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { checkArticle } from '../src/index.js';
import { parseArticle, readHeader } from '../src/workflow/header.js';

const root = await mkdtemp(path.join(tmpdir(), 'pressdraft-header-'));
after(() => rm(root, { recursive: true, force: true }));
const problemsOf = (text: string): string[] => readHeader(text).problems.map(String);

describe('the header of an article', () => {
  it('takes lists as lines under the name: indented or not, quoted, with comments and empty lines', () => {
    const { header, problems, body, bodyOffset } = readHeader(
      [
        '---',
        'title: Stations',
        'categories:',
        '- Weather',
        '- "Q&A"',
        'tags:',
        '  - one   # first',
        '',
        "  - 'two, three'",
        '  # a comment between the items',
        '  - four',
        'kategorie_x:',
        'slug: stations',
        '---',
        '',
        'Text',
      ].join('\n'),
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(Object.fromEntries(header), {
      title: 'Stations',
      categories: ['Weather', 'Q&A'],
      tags: ['one', 'two, three', 'four'],
      kategorie_x: '',
      slug: 'stations',
    });
    assert.equal(body, 'Text');
    assert.equal(bodyOffset, 15);
  });

  it('takes text over several lines: > folds them, | keeps them, plain text goes on over indented lines', () => {
    const { header, problems } = readHeader(
      [
        '---',
        'excerpt: >',
        '  The first line',
        '  and the second.',
        '',
        '  A new paragraph.',
        'note: |-',
        '  line 1',
        '  line 2',
        'title: A long title',
        '  that goes on',
        'subtitle: "quoted # not a comment"  # a comment',
        '---',
      ].join('\n'),
    );
    assert.deepEqual(problems, []);
    assert.equal(header.get('excerpt'), 'The first line and the second.\nA new paragraph.');
    assert.equal(header.get('note'), 'line 1\nline 2');
    assert.equal(header.get('title'), 'A long title that goes on');
    assert.equal(header.get('subtitle'), 'quoted # not a comment');
    assert.match(problemsOf('---\nexcerpt: a\nperex: b\n---\n')[0] ?? '', /Line 3: the header field "excerpt" is given twice/); // perex is the excerpt
  });

  it('names every wrong line with its number and the right form, all at once', () => {
    const problems = problemsOf(['---', 'title: A', '- Weather', 'this is no field', 'tags: [a', 'title: B', '---', 'Text'].join('\n'));
    assert.equal(problems.length, 4);
    assert.match(problems[0] ?? '', /^Line 3: the list item "- Weather" belongs to no field\. .*categories:.*- News/);
    assert.match(problems[1] ?? '', /^Line 4: "this is no field" is not a field of the header\. Write a field as name: value/);
    assert.match(problems[2] ?? '', /^Line 5: the list is not closed: \[a\. Write it as categories: \[News, Tips\]/);
    assert.match(problems[3] ?? '', /^Line 6: the header field "title" is given twice/);
    assert.throws(() => parseArticle(['---', 'title: A', '- x', 'y', '---'].join('\n')), /Line 3[\s\S]*Line 4/);
  });

  it('shows the whole header when there is none, and says when it is not closed', () => {
    const [missing = ''] = problemsOf('# Title\n\nText');
    assert.match(missing, /must start with a header[\s\S]*title: "Title of the article"\nslug: [\s\S]*categories: \[Existing category\][\s\S]*list_terms/);
    assert.match(problemsOf('---\ntitle: A\n\nText')[0] ?? '', /no closing --- line/);
  });

  it('is checked together with the body: one check names all problems', async () => {
    const folder = await mkdtemp(path.join(root, 'article-'));
    await writeFile(path.join(folder, 'article.md'), ['---', 'title: Stations', 'tags:', '- one', '- two', 'oops', '---', '', '# A heading of level 1', '', 'Text.'].join('\n'));
    const problems = (await checkArticle(folder)).problems.map(String);
    assert.ok(problems.some((line) => /^Line 6: "oops" is not a field/.test(line)), problems.join('\n'));
    for (const field of ['slug', 'excerpt', 'categories']) assert.ok(problems.some((line) => line.includes(`"${field}" is missing`)), field);
    assert.ok(problems.some((line) => /Line 9: Heading level H1/.test(line)), problems.join('\n'));
  });

  it('keeps a hash sign inside quotes in a list in brackets, and drops the comment after it', () => {
    const { header, problems } = readHeader('---\ntags: [News, "Part # 2", \'x #y\'] # note\ncategories: # none yet\n---\n\nText\n');
    assert.deepEqual(problems, []);
    assert.deepEqual(Object.fromEntries(header), { tags: ['News', 'Part # 2', 'x #y'], categories: '' });
  });

  it('without a header: the template and the problems of the body, without a line per missing field', async () => {
    const folder = await mkdtemp(path.join(root, 'article-'));
    await writeFile(path.join(folder, 'article.md'), '# Title\n\nText.\n');
    const problems = (await checkArticle(folder)).problems.map(String);
    assert.match(problems[0] ?? '', /must start with a header/);
    assert.ok(problems.some((line) => /Line 1: Heading level H1/.test(line)), problems.join('\n'));
    assert.ok(!problems.some((line) => /is missing/.test(line)));
  });
});
