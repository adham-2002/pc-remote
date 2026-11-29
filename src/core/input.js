import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { ToolError } from './errors.js';
import { SYSTEM } from './shells.js';

// Sends mouse and keyboard input through Windows. Actions arrive as base64 JSON on stdin.
const HELPER = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PCRemoteInput {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public int mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  static void Send(INPUT input) {
    if (SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT))) != 1)
      throw new Exception("Windows refused the input. Is the PC locked?");
  }
  public static void Mouse(uint flags, int data) {
    INPUT input = new INPUT(); input.type = 0; input.u.mi.dwFlags = flags; input.u.mi.mouseData = data; Send(input);
  }
  public static void Key(ushort vk, ushort scan, uint flags) {
    INPUT input = new INPUT(); input.type = 1; input.u.ki.wVk = vk; input.u.ki.wScan = scan; input.u.ki.dwFlags = flags; Send(input);
  }
  // Typed in groups: a pause after every letter made long texts run out of time.
  public static void Type(string text) {
    for (int start = 0, count = 0; start < text.Length; start += count) {
      count = Math.Min(50, text.Length - start);
      if (count > 1 && Char.IsHighSurrogate(text[start + count - 1])) count--;
      INPUT[] inputs = new INPUT[count * 2];
      for (int i = 0; i < inputs.Length; i++) {
        char letter = text[start + i / 2];
        uint up = (uint)(i % 2) * 2;
        inputs[i].type = 1;
        if (letter == '\\n') { inputs[i].u.ki.wVk = 13; inputs[i].u.ki.dwFlags = up; }
        else { inputs[i].u.ki.wScan = letter; inputs[i].u.ki.dwFlags = 4 | up; }
      }
      uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (sent != inputs.Length)
        throw new Exception("Windows stopped the typing after " + (start + sent / 2) + " of " + text.Length
          + " characters. Is the PC locked? Do not type the whole text again.");
      System.Threading.Thread.Sleep(10);
    }
  }
}
'@
[void][PCRemoteInput]::SetProcessDPIAware()
$width = [PCRemoteInput]::GetSystemMetrics(0)
$height = [PCRemoteInput]::GetSystemMetrics(1)
try {
  $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
  foreach ($action in ($json | ConvertFrom-Json)) {
    switch ($action.do) {
      'move' {
        if ($action.x -ge $width -or $action.y -ge $height) { throw "The point is outside the screen ($width x $height)." }
        if (-not [PCRemoteInput]::SetCursorPos($action.x, $action.y)) { throw 'Windows refused to move the mouse. Is the PC locked?' }
      }
      'mouse' { [PCRemoteInput]::Mouse($action.flags, [int]$action.data) }
      'key' { [PCRemoteInput]::Key($action.vk, 0, $action.flags) }
      'text' { [PCRemoteInput]::Type($action.text.Replace("\`r", '')) }
      'sleep' { Start-Sleep -Milliseconds $action.ms }
    }
    Start-Sleep -Milliseconds 20
  }
  "$width $height"
} catch {
  [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
  exit 1
}
`;

/**
 * Returns send(actions) => { width, height } of the main screen.
 * Tests pass `adjust` to swap the real keyboard for a fake one.
 */
export function createInputRunner({ tempDir, adjust = (script) => script, timeoutMs = 60_000 }) {
  const file = path.join(tempDir, 'pcremote-input.ps1');
  let queue = Promise.resolve();

  const run = (actions) => new Promise((resolve, reject) => {
    writeFileSync(file, adjust(HELPER), 'utf8');
    const child = execFile(
      SYSTEM.powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      // The helper is compiled in a temporary folder; keep that one protected too.
      { windowsHide: true, timeout: timeoutMs, env: { ...process.env, TEMP: tempDir, TMP: tempDir } },
      (error, stdout, stderr) => {
        if (error) return reject(new ToolError('failed', String(stderr).trim() || error.message));
        const [width, height] = stdout.trim().split(' ').map(Number);
        return resolve({ width, height });
      },
    );
    child.stdin.on('error', () => {});
    child.stdin.end(Buffer.from(JSON.stringify(actions), 'utf8').toString('base64'));
  });

  // One at a time, so two requests never mix their key presses.
  return (actions) => {
    const result = queue.then(() => run(actions));
    queue = result.catch(() => {});
    return result;
  };
}
