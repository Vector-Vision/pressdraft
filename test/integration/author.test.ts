import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Created, localClient, skip, url } from './local.js';

const server = fileURLToPath(new URL('../../../plugin/server/pressdraft-mcp.mjs', import.meta.url));
/** Slug of an existing user who is to be the author; the test runs only with it. */
const author = process.env['PRESSDRAFT_TEST_AUTHOR'] ?? '';

/**
 * The settings of the main site, as the plugin passes them, for a target with another name: the author is set with the
 * role Editor, and skipped with a warning with the role Author.
 */
describe('the author from the plugin settings', { skip: skip || (author ? false : 'PRESSDRAFT_TEST_AUTHOR is not set') }, () => {
  if (skip || !author) return;
  const wordpress = localClient();
  const created = new Created(wordpress);
  const mcp = new Client({ name: 'author', version: '1' });
  const slug = `pressdraft-author-${Date.now()}`;
  let project = '';

  const call = async (name: string, args: object = {}): Promise<Record<string, any>> => {
    const result = await mcp.callTool({ name, arguments: { ...args } }, undefined, { timeout: 600_000 });
    const data = JSON.parse((result.content as [{ text: string }])[0].text);
    assert.ok(!result.isError, JSON.stringify(data));
    return data;
  };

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
          PRESSDRAFT_OPTION_MAIN_SITE: url,
          PRESSDRAFT_OPTION_MAIN_USER: process.env['PRESSDRAFT_TEST_USER'] ?? '',
          PRESSDRAFT_OPTION_MAIN_PASSWORD: process.env['PRESSDRAFT_TEST_PASSWORD'] ?? '',
          PRESSDRAFT_OPTION_MAIN_AUTHOR: author,
          PRESSDRAFT_OPTION_TEST_SITE: '',
          PRESSDRAFT_OPTION_TEST_USER: '',
          PRESSDRAFT_OPTION_TEST_PASSWORD: '',
          PRESSDRAFT_OPTION_TEST_AUTHOR: '',
        },
      }),
    );
  });

  after(async () => {
    await mcp.close();
    await created.deleteAll();
    console.log(`deleted: ${created.deleted.join(', ')}`);
    await rm(project, { recursive: true, force: true });
  });

  it('sets it with the role Editor and skips it with a warning with the role Author', async (t) => {
    // No url: the setup takes the address of the main site; the target has another name.
    const setup = await call('setup', { target: 'main-site', test: false });
    assert.equal(setup['status'], 'done');
    const { user, can } = await call('check_connection');
    const users = (await wordpress.get<{ id: number; slug: string }[]>('/wp/v2/users', { who: 'authors', _fields: 'id,slug' })).data;
    const expected = users.find((item) => item.slug === author);
    assert.ok(expected, `no user ${author}`);
    if (can.editOthersPosts) assert.match(setup['summary'], new RegExp(`Author of new drafts, from the settings: ${author}`));
    else assert.match(setup['summary'], /cannot be set with this account \(role Author\)/);

    const { categories } = await call('list_terms');
    await mkdir(path.join(project, 'articles/author'), { recursive: true });
    const category = /^(.*?)(?: \([^)]*\))?$/.exec(categories[0])?.[1];
    await writeFile(path.join(project, 'articles/author/article.md'), `---\ntitle: "Author"\nslug: ${slug}\nexcerpt: "E."\ncategories: ["${category}"]\n---\n\nText.\n`);
    const plan = await call('plan_upload', { article: 'author' });
    assert.match(plan['summary'], /author /);
    if (!can.editOthersPosts) assert.match(plan['summary'], /set the author .* in WordPress/);

    const upload = await call('upload_draft', { article: 'author', plan_code: plan['plan_code'] });
    created.add('posts', upload['id']);
    const post = (await wordpress.get<{ author: number; status: string }>(`/wp/v2/posts/${upload['id']}`, { context: 'edit', _fields: 'author,status' })).data;
    assert.equal(post.status, 'draft');
    assert.equal(post.author, can.editOthersPosts ? expected.id : user.id);
    t.diagnostic(`account ${user.slug} (${user.roles}), post ${upload['id']}, author ${post.author}, expected ${author} = ${expected.id}`);
  });
});
