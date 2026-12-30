import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { rootFolders } from './project.js';
import { instructionsFor, ToolRunner } from './tools.js';
import type { ToolContext } from './tools.js';

export function createServer(context: ToolContext, version: string): Server {
  const server = new Server(
    { name: 'pressdraft', title: 'PressDraft', version },
    {
      capabilities: {
        tools: {},
        // Codex then sends the working folder of the conversation with every call (sandboxCwd in _meta). Not
        // documented by OpenAI; without it the tools ask for the argument project.
        experimental: { 'codex/sandbox-state-meta': {} },
      },
      instructions: instructionsFor(context),
    },
  );
  const runner = new ToolRunner(context);
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...runner.tools] as McpTool[] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const offersRoots = server.getClientCapabilities()?.roots !== undefined;
    const { ok, data, images = [] } = await runner.run(params.name, params.arguments, {
      meta: params._meta,
      client: server.getClientVersion()?.name,
      roots: offersRoots ? async () => rootFolders((await server.listRoots()).roots) : undefined,
    });
    // An image goes after the text, so that a client that shows text only still gets everything else.
    const pictures = images.map(({ data: bytes, mimeType }) => ({ type: 'image' as const, data: bytes, mimeType }));
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }, ...pictures], isError: !ok };
  });
  return server;
}
