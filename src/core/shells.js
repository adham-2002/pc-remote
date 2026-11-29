import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// System programs are always named by full path: a program found through PATH
// could be replaced by anyone, and the app runs as administrator.
const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
export const SYSTEM = {
  powershell: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  cmd: path.join(systemRoot, 'System32', 'cmd.exe'),
  taskkill: path.join(systemRoot, 'System32', 'taskkill.exe'),
  bash: path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
};

const LONG_COMMAND = 30_000; // Windows allows 32767 characters on a command line
const LONG_CMD = 8_000; // cmd.exe allows 8191

const POWERSHELL_SETUP = [
  "$ProgressPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  '$OutputEncoding = [Console]::OutputEncoding',
].join('\n');

// Without this, a failing program would be reported as exit code 1.
const POWERSHELL_EXIT = 'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }';

function script(tempDir, extension, content) {
  const file = path.join(tempDir, `pcremote-${randomUUID()}${extension}`);
  writeFileSync(file, content, 'utf8');
  return file;
}

/**
 * How to start `command` in the given shell.
 * Returns { file, args, options, tempFile? }; the caller removes tempFile.
 */
export function shellCommand(shell, command, { tempDir = os.tmpdir() } = {}) {
  if (shell === 'powershell') {
    // Always a script file: with -EncodedCommand, errors come back as XML.
    // The byte order mark makes Windows PowerShell read the file as UTF-8.
    const tempFile = script(tempDir, '.ps1', `\uFEFF${POWERSHELL_SETUP}\n${command}\n${POWERSHELL_EXIT}`);
    return {
      file: SYSTEM.powershell,
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tempFile],
      options: {},
      tempFile,
    };
  }

  if (shell === 'cmd') {
    const options = { windowsVerbatimArguments: true };
    if (command.length <= LONG_CMD && !/[\r\n]/.test(command)) {
      // cmd notices a new code page only in a cmd started after chcp. The command
      // travels in a variable so the outer cmd never parses it.
      return {
        file: SYSTEM.cmd,
        args: ['/d', '/v:on', '/s', '/c', `"chcp 65001>nul & "${SYSTEM.cmd}" /d /s /c "!PCREMOTE_COMMAND!""`],
        options: { ...options, env: { PCREMOTE_COMMAND: command } },
      };
    }
    const lines = command.split(/\r?\n/).join('\r\n');
    const tempFile = script(tempDir, '.cmd', `@echo off\r\nchcp 65001>nul\r\n${lines}\r\n`);
    return { file: SYSTEM.cmd, args: ['/d', '/s', '/c', `""${tempFile}""`], options, tempFile };
  }

  if (shell === 'bash') {
    if (command.length <= LONG_COMMAND) return { file: SYSTEM.bash, args: ['-c', command], options: {} };
    const tempFile = script(tempDir, '.sh', command);
    return { file: SYSTEM.bash, args: [tempFile], options: {}, tempFile };
  }

  throw new Error(`Unknown shell: ${shell}`);
}
