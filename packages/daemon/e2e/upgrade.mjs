// npm run e2e:upgrade [-- --from v0.4.1] [-- --keep]: a release checked against the one before it, the way a user
// gets it. The previous tag and this commit (as committed) are each built by their own `npm run release` script in a
// scratch worktree, signed with a key made for this run only and deleted after, and served by a loopback stand-in for
// GitHub. The previous version is installed by its own installer and set up (a project, a thread, a picture, a turn),
// then updates itself with its own `avec update`: the data, keys, plugin, keep-alive and `avec rollback` are checked,
// and a fresh install through the new install.sh. All in scratch folders, on a stand-in launchctl, with Claude Code
// pointed at a scratch config: never the owner's Avec, launchd, data, Claude settings or release key.
// Older versions read no release address of their own, so their fetches to GitHub are sent to the stand-in by a
// preload (upgrade-redirect.mjs); their own code runs as it is.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const keep = process.argv.includes('--keep');
const arch = process.arch === 'x64' ? 'x64' : 'arm64';
const version = (root) => JSON.parse(readFileSync(join(root, 'packages/plugin/.claude-plugin/plugin.json'), 'utf8')).version;
const TO = version(repo);
const older = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };
const fromTag = arg('--from') ?? execFileSync('git', ['tag', '--sort=-v:refname'], { cwd: repo, encoding: 'utf8' }).split('\n').find((t) => /^v\d+\.\d+\.\d+$/.test(t) && older(t.slice(1), TO));
if (!fromTag) throw new Error(`No tag older than ${TO} to update from. Name one with --from.`);
const FROM = fromTag.replace(/^v/, '');
const is = (v, path) => new RegExp(`avec-${v.replace(/\./g, '\\.')}-`).test(path);

// Build both, each by its own release script, signed with a key made for this run.
const S = mkdtempSync(join(tmpdir(), 'avec-e2e-upgrade-'));
console.log(`Avec ${FROM} (${fromTag}) to ${TO} (this commit), in ${S}`);
const trees = { from: join(S, 'from'), to: join(S, 'to') };
const built = { from: join(S, 'out-from'), to: join(S, 'out-to') };
const keyDir = join(S, 'key'), keyFile = join(keyDir, 'signing-key.pem');
mkdirSync(keyDir, { mode: 0o700 });
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString().trim();
let cleaned = false;
/**
 * Stops every Avec this run started, synchronously, so it runs on Ctrl-C too: those the launchd stand-in keeps (its
 * records under the scratch folder) and each scratch home's own daemon, the friend's included.
 */
function killDaemons() {
  const launchd = join(S, 'launchd');
  for (const f of existsSync(launchd) ? readdirSync(launchd).filter((f) => f.endsWith('.json')) : []) { try { process.kill(JSON.parse(readFileSync(join(launchd, f), 'utf8')).pid, 'SIGKILL'); } catch {} }
  for (const home of ['home', 'friend']) { try { process.kill(Number(readFileSync(join(S, home, 'Library', 'Application Support', 'Avec', 'daemon.pid'), 'utf8')), 'SIGKILL'); } catch {} }
}
/** Stops this run's daemons, removes the key, the scratch worktrees (never left in the repository) and, unless --keep, the scratch folder. Once. */
function cleanUp() {
  if (cleaned) return;
  cleaned = true;
  killDaemons();
  rmSync(keyDir, { recursive: true, force: true });
  for (const tree of Object.values(trees)) if (existsSync(tree)) spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: repo });
  spawnSync('git', ['worktree', 'prune'], { cwd: repo });
  if (!keep) rmSync(S, { recursive: true, force: true });
}
// On every way out: a thrown check, a failed build, Ctrl-C, a kill.
process.on('exit', cleanUp);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
function build(tree, ref, out) {
  execFileSync('git', ['worktree', 'add', '--detach', tree, ref], { cwd: repo, stdio: 'ignore' });
  // For the test that every way out cleans up: the worktrees made, nothing built.
  if (process.argv.includes('--fail-after-worktree')) return;
  execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: tree, stdio: 'ignore' });
  const keyTs = join(tree, 'packages/daemon/src/release-key.ts');
  // A version that signs its releases is given this run's key, in its own scratch copy, committed there only (a
  // detached worktree, never a branch): its release script builds only what is committed.
  if (existsSync(keyTs) && readFileSync(join(tree, 'scripts/package-release.mjs'), 'utf8').includes('RELEASE_PUBLIC_KEY')) {
    writeFileSync(keyTs, readFileSync(keyTs, 'utf8').replace(/^export const RELEASE_PUBLIC_KEY: string \| undefined = .*;$/m, `export const RELEASE_PUBLIC_KEY: string | undefined = ${JSON.stringify(publicPem + '\n')};`));
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '-qam', 'e2e:upgrade test key only'], { cwd: tree });
  }
  const r = spawnSync(process.execPath, ['scripts/package-release.mjs', out], { cwd: tree, encoding: 'utf8', env: { ...process.env, HOME: join(S, 'build-home'), AVEC_RELEASE_KEY: keyFile } });
  if (r.status !== 0) throw new Error(`Building ${ref} failed:\n${(r.stdout + r.stderr).trim().split('\n').slice(-8).join('\n')}`);
}
mkdirSync(join(S, 'build-home'));
try {
  build(trees.from, fromTag, built.from);
  build(trees.to, 'HEAD', built.to);
} catch (error) { cleanUp(); throw error; }
// For that test: a check failing after the builds, outside any try, as a missing tool or a wrong path would.
if (process.argv.includes('--fail-after-worktree')) throw new Error('Stopped after the worktrees, as asked.');

const home = join(S, 'home'), bin = join(S, 'bin'), avecHome = join(home, 'Library', 'Application Support', 'Avec'), prefix = join(home, '.local', 'share', 'avec'), app = join(S, 'app');
for (const d of [home, bin, app]) mkdirSync(d, { recursive: true });
writeFileSync(join(bin, 'launchctl'), `#!/bin/sh\nexec "${process.execPath}" "${repo}packages/cli/test/fixtures/fake-launchctl.mjs" "$@"\n`); chmodSync(join(bin, 'launchctl'), 0o755);
const PATH = `${bin}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`;
const which = execFileSync('/bin/sh', ['-c', 'command -v launchctl'], { env: { PATH }, encoding: 'utf8' }).trim();
if (which !== join(bin, 'launchctl')) throw new Error(`launchctl resolves to ${which}`);
if (avecHome === join(userInfo().homedir, 'Library', 'Application Support', 'Avec')) throw new Error('real home');

// The stand-in for GitHub.
let latest = FROM;
const out = { [FROM]: built.from, [TO]: built.to };
const assets = (v) => readdirSync(out[v]).map((name) => ({ name, browser_download_url: `https://github.com/ocho-git/avec/releases/download/v${v}/${name}` }));
const gh = createServer((req, res) => {
  const u = req.url ?? '';
  if (u === '/repos/ocho-git/avec/releases/latest') return void res.end(JSON.stringify({ tag_name: `v${latest}`, html_url: `https://github.com/ocho-git/avec/releases/tag/v${latest}`, assets: assets(latest) }));
  const m = /^\/ocho-git\/avec\/releases\/download\/v([\d.]+)\/(.+)$/.exec(u);
  if (m && out[m[1]] && existsSync(join(out[m[1]], m[2]))) return void res.end(readFileSync(join(out[m[1]], m[2])));
  // The stand-in room, for the share seeded below: who the Mac is linked for, by its token.
  if (u === '/api/host/owner') {
    room.asked.push(req.headers.authorization ?? '');
    if (req.headers.authorization !== 'Bearer tok_upgrade') return void res.writeHead(401).end();
    return void res.end(JSON.stringify({ canvas: 'cv_upgrade', owner: { id: 'p_upgrade_owner', name: 'Owner' } }));
  }
  res.writeHead(404).end();
});
// It only notes that the Mac dialed its socket: no welcome, so nothing is copied either way.
const room = { asked: [], dialed: [] };
gh.on('upgrade', (req, socket) => { room.dialed.push(req.url ?? ''); socket.destroy(); });
await new Promise((r) => gh.listen(0, '127.0.0.1', r));
const port = 47000 + Math.floor(Math.random() * 900);
const env = {
  HOME: home, PATH, USER: userInfo().username, LANG: 'en_US.UTF-8', TMPDIR: process.env.TMPDIR,
  AVEC_HOME: avecHome, AVEC_PORT: String(port), AVEC_NO_UPDATE_CHECK: '1', AVEC_TEST_GUARD: '1',
  AVEC_LAUNCHCTL: join(bin, 'launchctl'), FAKE_LAUNCHD: join(S, 'launchd'),
  NODE_OPTIONS: `--import=${fileURLToPath(new URL('./upgrade-redirect.mjs', import.meta.url))}`, AVEC_TEST_GH: String(gh.address().port),
  CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
};
// Async: the stand-in for GitHub answers from this same process.
const avec = (args, opts = {}) => new Promise((resolve) => {
  const child = spawn(join(prefix, 'bin', 'avec'), args, { env, cwd: opts.cwd ?? app, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), 300_000);
  child.on('close', (status) => { clearTimeout(timer); resolve({ status, out }); });
});
const base = `http://127.0.0.1:${port}`;
const health = () => fetch(`${base}/health`).then((r) => r.json(), () => undefined);
const results = [];
const check = (ok, line, detail = '') => { results.push(`${ok ? 'ok  ' : 'FAIL'} ${line}${!ok && detail ? `\n       ${String(detail).trim().split('\n').slice(-6).join('\n       ')}` : ''}`); console.log(results.at(-1)); };
const calls = () => { try { return readFileSync(join(S, 'launchd', 'calls'), 'utf8').trim().split('\n'); } catch { return []; } };
const ownerKey = () => readFileSync(join(avecHome, 'owner-key'), 'utf8').trim();
async function replay() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/sync`, { headers: { cookie: `avec_owner=${ownerKey()}`, 'x-avec-owner': ownerKey(), origin: base } });
  const got = [];
  ws.on('message', (m) => got.push(String(m)));
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 }));
  await new Promise((r) => setTimeout(r, 2500));
  ws.close();
  return got.join('\n');
}
async function propose(op) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/sync`, { headers: { cookie: `avec_owner=${ownerKey()}`, 'x-avec-owner': ownerKey(), origin: base } });
  const got = [];
  ws.on('message', (m) => got.push(JSON.parse(String(m))));
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 }));
  await new Promise((r) => setTimeout(r, 300));
  ws.send(JSON.stringify({ t: 'propose', id: 'p' + Math.random().toString(36).slice(2), op }));
  await new Promise((r) => setTimeout(r, 800));
  ws.close();
  return got.filter((m) => m.t === 'reject');
}

try {
  // An app checkout to be a project.
  execFileSync('/bin/sh', ['-c', 'git init -q -b main && mkdir -p web && printf "<h1>Hi</h1>" > web/index.html && printf "{\\"name\\":\\"app\\"}" > package.json && git -c user.name=a -c user.email=a@example.invalid add -A && git -c user.name=a -c user.email=a@example.invalid commit -qm init'], { cwd: app, env: { PATH, HOME: home } });

  // 1-2. the previous version with its own installer and its own setup.
  execFileSync('/bin/sh', [join(trees.from, 'scripts', 'install-release.sh'), join(out[FROM], `avec-${FROM}-darwin-${arch}.tar.gz`), prefix], { env, stdio: 'ignore' });
  check(is(FROM, readlinkSync(join(prefix, 'current'))), `${FROM} installed by its own install-release.sh`);
  const setup = await avec(['setup', 'claude']);
  check(setup.status === 0, `${FROM} avec setup claude (LaunchAgent on the stand-in, project, Claude plugin in a scratch config)`, setup.out);
  const h0 = await health();
  check(!!h0?.ok, `${FROM} daemon up on ${port}`, JSON.stringify(h0));
  // The job's label by the previous version's own rule: since 0.5.1 a data folder or port other than the owner's own
  // gets a label of its own (dev.avec.daemon.<hash>), so a test never names the owner's job; 0.4.1 always used
  // dev.avec.daemon. Either way the file is under the scratch HOME, never the owner's.
  const fromLabel = existsSync(join(trees.from, 'packages/daemon/src/launch-label.ts'))
    ? (await import(join(trees.from, 'packages/daemon/src/launch-label.ts'))).launchLabel(avecHome, port) : 'dev.avec.daemon';
  const plist = join(home, 'Library', 'LaunchAgents', `${fromLabel}.plist`);
  check(existsSync(plist) && readdirSync(join(home, 'Library', 'LaunchAgents')).length === 1, `${FROM} wrote its LaunchAgent as ${fromLabel} under the scratch HOME, and nothing else there`, existsSync(join(home, 'Library', 'LaunchAgents')) ? readdirSync(join(home, 'Library', 'LaunchAgents')).join(' ') : 'no LaunchAgents folder');
  check(readFileSync(plist, 'utf8').includes(join(prefix, 'current')) && (FROM === '0.4.1' || calls().some((c) => c.includes(fromLabel))), `${FROM}'s LaunchAgent runs the release by its current link and was loaded on the stand-in launchctl`, `${readFileSync(plist, 'utf8').slice(0, 600)}\n${calls().join(' | ')}`);
  const laneId = /"(lane_[A-Za-z0-9]+)"/.exec(await replay())?.[1];
  check(!!laneId, `a project: ${laneId}`);
  // State: a comment thread with a reply, a kept picture, a turn with an edit (Avec's own snapshot repo).
  const rej1 = await propose({ type: 'thread.opened', thread: { id: 'th_upgrade1', anchor: { laneId } }, comment: { id: 'cm_upgrade1', threadId: 'th_upgrade1', text: 'Before the update' } });
  const rej2 = await propose({ type: 'comment.added', comment: { id: 'cm_upgrade2', threadId: 'th_upgrade1', text: 'A reply' } });
  const png = readFileSync(join(repo, 'docs/design/home/after/01-no-projects.png'));
  const img = await fetch(`${base}/images`, { method: 'POST', headers: { 'x-avec-owner': ownerKey(), 'content-type': 'image/png' }, body: png }).then((r) => r.json());
  const rej3 = await propose({ type: 'media.added', media: { id: 'md_upgrade1', laneId, place: { view: 'grid', x: 10, y: 10, width: 300 }, image: { hash: img.hash, width: img.width, height: img.height, scale: 1 } } });
  check(!rej1.length && !rej2.length && !rej3.length && !!img.hash, `${FROM} took a thread, a reply and a kept picture`, JSON.stringify([rej1, rej2, rej3, img]));
  const agentKey = readFileSync(join(avecHome, 'agent-key'), 'utf8').trim();
  const hook = (body) => fetch(`${base}/hooks?tools=1`, { method: 'POST', headers: { 'x-avec-agent': agentKey, 'content-type': 'application/json' }, body: JSON.stringify({ session_id: 'sess_upgrade', cwd: app, ...body }) }).then((r) => r.status);
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'change the title' });
  writeFileSync(join(app, 'web', 'index.html'), '<h1>Hello</h1>');
  await hook({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: join(app, 'web', 'index.html') } });
  await hook({ hook_event_name: 'Stop' });
  await new Promise((r) => setTimeout(r, 3000));
  const before = await replay();
  const has = (log, id) => log.includes(id);
  check(['th_upgrade1', 'cm_upgrade2', 'md_upgrade1', img.hash].every((id) => has(before, id)), `${FROM} replays its log`);
  const turnBefore = /"turn\.ended"/.test(before), versionsBefore = (before.match(/"version\.created"/g) ?? []).length;
  console.log(`     ${FROM} log: turn ended ${turnBefore}, versions ${versionsBefore}, entries ~${(before.match(/"seq":/g) ?? []).length}`);
  const keysBefore = { owner: ownerKey(), agent: agentKey };
  const gitRefs = () => { try { return execFileSync('/bin/sh', ['-c', `for d in "${avecHome}"/git/*; do git -C "$d" for-each-ref --format='%(refname)' 2>/dev/null; done | sort | head -50`], { encoding: 'utf8', env: { PATH } }); } catch (e) { return String(e); } };
  const appRefs = () => execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: app, encoding: 'utf8', env: { PATH } });
  console.log(`     Avec's own repos before: ${gitRefs().split('\n').filter(Boolean).length} refs; app refs/avec before: ${appRefs().split('\n').filter((l) => l.startsWith('refs/avec/')).length}`);
  console.log(`     data folder before: ${readdirSync(avecHome).sort().join(' ')}`);
  const claudeList = () => (spawnSync('claude', ['plugin', 'list'], { env, encoding: 'utf8' }).stdout ?? '').split('\n').filter((l) => /Version|avec@/.test(l)).join(' ').replace(/\s+/g, ' ');
  console.log(`     plugin before: ${claudeList().split('\n').filter((l) => /avec/i.test(l)).join(' | ').slice(0, 200)}`);

  console.log(`     ${FROM} LaunchAgent runs: ` + [...readFileSync(plist, 'utf8').matchAll(/<string>([^<]*)<\/string>/g)].slice(1, 4).map((m) => m[1]).join(' '));
  // What a room leaves on a Mac that shares one project, written as the previous version keeps it, since this run has
  // no real room: the identity the room's welcome gave (one canvas, before canvases were counted apart: the cursor
  // under `roomHead`), a browser trusted under the previous version's id rule, and the project's share link, which
  // points at the stand-in. The daemon is running; it reads these when the update starts the new version.
  const canvasId = 'cv_upgrade', ownerId = 'p_upgrade_owner', legacyHead = 7;
  const { DatabaseSync } = await import('node:sqlite');
  const deviceKey = (() => { const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }); return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }; })();
  const fromDevices = await import(join(trees.from, 'packages/daemon/src/devices.ts'));
  const oldDeviceId = fromDevices.deviceIdOf.length === 1 ? fromDevices.deviceIdOf(deviceKey) : undefined;
  {
    const db = new DatabaseSync(join(avecHome, 'canvas.sqlite'));
    const set = db.prepare('insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value');
    set.run('identity', JSON.stringify({ host: 'h_upgrade_mac', owner: { id: ownerId, name: 'Owner' }, canvasOwner: ownerId }));
    set.run('canvasId', canvasId);
    set.run('canvasOwner', ownerId);
    set.run('roomHead', String(legacyHead));
    set.run('roomLogId', 'rl_upgrade');
    if (oldDeviceId) db.prepare('insert into devices (id, person, name, key, trusted_at) values (?, ?, ?, ?, ?)').run(oldDeviceId, ownerId, 'Old browser', JSON.stringify(deviceKey), Date.now());
    db.close();
  }
  const shareConfig = { url: `http://127.0.0.1:${gh.address().port}`, canvasId, laneId, host: 'h_upgrade_mac', token: 'tok_upgrade' };
  for (const name of ['share.json', `share-${laneId}.json`]) writeFileSync(join(avecHome, name), JSON.stringify(shareConfig, null, 2), { mode: 0o600 });
  const settingsBefore = existsSync(join(avecHome, 'settings.json')) ? readFileSync(join(avecHome, 'settings.json'), 'utf8') : undefined;
  console.log(`     seeded a ${FROM} share of ${canvasId} (room head ${legacyHead}), its identity, ${oldDeviceId ? `a browser trusted as ${oldDeviceId}` : 'no trusted browser (the previous version had no id rule to copy)'}; settings.json ${settingsBefore === undefined ? 'absent' : 'present'}`);

  // 3. this version published; the previous version's own avec update.
  latest = TO;
  const callsBefore = calls().length;
  const up = await avec(['update']);
  check(up.status === 0 && up.out.includes(`Updated Avec ${FROM} to ${TO}`), `${FROM} avec update installs ${TO} (extra .sig and install.sh assets ignored)`, up.out);
  console.log('     ' + up.out.trim().split('\n').join('\n     '));
  check(is(TO, readlinkSync(join(prefix, 'current'))) && (() => { try { return is(FROM, readlinkSync(join(prefix, 'previous'))); } catch { return false; } })(), `current is ${TO}, previous is ${FROM}`);
  for (let i = 0; i < 60 && !(await health()); i++) await new Promise((r) => setTimeout(r, 500));
  const h1 = await health();
  check(!!h1?.ok, `${TO} daemon back up`, JSON.stringify(h1));
  const v = await fetch(`${base}/update`, { headers: { 'x-avec-owner': ownerKey() } }).then((r) => r.json()).catch(() => undefined);
  console.log(`     /update: ${JSON.stringify(v)?.slice(0, 200)}`);
  console.log(`     launchd calls during update: ${calls().slice(callsBefore).join(' | ')}`);
  const after = await replay();
  check(['th_upgrade1', 'cm_upgrade2', 'md_upgrade1', img.hash].every((id) => has(after, id)) && (after.match(/"version\.created"/g) ?? []).length === versionsBefore, `${TO} replays the same log: thread, reply, picture, versions`, `versions ${(after.match(/"version\.created"/g) ?? []).length} vs ${versionsBefore}`);
  const pic = await fetch(`${base}/images/${img.hash}`, { headers: { 'x-avec-owner': ownerKey() } });
  check(pic.ok, `the kept picture is served (${pic.status})`);
  check(ownerKey() === keysBefore.owner && readFileSync(join(avecHome, 'agent-key'), 'utf8').trim() === keysBefore.agent, 'owner and agent keys unchanged');
  const hookAfter = await fetch(`${base}/hooks?tools=1`, { method: 'POST', headers: { 'x-avec-agent': keysBefore.agent, 'content-type': 'application/json' }, body: JSON.stringify({ session_id: 'sess_upgrade', cwd: app, hook_event_name: 'UserPromptSubmit', prompt: 'hi' }) });
  check(hookAfter.ok, `the old agent key is still taken by ${TO} (${hookAfter.status})`);
  console.log(`     plugin after: ${claudeList().split('\n').filter((l) => /avec/i.test(l)).join(' | ').slice(0, 200)}`);
  check(claudeList().includes(TO), `the Claude plugin is ${TO}`);

  // New in 0.5.2, on a Mac that already shared a project: its owner comes from the identity the old room left, so the
  // share asks the room whose Mac it is, finds the same person and dials without asking the owner anything.
  for (let i = 0; i < 40 && !room.dialed.length; i++) await new Promise((r) => setTimeout(r, 250));
  const shareNow = await fetch(`${base}/projects/${laneId}/share`, { headers: { 'x-avec-owner': ownerKey() } }).then((r) => r.json()).catch((e) => ({ error: String(e) }));
  check(room.asked.length > 0 && room.dialed.some((u) => u === `/c/${canvasId}/host`) && shareNow.phase === 'shared' && !shareNow.ownerConflict, `${TO} keeps the Mac's owner from the old identity and shares ${canvasId} without a prompt`, JSON.stringify({ asked: room.asked.length, dialed: room.dialed, shareNow }));
  // The cursor kept before canvases were counted apart becomes this canvas's own, the room's log id with it.
  const metaNow = (() => { const db = new DatabaseSync(join(avecHome, 'canvas.sqlite'), { readOnly: true }); try { return Object.fromEntries(db.prepare("select key, value from meta where key like 'roomHead%' or key like 'roomLogId%'").all().map((r) => [r.key, r.value])); } finally { db.close(); } })();
  check(shareNow.have === legacyHead && metaNow[`roomHead:${canvasId}`] === String(legacyHead) && metaNow[`roomLogId:${canvasId}`] === 'rl_upgrade', `the store's room cursor moved to ${canvasId}: head ${legacyHead}, same room log`, JSON.stringify({ have: shareNow.have, metaNow }));
  // A browser trusted under the old id rule is kept, signs nothing, and is marked to trust again.
  const devicesNow = await fetch(`${base}/devices`, { headers: { 'x-avec-owner': ownerKey() } }).then((r) => r.json()).catch(() => ({ devices: [] }));
  if (oldDeviceId) check(devicesNow.devices?.some((d) => d.id === oldDeviceId && d.trusted && d.trustAgain === true), `the browser trusted under ${FROM} is kept and marked trust-again`, JSON.stringify(devicesNow));
  else check(false, 'a browser trusted under the previous version to check', `${FROM} has no one-argument deviceIdOf`);
  // Hot reload is on unless a project's settings say otherwise: the old settings carry no choice, and the new code's default is on.
  const settingsAfter = existsSync(join(avecHome, 'settings.json')) ? readFileSync(join(avecHome, 'settings.json'), 'utf8') : undefined;
  const hotDefault = /export const HOT_RELOAD_DEFAULT = true;/.test(readFileSync(join(prefix, 'current', 'packages/daemon/src/capture/hot.ts'), 'utf8'));
  check(hotDefault && settingsAfter === settingsBefore && !/hotReload/.test(settingsAfter ?? ''), `hot reload on by default for the old project (settings.json unchanged, no hotReload in it)`, JSON.stringify({ hotDefault, settingsBefore, settingsAfter }));
  const status = await avec(['status']);
  console.log('     avec status: ' + status.out.trim().split('\n').join(' / '));
  const plists = readdirSync(join(home, 'Library', 'LaunchAgents'));
  console.log(`     LaunchAgents after update: ${plists.join(' ')}; health keptAlive=${h1?.keptAlive}`);
  const start = await avec(['start']);
  console.log(`     avec start under ${TO}: ` + start.out.trim().split('\n').join(' / '));
  console.log(`     LaunchAgents after start: ${readdirSync(join(home, 'Library', 'LaunchAgents')).join(' ')}; keptAlive=${(await health())?.keptAlive}`);
  console.log(`     launchd calls: ${calls().slice(callsBefore).join(' | ')}`);
  console.log(`     Avec's own repos after: ${gitRefs().split('\n').filter(Boolean).length} refs; app refs/avec after: ${appRefs().split('\n').filter((l) => l.startsWith('refs/avec/')).length}`);
  console.log(`     data folder after: ${readdirSync(avecHome).sort().join(' ')}`);

  // Rollback to the previous version, and the previous version reads what this version touched.
  const back = await avec(['rollback']);
  check(back.status === 0, `${TO} avec rollback to ${FROM}`, back.out);
  console.log('     ' + back.out.trim().split('\n').join('\n     '));
  for (let i = 0; i < 60 && !(await health()); i++) await new Promise((r) => setTimeout(r, 500));
  check(is(FROM, readlinkSync(join(prefix, 'current'))), `current is ${FROM} again`);
  const h2 = await health();
  check(!!h2?.ok, `${FROM} daemon up after rollback`, JSON.stringify(h2));
  const rolled = await replay();
  check(['th_upgrade1', 'cm_upgrade2', 'md_upgrade1', img.hash].every((id) => has(rolled, id)), `${FROM} still replays the log after ${TO} touched it`);
  const log = readFileSync(join(avecHome, 'daemon.log'), 'utf8');
  const errs = log.split('\n').filter((l) => /error|failed|nobody handled|cannot|could not/i.test(l));
  console.log(`     daemon.log suspicious lines (${errs.length}):\n       ${errs.slice(-15).join('\n       ')}`);
  // And forward again with the previous version's update.
  const again = await avec(['update']);
  check(again.status === 0 && is(TO, readlinkSync(join(prefix, 'current'))), `${FROM} updates to ${TO} again after the rollback`, again.out);
  await avec(['stop']);

  // 4. A friend's fresh install: the release's install.sh, from the stand-in, into a clean HOME.
  const home2 = join(S, 'friend'), avec2 = join(home2, 'Library', 'Application Support', 'Avec'), port2 = port + 1;
  mkdirSync(home2, { recursive: true });
  const env2 = { ...env, HOME: home2, AVEC_HOME: avec2, AVEC_PORT: String(port2), CLAUDE_CONFIG_DIR: join(home2, '.claude'), CODEX_HOME: join(home2, '.codex'), AVEC_INSTALL_BASE: `http://127.0.0.1:${gh.address().port}`, AVEC_INSTALL_API: `http://127.0.0.1:${gh.address().port}` };
  const fresh = await new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', `curl -fsSL "$AVEC_INSTALL_BASE/ocho-git/avec/releases/download/v${TO}/install.sh" | sh`], { env: env2, cwd: home2 });
    let o = ''; child.stdout.on('data', (d) => (o += d)); child.stderr.on('data', (d) => (o += d));
    child.on('close', (status) => resolve({ status, out: o }));
  });
  console.log('     ' + fresh.out.trim().split('\n').join('\n     '));
  const h3 = await fetch(`http://127.0.0.1:${port2}/health`).then((r) => r.json(), () => undefined);
  check(fresh.status === 0 && !!h3?.ok && is(TO, readlinkSync(join(home2, '.local', 'share', 'avec', 'current'))), 'a fresh install through install.sh: signature checked, installed, set up, running', fresh.out);
  console.log(`     friend: keptAlive=${h3?.keptAlive}; LaunchAgents ${(existsSync(join(home2, 'Library', 'LaunchAgents')) ? readdirSync(join(home2, 'Library', 'LaunchAgents')).join(' ') : 'none')}; plugin: ${(spawnSync('claude', ['plugin', 'list'], { env: env2, encoding: 'utf8' }).stdout ?? '').split('\n').filter((l) => /Version|avec@/.test(l)).join(' ').replace(/\s+/g, ' ')}`);
  await new Promise((resolve) => { const c = spawn(join(home2, '.local', 'share', 'avec', 'bin', 'avec'), ['stop'], { env: env2 }); c.on('close', resolve); });
} finally {
  try { await avec(['stop']); } catch {}
  gh.close();
  cleanUp();
  console.log('\n' + results.join('\n'));
  if (results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
}
