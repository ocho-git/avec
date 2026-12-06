// Spike 12: the plugin opens the canvas in the desktop app's Browser pane by calling the pane's own tool. Throwaway.
// /s12-open [url] calls mcp__Claude_Browser__preview_start; the default is a daemon's origin, as the pane wants.
import type { Register } from 'claude-code'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 's12-open', description: 'Spike: open the Avec canvas in the Browser pane', immediate: true })
    return started
  })
  on('command.run', { command: 's12-open' }, async ($, e) => {
    const url = (e.args ?? '').trim() || 'http://127.0.0.1:4747/'
    const tools = (await $.tool.list()).map(t => t.name).filter(n => n.startsWith('mcp__Claude_Browser__'))
    if (!tools.includes('mcp__Claude_Browser__preview_start')) return { text: `s12: no Browser pane tool here (found: ${tools.join(', ') || 'none'})` }
    const t0 = Date.now()
    const result = await $.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url } as never)
    return { text: `s12: preview_start answered in ${Date.now() - t0} ms: ${JSON.stringify(result).slice(0, 600)}` }
  })
}
