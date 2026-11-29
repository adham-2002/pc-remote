import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { taskScript } from '../src/app/autostart.js';
import { SYSTEM } from '../src/core/shells.js';

const exePath = "C:\\Program Files\\PC Remote's ’App\\PC Remote.exe";

// Replaces the cmdlets that would change Windows; everything else runs for real.
const STUBS = `
$ErrorActionPreference = 'Stop'
# Loaded first, or loading it later would replace the stand-ins with the real commands.
Import-Module ScheduledTasks
function Register-ScheduledTask {
  param($TaskName, $Action, $Trigger, $Principal, $Settings, [switch]$Force)
  [pscustomobject]@{
    name = $TaskName; exe = $Action.Execute; args = $Action.Arguments; trigger = $Trigger.CimClass.CimClassName
    every = $Trigger.Repetition.Interval; level = [string]$Principal.RunLevel; user = $Principal.UserId
    limit = $Settings.ExecutionTimeLimit; battery = $Settings.DisallowStartIfOnBatteries
    stopOnBattery = $Settings.StopIfGoingOnBatteries
  } | ConvertTo-Json -Compress | ForEach-Object { [Console]::Out.WriteLine($_) }
}
function Get-ScheduledTask { param($TaskName, $ErrorAction) $TaskName }
function Unregister-ScheduledTask { param($TaskName, $Confirm) [Console]::Out.WriteLine("removed $TaskName") }
`;

function run(script) {
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${STUBS}\n${script}`, 'utf16le').toString('base64');
  return execFileSync(SYSTEM.powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    .trim().split(/\r?\n/);
}

test('both tasks run elevated for this user, without a time limit, also on battery', () => {
  const tasks = run(taskScript({ exePath, enabled: true })).map((line) => JSON.parse(line));
  assert.deepEqual(tasks.map((t) => [t.name, t.args]), [['PC Remote', '--autostart'], ['PC Remote Watchdog', '--watchdog']]);
  for (const task of tasks) {
    assert.equal(task.exe, exePath);
    assert.equal(task.level, 'Highest');
    assert.ok(task.user);
    assert.equal(task.limit, 'PT0S');
    assert.equal(task.battery, false);
    assert.equal(task.stopOnBattery, false);
  }
  assert.equal(tasks[0].trigger, 'MSFT_TaskLogonTrigger');
  assert.equal(tasks[1].every, 'PT1M');
});

test('disabled removes both tasks and registers nothing', () => {
  assert.deepEqual(run(taskScript({ exePath, enabled: false })), ['removed PC Remote', 'removed PC Remote Watchdog']);
});
