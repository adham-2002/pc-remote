import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAutostart, startFailed } from '../src/app/startup.js';
import { fakeLog } from './helpers.js';

function recording() {
  const entries = [];
  return { entries, record: async (entry) => { entries.push(entry); } };
}

test('a failed autostart setup is logged and reported without waiting for an answer', async () => {
  const log = recording();
  const told = [];
  await applyAutostart({
    apply: async () => { throw new Error('Task Scheduler is busy'); },
    log,
    notify: (text) => { told.push(text); return new Promise(() => {}); }, // a box nobody closes
  });
  assert.match(told[0], /Task Scheduler is busy/);
  assert.deepEqual([log.entries[0].tool, log.entries[0].outcome], ['autostart', 'error']);
});

test('a working autostart setup says nothing', async () => {
  const told = [];
  await applyAutostart({ apply: async () => {}, log: fakeLog(), notify: (text) => told.push(text) });
  assert.deepEqual(told, []);
});

test('an unattended start that fails exits without a box, so the watchdog can retry', async () => {
  const log = recording();
  const calls = [];
  await startFailed(new Error('boom'), {
    unattended: true, log, showError: () => calls.push('box'), exit: (code) => calls.push(code),
  });
  assert.deepEqual(calls, [1]);
  assert.match(String(log.entries[0].detail), /boom/);
});

test('a start by hand shows why it failed, even when the log cannot be written', async () => {
  const calls = [];
  const log = { record: async () => { throw new Error('disk full'); } };
  await startFailed(new Error('boom'), {
    unattended: false, log, showError: (text) => calls.push(text), exit: (code) => calls.push(code),
  });
  assert.deepEqual(calls, ['boom', 1]);
});
