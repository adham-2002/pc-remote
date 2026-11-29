import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicCheck } from '../src/core/public-check.js';

const URL_ = 'https://my-pc.tail1.ts.net';
const failure = (code) => async () => { throw Object.assign(new Error(code), { code }); };
const check = (resolve, answers = {}) => createPublicCheck({
  resolve,
  reach: async (ip) => {
    if (answers[ip] instanceof Error) throw answers[ip];
    return answers[ip];
  },
})(URL_, 'token');

test('ok when any public server reaches this app', async () => {
  const answers = { '185.40.234.1': new Error('timeout'), '185.40.234.2': 204 };
  assert.equal(await check(async () => Object.keys(answers), answers), 'ok');
});

test('down when no public server reaches this app', async () => {
  const answers = { '185.40.234.1': new Error('timeout'), '185.40.234.2': 502, '185.40.234.3': 401 };
  assert.equal(await check(async () => Object.keys(answers), answers), 'down');
});

test('unknown, so nothing is repaired, when outside DNS cannot be reached', async () => {
  for (const code of ['ETIMEOUT', 'ECONNREFUSED', 'ESERVFAIL']) {
    assert.equal(await check(failure(code)), 'unknown', code);
  }
});

test('down when the public name no longer exists', async () => {
  for (const code of ['ENOTFOUND', 'ENODATA']) assert.equal(await check(failure(code)), 'down', code);
});

test('private Tailscale addresses prove nothing and are not used', async () => {
  assert.equal(await check(async () => ['100.67.165.6'], { '100.67.165.6': 204 }), 'unknown');
});

test('asks for the host in the public address', async () => {
  const seen = [];
  await createPublicCheck({
    resolve: async (host) => { seen.push(host); return ['185.40.234.1']; },
    reach: async (...args) => { seen.push(args); return 204; },
  })(URL_, 'token');
  assert.deepEqual(seen, ['my-pc.tail1.ts.net', ['185.40.234.1', 'my-pc.tail1.ts.net', 'token']]);
});
