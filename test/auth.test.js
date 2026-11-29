import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKey, createAuth } from '../src/core/auth.js';

function makeAuth(key = 'secret-key') {
  const delays = [];
  const holder = { key };
  const auth = createAuth({ getKey: () => holder.key, sleep: async (ms) => { delays.push(ms); } });
  return { auth, delays, holder };
}

test('generateKey is 43 base64url chars and unique', () => {
  const a = generateKey();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, generateKey());
});

test('accepts "Bearer <key>"; rejects missing, empty, wrong, and key without Bearer', async () => {
  const { auth } = makeAuth();
  assert.equal(await auth.check('Bearer secret-key'), true);
  for (const header of [undefined, '', 'Bearer ', 'Bearer wrong', 'secret-key', 'Basic secret-key']) {
    assert.equal(await auth.check(header), false, String(header));
  }
});

test('rejects everything when no key is set', async () => {
  const { auth } = makeAuth('');
  assert.equal(await auth.check('Bearer '), false);
  assert.equal(await auth.check('Bearer x'), false);
});

test('delays failures 250, 500 ms and caps at 5000; success is not delayed', async () => {
  const { auth, delays } = makeAuth();
  await auth.check('Bearer no');
  await auth.check('Bearer no');
  assert.deepEqual(delays, [250, 500]);
  for (let i = 0; i < 30; i++) await auth.check('Bearer no');
  assert.equal(delays.at(-1), 5000);
  const before = delays.length;
  assert.equal(await auth.check('Bearer secret-key'), true);
  assert.equal(delays.length, before);
  await auth.check('Bearer no');
  assert.equal(delays.at(-1), 250);
});

test('a new key from getKey applies at once and the old one fails', async () => {
  const { auth, holder } = makeAuth('old');
  holder.key = 'new';
  assert.equal(await auth.check('Bearer old'), false);
  assert.equal(await auth.check('Bearer new'), true);
});
