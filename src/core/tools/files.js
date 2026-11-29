import { randomUUID } from 'node:crypto';
import {
  appendFile, cp, lstat, mkdir, open, readdir, rename, rm, rmdir, stat, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ToolError } from '../errors.js';
import { presentConfirmation } from './command.js';

const MAX_READ = 200_000;
const SEARCH_MS = 15_000;

/** A normalised full path such as C:\folder\file, or an error. */
export function fullPath(given) {
  const isFull = /^[a-zA-Z]:[\\/]/.test(given) || /^\\\\[^\\?.]/.test(given);
  if (!isFull) throw new ToolError('bad_args', `Use a full path such as C:\\folder\\file, not "${given}".`);
  const resolved = path.resolve(given);
  const parts = resolved.slice(path.parse(resolved).root.length).split('\\').filter(Boolean);
  // Windows silently drops trailing dots and spaces, which can change what a path means.
  if (parts.some((part) => /[. ]$/.test(part))) {
    throw new ToolError('bad_args', `A name in "${given}" ends with a dot or a space.`);
  }
  return resolved;
}

const infoOf = (file, how = lstat) => how(file).catch((error) => {
  if (error.code === 'ENOENT') return null;
  throw error;
});

async function required(file, how = stat) {
  const info = await infoOf(file, how);
  if (!info) throw new ToolError('not_found', `Not found: ${file}`);
  return info;
}

const typeOf = (info) => {
  if (info.isSymbolicLink()) return 'link';
  return info.isDirectory() ? 'folder' : 'file';
};

const sameFile = (a, b) => a && b && a.ino === b.ino && a.dev === b.dev;

/** Refuses to write over an existing target unless allowed, and never over a folder with content. */
async function checkTarget(target, overwrite) {
  const info = await infoOf(target);
  if (!info) return null;
  if (!overwrite) throw new ToolError('exists', `Already exists: ${target}. Set overwrite to replace it.`);
  if (info.isDirectory() && (await readdir(target)).length > 0) {
    throw new ToolError('refused', `${target} is a folder with content and will not be replaced.`);
  }
  return info;
}

function matcher(pattern) {
  if (!/[*?]/.test(pattern)) {
    const needle = pattern.toLowerCase();
    return (name) => name.toLowerCase().includes(needle);
  }
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.');
  const regex = new RegExp(`^${source}$`, 'iu');
  return (name) => regex.test(name);
}

/** Length of the buffer without a letter cut in half at its end. */
function wholeLetters(buffer) {
  let start = buffer.length - 1;
  while (start >= 0 && (buffer[start] & 0xc0) === 0x80) start--;
  if (start < 0) return buffer.length;
  const lead = buffer[start];
  let size = 1;
  if (lead >= 0xf0) size = 4;
  else if (lead >= 0xe0) size = 3;
  else if (lead >= 0xc0) size = 2;
  return start + size > buffer.length && start > 0 ? start : buffer.length;
}

/**
 * Writes incoming data to a file through a temporary file next to it, so a
 * failed or oversized transfer never leaves a partial file or damages the old one.
 */
export async function saveStream(target, source, { overwrite = false, maxBytes }) {
  const tooLarge = () => new ToolError('too_large', `The file is larger than ${maxBytes} bytes.`);
  await checkTarget(target, overwrite);
  await mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.${randomUUID().slice(0, 8)}.part`;
  let bytes = 0;
  try {
    const file = await open(partial, 'wx');
    try {
      for await (const chunk of source) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw tooLarge();
        await file.write(chunk);
      }
    } finally {
      await file.close();
    }
    await checkTarget(target, overwrite);
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  return { path: target, bytes };
}

export function fileTools({
  trash, confirmations, chatConfirm = () => false, downloads, getPublicUrl, maxBytes, fetchImpl = fetch,
}) {
  const overwrite = z.boolean().optional();

  async function deletePaths({ paths, permanent = false }, { source }) {
    const targets = [];
    for (const given of paths) {
      const target = fullPath(given);
      if (target.replace(/\\$/, '') === path.parse(target).root.replace(/\\$/, '')) {
        throw new ToolError('refused', `A whole drive or share will not be deleted: ${target}`);
      }
      targets.push({ target, type: typeOf(await required(target, lstat)) });
    }
    const where = permanent ? 'permanently' : 'to the Recycle Bin';
    return presentConfirmation(confirmations.request({
      key: JSON.stringify(['delete', permanent, targets.map((t) => t.target).sort()]),
      summary: `Delete ${targets.length} item(s) ${where}`,
      details: targets.map((t) => t.target).join('\n'),
      source,
      execute: async () => {
        for (const { target, type } of targets) {
          const info = await infoOf(target);
          if (!info || typeOf(info) !== type) {
            throw new Error(`Nothing was deleted: ${target} changed after the request.`);
          }
        }
        const deleted = [];
        for (const { target } of targets) {
          try {
            if (permanent) await rm(target, { recursive: true });
            else await trash(target);
          } catch (error) {
            const done = deleted.length ? `Already deleted: ${deleted.join(', ')}.` : 'Nothing was deleted.';
            throw new Error(`Could not delete ${target}: ${error.message}. ${done}`);
          }
          deleted.push(target);
        }
        return { deleted, permanent };
      },
    }), chatConfirm());
  }

  async function receive({ path: given, url, overwrite: replace = false }) {
    const target = fullPath(given);
    if (!/^https:\/\//i.test(url)) throw new ToolError('bad_args', 'Only https addresses are accepted.');
    await checkTarget(target, replace);
    const response = await fetchImpl(url);
    if (!response.ok) throw new ToolError('failed', `The download answered ${response.status}.`);
    if (response.url && !response.url.startsWith('https://')) {
      throw new ToolError('refused', 'The download was redirected to an address that is not https.');
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      throw new ToolError('too_large', `The file is larger than ${maxBytes} bytes.`);
    }
    return saveStream(target, response.body ?? [], { overwrite: replace, maxBytes });
  }

  return [
    {
      name: 'list_dir',
      description: 'List the files and folders in a folder.',
      input: { path: z.string() },
      async run(args) {
        const folder = fullPath(args.path);
        if (!(await required(folder)).isDirectory()) throw new ToolError('bad_args', `Not a folder: ${folder}`);
        const found = await readdir(folder, { withFileTypes: true });
        const entries = await Promise.all(found.slice(0, 2000).map(async (item) => {
          const info = await infoOf(path.join(folder, item.name)).catch(() => null);
          return {
            name: item.name,
            type: info ? typeOf(info) : 'unknown',
            size: info?.size ?? null,
            modified: info?.mtime.toISOString() ?? null,
          };
        }));
        return { path: folder, total: found.length, truncated: found.length > entries.length, entries };
      },
    },
    {
      name: 'search_files',
      description: 'Find files and folders by name under a folder. The pattern is part of a name, '
        + 'or uses * and ?.',
      input: {
        root: z.string(),
        pattern: z.string().min(1),
        max_results: z.number().int().min(1).max(1000).optional(),
      },
      async run({ root, pattern, max_results = 200 }) {
        const start = fullPath(root);
        if (!(await required(start)).isDirectory()) throw new ToolError('bad_args', `Not a folder: ${start}`);
        const fits = matcher(pattern);
        const results = [];
        const queue = [start];
        const deadline = Date.now() + SEARCH_MS;
        let incomplete = false;
        for (let i = 0; i < queue.length && !incomplete; i++) {
          const items = await readdir(queue[i], { withFileTypes: true }).catch(() => []);
          for (const item of items) {
            const full = path.join(queue[i], item.name);
            if (fits(item.name)) results.push(full);
            if (item.isDirectory() && !item.isSymbolicLink()) queue.push(full);
            if (results.length >= max_results) {
              incomplete = true;
              break;
            }
          }
          if (Date.now() > deadline) incomplete = true;
        }
        return {
          matches: results,
          incomplete,
          ...(incomplete && { message: 'Stopped early. Search a smaller folder or use run_command.' }),
        };
      },
    },
    {
      name: 'read_file',
      description: 'Read part of a file as text (utf8) or base64. Use next_offset to read on.',
      input: {
        path: z.string(),
        offset: z.number().int().min(0).optional(),
        length: z.number().int().min(4).max(MAX_READ).optional(),
        encoding: z.enum(['utf8', 'base64']).optional(),
      },
      async run({ path: given, offset = 0, length = MAX_READ, encoding = 'utf8' }) {
        const file = fullPath(given);
        const info = await required(file);
        if (!info.isFile()) throw new ToolError('bad_args', `Not a file: ${file}`);
        const handle = await open(file, 'r');
        try {
          const buffer = Buffer.alloc(Math.min(length, Math.max(0, info.size - offset)));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
          let data = buffer.subarray(0, bytesRead);
          if (encoding === 'utf8' && offset + data.length < info.size) data = data.subarray(0, wholeLetters(data));
          const end = offset + data.length;
          return {
            path: file,
            size: info.size,
            offset,
            next_offset: end < info.size ? end : null,
            encoding,
            content: data.toString(encoding),
          };
        } finally {
          await handle.close();
        }
      },
    },
    {
      name: 'write_file',
      description: 'Write a file. Set overwrite to replace an existing file, or append to add to it.',
      input: {
        path: z.string(),
        content: z.string(),
        encoding: z.enum(['utf8', 'base64']).optional(),
        overwrite,
        append: z.boolean().optional(),
      },
      async run({ path: given, content, encoding = 'utf8', overwrite: replace = false, append = false }) {
        const file = fullPath(given);
        if (encoding === 'base64' && !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(content)) {
          throw new ToolError('bad_args', 'content is not valid base64.');
        }
        const data = Buffer.from(content, encoding);
        await checkTarget(file, replace || append);
        await mkdir(path.dirname(file), { recursive: true });
        if (append) await appendFile(file, data);
        else await writeFile(file, data, { flag: replace ? 'w' : 'wx' });
        return { path: file, bytes_written: data.length };
      },
    },
    {
      name: 'copy_path',
      description: 'Copy a file or folder. "to" is the full new path, not the folder to put it in.',
      input: { from: z.string(), to: z.string(), overwrite },
      async run(args) {
        const from = fullPath(args.from);
        const to = fullPath(args.to);
        const source = await required(from, lstat);
        if (sameFile(source, await infoOf(to))) {
          throw new ToolError('bad_args', 'from and to are the same item.');
        }
        await checkTarget(to, args.overwrite);
        await mkdir(path.dirname(to), { recursive: true });
        await cp(from, to, { recursive: true, force: true, verbatimSymlinks: true });
        return { from, to };
      },
    },
    {
      name: 'move_path',
      description: 'Move or rename a file or folder. "to" is the full new path.',
      input: { from: z.string(), to: z.string(), overwrite },
      async run(args) {
        const from = fullPath(args.from);
        const to = fullPath(args.to);
        const source = await required(from, lstat);
        const target = await infoOf(to);
        // Renaming only the letter case targets the same item.
        if (!sameFile(source, target)) {
          const existing = await checkTarget(to, args.overwrite);
          if (existing?.isDirectory()) await rmdir(to); // only succeeds when empty
        }
        await mkdir(path.dirname(to), { recursive: true });
        try {
          await rename(from, to);
        } catch (error) {
          if (error.code !== 'EXDEV') throw error; // another drive: copy, then remove the original
          await cp(from, to, { recursive: true, force: true, verbatimSymlinks: true });
          await rm(from, { recursive: true });
        }
        return { from, to };
      },
    },
    {
      name: 'delete_path',
      description: 'Delete files or folders. Nothing is deleted until the user confirms. '
        + 'Items go to the Recycle Bin unless permanent is true.',
      input: { paths: z.array(z.string()).min(1).max(100), permanent: z.boolean().optional() },
      run: deletePaths,
    },
    {
      name: 'send_file',
      description: 'Get a download link (valid 10 minutes) for one file, to send it to the user.',
      input: { path: z.string() },
      async run(args) {
        const file = fullPath(args.path);
        const info = await required(file);
        if (!info.isFile()) throw new ToolError('bad_args', `Not a file: ${file}`);
        const publicUrl = getPublicUrl();
        if (!publicUrl) throw new ToolError('failed', 'The public address is not available.');
        const link = downloads.create(file);
        return { path: file, size: info.size, url: `${publicUrl}${link.urlPath}`, expires_at: link.expiresAt };
      },
    },
    {
      name: 'receive_file',
      description: 'Download an https address and save it as a file on the PC.',
      input: { path: z.string(), url: z.string(), overwrite },
      run: receive,
    },
  ];
}
