import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ToolError } from '../core/errors.js';
import { handleMcp } from './mcp.js';
import { readJson, sendError, sendJson, statusFor } from './respond.js';
import { handleApi } from './web-api.js';

const HOOK_LIMIT = 10_000_000;
const TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.zip': 'application/zip',
};

const digest = (value) => createHash('sha256').update(value).digest();
const sourceOf = (route) => {
  if (route === '/mcp') return 'mcp';
  if (route.startsWith('/hook/')) return 'hook';
  return route.startsWith('/d/') ? 'download' : 'api';
};

export async function startServer({
  registry, auth, downloads, log, hookToken, onHook, onRequest = () => {}, maxBytes, port: preferred,
  healthToken,
}) {
  // Room for a base64 file inside JSON.
  const jsonLimit = Math.ceil(maxBytes * 1.4) + 65_536;
  const context = { registry, log, maxBytes, jsonLimit, statusFor };

  async function reject(req, res, route, status, code, message) {
    await log.record({
      source: sourceOf(route),
      tool: 'request',
      args: { method: req.method, route },
      outcome: 'rejected',
      detail: message,
    }).catch(() => {});
    sendError(res, code, message, status);
  }

  /** Records an action before it happens; without a record it does not happen. */
  async function mustLog(entry) {
    try {
      await log.record(entry);
    } catch (error) {
      throw new ToolError('log_unavailable', `Nothing was done: the activity log cannot be written (${error.message}).`);
    }
  }

  async function download(req, res, route) {
    const file = ['GET', 'HEAD'].includes(req.method) ? downloads.resolve(route.split('/')[2]) : null;
    const info = file && await stat(file).catch(() => null);
    if (!info?.isFile()) return reject(req, res, route, 404, 'not_found', 'This link does not work or has expired.');
    await mustLog({ source: 'download', tool: 'download', args: { file }, outcome: 'started' });
    const name = path.basename(file);
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
    const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    return pipeline(createReadStream(file), res);
  }

  async function hook(req, res) {
    const input = await readJson(req, HOOK_LIMIT);
    await mustLog({
      source: 'hook',
      tool: String(input.tool_name),
      args: { command: input.tool_input?.command, cwd: input.cwd },
      outcome: 'started',
      detail: 'command from Claude Code',
    });
    sendJson(res, 200, await onHook(input));
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname;
    if (route.startsWith('/d/')) return download(req, res, route);

    // The app testing its own public address. It does nothing, so it is not logged.
    if (route === '/health' && healthToken
      && timingSafeEqual(digest(req.headers['x-pcremote-check'] ?? ''), digest(healthToken))) {
      res.writeHead(204);
      return res.end();
    }

    if (route === '/hook/delete') {
      // Only Claude Code on this PC: anything forwarded from outside is refused.
      const allowed = !req.headers['x-forwarded-for']
        && timingSafeEqual(digest(req.headers.authorization ?? ''), digest(`Bearer ${hookToken}`));
      if (!allowed) return reject(req, res, route, 401, 'refused', 'Not allowed.');
      if (req.method !== 'POST') return reject(req, res, route, 405, 'bad_args', 'Use POST.');
      return hook(req, res);
    }

    if (!await auth.check(req.headers.authorization)) {
      return reject(req, res, route, 401, 'refused', 'Missing or wrong key.');
    }
    onRequest({ time: new Date().toISOString(), source: sourceOf(route), route });
    if (route === '/mcp') return handleMcp(req, res, context);
    if (route.startsWith('/api/')) return handleApi(req, res, url, context);
    return reject(req, res, route, 404, 'not_found', 'There is nothing at this address.');
  }

  const server = http.createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const known = error instanceof ToolError;
      if (known && error.code !== 'log_unavailable') {
        await log.record({
          source: sourceOf(req.url),
          tool: 'request',
          args: { method: req.method, route: req.url.split('?')[0] },
          outcome: 'rejected',
          detail: error.message,
        }).catch(() => {});
      }
      sendError(res, known ? error.code : 'failed', error.message);
    }
    req.resume(); // discard whatever was not read, so the answer reaches the caller
    return undefined;
  });
  server.requestTimeout = 0; // a request may take as long as it needs

  const listen = (on) => new Promise((resolve, reject_) => {
    const done = (error) => {
      server.removeListener('error', done);
      server.removeListener('listening', done);
      return error ? reject_(error) : resolve();
    };
    server.once('error', done);
    server.once('listening', done);
    server.listen(on, '127.0.0.1');
  });
  // The preferred port if it is still free, otherwise any free one.
  if (preferred) await listen(preferred).catch(() => listen(0));
  else await listen(0);
  const { port } = server.address();

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
