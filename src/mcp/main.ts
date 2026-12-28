import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openBrowser } from './browser.js';
import { HELPER_FLAG, runHelper } from './helper.js';
import { packageFolder } from './package-folder.js';
import { cachedStore, systemStore } from './secret-store.js';
import { createServer } from './server.js';
import { readPluginSettings } from './settings.js';

/** Filled in by the bundler from package.json. */
declare const PRESSDRAFT_VERSION: string;

const env = process.env;
// PRESSDRAFT_PASSWORD_STORE=off: only the plugin settings and the environment, e.g. on a server without a desktop.
const system = env['PRESSDRAFT_PASSWORD_STORE'] === 'off' ? undefined : systemStore();

if (process.argv.includes(HELPER_FLAG)) {
  // The receiver of an approval, for a client that ends the server after every answer.
  await runHelper(system?.approvals);
} else {
  // Only JSON-RPC may go to stdout; everything else goes to stderr.
  const { values } = parseArgs({ options: { project: { type: 'string' } } });
  const settings = readPluginSettings(env);
  // The package for Claude Desktop and NEXI Studio (.mcpb): the folder for articles comes from its settings.
  const packaged = env['PRESSDRAFT_PACKAGE'] === 'mcpb';
  let project: string | undefined;
  let projectProblem: ReturnType<typeof packageFolder> | undefined;
  if (packaged) {
    // Only the folder of the settings, with the variables an app left in it; never the folder the app runs in.
    const chosen = packageFolder(values.project);
    if ('folder' in chosen) {
      project = chosen.folder;
      // It may not exist yet; the default is one in the home folder.
      await mkdir(project, { recursive: true }).catch(() => undefined);
    } else {
      projectProblem = chosen;
    }
  } else {
    // An empty field, or one the app did not fill in, names no folder.
    const given = values.project?.trim();
    // Claude Code names the project; Codex does not, and starts the server in the folder of the plugin.
    const fixed = given && !given.startsWith('${') ? given : env['CLAUDE_PROJECT_DIR'] || undefined;
    project = fixed === undefined ? undefined : path.resolve(fixed);
  }
  const self = fileURLToPath(import.meta.url);
  const root = path.resolve(path.dirname(self), '..');
  const plugin = ['.claude-plugin', '.codex-plugin', 'manifest.json'].some((name) => existsSync(path.join(root, name))) ? root : undefined;
  const seconds = Number(env['PRESSDRAFT_TIMEOUT_SECONDS']);
  // PRESSDRAFT_PER_ANSWER=1 or 0 overrides what the name of the client says about the life of the server.
  const life = env['PRESSDRAFT_PER_ANSWER'];
  const server = createServer(
    {
      ...(project && { project }),
      ...(projectProblem && 'problem' in projectProblem && { projectProblem: projectProblem.problem }),
      ...(!packaged && { startFolder: process.cwd() }),
      pluginFolders: [plugin],
      env,
      settings,
      requireSite: true,
      openBrowser,
      helperEntry: self,
      packaged,
      ...(life === '1' || life === '0' ? { perAnswer: life === '1' } : {}),
      ...(system && { store: cachedStore(system) }),
      ...(seconds > 0 && { timeoutMs: seconds * 1000 }),
    },
    PRESSDRAFT_VERSION,
  );
  await server.connect(new StdioServerTransport());
  console.error(`pressdraft ${PRESSDRAFT_VERSION}, project ${project ?? 'named by each call'}`);
}
