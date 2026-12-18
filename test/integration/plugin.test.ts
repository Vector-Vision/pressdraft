import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Created, localClient, PNG, skip, url } from './local.js';

const server = fileURLToPath(new URL('../../../plugin/server/pressdraft-mcp.mjs', import.meta.url));

/** The bundled server of the plugin, started the way Claude Code starts it and driven by an MCP client. */
describe('the plugin server on a local WordPress', { skip }, () => {
  if (skip) return;
  const wordpress = localClient();
  const created = new Created(wordpress);
  const mcp = new Client({ name: 'scenario', version: '1' });
  const slug = `pressdraft-plugin-${Date.now()}`;
  const secret = process.env['PRESSDRAFT_TEST_PASSWORD'] ?? '';
  const answers: string[] = [];
  let project = '';
  let planCode = '';
  let postId = 0;

  const ask = async (name: string, args: object): Promise<{ ok: boolean; data: Record<string, any> }> => {
    const result = await mcp.callTool({ name, arguments: { ...args } }, undefined, { timeout: 600_000 });
    const [{ text }] = result.content as [{ text: string }];
    answers.push(text);
    return { ok: !result.isError, data: JSON.parse(text) };
  };
  const call = async (name: string, args: object = {}): Promise<Record<string, any>> => {
    const { ok, data } = await ask(name, args);
    assert.ok(ok, JSON.stringify(data));
    return data;
  };
  const refused = async (name: string, args: object, code: string): Promise<void> => {
    const { ok, data } = await ask(name, args);
    assert.deepEqual([ok, data['code']], [false, code], JSON.stringify(data));
  };
  const readPost = async (): Promise<{ status: string; content: { raw: string } }> =>
    (await wordpress.get<{ status: string; content: { raw: string } }>(`/wp/v2/posts/${postId}`, { context: 'edit' })).data;
  const postsWithSlug = async (): Promise<number> =>
    (await wordpress.get<unknown[]>('/wp/v2/posts', { slug, status: 'any', context: 'edit' })).data.length;

  before(async () => {
    project = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
    await mcp.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [server],
        cwd: project,
        stderr: 'ignore',
        env: {
          ...getDefaultEnvironment(),
          PRESSDRAFT_TIMEOUT_SECONDS: '120',
          PRESSDRAFT_OPTION_PRODUCTION_SITE: '',
          PRESSDRAFT_OPTION_PRODUCTION_USER: '',
          PRESSDRAFT_OPTION_PRODUCTION_PASSWORD: '',
          PRESSDRAFT_OPTION_TEST_SITE: '',
          PRESSDRAFT_OPTION_TEST_USER: process.env['PRESSDRAFT_TEST_USER'] ?? '',
          PRESSDRAFT_OPTION_TEST_PASSWORD: secret,
        },
      }),
    );
  });

  after(async () => {
    await mcp.close();
    await created.deleteAll();
    assert.equal(await postsWithSlug(), 0);
    console.log(`deleted: ${created.deleted.join(', ')}`);
    await rm(project, { recursive: true, force: true });
  });

  it('sets the site up and checks an article', async (t) => {
    const setup = await call('setup', { target: 'test', url });
    assert.equal(setup['status'], 'done');
    const connection = await call('check_connection');
    assert.equal(connection['test_site'], true);
    t.diagnostic(`WordPress ${connection['wordpress_version']}, roles ${JSON.stringify(connection['user'].roles)}`);
    const { categories } = await call('list_terms');
    await mkdir(path.join(project, 'articles/garden'), { recursive: true });
    await writeFile(path.join(project, 'articles/garden/pixel.png'), PNG);
    await writeFile(
      path.join(project, 'articles/garden/article.md'),
      `---\ntitle: "Garden"\nslug: ${slug}\nexcerpt: "Excerpt."\ncategories: ["${/^(.*?)(?: \([^)]*\))?$/.exec(categories[0])?.[1]}"]\n---\n\n` +
        'First paragraph.\n\n![Pixel](pixel.png)\n\n:::tabs\n::tab A\nInside.\n::tab B\nOther.\n:::\n\nLast paragraph.\n',
    );
    const check = await call('check_article', { article: 'garden' });
    assert.deepEqual([check['ok'], check['problems'], check['images']], [true, [], 1]);
  });

  it('refuses a missing code, a wrong code and overwrite, and writes nothing', async () => {
    const plan = await call('plan_upload', { article: 'garden' });
    assert.equal(plan['result'], 'create');
    planCode = plan['plan_code'];
    await refused('upload_draft', { article: 'garden' }, 'arguments-invalid');
    await refused('upload_draft', { article: 'garden', plan_code: '' }, 'plan-code-missing');
    await refused('upload_draft', { article: 'garden', plan_code: '0000000000000000' }, 'plan-changed');
    for (const { name } of (await mcp.listTools()).tools) {
      await refused(name, { target: 'test', article: 'garden', plan_code: planCode, markdown: 'x', overwrite: true }, 'arguments-invalid');
    }
    assert.equal(await postsWithSlug(), 0);
  });

  it('uploads the article as a draft with the right code', async (t) => {
    const upload = await call('upload_draft', { article: 'garden', plan_code: planCode });
    postId = upload['id'];
    created.add('posts', postId);
    for (const id of upload['uploaded_media']) created.add('media', id);
    assert.deepEqual([upload['result'], upload['status'], upload['uploaded_media'].length], ['created', 'draft', 1]);
    assert.equal((await readPost()).status, 'draft');
    assert.equal((await call('plan_upload', { article: 'garden' }))['result'], 'unchanged');
    t.diagnostic(`post ${postId}, media ${upload['uploaded_media'].join()}, ${upload['link']}`);
  });

  it('keeps an edit made in WordPress', async () => {
    await delay(1100); // WordPress counts the time of a change in seconds
    const { content } = await readPost();
    await wordpress.post(`/wp/v2/posts/${postId}`, { content: content.raw.replace('Last paragraph.', 'Last paragraph, proofread.') });
    const plan = await call('plan_upload', { article: 'garden' });
    assert.deepEqual([plan['result'], 'plan_code' in plan], ['edited-in-wordpress', false]);
    assert.match(plan['summary'], /proofread/);
    await refused('upload_draft', { article: 'garden', plan_code: planCode }, 'edited-in-wordpress');
    assert.match((await readPost()).content.raw, /proofread/);
  });

  it('changes one block with the code of its plan and keeps the others', async () => {
    const edit = { article: 'garden', find: 'First paragraph.', markdown: 'First paragraph, changed.' };
    const before = (await readPost()).content.raw;
    const plan = await call('edit_block', edit);
    assert.equal(plan['written'], false);
    await refused('edit_block', { ...edit, plan_code: '0000000000000000' }, 'plan-changed');
    assert.equal((await readPost()).content.raw, before);
    const done = await call('edit_block', { ...edit, plan_code: plan['plan_code'] });
    assert.deepEqual([done['written'], done['id'], done['status'], done['other_blocks_unchanged']], [true, postId, 'draft', true]);
    assert.equal((await readPost()).content.raw, before.replace('First paragraph.', 'First paragraph, changed.'));
  });

  it('leaves the password in no answer and no file', async () => {
    let text = answers.join('\n');
    for (const entry of await readdir(project, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) text += await readFile(path.join(entry.parentPath, entry.name), 'utf8');
    }
    for (const value of [secret, secret.replaceAll(' ', '')]) assert.equal(text.includes(value), false);
  });
});
