import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openBrowser } from './browser.js';
import { cachedStore, systemStore } from './secret-store.js';
import { createServer } from './server.js';
import { readPluginSettings } from './settings.js';

/** Filled in by the bundler from package.json. */
declare const PRESSDRAFT_VERSION: string;

// Only JSON-RPC may go to stdout; everything else goes to stderr.
const { values } = parseArgs({ options: { project: { type: 'string' } } });
const env = process.env;
const settings = readPluginSettings(env);
const project = path.resolve(values.project ?? (env['CLAUDE_PROJECT_DIR'] || process.cwd()));
const seconds = Number(env['PRESSDRAFT_TIMEOUT_SECONDS']);
// PRESSDRAFT_PASSWORD_STORE=off: only the plugin settings and the environment, e.g. on a server without a desktop.
const system = env['PRESSDRAFT_PASSWORD_STORE'] === 'off' ? undefined : systemStore();
const server = createServer(
  { project, env, settings, requireSite: true, openBrowser, ...(system && { store: cachedStore(system) }), ...(seconds > 0 && { timeoutMs: seconds * 1000 }) },
  PRESSDRAFT_VERSION,
);
await server.connect(new StdioServerTransport());
console.error(`pressdraft ${PRESSDRAFT_VERSION}, project ${project}`);
