import { expect, test } from 'claude-code/testing'

const row = (tool: string, input: unknown, isRunning: boolean) => ({
  plugin: 's9',
  component: 'ToolUse',
  requestId: 'toolu_1',
  props: { tool_use_id: 'toolu_1', tool, input, isRunning, isErrored: false, isInterrupted: false },
}) as const

test('an Avec reply is one quiet line, on every surface', async ($, on) => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...row('mcp__s9__reply', { text: 'The pay button is 56 pt tall now.' }, false), surface } as never)
    const line = await ui.find({ type: 'Text', text: /Avec/ })
    expect(line?.text).toBe('Avec · replied on the canvas: "The pay button is 56 pt tall now."')
    await ui.unmount()
  }
})

test('another tool is left to the engine', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  const ui = await $.ui.mount({ ...row('Bash', { command: 'ls' }, false), surface: 'terminal' } as never)
  expect((await ui.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await ui.unmount()
})
