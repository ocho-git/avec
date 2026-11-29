import { expect, test } from 'claude-code/testing'
import { quietLine } from './register.mjs'

const row = (tool: string, input: unknown, isRunning = false, isErrored = false) => ({
  plugin: 'avec',
  component: 'ToolUse',
  requestId: 'toolu_1',
  props: { tool_use_id: 'toolu_1', tool, input, isRunning, isErrored, isInterrupted: false },
}) as const

test('an Avec reply is one quiet line, on every surface', async ($) => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    for (const tool of ['mcp__plugin_avec_avec__reply_to_comment', 'mcp__avec__reply_to_comment']) {
      const ui = await $.ui.mount({ ...row(tool, { thread: 'th_1', text: 'The pay button is 56 pt tall now.', status: 'done' }), surface } as never)
      expect((await ui.find({ type: 'Text', text: /Avec/ }))?.text).toBe('Avec · replied on the canvas: "The pay button is 56 pt tall now."')
      await ui.unmount()
    }
  }
})

test('another tool, and the expanded row, are left to the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, {}, 'engine')
  })
  for (const props of [row('Bash', { command: 'ls' }), { ...row('mcp__avec__build_app', {}), props: { ...row('mcp__avec__build_app', {}).props, isExpanded: true } }]) {
    const ui = await $.ui.mount({ ...props, surface: 'terminal' } as never)
    expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
    await ui.unmount()
  }
})

test('each Avec tool says what it did in the canvas words', () => {
  expect(quietLine('mcp__avec__read_comment_context', { thread: 'th_1' }, true, false)).toBe('Avec · reading the thread…')
  expect(quietLine('mcp__avec__read_comment_context', { thread: 'th_1' }, false, false)).toBe('Avec · read the thread')
  expect(quietLine('mcp__avec__reply_to_comment', { text: 'Which blue?', status: 'question' }, false, false)).toBe('Avec · asked on the canvas: "Which blue?"')
  expect(quietLine('mcp__avec__reply_to_comment', { text: 'x' }, false, true)).toBe('Avec · the reply did not go through')
  expect(quietLine('mcp__avec__build_app', {}, false, false)).toBe('Avec · built the app')
  expect(quietLine('mcp__avec__approve', {}, false, false)).toBe(undefined)
  expect(quietLine('mcp__other__reply_to_comment', {}, false, false)).toBe(undefined)
  expect(quietLine('mcp__avec__reply_to_comment', { text: 'a\n'.repeat(200) }, false, false)?.length).toBeLessThan(180)
})
