// Throwaway connection test (plan Task 1). It touches no files and runs no commands.
import http from 'node:http';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const PORT = 8787;
const KEY = randomBytes(32).toString('base64url');
const LINK_MS = 10 * 60 * 1000;
const links = new Map(); // token -> { name, type, body, expires }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const digest = (text) => createHash('sha256').update(text).digest();

function authState(header) {
  const match = /^Bearer (.+)$/i.exec(header ?? '');
  if (!match) return 'no Bearer header';
  return timingSafeEqual(digest(match[1]), digest(KEY)) ? 'correct' : 'wrong key';
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

// 320x160 image: green left half, blue right half.
function testPng() {
  const width = 320;
  const height = 160;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row.set(x < width / 2 ? [46, 160, 67] : [31, 111, 235], 1 + x * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeLink(base, name, type, body) {
  const token = randomBytes(32).toString('base64url');
  links.set(token, { name, type, body, expires: Date.now() + LINK_MS });
  return `${base}/d/${token}/${name}`;
}

const tools = {
  ping: {
    description: 'Check the connection. Returns a secret word and the time.',
    input: {},
    run: async () => ({ word: 'pineapple', time: new Date().toISOString() }),
  },
  wait: {
    description: 'Wait the given number of seconds, then answer. Used to measure timeouts.',
    input: { seconds: z.number().int().min(1).max(600) },
    run: async ({ seconds }) => {
      await sleep(seconds * 1000);
      return { waited: seconds };
    },
  },
  test_file: {
    description: 'Get a download link to a small text file. Download it and send the file to the user.',
    input: {},
    run: async (_args, base) => ({
      url: makeLink(base, 'pc-remote-test.txt', 'text/plain; charset=utf-8',
        Buffer.from('PC Remote test file.\nملف تجربة\n')),
      valid_minutes: 10,
    }),
  },
  test_image: {
    description: 'Get a test picture (green and blue). Send the picture to the user.',
    input: {},
    run: async (_args, base) => {
      const png = testPng();
      return { url: makeLink(base, 'pc-remote-test.png', 'image/png', png), image: png.toString('base64') };
    },
  },
};

function help(base) {
  return {
    how_to_call: `POST ${base}/api/<tool> with header "Authorization: Bearer <key>" and a JSON body.`,
    tools: Object.entries(tools).map(([name, tool]) => ({
      name,
      description: tool.description,
      input: z.toJSONSchema(z.object(tool.input)),
    })),
  };
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

async function runTool(name, args, base) {
  console.log(`${stamp()}    tool ${name} ${JSON.stringify(args)}`);
  const result = await tools[name].run(args, base);
  console.log(`${stamp()}    tool ${name} finished`);
  return result;
}

async function handleMcp(req, res, base) {
  const body = await readJson(req);
  console.log(`${stamp()}    MCP message: ${[body].flat().map((m) => m.method ?? 'reply').join(', ')}`);
  const server = new McpServer({ name: 'pc-remote-test', version: '0.0.1' });
  for (const [name, tool] of Object.entries(tools)) {
    server.registerTool(name, { description: tool.description, inputSchema: tool.input }, async (args) => {
      const { image, ...data } = await runTool(name, args, base);
      const content = [{ type: 'text', text: JSON.stringify(data) }];
      if (image) content.push({ type: 'image', data: image, mimeType: 'image/png' });
      return { content };
    });
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const host = req.headers.host ?? `127.0.0.1:${PORT}`;
  const base = `${host.endsWith('.ts.net') ? 'https' : 'http'}://${host}`;
  const path = new URL(req.url, base).pathname;
  const auth = authState(req.headers.authorization);
  const shownPath = path.startsWith('/d/') ? '/d/...' : path;
  const otherAuth = ['x-api-key', 'api-key', 'x-auth-token'].filter((h) => req.headers[h]);
  console.log(`${stamp()} ${req.method} ${shownPath} | agent: ${req.headers['user-agent'] ?? '-'} | key: ${auth}`
    + (otherAuth.length ? ` | also sent: ${otherAuth.join(', ')}` : ''));
  res.on('close', () => {
    if (!res.writableFinished) {
      console.log(`${stamp()}    CALLER GAVE UP after ${Math.round((Date.now() - started) / 1000)}s`);
    }
  });

  try {
    if (path.startsWith('/d/')) {
      const link = links.get(path.split('/')[2]);
      if (!link || link.expires < Date.now()) return sendJson(res, 404, { error: 'link not found' });
      res.writeHead(200, {
        'content-type': link.type,
        'content-disposition': `attachment; filename="${link.name}"`,
      });
      return res.end(link.body);
    }
    // No sign-in (OAuth) flow here; say so plainly to clients that look for one.
    if (path.startsWith('/.well-known/')) return sendJson(res, 404, { error: 'not found' });
    if (auth !== 'correct') return sendJson(res, 401, { error: 'missing or wrong key' });

    if (path === '/mcp') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'use POST' });
      return await handleMcp(req, res, base);
    }
    if (path === '/api/help') return sendJson(res, 200, help(base));
    const name = path.startsWith('/api/') ? path.slice(5) : '';
    if (req.method === 'POST' && Object.hasOwn(tools, name)) {
      const parsed = z.object(tools[name].input).safeParse(await readJson(req));
      if (!parsed.success) return sendJson(res, 400, { error: 'bad arguments' });
      return sendJson(res, 200, await runTool(name, parsed.data, base));
    }
    return sendJson(res, 404, { error: 'unknown route' });
  } catch (error) {
    console.log(`${stamp()}    error: ${error.message}`);
    if (!res.headersSent) sendJson(res, 400, { error: error.message });
  }
});

server.requestTimeout = 0;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Connection test running on http://127.0.0.1:${PORT}`);
  console.log(`Test key (new on every start): ${KEY}`);
  console.log('Press Ctrl+C to stop.\n');
});
