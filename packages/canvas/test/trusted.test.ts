import test from 'node:test';
import assert from 'node:assert/strict';
import { trustedLines, type DeviceListed } from '../src/model/trusted.ts';

const device = (id: string, more: Partial<DeviceListed> = {}): DeviceListed => ({ id, personId: 'p_ana', name: id, code: 'ABCD-EFGH', trusted: true, trustedAt: 1, owner: false, person: 'Ana', ...more });

test('only trusted browsers are listed: one to trust again first, then the owner’s, then by name', () => {
  const lines = trustedLines([
    device('Safari'),
    device('Offered', { trusted: false }),
    device('Arc', { owner: true, personId: 'p_me', person: 'Jip' }),
    device('Chrome', { trustAgain: true }),
  ]);
  assert.deepEqual(lines.map((l) => [l.name, l.who, l.trustAgain]), [['Chrome', 'Ana', true], ['Arc', 'Yours', false], ['Safari', 'Ana', false]]);
});

test('“Yours” comes from the owner flag only: someone named “Yours” reads and sorts as themselves', () => {
  const lines = trustedLines([device('Brave', { person: 'Yours' }), device('Zen', { owner: true, personId: 'p_me' })]);
  assert.deepEqual(lines.map((l) => [l.name, l.owner]), [['Zen', true], ['Brave', false]]);
  assert.equal(lines[1]!.who, 'Someone called “Yours”');
  assert.equal(lines[1]!.owner, false);
});

test('a person this Mac never heard named is an unknown person, told apart by the code', () => {
  const [line] = trustedLines([device('Edge', { person: undefined })]);
  assert.equal(line!.who, 'Unknown person');
  assert.equal(line!.unknown, true);
  assert.equal(trustedLines([device('Edge', { person: '  ' })])[0]!.unknown, true);
});

test('no trusted browser: nothing to list', () => {
  assert.deepEqual(trustedLines([device('x', { trusted: false })]), []);
});
