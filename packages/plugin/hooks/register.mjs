// Native chat adapter. No transcript is read or forwarded, and Stop is respected.
// It only calls the daemon's agent routes, and never holds the owner's key.
let cwd, session, base, connected = false, polling = false;
const said = new Set();
const DOWN = "Avec isn't running. Run `avec start`.";
  const send = async ($, action, extra = {}) => {
    let response;
    try {
      response = await $.http.fetch(`${base}/native`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd, session, action, ...extra }) });
    } catch { throw Object.assign(new Error(DOWN), { down: true }); }
    if (!response.status) throw Object.assign(new Error(DOWN), { down: true });
    if (!response.ok) throw new Error(response.text);
    return JSON.parse(response.text);
  };
  // One line in this chat, once per kind of message.
  const sayOnce = async ($, text) => {
    if (said.has(text)) return;
    said.add(text);
    try { await $.ui.log(text); } catch { /* A line is a courtesy. */ }
  };
  // Only a checkout set up for Avec hears that Avec is down; other projects are left alone.
  const inProject = async ($) => {
    for (let dir = cwd; dir && dir !== '/'; dir = dir.slice(0, dir.lastIndexOf('/')) || '/') {
      if (await $.fs.exists(`${dir}/.avec`).catch(() => false)) return true;
    }
    return false;
  };
  const hello = async ($) => {
    try {
      const answer = await send($, 'hello');
      connected = answer.connected;
      if (!connected && answer.note) await sayOnce($, answer.note);
    } catch (error) {
      if (error?.down && await inProject($)) await sayOnce($, DOWN);
    }
  };
export function register(on) {
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e);
    cwd = e.cwd; session = await $.session.id();
    base = await $.env.get('AVEC_DAEMON') || 'http://127.0.0.1:4747';
    await $.command.register({ name: 'avec-connect', description: 'Connect this chat to the Avec canvas', immediate: true });
    await $.command.register({ name: 'avec-resume', description: 'Resume paused Avec canvas delivery', immediate: true });
    await hello($);
    $.clock.every(1500, async () => {
      if (polling) return;
      polling = true;
      try {
        // Until linked, keep saying hello: Avec may start later, or the linked chat may go quiet and hand over.
        if (!connected) await hello($);
        if (!connected) return;
        const work = await send($, 'poll');
        if (!work.text) return;
        // Called from a timer, never awaited inside a running turn's handler.
        const result = await $.prompt.submit({ text: work.text });
        if (result?.drop) await send($, 'pause');
        else await send($, 'ack', { batch: work.batch });
      } catch { /* Durable intent stays for review; never blindly replay a submit. */ }
      finally { polling = false; }
    });
    return next(e);
  });
  on('command.run', async ($, e, next) => {
    if (e.command !== 'avec-connect' && e.command !== 'avec-resume') return next(e);
    try {
      connected = (await send($, e.command === 'avec-connect' ? 'connect' : 'resume')).connected;
      await $.ui.log(connected ? 'Avec is connected to this chat.' : 'Avec is not connected yet.');
    } catch (error) { await $.ui.log(error instanceof Error ? error.message : String(error)); }
    return { text: '' };
  });
  on('turn.start', async ($, e, next) => {
    if (connected && !e.agentId) try { await send($, 'start'); } catch {}
    return next(e);
  });
  on('turn.complete', async ($, e, next) => {
    if (connected && !e.agentId) try {
      if (e.isAborted) await send($, 'pause');
      await send($, 'finish');
    } catch {}
    return next(e);
  });
}
