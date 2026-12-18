import { realpath } from 'node:fs/promises';
import path from 'node:path';

/** For `.catch`: a missing file gives undefined, other errors stay errors. */
export function missingFile(error: unknown): undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  return undefined;
}

/** The real path of a file in a folder; follows links, so that nothing outside the folder can be used. */
export async function fileInside(folder: string, file: string): Promise<{ path: string } | 'missing' | 'outside'> {
  const target = await realpath(path.join(folder, file)).catch(missingFile);
  if (target === undefined) return 'missing';
  const relative = path.relative(await realpath(folder), target);
  return relative.startsWith('..') || path.isAbsolute(relative) ? 'outside' : { path: target };
}
