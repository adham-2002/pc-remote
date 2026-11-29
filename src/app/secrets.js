import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { generateKey } from '../core/auth.js';

/** The secret key, stored encrypted by Windows. `encryption` is Electron's safeStorage. */
export function createSecrets({ file, encryption }) {
  if (!encryption.isEncryptionAvailable()) {
    throw new Error('Windows cannot encrypt the key, so PC Remote will not run.');
  }

  function replace() {
    const next = generateKey();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, encryption.encryptString(next));
    renameSync(`${file}.tmp`, file);
    return next;
  }

  function load() {
    try {
      const saved = encryption.decryptString(readFileSync(file));
      return /^[A-Za-z0-9_-]{43}$/.test(saved) ? saved : null;
    } catch {
      return null; // missing or unreadable: make a new one
    }
  }

  let key = load() ?? replace();
  return {
    getKey: () => key,
    newKey() {
      key = replace();
      return key;
    },
  };
}
