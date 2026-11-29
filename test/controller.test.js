import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createController } from '../src/core/controller.js';
import { createSettings } from '../src/core/settings.js';
import { createTailscale } from '../src/core/tailscale.js';
import { fakeLog, fakeTailscale, tempDir, until } from './helpers.js';

async function setup(t, { settings: initial = {}, healthMs = 3_600_000, taken = [], publicCheck, restart } = {}) {
  const dir = await tempDir(t);
  const settings = createSettings(path.join(dir, 'settings.json'));
  settings.set(initial);
  const fake = fakeTailscale({});
  const events = [];
  let nextPort = 5000;
  const log = fakeLog();
  const clock = { time: 1_000_000 };
  const controller = createController({
    startServer: async (wanted) => {
      const port = wanted && !taken.includes(wanted) ? wanted : nextPort++;
      events.push(`server ${port}`);
      return { port, close: async () => { events.push(`close ${port}`); } };
    },
    publicCheck,
    now: () => clock.time,
    tailscale: createTailscale({
      // Never the real service.
      restartService: async () => { events.push('tailscale restart'); await restart?.(); },
      exec: async (args) => {
        if (args[0] === 'funnel' && args[1] !== 'status') events.push(args.includes('off') ? 'funnel off' : 'funnel on');
        return fake.exec(args);
      },
    }),
    settings,
    jobs: { stopAll: async () => { events.push('jobs stopped'); } },
    downloads: { clear: () => events.push('links cleared') },
    confirmations: { cancelAll: () => events.push('confirmations cancelled') },
    power: { block: () => events.push('block'), unblock: () => events.push('unblock') },
    log,
    healthMs,
  });
  t.after(() => controller.suspend());
  return { controller, settings, fake, events, log, clock };
}

const port = (fake) => Object.values(fake.config.Web ?? {})[0]?.Handlers['/'].Proxy;

test('turnOn starts the server, opens Funnel and remembers the choice', async (t) => {
  const { controller, settings, fake, events } = await setup(t);
  const states = [];
  controller.onChange((state) => states.push(state.state));
  await controller.turnOn();
  assert.deepEqual(controller.getState(), {
    state: 'on', wanted: true, publicUrl: 'https://my-pc.tail1.ts.net', error: null, checked: null,
  });
  assert.equal(port(fake), 'http://127.0.0.1:5000');
  assert.deepEqual([settings.get().desiredOn, settings.get().funnelPort], [true, 5000]);
  assert.deepEqual(states.slice(0, 1).concat(states.at(-1)), ['starting', 'on']);
  assert.ok(events.includes('block'));
  await controller.turnOn();
  assert.equal(events.filter((e) => e.startsWith('server')).length, 1);
});

test('turnOff closes everything and remembers Off', async (t) => {
  const { controller, settings, fake, events, log } = await setup(t);
  await controller.turnOn();
  events.length = 0;
  await controller.turnOff();
  assert.equal(controller.getState().state, 'off');
  assert.equal(settings.get().desiredOn, false);
  assert.deepEqual(fake.config, {});
  for (const step of ['close 5000', 'funnel off', 'jobs stopped', 'links cleared', 'confirmations cancelled', 'unblock']) {
    assert.ok(events.includes(step), step);
  }
  assert.ok(log.entries.some((e) => e.detail === 'access turned off'));
});

test('turnOff does all steps even when disable throws -> close_failed, never "off"', async (t) => {
  const { controller, fake, events } = await setup(t);
  await controller.turnOn();
  fake.onDisable = () => ({ code: 1, stdout: '', stderr: 'denied' });
  events.length = 0;
  const states = [];
  controller.onChange((state) => states.push(state.state));
  await controller.turnOff();
  assert.equal(controller.getState().state, 'close_failed');
  assert.match(controller.getState().error, /could not be turned off/);
  assert.ok(!states.includes('off'));
  for (const step of ['close 5000', 'jobs stopped', 'links cleared', 'unblock']) assert.ok(events.includes(step), step);

  await controller.check();
  assert.equal(controller.getState().state, 'close_failed');
  delete fake.onDisable;
  await controller.check();
  assert.equal(controller.getState().state, 'off');
  assert.deepEqual(fake.config, {});
});

test('init disables a leftover funnel before starting any server', async (t) => {
  const { controller, fake, events } = await setup(t, { settings: { funnelPort: 4000, desiredOn: true } });
  fake.setProxy('http://127.0.0.1:4000');
  await controller.init();
  assert.equal(controller.getState().state, 'on');
  assert.ok(events.indexOf('funnel off') < events.indexOf('server 4000'));
  assert.equal(port(fake), 'http://127.0.0.1:4000');
});

test('init with Off closes a leftover funnel and stays off', async (t) => {
  const { controller, fake, events } = await setup(t, { settings: { funnelPort: 4000 } });
  fake.setProxy('http://127.0.0.1:4000');
  await controller.init();
  assert.equal(controller.getState().state, 'off');
  assert.deepEqual(fake.config, {});
  assert.ok(!events.some((e) => e.startsWith('server')));
});

test('failed enable closes the server and reports the error', async (t) => {
  const { controller, fake, events } = await setup(t);
  fake.onEnable = () => ({ code: 1, stdout: '', stderr: 'funnel not available' });
  await controller.turnOn();
  const state = controller.getState();
  assert.equal(state.state, 'off');
  assert.equal(state.wanted, true);
  assert.match(state.error, /funnel not available/);
  assert.ok(events.includes('close 5000'));
  assert.ok(!events.includes('block'));
});

test('turnOff during turnOn ends off; health check never re-enables after off', async (t) => {
  const { controller, fake, events } = await setup(t);
  const on = controller.turnOn();
  const off = controller.turnOff();
  await Promise.all([on, off]);
  assert.equal(controller.getState().state, 'off');
  assert.deepEqual(fake.config, {});
  events.length = 0;
  await controller.check();
  assert.ok(!events.includes('funnel on'));
  assert.equal(controller.getState().state, 'off');
});

test('Off cuts the server at once even while a health check is stuck', async (t) => {
  const { controller, fake, events } = await setup(t);
  await controller.turnOn();
  let release;
  fake.delay = new Promise((resolve) => { release = resolve; });
  const checking = controller.check();
  const off = controller.turnOff();
  await until(() => events.includes('close 5000'), 1000);
  release();
  fake.delay = null;
  await Promise.all([checking, off]);
  assert.equal(controller.getState().state, 'off');
});

test('health check restores a lost funnel and retries after a failed start', async (t) => {
  const { controller, fake } = await setup(t, { healthMs: 30 });
  fake.backend = 'Starting';
  await controller.turnOn();
  assert.equal(controller.getState().state, 'off');
  fake.backend = 'Running';
  await until(() => controller.getState().state === 'on');
  fake.config = {};
  await until(() => port(fake));
  assert.equal(controller.getState().state, 'on');
});

test('shutdown remembers Off; suspend closes access and keeps On for the next start', async (t) => {
  const first = await setup(t);
  await first.controller.turnOn();
  await first.controller.suspend();
  assert.equal(first.controller.getState().state, 'off');
  assert.deepEqual(first.fake.config, {});
  assert.equal(first.settings.get().desiredOn, true);

  const second = await setup(t);
  await second.controller.turnOn();
  await second.controller.shutdown();
  assert.equal(second.settings.get().desiredOn, false);
  assert.deepEqual(second.fake.config, {});
});

test('keepAwake false never blocks power', async (t) => {
  const { controller, settings, events } = await setup(t, { settings: { keepAwake: false } });
  await controller.turnOn();
  assert.ok(!events.includes('block'));
  settings.set({ keepAwake: true });
  controller.applySettings();
  assert.ok(events.includes('block'));
  settings.set({ keepAwake: false });
  controller.applySettings();
  assert.equal(events.at(-1), 'unblock');
});

test('corrupt settings file gives defaults with desiredOn false', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'settings.json');
  await writeFile(file, '{not json');
  const defaults = {
    desiredOn: false, startAtSignIn: true, keepAwake: true, defaultShell: 'powershell',
    claudeMode: 'auto', funnelPort: null, firstRunDone: false, chatConfirm: true,
  };
  assert.deepEqual(createSettings(file).get(), defaults);
  await writeFile(file, JSON.stringify({ desiredOn: 'yes', claudeMode: 'anything', defaultShell: 'cmd' }));
  assert.deepEqual(createSettings(file).get(), { ...defaults, defaultShell: 'cmd' });
});

test('settings are saved and unknown or invalid values are ignored', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'deep', 'settings.json');
  createSettings(file).set({ claudeMode: 'bypassPermissions', keepAwake: false, evil: 1, funnelPort: 'x' });
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.claudeMode, 'bypassPermissions');
  assert.equal(saved.keepAwake, false);
  assert.equal(saved.evil, undefined);
  assert.equal(createSettings(file).get().funnelPort, null);
});

test('after an outage a stopped Tailscale is reconnected and access resumes', async (t) => {
  const { controller, fake } = await setup(t);
  await controller.turnOn();
  fake.backend = 'Stopped'; // the Funnel settings stay, but nothing can reach the PC
  await controller.check();
  assert.equal(fake.backend, 'Running');
  assert.ok(fake.calls.some((args) => args.length === 1 && args[0] === 'up'));
  assert.equal(controller.getState().state, 'on');
  assert.equal(controller.getState().error, null);
});

test('while the internet is down the problem is shown, and it clears when it returns', async (t) => {
  const { controller, fake } = await setup(t);
  await controller.turnOn();
  fake.backend = 'Starting';
  await controller.check();
  assert.equal(controller.getState().state, 'on');
  assert.match(controller.getState().error, /not connected/);
  fake.backend = 'Running';
  await controller.check();
  assert.equal(controller.getState().error, null);
});

test('Off never reconnects Tailscale', async (t) => {
  const { controller, fake } = await setup(t);
  await controller.turnOn();
  await controller.turnOff();
  fake.backend = 'Stopped';
  await controller.check();
  assert.ok(!fake.calls.some((args) => args[0] === 'up'));
});

/** The PC has just restarted: Funnel still points at the old port and Tailscale is not ready yet. */
async function justRestarted(t, options) {
  const made = await setup(t, { settings: { funnelPort: 4000, desiredOn: true }, ...options });
  made.fake.setProxy('http://127.0.0.1:4000');
  made.fake.hidesConfigWhileStarting = true;
  made.fake.backend = 'Starting';
  await made.controller.init();
  await made.controller.check();
  assert.notEqual(made.controller.getState().state, 'on');
  made.fake.backend = 'Running';
  await made.controller.check();
  return made;
}

test('after a restart access returns even when Tailscale is slow to start', async (t) => {
  const { controller, fake } = await justRestarted(t);
  assert.deepEqual([controller.getState().state, controller.getState().error], ['on', null]);
  assert.equal(port(fake), 'http://127.0.0.1:4000');
});

test('the old port is remembered until Tailscale is ready, even if another program took it', async (t) => {
  const { controller, settings, fake } = await justRestarted(t, { taken: [4000] });
  assert.deepEqual([controller.getState().state, controller.getState().error], ['on', null]);
  assert.equal(port(fake), `http://127.0.0.1:${settings.get().funnelPort}`);
  assert.notEqual(settings.get().funnelPort, 4000);
});

/** Access is On and the public test gives whatever `answer.value` says. */
async function watched(t, options) {
  const answer = { value: 'ok', calls: 0 };
  const made = await setup(t, {
    publicCheck: async (url) => { answer.calls += 1; answer.url = url; return answer.value; },
    ...options,
  });
  await made.controller.turnOn();
  made.events.length = 0;
  const after = async (seconds) => { made.clock.time += seconds * 1000; await made.controller.watch(); };
  const repairs = () => made.events.filter((e) => ['funnel off', 'funnel on', 'tailscale restart'].includes(e));
  return { ...made, answer, after, repairs };
}

test('the public address is tested after 1 minute, then every 5 minutes', async (t) => {
  const { controller, answer, after, repairs } = await watched(t);
  await after(59);
  assert.equal(answer.calls, 0);
  await after(1);
  assert.deepEqual([answer.calls, answer.url], [1, 'https://my-pc.tail1.ts.net']);
  assert.equal(controller.getState().checked.result, 'ok');
  await after(299);
  assert.equal(answer.calls, 1);
  await after(1);
  assert.equal(answer.calls, 2);
  assert.deepEqual(repairs(), []);
});

test('failures first re-open Funnel, then restart Tailscale, then wait 30 minutes', async (t) => {
  const { controller, answer, after, repairs, log } = await watched(t);
  const restarts = () => repairs().filter((e) => e === 'tailscale restart').length;
  answer.value = 'down';
  await after(60);
  assert.deepEqual(repairs(), []);
  assert.equal(controller.getState().error, null);
  await after(60);
  assert.deepEqual(repairs(), ['funnel off', 'funnel on']);
  assert.match(controller.getState().error, /cannot be reached/);
  await after(60);
  assert.equal(restarts(), 1);
  for (let minute = 0; minute < 29; minute++) await after(60);
  assert.equal(restarts(), 1);
  await after(60);
  assert.equal(restarts(), 2);
  assert.equal(controller.getState().state, 'on');
  assert.ok(log.entries.some((e) => /restarting Tailscale/.test(e.detail)));
});

test('the health check keeps the warning; a good test clears it and starts over', async (t) => {
  const { controller, answer, after, repairs, log } = await watched(t);
  answer.value = 'down';
  await after(60);
  await after(60);
  await controller.check();
  assert.match(controller.getState().error, /cannot be reached/);
  answer.value = 'ok';
  await after(60);
  assert.equal(controller.getState().error, null);
  assert.ok(log.entries.some((e) => e.detail === 'public address works again'));
  const before = repairs().length;
  answer.value = 'down';
  await after(300);
  assert.equal(repairs().length, before);
});

test('an internet outage repairs nothing, however long it lasts', async (t) => {
  const { answer, after, repairs } = await watched(t);
  answer.value = 'unknown';
  for (let i = 0; i < 100; i++) await after(300);
  assert.deepEqual(repairs(), []);
});

test('a repair that fails is written down and access stays wanted', async (t) => {
  const { controller, answer, after, log } = await watched(t, {
    restart: async () => { throw new Error('access denied'); },
  });
  answer.value = 'down';
  for (let i = 0; i < 3; i++) await after(60);
  assert.ok(log.entries.some((e) => /access denied/.test(e.detail)));
  assert.equal(controller.getState().state, 'on');
});

test('Tailscale slow to come back after a restart: the health check re-opens access', async (t) => {
  let fake;
  const made = await watched(t, { restart: async () => { fake.backend = 'Starting'; fake.config = {}; } });
  fake = made.fake;
  made.answer.value = 'down';
  for (let i = 0; i < 3; i++) await made.after(60);
  assert.equal(port(fake), undefined);
  fake.backend = 'Running';
  await made.controller.check();
  assert.ok(port(fake));
});

test('Off during a repair ends Off and nothing re-opens', async (t) => {
  let release;
  let started;
  const restarting = new Promise((resolve) => { started = resolve; });
  const made = await watched(t, {
    restart: () => { started(); return new Promise((resolve) => { release = resolve; }); },
  });
  made.answer.value = 'down';
  await made.after(60);
  await made.after(60);
  const repair = made.after(60);
  await restarting;
  const off = made.controller.turnOff();
  made.events.length = 0;
  release();
  await Promise.all([repair, off]);
  assert.equal(made.controller.getState().state, 'off');
  assert.deepEqual(made.fake.config, {});
  assert.ok(!made.events.includes('funnel on'));
});

test('a test that finishes after Off changes nothing', async (t) => {
  let finish;
  const made = await setup(t, { publicCheck: () => new Promise((resolve) => { finish = resolve; }) });
  await made.controller.turnOn();
  made.clock.time += 60_000;
  const watching = made.controller.watch();
  await made.controller.turnOff();
  finish('down');
  await watching;
  assert.deepEqual([made.controller.getState().state, made.controller.getState().checked], ['off', null]);
});

test('Tailscale cannot be restarted unless the means are given', async () => {
  await assert.rejects(createTailscale({ exec: async () => ({}) }).restart(), /not available/);
});

test('a recovery does not allow another Tailscale restart within 30 minutes', async (t) => {
  const { answer, after, repairs } = await watched(t);
  const restarts = () => repairs().filter((e) => e === 'tailscale restart').length;
  answer.value = 'down';
  for (let i = 0; i < 3; i++) await after(60);
  answer.value = 'ok';
  await after(60);
  answer.value = 'down';
  await after(300);
  for (let i = 0; i < 5; i++) await after(60);
  assert.equal(restarts(), 1);
  for (let i = 0; i < 25; i++) await after(60);
  assert.equal(restarts(), 2);
});
