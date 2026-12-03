import { useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { layout, read, type Reader } from './hid.ts';

// Generic Desktop: joystick, gamepad, multi-axis controller
const FILTERS = [4, 5, 8].map((usage) => ({ usagePage: 0x01, usage }));
const DEADZONE = 0.12; // ponytail: global stick deadzone, raise it if a worn stick spams CCs at rest
const NOTE_BASE = 36; // unmapped button i -> note 36+i
const CHORD = 5; // max notes per button
const VELOCITY = 100; // default per button
const CC_BASE = 1; // axis i -> CC 1+i

type Macro = { name: string; script: string; button: string }; // button '' = unbound
// Defaults for a DS4/Xbox-style pad: right stick moves, left stick scrolls, RB = left click, LB = right click.
// Axis/button names, '' = off. speed = px/s and scrollSpeed = wheel notches/s at full tilt.
const MOUSE = { x: 'A3', y: 'A4', speed: 1200, scrollX: 'A1', scrollY: 'A2', scrollSpeed: 10, left: 'B6', right: 'B5' };
type Mouse = typeof MOUSE;
type Live = { buttons: Reader[]; axes: Reader[]; values: number[] }; // values mutated in place by input reports

// Draws the live controller state once per frame from a ref, so input reports (~250/s) never re-render the app.
function PadView({ src }: { src: RefObject<Live | null> }) {
  const [, tick] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    let raf = requestAnimationFrame(function frame() {
      tick();
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const p = src.current;
  if (!p) return null;
  return (
    <>
      {p.buttons.map((r) => <span key={r.name} className={`chip ${p.values[r.slot] ? 'on' : ''}`}>{r.name}</span>)}
      <p>{p.axes.map((r) => `${r.name}: ${p.values[r.slot].toFixed(2)}`).join('  ')}</p>
    </>
  );
}

const post = (url: string, body: object) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// deadzone, rescaled so motion starts at 0, squared for fine control near center
const curve = (a: number) => (Math.abs(a) < DEADZONE ? 0 : Math.sign(a) * ((Math.abs(a) - DEADZONE) / (1 - DEADZONE)) ** 2);

// MIDI 60 = C4 (scientific pitch; Ableton/Yamaha call it C3)
const KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const OCTAVES = Array.from({ length: 11 }, (_, i) => i - 1); // -1..9
const note = (key: number, octave: number) => (octave + 1) * 12 + key; // over 127 for G#9 and up

// key + octave dropdowns for one note slot; null = unused
function NotePick({ n, onChange }: { n: number | null; onChange: (n: number | null) => void }) {
  const key = n === null ? null : n % 12;
  const octave = n === null ? 4 : Math.floor(n / 12) - 1;
  return (
    <>
      <select value={key ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : note(+e.target.value, octave))}>
        <option value="">—</option>
        {KEYS.map((name, i) => <option key={i} value={i} disabled={note(i, octave) > 127}>{name}</option>)}
      </select>
      <select value={octave} disabled={key === null} onChange={(e) => onChange(note(key!, +e.target.value))}>
        {OCTAVES.map((o) => <option key={o} value={o} disabled={key !== null && note(key, o) > 127}>{o}</option>)}
      </select>
    </>
  );
}

// ponytail: two buttons sharing a note: releasing either one stops it
const notesFor = (map: Record<string, (number | null)[]>, name: string, i: number) =>
  (map[name] ?? [NOTE_BASE + i]).filter((n): n is number => n !== null && n >= 0 && n < 128);

function useStored<T>(key: string, init: T) {
  const [v, setV] = useState<T>(() => JSON.parse(localStorage.getItem(key) ?? 'null') ?? init);
  useEffect(() => localStorage.setItem(key, JSON.stringify(v)), [key, v]);
  return [v, setV] as const;
}

export default function App() {
  const [macros, setMacros] = useStored<Macro[]>('hidMacros', [{ name: 'Copy', script: 'key ctrl+c', button: '' }]);
  const [outId, setOutId] = useStored('midiOut', '');
  const [channel, setChannel] = useStored('midiChannel', 0);
  const [noteMap, setNoteMap] = useStored<Record<string, (number | null)[]>>('noteMap', {}); // button name -> CHORD slots
  const [velocity, setVelocity] = useStored<Record<string, number>>('velocity', {}); // button name -> 1..127
  const [storedMouse, setMouse] = useStored<Partial<Mouse>>('mouse', MOUSE);
  const mouse = { ...MOUSE, ...storedMouse }; // fills settings added since it was saved
  const [on, setOn] = useStored('enabled', { mouse: true, midi: true, macros: true });
  const [midi, setMidi] = useState<MIDIAccess | null>(null);
  const [device, setDevice] = useState<HIDDevice | null>(null);
  const [pad, setPad] = useState<{ buttons: string[]; axes: string[] } | null>(null); // names only, set on connect
  const liveView = useRef<Live | null>(null);
  const [log, setLog] = useState('');
  const [, rerender] = useReducer((x: number) => x + 1, 0);

  // the report handler reads this instead of re-subscribing on every change
  const live = useRef({ macros, out: undefined as MIDIOutput | undefined, channel, mouse: null as Mouse | null, noteMap, velocity });
  live.current = {
    macros: on.macros ? macros : [],
    out: on.midi ? midi?.outputs.get(outId) : undefined,
    channel,
    noteMap,
    velocity,
    mouse: on.mouse ? mouse : null,
  };

  const toggle = (k: keyof typeof on, label: string) => (
    <h2>
      <label>
        <input type="checkbox" checked={on[k]} onChange={(e) => {
          // all notes off, so held buttons don't leave notes hanging
          if (k === 'midi' && !e.target.checked) midi?.outputs.get(outId)?.send([0xb0 | channel, 123, 0]);
          // release clicks, so a held button doesn't leave the mouse button stuck down
          if (k === 'mouse' && !e.target.checked) ['left', 'right'].forEach((button) => post('/click', { button, down: false }));
          setOn({ ...on, [k]: e.target.checked });
        }} /> {label}
      </label>
    </h2>
  );

  const runMacro = (m: Macro) =>
    post('/run', { script: m.script })
      .then(async (r) => setLog(r.ok ? `ran "${m.name}"` : `"${m.name}": ${await r.text()}`))
      .catch((e) => setLog(`server unreachable: ${e.message}`));

  const report = (what: string) => (p: Promise<Response>) =>
    p.then(async (r) => r.ok || setLog(`${what}: ${await r.text()}`), (e) => setLog(`server unreachable: ${e.message}`));

  const open = (d: HIDDevice) =>
    (d.opened ? Promise.resolve() : d.open()).then(() => setDevice(d), (e) => setLog(`open ${d.productName}: ${e.message}`));

  const connect = () =>
    navigator.hid.requestDevice({ filters: FILTERS }).then(([d]) => d && open(d), (e) => setLog(e.message));

  useEffect(() => {
    if (!navigator.requestMIDIAccess) setLog('Web MIDI not supported in this browser');
    else navigator.requestMIDIAccess().then((m) => {
      m.onstatechange = rerender;
      setMidi(m);
    }, (e) => setLog(`MIDI: ${e.message}`));

    if (!navigator.hid) return setLog('WebHID not supported: use Chrome/Chromium');
    navigator.hid.getDevices().then(([d]) => d && open(d)); // previously granted device
    navigator.hid.addEventListener('disconnect', (e) => setDevice((cur) => (cur === e.device ? null : cur)));
  }, []);

  useEffect(() => {
    setPad(null);
    liveView.current = null;
    if (!device) return;
    const { byReport, all } = layout(device.collections);
    if (!all.length) setLog(`${device.productName}: no inputs found in its report descriptor`);
    const buttons = all.filter((r) => r.kind !== 'axis');
    const axes = all.filter((r) => r.kind === 'axis');
    const values = all.map(() => 0);
    liveView.current = { buttons, axes, values };
    setPad({ buttons: buttons.map((r) => r.name), axes: axes.map((r) => r.name) });
    const prevCC: number[] = [];
    // what each held button turned on, so release turns off exactly that even if the mapping changed meanwhile
    const sounding = new Map<string, () => void>();
    // sub-unit remainder; also holds motion while the previous request is in flight
    const move = { x: 0, y: 0, busy: false }, wheel = { x: 0, y: 0, busy: false };
    let last = performance.now();
    const drive = (m: typeof move, vx: number, vy: number, dt: number, body: (dx: number, dy: number) => object) => {
      m.x += vx * dt;
      m.y += vy * dt;
      const dx = Math.trunc(m.x), dy = Math.trunc(m.y);
      if ((!dx && !dy) || m.busy) return;
      m.x -= dx;
      m.y -= dy;
      m.busy = true;
      report('mouse')(post('/mouse', body(dx, dy))).finally(() => (m.busy = false));
    };

    device.oninputreport = (e) => {
      const readers = byReport.get(e.reportId);
      if (!readers) return;
      const was = buttons.map((r) => values[r.slot]);
      read(e.data, readers, values);
      const { macros, out, channel, mouse, noteMap, velocity } = live.current;
      buttons.forEach((r, i) => {
        const p = values[r.slot];
        if (p === was[i]) return;
        if (p && out) {
          const notes = notesFor(noteMap, r.name, i);
          notes.forEach((n) => out.send([0x90 | channel, n, velocity[r.name] ?? VELOCITY]));
          sounding.set(r.name, () => notes.forEach((n) => out.send([0x80 | channel, n, 0])));
        } else if (!p) {
          sounding.get(r.name)?.();
          sounding.delete(r.name);
        }
        if (p) macros.filter((m) => m.button === r.name).forEach(runMacro);
        for (const button of ['left', 'right'] as const) {
          if (mouse?.[button] === r.name) report('click')(post('/click', { button, down: !!p }));
        }
      });
      axes.forEach((r, i) => {
        const a = values[r.slot];
        const v = Math.round(((Math.abs(a) < DEADZONE ? 0 : a) + 1) * 63.5);
        if (v !== prevCC[i] && CC_BASE + i < 120) out?.send([0xb0 | channel, CC_BASE + i, (prevCC[i] = v)]);
      });

      // ponytail: reports are the clock (timers get throttled in background tabs); fine for pads that report
      // continuously like the DS4, a pad that only reports on change stops the cursor while the stick is held still
      const now = performance.now();
      const dt = Math.min(now - last, 100) / 1000;
      last = now;
      if (mouse) {
        const axis = (name: string) => curve(values[axes.find((r) => r.name === name)?.slot ?? -1] ?? 0);
        drive(move, axis(mouse.x) * mouse.speed, axis(mouse.y) * mouse.speed, dt, (dx, dy) => ({ dx, dy }));
        // stick up is negative, wheel up is positive
        drive(wheel, axis(mouse.scrollX) * mouse.scrollSpeed, -axis(mouse.scrollY) * mouse.scrollSpeed, dt,
          (dx, dy) => ({ dx, dy, wheel: true }));
      }

    };
    return () => {
      device.oninputreport = null;
    };
  }, [device]);

  // dropdown of the pad's axes or buttons; keeps the saved choice listed while no pad is connected
  const pick = (k: 'x' | 'y' | 'scrollX' | 'scrollY' | 'left' | 'right', from: 'axes' | 'buttons') => (
    <label>
      {k}{' '}
      <select value={mouse[k]} onChange={(e) => setMouse({ ...mouse, [k]: e.target.value })}>
        <option value="">off</option>
        {[...new Set([...(pad?.[from] ?? []), mouse[k]].filter(Boolean))].map((n) => <option key={n}>{n}</option>)}
      </select>
    </label>
  );

  const update = (i: number, patch: Partial<Macro>) => setMacros(macros.map((m, j) => (j === i ? { ...m, ...patch } : m)));

  return (
    <>
      <h1>panihid</h1>

      <section>
        <h2>Controller</h2>
        {device ? <p>{device.productName} <button onClick={() => device.close().then(() => setDevice(null))}>Disconnect</button></p>
          : <p><button onClick={connect}>Connect controller (WebHID)</button></p>}
        <PadView src={liveView} />
      </section>

      <section>
        {toggle('mouse', 'Mouse')}
        <p>
          move {pick('x', 'axes')} {pick('y', 'axes')}{' '}
          <input type="range" min={100} max={4000} step={100} value={mouse.speed} onChange={(e) => setMouse({ ...mouse, speed: +e.target.value })} /> {mouse.speed} px/s
        </p>
        <p>
          scroll {pick('scrollX', 'axes')} {pick('scrollY', 'axes')}{' '}
          <input type="range" min={1} max={40} value={mouse.scrollSpeed} onChange={(e) => setMouse({ ...mouse, scrollSpeed: +e.target.value })} /> {mouse.scrollSpeed} notches/s
        </p>
        <p>left click {pick('left', 'buttons')} right click {pick('right', 'buttons')}</p>
      </section>

      <section>
        {toggle('midi', 'MIDI out')}
        <select value={outId} onChange={(e) => setOutId(e.target.value)}>
          <option value="">off</option>
          {[...(midi?.outputs.values() ?? [])].map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </select>{' '}
        channel{' '}
        <select value={channel} onChange={(e) => setChannel(+e.target.value)}>
          {Array.from({ length: 16 }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
        </select>
        <p>Axis n → CC {CC_BASE}+n (in the order shown above). Each button plays up to {CHORD} notes (— = unused).</p>
        {pad ? (
          <table>
            <thead>
              <tr>
                <th>Button</th>
                {Array.from({ length: CHORD }, (_, k) => <th key={k}>Note {k + 1}</th>)}
                <th>Velocity</th>
              </tr>
            </thead>
            <tbody>
              {pad.buttons.map((name, i) => {
                const slots = Array.from({ length: CHORD }, (_, k) => (noteMap[name] ?? [NOTE_BASE + i])[k] ?? null);
                return (
                  <tr key={name}>
                    <td>{name}</td>
                    {slots.map((n, k) => (
                      <td key={k}>
                        <NotePick n={n} onChange={(v) => setNoteMap({ ...noteMap, [name]: slots.with(k, v) })} />
                      </td>
                    ))}
                    <td>
                      <input type="range" min={1} max={127} value={velocity[name] ?? VELOCITY}
                        onChange={(e) => setVelocity({ ...velocity, [name]: +e.target.value })} /> {velocity[name] ?? VELOCITY}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p>Connect a controller to map its buttons.</p>}
      </section>

      <section>
        {toggle('macros', 'Macros')}
        <p>One per line: <code>type hello</code> <code>key ctrl+shift+t</code> <code>wait 100</code></p>
        {macros.map((m, i) => (
          <div key={i} className="macro">
            <div>
              <input value={m.name} onChange={(e) => update(i, { name: e.target.value })} />{' '}
              on{' '}
              <select value={m.button} onChange={(e) => update(i, { button: e.target.value })}>
                <option value="">—</option>
                {[...new Set([...(pad?.buttons ?? []), m.button].filter(Boolean))].map((b) => <option key={b}>{b}</option>)}
              </select>{' '}
              <button onClick={() => runMacro(m)}>Run</button>{' '}
              <button onClick={() => setMacros(macros.filter((_, j) => j !== i))}>Delete</button>
            </div>
            <textarea value={m.script} onChange={(e) => update(i, { script: e.target.value })} />
          </div>
        ))}
        <p><button onClick={() => setMacros([...macros, { name: 'New macro', script: '', button: '' }])}>Add macro</button></p>
      </section>

      <p>{log}</p>
    </>
  );
}
