// Spike 13: one request held open by the plugin until there is work, in place of a poll every 1.5 s. Throwaway.
// Default: holds for each of S13_HOLDS seconds in turn with $.http.fetch against the stand-in server.
// S13_MODE=spawn: holds the line with a child process (curl -N) instead, reading one line per piece of work.
import type { EngineInterface, Register } from 'claude-code'

const held = async ($: EngineInterface, port: string) => {
  const holds = ((await $.env.get('S13_HOLDS')) ?? '10,65,130,310').split(',').map(Number)
  for (const s of holds) {
    const t0 = Date.now()
    $.ui.status(`s13 holding ${s} s`)
    try {
      const r = await $.http.fetch(`http://127.0.0.1:${port}/hold?s=${s}`)
      $.ui.log(`s13 hold ${s}s -> status ${r.status} after ${Date.now() - t0} ms: ${r.text}`, { to: 'debug' })
    } catch (error) {
      $.ui.log(`s13 hold ${s}s -> failed after ${Date.now() - t0} ms: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })
    }
  }
  $.ui.status('s13 done')
}

const spawned = async ($: EngineInterface, port: string) => {
  const t0 = Date.now()
  const child = $.process.spawn({ argv: ['curl', '-sN', `http://127.0.0.1:${port}/stream`] })
  for await (const { stream, text } of child) $.ui.log(`s13 spawn ${stream} after ${Date.now() - t0} ms: ${text.trim()}`, { to: 'debug' })
  $.ui.log(`s13 spawn ended after ${Date.now() - t0} ms`, { to: 'debug' })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const port = (await $.env.get('S13_PORT')) ?? '4797'
    const mode = await $.env.get('S13_MODE')
    $.clock.after(100, () => (mode === 'spawn' ? spawned($, port) : held($, port)))
    return started
  })
}
