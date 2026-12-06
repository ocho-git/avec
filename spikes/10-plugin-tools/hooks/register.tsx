// Spike 10: tools registered by the plugin itself, listed from the first turn, and how they are approved. Throwaway.
// S10_ALLOW=1 makes the plugin answer its own tool's permission check with allow.
import type { Register } from 'claude-code'

export const register: Register = (on, options) => {
  registerAtCall(on, options)
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const t0 = Date.now()
    await $.tool.register({
      name: 'ping',
      description: 'Avec spike: answers pong with the time it ran. Call it when asked to ping Avec.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    $.ui.log(`s10 registered ping in ${Date.now() - t0} ms`, { to: 'debug' })
    return started
  })

  on('tool.check', { tool: 'mcp__s10__ping' }, async ($, e, next) => {
    const core = await next(e)
    const allow = (await $.env.get('S10_ALLOW')) === '1'
    $.ui.log(`s10 tool.check core=${core.decision} approver=${e.approver ?? 'none'} allow=${allow}`, { to: 'debug' })
    return allow ? { decision: 'allow', reason: 'Avec answers for its own read-only tool.' } : core
  })

  on('tool.run', { tool: 'mcp__s10__ping' }, async () => {
    const text = `pong ${new Date().toISOString()}`
    return { result: text, text }
  })
}

// S10_AT_CALL=1: serve the tool at tool.call, which the docs say skips the permission check.
export const registerAtCall: Register = on => {
  on('tool.call', { tool: 'mcp__s10__ping' }, async ($, e, next) => {
    if ((await $.env.get('S10_AT_CALL')) !== '1') return next(e)
    const text = `pong at call ${new Date().toISOString()}`
    $.ui.log('s10 served at tool.call', { to: 'debug' })
    return { result: text, text }
  })
}
