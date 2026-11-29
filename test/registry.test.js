import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createRegistry } from '../src/core/registry.js';
import { ToolError } from '../src/core/errors.js';
import { fakeLog } from './helpers.js';

function setup({ run = async () => ({ done: true }), log = fakeLog() } = {}) {
  const calls = [];
  const registry = createRegistry([{
    name: 'echo',
    description: 'echo',
    input: { text: z.string() },
    run: async (args, ctx) => { calls.push({ args, ctx }); return run(args, ctx); },
  }], { log });
  return { registry, log, calls };
}

test('call logs "started" before run, then "ok" or "error"', async () => {
  const log = fakeLog();
  let seenAtRun;
  const ok = setup({ log, run: async () => { seenAtRun = log.entries.map((e) => e.outcome); return { n: 1 }; } });
  assert.deepEqual(await ok.registry.call('echo', { text: 'a' }, 'api'), { ok: true, data: { n: 1 } });
  assert.deepEqual(seenAtRun, ['started']);
  assert.deepEqual(log.entries.map((e) => [e.source, e.tool, e.outcome]),
    [['api', 'echo', 'started'], ['api', 'echo', 'ok']]);
  assert.deepEqual(ok.calls[0].ctx, { source: 'api' });

  const bad = setup({ run: async () => { throw new ToolError('not_found', 'no such thing'); } });
  assert.deepEqual(await bad.registry.call('echo', { text: 'a' }, 'mcp'),
    { ok: false, error: { code: 'not_found', message: 'no such thing' } });
  assert.equal(bad.log.entries.at(-1).outcome, 'error');

  const crash = setup({ run: async () => { throw new Error('boom'); } });
  assert.deepEqual((await crash.registry.call('echo', { text: 'a' }, 'api')).error, { code: 'failed', message: 'boom' });
});

test('call does not run the tool when the first log write fails -> log_unavailable', async () => {
  const { registry, calls } = setup({ log: { record: async () => { throw new Error('disk full'); } } });
  const result = await registry.call('echo', { text: 'a' }, 'api');
  assert.equal(result.error.code, 'log_unavailable');
  assert.equal(calls.length, 0);
});

test('unknown tool and bad args are rejected and logged', async () => {
  const { registry, log, calls } = setup();
  assert.equal((await registry.call('nope', {}, 'api')).error.code, 'unknown_tool');
  assert.equal((await registry.call('__proto__', {}, 'api')).error.code, 'unknown_tool');
  assert.equal((await registry.call('echo', { text: 5 }, 'api')).error.code, 'bad_args');
  assert.equal((await registry.call('echo', { text: 'a', extra: 1 }, 'api')).error.code, 'bad_args');
  assert.equal((await registry.call('echo', undefined, 'api')).error.code, 'bad_args');
  assert.equal(calls.length, 0);
  assert.ok(log.entries.every((e) => e.outcome === 'rejected'));
  assert.equal(log.entries.length, 5);
});

test('a request still in progress does nothing once access is off', async () => {
  const calls = [];
  let open = true;
  const registry = createRegistry(
    [{ name: 'echo', description: 'echo', input: {}, run: async () => calls.push(1) }],
    { log: { record: async () => { open = false; } }, isOpen: () => open },
  );
  const result = await registry.call('echo', {}, 'api');
  assert.equal(result.error.code, 'refused');
  assert.equal(calls.length, 0);
});

test('image data is not copied into the log', async () => {
  const { registry, log } = setup({ run: async () => ({ image: { mimeType: 'image/png', base64: 'AAAA1234' } }) });
  await registry.call('echo', { text: 'a' }, 'api');
  assert.ok(!JSON.stringify(log.entries).includes('AAAA1234'));
});
