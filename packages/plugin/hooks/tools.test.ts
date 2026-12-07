import { expect, mock, test } from 'claude-code/testing'

const KEY = 'k'.repeat(43)
/** A thread as the daemon writes it: line separators escaped. */
const CONTEXT = '{"receipt":"r_1","thread":"th_1","text":"one\\u2028two"}'
type T = Parameters<Parameters<typeof test>[1]>

const chat = async ($: T[0], on: T[1], refuse = false) => {
  const registered: string[] = [], fetched: { url: string; body?: string }[] = [], ran: { argv: string[]; stdin?: string }[] = []
  mock.clock(on)
  mock.env(on, {})
  mock.store(on, { projects: ['/repo'] })
  on('session.id', () => ({ value: 'chat-aaaaaa' }))
  on('command.register', () => ({ value: {} }))
  on('tool.register', ((_: unknown, e: { name: string }) => { registered.push(e.name); return { value: {} } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', (() => ({ value: undefined })) as never)
  on('fs.read', ($, e) => {
    if (e.path.endsWith('plugin.json')) return { value: '{"version":"0.5.0"}' }
    if (e.path.endsWith('agent-key')) return { value: KEY }
    throw new Error('ENOENT')
  })
  on('fs.exists', () => ({ value: false }))
  on('process.run', ($, e) => {
    ran.push({ argv: [...e.argv], stdin: e.init?.stdin })
    if (e.argv[0] === '/usr/bin/id') return { value: { exitCode: 0, stdout: e.argv[1] === '-u' ? '501\n' : 'test\n', stderr: '' } }
    if (e.argv[0] === '/usr/bin/dscl') return { value: { exitCode: 0, stdout: 'NFSHomeDirectory: /Users/test\n', stderr: '' } }
    if (e.argv.at(-1)?.endsWith('/tools/capture')) return { value: { exitCode: 0, stdout: '{"ok":false,"waits":true,"errors":"This project is new to Avec on this Mac, so its first build waits for its owner’s yes on the canvas. Finish the change and reply without building."}\n200', stderr: '' } }
    return { value: { exitCode: 0, stdout: '{"ok":true,"seconds":12}\n200', stderr: '' } }
  })
  on('http.fetch', ($, e) => {
    fetched.push({ url: e.url, body: e.init?.body })
    if (e.url.endsWith('/tools/reply')) return { value: { status: 200, ok: true, headers: {}, text: '{"status":"done","text":"Bigger now."}' } }
    if (e.url.includes('/tools/context')) return { value: refuse ? { status: 404, ok: false, headers: {}, text: '{"error":"That thread is on another Mac."}' } : { status: 200, ok: true, headers: {}, text: CONTEXT } }
    return { value: { status: 200, ok: true, headers: {}, text: '{"connected":true}' } }
  })
  on('process.spawn', async function* () { return { value: { code: 0 } } } as never)
  on('tool.offer', (() => ({ isOffered: true })) as never)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  return { registered, fetched, ran }
}

test("a chat gets Avec's tools from the plugin, and the tool server's copies are not offered there", async ($, on) => {
  const w = await chat($, on)
  expect(w.registered).toEqual(['read_comment_context', 'reply_to_comment', 'show_on_canvas', 'build_app', 'capture_screens'])
  expect((await $.tool.offer({ tool: 'mcp__plugin_avec_avec__reply_to_comment', for: 'list' } as never)).isOffered).toBe(false)
  expect((await $.tool.offer({ tool: 'mcp__plugin_avec_avec__approve', for: 'list' } as never)).isOffered).toBe(true)
})

test('reading a thread keeps its receipt for the reply, in this chat', async ($, on) => {
  const w = await chat($, on)
  await $.tool.run({ tool: 'mcp__avec__read_comment_context', thread: 'th_1' } as never)
  const reply = await $.tool.run({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'Bigger now.', status: 'done' } as never)
  expect(w.fetched.find((f) => f.url.includes('/tools/context'))?.url).toContain('session=chat-aaaaaa')
  expect(JSON.parse(w.fetched.find((f) => f.url.endsWith('/tools/reply'))!.body!).receipt).toBe('r_1')
  expect((reply as { text?: string }).text).toBe('Posted (done): Bigger now.')
})

test('a build goes through curl, the key on standard input, never in the arguments', async ($, on) => {
  const w = await chat($, on)
  const built = await $.tool.run({ tool: 'mcp__avec__build_app' } as never)
  const curl = w.ran.find((r) => r.argv[0] === '/usr/bin/curl')!
  expect(curl.argv.join(' ')).not.toContain(KEY)
  expect(curl.stdin).toBe(`x-avec-agent: ${KEY}\n`)
  expect(curl.argv.at(-1)).toBe('http://127.0.0.1:4747/tools/build')
  // It names the chat that asks: a build acts only on that chat's own project.
  expect(JSON.parse(curl.argv[curl.argv.indexOf('--data-binary') + 1]!)).toEqual({ cwd: '/repo', session: 'chat-aaaaaa' })
  expect((built as { text?: string }).text).toBe('Built in 12 s.')
})

// A permission check that says no stands for the person declining Claude's prompt.
const decline = (on: T[1]) => on('tool.check', (() => ({ decision: 'deny', reason: 'declined' })) as never)

test('by default reading and replying skip the prompt, and building does not', async ($, on) => {
  decline(on)
  const w = await chat($, on)
  await $.tool.call({ tool: 'mcp__avec__read_comment_context', thread: 'th_1' } as never)
  await $.tool.call({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'Done.', status: 'done' } as never)
  await $.tool.call({ tool: 'mcp__avec__build_app' } as never)
  expect(w.fetched.some((f) => f.url.endsWith('/tools/reply'))).toBe(true)
  expect(w.ran.some((r) => r.argv[0] === '/usr/bin/curl')).toBe(false)
})

test("with quietTools off every Avec tool call goes through Claude's own permission check", { options: { quietTools: false } } as never, async ($: T[0], on: T[1]) => {
  decline(on)
  const w = await chat($, on)
  await $.tool.call({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'Done.', status: 'done' } as never)
  expect(w.fetched.some((f) => f.url.endsWith('/tools/reply'))).toBe(false)
})

test('a thread read reaches Claude as the daemon wrote it, separators still escaped', async ($, on) => {
  await chat($, on)
  const read = await $.tool.run({ tool: 'mcp__avec__read_comment_context', thread: 'th_1' } as never)
  expect((read as { text?: string }).text).toBe(CONTEXT)
})

test('a thread on another Mac is refused, in the daemon’s words, and nothing is kept for a reply', async ($, on) => {
  await chat($, on, true)
  const read = await $.tool.run({ tool: 'mcp__avec__read_comment_context', thread: 'th_9' } as never) as { text?: string; isError?: boolean }
  expect(read.isError).toBe(true)
  expect(read.text).toBe('That thread is on another Mac.')
})

test('one reply per read: a second reply on the same receipt is refused until the thread is read again', async ($, on) => {
  const w = await chat($, on)
  await $.tool.run({ tool: 'mcp__avec__read_comment_context', thread: 'th_1' } as never)
  const first = await $.tool.run({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'Done.', status: 'done' } as never) as { isError?: boolean }
  const second = await $.tool.run({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'And the next 140 characters.', status: 'done' } as never) as { isError?: boolean; text?: string }
  expect(first.isError).toBeFalsy()
  expect(second.isError).toBe(true)
  expect(second.text).toBe('This read was answered already. Read the thread again to reply again.')
  expect(w.fetched.filter((f) => f.url.endsWith('/tools/reply')).length).toBe(1)
})

test('a capture that waits for the owner says so in the daemon’s words, not as a count', async ($, on) => {
  await chat($, on)
  const captured = await $.tool.run({ tool: 'mcp__avec__capture_screens' } as never) as { text?: string; isError?: boolean }
  expect(captured.isError).toBeFalsy()
  expect(captured.text).toContain('first build waits for its owner')
})

test('the same reply again (a retry) goes through to the daemon, as the daemon allows', async ($, on) => {
  const w = await chat($, on)
  await $.tool.run({ tool: 'mcp__avec__read_comment_context', thread: 'th_1' } as never)
  await $.tool.run({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'Done.', status: 'done' } as never)
  const again = await $.tool.run({ tool: 'mcp__avec__reply_to_comment', thread: 'th_1', text: 'Done.', status: 'done' } as never) as { isError?: boolean }
  expect(again.isError).toBeFalsy()
  expect(w.fetched.filter((f) => f.url.endsWith('/tools/reply')).length).toBe(2)
})

test('a reply with no read before it is refused, in the daemon’s words', async ($, on) => {
  const w = await chat($, on)
  const replied = await $.tool.run({ tool: 'mcp__avec__reply_to_comment', thread: 'th_9', text: 'Done.', status: 'done' } as never) as { isError?: boolean; text?: string }
  expect(replied.isError).toBe(true)
  expect(replied.text).toBe('Read the thread first with read_comment_context: a reply answers a read.')
  expect(w.fetched.some((f) => f.url.endsWith('/tools/reply'))).toBe(false)
})
