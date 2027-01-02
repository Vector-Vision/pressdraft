import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import pngjs from 'pngjs';
import { assertCredentialSite, PROFILE_FILE } from '../src/index.js';
import { message } from '../src/messages/message.js';
import { ApprovalBook } from '../src/mcp/approval.js';
import { itemName } from '../src/mcp/secret-store.js';
import type { SecretStore, StoredLogin } from '../src/mcp/secret-store.js';
import { readPluginSettings, settingsFor, withSettings } from '../src/mcp/settings.js';
import { INSTRUCTIONS, ToolRunner, TOOLS } from '../src/mcp/tools.js';
import type { ToolContext } from '../src/mcp/tools.js';
import { error, FakeWordPress, SITE } from './fake-wordpress.js';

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
async function call(name: string, args: object = {}, client?: string): Promise<Record<string, any>> {
  const { ok, data } = await tools.run(name, args, { client });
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
    const codes = { '': 'plan-code-missing', ABCD: 'plan-code-invalid', plan_7h9gk: 'plan-code-invalid', [' ' + '0'.repeat(16)]: 'plan-changed' };
    for (const [plan_code, code] of Object.entries(codes)) {
      const data = await refused('upload_draft', { article: 'stations', plan_code }, code);
      assert.match(data['next_step'], /wait for a new approval/);
      // The current code is never told: it needs an approval of the plan shown.
      assert.doesNotMatch(JSON.stringify(data), new RegExp(plan['plan_code']));
    }
    // A code of the wrong form is refused before the site is asked.
    const before = wordpress.requests;
    await refused('upload_draft', { article: 'stations', plan_code: 'plan_7h9gk' }, 'plan-code-invalid', /not made by PressDraft[\s\S]*must never be invented/);
    assert.equal(wordpress.requests, before);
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
    const asked = wordpress.requests;
    await refused('edit_block', { ...edit, plan_code: 'block_1' }, 'plan-code-invalid');
    assert.equal(wordpress.requests, asked);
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
    assert.match((await refused('upload_draft', { article: 'stations', plan_code: '0000000000000000' }, 'plan-changed'))['next_step'], /Nic se nezapsalo/);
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

  it('setup plans the test draft; only upload_draft with the approved code writes it', async () => {
    const args = { target: 'production', url: SITE, test: true, draft: true };
    const data = await call('setup', args);
    assert.equal(data['status'], 'done');
    assert.equal(data['test_draft'], undefined);
    const { article, result, plan_code } = data['test_plan'];
    assert.deepEqual([article, result], ['pressdraft-test', 'create']);
    assert.equal(String(data['summary']).split('\n').at(-1), `Plan code: ${plan_code}`);
    assert.ok(String(data['summary']).includes(SITE));
    assert.match(data['next_step'], /article "pressdraft-test", target "production"[\s\S]*only after explicit approval/);
    assert.deepEqual(wordpress.writes, []);

    const file = path.join(project, 'articles/pressdraft-test/article.md');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('A quote.', 'Something nobody approved.'));
    await refused('upload_draft', { article, plan_code }, 'plan-changed');
    const changed = await call('setup', args);
    assert.equal(changed['test_plan'], undefined);
    assert.match(changed['summary'], /is not the test article/);
    assert.doesNotMatch(JSON.stringify(changed), /Plan code/);

    await writeFile(file, text);
    assert.equal((await call('upload_draft', { article, plan_code }))['status'], 'draft');
  });

  it('setup asks for the author first and leaves the plan of the test draft for later', async () => {
    wordpress.canEditOthers = true;
    const data = await call('setup', { target: 'production', url: SITE, test: true, draft: true });
    assert.ok(data['authors'].length > 1);
    assert.equal(data['test_plan'], undefined);
    assert.doesNotMatch(JSON.stringify(data), /Plan code/);
    assert.match(data['next_step'], /who should be the author[\s\S]*plan_upload[\s\S]*pressdraft-test/);
    assert.deepEqual(wordpress.writes, []);
  });

  it('a site called a test site gets no easier rules', async () => {
    await call('setup', { target: 'production', url: SITE, test: true });
    await writeArticle('Text.');
    const plan = await call('plan_upload', { article: 'stations' });
    assert.equal(plan['test_site'], true);
    assert.match(plan['next_step'], /only after explicit approval/);
    await refused('upload_draft', { article: 'stations', plan_code: '' }, 'plan-code-missing');
    await refused('upload_draft', { article: 'stations', plan_code: '0'.repeat(16) }, 'plan-changed');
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
    await refused('setup', { target: 'production' }, 'project-invalid', /folder of the plugin/);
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
    const data = await call('setup', { target: 'production', url: SITE }, 'claude-code');
    assert.equal(data['status'], 'credentials-missing');
    assert.match(data['summary'], /\/plugin configure pressdraft/);
    // Other clients have no settings form of the plugin.
    const other = await call('setup', { target: 'production', url: SITE }, 'codex-mcp-client');
    assert.doesNotMatch(other['summary'], /\/plugin configure|Claude Code/);
    assert.match(other['summary'], /environment variables/);
    assert.doesNotMatch(data['summary'], /npx|Read-Host/);
    assert.match(data['summary'], /authorize-application\.php\?app_name=PressDraft/);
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

/** The password store of the system, in memory. */
class MemoryStore implements SecretStore {
  readonly label = message('store.windows');
  readonly items = new Map<string, StoredLogin>();
  write(site: string, login: StoredLogin): Promise<void> {
    this.items.set(itemName(site), login);
    return Promise.resolve();
  }
  read(site: string): Promise<StoredLogin | undefined> {
    return Promise.resolve(this.items.get(itemName(site)));
  }
  delete(site: string): Promise<boolean> {
    return Promise.resolve(this.items.delete(itemName(site)));
  }
}

describe('the password from an approval in WordPress', () => {
  let store: MemoryStore;
  let opened: string[];
  const approving = (context: Partial<ToolContext> = {}): ToolRunner =>
    runner({ env: {}, store, approvalWaitMs: 300, openBrowser: (url) => Promise.resolve(Boolean(opened.push(url))), ...context });

  beforeEach(() => {
    store = new MemoryStore();
    opened = [];
    tools = approving();
  });

  /** What WordPress does after the approval: it sends the browser to success_url with the login. */
  async function approve(link: string, user = 'writer', password = SECRET): Promise<void> {
    const back = new URL(new URL(link).searchParams.get('success_url') ?? '');
    back.searchParams.set('site_url', SITE);
    back.searchParams.set('user_login', user);
    back.searchParams.set('password', password);
    assert.equal((await fetch(back)).status, 200);
  }

  it('WordPress 7: opens the approval, takes the password sent back to 127.0.0.1 and stores it for the site', async () => {
    wordpress.version = '7.2';
    const waiting = await call('setup', { target: 'production', url: SITE });
    assert.equal(waiting['status'], 'awaiting-approval');
    assert.equal(waiting['browser_opened'], true);
    assert.deepEqual(opened, [waiting['approval_link']]);
    assert.ok(waiting['approval_link'].startsWith(`${SITE}/wp-admin/authorize-application.php?app_name=PressDraft&app_id=`));
    assert.match(waiting['form_link'], /^http:\/\/127\.0\.0\.1:\d+\/\?state=/);
    assert.match(waiting['next_step'], /call setup again/);
    await assert.rejects(readFile(path.join(project, PROFILE_FILE)), { code: 'ENOENT' });

    await approve(waiting['approval_link']);
    const done = await call('setup', { target: 'production', url: SITE });
    assert.equal(done['status'], 'done');
    assert.equal(done['password_stored'], true);
    assert.match(done['summary'], /stored in Windows Credential Manager as pressdraft:https:\/\/blog\.example\.invalid/);
    assert.deepEqual([...store.items.entries()], [['pressdraft:https://blog.example.invalid', { user: 'writer', password: SECRET }]]);
    assert.doesNotMatch(JSON.stringify(done), new RegExp(SECRET));

    // From now on the other tools take the login from the store.
    wordpress.logins.length = 0;
    assert.equal((await call('check_connection'))['user']['slug'], 'writer');
    assert.ok(wordpress.logins.every((login) => login === 'writer'));
  });

  it('older or unknown WordPress: opens the local page; a password typed into its form is taken', async () => {
    const waiting = await call('setup', { target: 'production', url: SITE });
    assert.deepEqual(opened, [waiting['form_link']]);
    const state = new URL(waiting['form_link']).searchParams.get('state') ?? '';
    const answer = await fetch(new URL('/form', waiting['form_link']), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state, user: 'writer', password: SECRET }),
    });
    assert.equal(answer.status, 200);
    assert.equal((await call('setup', { target: 'production', url: SITE }))['status'], 'done');
    assert.equal(store.items.size, 1);
  });

  it('waits again in the next call without opening the browser again', async () => {
    const first = await call('setup', { target: 'production', url: SITE });
    const second = await call('setup', { target: 'production', url: SITE });
    assert.equal(second['status'], 'awaiting-approval');
    assert.equal(second['approval_link'], first['approval_link']);
    assert.equal(opened.length, 1);
    assert.equal(second['browser_opened'], undefined);
  });

  it('does not open the browser when asked not to', async () => {
    const waiting = await call('setup', { target: 'production', url: SITE, open_browser: false });
    assert.equal(waiting['browser_opened'], false);
    assert.deepEqual(opened, []);
  });

  it('refuses an administrator and revokes the password it was given', async () => {
    wordpress.version = '7.1';
    wordpress.roles = ['administrator'];
    const waiting = await call('setup', { target: 'production', url: SITE });
    await approve(waiting['approval_link'], 'admin');
    const refused = await call('setup', { target: 'production', url: SITE });
    assert.equal(refused['status'], 'account-refused');
    assert.equal(refused['password_revoked'], true);
    assert.match(refused['summary'], /administrator.*revoked that password/);
    assert.match(refused['next_step'], /private window/);
    assert.deepEqual(wordpress.writes, [{ method: 'DELETE', route: `/wp/v2/users/me/application-passwords/${wordpress.passwordUuid}`, body: {} }]);
    assert.equal(store.items.size, 0);
    await assert.rejects(readFile(path.join(project, PROFILE_FILE)), { code: 'ENOENT' });
  });

  it('reports a rejection', async () => {
    wordpress.version = '7.0';
    const waiting = await call('setup', { target: 'production', url: SITE });
    const back = new URL(new URL(waiting['approval_link']).searchParams.get('reject_url') ?? '');
    await fetch(back);
    const rejected = await call('setup', { target: 'production', url: SITE });
    assert.equal(rejected['status'], 'approval-rejected');
    assert.equal(store.items.size, 0);
  });

  /** Hands the approved password to pressdraft: WordPress sends it back, or the user fills in the local form. */
  async function deliver(way: 'wordpress' | 'form', waiting: Record<string, any>, user = 'writer'): Promise<void> {
    if (way === 'wordpress') return approve(waiting['approval_link'], user);
    const state = new URL(waiting['form_link']).searchParams.get('state') ?? '';
    const answer = await fetch(new URL('/form', waiting['form_link']), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state, user, password: SECRET }),
    });
    assert.equal(answer.status, 200);
  }

  for (const way of ['wordpress', 'form'] as const) {
    it(`${way}: a timeout while checking the account keeps the password; the next call goes on without a new approval`, async () => {
      wordpress.version = way === 'wordpress' ? '7.2' : undefined;
      tools = approving({ timeoutMs: 100 });
      const waiting = await call('setup', { target: 'production', url: SITE });
      await deliver(way, waiting);
      wordpress.hang = (_method, route) => route === '/wp/v2/users/me';
      const kept = await call('setup', { target: 'production', url: SITE });
      assert.equal(kept['status'], 'password-kept');
      assert.match(kept['summary'], /do not approve again/i);
      assert.match(kept['next_step'], /call setup again/i);
      assert.equal(store.items.size, 0);
      wordpress.hang = undefined;
      const done = await call('setup', { target: 'production', url: SITE });
      assert.equal(done['status'], 'done');
      assert.equal(done['password_stored'], true);
      assert.equal(store.items.size, 1);
      assert.equal(opened.length, 1);
    });

    it(`${way}: a timeout while reading the site leaves the password stored; the next call reads the site`, async () => {
      wordpress.version = way === 'wordpress' ? '7.2' : undefined;
      tools = approving({ timeoutMs: 100 });
      const waiting = await call('setup', { target: 'production', url: SITE });
      await deliver(way, waiting);
      wordpress.hang = (_method, route) => route === '/wp/v2/categories';
      const stored = await call('setup', { target: 'production', url: SITE });
      assert.equal(stored['status'], 'password-stored');
      assert.equal(stored['password_stored'], true);
      assert.match(stored['summary'], /call the setup again|Call the setup again/i);
      assert.deepEqual([...store.items.values()], [{ user: 'writer', password: SECRET }]);
      wordpress.hang = undefined;
      const done = await call('setup', { target: 'production', url: SITE });
      assert.equal(done['status'], 'done');
      assert.equal(opened.length, 1);
      assert.doesNotMatch(JSON.stringify([stored, done]), new RegExp(SECRET));
    });
  }

  it('never stores an administrator, also not after a first try that timed out', async () => {
    wordpress.version = '7.2';
    wordpress.roles = ['administrator'];
    tools = approving({ timeoutMs: 100 });
    const waiting = await call('setup', { target: 'production', url: SITE });
    await approve(waiting['approval_link'], 'admin');
    wordpress.hang = (_method, route) => route === '/wp/v2/users/me';
    assert.equal((await call('setup', { target: 'production', url: SITE }))['status'], 'password-kept');
    wordpress.hang = undefined;
    const refused = await call('setup', { target: 'production', url: SITE });
    assert.equal(refused['status'], 'account-refused');
    assert.equal(refused['password_revoked'], true);
    assert.equal(store.items.size, 0);
    // The refused password is gone: the next call asks for a new approval.
    assert.equal((await call('setup', { target: 'production', url: SITE }))['status'], 'awaiting-approval');
    assert.equal(store.items.size, 0);
  });

  it('drops a password that WordPress does not accept (401)', async () => {
    wordpress.version = '7.2';
    const waiting = await call('setup', { target: 'production', url: SITE });
    await approve(waiting['approval_link']);
    wordpress.intercept = (_method, route) =>
      route === '/wp/v2/users/me' ? new Response(JSON.stringify({ code: 'rest_not_logged_in', message: 'no' }), { status: 401 }) : undefined;
    const invalid = await call('setup', { target: 'production', url: SITE });
    assert.equal(invalid['status'], 'password-invalid');
    assert.equal(store.items.size, 0);
    wordpress.intercept = undefined;
    const again = await call('setup', { target: 'production', url: SITE });
    assert.equal(again['status'], 'awaiting-approval');
    assert.notEqual(again['approval_link'], waiting['approval_link']);
  });

  it('warns that an earlier, unfinished approval may have left an unused password in WordPress', async () => {
    const approvals = new ApprovalBook();
    tools = approving({ approvals, approvalLifetimeMs: 50 });
    await call('setup', { target: 'production', url: SITE });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const expired = await call('setup', { target: 'production', url: SITE });
    assert.equal(expired['status'], 'approval-expired');
    assert.match(expired['summary'], /unused password "PressDraft"/);
    tools = approving({ approvals });
    const again = await call('setup', { target: 'production', url: SITE });
    assert.equal(again['status'], 'awaiting-approval');
    assert.match(again['summary'], /unused password "PressDraft".*profile\.php#application-passwords-section/s);
  });

  it('waits 30 minutes for an approval, and says that signing in alone is not enough', async () => {
    const waiting = await call('setup', { target: 'production', url: SITE });
    assert.match(waiting['summary'], /30 minutes/);
    assert.match(waiting['summary'], /Signing in alone is not enough/);
  });

  it('answers "working" on a slow site, stores the password at once and writes the profile only when the site is read', async () => {
    tools = approving({ callBudgetMs: 400 });
    const waiting = await call('setup', { target: 'production', url: SITE });
    await approve(waiting['approval_link']);
    wordpress.delayMs = 60;
    const working = await call('setup', { target: 'production', url: SITE });
    assert.equal(working['status'], 'working');
    assert.match(working['next_step'], /same arguments/);
    assert.equal(store.items.size, 1);
    assert.match(working['summary'], /stored/i);
    await assert.rejects(readFile(path.join(project, PROFILE_FILE)), { code: 'ENOENT' });
    let result = working;
    for (let i = 0; i < 20 && result['status'] === 'working'; i++) result = await call('setup', { target: 'production', url: SITE });
    assert.equal(result['status'], 'done');
    assert.equal(result['password_stored'], true);
    await readFile(path.join(project, PROFILE_FILE));
    assert.equal(opened.length, 1);
  });

  it('falls back to the instructions when the site offers no application passwords', async () => {
    wordpress.passwordApproval = null;
    const data = await call('setup', { target: 'production', url: SITE });
    assert.equal(data['status'], 'credentials-missing');
    assert.match(data['summary'], /does not offer application passwords/);
    assert.deepEqual(opened, []);
  });

  it('order: plugin settings, then environment variables, then the store', async () => {
    store.items.set(itemName(SITE), { user: 'stored', password: 'stored-secret' });
    await writeFile(path.join(project, PROFILE_FILE), JSON.stringify({ targets: { production: { url: SITE } } }));
    const used = async (context: Partial<ToolContext>): Promise<string | null | undefined> => {
      tools = approving(context);
      wordpress.logins.length = 0;
      await call('check_connection');
      return wordpress.logins.at(-1);
    };
    assert.equal(await used({}), 'stored');
    assert.equal(await used({ env: ENV }), 'writer');
    assert.equal(await used({ env: ENV, settings: { main: { site: SITE, user: 'from-settings', password: 'x' }, test: {} } }), 'from-settings');
  });

  describe('half a login in the plugin settings', () => {
    const settings = (main: object): Partial<ToolContext> => ({ settings: { main: { site: SITE, ...main }, test: {} } });
    beforeEach(() => writeFile(path.join(project, PROFILE_FILE), JSON.stringify({ language: 'cs', targets: { production: { url: SITE } } })));

    it('gives way to the stored login of the site, and the result says so', async () => {
      store.items.set(itemName(SITE), { user: 'writer', password: SECRET });
      const cases: [Partial<ToolContext>, RegExp][] = [
        [settings({ password: 'old-secret' }), /heslo aplikace bez účtu\. Nepoužilo se; použilo se přihlášení účtu writer/],
        [settings({ user: 'Writer' }), /účet writer bez hesla aplikace/],
        [{ env: { PRESSDRAFT_PRODUCTION_PASSWORD: 'old-secret' } }, /heslo aplikace bez účtu/],
      ];
      for (const [context, notice] of cases) {
        tools = approving(context);
        wordpress.logins.length = 0;
        const data = await call('check_connection');
        assert.match(data['notice'], notice);
        assert.doesNotMatch(JSON.stringify(data), /old-secret/);
        assert.ok(wordpress.logins.length > 0 && wordpress.logins.every((login) => login === 'writer'));
      }
      for (const context of [settings({}), settings({ user: 'writer', password: SECRET })]) {
        tools = approving(context);
        assert.equal((await call('check_connection'))['notice'], undefined);
      }
    });

    it('is an error that names the missing half when no stored login can take its place', async () => {
      const refusedWith = async (context: Partial<ToolContext>, pattern: RegExp): Promise<void> => {
        tools = approving(context);
        const { data } = await tools.run('check_connection', {});
        assert.equal(data['code'], 'credentials-missing');
        assert.match(String(data['error']), pattern);
        assert.match(String(data['next_step']), /která polovina přihlášení chybí/);
        assert.doesNotMatch(JSON.stringify(data), /old-secret|top-secret/);
      };
      await refusedWith(settings({ password: 'old-secret' }), /je heslo aplikace, ale chybí účet/);
      // The account the user named is never replaced by another one; nor is a login of another site used.
      store.items.set(itemName(SITE), { user: 'other', password: SECRET });
      await refusedWith(settings({ user: 'writer' }), /je účet writer, ale chybí heslo aplikace/);
      store.items.clear();
      store.items.set(itemName('https://other.example.invalid'), { user: 'writer', password: SECRET });
      await refusedWith(settings({ password: 'old-secret' }), /je heslo aplikace, ale chybí účet/);
      assert.deepEqual(wordpress.logins, []);
    });

    it('does not stop the setup: the approved login is used by the other tools too', async () => {
      tools = approving(settings({ password: 'old-secret' }));
      await approve((await call('setup', { target: 'production' }))['approval_link']);
      const done = await call('setup', { target: 'production' });
      assert.equal(done['status'], 'done');
      assert.match(done['notice'], /heslo aplikace bez účtu/);
      assert.equal((await call('check_connection'))['user']['slug'], 'writer');
    });

    it('with another account than the approved one: the setup says that the other tools will refuse', async () => {
      tools = approving(settings({ user: 'eva' }));
      await approve((await call('setup', { target: 'production' }))['approval_link']);
      const done = await call('setup', { target: 'production' });
      assert.equal(done['status'], 'done');
      assert.match(done['notice'], /je účet eva bez hesla aplikace, ale připojení je schválené jako writer/);
      assert.equal((await tools.run('check_connection', {})).data['code'], 'credentials-missing');
    });

    it('is named by the setup when the site offers no approval', async () => {
      wordpress.passwordApproval = null;
      tools = approving(settings({ password: 'old-secret' }));
      const data = await call('setup', { target: 'production' });
      assert.equal(data['status'], 'credentials-missing');
      assert.match(data['summary'], /vyplněné jen napůl/);
    });
  });

  it('never gives a stored password to another site', async () => {
    store.items.set(itemName('https://other.example.invalid'), { user: 'other', password: 'other-secret' });
    await writeFile(path.join(project, PROFILE_FILE), JSON.stringify({ targets: { production: { url: SITE } } }));
    tools = approving();
    assert.equal((await tools.run('check_connection', {})).data['code'], 'credentials-missing');
  });

  it('forget_password deletes the item of the site, and nothing else', async () => {
    store.items.set(itemName(SITE), { user: 'writer', password: SECRET });
    store.items.set(itemName('https://other.example.invalid'), { user: 'other', password: 'x' });
    const forgotten = await call('forget_password', { url: `${SITE}/` });
    assert.equal(forgotten['removed'], true);
    assert.match(forgotten['summary'], /profile\.php#application-passwords-section/);
    assert.deepEqual([...store.items.keys()], ['pressdraft:https://other.example.invalid']);
    assert.equal((await call('forget_password', { url: SITE }))['removed'], false);
    assert.equal((await tools.run('forget_password', {})).data['code'], 'profile-missing');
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

describe('the author of new drafts', () => {
  const profileAuthor = async (target = 'production'): Promise<unknown> =>
    JSON.parse(await readFile(path.join(project, PROFILE_FILE), 'utf8')).targets[target].author;

  it('is asked for when nobody has chosen one, and a second setup with only the author writes it without reading the site', async () => {
    wordpress.canEditOthers = true;
    const first = await setUp();
    assert.equal(first['status'], 'done');
    assert.deepEqual(first['author'], { slug: 'writer', source: 'none', signed_in: 'writer', can_choose: true });
    assert.deepEqual(first['authors'], [{ name: 'Eva', slug: 'eva' }, { name: 'Writer', slug: 'writer' }]);
    assert.match(first['summary'], /Nobody has chosen the author of new drafts yet; until then they are by the signed-in account writer/);
    assert.match(first['next_step'], /ask them who should be the author of new drafts.*or the signed-in account writer\. Do not choose for them/s);
    assert.match(first['next_step'], /Call setup again with the same target and author/);
    assert.equal(await profileAuthor(), undefined);

    wordpress.delayMs = 60_000; // a slow site: the second setup must not wait for it
    const requests = wordpress.requests;
    const chosen = await setUp({ author: 'eva' });
    assert.equal(wordpress.requests, requests);
    assert.equal(chosen['status'], 'done');
    assert.deepEqual(chosen['author'], { slug: 'eva', source: 'profile' });
    assert.match(chosen['summary'], /Author of new drafts: Eva \(eva\).*The site was not read again/s);
    assert.match(chosen['next_step'], /who the author of new drafts is now/);
    assert.equal(await profileAuthor(), 'eva');
    wordpress.delayMs = 0;

    // A full setup later does not ask again, and keeps the author.
    const again = await setUp();
    assert.deepEqual(again['author'], { slug: 'eva', source: 'profile', signed_in: 'writer', can_choose: true });
    assert.equal(again['authors'], undefined);
    assert.doesNotMatch(again['next_step'], /who should be the author/);
    assert.equal(await profileAuthor(), 'eva');
    await writeArticle('Text.');
    assert.match((await call('plan_upload', { article: 'stations' }))['summary'], /author Eva/);
  });

  it('may stay the signed-in account, and then it is not asked for again', async () => {
    wordpress.canEditOthers = true;
    await setUp();
    await setUp({ author: 'writer' });
    assert.equal(await profileAuthor(), 'writer');
    const again = await setUp();
    assert.equal(again['author'].source, 'profile');
    assert.doesNotMatch(again['next_step'], /who should be the author/);
    await writeArticle('Text.');
    assert.match((await call('plan_upload', { article: 'stations' }))['summary'], /author Writer/);
  });

  it('is not asked for when the account may not set another one; the summary says that WordPress does it', async () => {
    const done = await setUp();
    assert.equal(done['author'].can_choose, false);
    assert.equal(done['authors'], undefined);
    assert.match(done['summary'], /another author is set in WordPress/);
    assert.doesNotMatch(done['next_step'], /who should be the author/);
  });

  it('unknown to the profile, the setup reads the site: a new author is found, a wrong one refused', async () => {
    wordpress.canEditOthers = true;
    await setUp();
    wordpress.users.push({ id: 3, name: 'Jan', slug: 'jan' });
    const requests = wordpress.requests;
    const found = await setUp({ author: 'jan' });
    assert.ok(wordpress.requests > requests);
    assert.equal(found['author'].slug, 'jan');
    assert.equal(await profileAuthor(), 'jan');
    await refused('setup', { target: 'production', author: 'nobody' }, 'setup-invalid', /no author "nobody"/);
    assert.equal(await profileAuthor(), 'jan');
  });

  it('from the plugin settings wins over the profile, and is not asked for', async () => {
    wordpress.canEditOthers = true;
    tools = pluginRunner({ ...MAIN, author: 'eva' });
    const done = await call('setup', { target: 'produkce' });
    assert.equal(done['author'].source, 'settings');
    assert.doesNotMatch(done['next_step'], /who should be the author/);
    const chosen = await call('setup', { target: 'produkce', author: 'writer' });
    assert.deepEqual(chosen['author'], { slug: 'eva', source: 'settings' });
    assert.match(chosen['summary'], /from the settings: eva/);
    await writeArticle('Text.');
    assert.match((await call('plan_upload', { article: 'stations' }))['summary'], /author Eva/);
  });
});

describe('a request without an answer', () => {
  it('that only read changed nothing, and the advice is to call the same tool again', async () => {
    tools = runner({ timeoutMs: 100 });
    wordpress.hang = (_method, route) => route === '/wp/v2/users/me';
    const { ok, data } = await tools.run('setup', { target: 'production' });
    assert.deepEqual([ok, data['code']], [false, 'timeout']);
    assert.match(String(data['next_step']), /only read: nothing was changed.*call the same tool again/s);
    assert.doesNotMatch(String(data['next_step']), /new plan/);
  });

  it('that may have written leaves it open, and the advice is a new plan', async () => {
    tools = runner({ timeoutMs: 100 });
    await setUp();
    await writeArticle('Text.');
    const plan = await call('plan_upload', { article: 'stations' });
    wordpress.hang = (method, route) => method === 'POST' && route === '/wp/v2/posts';
    const { ok, data } = await tools.run('upload_draft', { article: 'stations', plan_code: plan['plan_code'] });
    assert.deepEqual([ok, data['code']], [false, 'timeout']);
    assert.match(String(data['next_step']), /not certain whether WordPress carried out the request.*new plan/s);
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

  it('has one version in package.json and in the manifests of Claude Code and Codex', async () => {
    const read = async (file: string): Promise<any> => JSON.parse(await readFile(new URL(`../../${file}`, import.meta.url), 'utf8'));
    const { version } = await read('package.json');
    assert.equal((await read('plugin/.claude-plugin/plugin.json')).version, version);
    assert.equal((await read('plugin/.codex-plugin/plugin.json')).version, version);
    assert.equal((await read('package-lock.json')).version, version);
  });

  it('starts for Codex from its own configuration, without the settings of Claude Code', async () => {
    const manifest = JSON.parse(await readFile(path.join(plugin, '.codex-plugin/plugin.json'), 'utf8'));
    assert.equal(manifest.name, 'pressdraft');
    const config = await readFile(path.join(plugin, manifest.mcpServers), 'utf8');
    assert.doesNotMatch(config, /user_config|CLAUDE_/); // Codex fills in neither
    const { command, args, cwd } = JSON.parse(config).mcpServers.pressdraft;
    assert.deepEqual([command, cwd], ['node', '.']); // the arguments are relative to the plugin
    await stat(path.join(plugin, args[0]));
    await stat(path.join(plugin, manifest.skills, 'article/SKILL.md'));
    const market = JSON.parse(await readFile(new URL('../../.agents/plugins/marketplace.json', import.meta.url), 'utf8'));
    const entry = market.plugins.find((item: { name: string }) => item.name === 'pressdraft');
    assert.equal(path.resolve(fileURLToPath(new URL('../../', import.meta.url)), entry.source.path), path.resolve(plugin));
  });

  it('gets all settings of the plugin, and each sensitive one is marked', async () => {
    const { userConfig } = JSON.parse(await readFile(path.join(plugin, '.claude-plugin/plugin.json'), 'utf8'));
    const { env } = JSON.parse(await readFile(path.join(plugin, '.mcp.json'), 'utf8')).mcpServers.pressdraft;
    const used = Object.values(env).map((value) => /^\$\{user_config\.(\w+)\}$/.exec(String(value))?.[1]);
    assert.deepEqual(used, Object.keys(userConfig));
    for (const [name, option] of Object.entries(userConfig)) {
      const { sensitive, required } = option as { sensitive?: boolean; required?: boolean };
      assert.equal(sensitive === true, name.endsWith('password'), name);
      assert.equal(required === true, ['main_site'].includes(name), name);
    }
    // Each field reaches the server under the name that readPluginSettings reads.
    const names = Object.keys(env).map((name) => name.replace(/^PRESSDRAFT_OPTION_/, ''));
    assert.deepEqual(names, ['MAIN_SITE', 'MAIN_USER', 'MAIN_PASSWORD', 'MAIN_AUTHOR', 'TEST_SITE', 'TEST_USER', 'TEST_PASSWORD', 'TEST_AUTHOR']);
  });
});

describe('the folder of the project', () => {
  const free = (context: Partial<ToolContext> = {}): ToolRunner =>
    new ToolRunner({ env: ENV, requireSite: true, fetch: wordpress.fetch, homeFolder: root, ...context });
  const codexMeta = (folder: string): object => ({ 'codex/sandbox-state-meta': { sandboxCwd: pathToFileURL(folder).href } });

  it('comes from the working folder Codex sends with the call', async () => {
    tools = free();
    const { ok, data } = await tools.run('setup', { target: 'production', url: SITE }, { meta: codexMeta(project), client: 'codex-mcp-client' });
    assert.ok(ok, JSON.stringify(data));
    await readFile(path.join(project, PROFILE_FILE));
    const listed = await tools.run('list_articles', {}, { meta: codexMeta(project) });
    assert.ok(listed.ok, JSON.stringify(listed.data));
  });

  it('is asked for when nobody names it, and then taken from the argument', async () => {
    tools = free();
    const unknown = await refused('setup', { target: 'production', url: SITE }, 'project-unknown');
    assert.match(unknown['next_step'], /project set to the absolute path/);
    await call('setup', { target: 'production', url: SITE, project });
    await readFile(path.join(project, PROFILE_FILE));
  });

  it('comes from the only root of a client that offers roots', async () => {
    tools = free();
    const { ok, data } = await tools.run('setup', { target: 'production', url: SITE }, { roots: () => Promise.resolve([project]) });
    assert.ok(ok, JSON.stringify(data));
    await readFile(path.join(project, PROFILE_FILE));
  });

  it('is never a relative path, a missing folder, the home folder, the root of a drive or the plugin', async () => {
    tools = free({ pluginFolders: [project] });
    await refused('setup', { target: 'production', url: SITE, project: 'articles' }, 'project-invalid', /not an absolute path/);
    await refused('setup', { target: 'production', url: SITE, project: path.join(root, 'missing') }, 'project-invalid', /no such folder/);
    await refused('setup', { target: 'production', url: SITE, project: root }, 'project-invalid', /home folder/);
    await refused('setup', { target: 'production', url: SITE, project: path.parse(root).root }, 'project-invalid', /root of a drive/);
    await refused('setup', { target: 'production', url: SITE, project }, 'project-invalid', /folder of the plugin/);
    await refused('setup', { target: 'production', url: SITE }, 'project-unknown');
  });

  it('started in the folder of the plugin, the server asks instead of taking it', async () => {
    tools = free({ startFolder: project, pluginFolders: [project] });
    await refused('setup', { target: 'production', url: SITE }, 'project-unknown');
  });

  it('fixed for the server, it cannot be changed by the argument', async () => {
    const other = await mkdtemp(path.join(root, 'other-'));
    await refused('setup', { target: 'production', url: SITE, project: other }, 'project-mismatch', /works in that folder only/);
    await call('setup', { target: 'production', url: SITE, project });
  });

  it('belongs to the plan code: the same article in another project has another code', async () => {
    await setUp();
    await writeArticle('Text.');
    const first = (await call('plan_upload', { article: 'stations' }))['plan_code'];
    const other = await mkdtemp(path.join(root, 'other-'));
    await cp(project, other, { recursive: true });
    tools = runner({ project: other });
    const second = (await call('plan_upload', { article: 'stations' }))['plan_code'];
    assert.notEqual(first, second);
    await refused('upload_draft', { article: 'stations', plan_code: first }, 'plan-changed');
  });
});

describe('a slow site', () => {
  it('gets "working" answers while an upload goes on, and the upload is written once', async () => {
    await setUp();
    await writeArticle('Text.');
    const plan = await call('plan_upload', { article: 'stations' });
    tools = runner({ callBudgetMs: 150 });
    wordpress.delayMs = 400; // an upload needs several rounds of requests: far more than one budget
    const args = { article: 'stations', plan_code: plan['plan_code'] };
    const first = await call('upload_draft', args);
    assert.equal(first['status'], 'working');
    assert.match(first['next_step'], /same arguments/);
    const other = await call('list_terms');
    assert.equal(other['status'], 'busy', JSON.stringify(other).slice(0, 400));
    let result = first;
    for (let i = 0; i < 40 && result['status'] === 'working'; i++) result = await call('upload_draft', args);
    assert.equal(result['result'], 'created');
    assert.equal(wordpress.posts.size, 1);
    // Asked once more after the result, the old plan no longer fits: nothing is written twice.
    wordpress.delayMs = 0;
    await refused('upload_draft', args, 'plan-changed');
    assert.equal(wordpress.posts.size, 1);
  });

  it('answers within the budget of a call while the setup reads the site', async () => {
    tools = runner({ callBudgetMs: 200 });
    wordpress.delayMs = 50;
    const started = Date.now();
    const first = await call('setup', { target: 'production', url: SITE });
    assert.ok(Date.now() - started < 1000);
    assert.equal(first['status'], 'working');
    await assert.rejects(readFile(path.join(project, PROFILE_FILE)), { code: 'ENOENT' });
    let result = first;
    for (let i = 0; i < 40 && result['status'] === 'working'; i++) result = await call('setup', { target: 'production', url: SITE });
    assert.equal(result['status'], 'done');
    await readFile(path.join(project, PROFILE_FILE));
  });
});

describe('calls that come together', () => {
  /** A runner whose work is only counted: how much ran at once, and what ran in which order. */
  function counting(context: Partial<ToolContext> = {}, ms = 30) {
    const counted = runner(context);
    const seen = { now: 0, most: 0, ran: [] as string[], fail: '' };
    const work = async (name: string, args: unknown): Promise<object> => {
      const { id = name } = args as { id?: string };
      seen.ran.push(id);
      seen.most = Math.max(seen.most, ++seen.now);
      await new Promise((done) => setTimeout(done, ms));
      seen.now--;
      if (seen.fail === id) throw new Error(`failed: ${id}`);
      return { ok: true, data: { id, run: seen.ran.length } };
    };
    Object.assign(counted, { answer: work });
    return { seen, run: (id: string, name = 'edit_block') => counted.run(name, { id }) };
  }
  const settled = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

  for (const name of ['edit_block', 'write_article']) {
    it(`run one after another, into a free queue and behind a running call (${name})`, async () => {
      const { seen, run } = counting();
      const ids = ['A', 'B', 'C', 'D'];
      const answers = await Promise.all(ids.map((id) => run(id, name)));
      assert.equal(seen.most, 1);
      assert.deepEqual(seen.ran, ids);
      assert.deepEqual(answers.map(({ data }) => data['id']), ids);

      const first = run('E', name);
      await settled(10);
      await Promise.all([first, run('F', name), run('G', name), run('H', name)]);
      assert.equal(seen.most, 1);
      assert.deepEqual(seen.ran.slice(4), ['E', 'F', 'G', 'H']);
    });
  }

  it('run in the order they came, however long the check of the folder takes', async () => {
    const { seen, run } = counting({}, 0);
    const ids = Array.from({ length: 200 }, (_, index) => String(index));
    await Promise.all(ids.map((id) => run(id)));
    assert.deepEqual(seen.ran, ids);

    // One whose folder is refused holds nobody up.
    await setUp();
    const [refusal, next] = await Promise.all([tools.run('list_articles', { project: root }), tools.run('list_articles', {})]);
    assert.deepEqual([refusal.data['code'], next.ok], ['project-mismatch', true]);
  });

  it('with the same arguments do the work once and get the same result', async () => {
    const { seen, run } = counting();
    const together = await Promise.all([run('A'), run('A')]);
    assert.deepEqual(seen.ran, ['A']);
    assert.deepEqual(together[0], together[1]);

    const first = run('B');
    await settled(10);
    const [, one, other, two] = await Promise.all([first, run('C'), run('D'), run('C')]);
    assert.deepEqual(seen.ran, ['A', 'B', 'C', 'D']);
    assert.deepEqual(one, two);
    assert.equal(other?.data['id'], 'D');
  });

  it('do not share the work when a call between them changes something', async () => {
    const { seen, run } = counting();
    const all = [run('first'), run('plan', 'plan_upload'), run('text', 'write_article'), run('plan', 'plan_upload')];
    await Promise.all(all);
    assert.deepEqual(seen.ran, ['first', 'plan', 'text', 'plan']);
  });

  it('a result from before a change of the files is not handed out after it', async () => {
    const { seen, run } = counting({ callBudgetMs: 100 }, 150);
    assert.equal((await run('plan', 'plan_upload')).data['status'], 'working');
    await settled(100);
    await Promise.all([run('text', 'write_article'), settled(200)]);
    assert.equal((await run('plan', 'plan_upload')).data['status'], 'working');
    assert.deepEqual(seen.ran, ['plan', 'text', 'plan']);
    // The same while the first one is still running.
    const queue = counting({ callBudgetMs: 1000 }, 100);
    const first = queue.run('plan', 'plan_upload');
    await settled(20);
    await Promise.all([first, queue.run('text', 'write_article'), queue.run('plan', 'plan_upload')]);
    assert.deepEqual(queue.seen.ran, ['plan', 'text', 'plan']);
  });

  it('a failure is not handed out again to a new attempt', async () => {
    await setUp();
    await writeArticle('Text.');
    const args = { article: 'stations', plan_code: (await call('plan_upload', { article: 'stations' }))['plan_code'] };
    tools = runner({ callBudgetMs: 100 });
    wordpress.delayMs = 120;
    wordpress.intercept = (method) => (method === 'POST' ? error(403, 'rest_cannot_create') : undefined);
    const both = await Promise.all([call('upload_draft', args), call('upload_draft', args)]);
    assert.deepEqual(both.map(({ status }) => status), ['working', 'working']);
    await settled(1200);
    assert.equal((await tools.run('upload_draft', args)).ok, false);
    wordpress.intercept = undefined;
    wordpress.delayMs = 0;
    assert.equal((await call('upload_draft', args))['result'], 'created');
  });

  it('a folder check that never ends holds the others up only for the time of its call', async () => {
    await setUp();
    tools = runner({ project: undefined as never, callBudgetMs: 200 });
    const hanging = tools.run('list_articles', {}, { roots: () => new Promise(() => undefined) });
    await settled(100);
    const behind = await tools.run('list_articles', { project });
    assert.equal((await hanging).data['status'], 'busy');
    assert.ok(behind.ok && behind.data['articles']);
    assert.ok((await tools.run('list_articles', { project })).data['articles']);
  });

  it('a result nobody got yet is kept for each call that was told "working"', async () => {
    const { seen, run } = counting({ callBudgetMs: 300 }, 400);
    const one = run('A');
    await settled(200);
    const two = run('A'); // stops waiting later than the first, and gets the result
    assert.equal((await one).data['status'], 'working');
    await settled(0);
    const results = [await two, await run('A')];
    for (const { data } of results) assert.deepEqual(data, { id: 'A', run: 1 });
    await run('A');
    assert.deepEqual(seen.ran, ['A', 'A']); // everybody has the result: the next call is a new one
  });

  it('the result of a write is there also after another tool ran in between', async () => {
    await setUp();
    await writeArticle('Text.');
    const plan = await call('plan_upload', { article: 'stations' });
    const args = { article: 'stations', plan_code: plan['plan_code'] };
    tools = runner({ callBudgetMs: 150 });
    wordpress.delayMs = 120;
    assert.equal((await call('upload_draft', args))['status'], 'working');
    await settled(1200);
    wordpress.delayMs = 0;
    assert.equal((await call('check_connection'))['status'], undefined);
    assert.equal((await call('upload_draft', args))['result'], 'created');
    assert.equal(wordpress.posts.size, 1);
    await refused('upload_draft', args, 'plan-changed');
  });

  it('never run after they answered "busy"', async () => {
    const { seen, run } = counting({ callBudgetMs: 100 }, 250);
    const first = run('A');
    await settled(20);
    const late = await Promise.all([run('B'), run('C'), run('B')]);
    assert.deepEqual(late.map(({ data }) => data['status']), ['busy', 'busy', 'busy']);
    assert.equal((await first).data['status'], 'working');
    await settled(400);
    assert.deepEqual(seen.ran, ['A']);
    // The result of the work that went on is there, and the queue is free again.
    assert.deepEqual((await run('A')).data, { id: 'A', run: 1 });
    await run('D');
    assert.deepEqual(seen.ran, ['A', 'D']);
  });

  it('a call that gives up does not take the work from an identical one that still waits', async () => {
    const { seen, run } = counting({ callBudgetMs: 200 }, 260);
    const first = run('A');
    await settled(20);
    const early = run('B');
    await settled(120);
    const late = run('B');
    assert.equal((await early).data['status'], 'busy');
    await first;
    await late;
    await settled(400);
    assert.deepEqual(seen.ran, ['A', 'B']);
  });

  it('go on after one that failed', async () => {
    const { seen, run } = counting();
    seen.fail = 'A';
    const results = await Promise.allSettled([run('A'), run('B'), run('C')]);
    assert.deepEqual(results.map(({ status }) => status), ['rejected', 'fulfilled', 'fulfilled']);
    assert.equal(seen.most, 1);
    assert.deepEqual((await run('D')).data['id'], 'D');
  });

  it('two approved edits of different blocks: none is lost without saying so', async () => {
    await setUp();
    await writeArticle('First.\n\nSecond.');
    const upload = await call('plan_upload', { article: 'stations' });
    await call('upload_draft', { article: 'stations', plan_code: upload['plan_code'] });
    const edits = [];
    for (const [find, markdown] of [['First', 'First, new.'], ['Second', 'Second, new.']]) {
      const edit = { article: 'stations', find, markdown };
      edits.push({ ...edit, plan_code: (await call('edit_block', edit))['plan_code'] });
    }
    // Something else is running, and both wait behind it; the site is slow to read and to write.
    wordpress.delayMs = 40;
    const running = tools.run('check_connection', {});
    await settled(15);
    const results = await Promise.all(edits.map((edit) => tools.run('edit_block', edit)));
    await running;
    assert.equal(wordpress.mostWaiting.writes, 1);
    const content = wordpress.post.content;
    for (const [index, { ok, data }] of results.entries()) {
      assert.equal(content.includes(edits[index]?.markdown ?? '?'), ok, JSON.stringify(data));
      if (!ok) assert.equal(data['code'], 'plan-changed');
    }
    assert.ok(results.some(({ ok }) => ok));
  });
});

describe('an app that ends the server after every answer, on a slow site', () => {
  // NEXI Studio: a new server for every answer, and the next turn sees only the text of the answers, not the results.
  // Times at a hundredth: a read takes 15 s, a call may take 100 s.
  const fresh = (): ToolRunner => runner({ perAnswer: true, callBudgetMs: 1000 });

  it('plans and uploads, each in one call, with the code passed on only in the text of the answer', async () => {
    await setUp();
    await writeArticle('## Main\n\nText.');
    wordpress.delayMs = 150;

    tools = fresh();
    let started = Date.now();
    const plan = await call('plan_upload', { article: 'stations' }, 'nexi-studio-agent');
    assert.equal(plan['result'], 'create', JSON.stringify(plan).slice(0, 300));
    assert.ok(Date.now() - started < 1000);
    assert.ok(wordpress.mostWaiting.reads > 1);
    const lastLine = String(plan['summary']).split('\n').at(-1) ?? '';
    assert.match(lastLine, /^Plan code: [0-9A-F]{16}$/);
    assert.match(plan['next_step'], new RegExp(`only the text of your answer[\\s\\S]*Copy the last line of the summary \\(Plan code: ${plan['plan_code']}\\)[\\s\\S]*To approve, write: I approve plan ${plan['plan_code']}`));

    // What the next turn has: the answer of the model, as the next step asks for it, and the approval of the user.
    const answer = `Here is the plan.\n${String(plan['summary'])}\nTo approve, write: I approve plan ${String(plan['plan_code'])}`;
    const approval = `I approve plan ${/Plan code: ([0-9A-F]{16})/.exec(answer)?.[1] ?? ''}`;
    const code = /I approve plan ([0-9A-F]{16})/.exec(approval)?.[1] ?? '';

    tools = fresh();
    started = Date.now();
    const upload = await call('upload_draft', { article: 'stations', plan_code: code }, 'nexi-studio-agent');
    assert.equal(upload['result'], 'created', JSON.stringify(upload).slice(0, 300));
    assert.ok(Date.now() - started < 1000);
    assert.equal(wordpress.posts.size, 1);
    assert.equal(wordpress.mostWaiting.writes, 1);
  });

  it('says plainly that there is no result yet, and nothing goes on after the answer', async () => {
    await setUp();
    await writeArticle('Text.');
    wordpress.delayMs = 400;
    tools = runner({ perAnswer: true, callBudgetMs: 100 });
    const { data } = await tools.run('plan_upload', { article: 'stations' }, { client: 'nexi-studio-agent' });
    assert.equal(data['status'], 'working');
    assert.match(String(data['summary']), /has no result yet after \d+ s[\s\S]*no plan was made, nothing is confirmed as written/);
    assert.doesNotMatch(`${String(data['summary'])} ${String(data['next_step'])}`, /work goes on\.|still working/);
  });

  it('a client that keeps the server is not asked to copy the code', async () => {
    await setUp();
    await writeArticle('Text.');
    const plan = await call('plan_upload', { article: 'stations' }, 'claude-code');
    assert.doesNotMatch(plan['next_step'], /Copy the last line/);
    assert.match(String(plan['summary']).split('\n').at(-1) ?? '', /^Plan code: /);
  });
});
