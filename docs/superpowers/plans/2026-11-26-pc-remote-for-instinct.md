# PC Remote for Instinct Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Windows desktop app that lets Instinct control this PC (commands, files, Claude Code) over a keyed public address, with an on/off switch, activity log and desktop delete confirmation.

**Architecture:** A plain Node core (`src/core`) holds the tools and takes anything Windows- or Electron-specific as an injected dependency. A thin HTTP layer (`src/server`) offers the same tools as MCP and as a web API on 127.0.0.1, published by Tailscale Funnel. Electron (`src/app`) wires them together and provides the UI.

**Tech Stack:** Node.js ESM (no TypeScript, no build step), `node --test`, `@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `electron@45.5.0`, `electron-builder@26.18.0`.

**Spec:** `docs/superpowers/specs/2026-11-26-pc-remote-for-instinct-design.md`

## Global Constraints

- Windows 11. Repo root: `C:\Users\TAMER\Desktop\Desktop remote` (always quote it; it contains a space).
- Server listens on `127.0.0.1` only, on a free port chosen by the OS. Funnel uses HTTPS port `443`.
- Every route needs the key (`Authorization: Bearer <key>`), local callers included. Only exception: `/d/<token>/<name>`. `/hook/delete` uses its own per-run token.
- Key: 32 random bytes, base64url. Never in a URL, never in a log.
- Every request is logged before it runs. If the log cannot be written, the action is refused.
- No time limit on commands, jobs, Claude sessions or pending confirmations.
- Download links: one file, 10 minutes.
- Nothing is deleted by a guarded path until the user clicks Allow in the app.
- No route over the network can allow a confirmation, read the key, or change settings.
- Claude Code: version 2.1.295 or later; default permission mode `auto`; `bypassPermissions` only through the settings switch with a warning.
- Installed app: program in `C:\Program Files\PC Remote`, data in `C:\ProgramData\PCRemote` (Administrators and SYSTEM only).
- System executables are called by absolute path (PowerShell, cmd, taskkill, Tailscale).
- App starts Off after install, then remembers the last choice.

## Review Focus

1. Arabic or other non-ASCII file names and command output: arrive unchanged (Tasks 3, 5).
2. A command that waits for keyboard input: gets end-of-input and finishes instead of hanging forever (Task 3).
3. A command with enormous output: memory stays bounded, newest output kept, `truncated: true` (Task 3).
4. Instinct retries the same delete: one pending confirmation, not a stack of popups (Task 4).
5. Funnel port 443 already used by another service on this PC: refuse and say so, never overwrite it (Task 8).

## File Structure

```
spike/server.mjs                  throwaway connection test (Task 1)
src/core/errors.js                ToolError
src/core/auth.js                  key creation and checking
src/core/activity-log.js          JSONL log with redaction
src/core/registry.js              validate, log, run a tool
src/core/jobs.js                  child processes, output buffers
src/core/shells.js                command line for powershell | cmd | bash
src/core/delete-guard.js          spot delete commands
src/core/confirmations.js         pending desktop approvals
src/core/downloads.js             temporary links
src/core/tools/{command,files,claude,system}.js
src/core/tailscale.js             Funnel on/off/status
src/core/settings.js              settings file
src/core/controller.js            On/Off state machine
src/core/instructions.js          text pasted into Instinct, MCP settings
src/server/{http,web-api,mcp}.js
src/app/{main,preload.cjs,secrets,screenshot,autostart}.js
src/app/renderer/{index.html,main.js,confirm.html,confirm.js,style.css}
build/installer.nsh
test/*.test.js
```

---

### Task 1: Connection test (decision gate)

**Files:**
- Create: `package.json` (`"type": "module"`, `"test": "node --test"`, pinned dependencies above), `.gitignore` (`node_modules/`, `dist/`, `.dev-data/`), `spike/server.mjs`, `docs/superpowers/spike-results.md`

**Interfaces:** Produces the results file. Later tasks read `COMMAND_WAIT_MS` and `MAX_TRANSFER_BYTES` from it.

- [ ] **Step 1:** `git init`, write `package.json` and `.gitignore`, `npm install`.
- [ ] **Step 2: Write `spike/server.mjs`.** Node http server on `127.0.0.1:8787`; random key printed to the console only. MCP at `/mcp` (stateless `StreamableHTTPServerTransport`, `sessionIdGenerator: undefined`, `enableJsonResponse: true`) and web API `POST /api/<tool>` plus `GET /api/help`. Tools: `ping()` returns `{word, time}`; `wait({seconds})`; `test_file()` returns a download link to a generated text file; `test_image()` returns a generated PNG. Wrong or missing key gives 401. Print one line per request: method, path, user agent, whether a Bearer header was present and correct (never its value). No other file or command access.
- [ ] **Step 3: Verify locally.** `curl.exe -s -o NUL -w "%{http_code}" -X POST http://127.0.0.1:8787/api/ping` prints `401`; with the key header the body contains `word`.
- [ ] **Step 4 (user): Set up Tailscale.** Install it (`winget install --id Tailscale.Tailscale`), sign in, then run `& "C:\Program Files\Tailscale\tailscale.exe" funnel --bg --https=443 http://127.0.0.1:8787` and follow the link it prints to enable HTTPS and Funnel. In the admin console, disable key expiry for this PC.
- [ ] **Step 5 (user): Test from Instinct.** (a) Look for an MCP/custom connection setting and add `https://<pc>.<tailnet>.ts.net/mcp` with the Bearer key; ask Instinct to ping. (b) Separately, send it the `/api/help` address and key and ask it to ping. (c) Ask it to `wait` 30, 60, 120 and 300 seconds. (d) Ask it to send you the test file and the test image on WhatsApp.
- [ ] **Step 6: Close access.** `... funnel --https=443 off`, stop the server; the public address must no longer answer.
- [ ] **Step 7: Record** in `spike-results.md`: working route(s); Bearer header yes/no; longest successful wait; file and image delivery yes/no; `COMMAND_WAIT_MS` = half the longest successful wait, at most 20000; `MAX_TRANSFER_BYTES` (default 25 MB).
- [ ] **Step 8: Gate.** If neither route works, **stop** and report to the user. If the user's results contradict the spec (for example no file delivery), raise it before continuing.
- [ ] **Step 9: Commit** `chore: add connection test and results`.

---

### Task 2: Key and activity log

**Files:** Create `src/core/errors.js`, `src/core/auth.js`, `src/core/activity-log.js`; Test `test/auth.test.js`, `test/activity-log.test.js`

**Interfaces — Produces:**
- `class ToolError extends Error { constructor(code, message) }`; codes: `bad_args, unknown_tool, not_found, exists, refused, too_large, failed, log_unavailable`
- `generateKey(): string`
- `createAuth({ getKey, sleep }) => { check(authorizationHeader): Promise<boolean> }`: constant-time compare of SHA-256 digests; each consecutive failure waits `min(failures * 250, 5000)` ms; correct key is never delayed.
- `createActivityLog({ dir, getSecrets, now }) => { record(entry): Promise<void>, recent({ limit = 200, search }): Promise<Entry[]> }`, `Entry = { time, source: 'mcp'|'api'|'hook'|'app'|'download', tool, args, outcome: 'started'|'ok'|'error'|'rejected', detail }`. One JSONL file per day, keep 90 days, strings cut to 500 characters, every secret from `getSecrets()` replaced by `[hidden]`.

- [ ] **Step 1: Write failing tests**

```js
// auth
test('generateKey is 43 base64url chars and unique')
test('accepts "Bearer <key>"; rejects missing, empty, wrong, and key without Bearer')
test('delays failures 250, 500 ms and caps at 5000; success is not delayed')
test('a new key from getKey applies at once and the old one fails')
// activity-log
test('record then recent returns newest first')
test('the key never appears on disk, even inside args and detail')
test('long content is cut to 500 chars')
test('record rejects when the directory cannot be written')
test('search matches tool, args and detail')
```

- [ ] **Step 2:** `npm test` fails (modules missing).
- [ ] **Step 3:** Implement the three modules.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Commit** `feat: add key check and activity log`.

---

### Task 3: Tool registry, jobs and commands

**Files:** Create `src/core/registry.js`, `src/core/jobs.js`, `src/core/shells.js`, `src/core/tools/command.js`; Test `test/registry.test.js`, `test/command.test.js`

**Interfaces — Consumes:** `ToolError`, activity log.
**Produces:**
- `ToolDef = { name, description, input: ZodRawShape, run(args, ctx): Promise<object> }`, `ctx = { source }`
- `createRegistry(toolDefs, { log }) => { list(): ToolDef[], call(name, args, source): Promise<{ok:true,data}|{ok:false,error:{code,message}}> }`
- `shellCommand(shell: 'powershell'|'cmd'|'bash', command: string): { file, args, options }`
- `createJobs({ maxOutputBytes = 200_000 }) => { start({ file, args, options, cwd, label, input, meta }): Snapshot, wait(id, ms): Promise<Snapshot>, get(id): Snapshot, list(): Snapshot[], stop(id): Promise<Snapshot>, stopAll(): Promise<void> }`
- `Snapshot = { job_id, label, status: 'running'|'done'|'failed'|'stopped', exit_code, stdout, stderr, truncated, started_at, ended_at, meta }`
- `commandTools({ jobs, getDefaultShell, waitMs }) => ToolDef[]`: `run_command {command, shell?, cwd?}`, `job_status {job_id}`, `job_stop {job_id}`

- [ ] **Step 1: Write failing tests** (real processes, temp folders)

```js
test('call logs "started" before run, then "ok" or "error"')
test('call does not run the tool when the first log write fails -> log_unavailable')
test('unknown tool and bad args are rejected and logged')
test('powershell and cmd return stdout and exit_code; "exit 3" gives 3 and status failed')
test('cwd is honoured; missing cwd -> not_found')
test('Arabic text and an Arabic folder name come back unchanged in both shells') // 'ملف تجربة'
test('Read-Host and cmd pause finish instead of hanging')
test('5 MB of output keeps the newest 200_000 bytes and truncated is true')
test('a command longer than waitMs returns status running; job_status later shows done')
test('job_stop kills the whole process tree')
test('a command of 40_000 characters runs')
```

- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3:** Implement. PowerShell: `-NoProfile -NonInteractive -EncodedCommand`, prefix UTF-8 output encoding and `$ProgressPreference='SilentlyContinue'`, propagate the exit code; use a temp `.ps1` (UTF-8 with BOM) when the encoded line would be too long. cmd: `/d /s /c "chcp 65001>nul & <command>"` with `windowsVerbatimArguments`, temp `.cmd` when too long. Always close stdin after writing `input`. Remove `CLAUDECODE` from the child environment. Stop with `taskkill /PID <pid> /T /F`. Keep the last 100 finished jobs. Never set a process timeout.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Commit** `feat: add tool registry, jobs and command tools`.

---

### Task 4: Delete guard and confirmations

**Files:** Create `src/core/delete-guard.js`, `src/core/confirmations.js`; Modify `src/core/tools/command.js`; Test `test/delete-guard.test.js`, `test/confirmations.test.js`

**Interfaces — Produces:**
- `findDeletion(command: string): string | null` (the matched verb)
- `createConfirmations({ log, onChange }) => { request({ key, summary, details, source, execute }): Pending, allow(id): Promise<void>, deny(id): void, get(id), listPending(), cancelAll() }`
- `Pending = { confirmation_id, status: 'waiting'|'running'|'done'|'failed'|'denied'|'cancelled', summary, details, source, result, requested_at }`
- Tool `confirmation_status {confirmation_id}`; `commandTools` now also takes `confirmations`.

- [ ] **Step 1: Write failing tests**

```js
test.each-style over: 'del a.txt', 'ERASE a', 'rd /s /q x', 'rmdir x', 'rm -rf x', 'Remove-Item x',
  'ri x', 'dir & del a', 'cd x && rm y', 'ls | Remove-Item', 'cmd /c del a', 'powershell -Command "rm x"',
  'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'a\nrm b'  -> matched
and: 'echo delete', 'dir C:\\rm', 'git status', 'Get-Content del.txt', 'npm run build' -> null
test('request does not execute; allow executes once; second allow does nothing')
test('deny and cancelAll never execute; allow after either does nothing')
test('same key while waiting returns the same confirmation_id')
test('no timer ever resolves a waiting confirmation')
test('request, allow, deny, cancel are logged; a failed log write blocks execute')
test('run_command with "Remove-Item f" returns status waiting and the file still exists; after allow it is gone')
```

(Write the table tests as a loop of `test()` calls.)

- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3:** Implement. Match verbs only in command position (start, after `; & | && || ( {`, newline, or the opening quote after `-c`, `/c`, `-Command`). A guarded `run_command` calls `confirmations.request` with `key` = shell + cwd + command, `details` = exactly that text, `execute` = start the job and wait for it to end; returns the Pending plus `message: 'Waiting for confirmation on the PC. Check with confirmation_status. Do not retry.'`
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Commit** `feat: require desktop confirmation for delete commands`.

---

### Task 5: Files, downloads and PC info

**Files:** Create `src/core/downloads.js`, `src/core/tools/files.js`, `src/core/tools/system.js`; Test `test/files.test.js`, `test/downloads.test.js`

**Interfaces — Produces:**
- `createDownloads({ ttlMs = 600_000, now }) => { create(path): { urlPath, expiresAt }, resolve(token): string | null, clear() }`; `urlPath = '/d/<32-byte base64url>/<encoded file name>'`
- `fileTools({ trash, confirmations, downloads, getPublicUrl, maxBytes }) => ToolDef[]`:
  `list_dir {path}`, `search_files {root, pattern, max_results=200}`, `read_file {path, offset=0, length<=200_000, encoding='utf8'|'base64'}`, `write_file {path, content, encoding, overwrite=false, append=false}`, `copy_path {from, to, overwrite=false}`, `move_path {from, to, overwrite=false}`, `delete_path {paths: string[], permanent=false}`, `send_file {path}` → `{url, expires_at}`, `receive_file {path, url, overwrite=false}` (downloads an https URL, at most `maxBytes`, never replaces on failure)
- `systemTools({ screenshot }) => ToolDef[]`: `screenshot {}` → `{image:{mimeType:'image/png',base64}}`, `pc_info {}` → `{name, os, memory, disks, processes}`
- `trash(path): Promise<void>` is injected (Electron `shell.trashItem` later).

- [ ] **Step 1: Write failing tests**

```js
test('write, read, list, search, copy, move round-trip with an Arabic file name')
test('relative paths are refused -> bad_args')
test('write, copy and move refuse an existing target unless overwrite is true')
test('overwrite never replaces a folder with content -> refused, folder intact')
test('delete_path waits; nothing changes before allow')
test('allow sends to trash; permanent removes; a trash failure deletes nothing and status is failed')
test('delete_path on a junction removes the link only, target files remain')
test('delete_path on a drive root is refused; a missing path -> not_found')
test('confirmation details list every full path and say permanent or Recycle Bin')
test('download resolves before 10 minutes, null after, null after clear, tokens differ')
test('send_file on a folder -> bad_args')
test('receive_file rejects http and oversize, leaving no partial file')
test('screenshot failure becomes a "failed" error; pc_info returns the host name')
```

- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3:** Implement. Resolve paths when requested; re-check with `lstat` at execute time and fail if a path changed type. `search_files` skips unreadable folders and never follows links.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Commit** `feat: add file, download and system tools`.

---

### Task 6: Claude Code tool and delete hook

**Files:** Create `src/core/tools/claude.js`; Modify `src/core/tools/command.js` (`job_status` uses `presentJob`); Test `test/claude.test.js`

**Interfaces — Produces:**
- `claudeTools({ jobs, claudePath, getMode, getHook, waitMs }) => ToolDef[]`: `claude_run {folder, prompt, session_id?}`; `getHook() => { url, token }`
- `claudeArgs({ sessionId, resume, mode, hookUrl }): string[]`
- `decideHook(hookInput, { confirmations, jobs }) => {} | { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason } }`
- `presentJob(snapshot)`: for `meta.kind === 'claude'` and a finished job, adds `claude: {result, is_error}` and `session_id`.

Required arguments: `-p --output-format json --permission-mode <mode> --permission-prompts none --settings <json>` and `--session-id <uuid>` (new) or `--resume <id>`. The prompt goes on stdin only. Settings JSON:

```json
{ "disableAllHooks": false,
  "hooks": { "PreToolUse": [ { "matcher": "Bash|PowerShell", "hooks": [ {
    "type": "http", "url": "<hookUrl>", "timeout": 30, "onFailure": "block",
    "headers": { "Authorization": "Bearer $PCREMOTE_HOOK_TOKEN" },
    "allowedEnvVars": ["PCREMOTE_HOOK_TOKEN"] } ] } ] } }
```

The hook answers at once (a Claude hook timeout must never decide a delete). On a delete command it creates a confirmation whose `execute` runs that exact command in the hook's `cwd` (`Bash` → Git Bash, `PowerShell` → PowerShell), and denies with: `Deletion needs confirmation on the PC (id <id>). The PC Remote app will run this exact command if the user clicks Allow. Do not retry it or delete another way.`

- [ ] **Step 1: Write failing tests** (fake `claudePath`: a node script that echoes args and stdin as JSON)

```js
test('new session passes a uuid and returns it; follow-up uses --resume')
test('prompt with quotes, newlines, Arabic and a leading "--" arrives on stdin unchanged')
test('session_id that is not a uuid -> bad_args')
test('mode comes from getMode: auto by default, bypassPermissions when set')
test('settings contain disableAllHooks false, onFailure block; token only in env')
test('missing folder -> not_found; missing claude -> failed with install hint')
test('decideHook allows "npm test" with {}; denies "rm -rf build" and creates one waiting confirmation')
test('presentJob extracts result and is_error; non-JSON output is returned raw')
```

- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Real check** (needs Claude signed in; uses a little of the plan). Temp folder with `keep.txt`, a throwaway local hook server, run once in `auto` and once in `bypassPermissions`: ask Claude to delete `keep.txt`. Expected both times: the hook is called and the file remains. Repeat with the hook server stopped: the file still remains. **If the file is deleted in any run, stop and report.**
- [ ] **Step 6: Commit** `feat: add Claude Code tool with delete hook`.

---

### Task 7: Server (web API, MCP, downloads, upload, hook)

**Files:** Create `src/server/http.js`, `src/server/web-api.js`, `src/server/mcp.js`; Test `test/server.test.js`

**Interfaces — Consumes:** `registry`, `auth`, `downloads`, `log`, `decideHook`.
**Produces:** `startServer({ registry, auth, downloads, log, hookToken, onHook, onRequest, maxBytes }) => Promise<{ port, url, close(): Promise<void> }>`

Routes: `GET /api/help` (tool names, descriptions, `z.toJSONSchema` inputs, how to follow up on jobs and confirmations); `POST /api/<tool>`; `PUT /api/upload?path=<abs>&overwrite=0|1`; `POST /mcp` (stateless, new server and transport per request; `GET`/`DELETE` → 405); `GET /d/<token>/<name>`; `POST /hook/delete`. A result's `image` becomes MCP image content; failures set `isError`.

- [ ] **Step 1: Write failing tests**

```js
test('listens on 127.0.0.1 on a non-zero port')
test('every route except /d/ returns 401 without a key, and logs "rejected" without the key')
test('API call and MCP client call run the same tool and are logged as api and mcp')
test('MCP tools/list equals registry names')
test('bad JSON -> 400; unknown route -> 404; oversize body -> 413 and no file left')
test('upload streams a file to disk, refuses existing without overwrite, and is logged')
test('valid link downloads the file with an attachment name and is logged; expired or guessed -> 404')
test('/hook/delete rejects the API key and accepts only the hook token')
test('no route can allow a confirmation: POST /api/allow and /api/confirm -> unknown_tool')
test('close() ends open connections at once')
```

(MCP tests use the SDK `Client` with `StreamableHTTPClientTransport`.)

- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3:** Implement with `node:http`; set `requestTimeout = 0`; `close()` calls `closeAllConnections()`.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Commit** `feat: serve tools over web API and MCP`.

---

### Task 8: Tailscale, settings and On/Off controller

**Files:** Create `src/core/tailscale.js`, `src/core/settings.js`, `src/core/controller.js`; Test `test/tailscale.test.js`, `test/controller.test.js`

**Interfaces — Produces:**
- `createTailscale({ exec }) => { status(): Promise<{installed, connected, publicUrl, target443}>, enable(port), disable(ourPort) }`; commands: `status --json`, `funnel status --json`, `funnel --bg --https=443 http://127.0.0.1:<port>`, `funnel --https=443 off`. Each call limited to 30 s; if output contains an enable link, include it in the error. Never use `funnel reset`.
- `createSettings(file) => { get(), set(patch) }`, defaults `{ desiredOn:false, startAtSignIn:true, keepAwake:true, defaultShell:'powershell', claudeMode:'auto', funnelPort:null, firstRunDone:false }`, atomic write, defaults on a corrupt file.
- `createController({ startServer, tailscale, settings, jobs, downloads, confirmations, power, log, healthMs = 30_000 }) => { init(), turnOn(), turnOff(), shutdown(), getState(), onChange(fn) }`; `getState() = { state: 'off'|'starting'|'on'|'stopping'|'close_failed', publicUrl, error }`; `power = { block(), unblock() }`.

The injected `startServer()` takes no arguments and returns `{ port, close }`; `main.js` binds Task 7's options into it, and `getPublicUrl` is `() => controller.getState().publicUrl`. `main.js` adds `lastRequest` (from `onRequest`) to the state it sends the UI.

Rules: all transitions run one at a time. Off: disable Funnel, close server, stop jobs, clear links, cancel confirmations, unblock power; every step runs even if one fails; Funnel failure → `close_failed`, retried by the health check. `init()` first disables a leftover Funnel pointing at `funnelPort`, then turns on if `desiredOn`. `shutdown()` closes access but keeps `desiredOn` false (Quit also turns access off). While On, the health check re-enables a lost Funnel; if turning on at sign-in fails (network not ready) it keeps retrying.

- [ ] **Step 1: Write failing tests** (fake exec and fakes for the rest)

```js
test('status parses installed, connected, public URL without trailing dot, and 443 target')
test('enable refuses when 443 points at another service and changes nothing')
test('disable leaves a foreign 443 service alone')
test('turnOff does all steps even when disable throws -> close_failed, never "off"')
test('init disables a leftover funnel before starting any server')
test('failed enable closes the server and reports the error')
test('turnOff during turnOn ends off; health check never re-enables after off')
test('health check restores a lost funnel and retries after a failed start')
test('keepAwake false never blocks power')
test('corrupt settings file gives defaults with desiredOn false')
```

- [ ] **Step 2:** `npm test` fails.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5: Commit** `feat: add Funnel control and on/off state`.

---

### Task 9: Electron app shell

**Files:** Create `src/app/main.js`, `src/app/preload.cjs`, `src/app/secrets.js`, `src/app/screenshot.js`, `src/core/instructions.js`; Test `test/instructions.test.js`

**Interfaces — Produces:**
- `instructionsText({ url, key }): string` and `mcpSettings({ url, key }): string`, following the route(s) that worked in Task 1.
- `window.pcRemote` (preload): `getState, setOn(bool), getKeyMasked, copyKey, newKey, copyMcp, copyInstructions, checkSetup, getActivity(search), listJobs, stopJob(id), openClaudeWindow(id), listConfirmations, allow(id), deny(id), getSettings, setSettings(patch), onUpdate(fn)`

- [ ] **Step 1:** Failing test: instructions contain the URL, key, `Authorization: Bearer`, how to use `job_status` and `confirmation_status`, and "do not retry a waiting deletion".
- [ ] **Step 2:** Implement `instructions.js`; `npm test` passes.
- [ ] **Step 3:** Implement the main process: before ready, set `userData` under the data folder (`C:\ProgramData\PCRemote` packaged, `.dev-data/` otherwise); single-instance lock; key stored with `safeStorage` (refuse to run if encryption is unavailable); wire core, server and controller; `trash` = `shell.trashItem`; screenshot via `desktopCapturer` (fail when the image is empty); `power` via `powerSaveBlocker('prevent-app-suspension')`; resolve `claude` from `%USERPROFILE%\.local\bin\claude.exe` then PATH and check the version; open Claude window with `cmd /c start` + `claude --resume <id>` for finished sessions only; tray with On/Off, Open, Quit and separate On and Off icons; closing a window hides it; `uncaughtException` logs and relaunches. Renderer: sandbox and context isolation on, `nodeIntegration` off, navigation and new windows blocked, IPC handlers verify the sender is the app's own file.
- [ ] **Step 4:** `npx electron .` starts to the tray; the DevTools console shows `typeof require === 'undefined'`; Quit leaves `funnel status --json` empty.
- [ ] **Step 5: Commit** `feat: add desktop app shell`.

---

### Task 10: UI and confirmation window

**Files:** Create `src/app/renderer/index.html`, `main.js`, `confirm.html`, `confirm.js`, `style.css`; Modify `src/app/main.js`

**Interfaces — Consumes:** `window.pcRemote`.

- [ ] **Step 1:** Build the four tabs as in the spec sketch. Home: On/Off switch, address, Tailscale state, last request, running jobs with Stop and, for finished Claude sessions, "Open on desktop"; `close_failed` shows a red warning, not Off. Connect: masked key, Copy, New key (asks first), Copy MCP settings, Copy instructions, setup checks including the key-expiry reminder. Activity: list, search, open details. Settings: start at sign-in, keep awake, default shell, Claude mode with the warning `Full bypass lets Claude run anything as administrator without asking.` First run: WhatsApp two-step verification notice.
- [ ] **Step 2:** Confirmation window: always on top, opens for any waiting item, shows source, full command or paths, Allow and Deny. Deny has focus; Allow is disabled for 1 second after the list changes. Closing it answers nothing; the tray reopens it. All dynamic text set with `textContent`; CSP `default-src 'self'`.
- [ ] **Step 3: Manual check** with `npx electron .` and the web API: request a delete of a temp file → window appears and file exists; Deny keeps it; repeat, Allow removes it to the Recycle Bin. A file named `<img src=x onerror=alert(1)>`-style text in a command displays as plain text. Toggle Off while a long job runs: job ends, address stops answering. Screenshot each tab for the user.
- [ ] **Step 4: Commit** `feat: add app UI and delete confirmation window`.

---

### Task 11: Installer, autostart and end-to-end

**Files:** Create `src/app/autostart.js`, `build/installer.nsh`, `README.md`; Modify `package.json` (build config), `src/app/main.js`; Test `test/autostart.test.js`

**Interfaces — Produces:** `taskScript({ exePath, enabled }): string` (PowerShell that registers or removes tasks `PC Remote` and `PC Remote Watchdog`).

- [ ] **Step 1: Failing tests:** both tasks use `-RunLevel Highest`, current user, `-ExecutionTimeLimit ([TimeSpan]::Zero)`, run on battery; first triggers at logon with `--autostart`; second every 1 minute with `--watchdog`; disabled removes both; a path with spaces and an apostrophe is quoted correctly.
- [ ] **Step 2:** Implement; `npm test` passes.
- [ ] **Step 3:** Main process: Quit writes `quit.flag`; a `--watchdog` start exits silently if the flag exists and never raises the window of a running app; any other start deletes the flag. Watchdog is registered only while start at sign-in is on.
- [ ] **Step 4:** electron-builder: NSIS, `perMachine: true`, `requestedExecutionLevel: requireAdministrator`; `electronFuses` disables `runAsNode`, `enableNodeOptionsEnvironmentVariable`, `enableNodeCliInspectArguments`, enables `onlyLoadAppFromAsar` and asar integrity. `installer.nsh` creates the data folder with `icacls` (inheritance removed; `*S-1-5-32-544` and `*S-1-5-18` full control) and removes both tasks on uninstall.
- [ ] **Step 5:** `npx electron-builder --win` produces `dist/PC Remote Setup *.exe`.
- [ ] **Step 6 (user): Install and verify:** one permission prompt; app starts Off; `icacls C:\ProgramData\PCRemote` lists only Administrators and SYSTEM; kill the process → back within a minute and previous On/Off restored; Quit → stays closed; sign out and in → starts without a prompt.
- [ ] **Step 7 (user): End-to-end** by WhatsApp voice note, away from the PC: find a file and send it; run a command; start Claude in a folder and send a follow-up; ask for a delete (waits, then Allow at the PC); screenshot; turn Off and confirm Instinct cannot reach the PC. Check every action appears in Activity.
- [ ] **Step 8:** README: setup, daily use, risks from the spec (plus: `claude.exe` sits in your user folder and runs as administrator, so software running as you could replace it), turning off, uninstalling.
- [ ] **Step 9:** `npm test` passes; **commit** `feat: add installer, autostart and docs`.

---

**Amended after Task 9:** see "Changes agreed after step 9" in the spec. It replaces the PC-only confirmation constraint. Task 10 adds the setting "Allow confirming deletions from WhatsApp" (`chatConfirm`).
