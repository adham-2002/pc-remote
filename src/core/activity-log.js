import { appendFile, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';

const MAX_TEXT = 500;
const KEEP_DAYS = 90;
const DOWNLOAD_TOKEN = /\/d\/[A-Za-z0-9_-]{43}/g;
const FILE_PATTERN = /^activity-(\d{4}-\d{2}-\d{2})\.jsonl$/;

export function createActivityLog({ dir, getSecrets = () => [], now = () => new Date() }) {
  let queue = Promise.resolve();
  let prunedDay = null;

  // Secrets are removed before cutting, so a cut can never leave half a key behind.
  function clean(value, secrets) {
    if (typeof value === 'string') {
      let text = value;
      for (const secret of secrets) text = text.replaceAll(secret, '[hidden]');
      text = text.replace(DOWNLOAD_TOKEN, '/d/[link]');
      return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
    }
    if (Array.isArray(value)) return value.map((item) => clean(item, secrets));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [clean(k, secrets), clean(v, secrets)]),
      );
    }
    return value;
  }

  async function logFiles() {
    const names = await readdir(dir);
    return names.filter((name) => FILE_PATTERN.test(name)).sort();
  }

  async function prune(today) {
    const oldest = new Date(Date.parse(today) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const name of await logFiles()) {
      if (FILE_PATTERN.exec(name)[1] < oldest) await unlink(path.join(dir, name)).catch(() => {});
    }
  }

  async function write(entry) {
    const time = now().toISOString();
    const day = time.slice(0, 10);
    const line = JSON.stringify({ time, ...clean(entry, getSecrets().filter(Boolean)) });
    await mkdir(dir, { recursive: true });
    await appendFile(path.join(dir, `activity-${day}.jsonl`), `${line}\n`, 'utf8');
    if (prunedDay !== day) {
      prunedDay = day;
      await prune(day).catch(() => {});
    }
  }

  return {
    record(entry) {
      const result = queue.then(() => write(entry));
      queue = result.catch(() => {});
      return result;
    },

    async recent({ limit = 200, search } = {}) {
      await queue;
      const needle = search?.toLowerCase();
      const matches = (e) => !needle
        || [e.tool, JSON.stringify(e.args ?? ''), String(e.detail ?? '')]
          .some((text) => String(text).toLowerCase().includes(needle));
      const found = [];
      let names;
      try {
        names = await logFiles();
      } catch (error) {
        if (error.code === 'ENOENT') return found;
        throw error;
      }
      for (const name of names.reverse()) {
        const lines = (await readFile(path.join(dir, name), 'utf8')).split('\n').reverse();
        for (const line of lines) {
          let entry;
          try {
            entry = JSON.parse(line);
          } catch {
            continue;
          }
          if (matches(entry)) found.push(entry);
          if (found.length >= limit) return found;
        }
      }
      return found;
    },
  };
}
