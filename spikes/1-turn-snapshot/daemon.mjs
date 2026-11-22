// Spike 1: turn-end snapshot becomes a version. Throwaway code.
// Receives Claude Code hook payloads on 127.0.0.1 and turns each finished
// turn into a version: a git tree taken through a private index (the user's
// index and working tree are never touched) plus the list of changed files.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.PORT || 4517);
const sessions = new Map(); // session_id -> { cwd, touched:Set, baseTree }
const versions = [];
const lastTreeByRepo = new Map(); // repo root -> tree of the latest version
const listeners = new Set();

const git = (cwd, args, env = {}) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8' }).trim();

// Snapshot the working tree (tracked + untracked, minus ignored) as a git tree.
function snapshot(cwd) {
  const t0 = performance.now();
  const root = git(cwd, ['rev-parse', '--show-toplevel']);
  const dir = mkdtempSync(join(tmpdir(), 'avec-idx-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    git(root, ['read-tree', 'HEAD'], env);
    git(root, ['add', '-A'], env);
    const tree = git(root, ['write-tree'], env);
    return { root, tree, ms: Math.round(performance.now() - t0) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function diffTrees(root, a, b) {
  if (a === b) return [];
  return git(root, ['diff-tree', '-r', '--name-status', a, b])
    .split('\n').filter(Boolean)
    .map((l) => { const [status, ...p] = l.split('\t'); return { status, path: p.join('\t') }; });
}

function onHook(e) {
  const s = sessions.get(e.session_id) ?? { cwd: e.cwd, touched: new Set(), baseTree: null };
  sessions.set(e.session_id, s);
  s.cwd = e.cwd;

  if (e.hook_event_name === 'UserPromptSubmit') {
    const snap = snapshot(e.cwd); // "before" picture of this turn
    s.baseTree = snap.tree;
    s.touched = new Set();
    if (!lastTreeByRepo.has(snap.root)) lastTreeByRepo.set(snap.root, snap.tree);
  } else if (e.hook_event_name === 'PostToolUse') {
    if (e.tool_input?.file_path) s.touched.add(e.tool_input.file_path);
  } else if (e.hook_event_name === 'Stop') {
    const snap = snapshot(e.cwd);
    const prev = s.baseTree ?? lastTreeByRepo.get(snap.root) ?? git(snap.root, ['rev-parse', 'HEAD^{tree}']);
    const files = diffTrees(snap.root, prev, snap.tree);
    if (!files.length) return { made: false };
    const n = versions.length + 1;
    // Keep the tree reachable: a commit on a private ref, never on a branch.
    const commit = git(snap.root, ['commit-tree', snap.tree, '-p', 'HEAD', '-m', `avec version ${n}`]);
    git(snap.root, ['update-ref', `refs/avec/versions/${n}`, commit]);
    const seenByHook = new Set([...s.touched].map((p) => p.replace(snap.root + '/', '')));
    const v = {
      n, at: new Date().toISOString(), session: e.session_id, repo: snap.root,
      branch: git(snap.root, ['branch', '--show-current']), tree: snap.tree, ref: `refs/avec/versions/${n}`,
      snapshotMs: snap.ms,
      files: files.map((f) => ({ ...f, source: seenByHook.has(f.path) ? 'edit tool' : 'shell (found by git)' })),
      note: (e.last_assistant_message || '').split('\n')[0].slice(0, 160),
    };
    versions.push(v);
    lastTreeByRepo.set(snap.root, snap.tree);
    s.baseTree = snap.tree;
    s.touched = new Set();
    for (const res of listeners) res.write(`data: ${JSON.stringify(v)}\n\n`);
    return { made: true, n };
  }
  return {};
}

const page = `<!doctype html><meta charset=utf-8><title>Versions</title>
<style>body{font:15px/1.5 -apple-system,system-ui;margin:40px auto;max-width:640px;padding:0 16px;color:#1d1d1f}
h1{font-size:20px;font-weight:600}.v{border-top:1px solid #e5e5ea;padding:14px 0}.m{color:#6e6e73;font-size:13px}
code{font:12px ui-monospace,monospace}li{list-style:none}ul{padding:0;margin:6px 0 0}.s{color:#6e6e73}</style>
<h1>Versions</h1><div id=l class=m>Waiting for a turn to finish.</div>
<script>
const l=document.getElementById('l');let first=true;
function add(v){if(first){l.textContent='';l.className='';first=false}
const d=document.createElement('div');d.className='v';
d.innerHTML='<b>Version '+v.n+'</b> <span class=m>'+v.branch+' · '+new Date(v.at).toLocaleTimeString()+' · snapshot '+v.snapshotMs+' ms</span><div class=m></div><ul></ul>';
d.querySelector('div').textContent=v.note;
for(const f of v.files){const li=document.createElement('li');li.innerHTML='<code></code> <span class=s></span>';
li.firstChild.textContent=f.status+'  '+f.path;li.lastChild.textContent=f.source;d.querySelector('ul').append(li)}
l.prepend(d)}
fetch('/versions').then(r=>r.json()).then(vs=>vs.forEach(add));
new EventSource('/events').onmessage=e=>add(JSON.parse(e.data));
</script>`;

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/hook') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let out = {};
      try {
        const e = JSON.parse(body);
        const t0 = performance.now();
        out = onHook(e);
        console.log(new Date().toISOString(), e.hook_event_name, e.tool_name ?? '', JSON.stringify(out), `${Math.round(performance.now() - t0)}ms`);
      } catch (err) { console.error('hook error', err.message); }
      res.writeHead(200).end(); // empty 2xx: success, nothing injected
    });
  } else if (req.url === '/versions') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(versions, null, 2));
  } else if (req.url === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    listeners.add(res); req.on('close', () => listeners.delete(res));
  } else {
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  }
}).listen(PORT, '127.0.0.1', () => console.log(`daemon on http://127.0.0.1:${PORT}`));
