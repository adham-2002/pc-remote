import test from 'node:test';
import assert from 'node:assert/strict';
import { findClaude } from '../src/core/claude-locate.js';

const home = 'C:\\Users\\me';
const native = 'C:\\Users\\me\\.local\\bin\\claude.exe';
const onPath = 'C:\\tools\\claude.exe';
const find = (present, version = '2.1.332 (Claude Code)') => findClaude({
  home,
  searchPath: 'C:\\other;C:\\tools;relative',
  exists: (file) => present.includes(file),
  readVersion: async () => version,
});

test('prefers the install in the user folder, then PATH', async () => {
  assert.equal(await find([native, onPath]), native);
  assert.equal(await find([onPath]), onPath);
});

test('missing Claude Code -> failed with an install hint', async () => {
  await assert.rejects(find([]), { code: 'failed', message: /Install/ });
});

test('a version without blocking hooks is refused, because deletes could slip through', async () => {
  for (const old of ['2.1.294 (Claude Code)', '2.0.999', '1.9.400', 'unreadable']) {
    await assert.rejects(find([native], old), { code: 'failed', message: /2\.1\.295/ }, old);
  }
  for (const fine of ['2.1.295', '2.2.0', '3.0.0']) assert.equal(await find([native], fine), native);
});
