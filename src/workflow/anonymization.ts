import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { WorkflowError } from './errors.js';
import { missingFile } from './files.js';

/** What must not get into an article. */
export interface AnonymizationRules {
  /** Real values with their replacements. Found in any letter case, also inside words. */
  replacements: { find: string; replace: string }[];
  /** Shapes of private data, e.g. an e-mail address. */
  patterns: { name: string; regex: RegExp; replace: string }[];
  /** Harmless values. An exception also covers what ends with it, e.g. every address of an example domain. */
  exceptions: string[];
}

/** A finding never contains the value: reports end up in logs and chats. */
export interface AnonymizationFinding {
  file: string;
  line: number;
  /** Name of the pattern, or the number of the replacement in the rules, from 1. */
  rule: string | number;
}

const ZEROS = '00000000-0000-0000-0000-000000000000';

/** Used for the parts that a rule file does not have, and without a rule file. */
export const DEFAULT_PATTERNS: Readonly<Record<string, { regex: string; replace: string }>> = {
  'e-mail': { regex: '\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b', replace: 'user{n}@example.com' },
  GUID: { regex: '\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b', replace: ZEROS },
  'IP address': { regex: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', replace: '192.0.2.{n}' },
  'certificate thumbprint': { regex: '\\b[0-9a-f]{40}\\b', replace: '0'.repeat(40) },
  'private key': { regex: '-----BEGIN [A-Z ]*PRIVATE KEY-----', replace: '' },
};
export const DEFAULT_EXCEPTIONS: readonly string[] = [
  'example.com',
  'example.net',
  'example.org',
  '.example',
  '.invalid',
  '127.0.0.1',
  '0.0.0.0',
];

/**
 * Articles of the support of Microsoft have a GUID at the end of their public address. Only there it is harmless: at
 * the end of the path, on these hosts. Not in a query (`?tenantId=…`) and on no other host, where a GUID in an address
 * usually names a tenant, an app or a file.
 */
const PUBLIC_GUID =
  /(?<![\w.@/-])https:\/\/support\.(?:microsoft|office)\.com\/(?:[^\s?#"'<>()[\]{}\\|`=&;]*[-/])?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?!\/?[\w%=-])/dgi;

/** Folders with the scripts of an article, next to its text. */
const SCRIPT_FOLDERS = ['scripts', 'skripty'];

/** Older Czech names of the settings, still accepted. */
const ALIASES: Readonly<Record<string, string>> = {
  nahrady: 'replacements',
  hledat: 'find',
  nahradit: 'replace',
  vzory: 'patterns',
  nahrada: 'replace',
  vyjimky: 'exceptions',
};

type Json = Record<string, unknown>;

/** Reads the rules of `anonymization.json`. Settings that start with `_` are comments. */
export function parseAnonymizationRules(json: unknown, file: string): AnonymizationRules {
  const invalid = (problem: Message): never => {
    throw new WorkflowError('rules-invalid', message('anonymization.invalid', { file, problem }));
  };
  const wrong = (part: string): never => invalid(message('anonymization.invalid-part', { part }));
  const object = (value: unknown, part: string): Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? withEnglishNames(value as Json) : wrong(part);
  const text = (value: unknown, part: string): string => (typeof value === 'string' ? value : wrong(part));
  const list = (value: unknown, part: string): unknown[] => (Array.isArray(value) ? value : wrong(part));

  const { replacements = [], patterns = DEFAULT_PATTERNS, exceptions = DEFAULT_EXCEPTIONS, ...rest } = object(json, file);
  for (const unknown of Object.keys(rest)) wrong(unknown); // a misspelt name would switch the check off unnoticed
  return {
    replacements: list(replacements, 'replacements').map((item, index) => {
      const part = `replacements[${index}]`;
      const { find, replace = '' } = object(item, part);
      return { find: text(find, part).trim() || wrong(part), replace: text(replace, part) };
    }),
    patterns: Object.entries(object(patterns, 'patterns')).map(([name, item]) => {
      const part = `patterns.${name}`;
      const { regex, replace = '' } = object(item, part);
      try {
        return { name, regex: new RegExp(text(regex, part), 'gi'), replace: text(replace, part) };
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return invalid(message('anonymization.invalid-regex', { name }));
      }
    }),
    exceptions: list(exceptions, 'exceptions').map((item) => text(item, 'exceptions').toLowerCase()).filter(Boolean),
  };
}

function withEnglishNames(object: Json): Json {
  return Object.fromEntries(
    Object.entries(object)
      .filter(([name]) => !name.startsWith('_'))
      .map(([name, value]) => [Object.hasOwn(ALIASES, name) ? (ALIASES[name] ?? name) : name, value]),
  );
}

/** The rules used when the site has none of its own. */
export const defaultAnonymizationRules = (): AnonymizationRules => parseAnonymizationRules({}, '');

/** Finds private data in a text. `file` only names the text in the findings. */
export function scanText(text: string, rules: AnonymizationRules, file: string): AnonymizationFinding[] {
  // Longer values first, so that one value inside another is not reported twice.
  const values = rules.replacements
    .map(({ find }, index) => ({ find: find.toLowerCase(), number: index + 1 }))
    .sort((a, b) => b.find.length - a.find.length);
  const harmless = rules.patterns.map(({ replace }) => replace).filter(Boolean).map(replacementShape);

  const findings: AnonymizationFinding[] = [];
  text.split(/\r\n|\r|\n/).forEach((content, index) => {
    const line = index + 1;
    let rest = content;
    for (const { find, number } of values) {
      const parts = splitIgnoringCase(rest, find);
      if (parts.length === 1) continue;
      findings.push({ file, line, rule: number });
      rest = parts.join('\n');
    }
    // Where a public GUID starts, with its value: a pattern that finds more than the GUID still counts.
    const open = new Map([...rest.matchAll(PUBLIC_GUID)].map((match) => [match.indices?.[1]?.[0], match[1]]));
    for (const { name, regex } of rules.patterns) {
      const found = [...rest.matchAll(regex)].some(
        ({ 0: value, index: at }) =>
          value !== '' && open.get(at) !== value && !isException(value.toLowerCase(), rules.exceptions) && !harmless.some((shape) => shape.test(value)),
      );
      if (found) findings.push({ file, line, rule: name });
    }
  });
  return findings;
}

/** `user{n}@example.com` → what it can look like in a finished article. */
function replacementShape(replace: string): RegExp {
  const parts = replace.split('{n}').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('\\d+')}$`, 'i');
}

function splitIgnoringCase(text: string, lowerCaseValue: string): string[] {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return lower.split(lowerCaseValue); // e.g. the Turkish dotted I
  const parts: string[] = [];
  let from = 0;
  for (let at = lower.indexOf(lowerCaseValue); at >= 0; at = lower.indexOf(lowerCaseValue, from)) {
    parts.push(text.slice(from, at));
    from = at + lowerCaseValue.length;
  }
  return [...parts, text.slice(from)];
}

/** `example.com` covers its subdomains and the e-mail addresses there, but not `myexample.com`. */
function isException(value: string, exceptions: readonly string[]): boolean {
  return exceptions.some(
    (exception) =>
      value === exception ||
      (value.endsWith(exception) && (/^\W/.test(exception) || /\W/.test(value.charAt(value.length - exception.length - 1)))),
  );
}

/** Scans the text files in the script folders of an article. */
export async function scanScripts(folder: string, rules: AnonymizationRules): Promise<AnonymizationFinding[]> {
  const findings: AnonymizationFinding[] = [];
  for (const name of SCRIPT_FOLDERS) {
    const entries = (await readdir(path.join(folder, name), { recursive: true, withFileTypes: true }).catch(missingFile)) ?? [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      const content = decodeText(await readFile(file));
      if (content !== undefined) findings.push(...scanText(content, rules, path.relative(folder, file).replaceAll('\\', '/')));
    }
  }
  return findings;
}

/** Windows tools write scripts in UTF-16 too; a binary file gives undefined. */
function decodeText(data: Buffer): string | undefined {
  if (data[0] === 0xff && data[1] === 0xfe) return data.toString('utf16le');
  return data.includes(0) ? undefined : data.toString('utf8');
}
