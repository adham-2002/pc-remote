import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { ToolError } from './errors.js';
import { SYSTEM } from './shells.js';

const KEEP_FINISHED = 100;
const DRAIN_MS = 500;

/** Keeps the newest `limit` bytes of a stream. */
function tail(limit) {
  let chunks = [];
  let size = 0;
  let truncated = false;
  return {
    add(chunk) {
      chunks.push(chunk);
      size += chunk.length;
      while (size > limit) {
        truncated = true;
        const excess = size - limit;
        if (chunks[0].length <= excess) {
          size -= chunks.shift().length;
        } else {
          chunks[0] = chunks[0].subarray(excess);
          size -= excess;
        }
      }
    },
    text() {
      let bytes = Buffer.concat(chunks);
      chunks = [bytes];
      if (truncated) {
        let start = 0;
        while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
        bytes = bytes.subarray(start);
      }
      return bytes.toString('utf8');
    },
    get truncated() {
      return truncated;
    },
  };
}

function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Running and finished child processes. Jobs have no time limit. */
export function createJobs({ maxOutputBytes = 200_000 } = {}) {
  const jobs = new Map();

  const find = (id) => {
    const job = jobs.get(id);
    if (!job) throw new ToolError('not_found', `There is no job "${id}".`);
    return job;
  };

  const snapshot = (job) => ({
    job_id: job.id,
    label: job.label,
    status: job.status,
    exit_code: job.exitCode,
    stdout: job.stdout.text(),
    stderr: job.stderr.text(),
    truncated: job.stdout.truncated || job.stderr.truncated,
    started_at: job.startedAt,
    ended_at: job.endedAt,
    meta: job.meta,
  });

  function forgetOld() {
    const finished = [...jobs.values()].filter((job) => job.status !== 'running');
    for (const job of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) jobs.delete(job.id);
  }

  function start({ file, args, options = {}, cwd, label, input, meta, tempFile }) {
    if (cwd && !isDirectory(cwd)) {
      if (tempFile) rm(tempFile, { force: true }).catch(() => {});
      throw new ToolError('not_found', `Folder not found: ${cwd}`);
    }
    const env = { ...process.env, ...options.env };
    delete env.CLAUDECODE; // otherwise a started Claude thinks it is nested

    const job = {
      id: randomUUID().slice(0, 8),
      label: label ?? file,
      status: 'running',
      exitCode: null,
      stdout: tail(maxOutputBytes),
      stderr: tail(maxOutputBytes),
      startedAt: new Date().toISOString(),
      endedAt: null,
      meta,
      stopRequested: false,
    };
    const child = spawn(file, args, { windowsHide: true, ...options, cwd, env });
    job.child = child;
    jobs.set(job.id, job);

    job.done = new Promise((resolve) => {
      let drain;
      const finish = (code) => {
        if (job.status !== 'running') return;
        clearTimeout(drain);
        job.exitCode = code;
        job.endedAt = new Date().toISOString();
        if (job.stopRequested) job.status = 'stopped';
        else job.status = code === 0 ? 'done' : 'failed';
        child.stdout?.destroy();
        child.stderr?.destroy();
        if (tempFile) rm(tempFile, { force: true }).catch(() => {});
        forgetOld();
        resolve();
      };
      child.on('error', (error) => {
        job.stderr.add(Buffer.from(`${error.message}\n`));
        finish(null);
      });
      child.on('close', finish);
      // A program the command left running can hold the output open for hours.
      child.on('exit', (code) => { drain = setTimeout(finish, DRAIN_MS, code); });
    });

    child.stdout?.on('data', (chunk) => job.stdout.add(chunk));
    child.stderr?.on('data', (chunk) => job.stderr.add(chunk));
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? ''); // a command asking for input gets end-of-input

    return snapshot(job);
  }

  async function stop(id) {
    const job = find(id);
    if (job.status === 'running') {
      job.stopRequested = true;
      const killer = spawn(SYSTEM.taskkill, ['/PID', String(job.child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => job.child.kill());
      const fallback = setTimeout(() => job.child.kill(), 5000);
      await job.done;
      clearTimeout(fallback);
    }
    return snapshot(job);
  }

  return {
    start,
    stop,
    get: (id) => snapshot(find(id)),
    list: () => [...jobs.values()].map(snapshot),
    async wait(id, ms) {
      const job = find(id);
      if (ms === undefined) {
        await job.done;
      } else {
        let timer;
        await Promise.race([job.done, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
        clearTimeout(timer);
      }
      return snapshot(job);
    },
    async stopAll() {
      await Promise.all([...jobs.values()].filter((job) => job.status === 'running').map((job) => stop(job.id)));
    },
  };
}
