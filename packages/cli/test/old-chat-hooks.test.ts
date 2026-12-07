// An update never breaks a chat that is already open. Claude Code keeps that chat on its own copy of the plugin
// (`~/.claude/plugins/cache/avec/avec/<version>/`, kept 14 days after an update), so its hook scripts stay. What
// could break is the Node its hooks were pinned to: setup pins them to the release's `current` link, which every
// update moves to a release that is there, never to a release folder an update removes.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentSpecFor } from '../src/launch-agent.ts';
import { pinPluginNode } from '../src/plugin-node.ts';

test('an open chat’s pinned hooks still find a Node after one update, and after the next removes its release', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-old-chat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefix = join(dir, 'avec');
  const release = (name: string) => {
    const root = join(prefix, 'releases', name);
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin', 'node'), '#!/bin/sh\n', { mode: 0o755 });
    return root;
  };
  const moveCurrent = (to: string) => { rmSync(join(prefix, 'current'), { force: true }); symlinkSync(to, join(prefix, 'current')); };
  const r041 = release('avec-0.4.1-a'), r051 = release('avec-0.5.1-b'), r060 = release('avec-0.6.0-c');
  moveCurrent(r041);

  // Claude Code's copy of the 0.4.1 plugin, as 0.4.1's hooks.json had it, pinned by setup.
  const copy = join(dir, 'claude', 'plugins', 'cache', 'avec', 'avec', '0.4.1');
  mkdirSync(join(copy, 'hooks'), { recursive: true });
  writeFileSync(join(copy, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/hook.mjs" 4000' }] }] } }));
  const node = agentSpecFor({ kind: 'release', prefix }, { node: '/unused', script: '/unused' }, { home: dir, port: 4747, path: '/usr/bin' }).node;
  pinPluginNode(copy, { claude: node, codex: node });
  const pinned = () => /^"([^"]+)"/.exec(JSON.parse(readFileSync(join(copy, 'hooks', 'hooks.json'), 'utf8')).hooks.UserPromptSubmit[0].hooks[0].command)![1]!;
  assert.equal(pinned(), join(prefix, 'current', 'bin', 'node'), 'pinned to the link, not to the 0.4.1 folder');

  // One update: 0.4.1 is kept as `previous`. The next removes it (install-release.sh keeps current and previous only).
  moveCurrent(r051);
  assert.equal(realpathSync(pinned()), realpathSync(join(r051, 'bin', 'node')));
  moveCurrent(r060);
  rmSync(r041, { recursive: true });
  assert.ok(existsSync(pinned()), 'the old chat’s hooks still start');
  assert.equal(realpathSync(pinned()), realpathSync(join(r060, 'bin', 'node')));
});
