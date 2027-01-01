import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, beforeEach, describe, it } from 'node:test';
import { checkArticle, checkOptions, convert, loadProfile, openTarget, parseAnonymizationRules, PROFILE_FILE, saveProfile, setUp, uploadDraft, USED_BLOCKS } from '../src/index.js';
import type { SetupAnswers, SetupOptions, SetupResult } from '../src/index.js';
import { runCommand } from '../src/setup/command.js';
import { TEMPLATES } from '../src/setup/templates.js';
import { terminalDialog } from '../src/setup/terminal.js';
import { parseArticle } from '../src/workflow/header.js';
import { error, FakeWordPress, SITE } from './fake-wordpress.js';

const root = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
after(() => rm(root, { recursive: true, force: true }));

const ENV = { PRESSDRAFT_GARDEN_USER: 'writer', PRESSDRAFT_GARDEN_PASSWORD: 'top-secret-1' };
let folder = '';
let wordpress: FakeWordPress;
let said: string[];

beforeEach(async () => {
  folder = await mkdtemp(path.join(root, 'project-'));
  wordpress = new FakeWordPress();
  wordpress.canEditOthers = false;
  said = [];
});

/** Runs the setup with a person who gives these answers in turn. */
async function run(replies: string[], answers: SetupAnswers = {}, options: Partial<SetupOptions> = {}): Promise<SetupResult> {
  const left = [...replies];
  const result = await setUp({
    folder,
    answers,
    env: ENV,
    fetch: wordpress.fetch,
    dialog: {
      tell: (text) => said.push(text),
      ask: (question) => {
        said.push(question);
        return Promise.resolve(left.shift());
      },
    },
    ...options,
  });
  assert.deepEqual(left, [], 'answers nobody asked for');
  return result;
}
const output = (): string => said.join('\n');
const files = async (): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();

describe('the setup', () => {
  it('asks for everything, checks the site and writes the profile with the templates', async () => {
    wordpress.blockTypes = USED_BLOCKS.filter((name) => !name.startsWith('core/tab') || name === 'core/table');
    // language, address (first a wrong one), name (first a wrong one), test site, approver, test draft
    const result = await run(['', 'nonsense', `${SITE}/`, 'my garden', 'garden', 'y', '', 'n']);
    assert.equal(result.status, 'done');
    assert.deepEqual(await files(), ['.gitignore', 'anonymization.json', 'inbox/README.md', PROFILE_FILE, 'styleguide.md']);
    const { language, styleguide, anonymization, callouts, targets } = (await loadProfile(folder)).profile;
    assert.deepEqual([language, styleguide, anonymization, callouts?.TIP?.label], ['en', 'styleguide.md', 'anonymization.json', 'Tip']);
    const site = targets['garden'];
    assert.deepEqual([site?.url, site?.restPath, site?.test, site?.author, site?.approver], [SITE, '?rest_route=', true, undefined, undefined]);
    assert.deepEqual([site?.cache?.categories.length, site?.capabilities?.blocks['core/tabs']], [4, 'missing']);
    assert.match(output(), /not a valid URL/);
    assert.match(output(), /Invalid target name/);
    assert.match(output(), /Signed in as Writer/);
    assert.match(output(), /does not have these blocks: core\/tabs, core\/tab-list/);
    assert.match(output(), /WordPress filters the HTML of this account/);
    assert.doesNotMatch(output(), /may edit the posts of others/);
    assert.deepEqual(wordpress.writes, []);
  });

  it('creates the folders, a note in the inbox and a .gitignore, and changes nothing that exists', async () => {
    await run([], { url: SITE, target: 'garden', test: true }, { acceptDefaults: true });
    for (const name of ['inbox', 'articles', 'published']) assert.ok((await stat(path.join(folder, name))).isDirectory(), name);
    assert.match(await readFile(path.join(folder, 'inbox/README.md'), 'utf8'), /one folder for each article/);
    assert.equal(await readFile(path.join(folder, '.gitignore'), 'utf8'), [
      '# PressDraft: originals of the source material and the anonymization rules stay out of git',
      '**/source/',
      '/inbox/*',
      '!/inbox/README.md',
      '/anonymization.json',
      '',
    ].join('\n'));
    assert.match(output(), /Created the folder .*published/);

    // Again, with a .gitignore of the user and the note filled in: only the missing line is added.
    await writeFile(path.join(folder, '.gitignore'), 'node_modules/\r\n**/source/');
    await writeFile(path.join(folder, 'inbox/README.md'), 'Mine.');
    await run([], { url: SITE, target: 'garden', test: true }, { acceptDefaults: true });
    assert.equal(
      await readFile(path.join(folder, '.gitignore'), 'utf8'),
      'node_modules/\r\n**/source/\r\n\r\n# PressDraft: originals of the source material and the anonymization rules stay out of git\r\n/inbox/*\r\n!/inbox/README.md\r\n/anonymization.json\r\n',
    );
    assert.equal(await readFile(path.join(folder, 'inbox/README.md'), 'utf8'), 'Mine.');
    assert.match(output(), /Added to .*\.gitignore: .*\/anonymization\.json/);
    assert.match(output(), /Kept as it is: .*README\.md/);
    const once = await readFile(path.join(folder, '.gitignore'), 'utf8');
    await run([], { url: SITE, target: 'garden', test: true }, { acceptDefaults: true });
    assert.equal(await readFile(path.join(folder, '.gitignore'), 'utf8'), once);
  });

  it('does not create folders outside the project, and writes the note in the language of the profile', async () => {
    await rm(path.join(folder, 'inbox'), { recursive: true, force: true });
    await writeFile(path.join(folder, PROFILE_FILE), JSON.stringify({ language: 'cs', folders: { published: '../elsewhere' }, targets: { garden: { url: SITE } } }));
    await run([], { url: SITE, target: 'garden', test: true }, { acceptDefaults: true });
    assert.match(output(), /Nevytvořeno, protože je mimo projekt: .*elsewhere/);
    assert.equal(existsSync(path.join(folder, '..', 'elsewhere')), false);
    assert.match(await readFile(path.join(folder, 'inbox/README.md'), 'utf8'), /pro každý článek jedna složka/);
  });

  describe('keeps the source material out of git', () => {
    /** Which of these files git ignores, asked from git itself. */
    const ignored = (...names: string[]): string[] => {
      execFileSync('git', ['init', '--quiet'], { cwd: folder });
      return names.filter((name) => {
        const { status, stderr } = spawnSync('git', ['check-ignore', '--quiet', '--no-index', name], { cwd: folder, encoding: 'utf8' });
        assert.ok(status === 0 || status === 1, stderr);
        return status === 0;
      });
    };
    const setup = (folders?: object, more: object = {}): Promise<SetupResult> =>
      writeFile(path.join(folder, PROFILE_FILE), JSON.stringify({ ...more, folders, targets: { garden: { url: SITE } } })).then(() =>
        run([], { url: SITE, target: 'garden' }, { acceptDefaults: true }),
      );
    const gitignore = (): Promise<string> => readFile(path.join(folder, '.gitignore'), 'utf8');

    it('everything in the inbox but its note, also in folders below', async () => {
      await setup();
      const secret = ['inbox/photo.png', 'inbox/station/notes.txt', 'inbox/station/deep/a.ps1', 'inbox/station/README.md', 'articles/x/source/a.png', 'anonymization.json'];
      assert.deepEqual(ignored('inbox/README.md', 'articles/x/article.md', 'articles/x/images/a.png', 'published/inbox/a.md', ...secret), secret);
    });

    it('with the folder the profile names, whatever its name', async () => {
      await setup({ inbox: 'my notes/[in] #1!' });
      assert.deepEqual(ignored('my notes/[in] #1!/README.md', 'my notes/other.txt', 'inbox/a.txt', 'my notes/[in] #1!/a/b.txt'), ['my notes/[in] #1!/a/b.txt']);
    });

    it('with a .gitignore of the user, which is only added to, once', async () => {
      const own = 'node_modules/\n!/inbox/README.md\n';
      await writeFile(path.join(folder, '.gitignore'), own);
      await setup();
      assert.ok((await gitignore()).startsWith(own));
      assert.deepEqual(ignored('inbox/README.md', 'inbox/a/b.txt'), ['inbox/a/b.txt']);
      const once = await gitignore();
      await setup();
      assert.equal(await gitignore(), once);
    });

    it('but names no folder outside the project, and never hides the project or its articles', async () => {
      await setup({ inbox: '../elsewhere' });
      assert.doesNotMatch(await gitignore(), /elsewhere/);
      for (const folders of [{ inbox: '.' }, { inbox: 'texts', drafts: 'texts/articles' }]) {
        await rm(path.join(folder, '.gitignore'));
        await setup(folders);
        assert.deepEqual(ignored('articles/x/article.md', 'texts/articles/x/article.md', 'styleguide.md', 'anonymization.json'), ['anonymization.json']);
        assert.match(output(), /git does not ignore the source material/);
      }
      for (const [folders, more] of [
        [{ inbox: '.', drafts: '../a', published: '../b' }, {}],
        [{}, { styleguide: 'inbox/style.md' }],
        [{}, { scriptLibrary: { section: 'Script', folder: 'inbox/scripts' } }],
      ] as const) {
        said = [];
        await rm(path.join(folder, '.gitignore'));
        await setup(folders, more);
        assert.deepEqual(ignored('inbox/style.md', 'inbox/scripts/a.ps1', 'README.md'), []);
        assert.match(output(), /git does not ignore the source material/);
      }
      // The rule of an earlier setup is the user's now: it is not removed, but the setup says what it does.
      said = [];
      await writeFile(path.join(folder, '.gitignore'), '/inbox/*\n');
      await setup({}, { styleguide: 'inbox/style.md' });
      assert.match(output(), /"\/inbox\/\*" in \.gitignore hides it/);
      assert.doesNotMatch(output(), /does not ignore/);
    });
  });

  it('never prints or saves the password', async () => {
    await run(['y'], { language: 'en', url: SITE, target: 'garden', approver: 'Eva', test: true, draft: true });
    assert.equal(wordpress.posts.size, 1);
    const contents = await Promise.all((await files()).map((file) => readFile(path.join(folder, file), 'utf8')));
    assert.doesNotMatch([output(), ...contents].join('\n'), /top-secret|dG9wLXNlY3Jld|writer:/);
  });

  it('explains the application password when it is missing, and writes nothing', async () => {
    const result = await run(['cs', SITE, 'garden'], {}, { env: {} });
    assert.deepEqual(result, {
      status: 'credentials-missing',
      variables: { user: 'PRESSDRAFT_GARDEN_USER', password: 'PRESSDRAFT_GARDEN_PASSWORD' },
    });
    assert.match(output(), /Hesla aplikací/);
    assert.match(output(), /\$env:PRESSDRAFT_GARDEN_PASSWORD = Read-Host -MaskInput/);
    assert.match(output(), /npx pressdraft init --language cs --target garden --url "https:\/\/blog\.example\.invalid" --folder/);
    assert.deepEqual(await files(), []);
  });

  it('links to the page where WordPress approves an application password, or says that the site has none', async () => {
    await run([], { url: SITE, target: 'garden' }, { env: {}, acceptDefaults: true });
    assert.match(output(), /open https:\/\/blog\.example\.invalid\/wp-admin\/authorize-application\.php\?app_name=PressDraft, click "Yes, I approve of this connection"/);
    wordpress.passwordApproval = null;
    await run([], { url: SITE, target: 'garden' }, { env: {}, acceptDefaults: true });
    assert.match(output(), /does not offer application passwords/);
    // An address on another host is not passed on.
    wordpress.passwordApproval = 'https://elsewhere.example.invalid/approve';
    const before = output().length;
    await run([], { url: SITE, target: 'garden' }, { env: {}, acceptDefaults: true });
    assert.doesNotMatch(output().slice(before), /elsewhere|does not offer/);
  });

  it('refuses an account that cannot write', async () => {
    wordpress.capabilities = { edit_posts: true };
    await assert.rejects(run([], { url: SITE, target: 'garden' }, { acceptDefaults: true }), { code: 'role-insufficient', message: /role Author/ });
    assert.deepEqual(await files(), []);
  });

  it('asks an editor for the author and warns about the strong role', async () => {
    wordpress.canEditOthers = true;
    wordpress.capabilities['unfiltered_html'] = true;
    await run(['', 'nobody', 'eva', 'the editor-in-chief'], { url: SITE, target: 'garden', test: false });
    assert.match(output(), /no author "nobody"\. It has: eva, writer/);
    assert.match(output(), /may edit the posts of others/);
    assert.doesNotMatch(output(), /filters the HTML/);
    const site = (await loadProfile(folder)).profile.targets['garden'];
    assert.deepEqual([site?.author, site?.approver, site?.test], ['eva', 'the editor-in-chief', false]);
  });

  it('keeps what somebody filled in when it runs again', async () => {
    const answers = { url: SITE, target: 'garden' };
    await run([], { ...answers, approver: 'Eva' }, { acceptDefaults: true });
    await writeFile(path.join(folder, 'styleguide.md'), 'Mine.');
    const loaded = await loadProfile(folder);
    Object.assign(loaded.profile, { checks: { titleMaxLength: 50 } });
    loaded.profile.targets['other'] = { url: 'http://localhost:1' };
    Object.assign(loaded.profile.targets['garden'] ?? {}, { author: 'eva', featuredImages: { fallback: 5 } });
    await saveProfile(loaded);
    wordpress.categories.pop();

    await run([], { ...answers, language: 'cs' }, { acceptDefaults: true });
    const { profile } = await loadProfile(folder);
    const site = profile.targets['garden'];
    assert.deepEqual([profile.language, profile.checks?.titleMaxLength, profile.callouts?.TIP?.label], ['cs', 50, 'Tip']);
    assert.deepEqual(Object.keys(profile.targets).sort(), ['garden', 'other']);
    assert.deepEqual([site?.author, site?.approver, site?.featuredImages?.fallback, site?.cache?.categories.length], ['eva', 'Eva', 5, 3]);
    assert.equal(await readFile(path.join(folder, 'styleguide.md'), 'utf8'), 'Mine.');

    const before = await readFile(path.join(folder, PROFILE_FILE), 'utf8');
    assert.deepEqual(await run(['n'], { ...answers, language: 'en' }), { status: 'cancelled' });
    assert.equal(await readFile(path.join(folder, PROFILE_FILE), 'utf8'), before);
  });

  const TEST_DRAFT = { language: 'en', url: SITE, target: 'garden', approver: 'Eva', test: true, draft: true } as const;
  const testArticle = (): string => path.join(folder, 'articles/pressdraft-test');

  it('plans a test draft on a test site only, and without a person it writes nothing to the site', async () => {
    await run([], { ...TEST_DRAFT, draft: false }, { acceptDefaults: true });
    const production = await run([], { ...TEST_DRAFT, test: false }, { acceptDefaults: true });
    assert.ok(production.status === 'done' && production.testPlan === undefined && production.testDraft === undefined);
    assert.match(output(), /this is not a test site/);

    const result = await run([], TEST_DRAFT, { acceptDefaults: true });
    assert.ok(result.status === 'done' && result.testDraft === undefined);
    assert.equal(result.testPlan?.result, 'create');
    assert.match(output(), new RegExp(`Plan code: ${result.testPlan?.code}`));
    assert.deepEqual(wordpress.writes, []);

    // The plan is one like any other: its code, and only its code, uploads the draft.
    const target = await openTarget(result.profile, 'garden', { env: ENV, fetch: wordpress.fetch });
    await assert.rejects(uploadDraft(target, testArticle(), '0'.repeat(16)), { code: 'plan-changed' });
    assert.deepEqual(wordpress.writes, []);
    assert.equal((await uploadDraft(target, testArticle(), result.testPlan?.code ?? '')).status, 'draft');
    assert.match(wordpress.post.content, /wp:tabs/);
    const again = await run([], TEST_DRAFT, { acceptDefaults: true });
    assert.ok(again.status === 'done' && again.testPlan?.result === 'unchanged');
    assert.equal(wordpress.posts.size, 1);
  });

  it('asks a person for the approval after the plan is shown; only a yes uploads the test draft', async () => {
    for (const replies of [['n'], ['y', '']]) { // the second time the setup first asks whether to update the target
      const result = await run(replies, TEST_DRAFT);
      assert.ok(result.status === 'done' && result.testDraft === undefined && result.testPlan === undefined);
      assert.match(said.at(-2) ?? '', /No test draft was written/);
      assert.deepEqual(wordpress.writes, []);
    }
    said = [];
    const { draft: _draft, ...open } = TEST_DRAFT;
    const result = await run(['y', 'y', 'y'], open); // update, prepare the draft, approve the plan
    assert.ok(result.status === 'done');
    assert.deepEqual([result.testDraft?.status, result.testDraft?.id, wordpress.posts.size], ['draft', wordpress.post.id, 1]);
    const plan = said.findIndex((line) => line.includes('Plan code: '));
    const question = said.findIndex((line) => line.includes('Upload this plan'));
    assert.ok(plan >= 0 && question > plan, output());
    assert.ok(said[plan]?.includes(SITE));
  });

  it('takes only a whole yes for the approval, and only one given after the plan', async () => {
    for (const [language, no, yes] of [['en', 'yesterday?', 'YES'], ['cs', 'asi ne', 'Ano']] as const) {
      wordpress.writes.length = 0;
      await rm(path.join(folder, PROFILE_FILE), { force: true });
      said = [];
      const result = await run([no, 'n'], { ...TEST_DRAFT, language });
      assert.ok(result.status === 'done' && result.testDraft === undefined);
      assert.deepEqual(wordpress.writes, []);
      await rm(path.join(folder, PROFILE_FILE));
      await rm(path.join(folder, 'articles'), { recursive: true });
      await run([yes], { ...TEST_DRAFT, language });
      assert.equal(wordpress.writes.length, 1);
      await rm(path.join(folder, 'articles'), { recursive: true });
      wordpress.posts.clear();
    }

    // The question for the approval says that an answer typed before it does not count; the others do not.
    const fresh: string[] = [];
    const result = await run([], TEST_DRAFT, {
      dialog: {
        tell: () => undefined,
        ask: (question, options) => {
          if (options?.onlyNew) fresh.push(question);
          return Promise.resolve(options?.onlyNew ? undefined : 'y');
        },
      },
    });
    assert.match(fresh.join(), /^Upload this plan[^,]*$/);
    // Nobody answers: the plan is left to be approved.
    assert.ok(result.status === 'done' && result.testDraft === undefined && result.testPlan?.code);
  });

  it('refuses a test article the tools would not find, and says what is wrong', async () => {
    await run([], TEST_DRAFT, { acceptDefaults: true });
    await mkdir(path.join(folder, 'published/pressdraft-test'), { recursive: true });
    await writeFile(path.join(folder, 'published/pressdraft-test/article.md'), 'Another one.');
    const result = await run([], TEST_DRAFT, { acceptDefaults: true });
    assert.ok(result.status === 'done' && result.testPlan === undefined);
    assert.match(output(), /more than one article "pressdraft-test"/);
  });

  it('does not plan a test article somebody changed', async () => {
    await run([], TEST_DRAFT, { acceptDefaults: true });
    const file = path.join(testArticle(), 'article.md');
    const template = await readFile(file, 'utf8');
    for (const [text, planned] of [
      [`${template}\nMore.\n`, false],
      [template.replace('"Test of PressDraft"', '"Something else"'), false],
      [template.replaceAll('\n', '\r\n'), true],
      [TEMPLATES.cs.testArticle('Weather'), true],
    ] as const) {
      await writeFile(file, text);
      said = [];
      const result = await run([], TEST_DRAFT, { acceptDefaults: true });
      assert.ok(result.status === 'done');
      assert.equal(result.testPlan !== undefined, planned, output());
      if (!planned) assert.match(output(), /not written: .*pressdraft-test.*is not the test article/);
      assert.equal(await readFile(file, 'utf8'), text);
    }
    assert.deepEqual(wordpress.writes, []);
  });

  it('finishes when the test draft fails', async () => {
    wordpress.intercept = (method) => (method === 'POST' ? error(500, 'db_error') : undefined);
    const result = await run(['y'], TEST_DRAFT);
    assert.ok(result.status === 'done' && result.testDraft === undefined);
    assert.match(output(), /test draft was not written: .*db_error/);
    assert.ok((await files()).includes(PROFILE_FILE));
  });

  it('tells which answer it misses when nobody is there', async () => {
    await assert.rejects(run([], {}, { acceptDefaults: true }), { code: 'setup-invalid', message: /Address of the WordPress site/ });
    await assert.rejects(run(['']), { code: 'setup-invalid', message: /Address/ });
    await assert.rejects(run([], { language: 'xx' as 'en' }), { code: 'setup-invalid' });
  });
});

describe('the templates', () => {
  for (const language of ['en', 'cs'] as const) {
    it(`are valid (${language})`, async () => {
      const { testArticle, anonymization, styleguide } = TEMPLATES[language];
      const { body } = parseArticle(testArticle('A "quoted" name'));
      for (const name of ['tabs', 'accordion', 'details', 'table', 'code', 'quote', 'group']) assert.match(convert(body), new RegExp(`wp:${name}[ ]`));
      assert.equal(parseAnonymizationRules(JSON.parse(anonymization), '').patterns.length, 5);
      assert.match(styleguide, /^# /);

      await run([], { language, url: SITE, target: 'garden', test: true, draft: true }, { acceptDefaults: true });
      const check = await checkArticle(path.join(folder, 'articles/pressdraft-test'), await checkOptions(await loadProfile(folder)));
      assert.deepEqual([check.problems, check.warnings], [[], []]);
    });
  }
});

describe('the dialog in a terminal', () => {
  it('keeps lines that come early, but not for a question that wants a new answer', async () => {
    const input = new PassThrough();
    const shown = new PassThrough();
    const dialog = terminalDialog(input, shown, true);
    input.write('one\ntwo\ny\n');
    assert.equal(await dialog.ask('1: '), 'one');
    assert.equal(await dialog.ask('2: '), 'two');
    const approval = dialog.ask('Upload? ', { onlyNew: true });
    setTimeout(() => input.write('no\n'), 50);
    assert.equal(await approval, 'no');
    input.end('y\n');
    assert.equal(await dialog.ask('Upload? ', { onlyNew: true }), undefined);
    assert.equal(await dialog.ask('3: '), undefined);
    assert.match(String(shown.read()), /1: .*2: .*Upload\? /s);
  });

  it('takes no approval from a pipe', async () => {
    const input = new PassThrough();
    const dialog = terminalDialog(input, new PassThrough());
    input.write('one\ny');
    assert.equal(await dialog.ask('1: '), 'one');
    setTimeout(() => input.write('\ny\ny\n'), 20);
    assert.equal(await dialog.ask('Upload? ', { onlyNew: true }), undefined);
    dialog.close();
  });
});

describe('the command line', () => {
  const command = (...args: string[]): Promise<number> =>
    runCommand(args, { version: '1.2.3', env: ENV, fetch: wordpress.fetch, dialog: { tell: (text) => said.push(text), ask: () => Promise.resolve(undefined) } });

  it('shows the usage and the version', async () => {
    assert.equal(await command('--version'), 0);
    assert.deepEqual(said.splice(0), ['1.2.3']);
    assert.equal(await command('--help', '--language', 'cs'), 0);
    assert.match(said.splice(0).join(), /^Použití: pressdraft init/);
    assert.equal(await command(), 1);
    assert.equal(await command('publish'), 1);
    assert.match(output(), /Unknown command "publish"/);
    assert.equal(await command('init', '--publish'), 1);
    assert.match(output(), /Wrong options: .*--publish/);
  });

  it('runs the setup without questions', async () => {
    const args = ['init', '--folder', folder, '--url', SITE, '--target', 'garden', '--no-test', '--approver', 'Eva', '--yes'];
    assert.equal(await command(...args), 0);
    assert.deepEqual((await loadProfile(folder)).profile.targets['garden']?.approver, 'Eva');
    // With --yes nobody approves a plan.
    assert.equal(await command(...args.filter((arg) => arg !== '--no-test'), '--test', '--draft'), 0);
    assert.match(output(), /Plan code: [0-9A-F]{16}[\s\S]*without --yes/);
    assert.deepEqual(wordpress.writes, []);
  });

  it('tells by the exit code that the credentials are missing', async () => {
    assert.equal(await command('init', '--folder', folder, '--url', SITE, '--target', 'other', '--yes'), 2);
  });

  it('shows errors in the chosen language', async () => {
    wordpress.capabilities = {};
    assert.equal(await command('init', '--folder', folder, '--url', SITE, '--target', 'garden', '--yes', '--language', 'cs'), 1);
    assert.match(said.at(-1) ?? '', /nemůže vytvářet příspěvky/);
  });
});
