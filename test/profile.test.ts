import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { checkArticle, checkOptions, loadProfile, openTarget, PROFILE_FILE, PROFILE_SCHEMA, refreshTarget, saveProfile, USED_BLOCKS } from '../src/index.js';
import { error, FakeWordPress, SITE } from './fake-wordpress.js';

const root = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
after(() => rm(root, { recursive: true, force: true }));

let folder = '';
const write = async (name: string, content: unknown): Promise<string> => {
  const file = path.join(folder, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
};
const profile = (more: object = {}, site: object = {}): object => ({ ...more, targets: { blog: { url: SITE, ...site } } });
const ENV = { PRESSDRAFT_BLOG_USER: 'writer', PRESSDRAFT_BLOG_PASSWORD: 'secret' };

beforeEach(async () => {
  folder = await mkdtemp(path.join(root, 'project-'));
});

async function refused(json: unknown, pattern: RegExp, code = 'profile-invalid'): Promise<void> {
  await write(PROFILE_FILE, json);
  await assert.rejects(loadProfile(folder), (e: Error & { code?: string }) => {
    assert.equal(e.code, code);
    assert.match(e.message, pattern);
    return true;
  });
}

describe('the schema', () => {
  it('for editors is a copy of the one in use (npm run schema)', async () => {
    const text = await readFile(new URL('../../schema/pressdraft.config.schema.json', import.meta.url), 'utf8');
    assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(PROFILE_SCHEMA)));
  });
});

describe('reading a profile', () => {
  it('works with the folder and with the file', async () => {
    const file = await write(PROFILE_FILE, `\uFEFF${JSON.stringify(profile({ language: 'cs' }))}`);
    for (const location of [folder, file]) {
      const loaded = await loadProfile(location);
      assert.deepEqual([loaded.file, loaded.legacy, loaded.profile.language], [file, false, 'cs']);
    }
    await assert.rejects(loadProfile(root), { code: 'profile-missing' });
  });

  it('names every wrong setting', async () => {
    await refused('{', /not valid JSON/);
    await refused({}, /targets is missing/);
    await refused({ targets: {} }, /targets does not have/);
    await refused(
      { language: 'de', chekcs: {}, checks: { titleMaxLength: -1, requiredSections: ['A', 1] }, targets: { blog: { test: 'yes' } } },
      /language must be one of: en, cs\.\n- chekcs is not a known setting\.\n- checks\.titleMaxLength must be at least 0\.\n- checks\.requiredSections\[1\] must be of the type string\.\n- targets\.blog\.url is missing\.\n- targets\.blog\.test must be/,
    );
    await refused({ targets: { 'my blog': { url: SITE } } }, /targets\.my blog is not a known setting/);
    await refused(profile({}, { url: 'ftp://blog.example.invalid' }), /targets\.blog\.url: The address of the site must use/);
    await refused({ targets: { 'a-b': { url: SITE }, A_B: { url: SITE } } }, /a-b, A_B would share/);
  });

  it('refuses passwords without repeating them', async () => {
    const password = ['abcd', 'EF12', 'ghij', '3456', 'klmn', '7890'].join(' ');
    for (const site of [{ password: 'x1y2' }, { appPassword: 'x1y2' }, { author: password }]) {
      await write(PROFILE_FILE, profile({}, site));
      await assert.rejects(loadProfile(folder), (e: Error) => {
        assert.match(e.message, /looks like a password/);
        assert.doesNotMatch(e.message, /x1y2|EF12/);
        return true;
      });
    }
  });

  it('has no switch for the protections', async () => {
    for (const name of ['status', 'publish', 'overwrite', 'approval', 'createTags']) {
      await refused(profile({ [name]: true }), new RegExp(`${name} is not a known setting`));
      await refused(profile({}, { [name]: true }), new RegExp(`targets\\.blog\\.${name} is not a known setting`));
    }
  });
});

describe('saving a profile', () => {
  it('checks it first and leaves no temporary file', async () => {
    const file = path.join(folder, 'sub', PROFILE_FILE);
    const loaded = { file, legacy: false, profile: { targets: { blog: { url: SITE } } } };
    await saveProfile(loaded);
    assert.deepEqual(await loadProfile(file), loaded);
    await assert.rejects(saveProfile({ ...loaded, profile: { targets: {} } }), { code: 'profile-invalid' });
    assert.deepEqual(await readdir(path.dirname(file)), [PROFILE_FILE]);
  });
});

describe('the older Czech format', () => {
  const LEGACY = {
    _popis: 'comment',
    produkce: { url: SITE, rest: '?rest_route=', credential: 'stored-name', vychozi_stav: 'draft', autor: 'eva' },
    test: { url: 'http://localhost:1', _docker: 'comment', credential: 'other-name', autor: '' },
    nahled_podle_kategorie: { Weather: 7, _note: 1, _vychozi: 8 },
    obrazky: { max_sirka_px: 1600 },
  };

  it('is read as it is, without the name of the stored password', async () => {
    const loaded = await loadProfile(await write('config/old.json', LEGACY));
    const featuredImages = { byCategory: { Weather: 7 }, fallback: 8 };
    assert.deepEqual(loaded.profile, {
      language: 'cs',
      targets: {
        produkce: { url: SITE, restPath: '?rest_route=', author: 'eva', featuredImages },
        test: { url: 'http://localhost:1', test: true, featuredImages },
      },
    });
    assert.equal(loaded.legacy, true);
    await assert.rejects(saveProfile(loaded), { code: 'profile-invalid', message: /older format/ });
    const target = await openTarget(loaded, 'produkce', { env: { PRESSDRAFT_PRODUKCE_USER: 'a', PRESSDRAFT_PRODUKCE_PASSWORD: 'b' } });
    assert.deepEqual([target.name, target.author, target.featuredImages], ['produkce', 'eva', featuredImages]);
  });

  it('cannot ask for another status than draft', async () => {
    const file = await write('old.json', { ...LEGACY, test: { ...LEGACY.test, vychozi_stav: 'publish' } });
    await assert.rejects(loadProfile(file), { code: 'status-not-draft' });
  });
});

describe('a target from the profile', () => {
  it('has the rules, the blocks and the credentials', async () => {
    await write('rules/private.json', { replacements: [{ find: 'greenhouse' }] });
    const settings = {
      anonymization: 'rules/private.json',
      checks: { titleMaxLength: 40, requiredSections: ['Sources'] },
      scriptLibrary: { section: 'Full script', folder: 'library' },
      callouts: { TIP: { className: 'c', label: 'Hint' } },
    };
    const capabilities = { checked: '2030-01-01T00:00:00Z', blocks: { 'core/details': 'available' }, defaultTableLayout: 'auto' };
    await write(PROFILE_FILE, profile(settings, { author: 'eva', approver: 'the editor', capabilities }));
    const target = await openTarget(await loadProfile(folder), undefined, { env: ENV });
    assert.deepEqual([target.name, target.author, target.approver, target.client.url], ['blog', 'eva', 'the editor', SITE]);
    assert.deepEqual(target.convert, { callouts: settings.callouts, blocks: capabilities.blocks, defaultTableLayout: 'auto' });
    assert.equal(target.rules?.scriptLibrary?.folder, path.join(folder, 'library'));
    assert.equal(target.rules?.anonymization?.replacements[0]?.find, 'greenhouse');
    assert.equal(target.rules?.titleMaxLength, 40);
  });

  it('must be named when there are more of them', async () => {
    await write(PROFILE_FILE, { targets: { a: { url: SITE }, b: { url: SITE } } });
    const loaded = await loadProfile(folder);
    await assert.rejects(openTarget(loaded), { code: 'target-unknown', message: /a, b/ });
    await assert.rejects(openTarget(loaded, 'toString'), { code: 'target-unknown' });
    await assert.rejects(openTarget(loaded, 'a', { env: {} }), { code: 'credentials-missing' });
  });

  it('is not opened without the anonymization rules it names', async () => {
    await write(PROFILE_FILE, profile({ anonymization: 'missing.json' }));
    const loaded = await loadProfile(folder);
    await assert.rejects(openTarget(loaded, 'blog', { env: ENV }), { code: 'rules-invalid', message: /missing\.json/ });
    await write('missing.json', '{');
    await assert.rejects(openTarget(loaded, 'blog', { env: ENV }), { code: 'rules-invalid' });
  });

  it('is careful about blocks nobody checked', async () => {
    await write(PROFILE_FILE, profile());
    await write('a/article.md', '---\ntitle: A\nslug: a\nexcerpt: E\ncategories: [Weather]\n---\n\n:::details D\nx\n:::\n');
    const options = await checkOptions(await loadProfile(folder)); // needs no credentials
    const { problems, warnings } = await checkArticle(path.join(folder, 'a'), options);
    assert.deepEqual([problems, warnings.length], [[], 1]);
    assert.match(String(warnings[0]), /not known whether/);
  });

  it('can be read again from the site', async () => {
    const wordpress = new FakeWordPress();
    wordpress.blockTypes = USED_BLOCKS.filter((name) => !name.startsWith('core/tab'));
    await write(PROFILE_FILE, profile({}, { author: 'eva' }));
    const loaded = await loadProfile(folder);
    const first = await refreshTarget(loaded, 'blog', { env: ENV, fetch: wordpress.fetch });
    const { cache, capabilities, author } = first.loaded.profile.targets['blog'] ?? {};
    assert.deepEqual([cache?.categories[1], cache?.authors.length, author], [{ id: 12, name: 'Q&A', slug: 'q-a' }, 2, 'eva']);
    assert.deepEqual([capabilities?.blocks['core/tabs'], capabilities?.blocks['core/details']], ['missing', 'available']);
    assert.equal(first.unknownBlocks, undefined);
    assert.equal(loaded.profile.targets['blog']?.cache, undefined);
    await saveProfile(first.loaded);
    assert.deepEqual((await loadProfile(folder)).profile, first.loaded.profile);

    wordpress.intercept = (_method, route) => (route === '/wp/v2/block-types' ? error(403, 'blocked') : undefined);
    const second = await refreshTarget(first.loaded, undefined, { env: ENV, fetch: wordpress.fetch });
    assert.equal(second.loaded.profile.targets['blog']?.capabilities?.blocks['core/tabs'], 'unknown');
    assert.match(String(second.unknownBlocks), /blocked/);
    assert.deepEqual(wordpress.writes, []);
  });
});
