import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConvertError, convert, credentialsFromEnv, LANGUAGES, localize, Message } from '../src/index.js';
import { cs } from '../src/messages/cs.js';
import { en } from '../src/messages/en.js';

const keys = Object.keys(en) as (keyof typeof en)[];
const placeholders = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? ''))].sort();
const error = (run: () => unknown): unknown => {
  try {
    run();
  } catch (thrown) {
    return thrown;
  }
  return assert.fail('nothing was thrown');
};

describe('the message catalog', () => {
  it('has the same placeholders in every language', () => {
    assert.deepEqual(Object.keys(cs).sort(), [...keys].sort());
    for (const key of keys) assert.deepEqual(placeholders(cs[key]), placeholders(en[key]), key);
  });

  it('is translated', () => {
    // Texts made of placeholders and names only are the same in both languages.
    const same = keys.filter((key) => cs[key] === en[key] && /[a-z]{3}/i.test(en[key].replace(/\{\w+\}/g, '')));
    assert.deepEqual(same, ['change.slug']);
  });

  it('has no text that the code does not use, and the code has no text of its own', () => {
    const root = fileURLToPath(new URL('../../src/', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts') && !/messages.(?:en|cs)\.ts$/.test(file));
    const code = files.map((file) => readFileSync(path.join(root, file), 'utf8')).join('\n');
    // Keys built from a code, e.g. `result.${plan.result}`
    const built = /^(?:result|change|action|term)\./;
    assert.deepEqual(keys.filter((key) => !built.test(key) && !code.includes(`'${key}'`)), []);
    const own = [...code.matchAll(/new (?:Wp|Workflow|Convert)Error\(\s*[^,]+,\s*['"`][^)]*\)/g)].map(([text]) => text);
    assert.deepEqual(own, []);
  });

  it('writes nested messages and lists in the language of the whole', () => {
    const inner = new Message('article.field-missing', { field: 'title' });
    const outer = new Message('article.has-problems', { problems: { lines: [inner, 'x'] } });
    assert.equal(outer.in('en'), 'The article has problems:\n- The header field "title" is missing.\n- x');
    assert.equal(outer.in('cs'), 'Článek má chyby:\n- V hlavičce chybí pole „title“.\n- x');
    assert.equal(`${outer}`, outer.in('en'));
    assert.equal(JSON.stringify([inner]), JSON.stringify([inner.in('en')]));
    assert.equal(new Message('summary.changes', { changes: [new Message('change.title'), 'b'] }).in('cs'), 'Změny: titulek, b');
  });

  it('does not fill in placeholders that come from a value', () => {
    assert.equal(new Message('detail.edit', { at: '{by}', by: 'Eva' }).in('en'), '{by}, Eva');
  });
});

describe('errors', () => {
  it('are in English and can be shown in any language', () => {
    const thrown = error(() => convert('text\n\n# H1'));
    assert.ok(thrown instanceof ConvertError);
    assert.equal(thrown.message, 'Line 3: Heading level H1 is not allowed; use H2 to H4.');
    assert.equal(localize(thrown, 'cs'), 'Řádek 3: Nadpis úrovně H1 není povolený; použijte H2 až H4.');
    assert.match(localize(error(() => credentialsFromEnv('a', {})), 'cs'), /^Chybí přihlašovací údaje k cíli „a“: nastavte PRESSDRAFT_A_USER i PRESSDRAFT_A_PASSWORD\./);
    const half = localize(error(() => credentialsFromEnv('a', { PRESSDRAFT_A_PASSWORD: 'top-secret' })), 'cs');
    assert.match(half, /vyplněné jen napůl: .*je heslo aplikace, ale chybí účet .*má přednost před úložištěm hesel.*Doplňte i účet/);
    assert.doesNotMatch(half, /top-secret/);
  });

  it('from elsewhere stay as they are', () => {
    for (const language of LANGUAGES) assert.equal(localize(new Error('Disk full'), language), 'Disk full');
  });
});
