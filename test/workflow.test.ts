import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import {
  applyBlockEdit,
  checkArticle,
  compareBlocks,
  describeDifference,
  planBlockEdit,
  planUpload,
  splitBlocks,
  uploadDraft,
  WpClient,
} from '../src/index.js';
import type { PlanOptions, Target, UploadResult } from '../src/index.js';
import { comparable } from '../src/workflow/blocks.js';
import { parseArticle } from '../src/workflow/header.js';
import { error, FakeWordPress, SITE } from './fake-wordpress.js';
import type { FakePost } from './fake-wordpress.js';

const root = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
after(() => rm(root, { recursive: true }));

const HEADER = {
  title: '"Readings & you"',
  slug: 'readings',
  excerpt: '"How to read the stations."',
  categories: '[Weather, "Q&A"]',
  tags: '[Stations]',
};
const BODY = 'First paragraph.\n\n![Map](images/map.png "Fig. 1")\n\n## Steps\n\n```text\n[a]\n```\n\nLast paragraph.\n';

let wordpress: FakeWordPress;
let target: Target;
let folder: string;

function articleText(header: Record<string, string> = {}, body = BODY): string {
  const fields = Object.entries({ ...HEADER, ...header }).map(([name, value]) => `${name}: ${value}`);
  return `---\n${fields.join('\n')}\n---\n\n${body}`;
}
const write = (name: string, content: string | Uint8Array): Promise<void> => writeFile(path.join(folder, name), content);
const writeArticle = (header?: Record<string, string>, body?: string): Promise<void> => write('article.md', articleText(header, body));
const readState = async (name = 'pressdraft.json'): Promise<Record<string, Record<string, unknown>>> =>
  JSON.parse(await readFile(path.join(folder, name), 'utf8')) as Record<string, Record<string, unknown>>;

/** Plan and upload with the code of the plan. */
async function publish(options: PlanOptions = {}): Promise<UploadResult> {
  return uploadDraft(target, folder, (await planUpload(target, folder, options)).code, options);
}

/** The step fails with the code and WordPress receives no write. */
async function refused(step: () => Promise<unknown>, code: string, pattern = /./): Promise<void> {
  const before = wordpress.writes.length;
  await assert.rejects(step, (e: Error & { code?: string }) => {
    assert.equal(e.code, code, e.message);
    assert.match(e.message, pattern);
    return true;
  });
  assert.equal(wordpress.writes.length, before, 'something was written');
}

beforeEach(async () => {
  folder = await mkdtemp(path.join(root, 'article-'));
  await mkdir(path.join(folder, 'images'));
  await write('images/map.png', 'map 1');
  await writeArticle();
  wordpress = new FakeWordPress();
  target = { name: 'test', client: wordpress.client };
});

// Whatever a test did: no request may carry another status than draft.
afterEach(() => {
  for (const { body } of wordpress.writes) assert.ok(body['status'] === undefined || body['status'] === 'draft');
});

describe('article header', () => {
  it('reads values, lists, quotes and comments', () => {
    const { header, body, bodyOffset } = parseArticle(
      '\uFEFF---\r\n# note\r\ntitle: "A \\"b\\": c" # x\r\nslug: a-b   # y\r\ntags: [one, "two, three", \'four\']  # z\r\nempty: ""\r\nnone: [ ]\r\n---\r\n\r\nText\r\n',
    );
    assert.deepEqual(Object.fromEntries(header), {
      title: 'A "b": c',
      slug: 'a-b',
      tags: ['one', 'two, three', 'four'],
      empty: '',
      none: [],
    });
    assert.equal(body, 'Text\n');
    assert.equal(bodyOffset, 9);
  });

  it('refuses a missing header, an unknown line and a field given twice', () => {
    for (const text of ['Text', '---\ntitle: a\nText', '---\n- a\n---\n', '---\ntags: [a\n---\n', '---\ntitle: a\ntitulek: b\n---\n']) {
      assert.throws(() => parseArticle(text), { code: 'article-invalid' }, text);
    }
  });
});

describe('article check', () => {
  it('reports all problems at once, with the line in the file', async () => {
    await writeArticle(
      { title: '""', slug: 'Not OK' },
      '![](images/map.png)\n\n![a](images/missing.png)\n\n![a](https://www.example.invalid/a.png)\n\n![a](images/a b.png)\n\n<div>\n',
    );
    const { problems, article } = await checkArticle(folder);
    assert.equal(article, undefined);
    assert.equal(problems.length, 6, problems.join('\n'));
    assert.match(problems.join('\n'), /"title" is missing[\s\S]*slug "Not OK"[\s\S]*Line 15: An image must[\s\S]*no alternative text[\s\S]*missing\.png does not exist[\s\S]*not a URL/);
    await refused(() => planUpload(target, folder), 'article-invalid');
  });

  it('refuses an image outside the folder and of an unknown type', async () => {
    await writeFile(path.join(root, 'secret.png'), 'x');
    await write('images/a.svg', 'x');
    await writeArticle({}, '![a](../secret.png)\n\n![a](images/a.svg)\n');
    assert.match((await checkArticle(folder)).problems.join('\n'), /outside the folder[\s\S]*Unsupported image type/);
  });

  it('does not take an image in a code block or comment for an image of the article', async () => {
    await writeArticle({}, '```text\n![a](images/none.png)\n```\n\n<!--\n![a](images/none.png)\n-->\n');
    assert.deepEqual((await checkArticle(folder)).problems, []);
  });
});

describe('a new article', () => {
  it('is planned without writing anything', async () => {
    const plan = await planUpload(target, folder);
    assert.equal(plan.result, 'create');
    assert.equal(plan.postId, undefined);
    assert.match(plan.code, /^[0-9A-F]{16}$/);
    assert.deepEqual(
      plan.items.map(({ action, subject }) => `${action} ${subject}`),
      ['use category Weather', 'use category Q&A', 'use tag stations', 'use author Writer', 'upload image images/map.png', 'create post'],
    );
    assert.deepEqual(wordpress.writes, []);
    await assert.rejects(access(path.join(folder, 'pressdraft.json')));
  });

  it('is created as a draft with the values WordPress returned', async () => {
    const result = await publish();
    assert.equal(result.result, 'created');
    assert.equal(result.status, 'draft');
    const [media] = wordpress.media.values();
    assert.deepEqual(result.uploadedMedia, [media?.id]);
    assert.equal(media?.alt_text, 'Map');
    const { post } = wordpress;
    assert.equal(post.id, result.id);
    assert.equal(post.title, 'Readings & you');
    assert.deepEqual([post.categories, post.tags], [[11, 12], [21]]);
    assert.ok(post.content.includes(`"id":${media?.id}`) && post.content.includes(`${SITE}/uploads/map.png`));
    assert.doesNotMatch(post.content, /after upload/);
    const state = (await readState())['test'];
    assert.deepEqual([state?.['wp_id'], state?.['status'], state?.['modified_gmt']], [post.id, 'draft', post.modified]);
    assert.match(JSON.stringify(state?.['media']), /"images\/map\.png":\{"sha256":"[0-9A-F]{64}","id":\d+,"url":/);
  });

  it('needs the code of the current plan', async () => {
    const { code } = await planUpload(target, folder);
    await refused(() => uploadDraft(target, folder, ''), 'plan-code-missing');
    await refused(() => uploadDraft(target, folder, '0123456789ABCDEF'), 'plan-changed');
    await write('images/map.png', 'map 2');
    await refused(() => uploadDraft(target, folder, code), 'plan-changed');
  });

  it('is not created twice when the answer of WordPress got lost', async () => {
    const { code } = await planUpload(target, folder);
    const save = wordpress.rewriteOnSave;
    wordpress.rewriteOnSave = (content) => {
      wordpress.intercept = () => new Response('Bad gateway', { status: 502 });
      return save(content);
    };
    await uploadDraft(target, folder, code).catch(() => {});
    wordpress.intercept = undefined;
    await rm(path.join(folder, 'pressdraft.json'));
    await refused(() => planUpload(target, folder), 'slug-taken', /\(draft\)/);
  });
});

describe('the plan code', () => {
  it('is the same for the same plan and differs for anything that would be written', async () => {
    await publish();
    const codes = new Set<string>();
    const add = async (change?: () => Promise<void> | void, options?: PlanOptions): Promise<void> => {
      await change?.();
      const { code } = await planUpload(target, folder, options);
      assert.equal((await planUpload(target, folder, options)).code, code);
      assert.ok(code && !codes.has(code), 'the code did not change');
      codes.add(code);
    };
    await add();
    await add(() => writeArticle({ title: 'Other' }));
    await add(() => writeArticle({ slug: 'other' }));
    await add(() => writeArticle({ excerpt: 'Other' }));
    await add(() => writeArticle({ categories: '[Weather]' }));
    await add(() => writeArticle({ tags: '[]' }));
    await add(() => writeArticle({ tags: '[Stations, snow]' }), { createTags: true });
    await add(() => writeArticle({}, `${BODY}\nMore.\n`));
    await add(() => writeArticle({ featured_image: 'images/map.png' }));
    await add(() => write('images/map.png', 'map 2'));
    await add(() => void (target = { ...target, author: 'eva' }));
  });

  it('differs between targets', async () => {
    const { code } = await planUpload(target, folder);
    assert.notEqual((await planUpload({ ...target, name: 'production' }, folder)).code, code);
  });
});

describe('uploading again', () => {
  it('writes nothing when nothing changed', async () => {
    const first = await publish();
    const writes = wordpress.writes.length;
    assert.equal((await planUpload(target, folder)).result, 'unchanged');
    const again = await publish();
    assert.deepEqual([again.result, again.id, again.acceptedWordpressEdit], ['unchanged', first.id, false]);
    assert.equal(wordpress.writes.length, writes);
  });

  it('updates the same post and reuses its images', async () => {
    const first = await publish();
    await writeArticle({ title: 'Other' }, `${BODY}\nMore.\n`);
    assert.deepEqual((await planUpload(target, folder)).changes, ['title', 'content']);
    const second = await publish();
    assert.deepEqual([second.result, second.id, second.uploadedMedia], ['updated', first.id, []]);
    assert.equal(wordpress.posts.size, 1);
    assert.equal(wordpress.media.size, 1);
    assert.equal(wordpress.writes.at(-1)?.body['status'], undefined);
  });

  it('uploads an image again only when the file changed or WordPress lost it', async () => {
    await publish();
    await write('images/map.png', 'map 2');
    assert.equal((await publish()).uploadedMedia.length, 1);
    wordpress.media.clear();
    const plan = await planUpload(target, folder);
    assert.ok(plan.items.some((item) => item.action === 'upload' && String(item.detail) === 'no longer in WordPress'));
  });

  it('recognizes a renamed image by its content', async () => {
    await publish();
    await write('images/plan.png', 'map 1');
    await writeArticle({}, BODY.replace('map.png', 'plan.png'));
    assert.equal((await planUpload(target, folder)).result, 'unchanged');
  });

  it('does not upload an image again after a failure of the post', async () => {
    wordpress.intercept = (method, route) => (method === 'POST' && route === '/wp/v2/posts' ? error(500, 'db') : undefined);
    await assert.rejects(publish(), { code: 'http' });
    wordpress.intercept = undefined;
    assert.deepEqual((await publish()).uploadedMedia, []);
    assert.equal(wordpress.media.size, 1);
  });

  it('ignores the notation WordPress stores', async () => {
    wordpress.rewriteOnSave = (content) =>
      content
        .replaceAll('&#91;', '&#091;')
        .replaceAll('"/>', '" />')
        .replace(/<img src="([^"]*)" alt="([^"]*)" class="([^"]*)"/g, '<img class="$3" alt="$2" src="$1"')
        .replace('"label":"a--b"', '"label":"a\\u002d\\u002db"')
        .replaceAll('\n', '\r\n');
    await writeArticle({}, `${BODY}\n:::tabs\n::tab a--b\nText\n:::\n`);
    await publish();
    Object.assign(wordpress.post, { title: 'Readings &amp; you' });
    const plan = await planUpload(target, folder);
    assert.deepEqual([plan.result, plan.changes], ['unchanged', []]);
  });

  it('refuses a deleted post, a post in the trash and a damaged state file', async () => {
    await publish();
    wordpress.post.status = 'trash';
    await refused(() => planUpload(target, folder), 'post-trashed');
    wordpress.posts.clear();
    await refused(() => planUpload(target, folder), 'post-missing');
    for (const text of ['{', '[]', '{"test":{"wp_id":"5"}}', '{"test":{"media":{"a.png":{"id":1}}}}']) {
      await write('pressdraft.json', text);
      await refused(() => planUpload(target, folder), 'state-invalid');
    }
  });

  it('returns a pending post to draft', async () => {
    await publish();
    wordpress.post.status = 'pending';
    assert.deepEqual((await planUpload(target, folder)).changes, ['status']);
    assert.equal((await publish()).status, 'draft');
  });

  it('stops when somebody saves the post while the images are being uploaded', async () => {
    await publish();
    await write('images/map.png', 'map 2');
    const { code } = await planUpload(target, folder);
    wordpress.intercept = (method, route) => {
      if (method === 'POST' && route === '/wp/v2/media') wordpress.editByHand({ title: 'By hand' });
      return undefined;
    };
    await assert.rejects(uploadDraft(target, folder, code), { code: 'plan-changed' });
    assert.equal(wordpress.post.title, 'By hand');
  });
});

describe('drafts only', () => {
  it('refuses another status in the options and in the article', async () => {
    for (const status of ['publish', 'future', 'private', 'pending']) {
      const options = { status } as unknown as PlanOptions;
      await refused(() => planUpload(target, folder, options), 'status-not-draft');
      await refused(() => uploadDraft(target, folder, '0'.repeat(16), options), 'status-not-draft');
    }
    await writeArticle({ status: 'publish' });
    await refused(() => planUpload(target, folder), 'status-not-draft');
    await writeArticle({ status: 'draft' });
    assert.equal((await planUpload(target, folder)).result, 'create');
  });

  for (const status of ['publish', 'future', 'private']) {
    it(`never overwrites a post with the status ${status}`, async () => {
      await publish();
      wordpress.post.status = status;
      await writeArticle({ title: 'Other' }, `${BODY}\nMore.\n`);
      for (const options of [{}, { overwrite: true }]) {
        const plan = await planUpload(target, folder, options);
        assert.deepEqual([plan.result, plan.code, plan.changes], ['published', '', ['title', 'content']]);
        assert.deepEqual(plan.differences.items.map((item) => String(describeDifference(item))), ['only in article: paragraph – "More."']);
        await refused(() => uploadDraft(target, folder, plan.code, options), 'published');
      }
    });
  }
});

describe('an edit made in WordPress', () => {
  const edited = (): string => wordpress.post.content.replace('Last paragraph.', 'Last paragraph, proofread.');

  it('is kept and described, not reported as an error', async () => {
    const first = await publish();
    wordpress.editByHand({ content: edited() });
    const plan = await planUpload(target, folder);
    assert.deepEqual([plan.result, plan.code], ['edited-in-wordpress', '']);
    assert.deepEqual(plan.wordpressEdit, { at: wordpress.post.modified, by: 'Eva' });
    assert.notEqual(plan.wordpressEdit?.at, first.modified);
    assert.deepEqual(plan.differences.items.map((item) => String(describeDifference(item))), [
      'changed in WordPress: block 6 paragraph – WordPress: "Last paragraph, proofread." | article: "Last paragraph."',
    ]);
    await refused(() => uploadDraft(target, folder, plan.code), 'edited-in-wordpress', /This is fine/);
    await refused(() => uploadDraft(target, folder, '0123456789ABCDEF'), 'edited-in-wordpress');
  });

  it('has no known editor when the last revision is older than the change', async () => {
    await publish();
    wordpress.editByHand({ content: edited() });
    Object.assign(wordpress.post, { categories: [11], modified: wordpress.tick() });
    const plan = await planUpload(target, folder);
    assert.deepEqual(plan.wordpressEdit, { at: wordpress.post.modified, by: undefined });
  });

  it('is accepted once the article contains it', async () => {
    await publish();
    wordpress.editByHand({ content: edited() });
    await writeArticle({}, BODY.replace('Last paragraph.', 'Last paragraph, proofread.'));
    const plan = await planUpload(target, folder);
    assert.equal(plan.result, 'unchanged');
    assert.equal(plan.wordpressEdit?.by, 'Eva');
    const writes = wordpress.writes.length;
    assert.equal((await uploadDraft(target, folder, plan.code)).acceptedWordpressEdit, true);
    assert.equal(wordpress.writes.length, writes);
    assert.equal((await readState())['test']?.['modified_gmt'], wordpress.post.modified);
    assert.equal((await planUpload(target, folder)).wordpressEdit, undefined);
  });

  it('is replaced only when asked for explicitly, in the plan and in the upload', async () => {
    await publish();
    wordpress.editByHand({ content: edited() });
    const plan = await planUpload(target, folder, { overwrite: true });
    assert.equal(plan.result, 'update');
    assert.ok(plan.items.some((item) => item.action === 'overwrite' && String(item.detail).includes('Eva')));
    await refused(() => uploadDraft(target, folder, plan.code), 'edited-in-wordpress');
    await uploadDraft(target, folder, plan.code, { overwrite: true });
    assert.doesNotMatch(wordpress.post.content, /proofread/);
  });
});

describe('the edit of one block', () => {
  const FOREIGN = '<!-- wp:shop/price {"id":5,"x":"a--b"} /-->\n\nloose <b>text</b>\n\n<!-- wp:shop/box -->\n<DIV  class=box>\n<!-- wp:paragraph -->\n<p>in</p>\n<!-- /wp:paragraph --></DIV>\n<!-- /wp:shop/box -->';
  const edit = { find: 'First paragraph.', markdown: 'Changed **here**.' };

  it('changes a published post and keeps every other byte', async () => {
    await publish();
    wordpress.editByHand({ status: 'publish', content: `${wordpress.post.content}\n\n${FOREIGN}\n` });
    const before = wordpress.post.content;
    const plan = await planBlockEdit(target, folder, edit);
    assert.deepEqual([plan.postStatus, plan.block], ['publish', { number: 1, count: 9, type: 'paragraph' }]);
    assert.equal(plan.original, '<!-- wp:paragraph -->\n<p>First paragraph.</p>\n<!-- /wp:paragraph -->');
    const result = await applyBlockEdit(target, folder, edit, plan.code);
    assert.deepEqual([result.status, result.otherBlocksUnchanged], ['publish', true]);
    assert.equal(wordpress.post.content, before.replace('First paragraph.', 'Changed <strong>here</strong>.'));
    assert.deepEqual(Object.keys(wordpress.writes.at(-1)?.body ?? {}), ['content']);
  });

  it('finds the block by the number from the differences and can insert behind it', async () => {
    await publish();
    const plan = await planBlockEdit(target, folder, { block: 6, markdown: 'More.', action: 'insert-after' });
    assert.match(plan.original, /Last paragraph/);
    await applyBlockEdit(target, folder, { block: 6, markdown: 'More.', action: 'insert-after' }, plan.code);
    assert.match(wordpress.post.content, /Last paragraph\.<\/p>\n<!-- \/wp:paragraph -->\n\n<!-- wp:paragraph -->\n<p>More\.<\/p>/);
  });

  it('can use an image uploaded with the article', async () => {
    await publish();
    const change = { find: 'First paragraph.', markdown: '![Again](images/map.png)' };
    const { code } = await planBlockEdit(target, folder, change);
    await applyBlockEdit(target, folder, change, code);
    assert.equal(wordpress.post.content.split('/uploads/map.png"><img').length, 3);
    await refused(() => planBlockEdit(target, folder, { ...change, markdown: '![x](images/new.png)' }), 'image-not-uploaded');
  });

  it('refuses an unclear or impossible request', async () => {
    await refused(() => planBlockEdit(target, folder, edit), 'post-missing');
    await publish();
    wordpress.editByHand({ content: `${wordpress.post.content}\n\n${FOREIGN}` });
    const plan = (request: object): (() => Promise<unknown>) => () => planBlockEdit(target, folder, { markdown: 'x', ...request });
    await refused(plan({}), 'block-request-invalid');
    await refused(plan({ find: 'a', block: 1 }), 'block-request-invalid');
    await refused(plan({ find: '' }), 'block-request-invalid');
    await refused(plan({ block: 1, markdown: '<!-- x -->' }), 'block-request-invalid');
    await refused(plan({ block: 1, action: 'delete' }), 'block-request-invalid');
    await refused(plan({ find: 'paragraph.' }), 'block-ambiguous', /\(1, 6\)/);
    await refused(plan({ find: 'nowhere' }), 'block-not-found');
    await refused(plan({ block: 0 }), 'block-not-found');
    await refused(plan({ block: 99 }), 'block-not-found');
    await refused(plan({ block: 8 }), 'block-not-found', /text without a block/);
  });

  it('is refused when the post changed after the plan', async () => {
    await publish();
    const { code } = await planBlockEdit(target, folder, edit);
    wordpress.editByHand({ title: 'By hand' });
    await refused(() => applyBlockEdit(target, folder, edit, code), 'plan-changed');
  });

  it('is refused when the post changes between the last plan and the write', async () => {
    await publish();
    const { code } = await planBlockEdit(target, folder, edit);
    let reads = 0;
    wordpress.intercept = (method, route) => {
      if (method === 'GET' && route === `/wp/v2/posts/${wordpress.post.id}` && ++reads === 2) wordpress.editByHand({ title: 'By hand' });
      return undefined;
    };
    await refused(() => applyBlockEdit(target, folder, edit, code), 'plan-changed', /a moment ago/);
  });

  it('remembers an edit made in WordPress, so that an upload cannot overwrite it', async () => {
    await publish();
    wordpress.editByHand({ content: wordpress.post.content.replace('Last', 'Very last') });
    const editedAt = wordpress.post.modified;
    const plan = await planBlockEdit(target, folder, edit);
    assert.equal(plan.wordpressEdit?.by, 'Eva');
    await applyBlockEdit(target, folder, edit, plan.code);
    assert.match(wordpress.post.content, /Changed[\s\S]*Very last/);
    const state = (await readState())['test'];
    assert.deepEqual([state?.['wordpress_edit'], state?.['modified_gmt']], [editedAt, wordpress.post.modified]);

    assert.equal((await planUpload(target, folder)).result, 'edited-in-wordpress');
    await writeArticle({}, BODY.replace('First paragraph.', edit.markdown).replace('Last', 'Very last'));
    assert.equal((await planUpload(target, folder)).result, 'unchanged');
    assert.equal((await publish()).acceptedWordpressEdit, true);
    assert.equal((await readState())['test']?.['wordpress_edit'], undefined);
  });

  it('reports when WordPress changed other blocks', async () => {
    await publish();
    wordpress.rewriteOnSave = (content) => content.replace('Last', 'Lost');
    const { code } = await planBlockEdit(target, folder, edit);
    assert.equal((await applyBlockEdit(target, folder, edit, code)).otherBlocksUnchanged, false);
  });
});

describe('categories, tags and the author', () => {
  it('only existing categories are used', async () => {
    await writeArticle({ categories: '[Cooking]' });
    await refused(() => planUpload(target, folder, { createTags: true }), 'category-missing', /Cooking/);
    await writeArticle({ categories: '[News]' });
    await refused(() => planUpload(target, folder), 'term-ambiguous', /news, weather-news/);
    await writeArticle({ categories: '[weather-news]' });
    await publish();
    assert.deepEqual(wordpress.post.categories, [14]);
  });

  it('a new tag is created only when allowed, and the plan lists it', async () => {
    await writeArticle({ tags: '[Stations, Snow, snow]' });
    await refused(() => planUpload(target, folder), 'tag-missing', /Snow/);
    const plan = await planUpload(target, folder, { createTags: true });
    assert.deepEqual(plan.items.filter((item) => item.action === 'create').map((item) => String(item.subject)), ['tag Snow', 'post']);
    await refused(() => uploadDraft(target, folder, plan.code), 'tag-missing');
    await uploadDraft(target, folder, plan.code, { createTags: true });
    assert.equal(wordpress.tags.length, 2);
    assert.deepEqual(wordpress.post.tags, [21, wordpress.tags[1]?.id]);
    assert.equal((await planUpload(target, folder)).result, 'unchanged');
  });

  it('the author is set, also for Co-Authors Plus', async () => {
    target.author = 'eva';
    await publish();
    assert.deepEqual([wordpress.post.author, wordpress.post.coauthors], [1, []]);
    wordpress.coauthors = [{ id: 31, slug: 'cap-eva' }];
    assert.deepEqual((await planUpload(target, folder)).changes, ['author']);
    await publish();
    assert.deepEqual(wordpress.post.coauthors, [31]);
    target.author = 'nobody';
    await refused(() => planUpload(target, folder), 'author-missing');
    wordpress.canEditOthers = false; // an author that does not exist is refused also without the right to set it
    await refused(() => planUpload(target, folder), 'author-missing');
  });

  it('the signed-in user is named as the author', async () => {
    target.author = 'writer';
    const plan = await planUpload(target, folder);
    assert.ok(plan.items.some((item) => item.action === 'use' && String(item.subject) === 'author Writer'));
    assert.doesNotMatch(plan.warnings.map(String).join(), /author/);
  });

  it('the plan always names the author and says truthfully what an update does with it', async () => {
    const line = async (): Promise<string[]> =>
      (await planUpload(target, folder)).items
        .filter((item) => String(item.subject).startsWith('author'))
        .map((item) => `${item.action} ${String(item.subject)}: ${String(item.detail)}`);
    // Nobody has chosen an author: the signed-in user, and the plan says so.
    assert.deepEqual(await line(), ['use author Writer: the signed-in user; no other author is set']);
    await publish();
    assert.equal(wordpress.post.author, 2);
    assert.deepEqual(await line(), ['unchanged author Writer: the signed-in user; no other author is set']);
    // Somebody made Eva the author in WordPress: an update without an author in the profile keeps her.
    wordpress.post.author = 1;
    await writeArticle({ title: 'Changed' });
    assert.deepEqual(await line(), ['keep author Eva: as set in WordPress; the upload does not change the author']);
    await publish();
    assert.equal(wordpress.post.author, 1);
    // The profile names another author than the post has: the update changes it, and the plan says from whom.
    wordpress.post.author = 2;
    target.author = 'eva';
    assert.deepEqual(await line(), ['update author Eva: user 1; instead of Writer']);
    await publish();
    assert.equal(wordpress.post.author, 1);
    assert.deepEqual(await line(), ['unchanged author Eva: user 1']);
  });

  it('an update keeps the author when the account may not set another one', async () => {
    await publish();
    target.author = 'eva';
    wordpress.canEditOthers = false;
    await writeArticle({ title: 'Changed' });
    const plan = await planUpload(target, folder);
    assert.ok(plan.items.some((item) => item.action === 'skip' && String(item.subject) === 'author Eva'));
    assert.match(plan.warnings.map(String).join(), /keeps its author Writer; set the author Eva in WordPress/);
  });

  it('the author is left alone without the right to set it', async () => {
    target.author = 'eva';
    wordpress.canEditOthers = false;
    const plan = await planUpload(target, folder);
    assert.ok(plan.items.some((item) => item.action === 'skip' && String(item.subject) === 'author Eva'));
    assert.match(plan.warnings.map(String).join(), /set the author Eva in WordPress/);
    await publish();
    assert.equal(wordpress.post.author, 2);
  });
});

describe('the featured image', () => {
  const addMedia = (id: number): void => void wordpress.media.set(id, { id, source_url: `${SITE}/uploads/${id}.png`, alt_text: '', title: String(id), date_gmt: '2030-01-01T00:00:00' });

  it('comes from the category, or from the fallback', async () => {
    addMedia(51);
    addMedia(52);
    target.featuredImages = { byCategory: { weather: 51 }, fallback: 52 };
    await publish();
    assert.equal(wordpress.post.featured_media, 51);
    await writeArticle({ categories: '["Q&A"]' });
    await publish();
    assert.equal(wordpress.post.featured_media, 52);
  });

  it('can be a media ID; a missing one is a warning and the current image stays', async () => {
    addMedia(51);
    await writeArticle({ featured_image: '51' });
    await publish();
    assert.equal(wordpress.post.featured_media, 51);
    await writeArticle({ featured_image: '99' });
    const plan = await planUpload(target, folder);
    assert.equal(plan.result, 'unchanged');
    assert.match(plan.warnings.join(), /media 99/);
  });

  it('can be a file, also one that the text uses', async () => {
    await write('images/cover.png', 'cover');
    await writeArticle({ featured_image: 'images/cover.png' });
    const first = await publish();
    assert.equal(first.uploadedMedia.length, 2);
    assert.equal(wordpress.post.featured_media, first.uploadedMedia[1]);
    assert.equal((await planUpload(target, folder)).result, 'unchanged');
    await writeArticle({ featured_image: 'images/map.png' });
    assert.deepEqual((await publish()).uploadedMedia, []);
    assert.equal(wordpress.post.featured_media, first.uploadedMedia[0]);
  });
});

describe('articles in the older Czech format', () => {
  beforeEach(async () => {
    await rm(path.join(folder, 'article.md'));
    await write(
      'clanek.md',
      `---\ntitulek: "Readings & you"\nslug: "readings"\nperex: "How to read the stations."\ntyp: navod            # kind\nkategorie: [Weather, Q&A]   # existing only\nstitky: [stations]\nnahled: auto\nstav: draft\ndatum: ""\noverena: "2030-01-01"\nserie: ""\ndil: 0\nskript: ""\n---\n\n${BODY}`,
    );
  });

  it('get a state file in the same format', async () => {
    const { id } = await publish();
    const state = (await readState('publikace.json'))['test'];
    assert.equal(state?.['wp_id'], id);
    assert.ok(state?.['nahrano']);
    await assert.rejects(access(path.join(folder, 'pressdraft.json')));
  });

  it('continue with an existing state file, and other data in it stays', async () => {
    const created = await publish();
    const { test: entry } = await readState('publikace.json');
    const other = { wp_id: 77, status: 'draft', media: {}, korektura: '2030-01-01T00:00:00' };
    await write('publikace.json', `\uFEFF${JSON.stringify({ test: { ...entry, note: 'x' }, produkce: other })}`);

    assert.equal((await planUpload(target, folder)).result, 'unchanged');
    wordpress.editByHand({ content: wordpress.post.content.replace('Last', 'Very last') });
    const editedAt = wordpress.post.modified;
    const edit = { find: 'First paragraph.', markdown: 'Changed.' };
    await applyBlockEdit(target, folder, edit, (await planBlockEdit(target, folder, edit)).code);
    const state = await readState('publikace.json');
    assert.equal(state['test']?.['korektura'], editedAt);
    assert.equal(state['test']?.['wordpress_edit'], undefined);
    assert.deepEqual([state['test']?.['note'], state['test']?.['wp_id']], ['x', created.id]);
    assert.deepEqual(state['produkce'], other);
    assert.equal((await planUpload(target, folder)).result, 'edited-in-wordpress');
    await assert.rejects(access(path.join(folder, 'pressdraft.json')));
  });

  it('must not be mixed with the new files', async () => {
    await write('publikace.json', '{}');
    await write('pressdraft.json', '{}');
    await refused(() => planUpload(target, folder), 'state-invalid', /both/);
    await writeArticle();
    await refused(() => planUpload(target, folder), 'article-invalid', /both/);
  });
});

describe('blocks', () => {
  const p = (text: string): string => `<!-- wp:paragraph -->\n<p>${text}</p>\n<!-- /wp:paragraph -->`;

  it('are split without losing a byte', () => {
    const content = `classic <p>text</p>\n${p('a')}\r\n\r\n<!-- wp:more /-->\n\n<!-- wp:group {"a":{"b":1}} -->\n<div>${p('b')}<!-- wp:spacer /--></div>\n<!-- /wp:group -->\n \n`;
    const pieces = splitBlocks(content);
    assert.equal(pieces.map((piece) => piece.text).join(''), content);
    assert.deepEqual(pieces.map((piece) => piece.name), [undefined, 'paragraph', undefined, 'more', undefined, 'group', undefined]);
    assert.deepEqual(splitBlocks(''), []);
  });

  it('with unbalanced marks are refused', () => {
    for (const content of ['<!-- wp:group -->', '<!-- /wp:group -->', `${p('a')}<!-- /wp:paragraph -->`]) {
      assert.throws(() => splitBlocks(content), { code: 'content-invalid' });
    }
  });

  it('are compared by meaning, not by notation', () => {
    assert.equal(comparable('<img src="a" alt=\'b\' />'), comparable('<IMG alt="b" src=a>'));
    assert.equal(comparable('&#091;a]'), comparable('[a]'));
    assert.equal(comparable('<!-- wp:x {"a":"\\u003cb\\u003e"} -->'), comparable('<!-- wp:x {"a":"<b>"} -->'));
    assert.notEqual(comparable('<img alt="b">'), comparable('<img alt="B">'));
    assert.notEqual(comparable('a b'), comparable('a  b'));
  });

  it('show what was changed, added and removed', () => {
    const h = '<!-- wp:heading -->\n<h2>T</h2>\n<!-- /wp:heading -->';
    const { items, omitted } = compareBlocks([p('a'), h, p('new'), p('c')].join('\n\n'), [p('a'), p('b'), h, p('c'), p('d')].join('\n\n'));
    assert.equal(omitted, 0);
    assert.deepEqual(items.map((item) => String(describeDifference(item))), [
      'only in article: paragraph – "b"',
      'only in WordPress: block 3 paragraph – "new"',
      'only in article: paragraph – "d"',
    ]);
  });

  it('show a long text around the first difference', () => {
    const long = 'x'.repeat(200);
    const [item] = compareBlocks(p(`${long}A${long}`), p(`${long}B${long}`)).items;
    assert.equal(item?.wordpress, `…${'x'.repeat(30)}A${'x'.repeat(59)}…`);
    assert.equal(item?.article, `…${'x'.repeat(30)}B${'x'.repeat(59)}…`);
  });

  it('show at most 15 differences', () => {
    const many = (prefix: string): string => Array.from({ length: 20 }, (_, i) => p(`${prefix}${i}`)).join('\n\n');
    const { items, omitted } = compareBlocks(many('a'), many('b'));
    assert.deepEqual([items.length, omitted], [15, 5]);
    assert.ok(items.every((item, i) => item.kind === 'changed' && item.block === i + 1));
  });
});

describe('a write whose answer is not recorded', () => {
  it('refused by WordPress (4xx): nothing was made, nothing stays pending', async () => {
    wordpress.intercept = (method, route) => (method === 'POST' && route === '/wp/v2/posts' ? error(400, 'rest_invalid_param') : undefined);
    await assert.rejects(publish(), { code: 'http' });
    assert.equal((await readState())['test']?.['pending'], undefined);
    wordpress.intercept = undefined;
    assert.equal((await publish()).result, 'created');
    assert.equal(wordpress.posts.size, 1);
  });

  it('answered with an error of the server after the draft was made: the next upload takes it over at once', async () => {
    // A hook fails after the insert.
    wordpress.failAfter = (method, route) => method === 'POST' && route === '/wp/v2/posts';
    await assert.rejects(publish(), { code: 'http' });
    wordpress.failAfter = undefined;
    const pending = (await readState())['test']?.['pending'] as { settled?: boolean }[];
    assert.equal(pending[0]?.settled, true);
    const plan = await planUpload(target, folder);
    assert.equal(plan.takenOver, true);
    assert.equal(plan.postId, wordpress.post.id);
    await uploadDraft(target, folder, plan.code);
    assert.equal(wordpress.posts.size, 1);
    assert.equal((await readState())['test']?.['wp_id'], wordpress.post.id);
  });

  it('two drafts with the slug are not guessed between: the user keeps one', async () => {
    wordpress.hangAfter = (method, route) => method === 'POST' && route === '/wp/v2/posts';
    const quick = { ...target, client: new WpClient({ url: SITE, restPath: '?rest_route=', fetch: wordpress.fetch, timeoutMs: 100 }) };
    await assert.rejects(uploadDraft(quick, folder, (await planUpload(quick, folder)).code), { code: 'timeout' });
    wordpress.hangAfter = undefined;
    await wordpress.client.post('/wp/v2/posts', { title: 'Copy', slug: 'readings', status: 'draft' });
    await refused(() => planUpload(target, folder), 'upload-interrupted', /several .*: \d+, \d+/);
  });
});

describe('a draft taken over from an interrupted upload', () => {
  /** The upload stops after WordPress made the draft: its answer never comes. */
  async function interruptCreate(): Promise<void> {
    wordpress.hangAfter = (method, route) => method === 'POST' && route === '/wp/v2/posts';
    const quick = { ...target, client: new WpClient({ url: SITE, restPath: '?rest_route=', fetch: wordpress.fetch, timeoutMs: 100 }) };
    await assert.rejects(uploadDraft(quick, folder, (await planUpload(quick, folder)).code), { code: 'timeout' });
    wordpress.hangAfter = undefined;
    assert.equal(wordpress.posts.size, 1);
  }

  const edits: [string, () => Partial<FakePost>][] = [
    ['content', () => ({ content: wordpress.post.content.replace('First paragraph.', 'First paragraph, corrected.') })],
    ['title', () => ({ title: 'Readings, corrected' })],
    ['excerpt', () => ({ excerpt: 'A corrected excerpt.' })],
    ['categories', () => ({ categories: [...wordpress.post.categories, 99] })],
    ['tags', () => ({ tags: [] })],
  ];
  for (const [field, change] of edits) {
    it(`and edited in WordPress (${field}) is never overwritten`, async () => {
      await interruptCreate();
      const edited = change();
      wordpress.editByHand(edited);
      const plan = await planUpload(target, folder);
      assert.equal(plan.result, 'edited-in-wordpress');
      assert.equal(plan.takenOver, true);
      assert.ok(plan.wordpressEdit?.at);
      if (field === 'content') assert.ok(plan.differences.items.length > 0);
      await refused(() => uploadDraft(target, folder, plan.code || '0000000000000000'), 'edited-in-wordpress');
      assert.deepEqual(Object.fromEntries(Object.keys(edited).map((key) => [key, wordpress.post[key as keyof FakePost]])), edited);
    });
  }

  it('unedited, with the article changed meanwhile: the update goes on', async () => {
    await interruptCreate();
    await writeArticle({}, `${BODY}\nAdded later.\n`);
    const plan = await planUpload(target, folder);
    assert.deepEqual([plan.result, plan.wordpressEdit], ['update', undefined]);
    assert.equal((await uploadDraft(target, folder, plan.code)).result, 'updated');
    assert.equal(wordpress.posts.size, 1);
    assert.match(wordpress.post.content, /Added later/);
  });

  it('edited, and the edit taken into the article: recorded as accepted, then known', async () => {
    await interruptCreate();
    wordpress.editByHand({ title: 'Readings, corrected' });
    await writeArticle({ title: '"Readings, corrected"' });
    const plan = await planUpload(target, folder);
    assert.equal(plan.result, 'unchanged');
    assert.ok(plan.wordpressEdit);
    const done = await uploadDraft(target, folder, plan.code);
    assert.deepEqual([done.result, done.acceptedWordpressEdit], ['unchanged', true]);
    const state = (await readState())['test'];
    assert.deepEqual([state?.['wp_id'], state?.['pending']], [wordpress.post.id, undefined]);
    assert.equal((await planUpload(target, folder)).wordpressEdit, undefined);
  });

  it('without a fingerprint of what was sent, it counts as edited', async () => {
    await interruptCreate();
    const file = path.join(folder, 'pressdraft.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    delete saved.test.pending[0].sent;
    await writeFile(file, JSON.stringify(saved));
    await writeArticle({}, `${BODY}\nAdded later.\n`);
    assert.equal((await planUpload(target, folder)).result, 'edited-in-wordpress');
  });
});

describe('an image taken over from an interrupted upload', () => {
  /** WordPress stored the image, but the answer never came: the texts were never sent. */
  async function interruptedImage(texts: { alt_text?: string; caption?: string } = {}): Promise<number> {
    const id = 77;
    wordpress.media.set(id, { id, source_url: `${SITE}/uploads/map.png`, alt_text: texts.alt_text ?? '', caption: texts.caption ?? '', title: 'map', date_gmt: wordpress.tick() });
    const pending = [{ kind: 'media', path: 'images/map.png', filename: 'map.png', at: new Date().toISOString() }];
    await writeFile(path.join(folder, 'pressdraft.json'), JSON.stringify({ test: { media: {}, pending } }));
    return id;
  }

  it('gets the texts of the article when WordPress has none', async () => {
    const id = await interruptedImage();
    const plan = await planUpload(target, folder);
    assert.doesNotMatch(plan.warnings.map(String).join('\n'), /already has a text/);
    await uploadDraft(target, folder, plan.code);
    assert.deepEqual([wordpress.media.get(id)?.alt_text, wordpress.media.get(id)?.caption, wordpress.media.size], ['Map', 'Fig. 1', 1]);
  });

  it('keeps a text written in the media library meanwhile, and the plan says so', async () => {
    const id = await interruptedImage({ alt_text: 'Map of the stations, from the library' });
    const plan = await planUpload(target, folder);
    assert.match(plan.warnings.map(String).join('\n'), /images\/map\.png \(media 77\) already has a text in WordPress \(alt\)/);
    await uploadDraft(target, folder, plan.code);
    assert.equal(wordpress.media.get(id)?.alt_text, 'Map of the stations, from the library');
    assert.equal(wordpress.media.get(id)?.caption, 'Fig. 1'); // the empty one is filled in
  });
});

describe('a slow site', () => {
  it('reads what does not depend on each other at the same time, a few at most, and writes one after another', async () => {
    wordpress.delayMs = 30;
    await write('images/b.png', 'map 2');
    await writeArticle({}, `${BODY}\n![B](images/b.png)\n`);
    const first = await publish();
    assert.equal(first.result, 'created');
    assert.ok(wordpress.mostWaiting.reads > 1, `reads at most ${wordpress.mostWaiting.reads} at a time`);
    assert.ok(wordpress.mostWaiting.reads <= 5);
    assert.equal(wordpress.mostWaiting.writes, 1);
    // The same plan code as without waiting: the order of the items does not depend on the order of the answers.
    wordpress.delayMs = 0;
    const fast = await planUpload(target, folder);
    wordpress.delayMs = 30;
    assert.equal((await planUpload(target, folder)).code, fast.code);
  });

  it('a failed read: the error of the first one in the order of the plan, and no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      wordpress.delayMs = 5;
      wordpress.failRead = (route) => route === '/wp/v2/categories' || route === '/wp/v2/users';
      await assert.rejects(planUpload(target, folder), /GET \/wp\/v2\/categories/);
      wordpress.failRead = (route) => route === '/wp/v2/users';
      await assert.rejects(planUpload(target, folder), /GET \/wp\/v2\/users/);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off('unhandledRejection', note);
    }
    assert.deepEqual(unhandled, []);
  });

  it('starts no write when the time for it has passed, and the plan still holds', async () => {
    const { code } = await planUpload(target, folder);
    await refused(() => uploadDraft(target, folder, code, { writeBy: Date.now() - 1 }), 'time-short', /Nothing was written/);
    assert.equal((await uploadDraft(target, folder, code, { writeBy: Date.now() + 60_000 })).result, 'created');
  });
});

describe('the plan code', () => {
  it('of the wrong form is refused before the site is asked; a wrong one does not tell the right one', async () => {
    const { code } = await planUpload(target, folder);
    const before = wordpress.requests;
    for (const given of ['plan_7h9gk', 'C0CCF331B315894', `${code}0`]) {
      await refused(() => uploadDraft(target, folder, given), 'plan-code-invalid', /not made by PressDraft[\s\S]*never be invented/);
    }
    assert.equal(wordpress.requests, before);
    await assert.rejects(uploadDraft(target, folder, '0'.repeat(16)), (error: Error & { code?: string }) => {
      assert.equal(error.code, 'plan-changed');
      assert.doesNotMatch(error.message, new RegExp(code));
      assert.match(error.message, /Perhaps the article or WordPress has changed/);
      return true;
    });
    // Case and spaces around it do not count.
    assert.equal((await uploadDraft(target, folder, ` ${code.toLowerCase()} `)).result, 'created');
  });
});

describe('tags the site does not have', () => {
  it('are all named in one error, without an option no tool offers', async () => {
    await writeArticle({ tags: '[Stations, Wind, "Rain gauge", wind]' });
    await refused(() => planUpload(target, folder), 'tag-missing', /^The site has no tags "Wind", "Rain gauge"\. Use existing tags/);
    await assert.rejects(planUpload(target, folder), (error: Error) => !/allow/.test(error.message));
  });
});

describe('the first heading', () => {
  it('deeper than H2 is a warning with its line', async () => {
    await writeArticle({}, '### Too deep\n\nText.\n\n```text\n## not a heading\n```\n');
    const { warnings } = await checkArticle(folder);
    assert.ok(warnings.map(String).some((line) => /^Line 9: the first heading is H3\. .*H2 \(##\)/.test(line)), warnings.join('\n'));
    await writeArticle({}, '```text\n### in code\n```\n\n## Fine\n');
    assert.ok(!(await checkArticle(folder)).warnings.map(String).some((line) => /first heading/.test(line)));
  });
});
