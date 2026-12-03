// Macro script -> steps. One command per line:
//   type <text>      types text
//   key <combo>      presses a combo, e.g. ctrl+shift+t
//   wait <ms>        pauses (0-10000)

// Key names a script may use, with their Linux input-event-codes (what ydotool wants)
export const CODES: Record<string, number> = {
  esc: 1, minus: 12, equal: 13, backspace: 14, tab: 15, enter: 28, ctrl: 29, shift: 42,
  alt: 56, space: 57, capslock: 58, f11: 87, f12: 88, home: 102, up: 103, pageup: 104,
  left: 105, right: 106, end: 107, down: 108, pagedown: 109, insert: 110, delete: 111, super: 125,
};
const rows: [string, number][] = [['1234567890', 2], ['qwertyuiop', 16], ['asdfghjkl', 30], ['zxcvbnm', 44]];
for (const [keys, start] of rows) [...keys].forEach((k, i) => (CODES[k] = start + i));
for (let i = 1; i <= 10; i++) CODES[`f${i}`] = 58 + i;

// robotjs (Windows/macOS) uses the same names except these; letters and digits pass through as characters
const ROBOT: Record<string, string> = { esc: 'escape', ctrl: 'control', super: 'command', minus: '-', equal: '=' };
export const robotKey = (k: string) => ROBOT[k] ?? k;

export type Step = { cmd: 'type'; text: string } | { cmd: 'key'; keys: string[] } | { cmd: 'wait'; ms: number };

export function parse(script: unknown): Step[] {
  if (typeof script !== 'string') throw new Error('script must be a string');
  return script.split('\n').map((l) => l.trim()).filter(Boolean).map((line, i): Step => {
    const cmd = line.split(' ')[0];
    const arg = line.slice(cmd.length + 1);
    if (cmd === 'type') return { cmd, text: arg };
    if (cmd === 'wait') {
      const ms = Number(arg);
      if (!(ms >= 0 && ms <= 10000)) throw new Error(`line ${i + 1}: wait needs 0-10000 ms`);
      return { cmd, ms };
    }
    if (cmd === 'key') {
      const keys = arg.toLowerCase().split('+');
      const bad = keys.find((k) => !Object.hasOwn(CODES, k));
      if (bad !== undefined) throw new Error(`line ${i + 1}: unknown key "${bad}"`);
      return { cmd, keys };
    }
    throw new Error(`line ${i + 1}: unknown command "${cmd}"`);
  });
}

// press all in order, release in reverse: ctrl+c -> 29:1 46:1 46:0 29:0
export const keyArgs = (codes: number[]) => [...codes.map((c) => `${c}:1`), ...codes.toReversed().map((c) => `${c}:0`)];
