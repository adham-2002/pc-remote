import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ToolError } from './errors.js';

// Older versions ignore "onFailure": a delete would run if the app could not be asked.
export const MIN_CLAUDE = [2, 1, 295];

async function askVersion(file) {
  const { stdout } = await promisify(execFile)(file, ['--version'], { windowsHide: true, timeout: 30_000 });
  return stdout;
}

function newEnough(text) {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!found) return false;
  for (let i = 0; i < 3; i++) {
    const part = Number(found[i + 1]);
    if (part !== MIN_CLAUDE[i]) return part > MIN_CLAUDE[i];
  }
  return true;
}

/** Full path of a usable claude.exe, or a ToolError saying what to do. */
export async function findClaude({
  home = os.homedir(), searchPath = process.env.PATH ?? '', exists = existsSync, readVersion = askVersion,
} = {}) {
  const places = [
    path.join(home, '.local', 'bin'),
    ...searchPath.split(';').filter((dir) => /^[a-zA-Z]:\\/.test(dir)),
  ];
  const file = places.map((dir) => path.join(dir, 'claude.exe')).find((candidate) => exists(candidate));
  if (!file) {
    throw new ToolError('failed', 'Claude Code was not found on the PC. Install it, then try again.');
  }
  const version = await readVersion(file).catch(() => '');
  if (!newEnough(version)) {
    throw new ToolError('failed', `Claude Code ${MIN_CLAUDE.join('.')} or later is needed. Update it, then try again.`);
  }
  return file;
}
