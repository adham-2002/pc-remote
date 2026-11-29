import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  desiredOn: false,
  startAtSignIn: true,
  keepAwake: true,
  defaultShell: 'powershell',
  claudeMode: 'auto',
  funnelPort: null,
  firstRunDone: false,
  chatConfirm: true,
};

const CHOICES = {
  defaultShell: ['powershell', 'cmd'],
  claudeMode: ['auto', 'bypassPermissions'],
};

function valid(key, value) {
  if (!Object.hasOwn(DEFAULTS, key)) return false;
  if (key === 'funnelPort') return value === null || (Number.isInteger(value) && value > 0 && value < 65_536);
  if (CHOICES[key]) return CHOICES[key].includes(value);
  return typeof value === typeof DEFAULTS[key];
}

const onlyValid = (values) => Object.fromEntries(
  Object.entries(values ?? {}).filter(([key, value]) => valid(key, value)),
);

export function createSettings(file) {
  let values = { ...DEFAULTS };
  try {
    values = { ...values, ...onlyValid(JSON.parse(readFileSync(file, 'utf8'))) };
  } catch {
    // missing or damaged: start from the defaults, with access Off
  }
  return {
    get: () => ({ ...values }),
    set(patch) {
      values = { ...values, ...onlyValid(patch) };
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(values, null, 2), 'utf8');
      renameSync(`${file}.tmp`, file);
      return { ...values };
    },
  };
}
