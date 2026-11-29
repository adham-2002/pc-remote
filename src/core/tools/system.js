import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ToolError } from '../errors.js';

const TASKLIST = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tasklist.exe');
const run = promisify(execFile);

async function disks() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const found = await Promise.all(letters.map(async (letter) => {
    try {
      const info = await statfs(`${letter}:\\`);
      return {
        drive: `${letter}:`,
        total_bytes: info.blocks * info.bsize,
        free_bytes: info.bavail * info.bsize,
      };
    } catch {
      return null;
    }
  }));
  return found.filter(Boolean);
}

/** The 50 programs using the most memory. */
async function processes() {
  const { stdout } = await run(TASKLIST, ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8_000_000 });
  return stdout.split(/\r?\n/)
    .map((line) => line.match(/"([^"]*)"/g)?.map((cell) => cell.slice(1, -1)))
    .filter((cells) => cells?.length >= 5)
    .map(([name, pid, , , memory]) => ({
      name,
      pid: Number(pid),
      memory_kb: Number(memory.replace(/\D/g, '')),
    }))
    .sort((a, b) => b.memory_kb - a.memory_kb)
    .slice(0, 50);
}

/** `share(image)` turns the picture into a temporary download link. */
export function systemTools({ screenshot, share }) {
  return [
    {
      name: 'screenshot',
      description: 'Take a picture of the PC screen. Returns a download link (url) and the width and height '
        + 'in pixels used by the mouse tools. Does not work while the PC is locked.',
      input: {},
      async run(_args, { source }) {
        let image;
        try {
          image = await screenshot();
        } catch (error) {
          throw new ToolError('failed', `Screenshot failed: ${error.message} (is the PC locked?)`);
        }
        const { width, height } = image;
        const size = width ? { width, height } : {};
        if (!share) return { image, ...size };
        const link = { ...await share(image), ...size };
        // A picture as text would swamp a web API answer; MCP can show it directly.
        return source === 'mcp' ? { image, ...link } : link;
      },
    },
    {
      name: 'pc_info',
      description: 'PC name, Windows version, memory, disks and the largest running programs.',
      input: {},
      run: async () => ({
        name: os.hostname(),
        os: `${os.version()} ${os.release()}`,
        user: os.userInfo().username,
        memory: { total_bytes: os.totalmem(), free_bytes: os.freemem() },
        disks: await disks(),
        processes: await processes(),
      }),
    },
  ];
}
