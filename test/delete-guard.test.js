import test from 'node:test';
import assert from 'node:assert/strict';
import { findDeletion } from '../src/core/delete-guard.js';

const deletes = [
  'del a.txt', 'ERASE a', 'rd /s /q x', 'rmdir x', 'rm -rf x', 'Remove-Item x', 'ri x',
  'dir & del a', 'cd x && rm y', 'ls | Remove-Item', 'cmd /c del a', 'powershell -Command "rm x"',
  'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'a\nrm b',
  'rd/s/q x', 'if exist "a b.txt" del "a b.txt"', 'for %i in (*.tmp) do del %i', '@del a',
  'find . -name x | xargs rm', "bash -c 'rm x'", 'Microsoft.PowerShell.Management\\Remove-Item x',
  'del.exe a', '& "Remove-Item" x',
  '$null = Remove-Item C:/x', '$r=rm x', '$null = & "Remove-Item" x',
  'Remove-Item`\n  C:/x', 'rm`\r\n x',
];

const harmless = [
  'echo delete', 'dir C:\\rm', 'git status', 'Get-Content del.txt', 'npm run build',
  'Get-Command rmdir-helper', 'delta --version', 'echo model', '.\\del.txt', 'Get-ChildItem C:\\temp\\erase',
  '$x = "rm"', "$mode = 'del'", '$model = Get-Item x', 'git log --format=rm',
];

for (const command of deletes) {
  test(`asks first: ${JSON.stringify(command)}`, () => assert.ok(findDeletion(command)));
}
for (const command of harmless) {
  test(`runs freely: ${JSON.stringify(command)}`, () => assert.equal(findDeletion(command), null));
}
