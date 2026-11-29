import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createSecrets } from '../src/app/secrets.js';
import { createServices } from '../src/core/services.js';
import { createTailscale } from '../src/core/tailscale.js';
import { fakeTailscale, tempDir, until } from './helpers.js';

const exists = (file) => access(file).then(() => true, () => false);

// Reversible stand-in for Windows encryption.
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a)),
  decryptString: (data) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString(),
};

async function setup(t) {
  const dataDir = await tempDir(t);
  const secrets = createSecrets({ file: path.join(dataDir, 'key.bin'), encryption });
  const services = createServices({
    dataDir,
    secrets,
    trash: async () => {},
    screenshot: async () => ({ mimeType: 'image/png', base64: Buffer.from('PNG').toString('base64') }),
    power: { block() {}, unblock() {} },
    tailscale: createTailscale({ exec: fakeTailscale({}).exec }),
  });
  t.after(() => services.controller.suspend());
  const address = () => `http://127.0.0.1:${services.settings.get().funnelPort}`;
  const call = async (tool, body, key = secrets.getKey()) => {
    const response = await fetch(`${address()}/api/${tool}`, {
      method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body ?? {}),
    });
    return { status: response.status, ...(await response.json()) };
  };
  return { dataDir, secrets, services, call, address };
}

test('the key is created once, stored encrypted, and can be replaced', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'key.bin');
  const first = createSecrets({ file, encryption });
  const key = first.getKey();
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!(await readFile(file)).toString('latin1').includes(key));
  assert.equal(createSecrets({ file, encryption }).getKey(), key);
  assert.notEqual(first.newKey(), key);
  assert.equal(createSecrets({ file, encryption }).getKey(), first.getKey());
  await writeFile(file, 'damaged');
  assert.match(createSecrets({ file, encryption }).getKey(), /^[A-Za-z0-9_-]{43}$/);
  assert.throws(() => createSecrets({ file, encryption: { isEncryptionAvailable: () => false } }), /encrypt/i);
});

test('end to end: on, run a command, send a screenshot, rotate the key, off', async (t) => {
  const { services, call, secrets, address, dataDir } = await setup(t);
  await services.controller.turnOn();
  assert.equal(services.controller.getState().state, 'on', services.controller.getState().error);

  const ran = await call('run_command', { command: 'echo from-instinct' });
  assert.equal(ran.data.stdout.trim(), 'from-instinct');
  assert.ok(services.lastRequest());

  const shot = await call('screenshot');
  const link = new URL(shot.data.url);
  assert.equal(link.origin, 'https://my-pc.tail1.ts.net');
  assert.equal(await (await fetch(`${address()}${link.pathname}`)).text(), 'PNG');

  const old = secrets.getKey();
  services.newKey();
  assert.equal((await call('pc_info', {}, old)).status, 401);
  assert.equal((await call('run_command', { command: `echo ${old}` })).status, 200);
  const logs = path.join(dataDir, 'logs');
  const text = (await Promise.all((await readdir(logs)).map((f) => readFile(path.join(logs, f), 'utf8')))).join('');
  assert.ok(!text.includes(old) && !text.includes(secrets.getKey()));

  const running = await Promise.race([
    call('run_command', { command: 'Start-Sleep 60' }).catch(() => 'cut'),
    until(() => services.jobs.list().some((j) => j.status === 'running')),
  ]);
  assert.ok(running);
  const url = address();
  await services.controller.turnOff();
  assert.equal(services.controller.getState().state, 'off');
  assert.ok(services.jobs.list().every((j) => j.status !== 'running'));
  await assert.rejects(fetch(`${url}/api/help`));
});

test('a deletion over the network waits until allowed on the PC', async (t) => {
  const { services, call, dataDir } = await setup(t);
  const file = path.join(dataDir, 'victim.txt');
  await writeFile(file, 'x');
  await services.controller.turnOn();
  const pending = await call('run_command', { command: 'Remove-Item victim.txt', cwd: dataDir });
  assert.equal(pending.data.status, 'waiting');
  assert.equal(await exists(file), true);
  await services.confirmations.allow(pending.data.confirmation_id);
  assert.equal(await exists(file), false);
});
