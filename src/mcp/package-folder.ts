import { homedir } from 'node:os';
import path from 'node:path';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';

/**
 * Folders an app may leave as variables of the manifest (NEXI Studio passes the default of a field as it is written).
 * Documents, Desktop and Downloads are taken in the home folder, as NEXI Studio substitutes them; a folder redirected by
 * the system (e.g. to OneDrive) is not followed, so that every app ends in the same folder.
 */
const FOLDERS: Record<string, (home: string) => string> = {
  HOME: (home) => home,
  DOCUMENTS: (home) => path.join(home, 'Documents'),
  DESKTOP: (home) => path.join(home, 'Desktop'),
  DOWNLOADS: (home) => path.join(home, 'Downloads'),
  '/': () => path.sep,
  pathSeparator: () => path.sep,
};

/** The folder for articles from the settings of the package: variables filled in, or what is wrong with it. */
export function packageFolder(given: string | undefined, home = homedir()): { folder: string } | { problem: Message } {
  const value = given?.trim() ?? '';
  if (value === '') return { problem: message('project.package-missing') };
  const expanded = value.replace(/\$\{([^}]*)\}/g, (whole, name: string) => FOLDERS[name]?.(home) ?? whole);
  if (expanded.includes('${')) return { problem: message('project.package-variable', { folder: value }) };
  if (!path.isAbsolute(expanded)) return { problem: message('project.invalid', { folder: value, reason: message('project.not-absolute') }) };
  return { folder: path.resolve(expanded) };
}
