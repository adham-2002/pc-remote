import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createJobs } from '../src/core/jobs.js';
import { createRegistry } from '../src/core/registry.js';
import { commandTools } from '../src/core/tools/command.js';
import { fakeLog, tempDir, until } from './helpers.js';

async function setup(t, { waitMs = 20_000, maxOutputBytes } = {}) {
  const dir = await tempDir(t);
  const scripts = path.join(dir, 'scripts');
  await mkdir(scripts);
  const jobs = createJobs({ maxOutputBytes });
  t.after(() => jobs.stopAll());
  const tools = commandTools({ jobs, getDefaultShell: () => 'powershell', waitMs, tempDir: scripts });
  const registry = createRegistry(tools, { log: fakeLog() });
  const call = (name, args) => registry.call(name, args, 'api');
  const run = async (command, extra = {}) => {
    const result = await call('run_command', { command, cwd: dir, ...extra });
    assert.ok(result.ok, JSON.stringify(result));
    return result.data;
  };
  return { dir, scripts, jobs, call, run };
}

test('powershell and cmd return stdout and exit_code; "exit 3" gives 3 and status failed', async (t) => {
  const { run } = await setup(t);
  for (const shell of ['powershell', 'cmd']) {
    const ok = await run('echo hello', { shell });
    assert.equal(ok.status, 'done', ok.stderr);
    assert.equal(ok.exit_code, 0);
    assert.equal(ok.stdout.trim(), 'hello');
    const bad = await run('exit 3', { shell });
    assert.equal(bad.status, 'failed');
    assert.equal(bad.exit_code, 3);
  }
});

test('a failing program in powershell keeps its exit code', async (t) => {
  const { run } = await setup(t);
  assert.equal((await run('cmd /c exit 5')).exit_code, 5);
});

test('powershell errors arrive as readable text', async (t) => {
  const { run } = await setup(t);
  const result = await run("Write-Error 'boom'");
  assert.equal(result.status, 'failed');
  assert.match(result.stderr, /boom/);
  assert.doesNotMatch(result.stderr, /CLIXML/);
});

test('cwd is honoured; missing cwd -> not_found', async (t) => {
  const { run, call, dir } = await setup(t);
  assert.equal((await run('(Get-Location).Path')).stdout.trim(), dir);
  const result = await call('run_command', { command: 'echo x', cwd: path.join(dir, 'missing') });
  assert.equal(result.error.code, 'not_found');
});

test('Arabic text and an Arabic folder name come back unchanged in both shells', async (t) => {
  const { run, dir } = await setup(t);
  const folder = path.join(dir, 'ملف تجربة');
  await mkdir(folder);
  await writeFile(path.join(folder, 'تقرير.txt'), 'x');
  for (const [shell, list] of [['powershell', 'Get-ChildItem -Name'], ['cmd', 'dir /b']]) {
    const said = await run('echo مرحبا', { shell, cwd: folder });
    assert.equal(said.stdout.trim(), 'مرحبا', `${shell}: ${said.stderr}`);
    const listed = await run(list, { shell, cwd: folder });
    assert.equal(listed.stdout.trim(), 'تقرير.txt', `${shell}: ${listed.stderr}`);
  }
});

test('Read-Host and cmd pause finish instead of hanging', async (t) => {
  const { run } = await setup(t);
  assert.notEqual((await run('Read-Host "name"')).status, 'running');
  assert.notEqual((await run('pause', { shell: 'cmd' })).status, 'running');
  assert.notEqual((await run('set /p answer=name? ', { shell: 'cmd' })).status, 'running');
});

test('a program left running by a command does not keep the job running', async (t) => {
  const { run } = await setup(t, { waitMs: 8000 });
  // Run outside the test folder: the program left behind keeps its folder open.
  const result = await run('start /b ping -n 12 127.0.0.1', { shell: 'cmd', cwd: os.tmpdir() });
  assert.equal(result.status, 'done', result.stderr);
});

test('a powershell throw is reported as failed', async (t) => {
  const { run } = await setup(t);
  const result = await run("throw 'stop here'");
  assert.equal(result.status, 'failed');
  assert.match(result.stderr, /stop here/);
});

test('cmd keeps quotes, pipes, ampersands and variables', async (t) => {
  const { run } = await setup(t);
  const result = await run('set X=1& echo "a & b" | findstr "b" & echo %OS% !x!', { shell: 'cmd' });
  assert.deepEqual(result.stdout.trim().split(/\r?\n/).map((line) => line.trim()), ['"a & b"', 'Windows_NT !x!']);
});

test('5 MB of output keeps the newest 200_000 bytes and truncated is true', async (t) => {
  const { run } = await setup(t);
  const result = await run("$line = 'x' * 1000; 1..5000 | ForEach-Object { $line }; 'THE END'");
  assert.equal(result.truncated, true);
  assert.ok(Buffer.byteLength(result.stdout) <= 200_000);
  assert.match(result.stdout.trimEnd(), /THE END$/);
});

test('cut output never starts in the middle of a letter', async (t) => {
  const { run } = await setup(t, { maxOutputBytes: 101 });
  const result = await run("'م' * 500");
  assert.equal(result.truncated, true);
  assert.ok(!result.stdout.includes('�'));
});

test('a command longer than waitMs returns status running; job_status later shows done', async (t) => {
  const { run, call } = await setup(t, { waitMs: 100 });
  const first = await run("Start-Sleep -Seconds 2; 'late'");
  assert.equal(first.status, 'running');
  assert.match(first.message, /job_status/);
  const done = await until(async () => {
    const status = (await call('job_status', { job_id: first.job_id })).data;
    return status.status === 'done' && status;
  });
  assert.equal(done.stdout.trim(), 'late');
  assert.equal((await call('job_status', { job_id: 'nope' })).error.code, 'not_found');
});

test('job_stop kills the whole process tree', async (t) => {
  const { run, call } = await setup(t, { waitMs: 100 });
  const job = await run(
    "$p = Start-Process ping.exe -ArgumentList '-n','60','127.0.0.1' -PassThru -WindowStyle Hidden; $p.Id; Start-Sleep 60",
  );
  const pid = await until(async () => Number((await call('job_status', { job_id: job.job_id })).data.stdout.trim()));
  const stopped = (await call('job_stop', { job_id: job.job_id })).data;
  assert.equal(stopped.status, 'stopped');
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
});

test('a command of 40_000 characters runs and leaves no script behind', async (t) => {
  const { run, scripts } = await setup(t);
  const long = await run(`$s = '${'a'.repeat(40_000)}'; $s.Length`);
  assert.equal(long.stdout.trim(), '40000', long.stderr);
  const lines = `${'rem filler line\r\n'.repeat(2500)}echo finished`;
  const viaCmd = await run(lines, { shell: 'cmd' });
  assert.equal(viaCmd.stdout.trim(), 'finished', viaCmd.stderr);
  await until(async () => (await readdir(scripts)).length === 0);
});

test('a short multi-line cmd command runs every line', async (t) => {
  const { run } = await setup(t);
  const result = await run('echo one\necho two', { shell: 'cmd' });
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ['one', 'two']);
});
