import { mkdtemp, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** A fresh folder that is removed when the test ends. */
export async function tempDir(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pcremote-')));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

/** Activity log that keeps entries in memory. */
export function fakeLog() {
  const entries = [];
  return { entries, record: async (entry) => { entries.push(entry); } };
}

/** Polls until check() returns something truthy. */
export async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Stands in for tailscale.exe: keeps a serve configuration like the real one. */
export function fakeTailscale(config) {
  const fake = {
    config,
    backend: 'Running',
    calls: [],
    delay: null,
    hidesConfigWhileStarting: false, // as right after Windows starts
    setProxy(target) {
      fake.config = {
        TCP: { 443: { HTTPS: true } },
        Web: { 'my-pc.tail1.ts.net:443': { Handlers: { '/': { Proxy: target } } } },
        AllowFunnel: { 'my-pc.tail1.ts.net:443': true },
      };
    },
    async exec(args) {
      fake.calls.push(args);
      if (fake.delay) await fake.delay;
      const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
      if (args[0] === 'status') {
        return ok(JSON.stringify({ BackendState: fake.backend, Self: { DNSName: 'my-pc.tail1.ts.net.' } }));
      }
      if (args[1] === 'status') {
        const hidden = fake.hidesConfigWhileStarting && fake.backend === 'Starting';
        return ok(JSON.stringify(hidden ? {} : fake.config));
      }
      if (args[0] === 'up') {
        fake.backend = 'Running';
        return ok();
      }
      if (args.includes('off')) {
        if (fake.onDisable) return fake.onDisable();
        fake.config = {};
        return ok();
      }
      if (fake.onEnable) return fake.onEnable();
      fake.setProxy(args.at(-1));
      return ok();
    },
  };
  return fake;
}
