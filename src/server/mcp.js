import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { readJson, sendError } from './respond.js';

const text = (value) => ({ type: 'text', text: JSON.stringify(value) });

function toContent(result) {
  if (!result.ok) return { content: [text(result.error)], isError: true };
  const { image, ...rest } = result.data ?? {};
  const content = [text(rest)];
  if (image) content.push({ type: 'image', data: image.base64, mimeType: image.mimeType });
  return { content };
}

/** One stateless MCP exchange: a new server and transport for every request. */
export async function handleMcp(req, res, { registry, log, jsonLimit }) {
  if (req.method !== 'POST') return sendError(res, 'bad_args', 'Use POST.', 405);
  const body = await readJson(req, jsonLimit);

  // The low-level server hands every call to the registry, which checks and logs it.
  const server = new Server({ name: 'pc-remote', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await log.record({ source: 'mcp', tool: 'tools/list', outcome: 'ok' });
    return {
      tools: registry.list().map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: z.toJSONSchema(z.strictObject(tool.input)),
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => toContent(
    await registry.call(params.name, params.arguments ?? {}, 'mcp'),
  ));

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
