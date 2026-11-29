// Native chat adapter. No transcript is read or forwarded, and Stop is respected.
// It only calls the daemon's agent routes, with the agent key read from the daemon's folder, and never holds the owner's key.
// One host process may run several sessions, so everything it remembers is kept per session.
const DOWN = "Avec isn't running. Run `avec start`.";
/** Per session id: its checkout, whether it is linked, whether a poll is running, what it said, and a submit not yet confirmed. */
const sessions = new Map();

const state = async ($) => sessions.get(await $.session.id());

/** The agent key, read each time: the daemon makes it on its first start, which may come after this session's. */
const agentKey = async ($) => {
  const dir = await $.env.get('AVEC_HOME') || `${await $.env.get('HOME')}/Library/Application Support/Avec`;
  try {
    const key = (await $.fs.read(`${dir}/agent-key`)).trim();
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
  return JSON.parse(response.text);
};
// One line in this chat, once per kind of message.
const sayOnce = async ($, s, text) => {
  if (s.said.has(text)) return;
  s.said.add(text);
  try { await $.ui.log(text); } catch { /* A line is a courtesy. */ }
};
// Only a checkout set up for Avec hears that Avec is down; other projects are left alone.
const inProject = async ($, s) => {
  for (let dir = s.cwd; dir && dir !== '/'; dir = dir.slice(0, dir.lastIndexOf('/')) || '/') {
    if (await $.fs.exists(`${dir}/.avec`).catch(() => false)) return true;
  }
  return false;
};
const hello = async ($, s) => {
  try {
    const answer = await send($, s, 'hello');
    s.connected = answer.connected;
    if (!s.connected && answer.note) await sayOnce($, s, answer.note);
  } catch (error) {
    if (error?.down && await inProject($, s)) await sayOnce($, s, DOWN);
  }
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
  finally { s.polling = false; }
};

export function register(on) {
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e);
    try {
      const id = await $.session.id();
      const s = { id, cwd: e.cwd, base: await $.env.get('AVEC_DAEMON') || 'http://127.0.0.1:4747', connected: false, polling: false, said: new Set(), unconfirmed: undefined };
      sessions.set(id, s);
      await $.command.register({ name: 'avec-connect', description: 'Connect this chat to the Avec canvas', immediate: true });
      await $.command.register({ name: 'avec-resume', description: 'Resume paused Avec canvas delivery', immediate: true });
      await hello($, s);
      $.clock.every(1500, () => poll($, s));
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
