import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { LoadedProfile } from '../index.js';
import { fileInside } from '../workflow/files.js';
import { GUIDE_TOPICS } from './guide-text.js';

export const TOPICS = ['start', 'site', 'write', 'images', 'upload', 'format', 'setup', 'checklist'] as const;
export type GuideTopic = (typeof TOPICS)[number];

/** What each topic holds; the guide lists them with every answer. */
const CONTENTS: Record<GuideTopic, string> = {
  start: 'the rules and the steps from source material to a draft',
  site: 'the style guide, the anonymization rules and the checks of this site, from the project',
  write: 'source material, outline and writing in detail',
  images: 'anonymization of text, scripts and images',
  upload: 'check, plan, approval, upload and what comes after',
  format: 'the syntax of article.md',
  setup: 'setting up a site',
  checklist: 'the checklist of an article',
};

/**
 * For a model in an app without files of its own and without the skill: how the tools replace access to files. The
 * rest of the guide is the skill itself.
 */
const PACKAGE_NOTES = `# PressDraft in an app without access to files

The folder for articles is reached through the tools of PressDraft only:

- read_file lists a folder or reads a file of the project: the inbox, the source material, an article. It gives the version of a text file.
- write_article writes the text of an article, its checklist or an anonymized script in scripts/, and checks the article. A new article gets its folder in the folder for drafts; give inbox to move its source material into source/. To change a file, read it first and give its version.
- Images come as images. If what you get is only text (e.g. "[netextový obsah]" or "[non-text content]") or nothing, you have NOT seen the image: say so, and let the user look at it. Never write that an image was checked when you could not see it.
- Some apps refuse a call whose arguments look like a secret, e.g. "password = …" in a script. Then tell the user which line it is: they write it into the file themselves, or the app's own file tools do. Never change what the article says to get past the check.
- No profile yet: call setup with the address of the site (from the user or the settings of the app). The password comes by an approval in WordPress; never ask for it.
- Where the steps below say to create folders, move or open files, use read_file and write_article; for images redact_image.`;

/** The text of a topic; the topic site is read from the project. */
export async function guideText(topic: GuideTopic, loaded: LoadedProfile | undefined): Promise<string> {
  const list = `Topics of guide: ${TOPICS.map((name) => `${name} (${CONTENTS[name]})`).join('; ')}.`;
  if (topic === 'start') return `${PACKAGE_NOTES}\n\n${GUIDE_TOPICS.start}\n\n${list}`;
  if (topic !== 'site') return `${GUIDE_TOPICS[topic]}\n\n${list}`;
  if (!loaded) return `No profile (pressdraft.config.json) yet: set the site up first (guide topic "setup").\n\n${list}`;
  const { profile } = loaded;
  const folder = path.dirname(loaded.file);
  const parts = [`# This site\n\nFolders: ${JSON.stringify({ inbox: 'inbox', drafts: 'articles', published: 'published', ...profile.folders })}`];
  if (profile.checks) parts.push(`Checks: ${JSON.stringify(profile.checks)}`);
  for (const [title, file] of [
    ['Style guide', profile.styleguide],
    ['Anonymization rules', profile.anonymization],
  ] as const) {
    if (!file) continue;
    parts.push(`## ${title} (${file})\n\n${await readSiteFile(folder, file)}`);
  }
  return `${parts.join('\n\n')}\n\n${list}`;
}

const MAX_SITE_FILE = 24_000;

async function readSiteFile(folder: string, file: string): Promise<string> {
  const found = await fileInside(folder, file).catch(() => 'missing' as const);
  if (typeof found !== 'object') return found === 'outside' ? '(outside the project; not read)' : '(missing)';
  const text = await readFile(found.path, 'utf8').catch(() => '(not readable)');
  return text.length > MAX_SITE_FILE ? `${text.slice(0, MAX_SITE_FILE)}\n\n(cut after ${MAX_SITE_FILE} characters; read the rest with read_file ${path.posix.normalize(file)})` : text;
}
