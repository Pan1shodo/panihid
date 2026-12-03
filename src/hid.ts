// Generic HID gamepad parsing from the report descriptor WebHID exposes in device.collections.
// Every reader yields one value per report: buttons/hat directions 0|1, axes -1..1.

export type Reader = {
  kind: 'button' | 'axis' | 'hat';
  name: string;
  slot: number; // index into the shared values array
  offset: number; // bit offset in the report (report ID byte excluded)
  size: number;
  min: number;
  max: number;
  dir?: number; // hat: 0=up 1=right 2=down 3=left
};

const HAT = 0x10039; // Generic Desktop / Hat Switch
const HAT_DIRS = ['Up', 'Right', 'Down', 'Left'];

export function layout(collections: HIDCollectionInfo[]) {
  const byReport = new Map<number, Reader[]>();
  const all: Reader[] = [];
  let buttons = 0, axes = 0;
  for (const c of collections) {
    for (const report of c.inputReports ?? []) {
      const readers: Reader[] = [];
      let offset = 0;
      for (const it of report.items ?? []) {
        const size = it.reportSize ?? 0;
        for (let k = 0; k < (it.reportCount ?? 0); k++, offset += size) {
          const usage = it.isRange ? (it.usageMinimum ?? 0) + k : (it.usages?.[k] ?? it.usages?.at(-1) ?? 0);
          const page = usage >>> 16;
          if (it.isConstant || page >= 0xff00) continue; // padding / vendor data
          const base = { offset, size, min: it.logicalMinimum ?? 0, max: it.logicalMaximum ?? 0 };
          // ponytail: assumes one hat; a second would reuse Up/Right/Down/Left names
          if (usage === HAT) HAT_DIRS.forEach((name, dir) => readers.push({ ...base, kind: 'hat', name, dir, slot: 0 }));
          else if (page === 9 || size === 1) readers.push({ ...base, kind: 'button', name: `B${++buttons}`, slot: 0 });
          else readers.push({ ...base, kind: 'axis', name: `A${++axes}`, slot: 0 });
        }
      }
      for (const r of readers) {
        r.slot = all.length;
        all.push(r);
      }
      byReport.set(report.reportId ?? 0, readers);
    }
  }
  return { byReport, all };
}

function bits(view: DataView, offset: number, size: number) {
  let v = 0;
  for (let i = 0; i < size; i++) {
    const b = offset + i;
    if (b >> 3 < view.byteLength && (view.getUint8(b >> 3) >> (b & 7)) & 1) v += 2 ** i;
  }
  return v;
}

export function read(view: DataView, readers: Reader[], values: number[]) {
  for (const r of readers) {
    let v = bits(view, r.offset, r.size);
    if (r.min < 0 && v >= 2 ** (r.size - 1)) v -= 2 ** r.size;
    if (r.kind === 'button') values[r.slot] = v ? 1 : 0;
    else if (r.kind === 'axis') values[r.slot] = r.max > r.min ? ((v - r.min) / (r.max - r.min)) * 2 - 1 : 0;
    else {
      const d = v - r.min; // 0..7 clockwise from up, anything else = centered
      const hit = [[7, 0, 1], [1, 2, 3], [3, 4, 5], [5, 6, 7]][r.dir!];
      values[r.slot] = d >= 0 && d <= 7 && hit.includes(d) ? 1 : 0;
    }
  }
}
