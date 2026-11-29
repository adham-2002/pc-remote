import { randomUUID } from 'node:crypto';
import { ToolError } from './errors.js';

const KEEP_FINISHED = 100;
const OPEN = new Set(['waiting', 'running']);

/**
 * Actions that wait for the user to click Allow on the PC. Nothing here has a
 * timer: a request waits until it is allowed, denied or cancelled.
 */
export function createConfirmations({ log, onChange = () => {} }) {
  const items = new Map();

  const view = ({ key, execute, executing, ...shown }) => ({ ...shown });

  const find = (id) => {
    const item = items.get(id);
    if (!item) throw new ToolError('not_found', `There is no confirmation "${id}".`);
    return item;
  };

  const entry = (item, source, outcome, detail) => ({
    source,
    tool: 'delete_confirmation',
    args: { confirmation_id: item.confirmation_id, summary: item.summary, details: item.details },
    outcome,
    detail,
  });
  const note = (...args) => log.record(entry(...args)).catch(() => {});

  function forgetOld() {
    const finished = [...items.values()].filter((item) => !OPEN.has(item.status));
    for (const item of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) {
      items.delete(item.confirmation_id);
    }
  }

  function close(item, status, source, detail) {
    item.status = status;
    note(item, source, 'rejected', detail);
    forgetOld();
    onChange();
  }

  return {
    request({ key, summary, details, source, execute }) {
      const same = [...items.values()].find((item) => item.key === key && OPEN.has(item.status));
      if (same) return view(same);
      const item = {
        confirmation_id: randomUUID().slice(0, 8),
        status: 'waiting',
        summary,
        details,
        source,
        result: null,
        requested_at: new Date().toISOString(),
        key,
        execute,
        executing: false,
      };
      items.set(item.confirmation_id, item);
      note(item, source, 'started', 'waiting for confirmation on the PC');
      onChange();
      return view(item);
    },

    async allow(id, { source = 'app', detail = 'allowed on the PC' } = {}) {
      const item = find(id);
      if (item.status !== 'waiting') return;
      item.status = 'running';
      onChange();
      try {
        await log.record(entry(item, source, 'started', detail));
        if (item.status !== 'running') return; // access was turned off meanwhile
        item.executing = true;
        const result = await item.execute();
        item.result = result ?? null;
        item.status = ['failed', 'stopped'].includes(result?.status) ? 'failed' : 'done';
        await note(item, 'app', item.status === 'done' ? 'ok' : 'error', `allowed action ${item.status}`);
      } catch (error) {
        if (item.status !== 'running') return;
        item.status = 'failed';
        item.result = { error: error.message };
        await note(item, 'app', 'error', error.message);
      }
      forgetOld();
      onChange();
    },

    deny(id, { source = 'app', detail = 'denied on the PC' } = {}) {
      const item = find(id);
      if (item.status === 'waiting') close(item, 'denied', source, detail);
    },

    cancelAll() {
      for (const item of items.values()) {
        if (item.status === 'waiting' || (item.status === 'running' && !item.executing)) {
          close(item, 'cancelled', 'app', 'cancelled: access was turned off');
        }
      }
    },

    get: (id) => view(find(id)),
    listPending: () => [...items.values()].filter((item) => item.status === 'waiting').map(view),
  };
}
