import { expect, mock, test } from 'claude-code/testing'
import { statusLine } from './register.mjs'

const KEY = 'k'.repeat(43)

/** The daemon as the plugin sees it: answers by action, and records each call. */
const daemon = (on: Parameters<Parameters<typeof test>[1]>[1], answers: Record<string, () => object>) => {
  const calls: string[] = []
  on('http.fetch', ($, e) => {
    const body = JSON.parse(String(e.init?.body ?? '{}')) as { action?: string }
    const what = e.url.includes('/native/wait') ? `wait${e.url.includes('once=1') ? '-once' : ''}` : String(body.action)
    calls.push(what)
    const answer = (answers[what] ?? (() => ({ connected: true })))()
    const status = (answer as { httpStatus?: number }).httpStatus ?? 200
    return { value: { status, ok: status < 400, headers: {}, text: JSON.stringify(answer) } }
  })
  return calls
}

const start = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1]) => {
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/Users/test' })
  on('session.id', () => ({ value: 'chat-aaaaaa' }))
  on('fs.read', () => ({ value: KEY }))
  on('fs.exists', () => ({ value: true }))
  on('command.register', () => ({ value: {} }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const submitted: string[] = []
  on('prompt.submit', ($, e) => { submitted.push(e.text); return { text: e.text } })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  return { clock, submitted }
}

test('a work line on the stream asks once and submits the delivery', async ($, on) => {
  let polls = 0
  const calls = daemon(on, { poll: () => (++polls === 1 ? { connected: true, batch: 'b1', text: 'Avec · 1 comment on Incident' } : { connected: true }) })
  const spawned: string[][] = []
  const inputs: string[] = []
  on('process.spawn', async function* ($, e) {
    spawned.push([...e.argv])
    inputs.push(e.input ?? '')
    yield { stream: 'stdout', text: '{"t":"work"}\n' }
    return { value: { code: 0 } }
  } as never)
  const { clock, submitted } = await start($, on)
  await clock.advance(1500)
  expect(spawned[0]?.[0]).toBe('/usr/bin/curl')
  expect(spawned[0]?.join(' ')).not.toContain(KEY)
  expect(inputs[0]).toBe(`x-avec-agent: ${KEY}\n`)
  expect(submitted).toEqual(['Avec · 1 comment on Incident'])
  expect(calls).toContain('ack')
})

test('an older daemon without the stream steps down to a held request, then to the poll', async ($, on) => {
  const calls = daemon(on, { 'wait-once': () => ({ httpStatus: 404, error: 'Not found' }) })
  on('process.spawn', async function* () { return { value: { code: 22 } } } as never)
  const { clock } = await start($, on)
  await clock.advance(1500) // the stream is missing: held next
  await clock.advance(6500) // the held request is missing: poll next
  const before = calls.filter((c) => c === 'poll').length
  await clock.advance(3000)
  expect(calls).toContain('wait-once')
  expect(calls.filter((c) => c === 'poll').length).toBeGreaterThanOrEqual(before + 2)
})

test('Avec down in a known project is started once, by the command the daemon left', async ($, on) => {
  let up = false
  const calls: string[] = []
  on('http.fetch', ($, e) => {
    calls.push(e.url)
    if (!up) throw new Error('connection refused')
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ connected: true }) } }
  })
  const ran: string[][] = []
  on('process.run', ($, e) => { ran.push([...e.argv]); up = true; return { value: { exitCode: 0, stdout: 'Avec is running.', stderr: '' } } })
  on('process.spawn', async function* () { return { value: { code: 7 } } } as never)
  on('fs.read', ($, e) => ({ value: e.path.endsWith('start.json') ? JSON.stringify({ argv: ['/opt/node', '/opt/avec/main.ts', 'start'] }) : KEY }) as never)
  mock.store(on, { projects: ['/repo'] })
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/Users/test' })
  on('session.id', () => ({ value: 'chat-aaaaaa' }))
  on('fs.exists', () => ({ value: false }))
  on('command.register', () => ({ value: {} }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  expect(ran).toEqual([]) // never while the session starts
  await clock.advance(1500)
  expect(ran).toEqual([['/opt/node', '/opt/avec/main.ts', 'start']])
  await clock.advance(3000)
  expect(ran.length).toBe(1)
})

test('Avec down outside its projects is left alone', async ($, on) => {
  on('http.fetch', () => { throw new Error('connection refused') })
  const ran: string[][] = []
  on('process.run', ($, e) => { ran.push([...e.argv]); return { value: { exitCode: 0, stdout: '', stderr: '' } } })
  mock.store(on, {})
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/Users/test' })
  on('session.id', () => ({ value: 'chat-aaaaaa' }))
  on('fs.read', () => ({ value: KEY }))
  on('fs.exists', () => ({ value: false }))
  on('command.register', () => ({ value: {} }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: true } as never)
  await clock.advance(6000)
  expect(ran).toEqual([])
})

test('the status line always says what Avec is doing, or the one reason it is not', () => {
  expect(statusLine({ project: false, connected: false })).toBe(undefined)
  expect(statusLine({ project: true, down: true })).toBe('Avec · not running')
  expect(statusLine({ project: false, down: true })).toBe(undefined)
  expect(statusLine({ project: true, down: true, reason: 'starting' })).toBe('Avec · starting')
  expect(statusLine({ project: true, down: true, reason: 'not installed' })).toBe('Avec · not installed')
  expect(statusLine({ project: true, down: true, reason: 'could not start' })).toBe('Avec · could not start · run avec start')
  expect(statusLine({ project: true, connected: false, otherChat: true })).toBe('Avec · another chat has this lane · /avec-connect')
  expect(statusLine({ project: true, connected: true })).toBe('Avec · linked · 0 waiting')
  expect(statusLine({ project: true, connected: true, status: { waiting: 3, held: true, updating: true } })).toBe('Avec · linked · held by you · 3 waiting · screens updating')
})

test('a linked chat shows the counts the daemon sends', async ($, on) => {
  daemon(on, { hello: () => ({ connected: true, status: { waiting: 2, held: false, updating: true } }) })
  const shown: (string | undefined)[] = []
  on('ui.status', (($: unknown, e: { text?: string }) => { shown.push(e.text); return { value: undefined } }) as never)
  on('process.spawn', async function* () { return { value: { code: 0 } } } as never)
  mock.store(on, {})
  const { clock } = await start($, on)
  await clock.settle()
  expect(shown.at(-1)).toBe('Avec · linked · 2 waiting · screens updating')
})
