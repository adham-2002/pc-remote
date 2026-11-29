import {
  app, clipboard, desktopCapturer, dialog, ipcMain, Menu, powerSaveBlocker, safeStorage, screen, session, shell,
} from 'electron';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createPublicCheck } from '../core/public-check.js';
import { createServices } from '../core/services.js';
import { createSettings } from '../core/settings.js';
import { createTailscale, restartWindowsService } from '../core/tailscale.js';
import { applyTasks } from './autostart.js';
import { registerIpc } from './ipc.js';
import { takeScreenshot } from './screenshot.js';
import { createSecrets } from './secrets.js';
import { applyAutostart, startFailed } from './startup.js';
import { createInterface } from './windows.js';

// The installed app keeps its data where only administrators can change it.
const dataDir = app.isPackaged
  ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'PCRemote')
  : path.join(app.getAppPath(), '.dev-data');
app.setPath('userData', path.join(dataDir, 'electron'));

// Written when the user quits, so the watchdog leaves the app closed.
const quitFlag = path.join(dataDir, 'quit.flag');
const watchdog = process.argv.includes('--watchdog');

const started = Date.now();
let services = null;
let ui = null;
let quitting = false;

const debugging = ['remote-debugging-port', 'remote-debugging-pipe'].some((name) => app.commandLine.hasSwitch(name));

function powerControl() {
  let id = null;
  return {
    block() {
      id ??= powerSaveBlocker.start('prevent-app-suspension');
    },
    unblock() {
      if (id !== null) powerSaveBlocker.stop(id);
      id = null;
    },
  };
}

async function quit() {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(quitFlag, new Date().toISOString());
  await services.controller.shutdown();
  const { state, error } = services.controller.getState();
  if (state === 'close_failed') {
    const { response } = await dialog.showMessageBox({
      type: 'error',
      message: 'Access could not be fully closed.',
      detail: `${error}\nThe app's server is stopped, but check Tailscale Funnel.`,
      buttons: ['Keep running', 'Quit anyway'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 0) {
      rmSync(quitFlag, { force: true });
      return;
    }
  }
  quitting = true;
  app.quit();
}

/** Start at sign-in and restart after a crash; only for the installed app. */
async function updateTasks(settings) {
  if (!app.isPackaged) return;
  await applyAutostart({
    apply: () => applyTasks({ exePath: process.execPath, enabled: settings.startAtSignIn }),
    log: services.log,
    notify: (message) => dialog.showMessageBox({ type: 'error', title: 'PC Remote', message }),
  });
}

/** Used by the uninstaller: remove the tasks and close any open access. */
async function cleanup() {
  const { funnelPort } = createSettings(path.join(dataDir, 'settings.json')).get();
  await applyTasks({ exePath: process.execPath, enabled: false });
  await createTailscale().disable(funnelPort);
}

async function start() {
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const secrets = createSecrets({ file: path.join(dataDir, 'key.bin'), encryption: safeStorage });
  services = createServices({
    dataDir,
    secrets,
    trash: (file) => shell.trashItem(file),
    screenshot: () => takeScreenshot({ desktopCapturer, screen }),
    power: powerControl(),
    tailscale: createTailscale({ restartService: restartWindowsService }),
    publicCheck: createPublicCheck(),
  });
  ui = createInterface({ services, isQuitting: () => quitting, onQuit: quit });
  registerIpc({
    ipcMain, dialog, clipboard, services, secrets,
    window: () => ui.main,
    showConfirmations: () => ui.showConfirm(),
    onSettings: updateTasks,
  });
  services.onChange(() => ui.refresh());
  if (!watchdog && !process.argv.includes('--autostart')) ui.showMain();
  await Promise.all([services.controller.init(), updateTasks(services.settings.get())]);
}

// A debugging port would let other programs drive an app that runs as administrator.
if (app.isPackaged && debugging) app.exit(1);
else if (process.argv.includes('--cleanup')) cleanup().then(() => app.exit(0), () => app.exit(1));
else if (watchdog && existsSync(quitFlag)) app.exit(0);
else if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  rmSync(quitFlag, { force: true });
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes('--watchdog')) ui?.showMain();
  });
  app.on('window-all-closed', () => {}); // stays in the tray
  app.on('before-quit', (event) => {
    if (quitting || !services) return;
    // Closed from outside (an installer, Windows): shut access, keep the user's choice.
    event.preventDefault();
    quitting = true;
    services.controller.suspend().finally(() => app.quit());
  });
  process.on('unhandledRejection', (error) => {
    services?.log.record({ source: 'app', tool: 'error', outcome: 'error', detail: String(error?.stack ?? error) }).catch(() => {});
  });
  process.on('uncaughtException', async (error) => {
    await services?.log.record({ source: 'app', tool: 'crash', outcome: 'error', detail: String(error.stack ?? error) }).catch(() => {});
    // Restart, unless it failed right after starting (that would loop).
    if (Date.now() - started > 10_000) app.relaunch();
    app.exit(1);
  });
  app.whenReady().then(start).catch((error) => startFailed(error, {
    unattended: watchdog || process.argv.includes('--autostart'),
    log: services?.log,
    showError: (message) => dialog.showErrorBox('PC Remote cannot start', message),
    exit: (code) => app.exit(code),
  }));
}
