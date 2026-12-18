import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { INSTRUCTIONS, ToolRunner, TOOLS } from './tools.js';
import type { ToolContext } from './tools.js';

export function createServer(context: ToolContext, version: string): Server {
  const server = new Server(
    { name: 'pressdraft', title: 'pressdraft', version },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  const runner = new ToolRunner(context);
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...TOOLS] as McpTool[] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { ok, data } = await runner.run(params.name, params.arguments);
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError: !ok };
  });
  return server;
}

const OPTION = /^PRESSDRAFT_OPTION_(.+)$/;

/**
 * The plugin settings arrive as `PRESSDRAFT_OPTION_<TARGET>_…`, empty when they are not filled in. Under their own
 * names an empty setting would hide a variable the user has set in the terminal.
 */
export function withPluginOptions(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = { ...env };
  for (const [name, value] of Object.entries(env)) {
    const option = OPTION.exec(name)?.[1];
    if (option && value && !value.startsWith('${')) result[`PRESSDRAFT_${option}`] = value;
  }
  return result;
}
