import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { parse, keyArgs, robotKey, CODES } from './macro.ts';

type Button = 'left' | 'right';
type Output = {
  type(text: string): Promise<unknown>;
  keys(keys: string[]): Promise<unknown>; // pressed in order, released in reverse
  move(dx: number, dy: number): Promise<unknown>;
  wheel(dx: number, dy: number): Promise<unknown>; // notches; +x right, +y up
  button(button: Button, down: boolean): Promise<unknown>;
};

const run = promisify(execFile);

// Linux: ydotool goes through /dev/uinput, so it works on Wayland (robotjs only drives X11)
const ydotool: Output = {
  type: (text) => run('ydotool', ['type', '--', text]),
  keys: (keys) => run('ydotool', ['key', ...keyArgs(keys.map((k) => CODES[k]))]),
  move: (dx, dy) => run('ydotool', ['mousemove', '-x', String(dx), '-y', String(dy)]),
  wheel: (dx, dy) => run('ydotool', ['mousemove', '--wheel', '-x', String(dx), '-y', String(dy)]),
  // 0x00 left, 0x01 right; 0x40 = press, 0x80 = release
  button: (b, down) => run('ydotool', ['click', `0x${((down ? 0x40 : 0x80) | (b === 'right' ? 1 : 0)).toString(16)}`]),
};

// Windows/macOS. macOS: allow the terminal running this under Privacy & Security > Accessibility, or input is dropped.
async function robotjs(): Promise<Output> {
  const m: any = await import('@jitsi/robotjs');
  const robot: typeof import('@jitsi/robotjs') = m.default ?? m;
  robot.setMouseDelay(0);
  // ponytail: scroll units per notch; Windows uses WHEEL_DELTA, macOS scrolls in pixels, tune if it feels off
  const NOTCH = process.platform === 'win32' ? 120 : 16;
  return {
    type: async (text) => robot.typeString(text),
    keys: async (keys) => {
      const names = keys.map(robotKey);
      names.forEach((k) => robot.keyToggle(k, 'down'));
      names.toReversed().forEach((k) => robot.keyToggle(k, 'up'));
    },
    move: async (dx, dy) => {
      const p = robot.getMousePos(); // robotjs only moves to absolute positions
      robot.moveMouse(p.x + dx, p.y + dy);
    },
    wheel: async (dx, dy) => robot.scrollMouse(-dx * NOTCH, dy * NOTCH), // robotjs: +x is left
    button: async (b, down) => robot.mouseToggle(down ? 'down' : 'up', b),
  };
}

const out = process.platform === 'linux' ? ydotool : await robotjs();

function delta(v: unknown) {
  if (!Number.isInteger(v) || Math.abs(v as number) > 1000) throw new Error('mouse delta must be an integer within ±1000');
  return v as number;
}

const routes: Record<string, (body: any) => Promise<unknown>> = {
  '/run': async ({ script }) => {
    for (const s of parse(script)) {
      if (s.cmd === 'type') await out.type(s.text);
      else if (s.cmd === 'key') await out.keys(s.keys);
      else await sleep(s.ms);
    }
  },
  '/mouse': ({ dx, dy, wheel }) => (wheel === true ? out.wheel : out.move)(delta(dx), delta(dy)),
  '/click': ({ button, down }) => {
    if (!['left', 'right'].includes(button) || typeof down !== 'boolean') throw new Error('click needs button left|right and down true|false');
    return out.button(button, down);
  },
};

createServer(async (req, res) => {
  const route = Object.hasOwn(routes, req.url ?? '') && routes[req.url!];
  // Requiring JSON forces a CORS preflight we never answer, so other websites can't drive this.
  if (req.method !== 'POST' || !route || !req.headers['content-type']?.startsWith('application/json')) {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) if ((body += chunk).length > 65536) return void res.writeHead(413).end();
  try {
    await route(JSON.parse(body) ?? {});
    res.writeHead(204).end();
  } catch (e) {
    res.writeHead(400).end((e as Error).message);
  }
}).listen(3001, '127.0.0.1', () => console.log(`server on 127.0.0.1:3001 (${process.platform === 'linux' ? 'ydotool' : 'robotjs'})`));
