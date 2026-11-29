import { execFile } from 'node:child_process';
import path from 'node:path';
import { SYSTEM } from './shells.js';

const TAILSCALE = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
const ENABLE_LINK = /https:\/\/login\.tailscale\.com\/\S+/;

/** Runs tailscale.exe. Never rejects: output matters even when it fails or times out. */
function runTailscale(args) {
  return new Promise((resolve) => {
    execFile(TAILSCALE, args, { timeout: 30_000, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        code: error ? 1 : 0,
        missing: error?.code === 'ENOENT',
        stdout: String(stdout),
        stderr: String(stderr) || (error?.killed ? 'It did not answer within 30 seconds.' : ''),
      });
    });
  });
}

/** Restarts the Tailscale Windows service; needs administrator rights. */
export function restartWindowsService() {
  return new Promise((resolve, reject) => {
    execFile(
      SYSTEM.powershell,
      ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference = 'Stop'; Restart-Service -Name Tailscale -Force"],
      { timeout: 120_000, windowsHide: true },
      (error, _stdout, stderr) => (error
        ? reject(new Error(`Tailscale could not be restarted: ${String(stderr).trim() || error.message}`))
        : resolve()),
    );
  });
}

const target = (port) => `http://127.0.0.1:${port}`;

/** Reads what the serve configuration does with HTTPS port 443. */
function port443(config) {
  const all = [config, ...Object.values(config.Foreground ?? {})];
  let used = false;
  let funnel = false;
  const proxies = [];
  for (const part of all) {
    if (part.TCP?.['443']) used = true;
    for (const [host, web] of Object.entries(part.Web ?? {})) {
      if (!host.endsWith(':443')) continue;
      used = true;
      const handlers = Object.entries(web.Handlers ?? {});
      const onlyRoot = handlers.length === 1 && handlers[0][0] === '/';
      proxies.push(onlyRoot ? handlers[0][1].Proxy ?? 'another service' : 'another service');
    }
    if (Object.entries(part.AllowFunnel ?? {}).some(([host, on]) => on && host.endsWith(':443'))) funnel = true;
  }
  if (!used) return { target443: null, funnel443: funnel };
  return { target443: proxies.length === 1 ? proxies[0] : 'another service', funnel443: funnel };
}

export function createTailscale({
  exec = runTailscale,
  restartService = async () => { throw new Error('Restarting Tailscale is not available here.'); },
} = {}) {
  async function ask(args) {
    const result = await exec(args);
    if (result.code !== 0) throw new Error(`Tailscale is not answering: ${result.stderr || result.stdout}`.trim());
    return JSON.parse(result.stdout || '{}');
  }

  const serveConfig = () => ask(['funnel', 'status', '--json']);

  async function status() {
    const first = await exec(['status', '--json']);
    if (first.missing) {
      return {
        installed: false, connected: false, publicUrl: null, target443: null, funnel443: false, keyExpiry: null,
        backend: null,
      };
    }
    if (first.code !== 0) throw new Error(`Tailscale is not answering: ${first.stderr || first.stdout}`.trim());
    const info = JSON.parse(first.stdout);
    const name = info.Self?.DNSName?.replace(/\.$/, '');
    return {
      installed: true,
      connected: info.BackendState === 'Running',
      publicUrl: name ? `https://${name}` : null,
      ...port443(await serveConfig()),
      keyExpiry: info.Self?.KeyExpiry ?? null,
      backend: info.BackendState,
    };
  }

  /** The status once Tailscale is connected; only then can its Funnel settings be trusted. */
  async function ready() {
    let now = await status();
    if (now.backend === 'Stopped') {
      await exec(['up']); // access is On, so bring Tailscale back
      now = await status();
    }
    if (!now.installed) throw new Error('Tailscale is not installed.');
    if (!now.connected) throw new Error('Tailscale is not connected. Sign in from its icon near the clock.');
    return now;
  }

  return {
    status,
    ready,

    async restart() {
      await restartService();
    },

    async enable(port) {
      const before = await ready();
      if (before.target443 && before.target443 !== target(port)) {
        throw new Error(`Port 443 is already used by another service on this PC (${before.target443}). `
          + 'PC Remote did not change it.');
      }
      const result = await exec(['funnel', '--bg', '--https=443', target(port)]);
      const output = `${result.stdout}\n${result.stderr}`.trim();
      const link = ENABLE_LINK.exec(output)?.[0];
      if (result.code !== 0) {
        throw new Error(link ? `Tailscale needs Funnel enabled. Open: ${link}` : `Funnel failed: ${output}`);
      }
      const after = await status();
      if (after.target443 !== target(port) || !after.funnel443) {
        throw new Error(link ? `Tailscale needs Funnel enabled. Open: ${link}` : `Funnel did not turn on. ${output}`);
      }
      return { publicUrl: after.publicUrl };
    },

    /** Closes the Funnel that points at our port; another program's port 443 is left alone. */
    async disable(ourPort) {
      if (!ourPort) return;
      const check = await exec(['status', '--json']);
      if (check.missing) return; // without Tailscale there is no Funnel
      // Looks for our port anywhere, so an unfamiliar layout can never pass as "closed".
      const mentionsUs = (config) => JSON.stringify(config).includes(`127.0.0.1:${ourPort}"`);
      if (!mentionsUs(await serveConfig())) return;
      const result = await exec(['funnel', '--https=443', 'off']);
      if (mentionsUs(await serveConfig())) {
        throw new Error(`Funnel could not be turned off: ${result.stderr || result.stdout}`.trim());
      }
    },
  };
}
