import { z } from 'zod';
import { ToolError } from '../core/errors.js';
import { fullPath, saveStream } from '../core/tools/files.js';
import { readJson, sendError, sendJson } from './respond.js';

const HELP = {
  calling: 'POST /api/<tool> with header "Authorization: Bearer <key>" and a JSON object as the body. '
    + 'The answer is {"ok":true,"data":...} or {"ok":false,"error":{"code","message"}}.',
  long_jobs: 'If data.status is "running", call job_status with data.job_id until it ends.',
  deleting: 'If data.status is "waiting", follow data.message: the user decides. Check it with confirmation_status. Never confirm on your own, '
    + 'and do not retry or delete another way.',
  files_to_user: 'Call send_file, download data.url within 10 minutes and send the file to the user.',
  files_to_pc: 'Call receive_file with an https address, or PUT the file bytes to '
    + '/api/upload?path=<full path>&overwrite=0 (use overwrite=1 to replace).',
};

export function help(registry) {
  return {
    ...HELP,
    tools: registry.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      input: z.toJSONSchema(z.strictObject(tool.input)),
    })),
  };
}

async function upload(req, res, url, { log, maxBytes }) {
  const args = { path: url.searchParams.get('path') ?? '', overwrite: url.searchParams.get('overwrite') === '1' };
  const entry = (outcome, detail) => ({ source: 'api', tool: 'upload', args, outcome, detail });
  try {
    await log.record(entry('started'));
  } catch (error) {
    throw new ToolError('log_unavailable', `Nothing was done: the activity log cannot be written (${error.message}).`);
  }
  try {
    const target = fullPath(args.path);
    if (Number(req.headers['content-length']) > maxBytes) {
      throw new ToolError('too_large', `The file is larger than ${maxBytes} bytes.`);
    }
    const saved = await saveStream(target, req.iterator({ destroyOnReturn: false }), {
      overwrite: args.overwrite,
      maxBytes,
    });
    await log.record(entry('ok', `${saved.bytes} bytes`)).catch(() => {});
    sendJson(res, 200, { ok: true, data: saved });
  } catch (error) {
    await log.record(entry('error', error.message)).catch(() => {});
    throw error;
  }
}

export async function handleApi(req, res, url, context) {
  const { registry, log, jsonLimit } = context;
  const name = url.pathname.slice('/api/'.length);

  if (name === 'help' && req.method === 'GET') {
    await log.record({ source: 'api', tool: 'help', outcome: 'ok' });
    return sendJson(res, 200, help(registry));
  }
  if (name === 'upload') {
    if (req.method !== 'PUT') return sendError(res, 'bad_args', 'Use PUT.', 405);
    return upload(req, res, url, context);
  }
  if (req.method !== 'POST') return sendError(res, 'bad_args', 'Use POST.', 405);

  const result = await registry.call(name, await readJson(req, jsonLimit), 'api');
  return sendJson(res, result.ok ? 200 : context.statusFor(result.error.code), result);
}
