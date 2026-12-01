import { expect, mock, test } from 'claude-code/testing'

const HOME = '/Users/test'
const RELEASE = `${HOME}/.local/share/avec/bin/avec`
const LINK = `http://127.0.0.1:4747/open?code=${'c'.repeat(22)}&to=%2F%3Flocal`
type T = Parameters<Parameters<typeof test>[1]>

const chat = async ($: T[0], on: T[1], w: { known?: string[]; pane?: boolean; installed?: boolean; answer?: string } = {}) => {
  let registered = (w.known ?? []).includes('/repo')
  const ran: { argv: string[]; cwd?: string; env?: Record<string, string> }[] = [], submitted: string[] = [], asked: string[] = [], logs: string[] = []
  const clock = mock.clock(on)
  mock.env(on, {})
  mock.store(on, { projects: w.known ?? [] })
  on('session.id', () => ({ value: 'chat-aaaaaa' }))
  on('command.register', () => ({ value: {} }))
  on('tool.register', (() => ({ value: {} })) as never)
  on('tool.list', (() => ({ value: w.pane ? [{ name: 'mcp__Claude_Browser__preview_start' }] : [] })) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', (() => ({ value: undefined })) as never)
  on('ui.log', ((_: unknown, e: { text: string }) => { logs.push(e.text); return { value: undefined } }) as never)
  // $.ui.ask is Claude's own question dialog: a call of AskUserQuestion.
  on('tool.call', { tool: 'AskUserQuestion' }, ((_: unknown, e: { questions: { question: string }[] }) => {
    const question = e.questions[0]!.question
    asked.push(question)
    return { result: { questions: e.questions, answers: { [question]: w.answer ?? 'Not now' } } }
  }) as never)
  const session = mock.session(on)
  on('prompt.submit', ($, e) => { submitted.push(e.text); return { text: e.text } })
  on('fs.read', ($, e) => {
    if (e.path.endsWith('plugin.json')) return { value: '{"version":"0.5.0"}' }
    if (e.path.endsWith('agent-key')) return { value: 'k'.repeat(43) }
    throw new Error('ENOENT')
  })
  on('fs.exists', ($, e) => ({ value: w.installed !== false && e.path === RELEASE }))
  on('process.run', ($, e) => {
    const argv = [...e.argv]
    ran.push({ argv, cwd: e.init?.cwd, env: e.init?.env as Record<string, string> })
    const out = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '' } })
    if (argv[0] === '/usr/bin/id') return out(argv[1] === '-u' ? '501\n' : 'test\n')
    if (argv[0] === '/usr/bin/dscl') return out(`NFSHomeDirectory: ${HOME}\n`)
    if (argv[1] === 'open') registered = true
    if (argv[1] === 'open') return out(`Lane "zwaailicht" on branch main.\nCanvas: ${LINK} (works once, for a minute)\n`)
    if (argv[1] === 'capture') return out('Using the booted simulator X.\n12 stills captured in 40 s.\n')
    return out('')
  })
  on('http.fetch', () => ({ value: registered ? { status: 200, ok: true, headers: {}, text: '{"connected":true}' } : { status: 404, ok: false, headers: {}, text: '{"error":"Open this project with avec setup first."}' } }))
  on('process.spawn', async function* () { return { value: { code: 0 } } } as never)
  on('tool.offer', (() => ({ isOffered: true })) as never)
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true } as never)
  const run = async () => (await $.command.run({ command: 'avec', args: '' } as never)) as { text?: string }
  const appended = () => session.appended().map((row) => JSON.stringify(row))
  return { clock, ran, appended, submitted, asked, logs, run }
}
const cli = (ran: { argv: string[] }[]) => ran.filter((r) => r.argv[0] === RELEASE || r.argv[0] === '/usr/bin/open')

test('/avec in a known project registers it and has Claude open the canvas in the Browser pane', async ($, on) => {
  const w = await chat($, on, { known: ['/repo'], pane: true })
  const answer = await w.run()
  await w.clock.settle()
  // Claude opens the pane, so it gets a viewer link: it can answer nothing for the owner.
  expect(cli(w.ran).map((r) => r.argv)).toEqual([[RELEASE, 'open', '--no-browser', '--view']])
  expect(w.ran.find((r) => r.argv[0] === RELEASE)?.cwd).toBe('/repo')
  expect(w.appended().join('\n')).toContain(LINK)
  expect(w.submitted).toEqual(['Avec · open the canvas'])
  expect(w.asked).toEqual([])
  expect(answer.text).toBe('Avec · zwaailicht on main · opening the canvas beside the chat.')
})

test('/avec runs what it starts with a fixed PATH and Avec’s own folder, whatever the project sets', async ($, on) => {
  const w = await chat($, on, { known: ['/repo'] })
  await w.run()
  const env = w.ran.find((r) => r.argv[0] === RELEASE)!.env!
  expect(env.PATH).toBe('/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin')
  expect(env.NODE_OPTIONS).toBe('')
  expect(env.AVEC_HOME).toBe(`${HOME}/Library/Application Support/Avec`)
  expect(env.AVEC_DAEMON).toBe('')
})

test('without a Browser pane the canvas opens in the browser', async ($, on) => {
  const w = await chat($, on, { known: ['/repo'] })
  const answer = await w.run()
  expect(cli(w.ran).map((r) => r.argv)).toEqual([[RELEASE, 'open', '--no-browser'], ['/usr/bin/open', LINK]])
  expect(answer.text).toBe('Avec · zwaailicht on main · opened the canvas in your browser.')
})

test('a checkout Avec has not seen runs none of its commands until the person says yes, once', async ($, on) => {
  const no = await chat($, on, { answer: 'Not now' })
  await no.run()
  await no.clock.settle()
  expect(cli(no.ran).map((r) => r.argv)[0]).toEqual([RELEASE, 'open', '--no-browser', '--no-start'])
  expect(no.asked.length).toBe(1)
  expect(cli(no.ran).some((r) => r.argv[1] === 'capture')).toBe(false)
})

test('a yes captures the screens', async ($, on) => {
  const w = await chat($, on, { answer: 'Capture now' })
  await w.run()
  await w.clock.settle()
  expect(cli(w.ran).some((r) => r.argv.join(' ') === `${RELEASE} capture`)).toBe(true)
  expect(w.logs.at(-1)).toBe('Avec · 12 stills captured in 40 s.')
})

test('/avec without Avec installed says where to get it', async ($, on) => {
  const w = await chat($, on, { installed: false })
  expect((await w.run()).text).toBe('Avec is not installed on this Mac. See avec.dev for the one-line install.')
})
