import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import pngjs from 'pngjs';
import { assertCredentialSite, PROFILE_FILE } from '../src/index.js';
import { readPluginSettings, settingsFor, withSettings } from '../src/mcp/settings.js';
import { INSTRUCTIONS, ToolRunner, TOOLS } from '../src/mcp/tools.js';
import type { ToolContext } from '../src/mcp/tools.js';
import { FakeWordPress, SITE } from './fake-wordpress.js';

const root = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
after(() => rm(root, { recursive: true, force: true }));

const SECRET = 'top-secret-1';
const ENV = {
  PRESSDRAFT_PRODUCTION_SITE: SITE,
  PRESSDRAFT_PRODUCTION_USER: 'writer',
  PRESSDRAFT_PRODUCTION_PASSWORD: SECRET,
};
let project = '';
let wordpress: FakeWordPress;
let tools: ToolRunner;

const runner = (context: Partial<ToolContext> = {}): ToolRunner =>
  new ToolRunner({ project, env: ENV, requireSite: true, fetch: wordpress.fetch, ...context });

beforeEach(async () => {
  project = await mkdtemp(path.join(root, 'project-'));
  wordpress = new FakeWordPress();
  wordpress.canEditOthers = false;
  tools = runner();
});

const MAIN = { site: SITE, user: 'writer', password: SECRET };
const pluginRunner = (main: object = MAIN, test: object = {}): ToolRunner =>
  new ToolRunner({ project, env: {}, settings: { main, test }, requireSite: true, fetch: wordpress.fetch });

/** Calls a tool that has to work. */
async function call(name: string, args: object = {}): Promise<Record<string, any>> {
  const { ok, data } = await tools.run(name, args);
  assert.ok(ok, JSON.stringify(data));
  assert.equal(typeof data['next_step'], 'string');
  return data;
}

/** Calls a tool that has to refuse, and checks that nothing was written. */
async function refused(name: string, args: object, code: string, pattern = /./): Promise<Record<string, any>> {
  const writes = wordpress.writes.length;
  const { ok, data } = await tools.run(name, args);
  assert.deepEqual([ok, data['code']], [false, code], JSON.stringify(data));
  assert.match(String(data['error']), pattern);
  assert.equal(wordpress.writes.length, writes);
  return data;
}

const HEADER = 'title: "Stations"\nslug: stations\nexcerpt: "E."\ncategories: [Weather]';
async function writeArticle(body: string, name = 'stations', folder = 'articles'): Promise<void> {
  await mkdir(path.join(project, folder, name), { recursive: true });
  await writeFile(path.join(project, folder, name, 'article.md'), `---\n${HEADER}\n---\n\n${body}\n`);
}
const setUp = (more: object = {}): Promise<Record<string, any>> => call('setup', { target: 'production', ...more });

describe('the tools', () => {
  it('offer nothing that overwrites, publishes or creates tags', () => {
    for (const { name, inputSchema } of TOOLS) {
      assert.equal(inputSchema.additionalProperties, false, name);
      const names = Object.keys(inputSchema.properties ?? {}).join(' ');
      assert.doesNotMatch(names, /overwrite|force|status|publish|password|create/i, name);
    }
    assert.ok(INSTRUCTIONS.length < 4096);
  });

  it('refuse every parameter they do not list', async () => {
    await setUp();
    await writeArticle('Text.');
    for (const { name, inputSchema } of TOOLS) {
      const given: Record<string, unknown> = { overwrite: true };
      for (const required of inputSchema.required ?? []) given[required] = 'stations';
      const data = await refused(name, given, 'arguments-invalid', /overwrite is not a known setting/);
      assert.match(data['next_step'], /do not exist/);
    }
    await refused('plan_upload', { article: 'stations', status: 'publish' }, 'arguments-invalid');
    await refused('plan_upload', {}, 'arguments-invalid', /article is missing/);
    await refused('publish', {}, 'arguments-invalid', /no tool publish/);
  });

  it('take an article through check, plan, upload, an edit in WordPress and the edit of a block', async () => {
    await setUp({ approver: 'the chief editor' });
    await writeArticle('First.\n\nSecond.');
    assert.deepEqual((await call('list_articles'))['articles'], [{ stage: 'drafts', name: 'stations', title: 'Stations', posts: {} }]);
    const check = await call('check_article', { article: 'stations' });
    assert.deepEqual([check['ok'], check['problems'], check['blocks']], [true, [], 2]);

    const plan = await call('plan_upload', { article: 'stations' });
    assert.deepEqual([plan['result'], plan['test_site'], plan['target']], ['create', false, 'production']);
    assert.match(plan['summary'], /Plan code: [0-9A-F]{16}/);
    assert.match(plan['next_step'], /explicit approval \(the chief editor\)/);
    for (const plan_code of ['', 'ABCD', '0'.repeat(16)]) {
      const data = await refused('upload_draft', { article: 'stations', plan_code }, plan_code ? 'plan-changed' : 'plan-code-missing');
      assert.match(data['next_step'], /wait for a new approval/);
    }
    await refused('upload_draft', { article: 'stations' }, 'arguments-invalid', /plan_code is missing/);

    const upload = await call('upload_draft', { article: 'stations', plan_code: plan['plan_code'] });
    const { post } = wordpress;
    const link = `${SITE}/?p=${post.id}`;
    assert.deepEqual([upload['result'], upload['id'], upload['status'], upload['link']], ['created', post.id, 'draft', link]);
    assert.equal((await call('plan_upload', { article: 'stations' }))['result'], 'unchanged');
    const [listed] = (await call('list_articles'))['articles'];
    assert.deepEqual(listed.posts, { production: { id: post.id, status: 'draft', link } });

    wordpress.editByHand({ content: post.content.replace('Second.', 'Second, proofread.') });
    const edited = await call('plan_upload', { article: 'stations' });
    assert.deepEqual([edited['result'], 'plan_code' in edited], ['edited-in-wordpress', false]);
    assert.match(edited['summary'], /proofread/);
    assert.match(edited['next_step'], /not an error/);
    const stopped = await refused('upload_draft', { article: 'stations', plan_code: plan['plan_code'] }, 'edited-in-wordpress');
    assert.match(stopped['next_step'], /not a failure/);

    wordpress.post.status = 'publish';
    assert.equal((await call('plan_upload', { article: 'stations' }))['result'], 'published');
    await refused('upload_draft', { article: 'stations', plan_code: plan['plan_code'] }, 'published');
    const edit = { article: 'stations', find: 'First.', markdown: 'First, changed.' };
    const writes = wordpress.writes.length;
    const block = await call('edit_block', edit);
    assert.deepEqual([block['written'], block['post'], wordpress.writes.length], [false, { id: post.id, status: 'publish' }, writes]);
    assert.match(block['summary'], /In WordPress now:\n<!-- wp:paragraph -->\n<p>First\.<\/p>/);
    assert.match(block['next_step'], /public at once/);
    await refused('edit_block', { ...edit, plan_code: '' }, 'plan-code-missing');
    await refused('edit_block', { ...edit, markdown: 'Other.', plan_code: block['plan_code'] }, 'plan-changed');
    const done = await call('edit_block', { ...edit, plan_code: block['plan_code'] });
    assert.deepEqual([done['written'], done['status'], done['other_blocks_unchanged']], [true, 'publish', true]);
    assert.match(wordpress.post.content, /First, changed\.[^]*Second, proofread\./);
  });

  it('speak the language of the profile', async () => {
    await setUp({ language: 'cs' });
    await writeArticle('Text.');
    const plan = await call('plan_upload', { article: 'stations' });
    assert.match(plan['summary'], /Kód plánu/);
    assert.match(plan['next_step'], /Ukažte plán uživateli/);
    assert.match((await refused('upload_draft', { article: 'stations', plan_code: 'X' }, 'plan-changed'))['next_step'], /Nic se nezapsalo/);
  });

  it('reach only articles in the project', async () => {
    await setUp();
    await writeArticle('Text.', 'secret', '../outside');
    for (const name of ['../outside/secret', '..', 'articles/stations', 'C:stations', '.', '']) {
      await refused('check_article', { article: name }, 'article-missing', /Invalid name/);
    }
    await refused('check_article', { article: 'other' }, 'article-missing', /no article "other"/);
    const file = path.join(project, PROFILE_FILE);
    const profile = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...profile, folders: { drafts: '../outside' } }));
    await refused('list_articles', {}, 'profile-invalid', /outside the project/);
  });

  it('create files in the project only', async () => {
    await setUp();
    const file = path.join(project, PROFILE_FILE);
    const profile = JSON.parse(await readFile(file, 'utf8'));
    const outside = `../${path.basename(project)}-outside`;
    for (const change of [{ styleguide: `${outside}/a.md` }, { anonymization: path.join(root, 'b.json') }]) {
      await writeFile(file, JSON.stringify({ ...profile, ...change }));
      await refused('setup', { target: 'production' }, 'profile-invalid', /outside the project/);
    }
    await writeFile(file, JSON.stringify({ ...profile, folders: { drafts: outside }, targets: { production: { ...profile.targets.production, test: true } } }));
    assert.match((await call('setup', { target: 'production', draft: true }))['summary'], /outside the project/);
    await assert.rejects(readdir(path.join(project, outside)), { code: 'ENOENT' });
  });

  it('list source material, and an article that cannot be read with its problem', async () => {
    await setUp();
    await mkdir(path.join(project, 'inbox/topic/images'), { recursive: true });
    await writeFile(path.join(project, 'inbox/topic/images/a.png'), '');
    await writeFile(path.join(project, 'inbox/note.txt'), '');
    await mkdir(path.join(project, 'articles/broken'), { recursive: true });
    await writeFile(path.join(project, 'articles/broken/article.md'), 'no header');
    const { articles } = await call('list_articles');
    assert.deepEqual(articles.map(({ stage, name }: { stage: string; name: string }) => `${stage} ${name}`), ['drafts broken', 'inbox note.txt', 'inbox topic']);
    assert.match(articles[0].problem, /header/);
    assert.deepEqual(articles[2].files, ['images/a.png']);
  });

  it('read the terms of the site again and keep them', async () => {
    await setUp();
    wordpress.tags.push({ id: 22, name: 'wind', slug: 'wind', count: 0 });
    assert.deepEqual((await call('list_terms'))['tags'], ['stations']);
    assert.deepEqual((await call('list_terms', { refresh: true }))['tags'], ['stations', 'wind']);
    const terms = await call('list_terms');
    assert.deepEqual([terms['tags'], terms['categories']], [['stations', 'wind'], ['Weather', 'Q&A', 'News (news)', 'News (weather-news)']]);
  });

  it('offer the setup when there is no profile, and say when the profile is wrong', async () => {
    assert.match((await refused('plan_upload', { article: 'a' }, 'profile-missing'))['next_step'], /the tool setup/);
    await writeFile(path.join(project, PROFILE_FILE), '{');
    assert.match((await refused('setup', { target: 'production', url: SITE }, 'profile-invalid'))['next_step'], /what is wrong with the profile/);
  });

  it('do not take the folder of the plugin for a project', async () => {
    tools = runner({ env: { ...ENV, CLAUDE_PLUGIN_ROOT: project } });
    await refused('setup', { target: 'production' }, 'profile-missing', /folder of the plugin/);
  });
});

describe('the anonymization of images', () => {
  const shot = (): Buffer => {
    const image = new pngjs.PNG({ width: 20, height: 10 });
    image.data = Buffer.alloc(20 * 10 * 4, 200);
    return pngjs.PNG.sync.write(image);
  };
  const folder = (): string => path.join(project, 'articles', '2026-12-19-shots');

  beforeEach(async () => {
    await setUp();
    await mkdir(path.join(folder(), 'source'), { recursive: true });
    await writeFile(path.join(folder(), 'source', 'screen 1.png'), shot());
  });

  it('writes a copy to images/, also before the text of the article exists, and never touches the original', async () => {
    const data = await call('redact_image', {
      article: '2026-12-19-shots',
      source: 'source/screen 1.png',
      boxes: [{ x: 0, y: 0, width: 5, height: 5 }],
      max_width: 16,
    });
    assert.deepEqual(
      [data['output'], data['source_size'], data['size'], data['covered'], data['metadata']],
      ['images/screen-1.png', { width: 20, height: 10 }, { width: 16, height: 8 }, 1, 'removed'],
    );
    assert.match(data['next_step'], /Open images\/screen-1\.png with the Read tool now and look at the whole image/);
    assert.deepEqual(await readFile(path.join(folder(), 'source', 'screen 1.png')), shot());
    const copy = pngjs.PNG.sync.read(await readFile(path.join(folder(), 'images', 'screen-1.png')));
    assert.deepEqual([...copy.data.subarray(0, 4)], [0, 0, 0, 255]);

    // A second call needs replace, and may then cover more.
    await refused('redact_image', { article: '2026-12-19-shots', source: 'source/screen 1.png' }, 'image-invalid', /exists\. Give another name, or replace: true/);
    const again = await call('redact_image', { article: '2026-12-19-shots', source: 'source/screen 1.png', output: 'shot.jpg', color: '#FFFFFF' });
    assert.deepEqual([again['output'], again['format']], ['images/shot.jpg', 'jpeg']);
    await call('redact_image', { article: '2026-12-19-shots', source: 'source/screen 1.png', replace: true });
    assert.deepEqual((await readdir(path.join(folder(), 'images'))).sort(), ['screen-1.png', 'shot.jpg']);
  });

  it('use files in the folder of the article only, and never replace the original', async () => {
    const shots = '2026-12-19-shots';
    await writeFile(path.join(project, 'outside.png'), shot());
    await refused('redact_image', { article: shots, source: '../../outside.png' }, 'image-invalid', /Only files in the folder of the article/);
    await refused('redact_image', { article: shots, source: path.join(project, 'outside.png') }, 'image-invalid');
    await refused('redact_image', { article: shots, source: 'source/missing.png' }, 'image-invalid', /has no file source\/missing\.png/);
    for (const output of ['../x.png', 'sub/x.png', 'x.gif', '..png', 'x.png.txt']) {
      await refused('redact_image', { article: shots, source: 'source/screen 1.png', output }, 'image-invalid', /plain file name/);
    }
    await mkdir(path.join(folder(), 'images'));
    await writeFile(path.join(folder(), 'images', 'original.png'), shot());
    await refused('redact_image', { article: shots, source: 'images/original.png', output: 'original.png', replace: true }, 'image-invalid', /replace the original/);
    await refused('redact_image', { article: shots, source: 'source/screen 1.png', color: 'red' }, 'arguments-invalid');
    await refused('redact_image', { article: shots, source: 'source/screen 1.png', boxes: [{ x: 1, y: 1, width: 0, height: 1 }] }, 'arguments-invalid');
    await writeFile(path.join(folder(), 'source', 'photo.webp'), Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(20)]));
    const webp = await refused('redact_image', { article: shots, source: 'source/photo.webp' }, 'image-invalid', /WebP image/);
    assert.match(webp['next_step'], /saved as PNG first/);
    await refused('redact_image', { article: 'nothing', source: 'source/screen 1.png' }, 'article-missing');
  });

  it('leave the note of the setup in the inbox out of the source material', async () => {
    await writeFile(path.join(project, 'inbox', 'idea.md'), 'Idea.');
    const { articles } = await call('list_articles');
    assert.deepEqual(articles.filter((item: { stage: string }) => item.stage === 'inbox').map((item: { name: string }) => item.name), ['idea.md']);
  });
});

describe('credentials', () => {
  it('are explained when they are missing, for the plugin and not for a terminal', async () => {
    tools = runner({ env: {} });
    const data = await call('setup', { target: 'production', url: SITE });
    assert.equal(data['status'], 'credentials-missing');
    assert.match(data['summary'], /\/plugin configure pressdraft/);
    assert.doesNotMatch(data['summary'], /npx|Read-Host/);
    assert.match(data['summary'], /authorize-application\.php\?app_name=pressdraft/);
    assert.match(data['next_step'], /Never ask for the password/);
    await assert.rejects(readFile(path.join(project, PROFILE_FILE)), { code: 'ENOENT' });
  });

  it('never appear in an answer or a file', async () => {
    const answers = [await setUp(), await call('check_connection'), await call('list_terms')];
    wordpress.intercept = () => Response.json({ code: 'x', message: `echo ${SECRET}` }, { status: 500 });
    answers.push((await tools.run('check_connection', {})).data);
    const text = JSON.stringify(answers) + (await readFile(path.join(project, PROFILE_FILE), 'utf8'));
    assert.doesNotMatch(text, new RegExp(`${SECRET}|${Buffer.from(`writer:${SECRET}`).toString('base64')}`));
  });

  it('go to no other site than the one they belong to', async () => {
    const asked: string[] = [];
    const fetch = ((input: unknown, init: RequestInit) => {
      if (new Headers(init.headers).has('Authorization')) asked.push(new URL(String(input)).host);
      return wordpress.fetch(input as string, init);
    }) as typeof globalThis.fetch;
    const other = 'https://other.example.invalid';

    tools = runner({ fetch });
    const data = await refused('setup', { target: 'production', url: other }, 'credentials-other-site', /belongs to .* not to/);
    assert.match(data['next_step'], /Do not change either address/);
    // A project from somebody else brings a profile with another address.
    await writeFile(path.join(project, PROFILE_FILE), JSON.stringify({ targets: { production: { url: other, restPath: '/wp-json/' } } }));
    await refused('check_connection', {}, 'credentials-other-site');
    await refused('list_terms', { refresh: true }, 'credentials-other-site');
    tools = runner({ fetch, env: { ...ENV, PRESSDRAFT_PRODUCTION_SITE: '' } });
    await refused('check_connection', {}, 'credentials-other-site', /PRESSDRAFT_PRODUCTION_SITE/);
    assert.deepEqual(asked, []);
  });

  it('belong to an address in any notation of it', () => {
    const check = (site: string, url: string, required = true): void => assertCredentialSite('a', url, { PRESSDRAFT_A_SITE: site }, required);
    for (const site of ['https://blog.example.invalid', 'https://Blog.example.invalid/', 'blog.example.invalid ']) check(site, SITE);
    check('', SITE, false);
    for (const site of ['http://blog.example.invalid', 'https://www.blog.example.invalid', `${SITE}/sub`, `${SITE}:8443`, 'nonsense nonsense', '']) {
      assert.throws(() => check(site, SITE), { code: 'credentials-other-site' }, site);
    }
  });

  it('come from the plugin settings by the address of the target, else from the environment', () => {
    const settings = readPluginSettings({
      PRESSDRAFT_OPTION_MAIN_SITE: 'blog.example.invalid',
      PRESSDRAFT_OPTION_MAIN_USER: 'from-plugin',
      PRESSDRAFT_OPTION_MAIN_PASSWORD: 'p',
      PRESSDRAFT_OPTION_MAIN_AUTHOR: ' ',
      PRESSDRAFT_OPTION_TEST_SITE: '${user_config.test_site}',
      PRESSDRAFT_OPTION_TEST_USER: 'tester',
    });
    assert.deepEqual(settings, { main: { site: 'blog.example.invalid', user: 'from-plugin', password: 'p' }, test: { user: 'tester' } });
    // The name does not matter, the address does.
    assert.equal(settingsFor(settings, { url: SITE }), settings.main);
    assert.equal(settingsFor(settings, { url: SITE, test: true }), settings.main);
    assert.equal(settingsFor(settings, { url: 'http://localhost:8888', test: true }), settings.test);
    assert.equal(settingsFor(settings, { url: 'http://localhost:8888' }), undefined);
    assert.equal(settingsFor(settings, { url: 'https://other.example.invalid', test: true }), undefined);
    assert.equal(settingsFor({ ...settings, test: { site: 'https://test.example.invalid' } }, { url: 'https://test.example.invalid/' })?.site, 'https://test.example.invalid');

    const shell = { PRESSDRAFT_PRODUKCE_USER: 'from-terminal', PRESSDRAFT_PRODUKCE_AUTHOR: 'eva', PRESSDRAFT_OTHER_USER: 'other' };
    const env = withSettings(shell, 'produkce', settingsFor(settings, { url: SITE }));
    assert.deepEqual(
      [env['PRESSDRAFT_PRODUKCE_USER'], env['PRESSDRAFT_PRODUKCE_SITE'], env['PRESSDRAFT_PRODUKCE_AUTHOR'], env['PRESSDRAFT_OTHER_USER']],
      ['from-plugin', 'blog.example.invalid', 'eva', 'other'],
    );
    assert.equal(withSettings(shell, 'produkce', undefined), shell);
  });
});

describe('the plugin settings', () => {
  it('belong to the target with the address of the main site, whatever its name', async () => {
    tools = pluginRunner();
    const setup = await call('setup', { target: 'produkce' });
    assert.equal(setup['status'], 'done');
    assert.equal(JSON.parse(await readFile(path.join(project, PROFILE_FILE), 'utf8')).targets.produkce.url, SITE);
    assert.equal((await call('check_connection'))['user'].slug, 'writer');
    await writeArticle('Text.');
    assert.equal((await call('plan_upload', { article: 'stations' }))['result'], 'create');
  });

  it('do not reach a target at another address', async () => {
    tools = pluginRunner({ ...MAIN, site: 'https://other.example.invalid' });
    const data = await call('setup', { target: 'produkce', url: SITE });
    assert.equal(data['status'], 'credentials-missing');
    assert.match(data['summary'], /PRESSDRAFT_PRODUKCE_USER/);
  });

  it('name the author; the plan refuses one that does not exist and skips one the account may not set', async () => {
    wordpress.canEditOthers = true;
    tools = pluginRunner({ ...MAIN, author: 'eva' });
    assert.match((await call('setup', { target: 'produkce' }))['summary'], /Author of new drafts, from the settings: eva/);
    await writeArticle('Text.');
    let plan = await call('plan_upload', { article: 'stations' });
    assert.match(plan['summary'], /author Eva/);
    // The plugin setting wins over the profile.
    const file = path.join(project, PROFILE_FILE);
    const profile = JSON.parse(await readFile(file, 'utf8'));
    profile.targets.produkce.author = 'writer';
    await writeFile(file, JSON.stringify(profile));
    assert.match((await call('plan_upload', { article: 'stations' }))['summary'], /author Eva/);

    wordpress.canEditOthers = false;
    plan = await call('plan_upload', { article: 'stations' });
    assert.match(plan['summary'], /set the author Eva in WordPress/);
    assert.ok(plan['plan_code']);

    tools = pluginRunner({ ...MAIN, author: 'nobody' });
    assert.match((await call('setup', { target: 'produkce' }))['summary'], /no author "nobody"/);
    await refused('plan_upload', { article: 'stations' }, 'author-missing', /no author with the slug "nobody"/);
  });

  it('say what the role of the account means', async () => {
    wordpress.canEditOthers = true;
    tools = pluginRunner({ ...MAIN, author: 'eva' });
    assert.match((await call('setup', { target: 'produkce' }))['summary'], /edit the posts of others \(role Editor/);
    wordpress.canEditOthers = false;
    wordpress.capabilities['manage_categories'] = false;
    const summary = (await call('setup', { target: 'produkce' }))['summary'];
    assert.match(summary, /only its own posts \(role Author\)/);
    assert.match(summary, /"eva" from the settings cannot be set with this account/);
  });
});

describe('the bundled server in the plugin', () => {
  const plugin = fileURLToPath(new URL('../../plugin/', import.meta.url));

  it('runs alone, speaks MCP and lists the same tools', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(plugin, 'server/pressdraft-mcp.mjs')],
      cwd: project,
      stderr: 'ignore',
    });
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(transport);
    try {
      assert.equal(client.getInstructions(), INSTRUCTIONS);
      assert.deepEqual((await client.listTools()).tools, JSON.parse(JSON.stringify(TOOLS)));
      const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
      assert.equal(client.getServerVersion()?.version, version);
      const result = await client.callTool({ name: 'list_articles', arguments: {} });
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), /profile-missing/);
    } finally {
      await client.close();
    }
  });

  it('gets all settings of the plugin, and each sensitive one is marked', async () => {
    const { userConfig } = JSON.parse(await readFile(path.join(plugin, '.claude-plugin/plugin.json'), 'utf8'));
    const { env } = JSON.parse(await readFile(path.join(plugin, '.mcp.json'), 'utf8')).mcpServers.pressdraft;
    const used = Object.values(env).map((value) => /^\$\{user_config\.(\w+)\}$/.exec(String(value))?.[1]);
    assert.deepEqual(used, Object.keys(userConfig));
    for (const [name, option] of Object.entries(userConfig)) {
      const { sensitive, required } = option as { sensitive?: boolean; required?: boolean };
      assert.equal(sensitive === true, name.endsWith('password'), name);
      assert.equal(required === true, ['main_site', 'main_user', 'main_app_password'].includes(name), name);
    }
    // Each field reaches the server under the name that readPluginSettings reads.
    const names = Object.keys(env).map((name) => name.replace(/^PRESSDRAFT_OPTION_/, ''));
    assert.deepEqual(names, ['MAIN_SITE', 'MAIN_USER', 'MAIN_PASSWORD', 'MAIN_AUTHOR', 'TEST_SITE', 'TEST_USER', 'TEST_PASSWORD', 'TEST_AUTHOR']);
  });
});
