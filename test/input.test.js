import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInputRunner } from '../src/core/input.js';
import { createRegistry } from '../src/core/registry.js';
import { inputTools, parseKeys } from '../src/core/tools/input.js';
import { fakeLog, tempDir } from './helpers.js';

function setup({ blocked = false } = {}) {
  const sent = [];
  const registry = createRegistry(inputTools({
    send: async (actions) => { sent.push(actions); return { width: 1920, height: 1080 }; },
    isBlocked: () => blocked,
  }), { log: fakeLog() });
  return { sent, call: (name, args) => registry.call(name, args, 'api') };
}

test('click moves first, then presses and releases the chosen button', async () => {
  const { sent, call } = setup();
  assert.ok((await call('mouse_click', { x: 10, y: 20 })).ok);
  assert.deepEqual(sent[0], [{ do: 'move', x: 10, y: 20 }, { do: 'mouse', flags: 2 }, { do: 'mouse', flags: 4 }]);
  await call('mouse_click', { x: 1, y: 1, button: 'right', double: true });
  assert.deepEqual(sent[1].filter((a) => a.do === 'mouse').map((a) => a.flags), [8, 16, 8, 16]);
});

test('move, drag and scroll', async () => {
  const { sent, call } = setup();
  await call('mouse_move', { x: 5, y: 6 });
  assert.deepEqual(sent[0], [{ do: 'move', x: 5, y: 6 }]);
  await call('mouse_drag', { from_x: 1, from_y: 2, to_x: 30, to_y: 40 });
  assert.deepEqual(sent[1].filter((a) => a.do !== 'sleep'), [
    { do: 'move', x: 1, y: 2 }, { do: 'mouse', flags: 2 }, { do: 'move', x: 30, y: 40 },
    { do: 'mouse', flags: 1 }, { do: 'mouse', flags: 4 },
  ]);
  await call('mouse_scroll', { x: 3, y: 3, amount: -2 });
  assert.deepEqual(sent[2].at(-1), { do: 'mouse', flags: 2048, data: -240 });
});

test('type_text keeps Arabic and newlines; too long or empty is refused', async () => {
  const { sent, call } = setup();
  await call('type_text', { text: 'مرحبا\nworld' });
  assert.deepEqual(sent[0], [{ do: 'text', text: 'مرحبا\nworld' }]);
  assert.equal((await call('type_text', { text: '' })).error.code, 'bad_args');
  assert.equal((await call('type_text', { text: 'x'.repeat(5001) })).error.code, 'bad_args');
});

test('press_keys holds modifiers and releases in reverse order', () => {
  assert.deepEqual(parseKeys('Ctrl+Shift+Esc').map((a) => [a.vk, a.flags]),
    [[17, 0], [16, 0], [27, 0], [27, 2], [16, 2], [17, 2]]);
  assert.deepEqual(parseKeys('delete').map((a) => [a.vk, a.flags]), [[46, 1], [46, 3]]);
  assert.deepEqual(parseKeys('alt+f4').map((a) => a.vk), [18, 115, 115, 18]);
  assert.deepEqual(parseKeys('a').map((a) => a.vk), [65, 65]);
  for (const bad of ['', 'ctrl+nothing', 'ctrl++', 'f13', '__proto__']) {
    assert.throws(() => parseKeys(bad), { code: 'bad_args' }, bad);
  }
});

test('input is refused while a deletion that only the PC may allow is waiting', async () => {
  const { sent, call } = setup({ blocked: true });
  const attempts = [['mouse_click', { x: 1, y: 1 }], ['press_keys', { keys: 'enter' }], ['type_text', { text: 'y' }]];
  for (const [name, args] of attempts) assert.equal((await call(name, args)).error.code, 'refused');
  assert.equal(sent.length, 0);
});

// Stands in for Windows' SendInput, so no real key is pressed: it writes down what it receives.
function fakeKeyboard(file, marker, accepts) {
  const real = /\[DllImport\("user32\.dll"\)\] static extern uint SendInput\([^\n]*/;
  const fake = `static int taken = 0;
  static uint SendInput(uint count, INPUT[] inputs, int size) {
    uint done = 0; System.Text.StringBuilder seen = new System.Text.StringBuilder();
    for (int i = 0; i < count && taken < ${accepts}; i++, taken++, done++) {
      KEYBDINPUT k = inputs[i].u.ki;
      if (k.dwFlags == 4) seen.Append((char)k.wScan);
      if (k.dwFlags == 0 && k.wVk == 13) seen.Append('\\n');
    }
    System.IO.File.AppendAllText(@"${file}", seen.ToString(), new System.Text.UTF8Encoding(false));
    return done;
  }`;
  return (script) => {
    assert.match(script, real);
    return `[IO.File]::WriteAllText('${marker}', 'fake')\n${script.replace(real, () => fake)}`;
  };
}

/**
 * A runner that cannot press real keys. NEVER hand text to a runner before this proof:
 * if the fake were ignored, the text would be typed into whatever window is open.
 */
async function fakeRunner(t, { accepts = 1_000_000 } = {}) {
  const dir = await tempDir(t);
  const seen = path.join(dir, 'typed.txt');
  const marker = path.join(dir, 'fake-in-use.txt');
  const send = createInputRunner({ tempDir: dir, adjust: fakeKeyboard(seen, marker, accepts), timeoutMs: 20_000 });
  await send([]); // no actions: harmless even with the real keyboard
  assert.ok(existsSync(marker), 'the fake keyboard is not in use, so nothing may be typed');
  return { send, typed: () => readFileSync(seen, 'utf8') };
}

test('the longest allowed text is typed completely and quickly', async (t) => {
  const { send, typed } = await fakeRunner(t);
  const text = `${'مرحبا hello 😀\n'.repeat(330)}`.slice(0, 4990);
  await send([{ do: 'text', text }]);
  assert.equal(typed(), text);
});

test('typing that Windows stops says how far it got', async (t) => {
  const { send } = await fakeRunner(t, { accepts: 300 });
  await assert.rejects(send([{ do: 'text', text: 'x'.repeat(400) }]), /after 150 of 400 characters/);
});

test('the real Windows helper loads, reports the screen size and accepts a zero mouse move', async (t) => {
  const send = createInputRunner({ tempDir: await tempDir(t) });
  const size = await send([{ do: 'mouse', flags: 1 }]);
  assert.ok(size.width > 0 && size.height > 0);
  await assert.rejects(send([{ do: 'move', x: size.width + 10, y: 0 }]), /outside the screen/);
});
