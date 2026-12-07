import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeGroup, runsCode } from '../src/changes.ts';

test('what runs code on the Mac is marked: build and tool files, package code, server code; app source is not', () => {
  for (const p of ['.avec/map.json', 'package.json', 'ios/.xcode.env.local', 'node_modules/left-pad/index.js', 'node_modules/esbuild/install.js', 'app/api/users/route.ts', 'src/server/db.ts', 'middleware.ts', 'src/routes/+page.server.ts', '.env.local', 'App.xcodeproj/project.pbxproj', 'scripts/release.mjs'])
    assert.equal(runsCode(p), true, p);
  for (const p of ['Sources/ContentView.swift', 'src/components/Button.tsx', 'README.md', 'Assets.xcassets/logo.png'])
    assert.equal(runsCode(p), false, p);
  assert.equal(changeGroup('node_modules/left-pad/index.js'), 'packages');
  assert.equal(changeGroup('src/components/Button.tsx'), 'source');
});
