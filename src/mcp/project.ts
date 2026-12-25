import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { message } from '../messages/message.js';
import type { Message } from '../messages/message.js';
import { WorkflowError } from '../workflow/errors.js';

/** Where the folder of the project came from. */
export type ProjectSource = 'server' | 'argument' | 'client' | 'roots' | 'folder';

export interface ProjectChoice {
  folder: string;
  source: ProjectSource;
}

/** What the server knows about the folder of the user's project when a tool is called. */
export interface ProjectHints {
  /** Fixed when the server was started: --project, or CLAUDE_PROJECT_DIR of Claude Code. */
  server?: string | undefined;
  /** The argument `project` of the call. */
  argument?: string | undefined;
  /** The working folder of the conversation, as the client sent it with the call (Codex: sandboxCwd). */
  client?: string | undefined;
  /** Gives the roots of the client, when it offers them. */
  roots?: (() => Promise<string[]>) | undefined;
  /** The folder the server was started in. */
  folder?: string | undefined;
  /** Folders of the plugin; never a project. */
  plugin?: readonly (string | undefined)[];
  /** The home folder of the user; never a project. */
  home?: string;
}

/**
 * Chooses the folder of the user's project for one call. The folder fixed at the start of the server wins (Claude
 * Code); an argument that names another folder is refused. Otherwise the argument, then the working folder the client
 * sent with the call, then its only root, then the folder the server was started in, if it is not the plugin's.
 * A folder must be absolute and exist, and must not be the folder of the plugin, the root of a drive or the home folder.
 */
export async function chooseProject(hints: ProjectHints): Promise<ProjectChoice> {
  const check = (folder: string, source: ProjectSource): Promise<ProjectChoice> => checkProject(folder, source, hints);
  if (hints.server !== undefined) {
    const fixed = await check(hints.server, 'server');
    if (hints.argument !== undefined) {
      const given = await check(hints.argument, 'argument').catch(() => undefined);
      if (given?.folder !== fixed.folder) {
        throw new WorkflowError('project-mismatch', message('project.mismatch', { given: hints.argument, folder: fixed.folder }));
      }
    }
    return fixed;
  }
  if (hints.argument !== undefined) return check(hints.argument, 'argument');
  if (hints.client !== undefined) return check(hints.client, 'client');
  const roots = (await hints.roots?.().catch(() => [])) ?? [];
  if (roots.length === 1 && roots[0] !== undefined) {
    const root = await check(roots[0], 'roots').catch(() => undefined);
    if (root) return root;
  }
  if (hints.folder !== undefined) {
    const started = await check(hints.folder, 'folder').catch(() => undefined);
    if (started) return started;
  }
  throw new WorkflowError('project-unknown', message('project.unknown'));
}

async function checkProject(given: string, source: ProjectSource, hints: ProjectHints): Promise<ProjectChoice> {
  const refuse = (folder: string, reason: Message): never => {
    throw new WorkflowError('project-invalid', message('project.invalid', { folder, reason }));
  };
  if (!path.isAbsolute(given)) refuse(given, message('project.not-absolute'));
  const folder = await realpath(path.resolve(given)).catch(() => undefined);
  const isFolder = folder !== undefined && (await stat(folder).then((info) => info.isDirectory(), () => false));
  if (folder === undefined || !isFolder) return refuse(given, message('project.not-folder'));
  if (path.parse(folder).root === folder) refuse(folder, message('project.drive-root'));
  const home = await realpath(hints.home ?? homedir()).catch(() => hints.home ?? homedir());
  if (same(folder, home)) refuse(folder, message('project.home'));
  for (const plugin of hints.plugin ?? []) {
    if (plugin === undefined) continue;
    const root = await realpath(plugin).catch(() => path.resolve(plugin));
    if (inside(folder, root)) refuse(folder, message('project.plugin'));
  }
  return { folder, source };
}

/** The working folder Codex sends with every call of a server that declares `codex/sandbox-state-meta`. */
export function clientFolder(meta: unknown): string | undefined {
  if (!isRecord(meta)) return undefined;
  for (const key of ['codex/sandbox-state-meta', 'codex/sandbox-state']) {
    const state = meta[key];
    const cwd = isRecord(state) ? state['sandboxCwd'] : undefined;
    if (typeof cwd !== 'string' || cwd === '') continue;
    try {
      return cwd.startsWith('file:') ? fileURLToPath(cwd) : cwd;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** File roots of the client as folders; others are left out. */
export function rootFolders(roots: readonly { uri: string }[]): string[] {
  return roots.flatMap(({ uri }) => {
    try {
      return uri.startsWith('file:') ? [fileURLToPath(uri)] : [];
    } catch {
      return [];
    }
  });
}

function same(a: string, b: string): boolean {
  return path.relative(a, b) === '';
}

function inside(folder: string, root: string): boolean {
  const relative = path.relative(root, folder);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
