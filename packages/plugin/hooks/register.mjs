// Native chat adapter. No transcript is read or forwarded, and Stop is respected.
// It only calls the daemon's agent routes, with the agent key read from the daemon's folder, and never holds the owner's key.
// One host process may run several sessions, so everything it remembers is kept per session.
const DOWN = "Avec isn't running. Run `avec start`.";
/** Per session id: its checkout, whether it is linked, whether a poll is running, what it said, a submit not yet confirmed, and how it listens. */
const sessions = new Map();

const state = async ($) => sessions.get(await $.session.id());

/** The daemon's folder: its keys, and how to start it again. */
const avecHome = async ($) => await $.env.get('AVEC_HOME') || `${await $.env.get('HOME')}/Library/Application Support/Avec`;

/** The agent key, read each time: the daemon makes it on its first start, which may come after this session's. */
const agentKey = async ($) => {
  try {
    const key = (await $.fs.read(`${await avecHome($)}/agent-key`)).trim();
    return /^[A-Za-z0-9_-]{43}$/.test(key) ? key : undefined;
  } catch { return undefined; }
};

const send = async ($, s, action, extra = {}) => {
  const key = await agentKey($);
  // A submit whose ack was lost rides along with the next call.
  const ack = s.unconfirmed && action !== 'ack' ? { ack: s.unconfirmed } : {};
  let response;
  try {
    response = await $.http.fetch(`${s.base}/native`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-avec-agent': key } : {}) }, body: JSON.stringify({ cwd: s.cwd, session: s.id, action, ...ack, ...extra }) });
  } catch { throw Object.assign(new Error(DOWN), { down: true }); }
  if (!response.status) throw Object.assign(new Error(DOWN), { down: true });
  if (!response.ok) throw new Error(response.text);
  if (ack.ack) s.unconfirmed = undefined;
  const answer = JSON.parse(response.text);
  if (answer.status) s.status = answer.status;
  return answer;
};

/**
 * The status line never goes blank in an Avec project: what Avec is doing, or the one reason it is not, in the words
 * the canvas uses. Outside its projects it says nothing.
 */
export const statusLine = (s) => {
  if (s.reason === 'starting') return 'Avec · starting';
  if (s.down) {
    if (!s.project) return undefined;
    if (s.reason === 'not installed') return 'Avec · not installed';
    return s.reason === 'could not start' ? 'Avec · could not start · run avec start' : 'Avec · not running';
  }
  if (!s.project) return undefined;
  if (!s.connected) return s.otherChat ? 'Avec · another chat has this lane · /avec-connect' : 'Avec · not linked';
  const { waiting = 0, held = false, updating = false } = s.status ?? {};
  const parts = ['Avec · linked', held ? `held by you · ${waiting} waiting` : `${waiting} waiting`];
  if (updating) parts.push('screens updating');
  return parts.join(' · ');
};
const showStatus = ($, s) => {
  const line = statusLine(s);
  if (line === s.shown) return;
  s.shown = line;
  try { $.ui.status(line); } catch { /* A status line is a courtesy. */ }
};
// One line in this chat, once per kind of message.
const sayOnce = async ($, s, text) => {
  if (s.said.has(text)) return;
  s.said.add(text);
  try { await $.ui.log(text); } catch { /* A line is a courtesy. */ }
};
// Checkouts the daemon has said are Avec projects, kept across sessions, so a chat knows one while Avec is down.
const KNOWN = 'projects';
const known = async ($) => { try { const list = await $.store.get(KNOWN); return Array.isArray(list) ? list : []; } catch { return []; } };
const remember = async ($, cwd, isProject) => {
  const list = (await known($)).filter((dir) => dir !== cwd);
  if (isProject) list.unshift(cwd);
  try { await $.store.set(KNOWN, list.slice(0, 200)); } catch { /* Only a hint. */ }
};
// Only a checkout set up for Avec hears that Avec is down, or has it started; other projects are left alone. The
// daemon's word counts first; a committed `.avec` folder is the hint for a checkout it has not yet answered for.
const inProject = async ($, s) => {
  if ((await known($)).includes(s.cwd)) return true;
  for (let dir = s.cwd; dir && dir !== '/'; dir = dir.slice(0, dir.lastIndexOf('/')) || '/') {
    if (await $.fs.exists(`${dir}/.avec`).catch(() => false)) return true;
  }
  return false;
};
const NOT_A_PROJECT = /avec setup first/;
const hello = async ($, s) => {
  try {
    const answer = await send($, s, 'hello');
    s.down = false;
    s.project = true;
    s.connected = answer.connected;
    s.otherChat = !s.connected && !!answer.note;
    await remember($, s.cwd, true);
    if (!s.connected && answer.note) await sayOnce($, s, answer.note);
  } catch (error) {
    s.down = !!error?.down;
    if (!s.down && NOT_A_PROJECT.test(String(error?.message))) { s.project = false; await remember($, s.cwd, false); }
    if (s.down) s.project = await inProject($, s);
  }
  showStatus($, s);
};

// Avec down in one of its projects: the plugin starts it, at most once a minute, from a timer and never while a
// session starts. The daemon leaves the command that started it in its folder; a release install is the fallback.
const START_EVERY_MS = 60_000;
const startCommand = async ($) => {
  try {
    const { argv } = JSON.parse(await $.fs.read(`${await avecHome($)}/start.json`));
    if (Array.isArray(argv) && argv.length === 3 && argv.every((a) => typeof a === 'string') && argv[0].startsWith('/') && argv[2] === 'start') return argv;
  } catch { /* Not written yet: Avec has never run here, or is older. */ }
  const release = `${await $.env.get('HOME')}/.local/share/avec/bin/avec`;
  return await $.fs.exists(release).catch(() => false) ? [release, 'start'] : undefined;
};
const startAvec = async ($, s, now) => {
  if (now - (s.startedAt ?? -Infinity) < START_EVERY_MS || !await inProject($, s)) return;
  s.startedAt = now;
  const argv = await startCommand($);
  if (!argv) { s.reason = 'not installed'; await sayOnce($, s, DOWN); return; }
  s.reason = 'starting';
  showStatus($, s);
  // The daemon this session talks to, when it is not the usual one.
  const env = Object.fromEntries(Object.entries({ AVEC_HOME: await $.env.get('AVEC_HOME'), AVEC_DAEMON: await $.env.get('AVEC_DAEMON'), AVEC_PORT: await $.env.get('AVEC_PORT') }).filter(([, value]) => value));
  try {
    const ran = await $.process.run(argv, { env, timeoutMs: 20_000 });
    s.reason = ran.exitCode === 0 ? undefined : 'could not start';
  } catch { s.reason = 'could not start'; }
  await hello($, s);
  if (s.down) await sayOnce($, s, DOWN);
};
const poll = async ($, s) => {
  if (s.polling || sessions.get(s.id) !== s) return; // Busy, or the session has ended.
  s.polling = true;
  try {
    // Until linked, keep saying hello: Avec may start later, or the linked chat may go quiet and hand over.
    if (!s.connected) await hello($, s);
    if (!s.connected) return;
    const work = await send($, s, 'poll');
    if (!work.text) return;
    // Called from a timer, never awaited inside a running turn's handler.
    const result = await $.prompt.submit({ text: work.text });
    if (result?.drop) await send($, s, 'pause');
    else {
      s.unconfirmed = work.batch;
      await send($, s, 'ack', { batch: work.batch });
      s.unconfirmed = undefined;
    }
  } catch { /* Durable intent stays for review; never blindly replay a submit. */ }
  finally { s.polling = false; showStatus($, s); }
};


// How this chat hears there is work, best first: a held stream (a child `curl -N`, which the host's 30 s fetch limit
// does not touch), then one request held 25 s, then a poll every 1.5 s, as older Claude Code and daemons need.
const CURL = '/usr/bin/curl';
const RETRY_MS = 5_000;
const waitUrl = (s, once) => `${s.base}/native/wait?cwd=${encodeURIComponent(s.cwd)}&session=${encodeURIComponent(s.id)}${once ? '&once=1' : ''}`;

/** One stream for the session's life: each `work` line, and each beat while not yet linked, asks the daemon. */
const stream = async ($, s) => {
  const key = await agentKey($);
  if (!key) return 'down';
  // The key goes on standard input (`-H @-`), never in the arguments, which other processes of this user can read.
  const child = $.process.spawn({ argv: [CURL, '-sSN', '--fail', '-H', '@-', waitUrl(s, false)], input: `x-avec-agent: ${key}\n` });
  const lines = child[Symbol.asyncIterator]();
  let heard = false;
  for (;;) {
    const next = await lines.next();
    // curl's 22 is an answer of 404 (an older daemon); any other failure before a line is a daemon that is down.
    if (next.done) return heard || next.value?.code === 0 ? 'ended' : next.value?.code === 22 ? 'missing' : 'down';
    if (sessions.get(s.id) !== s) { await lines.return?.(); return 'ended'; }
    if (next.value.stream !== 'stdout') continue;
    heard = true;
    s.failures = 0;
    if (next.value.text.includes('"work"') || !s.connected) await poll($, s);
  }
};

/** One request held until there is work or 25 s pass, after asking once. */
const held = async ($, s) => {
  await poll($, s);
  if (!s.connected) return 'ended';
  const key = await agentKey($);
  const response = await $.http.fetch(waitUrl(s, true), { headers: key ? { 'x-avec-agent': key } : {} });
  if (response.status === 404 && !response.text.includes('avec setup')) return 'missing';
  if (!response.ok) return 'down';
  if (response.text.includes('"work"')) await poll($, s);
  return 'ended';
};

/** Called every 1.5 s: keeps the best way of listening running, and polls only when nothing better works. */
const tick = async ($, s) => {
  if (s.listening || sessions.get(s.id) !== s) return;
  const now = await $.clock.now();
  if (s.down) {
    s.listening = true;
    try { await startAvec($, s, now); } finally { s.listening = false; }
    if (s.down) return;
  }
  if (s.mode === 'poll') return poll($, s);
  if (now < s.retryAt) return;
  s.listening = true;
  try {
    // Where `$.process.spawn` is missing (older Claude Code) the stream throws, and three throws step down to held.
    const outcome = s.mode === 'stream' ? await stream($, s) : await held($, s);
    if (outcome === 'missing') s.mode = s.mode === 'stream' ? 'held' : 'poll'; // An older daemon.
    if (outcome === 'down') await hello($, s); // Down, or no key yet: hello says which.
    if (outcome !== 'ended') s.retryAt = now + RETRY_MS;
  } catch {
    // The child or the request could not start: back off, and after three tries step down a way.
    await hello($, s);
    if (s.down) return;
    s.failures = (s.failures ?? 0) + 1;
    s.retryAt = now + RETRY_MS;
    if (s.failures >= 3) { s.failures = 0; s.mode = s.mode === 'stream' ? 'held' : 'poll'; }
  } finally { s.listening = false; }
};

// Avec's own tool calls drawn as one quiet line, in the canvas's words; ctrl+o still shows the whole row. The names
// cover the tool server (`mcp__plugin_avec_avec__…`) and tools the plugin registers itself (`mcp__avec__…`).
const AVEC_TOOL = /^mcp__(?:plugin_avec_avec|avec)__([a-z_]+)$/;
const clip = (text, max = 140) => { const one = String(text ?? '').replace(/\s+/g, ' ').trim(); return one.length > max ? `${one.slice(0, max - 1)}…` : one; };
export const quietLine = (tool, input, isRunning, isErrored) => {
  const name = AVEC_TOOL.exec(String(tool))?.[1];
  const words = {
    read_comment_context: ['reading the thread…', 'read the thread', 'could not read the thread'],
    reply_to_comment: ['replying…', null, 'the reply did not go through'],
    build_app: ['building…', 'built the app', 'the build did not work'],
    capture_screens: ['capturing screens…', 'captured the screens', 'the capture did not work'],
    show_on_canvas: ['moving the canvas…', 'showed it on the canvas', 'could not show it on the canvas'],
  }[name];
  if (!words) return undefined;
  if (isErrored) return `Avec · ${words[2]}`;
  if (isRunning) return `Avec · ${words[0]}`;
  if (name === 'reply_to_comment') {
    const said = clip(input?.text);
    return input?.status === 'question' ? `Avec · asked on the canvas: "${said}"` : `Avec · replied on the canvas: "${said}"`;
  }
  return `Avec · ${words[1]}`;
};

export function register(on) {
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const line = e.props.isExpanded ? undefined : quietLine(e.props.tool, e.props.input, e.props.isRunning, e.props.isErrored);
    if (line === undefined) return next(e);
    const { Text } = $.ui.resolve(e);
    return h(Text, { dimColor: true }, line);
  }).catch(($, e, next) => next(e));
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e);
    try {
      const id = await $.session.id();
      const s = { id, cwd: e.cwd, base: await $.env.get('AVEC_DAEMON') || 'http://127.0.0.1:4747', connected: false, polling: false, said: new Set(), unconfirmed: undefined, mode: 'stream', listening: false, retryAt: 0, failures: 0 };
      sessions.set(id, s);
      await $.command.register({ name: 'avec-connect', description: 'Connect this chat to the Avec canvas', immediate: true });
      await $.command.register({ name: 'avec-resume', description: 'Resume paused Avec canvas delivery', immediate: true });
      await hello($, s);
      $.clock.every(1500, () => tick($, s));
    } catch { /* Avec never stops a session from starting. */ }
    return next(e);
  });
  on('session.end', async ($, e, next) => {
    try { sessions.delete(await $.session.id()); } catch { /* Nothing to forget. */ }
    return next(e);
  });
  on('command.run', async ($, e, next) => {
    if (e.command !== 'avec-connect' && e.command !== 'avec-resume') return next(e);
    try {
      const s = await state($);
      if (!s) throw new Error('Avec works in interactive chats only.');
      s.connected = (await send($, s, e.command === 'avec-connect' ? 'connect' : 'resume')).connected;
      if (s.connected) { s.project = true; s.otherChat = false; }
      showStatus($, s);
      await $.ui.log(s.connected ? 'Avec is connected to this chat.' : 'Avec is not connected yet.');
    } catch (error) {
      await $.ui.log(error instanceof Error ? error.message : String(error)).catch(() => {});
    }
    return { text: '' };
  }).catch(($, e, next) => (next.called || (e.command !== 'avec-connect' && e.command !== 'avec-resume') ? next(e) : { text: '' }));
  on('turn.start', async ($, e, next) => {
    try {
      const s = await state($);
      if (s?.connected && !e.agentId) await send($, s, 'start');
    } catch { /* The turn goes on. */ }
    return next(e);
  });
  on('turn.complete', async ($, e, next) => {
    try {
      const s = await state($);
      if (s?.connected && !e.agentId) {
        if (e.isAborted) await send($, s, 'pause');
        await send($, s, 'finish');
      }
    } catch { /* The turn goes on. */ }
    return next(e);
  });
}
