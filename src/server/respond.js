import { ToolError } from '../core/errors.js';

const STATUS = {
  bad_args: 400,
  unknown_tool: 404,
  not_found: 404,
  exists: 409,
  refused: 403,
  too_large: 413,
  failed: 500,
  log_unavailable: 503,
};

export const statusFor = (code) => STATUS[code] ?? 500;

export function sendJson(res, status, body) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function sendError(res, code, message, status = statusFor(code)) {
  sendJson(res, status, { ok: false, error: { code, message } });
}

/** The request body as parsed JSON; {} when empty. */
export async function readJson(req, limit) {
  const tooLarge = () => new ToolError('too_large', 'The request is too large.');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolError('bad_args', 'The request body is not valid JSON.');
  }
}
