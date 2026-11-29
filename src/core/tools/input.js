import { z } from 'zod';
import { ToolError } from '../errors.js';

// Windows mouse flags: [down, up]
const BUTTONS = { left: [2, 4], right: [8, 16], middle: [32, 64] };
const WHEEL = 0x0800;
const NOTCH = 120;

const KEYS = new Map(Object.entries({
  ctrl: 17, control: 17, alt: 18, shift: 16, win: 91, enter: 13, tab: 9, esc: 27, escape: 27, space: 32,
  backspace: 8, delete: 46, insert: 45, home: 36, end: 35, pageup: 33, pagedown: 34,
  left: 37, up: 38, right: 39, down: 40,
}));
for (let i = 1; i <= 12; i++) KEYS.set(`f${i}`, 111 + i);
for (const letter of 'abcdefghijklmnopqrstuvwxyz0123456789') KEYS.set(letter, letter.toUpperCase().charCodeAt(0));
// These need the "extended key" flag.
const EXTENDED = new Set([33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91]);

/** "ctrl+shift+esc" as key presses, released in reverse order. */
export function parseKeys(keys) {
  const codes = keys.toLowerCase().split('+').map((name) => {
    const code = KEYS.get(name.trim());
    if (!code) throw new ToolError('bad_args', `Unknown key "${name}" in "${keys}".`);
    return code;
  });
  const press = (vk, up) => ({ do: 'key', vk, flags: (EXTENDED.has(vk) ? 1 : 0) + (up ? 2 : 0) });
  return [...codes.map((vk) => press(vk, false)), ...codes.toReversed().map((vk) => press(vk, true))];
}

export function inputTools({ send, isBlocked = () => false }) {
  const point = z.number().int().min(0).max(100_000);
  const move = (x, y) => ({ do: 'move', x, y });
  const mouse = (flags) => ({ do: 'mouse', flags });
  const pause = { do: 'sleep', ms: 100 };

  const tool = (name, description, input, actions) => ({
    name,
    description,
    input,
    async run(args) {
      if (isBlocked()) {
        throw new ToolError('refused', 'A deletion is waiting for confirmation on the PC. Mouse and keyboard are paused until the user answers.');
      }
      const screen = await send(actions(args));
      return { done: true, screen };
    },
  });

  return [
    tool('mouse_move', 'Move the mouse to a point on the main screen (pixels, as in screenshot).',
      { x: point, y: point }, ({ x, y }) => [move(x, y)]),
    tool('mouse_click', 'Click at a point on the main screen. Take a screenshot first to find the point.',
      { x: point, y: point, button: z.enum(['left', 'right', 'middle']).optional(), double: z.boolean().optional() },
      ({ x, y, button = 'left', double = false }) => {
        const [down, up] = BUTTONS[button];
        const click = [mouse(down), mouse(up)];
        return [move(x, y), ...click, ...(double ? click : [])];
      }),
    tool('mouse_drag', 'Drag with the left button from one point to another.',
      { from_x: point, from_y: point, to_x: point, to_y: point },
      (a) => [move(a.from_x, a.from_y), mouse(2), pause, move(a.to_x, a.to_y), mouse(1), pause, mouse(4)]),
    tool('mouse_scroll', 'Scroll at a point. A positive amount scrolls up, a negative one down.',
      { x: point, y: point, amount: z.number().int().min(-50).max(50) },
      ({ x, y, amount }) => [move(x, y), { do: 'mouse', flags: WHEEL, data: amount * NOTCH }]),
    tool('type_text', 'Type text into the program that has the keyboard focus.',
      { text: z.string().min(1).max(5000) }, ({ text }) => [{ do: 'text', text }]),
    tool('press_keys', 'Press a key or a combination, such as "enter", "ctrl+s" or "alt+tab".',
      { keys: z.string().min(1).max(100), repeat: z.number().int().min(1).max(50).optional() },
      ({ keys, repeat = 1 }) => Array(repeat).fill(parseKeys(keys)).flat()),
  ];
}
