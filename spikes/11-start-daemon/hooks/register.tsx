// Spike 11: the plugin starts the daemon when it is down. Throwaway.
// Reads S11_CLI (path to the avec CLI), AVEC_HOME and AVEC_PORT, so it never touches the real daemon.
import type { Register } from 'claude-code'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const port = (await $.env.get('AVEC_PORT')) ?? '4799'
    const home = await $.env.get('AVEC_HOME')
    const cli = await $.env.get('S11_CLI')
    const health = async () => {
      try { return (await $.http.fetch(`http://127.0.0.1:${port}/health`)).ok } catch { return false }
    }
    if (!cli || !home) { $.ui.log('s11: set S11_CLI and AVEC_HOME', { to: 'debug' }); return started }
    const t0 = Date.now()
    if (await health()) {
      $.ui.status('Avec · running')
      $.ui.log(`s11 already up (${Date.now() - t0} ms)`, { to: 'debug' })
      return started
    }
    $.ui.status('Avec · starting')
    try {
      const run = await $.process.run(['node', cli, 'start'], {
        env: { PATH: (await $.env.get('PATH')) ?? '/usr/bin:/bin', HOME: (await $.env.get('HOME')) ?? '', AVEC_HOME: home, AVEC_PORT: port },
        timeoutMs: 20_000,
      })
      const up = await health()
      $.ui.status(up ? 'Avec · started' : 'Avec · could not start')
      $.ui.log(`s11 start exit=${run.exitCode} up=${up} in ${Date.now() - t0} ms: ${run.stdout.trim()} ${run.stderr.trim()}`, { to: 'debug' })
    } catch (error) {
      $.ui.status('Avec · could not start')
      $.ui.log(`s11 start failed after ${Date.now() - t0} ms: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })
    }
    return started
  })
}
