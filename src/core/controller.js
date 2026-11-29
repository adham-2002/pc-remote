// Testing the public address while On.
const FIRST_CHECK_MS = 60_000;
const CHECK_MS = 5 * 60_000;
const RECHECK_MS = 60_000;
const RESTART_PAUSE_MS = 30 * 60_000;
const UNREACHABLE = 'The public address cannot be reached from the internet. Repairing the connection…';

/**
 * The On/Off switch. States: off, starting, on, stopping, close_failed.
 * All changes run one after another; turning Off also cuts the server at once.
 */
export function createController({
  startServer, tailscale, settings, jobs, downloads, confirmations, power, log, healthMs = 30_000,
  publicCheck, now = Date.now,
}) {
  let state = 'off';
  let error = null;
  let publicUrl = null;
  let wanted = settings.get().desiredOn;
  let server = null;
  let timer = null;
  let queue = Promise.resolve();
  let loggedError = null;
  const listeners = new Set();
  let reach; // what is known about the public address since access was turned on

  function forgetReach() {
    reach = { checked: null, failures: 0, nextAt: now() + FIRST_CHECK_MS, restartedAt: null };
  }
  forgetReach();

  const getState = () => ({
    state,
    wanted,
    publicUrl,
    error: error ?? (state === 'on' && reach.failures >= 2 ? UNREACHABLE : null),
    checked: reach.checked,
  });

  const changed = () => {
    for (const listener of listeners) listener(getState());
  };

  function set(next, problem = null) {
    state = next;
    error = problem;
    if (next === 'off') publicUrl = null;
    if (next !== 'on') forgetReach();
    changed();
  }

  function enqueue(step) {
    const result = queue.then(step);
    queue = result.catch(() => {});
    return result;
  }

  const note = (outcome, detail) => log.record({ source: 'app', tool: 'access', outcome, detail }).catch(() => {});

  // Retries repeat every few seconds; each problem is written down once.
  function noteProblem(message) {
    if (message !== loggedError) note('error', message);
    loggedError = message;
  }

  function remember(value) {
    wanted = value;
    try {
      settings.set({ desiredOn: value });
    } catch (problem) {
      noteProblem(`The choice could not be saved: ${problem.message}`);
    }
  }

  async function closeServer() {
    const closing = server;
    server = null;
    await closing?.close();
  }

  async function close() {
    confirmations.cancelAll();
    const wasOpen = state !== 'off';
    if (wasOpen && state !== 'close_failed') set('stopping');
    const problems = [];
    const attempt = async (step) => {
      try {
        await step();
      } catch (problem) {
        problems.push(problem.message);
      }
    };
    await Promise.all([
      attempt(closeServer),
      attempt(() => tailscale.disable(settings.get().funnelPort)),
    ]);
    await attempt(() => jobs.stopAll());
    await attempt(() => downloads.clear());
    await attempt(() => confirmations.cancelAll());
    await attempt(() => power.unblock());
    if (problems.length) {
      set('close_failed', problems.join(' '));
      noteProblem(problems.join(' '));
    } else {
      set('off');
      if (wasOpen) note('ok', 'access turned off');
      loggedError = null;
    }
  }

  async function open() {
    if (!wanted || state === 'on') return;
    set('starting', error);
    try {
      await tailscale.disable(settings.get().funnelPort); // anything left over from before
    } catch (problem) {
      set('close_failed', problem.message);
      noteProblem(problem.message);
      return;
    }
    try {
      const previous = settings.get().funnelPort;
      // The same port as last time, so a Funnel entry that survived a restart still points at us.
      server = await startServer(previous);
      if (previous && server.port !== previous) {
        // Right after Windows starts, Tailscale does not show its settings yet. The old
        // port is forgotten only once its Funnel entry has surely been removed.
        await tailscale.ready();
        await tailscale.disable(previous);
      }
      // Saved before Funnel opens, so a crash can still find and close it.
      settings.set({ funnelPort: server.port });
      const opened = await tailscale.enable(server.port);
      if (!wanted) return; // Off was chosen meanwhile; its turn closes everything
      publicUrl = opened.publicUrl;
      if (settings.get().keepAwake) power.block();
      forgetReach();
      set('on');
      note('ok', 'access turned on');
      loggedError = null;
    } catch (problem) {
      await closeServer();
      let next = 'off';
      try {
        await tailscale.disable(settings.get().funnelPort);
      } catch {
        next = 'close_failed';
      }
      set(next, problem.message);
      noteProblem(problem.message);
    }
  }

  async function checkNow() {
    if (!wanted) {
      if (state === 'close_failed') await close();
      return;
    }
    if (state !== 'on') {
      await open();
      return;
    }
    try {
      const status = await tailscale.status();
      if (!wanted || !server) return;
      const healthy = status.connected && status.funnel443
        && status.target443 === `http://127.0.0.1:${server.port}`;
      if (!healthy) await tailscale.enable(server.port);
      if (error && wanted) set('on');
      loggedError = null;
    } catch (problem) {
      if (!wanted) return;
      set('on', problem.message);
      noteProblem(problem.message);
    }
  }

  /** Second failure: switch Funnel off and on. After that: restart Tailscale, with pauses. */
  async function repair() {
    if (!wanted || state !== 'on' || !server) return;
    const restart = reach.failures > 2;
    if (restart && reach.restartedAt !== null && now() - reach.restartedAt < RESTART_PAUSE_MS) return;
    try {
      if (restart) {
        reach.restartedAt = now();
        note('error', 'public address still unreachable: restarting Tailscale');
        await tailscale.restart();
      } else {
        note('error', 'public address unreachable: switching it off and on');
        await tailscale.disable(server.port);
      }
      if (!wanted || !server) return;
      // If Tailscale is not back yet, the health check opens access as soon as it is.
      await tailscale.enable(server.port);
    } catch (problem) {
      note('error', `repair failed: ${problem.message}`);
    }
  }

  let watching = null;
  async function watchNow() {
    if (!publicCheck || !wanted || state !== 'on' || now() < reach.nextAt) return;
    const current = reach;
    // Outside the queue: a slow test must not delay the switch.
    const result = await publicCheck(publicUrl).catch(() => 'unknown');
    if (current !== reach || !wanted || state !== 'on') return;
    reach.checked = { time: new Date(now()).toISOString(), result };
    if (result === 'ok') {
      if (reach.failures >= 2) note('ok', 'public address works again');
      reach.failures = 0;
    } else if (result === 'down') {
      reach.failures += 1;
    }
    reach.nextAt = now() + (reach.failures ? RECHECK_MS : CHECK_MS);
    changed();
    if (result === 'down' && reach.failures >= 2) await enqueue(repair);
  }

  /** Tests the public address when it is due; one test at a time. */
  function watch() {
    watching ??= watchNow().finally(() => { watching = null; });
    return watching;
  }

  let checking = null;
  /** One health check at a time. */
  function check() {
    checking ??= enqueue(checkNow).finally(() => { checking = null; });
    return checking;
  }

  function startHealth() {
    if (timer) return;
    timer = setInterval(() => {
      check().catch(() => {});
      watch().catch(() => {});
    }, healthMs);
    timer.unref?.();
  }

  function stopHealth() {
    clearInterval(timer);
    timer = null;
  }

  function closeNow() {
    confirmations.cancelAll();
    closeServer().catch(() => {});
    return enqueue(close);
  }

  return {
    getState,
    check,
    watch,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    init() {
      wanted = settings.get().desiredOn;
      startHealth();
      return enqueue(async () => {
        try {
          await tailscale.disable(settings.get().funnelPort);
        } catch (problem) {
          set('close_failed', problem.message);
          noteProblem(problem.message);
        }
        await open();
      });
    },
    turnOn() {
      remember(true);
      startHealth();
      return enqueue(open);
    },
    turnOff() {
      remember(false);
      return closeNow();
    },
    /** The user quits: close access and stay Off. */
    shutdown() {
      remember(false);
      stopHealth();
      return closeNow();
    },
    /** Windows is signing out or restarting: close access, keep the choice for next time. */
    suspend() {
      wanted = false;
      stopHealth();
      return closeNow();
    },
    applySettings() {
      if (state !== 'on') return;
      if (settings.get().keepAwake) power.block();
      else power.unblock();
    },
  };
}
