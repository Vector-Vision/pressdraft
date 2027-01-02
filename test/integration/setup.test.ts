import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { checkArticle, checkOptions, describeDifference, describePlan, describeUpload, loadProfile, openTarget, planUpload, setUp, uploadDraft } from '../../src/index.js';
import type { Target } from '../../src/index.js';
import { Created, localClient, PNG, skip, url } from './local.js';

/** A new project on a site the tool has never seen: setup, check, plan, draft, edit in WordPress. */
describe('a new project on a local WordPress', { skip }, () => {
  if (skip) return;
  const client = localClient();
  const created = new Created(client);
  const slug = `pressdraft-foreign-${Date.now()}`;
  let folder = '';
  let article = '';
  let target: Target;
  let postId = 0;
  const said: string[] = [];

  const readContent = async (): Promise<string> =>
    (await client.get<{ content: { raw: string } }>(`/wp/v2/posts/${postId}`, { context: 'edit', _fields: 'content' })).data.content.raw;

  after(async () => {
    await created.deleteAll();
    console.log(`deleted: ${created.deleted.join(', ')}`);
    await rm(folder, { recursive: true, force: true });
  });

  it('is set up, and uploads the test draft after a yes to its plan', async (t) => {
    folder = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
    const result = await setUp({
      folder,
      timeoutMs: 120_000,
      answers: { url, target: 'test', language: 'en', test: true, draft: true, author: '', approver: 'the tester' },
      dialog: {
        tell: (text) => said.push(text),
        ask: (question) => Promise.resolve(/^Upload this plan/.test(question) && said.at(-1)?.includes('Plan code: ') ? 'y' : undefined),
      },
    });
    assert.ok(result.status === 'done');
    assert.ok(result.testDraft, said.at(-2));
    created.add('posts', result.testDraft.id);
    assert.equal(result.testDraft.status, 'draft');
    assert.deepEqual(result.testDraft.storedDifferently, { items: [], omitted: 0 });
    for (const line of said.filter((text) => /Signed in|filters|blocks|Warning|stored/.test(text))) t.diagnostic(line);
  });

  it('checks an article offline, then uploads it as a draft', async (t) => {
    const loaded = await loadProfile(folder);
    target = await openTarget(loaded, 'test', { timeoutMs: 120_000 });
    const [category] = target.known?.categories ?? [];
    article = path.join(folder, 'articles/garden');
    await mkdir(article, { recursive: true });
    await writeFile(path.join(article, 'pixel.png'), PNG);
    const body = [
      'First paragraph – příliš žluťoučký, "quotes" & <signs>.',
      '![Pixel "one"](pixel.png "Fig. 1 & 2")',
      '> [!WARNING]\n> Careful.',
      '```powershell\n[int]$a = 1 # <b> & [c] -- `d` \\n\n$b = "<!-- x -->"\n```',
      ':::tabs\n::tab A & B "q"\nInside.\n\n### Inner\n\n| a | b |\n|---|---|\n| 1 | [l](https://example.invalid/?a=1&b=2) |\n::tab List<T>\n```text\n<T>\n```\n:::',
      ':::accordion\n::item Q & A?\n- one\n  - two\n:::',
      ':::details More\nHidden.\n:::',
      'Last paragraph.',
    ].join('\n\n');
    await writeFile(
      path.join(article, 'article.md'),
      `---\ntitle: "Garden & more"\nslug: ${slug}\nexcerpt: "Excerpt."\ncategories: ["${category?.name}"]\nfeatured_image: pixel.png\n---\n\n${body}\n`,
    );
    const check = await checkArticle(article, await checkOptions(loaded, 'test'));
    assert.deepEqual(check.problems, []);

    const plan = await planUpload(target, article);
    assert.equal(plan.result, 'create');
    const result = await uploadDraft(target, article, plan.code);
    postId = result.id;
    created.add('posts', postId);
    for (const id of result.uploadedMedia) created.add('media', id);
    assert.deepEqual([result.status, result.uploadedMedia.length], ['draft', 1]);
    t.diagnostic(`post ${postId}, media ${result.uploadedMedia.join()}`);
    t.diagnostic(describeUpload(result));
    const again = await planUpload(target, article);
    assert.deepEqual([again.result, again.changes], ['unchanged', []]);
  });

  it('respects an edit made in WordPress', async (t) => {
    await delay(1100); // WordPress counts the time of a change in seconds
    await client.post(`/wp/v2/posts/${postId}`, { content: (await readContent()).replace('Last paragraph.', 'Last paragraph, proofread.') });
    const plan = await planUpload(target, article);
    assert.deepEqual([plan.result, plan.code], ['edited-in-wordpress', '']);
    assert.match(plan.differences.items.map((item) => String(describeDifference(item))).join('\n'), /proofread/);
    assert.match(describePlan(plan, 'cs'), /Výsledek: korektura ve WordPressu/);
    await assert.rejects(uploadDraft(target, article, plan.code), { code: 'edited-in-wordpress' });

    const file = path.join(article, 'article.md');
    await writeFile(file, (await readFile(file, 'utf8')).replace('Last paragraph.', 'Last paragraph, proofread.'));
    const taken = await planUpload(target, article);
    t.diagnostic(`after taking the edit over: ${taken.result}; ${taken.differences.items.map((item) => String(describeDifference(item))).join('; ')}`);
  });
});
