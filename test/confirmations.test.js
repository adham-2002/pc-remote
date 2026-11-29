import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createConfirmations } from '../src/core/confirmations.js';
import { createJobs } from '../src/core/jobs.js';
import { createRegistry } from '../src/core/registry.js';
import { commandTools } from '../src/core/tools/command.js';
import { fakeLog, tempDir, until } from './helpers.js';

function setup(log = fakeLog()) {
  let runs = 0;
  let changes = 0;
  const confirmations = createConfirmations({ log, onChange: () => { changes += 1; } });
  const request = (key = 'k', execute = async () => { runs += 1; return { ok: true }; }) =>
    confirmations.request({ key, summary: 's', details: 'd', source: 'api', execute });
  return { confirmations, request, log, runs: () => runs, changes: () => changes };
}

test('request does not execute; allow executes once; second allow does nothing', async () => {
  const { confirmations, request, runs, changes } = setup();
  const pending = request();
  assert.equal(pending.status, 'waiting');
  assert.equal(runs(), 0);
  assert.equal(confirmations.listPending().length, 1);
  const first = confirmations.allow(pending.confirmation_id);
  const second = confirmations.allow(pending.confirmation_id);
  await Promise.all([first, second]);
  await confirmations.allow(pending.confirmation_id);
  assert.equal(runs(), 1);
  assert.deepEqual(confirmations.get(pending.confirmation_id).result, { ok: true });
  assert.equal(confirmations.get(pending.confirmation_id).status, 'done');
  assert.equal(confirmations.listPending().length, 0);
  assert.ok(changes() >= 2);
});

test('deny and cancelAll never execute; allow after either does nothing', async () => {
  const { confirmations, request, runs } = setup();
  const denied = request('a');
  const cancelled = request('b');
  confirmations.deny(denied.confirmation_id);
  confirmations.cancelAll();
  await confirmations.allow(denied.confirmation_id);
  await confirmations.allow(cancelled.confirmation_id);
  assert.equal(runs(), 0);
  assert.equal(confirmations.get(denied.confirmation_id).status, 'denied');
  assert.equal(confirmations.get(cancelled.confirmation_id).status, 'cancelled');
});

test('cancelAll right after allow still stops it', async () => {
  const { confirmations, request, runs } = setup();
  const pending = request();
  const allowing = confirmations.allow(pending.confirmation_id);
  confirmations.cancelAll();
  await allowing;
  assert.equal(runs(), 0);
  assert.equal(confirmations.get(pending.confirmation_id).status, 'cancelled');
});

test('same key while waiting returns the same confirmation_id', async () => {
  const { confirmations, request } = setup();
  const first = request('same');
  assert.equal(request('same').confirmation_id, first.confirmation_id);
  assert.notEqual(request('other').confirmation_id, first.confirmation_id);
  assert.equal(confirmations.listPending().length, 2);
  confirmations.deny(first.confirmation_id);
  assert.notEqual(request('same').confirmation_id, first.confirmation_id);
});

test('no timer ever resolves a waiting confirmation', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { confirmations, request, runs } = setup();
  const pending = request();
  t.mock.timers.tick(30 * 24 * 3600 * 1000);
  assert.equal(confirmations.get(pending.confirmation_id).status, 'waiting');
  assert.equal(runs(), 0);
});

test('a failing action ends as failed', async () => {
  const { confirmations, request } = setup();
  const pending = request('k', async () => { throw new Error('bin is full'); });
  await confirmations.allow(pending.confirmation_id);
  const after = confirmations.get(pending.confirmation_id);
  assert.equal(after.status, 'failed');
  assert.match(after.result.error, /bin is full/);
});

test('request, allow, deny, cancel are logged; a failed log write blocks execute', async () => {
  const { confirmations, request, log } = setup();
  await confirmations.allow(request('a').confirmation_id);
  confirmations.deny(request('b').confirmation_id);
  request('c');
  confirmations.cancelAll();
  const details = log.entries.map((e) => e.detail).join('|');
  for (const word of ['waiting', 'allowed', 'denied', 'cancelled']) assert.match(details, new RegExp(word));

  const broken = setup({ record: async () => { throw new Error('disk full'); } });
  const pending = broken.request();
  await broken.confirmations.allow(pending.confirmation_id);
  assert.equal(broken.runs(), 0);
  assert.equal(broken.confirmations.get(pending.confirmation_id).status, 'failed');
});

test('unknown confirmation -> not_found', () => {
  const { confirmations } = setup();
  assert.throws(() => confirmations.get('nope'), { code: 'not_found' });
});

test('run_command with "Remove-Item f" returns status waiting and the file still exists; after allow it is gone', async (t) => {
  const dir = await tempDir(t);
  const scripts = path.join(dir, 'scripts');
  await mkdir(scripts);
  const file = path.join(dir, 'f.txt');
  await writeFile(file, 'x');
  const log = fakeLog();
  const jobs = createJobs();
  t.after(() => jobs.stopAll());
  const confirmations = createConfirmations({ log });
  const registry = createRegistry(
    commandTools({ jobs, confirmations, getDefaultShell: () => 'powershell', waitMs: 20_000, tempDir: scripts }),
    { log },
  );
  const call = async (name, args) => (await registry.call(name, args, 'api')).data;

  const args = { command: 'Remove-Item f.txt', cwd: dir };
  const pending = await call('run_command', args);
  assert.equal(pending.status, 'waiting');
  assert.match(pending.message, /confirmation_status.*Do not retry/);
  assert.equal(pending.details, 'Remove-Item f.txt');
  assert.match(pending.summary, new RegExp(path.basename(dir)));
  assert.equal((await call('run_command', args)).confirmation_id, pending.confirmation_id);
  await access(file);
  assert.equal(jobs.list().length, 0);

  await confirmations.allow(pending.confirmation_id);
  await assert.rejects(access(file));
  const after = await call('confirmation_status', { confirmation_id: pending.confirmation_id });
  assert.equal(after.status, 'done');
  assert.equal(after.result.exit_code, 0);

  const missing = await registry.call('run_command', { command: 'del x', cwd: path.join(dir, 'no') }, 'api');
  assert.equal(missing.error.code, 'not_found');
  const again = await call('run_command', args);
  await confirmations.allow(again.confirmation_id);
  await until(() => confirmations.get(again.confirmation_id).status === 'failed');
});
