import { randomBytes } from 'node:crypto';
import path from 'node:path';

/** Temporary download links: one file each, no key needed, short lived. */
export function createDownloads({ ttlMs = 600_000, now = Date.now } = {}) {
  const links = new Map();

  function dropExpired() {
    for (const [token, link] of links) if (link.expires <= now()) links.delete(token);
  }

  return {
    create(file) {
      dropExpired();
      const token = randomBytes(32).toString('base64url');
      const expires = now() + ttlMs;
      links.set(token, { file, expires });
      return {
        urlPath: `/d/${token}/${encodeURIComponent(path.basename(file))}`,
        expiresAt: new Date(expires).toISOString(),
      };
    },
    resolve(token) {
      dropExpired();
      return links.get(token)?.file ?? null;
    },
    clear: () => links.clear(),
  };
}
