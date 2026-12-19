import { spawn } from 'node:child_process';
import path from 'node:path';

/** Opens an address in the default browser; resolves to whether a browser could be started. */
export type BrowserOpener = (url: string) => Promise<boolean>;

/**
 * Starts the default browser without a shell, so that `&` in the address means nothing to a command line.
 * Windows: explorer.exe, which hands the address to the default browser (its exit code means nothing); macOS: open;
 * Linux: xdg-open. Never cmd /c start: cmd would read the & in an address as a new command.
 */
export const openBrowser: BrowserOpener = (url) => {
  if (!/^https?:\/\//.test(url)) return Promise.resolve(false);
  const root = process.env['SystemRoot'] ?? process.env['windir'];
  if (process.platform === 'win32' && !root) return Promise.resolve(false);
  const [command, args]: [string, string[]] =
    process.platform === 'win32'
      ? [path.win32.join(root ?? '', 'explorer.exe'), [url]]
      : process.platform === 'darwin'
        ? ['/usr/bin/open', [url]]
        : ['xdg-open', [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
};
