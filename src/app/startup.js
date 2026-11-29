// A modal box blocks Electron's main process, and the server runs in it.
// So nothing here may wait for someone to click while access should be working.

const record = (log, tool, detail) => log?.record({ source: 'app', tool, outcome: 'error', detail }).catch(() => {});

/** Sets up start at sign-in; a failure is logged and shown without waiting. */
export async function applyAutostart({ apply, log, notify }) {
  try {
    await apply();
  } catch (error) {
    await record(log, 'autostart', error.message);
    Promise.resolve(notify(`Starting at sign-in could not be set up.\n${error.message}`)).catch(() => {});
  }
}

/** The app could not start: leave, so the watchdog can try again. */
export async function startFailed(error, { unattended, log, showError, exit }) {
  await record(log, 'start', String(error.stack ?? error));
  // The box holds the process, so it only appears when someone started the app by hand.
  if (!unattended) showError(error.message);
  exit(1);
}
