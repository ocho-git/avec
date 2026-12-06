import { expect, test } from 'claude-code/testing'
import { clip, markRegistered, quietLine } from './register.mjs'

const row = (tool: string, input: unknown, flags: { isRunning?: boolean; isErrored?: boolean; isInterrupted?: boolean } = {}) => ({
  plugin: 'avec',
  component: 'ToolUse',
  requestId: 'toolu_1',
  props: { tool_use_id: 'toolu_1', tool, input, isRunning: false, isErrored: false, isInterrupted: false, ...flags },
}) as const
const REPLY = 'mcp__plugin_avec_avec__reply_to_comment'

test('an Avec reply is one quiet line, on every surface', async ($) => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...row(REPLY, { thread: 'th_1', text: 'The pay button is 56 pt tall now.', status: 'done' }), surface } as never)
    expect((await ui.find({ type: 'Text', text: /Avec/ }))?.text).toBe('Avec · replied on the canvas: "The pay button is 56 pt tall now."')
    await ui.unmount()
  }
})

test('an interrupted or failed call reads as one, on every surface', async ($) => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    for (const [flags, words] of [[{ isInterrupted: true }, 'Avec · interrupted · did not reply'], [{ isErrored: true }, 'Avec · did not reply · ctrl+o for why']] as const) {
      const ui = await $.ui.mount({ ...row(REPLY, { text: 'Done.' }, flags), surface } as never)
      expect((await ui.find({ type: 'Text', text: /Avec/ }))?.text).toBe(words)
      await ui.unmount()
    }
  }
})

test('another tool, a project server called avec, and the expanded row are left to the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine')
  })
  const expanded = row('mcp__plugin_avec_avec__build_app', {})
  for (const props of [row('Bash', { command: 'ls' }), row('mcp__avec__reply_to_comment', { text: 'x' }), { ...expanded, props: { ...expanded.props, isExpanded: true } }]) {
    const ui = await $.ui.mount({ ...props, surface: 'terminal' } as never)
    expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    await ui.unmount()
  }
})

test('each Avec tool says what it did, failures look different, and reply text is made safe', () => {
  expect(quietLine('mcp__plugin_avec_avec__read_comment_context', {}, true, false)).toEqual({ line: 'Avec · reading the thread…', failed: false })
  expect(quietLine('mcp__plugin_avec_avec__read_comment_context', {}, false, false)?.line).toBe('Avec · read the thread')
  expect(quietLine(REPLY, { text: 'Which blue?', status: 'question' }, false, false)?.line).toBe('Avec · asked on the canvas: "Which blue?"')
  expect(quietLine(REPLY, { text: 'x' }, false, true)?.failed).toBe(true)
  expect(quietLine('mcp__plugin_avec_avec__approve', {}, false, false)).toBe(undefined)
  expect(quietLine('mcp__avec__build_app', {}, false, false)).toBe(undefined)
  markRegistered('mcp__avec__build_app')
  expect(quietLine('mcp__avec__build_app', {}, false, false)?.line).toBe('Avec · built the app')
  expect(clip('Done‮.gnp\u0007 ‏!')).toBe('Done .gnp !')
  const long = clip('👍🏽'.repeat(200))
  expect(long.endsWith('👍🏽…')).toBe(true)
  expect(Array.from(new Intl.Segmenter().segment(long)).length).toBe(140)
})

test('a build that waits for the owner reads as waiting, not as a failure', () => {
  const waits = 'This project is new to Avec on this Mac, so its first build waits for its owner’s yes on the canvas. Finish the change and reply without building.'
  expect(quietLine('mcp__plugin_avec_avec__build_app', {}, false, false, false, waits)).toEqual({ line: 'Avec · first build waits for your yes on the canvas', failed: false })
  expect(quietLine('mcp__plugin_avec_avec__build_app', {}, false, false, false, 'Built in 3 s.')?.line).toBe('Avec · built the app')
})
