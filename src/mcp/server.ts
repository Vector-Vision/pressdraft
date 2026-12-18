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

