// Spots commands that clearly delete. This guards against mistakes only:
// scripts, other programs or disguised commands get past it.

const POSITION = [
  '^',
  '[;&|({\\n\\r]',
  '(?:^|\\s)(?:-c|-command|/c|/k)\\s+["\']?',
  '(?:^|\\s)(?:do|else|then|xargs|sudo|call)\\s',
  '(?:^|\\s)if\\s+(?:/i\\s+)?(?:not\\s+)?exist\\s+(?:"[^"]*"|\\S+)\\s',
  // $result = Remove-Item x   (a quote after "=" starts a string, not a command)
  '\\$[\\w:.]+\\s*\\+?=\\s*(?=[^"\'\\s])',
].join('|');

const DELETE = new RegExp(
  `(?:${POSITION})\\s*[@&.]?\\s*["']?(?:Microsoft\\.PowerShell\\.Management\\\\)?`
  + '(remove-item|rmdir|erase|del|rd|rm|ri)'
  + '(?=$|[\\s;&|)}"\'/]|\\.exe\\b|`\\r?\\n)',
  'i',
);

/** The delete word found in the command, or null. */
export function findDeletion(command) {
  return DELETE.exec(command)?.[1] ?? null;
}
