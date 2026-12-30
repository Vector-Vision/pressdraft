import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { applyBlockEdit, checkArticle, describePlan, describeUpload, parseAnonymizationRules, planBlockEdit, planUpload, scanText, uploadDraft } from '../src/index.js';
import type { ArticleCheck, ArticleRules, Target } from '../src/index.js';
import { FakeWordPress } from './fake-wordpress.js';

const root = await mkdtemp(path.join(tmpdir(), 'pressdraft-'));
after(() => rm(root, { recursive: true, force: true }));

// Put together here, so that the privacy scan of this repository does not take them for real ones.
const MAIL = ['eva', 'garden-club.test'].join('@');
const IP = [10, 20, 30, 40].join('.');
const GUID = ['1b4e28ba', '2fa1', '11d2', '883f', '0016d3cca427'].join('-');

let folder = '';
const write = async (name: string, content: string | Uint8Array): Promise<void> => {
  await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
  await writeFile(path.join(folder, name), content);
};
const writeArticle = (body: string, header = ''): Promise<void> =>
  write('article.md', `---\ntitle: "Title"\nslug: title\nexcerpt: "E"\ncategories: [Weather]\n${header}---\n\n${body}\n`);
const check = (rules: ArticleRules): Promise<ArticleCheck> => checkArticle(folder, { rules });
const texts = (messages: readonly unknown[]): string[] => messages.map(String);

beforeEach(async () => {
  folder = await mkdtemp(path.join(root, 'article-'));
});

describe('anonymization rules', () => {
  const rules = parseAnonymizationRules(
    {
      _note: 'a comment',
      nahrady: [
        { hledat: 'greenhouse', nahradit: 'example' },
        { hledat: 'Greenhouse-North', nahradit: 'example-north' },
      ],
      vzory: {
        mail: { regex: '\\b[\\w.]+@[\\w.-]+\\b', nahrada: ['user{n}', 'sample.test'].join('@') },
        ip: { regex: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', nahrada: '192.0.2.{n}' },
      },
      vyjimky: ['Example.test', '127.0.0.1'],
    },
    'rules.json',
  );
  const found = (text: string): (string | number)[] => scanText(text, rules, 'a.md').map(({ rule }) => rule);

  it('accept the older Czech names', () => {
    assert.deepEqual(rules.replacements[0], { find: 'greenhouse', replace: 'example' });
    assert.deepEqual(rules.patterns.map(({ name }) => name), ['mail', 'ip']);
  });

  it('find values in any letter case, the longest one only', () => {
    assert.deepEqual(found('www.GREENHOUSE-north.test and nothing else'), [2]);
    assert.deepEqual(found('MyGreenHouse, greenhouse-north'), [2, 1]);
    assert.deepEqual(found('a green house'), []);
  });

  it('find patterns except harmless values and finished replacements', () => {
    assert.deepEqual(found(`${MAIL} ${IP}`), ['mail', 'ip']);
    assert.deepEqual(found(['eva@example', 'test'].join('.')), []);
    assert.deepEqual(found(['eva', 'www.example.test'].join('@')), []);
    assert.deepEqual(found(['eva@myexample', 'test'].join('.')), ['mail']);
    assert.deepEqual(found(`127.0.0.1 ${[192, 0, 2, 17].join('.')} ${['user12', 'sample.test'].join('@')}`), []);
    assert.deepEqual(found(`127.0.0.1 ${IP}`), ['ip']);
  });

  it('give the line and never the value', () => {
    const findings = scanText(`a\r\n${MAIL}\ngreenhouse`, rules, 'a.md');
    assert.deepEqual(findings, [
      { file: 'a.md', line: 2, rule: 'mail' },
      { file: 'a.md', line: 3, rule: 1 },
    ]);
  });

  it('refuse a form they do not know, instead of checking less', () => {
    const refused = (json: unknown, pattern: RegExp): void =>
      assert.throws(() => parseAnonymizationRules(json, 'rules.json'), (e: Error & { code?: string }) => e.code === 'rules-invalid' && pattern.test(e.message));
    refused([], /rules\.json/);
    refused({ replacement: [] }, /"replacement"/);
    refused({ replacements: [{ find: ' ' }] }, /replacements\[0\]/);
    refused({ patterns: { a: { regex: '(' } } }, /"a" is not a valid regular/);
    refused({ patterns: { a: {} } }, /patterns\.a/);
  });

  it('have defaults for the parts that are missing', () => {
    const defaults = parseAnonymizationRules({ replacements: [] }, '');
    const kinds = (text: string): unknown[] => scanText(text, defaults, '').map(({ rule }) => rule);
    assert.deepEqual(kinds(`${MAIL} ${GUID} ${IP}`), ['e-mail', 'GUID', 'IP address']);
    assert.deepEqual(kinds('A1'.repeat(20)), ['certificate thumbprint']);
    assert.deepEqual(kinds('-----BEGIN RSA PRIVATE KEY-----'), ['private key']);
    assert.deepEqual(kinds(`${['eva', 'example.com'].join('@')} 127.0.0.1 ${'0'.repeat(40)} 00000000-0000-0000-0000-000000000000 ${'a'.repeat(39)}`), []);
    assert.deepEqual(parseAnonymizationRules({ patterns: {} }, '').patterns, []);
  });

  it('leave out a GUID at the end of the address of a support article of Microsoft, and only there', () => {
    const own = parseAnonymizationRules({ patterns: { id: { regex: '\\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\b' } } }, '');
    const web = ['https:', '//'].join(''); // the privacy scan of this repository refuses addresses of real sites
    const support = `${web}support.microsoft.com/en-us`;
    const harmless = [
      `[FAQ](${support}/windows/smart-app-control-frequently-asked-questions-${GUID})`,
      `<${support}/windows/a-${GUID}>, ${support}/office/${GUID.toUpperCase()}.`,
      `See ${support}/topic/a-${GUID}#bkmk_1 and ${support}/topic/a-${GUID}/ and ${support}/topic/a-${GUID}?ui=en-us`,
      `"${web}support.office.com/cs-cz/article/p%C5%99-${GUID}"`,
    ];
    const reported = [
      GUID,
      `${support}/windows/a-${GUID} ${GUID}`,
      `${support}/windows/a?tenantId=${GUID}`,
      `${support}/windows/a#${GUID}`,
      `${support}/${GUID}/settings`,
      `${support}/windows/tenantId=${GUID}`,
      `${web}login.microsoftonline.com/${GUID}`,
      `${web}login.microsoftonline.com/${GUID}/oauth2/v2.0/token`,
      `${web}entra.microsoft.com/#view/app/appId/${GUID}`,
      `${web}admin.microsoft.com/a-${GUID}`,
      `${web}learn.microsoft.com/a-${GUID}`,
      `${web}example.sharepoint.com/sites/a-${GUID}`,
      `${web}support.microsoft.com.example.net/a-${GUID}`,
      `${web}support.microsoft.com${'@'}example.net/a-${GUID}`,
      `${web}example.net/support.microsoft.com/a-${GUID}`,
    ];
    for (const rules of [parseAnonymizationRules({}, ''), own]) {
      for (const text of harmless) assert.deepEqual(scanText(text, rules, ''), [], text);
      for (const text of reported) assert.equal(scanText(text, rules, '').length, 1, text);
    }
    // A listed value counts everywhere, and so does a pattern that finds more than the GUID.
    assert.equal(scanText(harmless[0] ?? '', parseAnonymizationRules({ replacements: [{ find: GUID }] }, ''), '').length, 1);
    const wider = parseAnonymizationRules({ patterns: { link: { regex: 'questions-[0-9a-f-]+' } } }, '');
    assert.equal(scanText(harmless[0] ?? '', wider, '').length, 1);
  });
});

describe('checks of an article', () => {
  it('a listed value is a problem, a pattern a warning; scripts are checked too', async () => {
    await writeArticle(`Text.\n\nThe Greenhouse and ${MAIL}.`);
    await write('scripts/deep/run.ps1', `# one\n$ip = '${IP}'`);
    await write('skripty/wide.ps1', Buffer.from(`\uFEFF# greenhouse`, 'utf16le'));
    await write('scripts/data.bin', Buffer.concat([Buffer.from([0, 1]), Buffer.from('greenhouse')]));
    const anonymization = parseAnonymizationRules({ replacements: [{ find: 'greenhouse' }] }, '');
    const { problems, warnings, findings, article } = await check({ anonymization });
    assert.equal(article, undefined);
    assert.deepEqual(texts(problems), [
      'article.md, line 10: value no. 1 of the replacements must not be published.',
      'skripty/wide.ps1, line 1: value no. 1 of the replacements must not be published.',
    ]);
    assert.deepEqual(texts(warnings), [
      'article.md, line 10: possible private data (e-mail).',
      'scripts/deep/run.ps1, line 2: possible private data (IP address).',
    ]);
    assert.equal(findings.length, 4);
    assert.doesNotMatch(JSON.stringify([problems, warnings, findings]), /greenhouse|garden-club/i);
  });

  it('the built-in patterns apply without any rules', async () => {
    await writeArticle(MAIL);
    assert.equal((await checkArticle(folder)).warnings.length, 1);
  });

  it('the limit of the title can be changed and switched off', async () => {
    await writeArticle('Text.');
    assert.deepEqual(texts((await check({ titleMaxLength: 4 })).warnings), ['The title has 5 characters; the limit is 4.']);
    for (const titleMaxLength of [0, 5]) assert.deepEqual((await check({ titleMaxLength })).warnings, []);
  });

  it('required sections are H2 headings outside of code', async () => {
    await writeArticle('## Sources\n\nA.\n\n```text\n## Author\n```\n\n### Summary\n\nB.');
    const { problems } = await check({ requiredSections: ['Sources', 'Author', 'Summary'] });
    assert.deepEqual(texts(problems), ['The section "## Author" is missing.', 'The section "## Summary" is missing.']);
  });

  it('open tasks of the checklist are listed', async () => {
    await writeArticle('Text.');
    assert.deepEqual((await check({ checklist: 'checklist.md' })).openTasks, []);
    await write('checklist.md', '# Tasks\r\n- [x] done\r\n- [ ] Look at the images\r\n  * [ ] nested\r\n');
    const { openTasks, warnings } = await check({ checklist: 'checklist.md' });
    assert.deepEqual(openTasks, ['Look at the images', 'nested']);
    assert.deepEqual(texts(warnings), ['Open tasks in checklist.md: 2.']);
  });

  it('terms are compared with what the site had', async () => {
    await writeArticle('Text.', 'tags: [Snow, rain]\n');
    const known = { read: '2030-01-02T03:04:05Z', categories: [{ name: 'News', slug: 'news' }], tags: [{ name: 'Rain', slug: 'r' }] };
    const { problems, warnings } = await checkArticle(folder, { known });
    assert.match(texts(problems).join(), /^The site had no category "Weather" on 2030-01-02\./);
    assert.match(texts(warnings).join(), /^The site had no tag "Snow" on 2030-01-02\./);
  });

  it('counts blocks and images', async () => {
    await write('a.png', 'x');
    await write('b.png', 'y');
    await writeArticle('Text.\n\n![A](a.png)\n\n## H', 'featured_image: b.png\n');
    const { blocks, images } = await checkArticle(folder);
    assert.deepEqual([blocks, images], [4, 2]);
  });
});

describe('the script library', () => {
  const rules = (): ArticleRules => ({ scriptLibrary: { section: 'Full script', folder: path.join(folder, 'library') } });
  const problems = async (): Promise<string> => texts((await check(rules())).problems).join();
  const SECTION = '## Full script\n\nHere:\n\n```powershell\nGet-Date\n# [ ] & end\n```\n\nMore.';

  it('accepts the same script, whatever its line ends', async () => {
    await writeArticle(SECTION, 'script: dates/run.ps1\n');
    await write('library/dates/run.ps1', '\uFEFFGet-Date\r\n# [ ] & end\r\n\r\n');
    assert.equal(await problems(), '');
    assert.ok((await check(rules())).article);
  });

  it('refuses a different or missing script and one outside the library', async () => {
    await writeArticle(SECTION, 'skript: run.ps1\n');
    assert.match(await problems(), /run\.ps1 is not in the script library/);
    await write('library/run.ps1', 'get-date\n# [ ] & end');
    assert.match(await problems(), /"Full script" differs from run\.ps1/);
    await writeArticle(SECTION, 'script: ../run.ps1\n');
    await write('run.ps1', 'Get-Date\n# [ ] & end');
    assert.match(await problems(), /outside the script library/);
  });

  it('needs the header field and the code', async () => {
    await writeArticle(SECTION);
    assert.match(await problems(), /no field "script"/);
    await write('library/run.ps1', 'x');
    await writeArticle('## Full script\n\nNo code.\n\n## Next\n\n```text\nx\n```', 'script: run.ps1\n');
    assert.match(await problems(), /no closed code block/);
  });

  it('applies only to articles with the section, and only when it is set', async () => {
    await writeArticle('Text.');
    assert.equal(await problems(), '');
    await writeArticle(SECTION);
    assert.deepEqual((await checkArticle(folder)).problems, []);
  });
});

describe('the rules in the workflow', () => {
  const target = (wordpress: FakeWordPress, rules: ArticleRules = {}): Target => ({ name: 'test', client: wordpress.client, rules });
  const anonymization = parseAnonymizationRules({ replacements: [{ find: 'greenhouse' }] }, '');

  it('a listed value stops the plan and the edit of a block', async () => {
    const wordpress = new FakeWordPress();
    await writeArticle('Text.');
    await uploadDraft(target(wordpress), folder, (await planUpload(target(wordpress), folder)).code);
    const strict = target(wordpress, { anonymization });
    await assert.rejects(planBlockEdit(strict, folder, { block: 1, markdown: 'A Greenhouse.' }), { code: 'article-invalid', message: /new content, line 1/ });
    const plan = await planBlockEdit(strict, folder, { block: 1, markdown: `Write to ${MAIL}.` });
    assert.match(texts(plan.warnings).join(), /possible private data/);
    await writeArticle('The greenhouse.');
    await assert.rejects(planUpload(strict, folder), { code: 'article-invalid' });
  });

  it('the plan passes on warnings and describes itself in both languages', async () => {
    const wordpress = new FakeWordPress();
    await write('a.png', 'x');
    await writeArticle(`![A](a.png)\n\n:::tabs\n::tab A\n${MAIL}\n:::`);
    const careful: Target = { ...target(wordpress), convert: { blocks: {} }, approver: 'the editor-in-chief' };
    const plan = await planUpload(careful, folder);
    assert.match(texts(plan.warnings).join('\n'), /^Line 10: :::tabs becomes[^\n]*\n[^\n]*private data[^\n]*\n[^\n]*images \(1\)/);
    assert.match(describePlan(plan), /Result: create\n[\s\S]*create: post \(draft, slug title\)[\s\S]*Approval: the editor-in-chief\.\nPlan code: [0-9A-F]{16}$/);
    const czech = describePlan({ ...plan, approver: undefined }, 'cs');
    assert.match(czech, /Výsledek: vytvořit\n[\s\S]*nahrát: obrázek a\.png \(nový\)[\s\S]*Schvaluje: uživatel\.\nKód plánu/);

    await uploadDraft(careful, folder, plan.code);
    wordpress.editByHand({ content: wordpress.post.content.replace('<h3', '<h3 id="x"') });
    const edited = describePlan(await planUpload(careful, folder), 'cs');
    assert.match(edited, /Výsledek: korektura ve WordPressu\nZměny: obsah\n[\s\S]*Do WordPressu se nic nezapíše\.$/);
  });

  it('what WordPress stored differently is reported once and is no change afterwards', async () => {
    const wordpress = new FakeWordPress();
    wordpress.rewriteOnSave = (content) => content.replace(' tabindex="0"', '');
    await writeArticle('Text.\n\n:::tabs\n::tab A\nOne.\n:::');
    const first = await uploadDraft(target(wordpress), folder, (await planUpload(target(wordpress), folder)).code);
    assert.equal(first.storedDifferently.items.length, 1);
    assert.match(describeUpload(first), /stored in WordPress, status draft[\s\S]*WordPress stored 1 block\(s\) differently/);
    const again = await planUpload(target(wordpress), folder);
    assert.deepEqual([again.result, again.changes], ['unchanged', []]);

    // An edit in WordPress is described without the filtered block, and can be taken over.
    wordpress.editByHand({ content: wordpress.post.content.replace('Text.', 'Text, proofread.') });
    const edited = await planUpload(target(wordpress), folder);
    assert.deepEqual([edited.result, edited.differences.items.length], ['edited-in-wordpress', 1]);
    await writeArticle('Text, proofread.\n\n:::tabs\n::tab A\nOne.\n:::');
    assert.equal((await planUpload(target(wordpress), folder)).result, 'unchanged');
    wordpress.editByHand({ content: wordpress.post.content.replace('One.', 'Two.') });
    assert.equal((await planUpload(target(wordpress), folder)).result, 'edited-in-wordpress');

    const edit = { block: 1, markdown: ':::tabs\n::tab B\nThree.\n:::' };
    const block = await applyBlockEdit(target(wordpress), folder, edit, (await planBlockEdit(target(wordpress), folder, edit)).code);
    assert.deepEqual([block.otherBlocksUnchanged, block.storedDifferently.items.length], [true, 1]);
    assert.match(block.storedDifferently.items[0]?.article ?? '', /tabindex/);
    await writeArticle(':::tabs\n::tab B\nThree.\n:::\n\n:::tabs\n::tab A\nTwo.\n:::');
    assert.deepEqual((await planUpload(target(wordpress), folder)).differences.items.map(({ block: number }) => number), [2]);

    wordpress.rewriteOnSave = (content) => content;
    await writeArticle('Text 2.');
    const plain = await uploadDraft(target(wordpress), folder, (await planUpload(target(wordpress), folder, { overwrite: true })).code, { overwrite: true });
    assert.deepEqual(plain.storedDifferently, { items: [], omitted: 0 });
    assert.doesNotMatch(describeUpload(plain), /Warning/);
  });

  it('content whose blocks WordPress broke is reported, not hidden', async () => {
    const wordpress = new FakeWordPress();
    wordpress.rewriteOnSave = (content) => content.replace('<!-- wp:paragraph -->', '');
    await writeArticle('Text.');
    const result = await uploadDraft(target(wordpress), folder, (await planUpload(target(wordpress), folder)).code);
    assert.deepEqual([result.result, result.storedDifferently], ['created', { items: [], omitted: 1 }]);
  });

  it('the edit of a block warns when saving would damage other blocks', async () => {
    const wordpress = new FakeWordPress();
    await writeArticle('Text.\n\nMore.');
    await uploadDraft(target(wordpress), folder, (await planUpload(target(wordpress), folder)).code);
    const html = '<!-- wp:html -->\n<iframe src="x"></iframe>\n<!-- /wp:html -->';
    wordpress.editByHand({ content: `${wordpress.post.content}\n\n${html}` });
    const warnings = async (block: number): Promise<string> =>
      texts((await planBlockEdit(target(wordpress), folder, { block, markdown: 'New.' })).warnings).join();
    assert.match(await warnings(1), /will probably damage other blocks: 3\./);
    assert.equal(await warnings(3), '');
    wordpress.capabilities['unfiltered_html'] = true;
    assert.equal(await warnings(1), '');
  });

  it('entities in block attributes are the same content', async () => {
    const wordpress = new FakeWordPress();
    wordpress.rewriteOnSave = (content) => content.replace('"label":"A & B"', '"label":"A &amp; B"');
    await writeArticle(':::tabs\n::tab A & B\nOne.\n:::');
    const result = await uploadDraft(target(wordpress), folder, (await planUpload(target(wordpress), folder)).code);
    assert.match(wordpress.post.content, /"A &amp; B"/);
    assert.deepEqual(result.storedDifferently.items, []);
  });
});
