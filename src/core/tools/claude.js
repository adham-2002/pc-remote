import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { findDeletion } from '../delete-guard.js';
import { ToolError } from '../errors.js';
import { confirmCommand } from '../shell-jobs.js';

const STILL_RUNNING = 'Still running. Check with job_status using this job_id; stop it with job_stop.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHELL_OF = { Bash: 'bash', PowerShell: 'powershell' };

export function claudeArgs({ sessionId, resume, mode, hookUrl }) {
  // If the app cannot be asked, the command must not run.
  const settings = {
    disableAllHooks: false,
    hooks: {
      PreToolUse: [{
        matcher: 'Bash|PowerShell',
        hooks: [{
          type: 'http',
          url: hookUrl,
          timeout: 30,
          onFailure: 'block',
          headers: { Authorization: 'Bearer $PCREMOTE_HOOK_TOKEN' },
          allowedEnvVars: ['PCREMOTE_HOOK_TOKEN'],
        }],
      }],
    },
  };
  return [
    '-p',
    '--output-format', 'json',
    '--permission-mode', mode,
    '--permission-prompts', 'none',
    '--settings', JSON.stringify(settings),
    resume ? '--resume' : '--session-id', sessionId,
  ];
}

/** A job as shown to Instinct, with Claude's answer pulled out of its output. */
export function presentJob(job) {
  const claude = job.meta?.kind === 'claude';
  const shown = claude ? { ...job, session_id: job.meta.session_id } : { ...job };
  if (job.status === 'running') return { ...shown, message: STILL_RUNNING };
  if (!claude) return shown;
  try {
    const output = JSON.parse(job.stdout);
    const answer = [output].flat().find((item) => item?.type === 'result');
    if (!answer) return shown;
    return {
      ...shown,
      stdout: '',
      claude: { result: answer.result ?? answer.subtype, is_error: Boolean(answer.is_error) },
    };
  } catch {
    return shown;
  }
}

/** Answers Claude Code's question "may this shell command run?". Must answer at once. */
export function decideHook(hookInput, { confirmations, jobs, tempDir }) {
  const shell = SHELL_OF[hookInput?.tool_name];
  const command = hookInput?.tool_input?.command;
  const verb = shell && typeof command === 'string' ? findDeletion(command) : null;
  if (!verb) return {};
  const pending = confirmCommand({
    jobs, confirmations, shell, command, cwd: hookInput.cwd, verb, source: 'hook', tempDir,
  });
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `Deletion needs confirmation on the PC (id ${pending.confirmation_id}). `
        + 'The PC Remote app will run this exact command if the user confirms it. '
        + 'Do not retry it or delete another way.',
    },
  };
}

export function claudeTools({ jobs, claudePath, getMode, getHook, waitMs }) {
  return [{
    name: 'claude_run',
    description: 'Start Claude Code in a folder on the PC with a task. Returns its answer and a session_id; '
      + 'pass that session_id to send a follow-up. A long task returns status "running" and a job_id.',
    input: {
      folder: z.string().min(1),
      prompt: z.string().min(1),
      session_id: z.string().regex(UUID, 'must be a session_id returned by claude_run').optional(),
    },
    async run({ folder, prompt, session_id }) {
      const found = typeof claudePath === 'function' ? await claudePath() : claudePath;
      const [file, ...before] = [found].flat();
      if (!file || !existsSync(file)) {
        throw new ToolError('failed', 'Claude Code was not found on the PC. Install it, then restart PC Remote.');
      }
      const busy = jobs.list().find((job) => job.status === 'running' && job.meta?.session_id === session_id);
      if (session_id && busy) {
        throw new ToolError('refused', `That session is still working (job ${busy.job_id}). Wait for it first.`);
      }
      const sessionId = session_id ?? randomUUID();
      const hook = getHook();
      const job = jobs.start({
        file,
        args: [...before, ...claudeArgs({ sessionId, resume: Boolean(session_id), mode: getMode(), hookUrl: hook.url })],
        options: { env: { PCREMOTE_HOOK_TOKEN: hook.token } },
        cwd: folder,
        label: `Claude: ${prompt.slice(0, 180)}`,
        input: prompt,
        meta: { kind: 'claude', session_id: sessionId, folder },
      });
      return presentJob(await jobs.wait(job.job_id, waitMs));
    },
  }];
}
