// The room works out SHA-256 in plain code, the Mac with Node's: both must give the same answer, to the bit.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { sha256Hex } from '../src/sha256.ts';

const node = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

test('it gives the standard answers', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  assert.equal(
    sha256Hex('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'),
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
  );
  assert.equal(sha256Hex('a'.repeat(1_000_000)), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});

test('it agrees with Node on every length around a block edge, on long text and on text that is not ASCII', () => {
  for (let n = 0; n <= 200; n++) {
    const text = 'x'.repeat(n);
    assert.equal(sha256Hex(text), node(text), `length ${n}`);
  }
  const pieces = ['a', 'é', 'ß', '中', '文', '🙂', '👩‍💻', '\u0000', '\n', 'Ω', 'ŀ'];
  for (let round = 0; round < 50; round++) {
    const bytes = randomBytes(1 + (round * 97) % 5000);
    const text = Array.from(bytes, (b) => pieces[b % pieces.length]).join('') + bytes.toString('base64');
    assert.equal(sha256Hex(text), node(text), `round ${round}`);
  }
});
