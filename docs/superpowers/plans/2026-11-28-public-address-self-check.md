# Public Address Self-Check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native, as chosen earlier by the user). The user approved option B and asked to build without further check-ins.

**Goal:** The app notices that its public address is unreachable and repairs the connection by itself.

**Architecture:** A small check module, an unlogged token route on the server, and escalation logic in the controller.

**Tech Stack:** Node ESM, `node --test`, Electron.

**Spec:** `docs/superpowers/specs/2026-11-26-pc-remote-for-instinct-design.md`, last section.

## Global Constraints
- First check 60 s after On; then every 300 s; every 60 s while failing.
- Repairs: 2nd failure re-opens Funnel; 3rd restarts Tailscale; later restarts at most once per 1800 s. Never restart the PC.
- Unreachable outside DNS => do nothing.
- Tests never touch the real network or restart the real service: both are injected; production wiring is only in `src/app/main.js`.

## Review Focus
- Off pressed during a repair: access ends Off; nothing re-opens it.
- Internet down for hours: no restarts.
- Tailscale slow to reconnect after a restart: the 30 s health check re-enables Funnel.
- The 30 s health check must not clear the "unreachable" warning.
- A repair that throws is logged and retried later, never crashes the app.

### Task 1: Check, route, repair, display

**Files:** Create `src/core/public-check.js`, `test/public-check.test.js`. Modify `src/server/http.js`, `src/core/{tailscale,controller,services}.js`, `src/app/main.js`, `src/app/renderer/{index.html,main.js}`, `README.md`, tests.

**Interfaces:**
- `createPublicCheck({resolve, reach})(publicUrl, token) -> 'ok'|'down'|'unknown'`; `reach(ip, host, token) -> HTTP status` (204 = this app).
- `startServer({..., healthToken})`: `GET /health` + header `x-pcremote-check` => 204.
- `createTailscale({exec, restartService}).restart()`; `restartWindowsService()`.
- `createController({..., publicCheck, now})`: `watch()`; state gains `checked: {time, result}|null`.
- `createServices({..., publicCheck})`.

- [ ] Write failing tests (each Review Focus line included), see them fail.
- [ ] Implement; all tests pass.
- [ ] Prove the check works against the real public servers (read only), version 0.1.2, build, commit.
