# PC Remote for Instinct: design

Date: 2026-11-26. Status: waiting for approval.

## Intent

I send Instinct a voice note on WhatsApp. Instinct reaches my Windows PC through this program and does the work: it has full access to files and commands.

Instinct handles WhatsApp and understands the voice note. This program only gives Instinct a secure way into the PC.

## Goals

- Instinct can do anything on the PC that an administrator can do from a command line.
- A desktop app with a UI to turn access on and off, connect Instinct, and see what it did.
- Example of success: "Find the file X on my PC and send it to me" works from my phone while I am away.

## Not in version 1

- Mouse and keyboard control.
- Our own WhatsApp bot or voice transcription.
- More than one PC or more than one user.
- Waking a PC that is asleep or off.
- SSH.

## This fails if

- Anyone can use the PC without the secret key.
- The off switch does not really cut access.
- Something is done through the program and does not appear in the activity log.

## Approaches

| Option | Trade-off |
|---|---|
| 1. MCP server only | Cleanest and keeps the key in settings, but Instinct custom MCP support is unconfirmed |
| 2. Web API only | Needs no MCP setting, but the key sits in chat history and Instinct may refuse or forget it |
| **3. Both over one core (chosen)** | A bit more to build and secure, but one unknown cannot sink the project |

SSH was ruled out: nothing found shows Instinct can use it.

## Step 0: connection test (before the real build)

A throwaway server with one harmless `ping` tool, offered both as MCP and as a web API, published with Tailscale Funnel. I try it from Instinct. Record:

1. Which route works: MCP, web API, or both.
2. Whether Instinct can send the key in an `Authorization: Bearer` header.
3. How long Instinct waits for an answer.
4. Whether it can receive a file and an image and pass them to me on WhatsApp.

If neither route works, stop and rethink. If an MCP setting exists but only accepts a sign-in (OAuth) flow, use the web API; OAuth is not in version 1. The key is never put in the web address.

## How it works

```
WhatsApp voice note -> Instinct (its cloud) -> https://<pc>.<tailnet>.ts.net
  -> Tailscale Funnel -> server on 127.0.0.1 (inside the app) -> your PC
```

One Node.js core holds the tools. The MCP endpoint (`/mcp`, Streamable HTTP) and the web API (`/api/<tool>`, with `/api/help` describing the tools) are thin layers over it. Both need the key.

### Tools

| Tool | What it does |
|---|---|
| Run command | PowerShell (default) or CMD, with working folder; returns output and exit code |
| Background jobs | Long commands return a job id; check output or stop them later |
| Files | List, search, read, write, copy, move |
| Delete | Waits for confirmation on the desktop (see below), then goes to the Recycle Bin unless permanent deletion is requested. If the bin fails, report it and delete nothing |
| Claude Code | Start Claude Code in any folder with a task; return its answer and a session id for follow-ups (see below) |
| Send file | A temporary download link (10 minutes) to a single file |
| Receive file | Save a file Instinct sends |
| Screenshot | Picture of the screen (does not work while the PC is locked) |
| PC info | Name, disks, memory, running programs |

### Claude Code

- Uses the installed `claude` command (2.1.332 found), under my Windows account and sign-in.
- Runs in the background (`claude -p`, JSON output, `--resume` for follow-ups) as a job with no time limit. The app can open the same session in a visible window.
- Default permission mode is `auto`; anything that would still ask a person is denied. A setting switches to full bypass, with a warning.
- Delete commands inside these sessions are sent to the desktop confirmation through a hook. The builder must verify this works in both modes.

### Delete confirmation

- A window on top of other windows shows what will be deleted and who asked, with Allow and Deny. Nothing is deleted until I click Allow.
- No time limit: the request waits. Instinct is told "waiting for confirmation on the PC" and can check later. So deletion cannot finish while I am away.
- Covers the delete tool, commands that clearly delete (`del`, `erase`, `rd`, `rmdir`, `rm`, `Remove-Item`) and the same inside Claude Code sessions.
- **Limit:** it is a guard against mistakes, not full protection. Scripts, other programs, or disguised commands can delete without asking.

### Staying online

- No time limit on commands, jobs, Claude Code sessions or pending confirmations. Long work returns a job id at once, so Instinct's own waiting limit does not stop it.
- While On, the PC is kept awake (default), the app restarts after a crash, and the connection is re-established after network drops.
- Setup tells me to disable Tailscale key expiry for this PC, so the connection does not lapse.
- After a restart (including Windows Update) someone must sign in. Automatic Windows sign-in is my own choice; the app does not set it.
- Download links still expire after 10 minutes, for safety.

## The app

An Electron desktop app (Node.js based) with a tray icon.

```
+----------------------------------------------------+
|  PC Remote                                         |
|  [ Home ]  [ Connect ]  [ Activity ]  [ Settings ] |
+----------------------------------------------------+
|              ( ON )   Instinct has access          |
|                                                    |
|  Web address     https://my-pc.xxxx.ts.net    OK   |
|  Tailscale       connected                    OK   |
|  Last request    2 minutes ago                     |
|  Running jobs    1                     [ Stop ]    |
+----------------------------------------------------+
```

- **Home:** large On/Off switch, status, running jobs.
- **Connect:** address, hidden key with Copy, New key (old one stops working at once), Copy MCP settings, Copy instructions for Instinct, setup checks for Tailscale.
- **Activity:** every request with time, tool, details and result, including rejected attempts. Search and open details. The key is never logged.
- **Settings:** start when I sign in, keep PC awake while On, default shell.
- **Tray:** On/Off, Open, Quit. Closing the window keeps the app running. The icon shows On or Off.

Off means: Funnel closed, server stopped, running jobs and download links ended. The app starts Off after install, then remembers the last choice. Quit also closes access. After a crash, the next start closes any leftover Funnel before doing anything else, and the app picks a server port that no other program is using. If Funnel cannot be closed, the UI says so and does not show Off.

## Security

- The key is 256 random bits, created on the PC, stored encrypted with Windows protection. Wrong keys are slowed down and logged.
- The server listens only on 127.0.0.1. Requests arriving through Funnel look local, so local requests are never trusted without the key. Download links are the one exception: each is random, covers one file and expires.
- The app's own controls are not reachable over the network.
- Because the app runs as administrator, its program files, settings and logs live where only administrators can change them.
- The app window loads no web content and has no direct system access (context isolation and sandbox on).
- The first-run screen tells me to turn on two-step verification in WhatsApp.

### Risks I accept

- Whoever controls my WhatsApp, my Instinct account or the key controls this PC.
- A malicious email, web page or file could trick Instinct into running harmful commands.
- Command output, files and screenshots go to Instinct's cloud.
- The activity log is a record, not protection: someone with administrator access can erase it.
- Only deletion asks for confirmation, with the limit described above. Other risky actions run without asking.

## Constraints

- Windows 11. The PC must be on, online and signed in (locking is fine except for screenshots).
- Administrator: the app starts at sign-in through a scheduled task with highest privileges, so there is no prompt each time. Installing asks for permission once.
- Needs an Instinct account and a free Tailscale account with MagicDNS, HTTPS and Funnel turned on. Funnel is on all plans, uses ports 443, 8443 or 10000, and has bandwidth limits, so very large files may be slow.
- Installed now: Node.js 25.6.0, Git. Not installed: Tailscale.

## Testing

Automated tests for the tools, the key check, rejected requests and the off switch. A manual end-to-end test with a real voice note, and a check that the address stops answering when Off.

## Left to the builder

Libraries, code layout, visual style, installer tool, size limits and how long a request waits before returning a job id (set from the Step 0 results), how long logs are kept.

## Changes agreed after step 9 (these replace anything above that disagrees)

I want to use this mainly from WhatsApp, away from the PC, until I turn it off myself.

- **Confirm deletions in chat.** Instinct shows what will be deleted, I reply "yes", and Instinct calls `confirm_deletion`. The window on the PC still works. A setting ("Allow confirming from WhatsApp", on by default) switches back to PC only.
- **Accepted risk:** the app cannot tell whether I really said yes. A mistaken or tricked Instinct could confirm a deletion by itself. This replaces "no route over the network can allow a confirmation".
- **Mouse and keyboard** move into version 1: move, click, drag, scroll, type text, press keys, on the main screen, while the PC is unlocked. Deleting by clicking inside programs is not guarded. In PC-only mode, input is refused while a deletion waits.
- **Reconnect:** while On, the app retries after any network loss, checks the connection (not only the Funnel settings), and brings Tailscale back up if it was stopped. Only my Off switch or Quit ends access. After a restart someone must still sign in to Windows.

## Changes agreed after install: public address self-check (2026-11-28)

**Why:** the user wants to work remotely at any time without losing the connection. On 2026-11-28 the public address stopped answering while the app showed On. Restarting the PC fixed it; the cause is unknown.

**Approaches:** A, re-open Funnel only (gentle, may not repair). B, A then restart the Tailscale service (chosen by the user). C, B then restart the PC (rejected: unreachable at the Windows sign-in screen).

**Design**
- While On, the app calls its own public address through Tailscale's public servers, found with outside DNS (1.1.1.1, 8.8.8.8). First check 1 minute after On, then every 5 minutes; every minute while failing.
- If outside DNS cannot be reached (internet down), the app waits and changes nothing.
- 2 failures in a row: switch Funnel off and on. Next failure: restart the Tailscale service. After that: restart it at most once every 30 minutes. Never restart the PC.
- While unreachable and repairing, Home shows a warning instead of a plain On. Home shows the time and result of the last test. Failures, repairs and recovery go to Activity.
- The test uses `GET /health` with a random per-run token and does nothing else. It is the one request that is not logged; without the token the route behaves like any other (key required, refusal logged).
- Cannot be covered: PC off or asleep, power cut, internet outage, a Tailscale outage, Windows waiting for sign-in.
