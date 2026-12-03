import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, read } from './hid.ts';

test('layout + read a typical gamepad report', () => {
  // report 1: 2x 8-bit signed axes, hat (4 bits) + 4 bits padding, 3 buttons + 5 bits padding
  // report 2: 1 button (guide), 7 bits padding
  const { byReport, all } = layout([{
    inputReports: [
      { reportId: 1, items: [
        { usages: [0x10030, 0x10031], reportSize: 8, reportCount: 2, logicalMinimum: -128, logicalMaximum: 127 },
        { usages: [0x10039], reportSize: 4, reportCount: 1, logicalMinimum: 0, logicalMaximum: 7 },
        { isConstant: true, reportSize: 4, reportCount: 1 },
        { isRange: true, usageMinimum: 0x90001, reportSize: 1, reportCount: 3, logicalMinimum: 0, logicalMaximum: 1 },
        { isConstant: true, reportSize: 5, reportCount: 1 },
      ] },
      { reportId: 2, items: [
        { usages: [0x90001], reportSize: 1, reportCount: 1, logicalMinimum: 0, logicalMaximum: 1 },
        { isConstant: true, reportSize: 7, reportCount: 1 },
      ] },
    ],
  }]);
  assert.deepEqual(all.map((r) => r.name), ['A1', 'A2', 'Up', 'Right', 'Down', 'Left', 'B1', 'B2', 'B3', 'B4']);
  assert.deepEqual(all.map((r) => r.slot), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const values: number[] = [];
  // X = -128, Y = 127, hat = 3 (down-right), buttons 1 and 3 pressed
  read(new DataView(new Uint8Array([0x80, 0x7f, 0x03, 0b101]).buffer), byReport.get(1)!, values);
  read(new DataView(new Uint8Array([1]).buffer), byReport.get(2)!, values);
  assert.deepEqual(values, [-1, 1, 0, 1, 1, 0, 1, 0, 1, 1]);

  // hat outside 0..7 = centered
  read(new DataView(new Uint8Array([0, 0, 0x0f, 0]).buffer), byReport.get(1)!, values);
  assert.deepEqual(values.slice(2, 6), [0, 0, 0, 0]);
});
