import test from 'node:test';
import assert from 'node:assert/strict';
import { createTailscale } from '../src/core/tailscale.js';
import { fakeTailscale } from './helpers.js';

const serving = (target, { funnel = true, path = '/' } = {}) => ({
  TCP: { 443: { HTTPS: true } },
  Web: { 'my-pc.tail1.ts.net:443': { Handlers: { [path]: { Proxy: target } } } },
  ...(funnel && { AllowFunnel: { 'my-pc.tail1.ts.net:443': true } }),
});

const changing = (calls) => calls.filter((args) => args[0] === 'funnel' && args[1] !== 'status');

test('status parses installed, connected, public URL without trailing dot, and 443 target', async () => {
  const fake = fakeTailscale(serving('http://127.0.0.1:5000'));
  assert.deepEqual(await createTailscale({ exec: fake.exec }).status(), {
    installed: true,
    connected: true,
    publicUrl: 'https://my-pc.tail1.ts.net',
    target443: 'http://127.0.0.1:5000',
    funnel443: true,
    keyExpiry: null,
    backend: 'Running',
  });
  const empty = fakeTailscale({});
  empty.backend = 'NeedsLogin';
  const status = await createTailscale({ exec: empty.exec }).status();
  assert.deepEqual([status.connected, status.target443, status.funnel443], [false, null, false]);
  const missing = await createTailscale({ exec: async () => ({ missing: true, code: 1, stdout: '', stderr: '' }) }).status();
  assert.equal(missing.installed, false);
});

test('enable turns Funnel on and returns the address', async () => {
  const fake = fakeTailscale({});
  assert.deepEqual(await createTailscale({ exec: fake.exec }).enable(5000), { publicUrl: 'https://my-pc.tail1.ts.net' });
  assert.deepEqual(changing(fake.calls), [['funnel', '--bg', '--https=443', 'http://127.0.0.1:5000']]);
});

test('enable refuses when 443 points at another service and changes nothing', async () => {
  for (const config of [
    serving('http://127.0.0.1:3000'),
    serving('http://127.0.0.1:5000', { path: '/other' }),
    { Foreground: { abc: serving('http://127.0.0.1:3000') } },
    { TCP: { 443: { TCPForward: '127.0.0.1:22' } } },
  ]) {
    const fake = fakeTailscale(config);
    await assert.rejects(createTailscale({ exec: fake.exec }).enable(5000), /443 is already used/);
    assert.deepEqual(changing(fake.calls), []);
  }
});

test('enable explains a missing sign-in, a link to enable Funnel, and a Funnel that did not start', async () => {
  const out = fakeTailscale({});
  out.backend = 'NeedsLogin';
  await assert.rejects(createTailscale({ exec: out.exec }).enable(5000), /not connected/);

  const needsLink = fakeTailscale({});
  needsLink.onEnable = () => ({ code: 1, stdout: 'To enable, visit:\n  https://login.tailscale.com/f/funnel?node=abc\n', stderr: '' });
  await assert.rejects(createTailscale({ exec: needsLink.exec }).enable(5000), /https:\/\/login\.tailscale\.com\/f\/funnel\?node=abc/);

  const silent = fakeTailscale({});
  silent.onEnable = () => ({ code: 0, stdout: '', stderr: '' });
  await assert.rejects(createTailscale({ exec: silent.exec }).enable(5000), /did not turn on/);
});

test('disable turns our Funnel off and verifies it', async () => {
  const fake = fakeTailscale(serving('http://127.0.0.1:5000'));
  await createTailscale({ exec: fake.exec }).disable(5000);
  assert.deepEqual(changing(fake.calls), [['funnel', '--https=443', 'off']]);

  const stubborn = fakeTailscale(serving('http://127.0.0.1:5000'));
  stubborn.onDisable = () => ({ code: 1, stdout: '', stderr: 'nope' });
  await assert.rejects(createTailscale({ exec: stubborn.exec }).disable(5000), /could not be turned off/);

  const silent = createTailscale({ exec: async () => ({ code: 1, stdout: '', stderr: 'service stopped' }) });
  await assert.rejects(silent.disable(5000), /not answering/);
});

test('disable leaves a foreign 443 service alone', async () => {
  const fake = fakeTailscale(serving('http://127.0.0.1:3000'));
  const tailscale = createTailscale({ exec: fake.exec });
  await tailscale.disable(5000);
  await tailscale.disable(null);
  await tailscale.disable(300); // not a prefix match of 3000
  assert.deepEqual(changing(fake.calls), []);
});
