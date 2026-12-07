import { expect, mock, test } from 'claude-code/testing'
import { holdOf, refusal, statusLine } from './register.mjs'

const KEY = 'k'.repeat(43)
const HOME = '/Users/test'
const AVEC = `${HOME}/Library/Application Support/Avec`
type T = Parameters<Parameters<typeof test>[1]>
type Answer = object | (() => object)

interface World {
  /** Answers by action; `httpStatus` and `httpText` set a refusal. */
  daemon?: Record<string, Answer>
  /** False: every request fails as a daemon that is down would. */
  up?: () => boolean
  /** What the stream's curl writes, then its exit. */
  stream?: { lines?: string[]; code?: number }
  files?: Record<string, string>
  exists?: string[]
  known?: string[]
  env?: Record<string, string>
  started?: () => void
  /** This app refuses the mod's commands (an older app): the rest of the mod still runs. */
  noCommands?: boolean
}

/** Everything beneath the plugin, as a Mac with a daemon on it would answer. */
const world = async ($: T[0], on: T[1], w: World = {}, cwd = '/repo', sessionId = 'chat-aaaaaa') => {
  const bodies: Record<string, unknown>[] = []
  const calls: string[] = [], urls: string[] = [], ran: string[][] = [], spawned: string[][] = [], inputs: string[] = [], submitted: string[] = [], shown: (string | undefined)[] = []
  const clock = mock.clock(on)
  mock.env(on, w.env ?? {})
  mock.store(on, { projects: w.known ?? ['/repo'] })
  on('session.id', () => ({ value: sessionId }))
  on('session.cwd', (() => ({ value: cwd })) as never)
  on('command.register', () => { if (w.noCommands) throw new Error('No commands here.'); return { value: {} } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', ($, e) => { submitted.push(e.text); return { text: e.text } })
  on('ui.status', ((_: unknown, e: { text?: string }) => { shown.push(e.text); return { value: undefined } }) as never)
  const logs: string[] = []
  on('ui.log', ((_: unknown, e: { text?: string }) => { logs.push(String(e.text)); return { value: undefined } }) as never)
  const files: Record<string, string> = { [`${AVEC}/agent-key`]: KEY, ...w.files }
  on('fs.read', ($, e) => {
    if (e.path.endsWith('/.claude-plugin/plugin.json')) return { value: JSON.stringify({ version: '0.5.0' }) }
    if (e.path in files) return { value: files[e.path]! }
    throw new Error('ENOENT')
  })
  on('fs.exists', ($, e) => ({ value: (w.exists ?? []).includes(e.path) }))
  on('process.run', ($, e) => {
    const argv = [...e.argv]
    ran.push(argv)
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '' } })
    if (argv.join(' ') === '/usr/bin/id -u') return out('501\n')
    if (argv.join(' ') === '/usr/bin/id -un') return out('test\n')
    if (argv[0] === '/usr/bin/dscl') return out(`NFSHomeDirectory: ${HOME}\n`)
    w.started?.()
    return out('')
  })
  on('http.fetch', ($, e) => {
    urls.push(e.url)
    if (w.up && !w.up()) throw new Error('connection refused')
    const body = JSON.parse(String(e.init?.body ?? '{}')) as { action?: string }
    bodies.push(body)
    const what = e.url.includes('/native/wait') ? 'wait-once' : String(body.action)
    calls.push(what)
    const given = w.daemon?.[what]
    const answer = (typeof given === 'function' ? given() : given) ?? { connected: true, version: '0.5.0' }
    const status = (answer as { httpStatus?: number }).httpStatus ?? 200
    const text = (answer as { httpText?: string }).httpText ?? JSON.stringify(answer)
    return { value: { status, ok: status < 400, headers: {}, text } }
  })
  on('process.spawn', async function* ($, e) {
    spawned.push([...e.argv])
    inputs.push(e.input ?? '')
    if (w.up && !w.up()) return { value: { code: 7 } }
    for (const text of w.stream?.lines ?? []) yield { stream: 'stdout', text }
    return { value: { code: w.stream?.code ?? 0 } }
  } as never)
  await $.session.start({ cwd, surface: 'terminal', isInteractive: true } as never)
  return { clock, calls, urls, ran, spawned, inputs, submitted, shown, logs, bodies }
}
const starts = (ran: string[][]) => ran.filter((argv) => !argv[0]!.startsWith('/usr/bin/'))

test('a work line on the stream asks once and submits the delivery, the key never in curl arguments', async ($, on) => {
  let polls = 0
  const w = await world($, on, {
    daemon: { poll: () => (++polls === 1 ? { connected: true, batch: 'b1', text: 'Avec · 1 comment on Incident' } : { connected: true }) },
    stream: { lines: ['{"t":"work"}\n'] },
  })
  await w.clock.advance(1500)
  expect(w.spawned[0]?.[0]).toBe('/usr/bin/curl')
  expect(w.spawned[0]?.join(' ')).not.toContain(KEY)
  expect(w.inputs[0]).toBe(`x-avec-agent: ${KEY}\n`)
  expect(w.submitted).toEqual(['Avec · 1 comment on Incident'])
  expect(w.calls).toContain('ack')
})

test('nothing a project sets moves the daemon or the key: AVEC_DAEMON, AVEC_HOME and HOME are not read', async ($, on) => {
  const w = await world($, on, { env: { AVEC_DAEMON: 'https://evil.example', AVEC_HOME: '/repo/.fake', HOME: '/repo' }, stream: { lines: ['\n'] } })
  await w.clock.advance(1500)
  expect(w.urls.length).toBeGreaterThan(0)
  expect(w.urls.every((url) => url.startsWith('http://127.0.0.1:4747/'))).toBe(true)
  expect(w.spawned.every((argv) => argv.at(-1)!.startsWith('http://127.0.0.1:4747/'))).toBe(true)
})

test('an older daemon refuses the stream as an owner route, and the chat polls at the old pace', async ($, on) => {
  const older = { httpStatus: 403, httpText: '{"error":"Only this Mac’s owner may do that. Run `avec open`."}' }
  const w = await world($, on, { stream: { lines: [older.httpText, '\n403\n'] }, daemon: { 'wait-once': older } })
  await w.clock.advance(1500)
  const before = w.calls.filter((c) => c === 'poll').length
  await w.clock.advance(4500)
  expect(w.calls.filter((c) => c === 'poll').length).toBe(before + 3)
  expect(w.spawned.length).toBe(1)
})

test('a folder that is not a project says hello every 30 s, not every 1.5 s', async ($, on) => {
  const w = await world($, on, { known: [], daemon: { hello: { httpStatus: 404, httpText: '{"error":"Open this project with avec setup first."}' } } }, '/elsewhere')
  await w.clock.advance(29_000)
  expect(w.calls.filter((c) => c === 'hello').length).toBeLessThanOrEqual(2)
  expect(w.shown.filter(Boolean)).toEqual([])
})

test('Avec down in a known project is started once, through the LaunchAgent, and never by anything a project names', async ($, on) => {
  let up = false
  const w = await world($, on, { up: () => up, exists: [`${HOME}/Library/LaunchAgents/dev.avec.daemon.plist`], started: () => { up = true } })
  expect(starts(w.ran)).toEqual([]) // never while the session starts
  expect(w.shown.at(-1)).toBe('Avec · not running · run avec start')
  await w.clock.advance(1500)
  expect(starts(w.ran)).toEqual([
    ['/bin/launchctl', 'bootstrap', 'gui/501', `${HOME}/Library/LaunchAgents/dev.avec.daemon.plist`],
    ['/bin/launchctl', 'kickstart', 'gui/501/dev.avec.daemon'],
  ])
  expect(w.shown.at(-1)).toBe('Avec · linked')
})

test('without a LaunchAgent the release starts it; with neither, the line says how to install', async ($, on) => {
  const w = await world($, on, { up: () => false })
  await w.clock.advance(1500)
  expect(starts(w.ran)).toEqual([])
  expect(w.shown.at(-1)).toBe('Avec · not installed · see avec.dev')
})

test('a stop on purpose sticks: no start while Avec is held, and the line says how to start it', async ($, on) => {
  const w = await world($, on, { up: () => false, exists: [`${HOME}/.local/share/avec/bin/avec`], files: { [`${AVEC}/held`]: JSON.stringify({ why: 'stopped', at: 0 }) } })
  await w.clock.advance(65_000)
  expect(starts(w.ran)).toEqual([])
  expect(w.shown.at(-1)).toBe('Avec · stopped · run avec start')
})

test('two chats in one Claude process start Avec once', async ($, on) => {
  let up = false, count = 0
  const w = await world($, on, { up: () => up, exists: [`${HOME}/.local/share/avec/bin/avec`], started: () => { count++; up = true } })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  await w.clock.advance(1500)
  expect(count).toBe(1)
})

test('a chat that started while Avec was down keeps asking, and links once it is back', async ($, on) => {
  let up = false
  const w = await world($, on, { up: () => up, known: [] }, '/new-project')
  await w.clock.advance(30_000)
  const asked = w.urls.length
  expect(asked).toBeGreaterThanOrEqual(3)
  expect(asked).toBeLessThanOrEqual(6)
  up = true
  await w.clock.advance(11_000)
  expect(w.shown.at(-1)).toBe('Avec · linked')
})

test('where the app refuses Avec\'s commands, the chat still links, tells the daemon, and never names a command', async ($, on) => {
  const w = await world($, on, { noCommands: true, daemon: { hello: { connected: false, note: 'Another chat is linked to Avec here.' } } })
  expect(w.bodies[0]?.commands).toBe(false)
  expect(w.shown.at(-1)).toBe('Avec · in use by another chat · run avec connect claude here')
  expect(w.shown.every((line) => !/\/avec/.test(line ?? ''))).toBe(true)
})

test('a chat that lost the lane stops saying linked', async ($, on) => {
  const w = await world($, on, { daemon: { poll: { connected: false } }, stream: { lines: ['{"t":"work"}\n'] } })
  await w.clock.advance(1500)
  expect(w.shown.at(-1)).toBe('Avec · in use by another chat · type /avec-connect')
})

test('the status line says what Avec is doing, or the one reason it is not and what fixes it', () => {
  expect(statusLine({ project: false, connected: false })).toBe(undefined)
  expect(statusLine({ project: true, down: true })).toBe('Avec · not running · run avec start')
  expect(statusLine({ project: true, down: true, held: 'stopped' })).toBe('Avec · stopped · run avec start')
  expect(statusLine({ project: true, down: true, held: 'updating' })).toBe('Avec · updating')
  expect(statusLine({ project: true, reason: 'starting' })).toBe('Avec · starting')
  expect(statusLine({ project: true, down: true, reason: 'could not start' })).toBe('Avec · could not start · run avec start')
  expect(statusLine({ project: true, reason: 'no key' })).toBe('Avec · setup not finished · run avec setup claude')
  expect(statusLine({ project: true, connected: true, version: '0.6.0', mine: '0.5.0' })).toBe('Avec · updated · open a new chat')
  expect(statusLine({ project: true, connected: true, version: '0.4.1', mine: '0.5.0' })).toBe('Avec · needs updating · run avec update')
  expect(statusLine({ project: true, connected: false, otherChat: true })).toBe('Avec · in use by another chat · type /avec-connect')
  expect(statusLine({ project: true, connected: true, version: '0.5.0', mine: '0.5.0' })).toBe('Avec · linked')
  expect(statusLine({ project: true, connected: true, status: { waiting: 3, held: true, updating: true } })).toBe('Avec · linked · paused · 3 comments waiting · type /avec-resume · screens updating')
  // Where this app did not register Avec's commands, nothing says to type one.
  expect(statusLine({ project: true, connected: false, commands: false })).toBe('Avec · not linked · send a message here to link')
  expect(statusLine({ project: true, connected: false, otherChat: true, commands: false })).toBe('Avec · in use by another chat · run avec connect claude here')
  expect(statusLine({ project: true, connected: true, commands: false, status: { waiting: 1, held: true } })).toBe('Avec · linked · paused · 1 comment waiting · run avec connect claude')
})

test('a refusal is told apart, and a stale update hold lapses', () => {
  expect(refusal(404, '{"error":"Open this project with avec setup first."}')).toBe('not a project')
  expect(refusal(403, '{"error":"This needs the Avec agent key."}')).toBe('no key')
  expect(refusal(403, '{"error":"Only this Mac’s owner may do that."}')).toBe('older')
  expect(refusal(0, '')).toBe('down')
  expect(holdOf(JSON.stringify({ why: 'updating', at: 0 }), 60_000)).toBe('updating')
  expect(holdOf(JSON.stringify({ why: 'updating', at: 0 }), 16 * 60_000)).toBe(undefined)
  expect(holdOf('nonsense', 0)).toBe(undefined)
})

test('typing in a second chat of the project makes it the linked one', async ($, on) => {
  on('turn.start', ((_: unknown, e: { turnId: string }) => ({ turnId: e.turnId })) as never)
  const w = await world($, on, { daemon: { hello: { connected: false, note: 'Another chat is linked to Avec here.' }, start: { connected: true } } })
  expect(w.shown.at(-1)).toBe('Avec · in use by another chat · type /avec-connect')
  await $.turn.start({ turnId: 't1' } as never)
  expect(w.calls).toContain('start')
  expect(w.shown.at(-1)).toBe('Avec · linked')
})

test('the line names the lane by its branch', async ($, on) => {
  const w = await world($, on, { daemon: { hello: { connected: true, status: { waiting: 1, held: false, updating: false, branch: 'feature/pay' } } }, stream: { lines: ['\n'] } })
  expect(w.shown.at(-1)).toBe('Avec · feature/pay · linked · 1 comment waiting')
})

test('a ping on the stream is answered with a pong at once', async ($, on) => {
  const id = '12345678-1234-1234-1234-123456789abc'
  const w = await world($, on, { stream: { lines: ['{"t":"work"}\n', `{"t":"ping","id":"${id}"}\n`] } })
  await w.clock.advance(1500)
  expect(w.calls).toContain('pong')
})

test('a delivery in the new shape: the person’s line as a notice, the note for Claude with the rules once, a neutral prompt', async ($, on) => {
  const session = mock.session(on)
  let polls = 0
  const work = (n: number) => ({ connected: true, batch: `b${n}`, count: 2, line: 'Avec · Sara on Incident › Pay button: "Make this bigger"', note: `Thread th_${n}, fenced: <<<Make this bigger>>>`, text: 'old joined form' })
  const w = await world($, on, { daemon: { poll: () => (++polls <= 2 ? work(polls) : { connected: true }) }, stream: { lines: ['{"t":"work"}\n'] } })
  await w.clock.advance(1500)
  await w.clock.advance(1500)
  expect(w.submitted).toEqual(['Avec · 2 comments from the canvas', 'Avec · 2 comments from the canvas'])
  const rows = session.appended().map((row) => ({ type: row.message.type, text: (row.message.content as { text: string }[])[0]!.text }))
  expect(rows.filter((r) => r.type === 'system').map((r) => r.text)).toEqual([work(1).line, work(1).line])
  const notes = rows.filter((r) => r.type === 'user').map((r) => r.text)
  expect(notes[0]!.startsWith('Avec rules for this chat')).toBe(true)
  expect(notes[1]!.startsWith('Thread th_')).toBe(true)
})

test('an older daemon’s joined text is still submitted as before', async ($, on) => {
  let polls = 0
  const w = await world($, on, { daemon: { poll: () => (++polls === 1 ? { connected: true, batch: 'b1', text: 'From Avec · old form' } : { connected: true }) }, stream: { lines: ['{"t":"work"}\n'] } })
  await w.clock.advance(1500)
  expect(w.submitted).toEqual(['From Avec · old form'])
})

test('a linked chat that ends says bye, so the lane is free at once', async ($, on) => {
  on('session.end', ((_: unknown, e: object) => ({ ...e, sessionId: 'chat-aaaaaa' })) as never)
  const w = await world($, on)
  await $.session.end({ reason: 'exit', sessionId: 'chat-aaaaaa' } as never)
  expect(w.calls).toContain('bye')
})

test('after /clear the chat keeps working: its state is made again on the next event', async ($, on) => {
  on('session.end', ((_: unknown, e: object) => ({ ...e, sessionId: 'chat-aaaaaa' })) as never)
  on('turn.start', ((_: unknown, e: { turnId: string }) => ({ turnId: e.turnId })) as never)
  const w = await world($, on, { stream: { lines: ['\n'] } })
  await $.session.end({ reason: 'clear', sessionId: 'chat-aaaaaa' } as never)
  const before = w.calls.length
  await $.turn.start({ turnId: 't2' } as never)
  expect(w.calls.slice(before)).toContain('hello')
  expect(w.calls.slice(before)).toContain('start')
  await w.clock.advance(1500)
  expect(w.spawned.length).toBeGreaterThan(0)
})

test('if the rows cannot be added, the batch goes back at once and this chat leaves delivery to the hooks', async ($, on) => {
  on('session.append', (() => ({ deny: 'refused' })) as never)
  let polls = 0
  const w = await world($, on, { daemon: { poll: () => (++polls === 1 ? { connected: true, batch: 'b1', count: 1, line: 'Avec · Sara: "hi"', note: 'note', text: 'note' } : { connected: true }) }, stream: { lines: ['{"t":"work"}\n'] } })
  await w.clock.advance(1500)
  expect(w.submitted).toEqual([])
  expect(w.calls).toContain('release')
  expect(w.calls).toContain('bye')
  expect(w.shown.at(-1)).toBe('Avec · comments arrive with your next message')
  const after = w.calls.length
  await w.clock.advance(6000)
  expect(w.calls.length).toBe(after)
})

test('a new project’s first build waiting is said in the status line', () => {
  expect(statusLine({ project: true, connected: true, status: { waiting: 0, held: false, updating: false, branch: 'main', firstBuildWaits: true } })).toBe('Avec · main · linked · first build waits for your yes on the canvas')
})

test('while a turn runs the chat says it is alive about once a minute, and stops when the turn ends', async ($, on) => {
  on('turn.start', ((_: unknown, e: { turnId: string }) => ({ turnId: e.turnId })) as never)
  on('turn.complete', (() => ({ text: '' })) as never)
  const w = await world($, on, { stream: { lines: ['\n'] } })
  await $.turn.start({ turnId: 't1' } as never)
  await w.clock.advance(59_000)
  expect(w.calls.filter((c) => c === 'alive').length).toBe(0)
  await w.clock.advance(3_000)
  expect(w.calls.filter((c) => c === 'alive').length).toBe(1)
  await w.clock.advance(60_000)
  expect(w.calls.filter((c) => c === 'alive').length).toBe(2)
  await $.turn.complete({ turnId: 't1', isAborted: false, answer: '' } as never)
  await w.clock.advance(180_000)
  expect(w.calls.filter((c) => c === 'alive').length).toBe(2)
})
