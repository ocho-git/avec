// A release leaves Codex's program out; the first use fetches it and keeps it only if it matches the sha512 the
// release's own package-lock.json pins. A source checkout, which has it, fetches nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codexReady } from '../src/codex/fetch.ts';

const NAME = '@openai/codex-darwin-arm64';
const URL_ = 'https://registry.npmjs.org/@openai/codex/-/codex-0.0.1-darwin-arm64.tgz';

function setUp(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'avec-codex-fetch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const modules = join(root, 'install/node_modules');
  mkdirSync(join(modules, '@openai/codex/bin'), { recursive: true });
  // A stand-in for npm's package: package/package.json and the program.
  const src = join(root, 'src/package/vendor/aarch64-apple-darwin/bin');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(root, 'src/package/package.json'), '{"name":"@openai/codex","version":"0.0.1-darwin-arm64"}');
  writeFileSync(join(src, 'codex'), '#!/bin/sh\n');
  execFileSync('/usr/bin/tar', ['-czf', join(root, 'codex.tgz'), '-C', join(root, 'src'), 'package']);
  const tgz = readFileSync(join(root, 'codex.tgz'));
  const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`;
  const lock = (pin: string) => writeFileSync(join(root, 'install/package-lock.json'), JSON.stringify({ packages: { [`node_modules/${NAME}`]: { resolved: URL_, integrity: pin } } }));
  let asked = 0;
  const fetcher = (async (url: string) => { asked++; assert.equal(url, URL_); return new Response(tgz); }) as unknown as typeof fetch;
  return { root, modules, integrity, lock, fetcher, asked: () => asked, opts: { dir: join(root, 'home'), modules, lock: join(root, 'install/package-lock.json'), arch: 'arm64', fetch: fetcher } };
}

test('Codex’s program is fetched once, checked against the pinned sha512, and linked where Codex looks', async (t) => {
  const s = setUp(t);
  s.lock(s.integrity);
  const cli = await codexReady(s.opts);
  assert.equal(cli, join(s.modules, '@openai/codex/bin/codex.js'));
  const linked = join(s.modules, NAME);
  assert.ok(lstatSync(linked).isSymbolicLink());
  assert.ok(existsSync(join(linked, 'vendor/aarch64-apple-darwin/bin/codex')));
  await codexReady(s.opts);
  assert.equal(s.asked(), 1, 'there already: nothing fetched');
  // A new install of the same version links the kept copy without fetching again.
  rmSync(linked);
  await codexReady(s.opts);
  assert.equal(s.asked(), 1);
});

test('a download that does not match the pin is refused and nothing is kept or linked', async (t) => {
  const s = setUp(t);
  s.lock(`sha512-${createHash('sha512').update('something else').digest('base64')}`);
  await assert.rejects(codexReady(s.opts), /does not match the version this Avec pins/);
  assert.ok(!existsSync(join(s.modules, NAME)));
  assert.ok(!existsSync(join(s.root, 'home/codex')) || execFileSync('/bin/ls', [join(s.root, 'home/codex')], { encoding: 'utf8' }).trim() === '');
});

test('a pin from anywhere but npm’s own registry is not used', async (t) => {
  const s = setUp(t);
  writeFileSync(s.opts.lock, JSON.stringify({ packages: { [`node_modules/${NAME}`]: { resolved: 'https://example.com/codex.tgz', integrity: s.integrity } } }));
  await assert.rejects(codexReady(s.opts), /no pinned Codex program/);
  assert.equal(s.asked(), 0);
});
