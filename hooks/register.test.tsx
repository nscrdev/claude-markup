import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'markup',
  component: 'Pane',
  requestId: 'markup',
  props: {
    title: 'Markup',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const ran = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

test('an empty pane says how to add an image', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /No image yet/ }))?.text).toMatch(/markup/)
  await ui.unmount()
})

test('a pen stroke and a pin land on the picture, and a pin gets a note field', async ($, on) => {
  on('command.register', () => ({ value: { command: 'markup' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('env.get', () => ({ value: '/home/me' }))
  on('store.get', () => ({ value: undefined }))
  on('process.run', () => ran('/pics/a.png\t200\t100\t/data/prev/1-1.jpg\t200\t100\n'))
  on('fs.read', () => ({ value: { base64: 'AAAA' } }))

  const said = await $.command.run({
    command: 'markup',
    args: '/pics/a.png',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  expect(said.text).toMatch(/Opened 1 image/)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'tab-1-1' })).toBeDefined()

  await ui.press({ key: 'calibration-skip' })
  await ui.press({ key: 'tool-pen' })
  await ui.pointer({ type: 'down', x: 2, y: 1, button: 'left', fine: { x: 2.25, y: 1.5 }, in: 'canvas' })
  await ui.pointer({ type: 'move', x: 6, y: 3, button: 'left', fine: { x: 6.5, y: 3.25 }, in: 'canvas' })
  await ui.pointer({ type: 'up', x: 9, y: 4, button: 'left', fine: { x: 9.75, y: 4.5 }, in: 'canvas' })
  expect((await ui.find({ key: 'tab-1-1' }))?.text).toBe('a.png · 1')

  await ui.press({ key: 'undo' })
  expect((await ui.find({ key: 'tab-1-1' }))?.text).toBe('a.png')
  await ui.press({ key: 'redo' })
  await ui.press({ key: 'tool-pin' })
  await ui.pointer({ type: 'down', x: 2, y: 1, button: 'left', in: 'canvas' })
  await ui.pointer({ type: 'up', x: 2, y: 1, button: 'left', in: 'canvas' })
  expect(await ui.find({ key: 'note-2' })).toBeDefined()
  expect((await ui.find({ key: 'tab-1-1' }))?.text).toBe('a.png · 2')

  // Moving the pin keeps both shapes, and is one step to undo.
  await ui.press({ key: 'tool-move' })
  await ui.pointer({ type: 'down', x: 2, y: 1, button: 'left', in: 'canvas' })
  await ui.pointer({ type: 'up', x: 30, y: 10, button: 'left', in: 'canvas' })
  expect((await ui.find({ key: 'tab-1-1' }))?.text).toBe('a.png · 2')
  await ui.press({ key: 'undo' })
  expect((await ui.find({ key: 'tab-1-1' }))?.text).toBe('a.png · 2')
  await ui.press({ key: 'undo' })
  expect((await ui.find({ key: 'tab-1-1' }))?.text).toBe('a.png · 1')
  await ui.unmount()
})
