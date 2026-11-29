import { statSync } from 'node:fs';
import os from 'node:os';
import { z } from 'zod';
import { findDeletion } from '../delete-guard.js';
import { ToolError } from '../errors.js';
import { confirmCommand, startShell } from '../shell-jobs.js';
import { presentJob } from './claude.js';

const WAIT_PC = 'Waiting for confirmation on the PC. Check with confirmation_status. Do not retry.';
const WAIT_CHAT = 'Waiting for confirmation. Show the user exactly what will be deleted and ask the user. '
  + 'Only after the user replies yes to this deletion, call confirm_deletion with decision "allow" '
  + '(if no, "deny"). Never confirm on your own. Do not retry.';

export function presentConfirmation(pending, chat = false) {
  if (pending.status !== 'waiting') return pending;
  return { ...pending, message: chat ? WAIT_CHAT : WAIT_PC };
}

export function commandTools({ jobs, confirmations, chatConfirm = () => false, getDefaultShell, waitMs, tempDir }) {
  const present = (pending) => presentConfirmation(pending, chatConfirm());

  /** The user's answer from the chat. An allowed action may take long; do not wait forever. */
  async function confirm({ confirmation_id, decision }) {
    confirmations.get(confirmation_id); // unknown ids fail here
    if (decision === 'deny') {
      confirmations.deny(confirmation_id, { source: 'api', detail: 'denied in chat' });
      return present(confirmations.get(confirmation_id));
    }
    if (!chatConfirm()) {
      throw new ToolError('refused', 'Confirming from chat is switched off. The user must click Allow on the PC.');
    }
    let timer;
    await Promise.race([
      confirmations.allow(confirmation_id, { source: 'api', detail: 'allowed in chat' }),
      new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
    ]);
    clearTimeout(timer);
    return present(confirmations.get(confirmation_id));
  }

  return [
    {
      name: 'run_command',
      description: 'Run a command on the PC in PowerShell or CMD. Commands cannot ask for keyboard input. '
        + 'A long command returns status "running" and a job_id. A command that deletes waits for '
        + 'the user to confirm it.',
      input: {
        command: z.string().min(1),
        shell: z.enum(['powershell', 'cmd']).optional(),
        cwd: z.string().optional(),
      },
      async run({ command, shell = getDefaultShell(), cwd = os.homedir() }, { source }) {
        const verb = findDeletion(command);
        if (verb) {
          if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
            throw new ToolError('not_found', `Folder not found: ${cwd}`);
          }
          return present(confirmCommand({ jobs, confirmations, shell, command, cwd, verb, source, tempDir }));
        }
        const job = startShell(jobs, { shell, command, cwd, tempDir });
        return presentJob(await jobs.wait(job.job_id, waitMs));
      },
    },
    {
      name: 'job_status',
      description: 'Status and output of a job started earlier.',
      input: { job_id: z.string() },
      run: async ({ job_id }) => presentJob(jobs.get(job_id)),
    },
    {
      name: 'job_stop',
      description: 'Stop a running job and everything it started.',
      input: { job_id: z.string() },
      run: async ({ job_id }) => presentJob(await jobs.stop(job_id)),
    },
    {
      name: 'confirmation_status',
      description: 'Status of an action that waits for confirmation.',
      input: { confirmation_id: z.string() },
      run: async ({ confirmation_id }) => present(confirmations.get(confirmation_id)),
    },
    {
      name: 'list_confirmations',
      description: 'Deletions still waiting for the user, including ones requested by Claude Code.',
      input: {},
      run: async () => ({ waiting: confirmations.listPending().map(present) }),
    },
    {
      name: 'confirm_deletion',
      description: 'Pass on the user\'s answer about one waiting deletion. Call "allow" only after the user '
        + 'has seen what will be deleted and replied yes. Never decide this yourself.',
      input: { confirmation_id: z.string(), decision: z.enum(['allow', 'deny']) },
      run: confirm,
    },
  ];
}
