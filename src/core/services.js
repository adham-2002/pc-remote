import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../server/http.js';
import { createActivityLog } from './activity-log.js';
import { createAuth, generateKey } from './auth.js';
import { findClaude } from './claude-locate.js';
import { createConfirmations } from './confirmations.js';
import { createController } from './controller.js';
import { createDownloads } from './downloads.js';
import { ToolError } from './errors.js';
import { createInputRunner } from './input.js';
import { createJobs } from './jobs.js';
import { createRegistry } from './registry.js';
import { createSettings } from './settings.js';
import { createTailscale } from './tailscale.js';
import { claudeTools, decideHook } from './tools/claude.js';
import { commandTools } from './tools/command.js';
import { fileTools } from './tools/files.js';
import { inputTools } from './tools/input.js';
import { systemTools } from './tools/system.js';

export const COMMAND_WAIT_MS = 20_000; // longer work returns a job id
export const MAX_TRANSFER_BYTES = 25 * 1024 * 1024;
const PICTURE_MS = 600_000;

/** Builds and connects everything except the windows. */
export function createServices({
  dataDir, secrets, trash, screenshot, power, tailscale = createTailscale(), healthMs,
  publicCheck,
}) {
  const listeners = new Set();
  const changed = () => { for (const listener of listeners) listener(); };

  // Temporary scripts run as administrator, so they live in the protected data folder.
  const tempDir = path.join(dataDir, 'tmp');
  mkdirSync(tempDir, { recursive: true });
  for (const name of readdirSync(tempDir)) rmSync(path.join(tempDir, name), { recursive: true, force: true });

  const hookToken = generateKey();
  const healthToken = generateKey(); // only for testing our own public address
  const knownKeys = new Set([secrets.getKey()]); // old keys stay hidden in the log too
  const log = createActivityLog({ dir: path.join(dataDir, 'logs'), getSecrets: () => [...knownKeys, hookToken, healthToken] });
  const settings = createSettings(path.join(dataDir, 'settings.json'));
  const jobs = createJobs();
  const confirmations = createConfirmations({ log, onChange: changed });
  const downloads = createDownloads();
  let controller;
  let serverUrl = null;
  let lastRequest = null;

  const publicUrl = () => controller.getState().publicUrl;
  const chatConfirm = () => settings.get().chatConfirm;

  async function share(image) {
    if (!publicUrl()) throw new ToolError('failed', 'The public address is not available.');
    for (const name of await readdir(tempDir)) {
      if (!name.startsWith('screen-')) continue;
      const old = path.join(tempDir, name);
      const info = await stat(old).catch(() => null);
      if (info && Date.now() - info.mtimeMs > PICTURE_MS) await rm(old, { force: true });
    }
    const file = path.join(tempDir, `screen-${new Date().toISOString().replace(/\D/g, '')}.png`);
    await writeFile(file, Buffer.from(image.base64, 'base64'));
    const link = downloads.create(file);
    return { url: `${publicUrl()}${link.urlPath}`, expires_at: link.expiresAt };
  }

  const registry = createRegistry([
    ...commandTools({
      jobs, confirmations, chatConfirm, tempDir, waitMs: COMMAND_WAIT_MS,
      getDefaultShell: () => settings.get().defaultShell,
    }),
    ...fileTools({
      trash, confirmations, chatConfirm, downloads, getPublicUrl: publicUrl, maxBytes: MAX_TRANSFER_BYTES,
    }),
    ...inputTools({
      send: createInputRunner({ tempDir }),
      // When only the PC may allow a deletion, Instinct must not click that button itself.
      isBlocked: () => !chatConfirm() && confirmations.listPending().length > 0,
    }),
    ...claudeTools({
      jobs,
      claudePath: () => findClaude(),
      waitMs: COMMAND_WAIT_MS,
      getMode: () => settings.get().claudeMode,
      getHook: () => ({ url: `${serverUrl}/hook/delete`, token: hookToken }),
    }),
    ...systemTools({ screenshot, share }),
  ], {
    log,
    isOpen: () => ['starting', 'on'].includes(controller.getState().state),
  });

  const auth = createAuth({ getKey: () => secrets.getKey() });

  controller = createController({
    startServer: async (port) => {
      const server = await startServer({
        registry, auth, downloads, log, hookToken, healthToken, port,
        maxBytes: MAX_TRANSFER_BYTES,
        onHook: (input) => decideHook(input, { confirmations, jobs, tempDir }),
        onRequest: (info) => {
          lastRequest = info;
          changed();
        },
      });
      serverUrl = server.url;
      return server;
    },
    tailscale, settings, jobs, downloads, confirmations, power, log, healthMs,
    publicCheck: publicCheck && ((url) => publicCheck(url, healthToken)),
  });
  controller.onChange(changed);

  return {
    log, settings, jobs, confirmations, controller, tailscale,
    lastRequest: () => lastRequest,
    newKey() {
      knownKeys.add(secrets.newKey());
      log.record({ source: 'app', tool: 'key', outcome: 'ok', detail: 'a new key was created' }).catch(() => {});
      changed();
    },
    onChange(listener) {
      listeners.add(listener);
    },
  };
}
