import { execFile } from 'node:child_process';
import { SYSTEM } from '../core/shells.js';

const TASKS = ['PC Remote', 'PC Remote Watchdog'];

// PowerShell treats curly quotes like straight ones, so all of them are doubled.
const quoted = (text) => `'${text.replace(/['‘’‚‛]/g, '$&$&')}'`;

/** PowerShell that creates or removes the start-at-sign-in and restart tasks. */
export function taskScript({ exePath, enabled }) {
  const [start, watchdog] = TASKS.map(quoted);
  if (!enabled) {
    return `$ErrorActionPreference = 'Stop'
foreach ($name in ${start}, ${watchdog}) {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
  }
}`;
  }
  return `$ErrorActionPreference = 'Stop'
$exe = ${quoted(exePath)}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -Priority 4
$atSignIn = New-ScheduledTaskTrigger -AtLogOn -User $user
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName ${start} -Action (New-ScheduledTaskAction -Execute $exe -Argument '--autostart') -Trigger $atSignIn -Principal $principal -Settings $settings -Force | Out-Null
Register-ScheduledTask -TaskName ${watchdog} -Action (New-ScheduledTaskAction -Execute $exe -Argument '--watchdog') -Trigger $everyMinute -Principal $principal -Settings $settings -Force | Out-Null`;
}

export function applyTasks(options) {
  const encoded = Buffer.from(taskScript(options), 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      SYSTEM.powershell,
      ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 60_000 },
      (error, _stdout, stderr) => (error ? reject(new Error(String(stderr).trim() || error.message)) : resolve()),
    );
  });
}
