import { BrowserWindow, Menu, Tray, nativeImage } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { trayIcon } from './icons.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = (name) => path.join(here, 'renderer', name);

/** The only pages allowed to talk to the app. */
export const PAGES = ['index.html', 'confirm.html'].map((name) => pathToFileURL(page(name)).href);

function createWindow(file, options) {
  const window = new BrowserWindow({
    show: false,
    autoHideMenuBar: true,
    ...options,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.loadFile(page(file));
  return window;
}

/** Main window, delete confirmation window and tray icon. */
export function createInterface({ services, isQuitting, onQuit }) {
  const { controller, confirmations } = services;
  const main = createWindow('index.html', { width: 920, height: 680, minWidth: 640, minHeight: 480, title: 'PC Remote' });
  main.on('close', (event) => {
    if (isQuitting()) return;
    event.preventDefault();
    main.hide();
  });
  main.on('session-end', () => controller.suspend());

  let confirm = null;
  const announced = new Set();

  function showMain() {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  }

  function showConfirm() {
    if (!confirm || confirm.isDestroyed()) {
      confirm = createWindow('confirm.html', { width: 600, height: 480, title: 'PC Remote: confirm deletion' });
      confirm.setAlwaysOnTop(true, 'screen-saver');
      confirm.once('ready-to-show', () => confirm.show());
    } else {
      confirm.show();
    }
    confirm.flashFrame(true);
  }

  const tray = new Tray(trayIcon(nativeImage, 'off'));
  tray.on('click', showMain);

  function refreshTray() {
    const { state, wanted } = controller.getState();
    const waiting = confirmations.listPending().length;
    let kind = state === 'on' ? 'on' : 'off';
    if (state === 'close_failed') kind = 'problem';
    const label = { on: 'On', off: 'Off', starting: 'Turning on…', stopping: 'Turning off…', close_failed: 'Could not close' }[state];
    tray.setImage(trayIcon(nativeImage, kind));
    tray.setToolTip(`PC Remote: ${label}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `Access: ${label}`, enabled: false },
      wanted
        ? { label: 'Turn Off', click: () => controller.turnOff() }
        : { label: 'Turn On', click: () => controller.turnOn() },
      { label: 'Open', click: showMain },
      ...(waiting ? [{ label: `Waiting deletions (${waiting})`, click: showConfirm }] : []),
      { type: 'separator' },
      { label: 'Quit', click: onQuit },
    ]));
  }

  function refresh() {
    refreshTray();
    const waiting = confirmations.listPending();
    // A new request opens the window; closing it answers nothing and keeps it closed.
    const fresh = waiting.filter((item) => !announced.has(item.confirmation_id));
    for (const item of fresh) announced.add(item.confirmation_id);
    if (fresh.length) showConfirm();
    if (!waiting.length && confirm && !confirm.isDestroyed()) confirm.destroy();
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('pc:update');
  }

  refresh();
  return { main, showMain, showConfirm, refresh };
}
