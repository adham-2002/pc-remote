import { spawn } from 'node:child_process';
import { findClaude } from '../core/claude-locate.js';
import { instructionsText, mcpSettings } from '../core/instructions.js';
import { SYSTEM } from '../core/shells.js';
import { PAGES } from './windows.js';

const EDITABLE = ['startAtSignIn', 'keepAwake', 'defaultShell', 'claudeMode', 'firstRunDone', 'chatConfirm'];

/** What the app's own windows may ask for. None of this is reachable over the network. */
export function registerIpc({ ipcMain, dialog, clipboard, services, secrets, window, showConfirmations, onSettings }) {
  const { controller, confirmations, jobs, settings, log, tailscale } = services;

  const handle = (name, run) => ipcMain.handle(`pc:${name}`, (event, ...args) => {
    if (!PAGES.includes(event.senderFrame?.url)) throw new Error('Not allowed.');
    return run(...args);
  });

  async function ask(message, detail, action) {
    const { response } = await dialog.showMessageBox(window(), {
      type: 'warning', message, detail, buttons: ['Cancel', action], defaultId: 0, cancelId: 0,
    });
    return response === 1;
  }

  async function connection() {
    const url = controller.getState().publicUrl
      ?? (await tailscale.status().catch(() => null))?.publicUrl;
    if (!url) throw new Error('The address is not known yet. Check the Tailscale setup first.');
    return { url, key: secrets.getKey() };
  }

  async function checkSetup() {
    const checks = [];
    const add = (label, ok, detail) => checks.push({ label, ok, detail });
    try {
      const status = await tailscale.status();
      add('Tailscale installed', status.installed, status.installed ? '' : 'Install it from tailscale.com/download.');
      if (status.installed) {
        add('Tailscale signed in', status.connected, status.connected ? '' : 'Sign in from its icon near the clock.');
        add('Web address', Boolean(status.publicUrl), status.publicUrl ?? 'Turn on MagicDNS in Tailscale.');
        add('Tailscale key never expires', !status.keyExpiry, status.keyExpiry
          ? `Expires ${status.keyExpiry.slice(0, 10)}. Choose "Disable key expiry" for this PC in the Tailscale admin page.`
          : '');
      }
    } catch (error) {
      add('Tailscale', false, error.message);
    }
    try {
      add('Claude Code', true, await findClaude());
    } catch (error) {
      add('Claude Code', false, error.message);
    }
    return checks;
  }

  handle('getState', () => ({
    ...controller.getState(),
    lastRequest: services.lastRequest(),
    waiting: confirmations.listPending().length,
  }));
  handle('setOn', (on) => {
    if (on === true) controller.turnOn();
    else controller.turnOff();
  });
  handle('getKeyMasked', () => `${secrets.getKey().slice(0, 4)}${'•'.repeat(20)}`);
  handle('copyKey', () => clipboard.writeText(secrets.getKey()));
  handle('newKey', async () => {
    if (!await ask('Create a new key?', 'The old key stops working at once. You will need to send Instinct the new one.', 'Create new key')) return false;
    services.newKey();
    return true;
  });
  handle('copyMcp', async () => clipboard.writeText(mcpSettings(await connection())));
  handle('copyInstructions', async () => clipboard.writeText(
    instructionsText({ ...await connection(), chatConfirm: settings.get().chatConfirm }),
  ));
  handle('checkSetup', checkSetup);
  handle('getActivity', (search) => log.recent({ limit: 200, search: typeof search === 'string' ? search : '' }));
  handle('listJobs', () => jobs.list().map((job) => ({
    job_id: job.job_id,
    label: job.label,
    status: job.status,
    started_at: job.started_at,
    claude: job.meta?.kind === 'claude',
  })));
  handle('stopJob', async (id) => {
    await jobs.stop(String(id));
  });
  handle('openClaudeWindow', async (id) => {
    const job = jobs.get(String(id));
    if (job.meta?.kind !== 'claude' || job.status === 'running') throw new Error('This session cannot be opened yet.');
    const claude = await findClaude();
    // "start" opens a new window; the session id is a uuid the app checked or made.
    spawn(SYSTEM.cmd, ['/d', '/s', '/c', `"start "Claude" "${claude}" --resume ${job.meta.session_id}"`], {
      cwd: job.meta.folder, windowsVerbatimArguments: true, detached: true, stdio: 'ignore',
    }).unref();
  });
  handle('listConfirmations', () => confirmations.listPending());
  handle('allow', (id) => {
    confirmations.allow(String(id)).catch(() => {}); // the window must not wait for the action
  });
  handle('deny', (id) => confirmations.deny(String(id)));
  handle('showConfirmations', () => showConfirmations());
  handle('getSettings', () => settings.get());
  handle('setSettings', async (patch) => {
    const allowed = Object.fromEntries(Object.entries(patch ?? {}).filter(([key]) => EDITABLE.includes(key)));
    if (allowed.claudeMode === 'bypassPermissions' && settings.get().claudeMode !== 'bypassPermissions'
      && !await ask('Switch Claude Code to full bypass?', 'Full bypass lets Claude run anything as administrator without asking.', 'Use full bypass')) {
      delete allowed.claudeMode;
    }
    settings.set(allowed);
    controller.applySettings();
    await onSettings(settings.get());
    return settings.get();
  });
}
