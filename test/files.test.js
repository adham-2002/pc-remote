import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createActivityLog } from '../src/core/activity-log.js';
import { createConfirmations } from '../src/core/confirmations.js';
import { createDownloads } from '../src/core/downloads.js';
import { createRegistry } from '../src/core/registry.js';
import { fileTools } from '../src/core/tools/files.js';
import { systemTools } from '../src/core/tools/system.js';
import { fakeLog, tempDir } from './helpers.js';

const exists = (file) => access(file).then(() => true, () => false);

async function setup(t, { trash, fetchImpl, maxBytes = 1000 } = {}) {
  const dir = await tempDir(t);
  const log = fakeLog();
  const bin = [];
  const confirmations = createConfirmations({ log });
  const downloads = createDownloads();
  const tools = fileTools({
    trash: trash ?? (async (file) => { bin.push(file); await rm(file, { recursive: true }); }),
    confirmations,
    downloads,
    getPublicUrl: () => 'https://pc.example.ts.net',
    maxBytes,
    fetchImpl,
  });
  const registry = createRegistry(tools, { log });
  const call = (name, args) => registry.call(name, args, 'api');
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.ok(result.ok, `${name}: ${JSON.stringify(result.error)}`);
    return result.data;
  };
  const code = async (name, args) => (await call(name, args)).error?.code;
  return { dir, bin, confirmations, downloads, call, ok, code, at: (...parts) => path.join(dir, ...parts) };
}

test('write, read, list, search, copy, move round-trip with an Arabic file name', async (t) => {
  const { ok, at, dir } = await setup(t);
  const file = at('مجلد', 'تقرير.txt');
  await ok('write_file', { path: file, content: 'مرحبا' });
  assert.equal((await ok('read_file', { path: file })).content, 'مرحبا');
  await ok('write_file', { path: file, content: ' world', append: true });
  assert.equal(await readFile(file, 'utf8'), 'مرحبا world');
  const listed = await ok('list_dir', { path: at('مجلد') });
  assert.deepEqual(listed.entries.map((e) => [e.name, e.type]), [['تقرير.txt', 'file']]);
  assert.deepEqual((await ok('search_files', { root: dir, pattern: 'تقر' })).matches, [file]);
  assert.deepEqual((await ok('search_files', { root: dir, pattern: '*.TXT' })).matches, [file]);
  assert.deepEqual((await ok('search_files', { root: dir, pattern: '*.pdf' })).matches, []);
  await ok('copy_path', { from: at('مجلد'), to: at('نسخة') });
  assert.equal(await readFile(at('نسخة', 'تقرير.txt'), 'utf8'), 'مرحبا world');
  await ok('move_path', { from: at('نسخة', 'تقرير.txt'), to: at('منقول', 'جديد.txt') });
  assert.equal(await exists(at('نسخة', 'تقرير.txt')), false);
  assert.equal(await readFile(at('منقول', 'جديد.txt'), 'utf8'), 'مرحبا world');
});

test('read_file pages through utf8 without breaking letters, and reads base64', async (t) => {
  const { ok, at } = await setup(t);
  await writeFile(at('a.txt'), 'مرحبا');
  let offset = 0;
  let text = '';
  while (offset !== null) {
    const page = await ok('read_file', { path: at('a.txt'), offset, length: 5 });
    text += page.content;
    offset = page.next_offset;
  }
  assert.equal(text, 'مرحبا');
  const raw = await ok('read_file', { path: at('a.txt'), encoding: 'base64' });
  assert.equal(Buffer.from(raw.content, 'base64').toString(), 'مرحبا');
});

test('relative paths are refused -> bad_args', async (t) => {
  const { code, at } = await setup(t);
  for (const bad of ['a.txt', '.\\a', '\\Windows', 'C:a.txt', '\\\\?\\C:\\x', 'C:\\folder\\name ', '']) {
    assert.equal(await code('read_file', { path: bad }), 'bad_args', bad);
  }
  assert.equal(await code('delete_path', { paths: ['C:\\ '] }), 'bad_args');
  assert.equal(await code('copy_path', { from: at('a'), to: 'b' }), 'bad_args');
});

test('write, copy and move refuse an existing target unless overwrite is true', async (t) => {
  const { ok, code, at } = await setup(t);
  await writeFile(at('a'), 'A');
  await writeFile(at('b'), 'B');
  assert.equal(await code('write_file', { path: at('b'), content: 'X' }), 'exists');
  assert.equal(await code('copy_path', { from: at('a'), to: at('b') }), 'exists');
  assert.equal(await code('move_path', { from: at('a'), to: at('b') }), 'exists');
  assert.equal(await readFile(at('b'), 'utf8'), 'B');
  await ok('copy_path', { from: at('a'), to: at('b'), overwrite: true });
  assert.equal(await readFile(at('b'), 'utf8'), 'A');
  await ok('write_file', { path: at('b'), content: 'C', overwrite: true });
  await ok('move_path', { from: at('b'), to: at('a'), overwrite: true });
  assert.equal(await readFile(at('a'), 'utf8'), 'C');
});

test('moving or copying a file onto itself never loses it', async (t) => {
  const { ok, code, at, dir } = await setup(t);
  await writeFile(at('name.txt'), 'keep');
  await ok('move_path', { from: at('name.txt'), to: at('NAME.txt'), overwrite: true });
  assert.deepEqual(await readdir(dir), ['NAME.txt']);
  assert.equal(await code('copy_path', { from: at('NAME.txt'), to: at('name.txt'), overwrite: true }), 'bad_args');
  assert.equal(await readFile(at('name.txt'), 'utf8'), 'keep');
});

test('overwrite never replaces a folder with content -> refused, folder intact', async (t) => {
  const { code, at } = await setup(t);
  await mkdir(at('full'));
  await writeFile(at('full', 'x'), 'x');
  await writeFile(at('a'), 'A');
  assert.equal(await code('move_path', { from: at('a'), to: at('full'), overwrite: true }), 'refused');
  assert.equal(await code('copy_path', { from: at('a'), to: at('full'), overwrite: true }), 'refused');
  assert.equal(await code('write_file', { path: at('full'), content: 'z', overwrite: true }), 'refused');
  assert.equal(await readFile(at('full', 'x'), 'utf8'), 'x');
  assert.equal(await exists(at('a')), true);
});

test('delete_path waits; nothing changes before allow', async (t) => {
  const { ok, at, confirmations, bin } = await setup(t);
  await writeFile(at('a'), 'A');
  const pending = await ok('delete_path', { paths: [at('a')] });
  assert.equal(pending.status, 'waiting');
  assert.match(pending.message, /Do not retry/);
  assert.equal(await exists(at('a')), true);
  assert.deepEqual(bin, []);
  assert.equal((await ok('delete_path', { paths: [at('a')] })).confirmation_id, pending.confirmation_id);
  assert.equal(confirmations.listPending().length, 1);
});

test('allow sends to trash; permanent removes; a trash failure deletes nothing and status is failed', async (t) => {
  const soft = await setup(t);
  await writeFile(soft.at('a'), 'A');
  const first = await soft.ok('delete_path', { paths: [soft.at('a')] });
  await soft.confirmations.allow(first.confirmation_id);
  assert.deepEqual(soft.bin, [soft.at('a')]);
  assert.equal(soft.confirmations.get(first.confirmation_id).status, 'done');

  await mkdir(soft.at('folder', 'deep'), { recursive: true });
  const second = await soft.ok('delete_path', { paths: [soft.at('folder')], permanent: true });
  await soft.confirmations.allow(second.confirmation_id);
  assert.equal(await exists(soft.at('folder')), false);
  assert.equal(soft.bin.length, 1);

  const broken = await setup(t, { trash: async () => { throw new Error('no recycle bin'); } });
  await writeFile(broken.at('a'), 'A');
  await writeFile(broken.at('b'), 'B');
  const third = await broken.ok('delete_path', { paths: [broken.at('a'), broken.at('b')] });
  await broken.confirmations.allow(third.confirmation_id);
  assert.equal(broken.confirmations.get(third.confirmation_id).status, 'failed');
  assert.equal(await exists(broken.at('a')), true);
  assert.equal(await exists(broken.at('b')), true);
});

test('a path that changed type before Allow is not deleted', async (t) => {
  const { ok, at, confirmations, bin } = await setup(t);
  await writeFile(at('a'), 'A');
  const pending = await ok('delete_path', { paths: [at('a')] });
  await rm(at('a'));
  await mkdir(at('a', 'important'), { recursive: true });
  await confirmations.allow(pending.confirmation_id);
  assert.equal(confirmations.get(pending.confirmation_id).status, 'failed');
  assert.deepEqual(bin, []);
  assert.equal(await exists(at('a', 'important')), true);
});

test('delete_path on a junction removes the link only, target files remain', async (t) => {
  const { ok, at, confirmations } = await setup(t);
  await mkdir(at('target'));
  await writeFile(at('target', 'keep'), 'x');
  await symlink(at('target'), at('link'), 'junction');
  const pending = await ok('delete_path', { paths: [at('link')], permanent: true });
  await confirmations.allow(pending.confirmation_id);
  assert.equal(confirmations.get(pending.confirmation_id).status, 'done');
  assert.equal(await exists(at('link')), false);
  assert.equal(await readFile(at('target', 'keep'), 'utf8'), 'x');
});

test('delete_path on a drive root is refused; a missing path -> not_found', async (t) => {
  const { code, at, confirmations } = await setup(t);
  for (const root of ['C:\\', 'C:/', 'c:\\Users\\..', '\\\\server\\share']) {
    assert.equal(await code('delete_path', { paths: [root], permanent: true }), 'refused', root);
  }
  await writeFile(at('a'), 'A');
  assert.equal(await code('delete_path', { paths: [at('a'), at('missing')] }), 'not_found');
  assert.equal(confirmations.listPending().length, 0);
});

test('confirmation details list every full path and say permanent or Recycle Bin', async (t) => {
  const { ok, at } = await setup(t);
  await writeFile(at('a'), 'A');
  await writeFile(at('ملف'), 'B');
  const soft = await ok('delete_path', { paths: [at('a'), at('ملف')] });
  assert.equal(soft.details, `${at('a')}\n${at('ملف')}`);
  assert.match(soft.summary, /Recycle Bin/);
  const hard = await ok('delete_path', { paths: [at('a')], permanent: true });
  assert.match(hard.summary, /permanently/);
  assert.notEqual(hard.confirmation_id, soft.confirmation_id);
});

test('send_file returns a public link; on a folder -> bad_args', async (t) => {
  const { ok, code, at, dir, downloads } = await setup(t);
  await writeFile(at('a.txt'), 'A');
  const sent = await ok('send_file', { path: at('a.txt') });
  const url = new URL(sent.url);
  assert.equal(url.origin, 'https://pc.example.ts.net');
  assert.equal(downloads.resolve(url.pathname.split('/')[2]), at('a.txt'));
  assert.ok(sent.expires_at);
  assert.equal(await code('send_file', { path: dir }), 'bad_args');
  assert.equal(await code('send_file', { path: at('missing') }), 'not_found');
});

test('download tokens are hidden in the activity log', async (t) => {
  const dir = await tempDir(t);
  const log = createActivityLog({ dir });
  const { urlPath } = createDownloads().create('C:\\a.txt');
  await log.record({ source: 'api', tool: 'send_file', detail: `https://pc${urlPath}`, outcome: 'ok' });
  const [entry] = await log.recent();
  assert.equal(entry.detail, 'https://pc/d/[link]/a.txt');
});

test('receive_file saves an https download', async (t) => {
  const { ok, at } = await setup(t, { fetchImpl: async () => new Response('hello') });
  const saved = await ok('receive_file', { path: at('in', 'x.txt'), url: 'https://example.com/x' });
  assert.equal(saved.bytes, 5);
  assert.equal(await readFile(at('in', 'x.txt'), 'utf8'), 'hello');
});

test('receive_file rejects http and oversize, leaving no partial file', async (t) => {
  let requests = 0;
  const stream = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(800));
      controller.enqueue(new Uint8Array(800));
      controller.close();
    },
  }));
  const { code, at, dir } = await setup(t, { fetchImpl: async () => { requests += 1; return stream(); } });
  assert.equal(await code('receive_file', { path: at('x'), url: 'http://example.com/x' }), 'bad_args');
  assert.equal(requests, 0);
  assert.equal(await code('receive_file', { path: at('x'), url: 'https://example.com/x' }), 'too_large');
  assert.deepEqual(await readdir(dir), []);
  await writeFile(at('x'), 'old');
  assert.equal(await code('receive_file', { path: at('x'), url: 'https://example.com/x' }), 'exists');
  assert.equal(await code('receive_file', { path: at('x'), url: 'https://example.com/x', overwrite: true }), 'too_large');
  assert.equal(await readFile(at('x'), 'utf8'), 'old');
  assert.deepEqual(await readdir(dir), ['x']);
});

test('screenshot failure becomes a "failed" error; pc_info returns the host name', async () => {
  const registry = createRegistry(
    systemTools({ screenshot: async () => { throw new Error('locked'); } }),
    { log: fakeLog() },
  );
  const shot = await registry.call('screenshot', {}, 'api');
  assert.equal(shot.error.code, 'failed');
  assert.match(shot.error.message, /locked/);
  const info = (await registry.call('pc_info', {}, 'api')).data;
  assert.equal(info.name, os.hostname());
  assert.ok(info.memory.total_bytes > 0);
  assert.ok(info.disks.some((d) => d.drive === 'C:' && d.free_bytes > 0));
  assert.ok(info.processes.length > 0 && info.processes.length <= 50);
  assert.ok(info.processes.every((p) => p.name && Number.isInteger(p.pid) && p.memory_kb > 0));
  assert.ok(info.processes.every((p, i) => i === 0 || p.memory_kb <= info.processes[i - 1].memory_kb));
});

test('a shared screenshot is a link for the web API, and link plus picture for MCP', async () => {
  const image = { mimeType: 'image/png', base64: 'AAAA' };
  const link = { url: 'https://pc/d/x/screen.png', expires_at: 'later' };
  const registry = createRegistry(
    systemTools({ screenshot: async () => image, share: async () => link }),
    { log: fakeLog() },
  );
  assert.deepEqual((await registry.call('screenshot', {}, 'api')).data, link);
  assert.deepEqual((await registry.call('screenshot', {}, 'mcp')).data, { image, ...link });
});

test('screenshot returns the image', async () => {
  const image = { mimeType: 'image/png', base64: 'AAAA' };
  const registry = createRegistry(systemTools({ screenshot: async () => image }), { log: fakeLog() });
  assert.deepEqual((await registry.call('screenshot', {}, 'api')).data, { image });
});
