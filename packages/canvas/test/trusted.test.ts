import test from 'node:test';
import assert from 'node:assert/strict';
import { trustedLines, type DeviceListed } from '../src/model/trusted.ts';

const device = (id: string, more: Partial<DeviceListed> = {}): DeviceListed => ({ id, personId: 'p_ana', name: id, code: 'ABCD-EFGH', trusted: true, trustedAt: 1, owner: false, ...more });

test('only trusted browsers are listed: one to trust again first, then the owner’s, then by name', () => {
  const lines = trustedLines([
    device('Safari'),
    device('Offered', { trusted: false }),
    device('Arc', { owner: true, personId: 'p_me' }),
    device('Chrome', { trustAgain: true }),
  ], (id) => (id === 'p_ana' ? 'Ana' : 'Someone'));
  assert.deepEqual(lines.map((l) => [l.name, l.who, l.trustAgain]), [['Chrome', 'Ana', true], ['Arc', 'Yours', false], ['Safari', 'Ana', false]]);
});

test('no trusted browser: nothing to list', () => {
  assert.deepEqual(trustedLines([device('x', { trusted: false })], () => 'Someone'), []);
});
