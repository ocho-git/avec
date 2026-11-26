// Native chat adapter. No transcript is read or forwarded, and Stop is respected.
let cwd, session, base, connected = false, polling = false;
  const send = async ($, action, extra = {}) => {
    const response = await $.http.fetch(`${base}/native`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd, session, action, ...extra }) });
    if (!response.ok) throw new Error(response.text);
    return JSON.parse(response.text);
  };
export function register(on) {
  on('session.start', async ($, e, next) => {
    if (!e.isInteractive) return next(e);
    cwd = e.cwd; session = await $.session.id();
    base = await $.env.get('AVEC_DAEMON') || 'http://127.0.0.1:4747';
    await $.command.register({ name: 'avec-connect', description: 'Connect this chat to the Avec canvas', immediate: true });
    await $.command.register({ name: 'avec-resume', description: 'Resume paused Avec canvas delivery', immediate: true });
    try { connected = (await send($, 'hello')).connected; } catch { /* Setup may start Avec later. */ }
    $.clock.every(1500, async () => {
      if (polling) return;
      polling = true;
      try {
        if (!connected) connected = (await send($, 'hello')).connected;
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
    } catch (error) { await $.ui.log(String(error)); }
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
