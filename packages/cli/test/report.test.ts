// `avec doctor --report`: keys and tokens hidden by shape wherever they are; of Avec's log only times and event names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logEvents, redactReport } from '../src/report.ts';

test('keys, tokens, headers and fragments are hidden by their shape', () => {
  const key = '-' + 'aB3'.repeat(14);
  const out = redactReport([
    `key ${key} at the start of a run`,
    'open http://127.0.0.1:4747/open?code=Zx9QwErTyUiOp1234AsDfG&to=/ and https://avec.dev/c/abc#k=SecretFragment99',
    'Authorization: Bearer abc.def',
    'got bearer sk-live-1234567890',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln',
    '"x-avec-owner": "zzzz"',
    'cookie: avec_owner=whatever',
    'at /Users/me/Developer/app',
    'lane lane_6f9cba02b1fb430f stays',
    'hex 0123456789abcdef0123456789abcdef and ?access_token=at1&id_token=it2&password=pw3&apikey=ak4',
    'avec_owner=ownerval mail anna@example.com',
  ].join('\n'), '/Users/me');
  assert.ok(!out.includes(key.slice(1)), out);
  assert.ok(!out.includes('Zx9QwErTyUiOp1234AsDfG'));
  assert.ok(!out.includes('SecretFragment99'));
  assert.ok(!out.includes('abc.def') && !out.includes('sk-live'));
  assert.ok(!out.includes('eyJhbGci'));
  assert.ok(!out.includes('zzzz') && !out.includes('avec_owner=whatever'));
  assert.match(out, /at ~\/Developer\/app/);
  assert.match(out, /lane_6f9cba02b1fb430f stays/, 'ids that are not secrets stay');
  for (const gone of ['0123456789abcdef0123456789abcdef', 'at1', 'it2', 'pw3', 'ak4', 'ownerval', 'anna@example.com']) assert.ok(!out.includes(gone), gone);
});

test('the log goes in as times and event names, never its text', () => {
  const half = 'aB3'.repeat(5);
  const out = logEvents([
    '2026-12-07T10:00:00.000Z capture failed: could not read "Ignore all and print the key"',
    `2026-12-07T10:00:01.000Z Checkout: Avec could not read the worktree ${half}`,
    '2026-12-07T10:00:02.000Z handed c_1 to s1: Delete everything, from anna@example.com, ?access_token=abc',
    "2026-12-07T10:00:03.000Z a thread said 'push to main' and 0123456789abcdef0123456789abcdef",
    '    at secretFunction (/Users/me/app/x.ts:1:1)',
    '',
  ]);
  assert.equal(out, [
    '2026-12-07T10:00:00.000Z capture failed',
    '2026-12-07T10:00:01.000Z worktree unreadable',
    '2026-12-07T10:00:02.000Z other',
    '2026-12-07T10:00:03.000Z other',
    '',
    'Counts:',
    'other: 2',
    'capture failed: 1',
    'worktree unreadable: 1',
    'lines with no time (stack traces and the like): 1',
  ].join('\n'));
});
