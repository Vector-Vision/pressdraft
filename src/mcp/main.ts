import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, withPluginOptions } from './server.js';

/** Filled in by the bundler from package.json. */
declare const PRESSDRAFT_VERSION: string;

// Only JSON-RPC may go to stdout; everything else goes to stderr.
const { values } = parseArgs({ options: { project: { type: 'string' } } });
const env = withPluginOptions(process.env);
const project = path.resolve(values.project ?? (env['CLAUDE_PROJECT_DIR'] || process.cwd()));
const seconds = Number(env['PRESSDRAFT_TIMEOUT_SECONDS']);
const server = createServer({ project, env, requireSite: true, ...(seconds > 0 && { timeoutMs: seconds * 1000 }) }, PRESSDRAFT_VERSION);
await server.connect(new StdioServerTransport());
console.error(`pressdraft ${PRESSDRAFT_VERSION}, project ${project}`);
