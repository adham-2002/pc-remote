import test from 'node:test';
import assert from 'node:assert/strict';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createConfirmations } from '../src/core/confirmations.js';
import { createDownloads } from '../src/core/downloads.js';
import { createJobs } from '../src/core/jobs.js';
import { createRegistry } from '../src/core/registry.js';
import { commandTools } from '../src/core/tools/command.js';
import { fileTools } from '../src/core/tools/files.js';
import { fakeLog, tempDir, until } from './helpers.js';

const exists = (file) => access(file).then(() => true, () => false);

async function setup(t) {
  const dir = await tempDir(t);
  const log = fakeLog();
  const jobs = createJobs();
  t.after(() => jobs.stopAll());
  const confirmations = createConfirmations({ log });
  const settings = { chat: true };
  const chatConfirm = () => settings.chat;
  const registry = createRegistry([
    ...commandTools({
      jobs, confirmations, chatConfirm, getDefaultShell: () => 'powershell', waitMs: 300, tempDir: dir,
    }),
    ...fileTools({
      trash: async () => {}, confirmations, chatConfirm, downloads: createDownloads(),
      getPublicUrl: () => null, maxBytes: 10,
    }),
  ], { log });
  const call = (name, args) => registry.call(name, args, 'api');
  const file = path.join(dir, 'a.txt');
  await writeFile(file, 'x');
  return { dir, log, confirmations, settings, call, file };
}

const requestDelete = async (call, file) => (await call('delete_path', { paths: [file], permanent: true })).data;

test('a waiting deletion tells Instinct to ask the user, and "allow" runs it', async (t) => {
  const { call, file, log } = await setup(t);
  const pending = await requestDelete(call, file);
  assert.match(pending.message, /ask the user/i);
  assert.match(pending.message, /confirm_deletion/);
  assert.match(pending.message, /never confirm on your own/i);
  assert.equal(await exists(file), true);
  const listed = (await call('list_confirmations', {})).data.waiting;
  assert.deepEqual(listed.map((item) => item.confirmation_id), [pending.confirmation_id]);
  const { confirmation_id } = pending;
  const done = (await call('confirm_deletion', { confirmation_id, decision: 'allow' })).data;
  assert.equal(done.status, 'done');
  assert.equal(await exists(file), false);
  assert.ok(log.entries.some((e) => e.source === 'api' && e.detail === 'allowed in chat'));
});

test('"deny" keeps the file and a later "allow" does nothing', async (t) => {
  const { call, file } = await setup(t);
  const { confirmation_id } = await requestDelete(call, file);
  assert.equal((await call('confirm_deletion', { confirmation_id, decision: 'deny' })).data.status, 'denied');
  assert.equal((await call('confirm_deletion', { confirmation_id, decision: 'allow' })).data.status, 'denied');
  assert.equal(await exists(file), true);
});

test('with chat confirmation switched off, only the PC can allow', async (t) => {
  const { call, file, settings, confirmations } = await setup(t);
  settings.chat = false;
  const pending = await requestDelete(call, file);
  assert.match(pending.message, /on the PC/);
  const { confirmation_id } = pending;
  const refused = await call('confirm_deletion', { confirmation_id, decision: 'allow' });
  assert.equal(refused.error.code, 'refused');
  assert.equal(confirmations.get(confirmation_id).status, 'waiting');
  assert.equal(await exists(file), true);
});

test('a long allowed command answers "running" and finishes later', async (t) => {
  const { call, file, dir } = await setup(t);
  const command = 'Remove-Item a.txt; Start-Sleep 2';
  const { confirmation_id } = (await call('run_command', { command, cwd: dir })).data;
  const first = (await call('confirm_deletion', { confirmation_id, decision: 'allow' })).data;
  assert.equal(first.status, 'running');
  await until(async () => (await call('confirmation_status', { confirmation_id })).data.status === 'done');
  assert.equal(await exists(file), false);
});

test('confirming an unknown id -> not_found', async (t) => {
  const { call } = await setup(t);
  const result = await call('confirm_deletion', { confirmation_id: 'nope', decision: 'allow' });
  assert.equal(result.error.code, 'not_found');
});
