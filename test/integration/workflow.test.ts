import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  applyBlockEdit,
  describeDifference,
  detectBlocks,
  listCategories,
  listTags,
  planBlockEdit,
  planUpload,
  uploadDraft,
} from '../../src/index.js';
import type { BlockEdit, Target } from '../../src/index.js';
import { Created, localClient, PNG, skip } from './local.js';

/** One article through its whole life; every test continues where the previous one ended. */
describe('article workflow on a local WordPress', { skip }, () => {
  if (skip) return;
  const client = localClient();
  const created = new Created(client);
  const target: Target = { name: 'test', client };
  const slug = `pressdraft-test-${Date.now()}`;
  let folder = '';
  let terms = '';
  let postId = 0;

  const BODY = [
    'First paragraph – příliš žluťoučký.',
    '![Pixel](images/pixel.png "Fig. 1")',
    '## Steps',
    '```powershell\n[int]$a = 1 # <b> & c\n```',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    ':::tabs\n::tab A "quoted" -- B\nInside.\n:::',
    'Last paragraph.',
  ].join('\n\n');
  const writeArticle = (title: string, body: string): Promise<void> =>
    writeFile(path.join(folder, 'clanek.md'), `---\ntitulek: "${title}"\nslug: ${slug}\nperex: "Excerpt & more."\n${terms}\nstav: draft\n---\n\n${body}\n`);
  const readContent = async (): Promise<string> =>
    (await client.get<{ content: { raw: string } }>(`/wp/v2/posts/${postId}`, { context: 'edit', _fields: 'content' })).data.content.raw;

  /** An upload that failed half-way has recorded its images, too. */
  async function addRecorded(): Promise<void> {
    const text = await readFile(path.join(folder, 'publikace.json'), 'utf8');
    const { test } = JSON.parse(text) as { test: { wp_id?: number; media: Record<string, { id: number }> } };
    if (test.wp_id) created.add('posts', test.wp_id);
    for (const { id } of Object.values(test.media)) created.add('media', id);
  }

  after(async () => {
    await addRecorded().catch(() => {}); // no state file: nothing was created
    await created.deleteAll();
    console.log(`deleted: ${created.deleted.join(', ')}`);
    await rm(folder, { recursive: true, force: true });
  });

  it('creates a draft', async (t) => {
    folder = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
    await mkdir(path.join(folder, 'images'));
    await writeFile(path.join(folder, 'images/pixel.png'), PNG);
    const { blocks, defaultTableLayout } = await detectBlocks(client);
    target.convert = { blocks, defaultTableLayout };
    const [category] = await listCategories(client);
    const [tag] = await listTags(client);
    terms = `kategorie: ["${category?.name}"]\nstitky: ["${tag?.name}"]`;
    await writeArticle('pressdraft & workflow', BODY);

    const plan = await planUpload(target, folder);
    assert.equal(plan.result, 'create');
    const result = await uploadDraft(target, folder, plan.code);
    postId = result.id;
    created.add('posts', postId);
    for (const id of result.uploadedMedia) created.add('media', id);
    assert.deepEqual([result.result, result.status, result.uploadedMedia.length], ['created', 'draft', 1]);
    t.diagnostic(`post ${postId}, media ${result.uploadedMedia.join()}, ${result.link}`);
  });

  it('changes nothing the second time', async () => {
    const plan = await planUpload(target, folder);
    assert.deepEqual([plan.result, plan.changes, plan.wordpressEdit], ['unchanged', [], undefined]);
    const result = await uploadDraft(target, folder, plan.code);
    assert.deepEqual([result.result, result.id, result.uploadedMedia], ['unchanged', postId, []]);
  });

  it('updates the same post and reuses the image', async () => {
    await writeArticle('pressdraft & workflow 2', `${BODY}\n\nAdded.`);
    const plan = await planUpload(target, folder);
    assert.deepEqual([plan.result, plan.changes], ['update', ['title', 'content']]);
    const result = await uploadDraft(target, folder, plan.code);
    assert.deepEqual([result.result, result.id, result.uploadedMedia, result.status], ['updated', postId, [], 'draft']);
  });

  it('keeps an edit made in WordPress, also through the edit of a block', async (t) => {
    await delay(1100); // WordPress counts the time of a change in seconds
    const edited = (await readContent()).replace('Last paragraph.', 'Last paragraph, proofread.');
    await client.post(`/wp/v2/posts/${postId}`, { content: edited });

    const plan = await planUpload(target, folder);
    assert.deepEqual([plan.result, plan.code], ['edited-in-wordpress', '']);
    assert.ok(plan.wordpressEdit?.by);
    assert.equal(plan.differences.items.length, 1);
    t.diagnostic(`${plan.wordpressEdit.at} by ${plan.wordpressEdit.by}; ${plan.differences.items.map(describeDifference).join('; ')}`);
    await assert.rejects(uploadDraft(target, folder, plan.code), { code: 'edited-in-wordpress' });
    assert.equal(await readContent(), edited);

    const edit: BlockEdit = { find: 'First paragraph', markdown: 'First paragraph, **replaced**.' };
    const blockPlan = await planBlockEdit(target, folder, edit);
    assert.ok(blockPlan.wordpressEdit);
    const result = await applyBlockEdit(target, folder, edit, blockPlan.code);
    assert.equal(result.otherBlocksUnchanged, true);
    assert.equal(await readContent(), edited.replace(blockPlan.original, blockPlan.replacement));
    assert.equal((await planUpload(target, folder)).result, 'edited-in-wordpress');
  });

  it('accepts the edit once the article contains it', async () => {
    const body = BODY.replace(/^First.*$/m, 'First paragraph, **replaced**.').replace('Last paragraph.', 'Last paragraph, proofread.');
    await writeArticle('pressdraft & workflow 2', `${body}\n\nAdded.`);
    const plan = await planUpload(target, folder);
    assert.equal(plan.result, 'unchanged');
    assert.equal((await uploadDraft(target, folder, plan.code)).acceptedWordpressEdit, true);
    const again = await planUpload(target, folder);
    assert.deepEqual([again.result, again.wordpressEdit], ['unchanged', undefined]);
  });

  it('does not overwrite a published post, but can edit one block of it', async (t) => {
    await client.post(`/wp/v2/posts/${postId}`, { status: 'publish' }); // not possible through the workflow
    await writeArticle('Other title', 'Other text.');
    for (const options of [{}, { overwrite: true }]) {
      const plan = await planUpload(target, folder, options);
      assert.deepEqual([plan.result, plan.code], ['published', '']);
      await assert.rejects(uploadDraft(target, folder, plan.code, options), { code: 'published' });
    }
    const before = await readContent();
    assert.match(before, /proofread/);
    const edit: BlockEdit = { find: 'Added.', markdown: 'Added later.' };
    const plan = await planBlockEdit(target, folder, edit);
    const result = await applyBlockEdit(target, folder, edit, plan.code);
    assert.deepEqual([result.status, result.otherBlocksUnchanged], ['publish', true]);
    assert.equal(await readContent(), before.replace('Added.', 'Added later.'));
    t.diagnostic(`block ${plan.block.number}/${plan.block.count} of the published post ${postId} changed`);
  });
});
