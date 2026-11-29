import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const STEP_MS = 250;
const MAX_DELAY_MS = 5000;

const digest = (text) => createHash('sha256').update(text).digest();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function generateKey() {
  return randomBytes(32).toString('base64url');
}

export function createAuth({ getKey, sleep = wait }) {
  let failures = 0;
  return {
    async check(header) {
      const given = /^Bearer (\S+)$/i.exec(header ?? '')?.[1];
      const key = getKey();
      if (given && key && timingSafeEqual(digest(given), digest(key))) {
        failures = 0;
        return true;
      }
      failures += 1;
      await sleep(Math.min(failures * STEP_MS, MAX_DELAY_MS));
      return false;
    },
  };
}
