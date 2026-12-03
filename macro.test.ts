import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, keyArgs, robotKey, CODES } from './macro.ts';

test('parse + keyArgs', () => {
  assert.deepEqual(parse('type hello  world\n\nkey Ctrl+C\nwait 50'), [
    { cmd: 'type', text: 'hello  world' },
    { cmd: 'key', keys: ['ctrl', 'c'] },
    { cmd: 'wait', ms: 50 },
  ]);
  assert.deepEqual(parse('key f10+a+0'), [{ cmd: 'key', keys: ['f10', 'a', '0'] }]);
  assert.deepEqual(['f10', 'a', '0'].map((k) => CODES[k]), [68, 30, 11]);
  assert.deepEqual(['ctrl', 'super', 'esc', 'minus', 'a', 'f5'].map(robotKey), ['control', 'command', 'escape', '-', 'a', 'f5']);
  assert.throws(() => parse('key toString'), /unknown key/);
  assert.deepEqual(keyArgs([29, 46]), ['29:1', '46:1', '46:0', '29:0']);
  assert.throws(() => parse('key ctrl+nope'), /unknown key/);
  assert.throws(() => parse('wait 99999'), /wait/);
  assert.throws(() => parse('rm -rf'), /unknown command/);
  assert.throws(() => parse(42), /string/);
});
