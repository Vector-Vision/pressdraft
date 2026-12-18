#!/usr/bin/env node
/*
 * Fails when a file that git would publish contains private data.
 *
 * Generic patterns are below. Words private to the maintainers (names, companies, domains) must not be
 * written here: put them, one per line, into the untracked file .private-denylist or into the
 * environment variable PRESSDRAFT_DENYLIST. Commit authors and messages are checked as well.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
process.chdir(git('rev-parse', '--show-toplevel').trim());

const ALLOWED_HOSTS = /^(?:(?:[\w-]+\.)*example\.invalid|registry\.npmjs\.org|json-schema\.org|localhost|127\.0\.0\.1)$/i;
const ALLOWED_IPS = /^(?:127\.0\.0\.1|0\.0\.0\.0)$/;

const RULES = [
  { name: 'e-mail address', pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi },
  { name: 'IP address', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, allowed: (m) => ALLOWED_IPS.test(m[0]) },
  { name: 'URL of a real site', pattern: /https?:\/\/([^\s/:"'`<>()[\]\\?#]+)/gi, allowed: (m) => ALLOWED_HOSTS.test(m[1]) },
  { name: 'absolute Windows path', pattern: /\b[a-z]:(?:\\|\/(?!\/))/gi },
  { name: 'home folder', pattern: /\/(?:home|Users)\/\w+/g },
  { name: 'media ID that looks real', pattern: /wp-image-\d{4,}|"id":\s*\d{4,}/g },
];

const denylist = [
  ...(existsSync('.private-denylist') ? readFileSync('.private-denylist', 'utf8').split(/\r?\n/) : []),
  ...(process.env.PRESSDRAFT_DENYLIST ?? '').split(/\r?\n/),
]
  .map((word) => word.trim().toLowerCase())
  .filter(Boolean);

// The maintainer's full name is public on purpose (LICENSE, package.json, commit author). Only that exact
// full name is allowed; a denylisted part of it on its own (e.g. the first name) still fails.
const publicAuthor = (JSON.parse(readFileSync('package.json', 'utf8')).author ?? '').trim().toLowerCase();

const findings = [];

function checkWords(where, text) {
  let lower = text.toLowerCase();
  if (publicAuthor) lower = lower.split(publicAuthor).join('\u0000');
  // The word itself is not printed: CI logs of a public repository are public too.
  denylist.forEach((word, index) => {
    if (lower.includes(word)) findings.push(`${where}: private word no. ${index + 1} of the denylist`);
  });
}

const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);
for (const file of files) {
  checkWords(`${file} (file name)`, file);
  if (!existsSync(file)) continue;
  const content = readFileSync(file);
  if (content.includes(0)) {
    findings.push(`${file}: binary file, the scan cannot read it`);
    continue;
  }
  content
    .toString('utf8')
    .split('\n')
    .forEach((line, index) => {
      const where = `${file}:${index + 1}`;
      checkWords(where, line);
      for (const { name, pattern, allowed } of RULES) {
        for (const match of line.matchAll(pattern)) {
          if (!allowed?.(match)) findings.push(`${where}: ${name}: ${match[0]}`);
        }
      }
    });
}

let commits = [];
try {
  git('rev-parse', '--verify', '--quiet', 'HEAD');
  commits = git('log', '--all', '--format=%h%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e').split('\x1e');
} catch {
  // no commit yet
}
for (const commit of commits.map((entry) => entry.trim()).filter(Boolean)) {
  const [hash, author, authorMail, committer, committerMail, message] = commit.split('\x1f');
  checkWords(`commit ${hash}`, [author, authorMail, committer, committerMail, message].join('\n'));
  for (const mail of new Set([authorMail, committerMail])) {
    if (!/noreply/i.test(mail)) findings.push(`commit ${hash}: author or committer e-mail is not a noreply address`);
  }
}

if (denylist.length === 0) {
  console.warn('Warning: no denylist (.private-denylist or PRESSDRAFT_DENYLIST); only generic patterns were checked.');
}
if (findings.length > 0) {
  console.error(findings.join('\n'));
  console.error(`\nPrivacy scan failed: ${findings.length} finding(s).`);
  process.exit(1);
}
console.log(`Privacy scan clean: ${files.length} files, ${denylist.length} private words.`);
