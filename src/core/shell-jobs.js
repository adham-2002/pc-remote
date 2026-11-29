import { shellCommand } from './shells.js';

/** Starts a command in a shell as a job. */
export function startShell(jobs, { shell, command, cwd, tempDir }) {
  const how = shellCommand(shell, command, { tempDir });
  return jobs.start({ ...how, cwd, label: command.slice(0, 200) });
}

/** Asks for confirmation on the PC before running a command that deletes. */
export function confirmCommand({ jobs, confirmations, shell, command, cwd, verb, source, tempDir }) {
  return confirmations.request({
    key: JSON.stringify([shell, cwd, command]),
    summary: `Command that deletes (${verb}) in ${shell}, folder ${cwd}`,
    details: command,
    source,
    execute: async () => {
      const job = startShell(jobs, { shell, command, cwd, tempDir });
      return jobs.wait(job.job_id);
    },
  });
}
