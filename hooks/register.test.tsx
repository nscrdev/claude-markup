import { expect, test } from 'claude-code/testing'

const ran = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
const COMMAND = {
  command: 'markup',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 200 },
} as const

// Stands in for the canvas server: `pages` is how many canvases are on screen.
const serverOf = (pages: number) => (_: unknown, e: unknown) => {
  const argv = (e as { argv?: readonly string[] }).argv ?? []
  const url = argv[argv.length - 1] ?? ''
  if (url.includes('/api/ping')) return ran(JSON.stringify({ ok: true, version: 4, pages }))
  if (url.endsWith('/api/add')) return ran(JSON.stringify({ opened: ['/pics/a.png'], failed: [] }))

  return ran('')
}

test('with the canvas on screen, an image is added and nothing else is asked', async ($, on) => {
  const prompts: string[] = []
  on('command.register', () => ({ value: { command: 'markup' } }))
  on('env.get', () => ({ value: '/home/me' }))
  on('fs.read', () => ({ value: JSON.stringify({ port: 4000, token: 'tok' }) }))
  on('fs.list', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('process.run', serverOf(1))
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)

    return { text: e.text }
  })

  const said = await $.command.run({ ...COMMAND, args: '/pics/a.png' })
  expect(said.text).toBe('Opened 1 image in Markup.')
  expect(prompts).toEqual([])
})

test('with no canvas on screen, Claude is asked to show it', async ($, on) => {
  on('command.register', () => ({ value: { command: 'markup' } }))
  on('env.get', () => ({ value: '/home/me' }))
  on('fs.read', () => ({ value: JSON.stringify({ port: 4000, token: 'tok' }) }))
  on('fs.list', () => ({ value: [] }))
  on('clock.every', () => ({ value: undefined }))
  on('process.run', serverOf(0))
  on('clock.after', () => ({ value: undefined }))

  const said = await $.command.run({ ...COMMAND, args: '/pics/a.png' })
  expect(said.text).toMatch(/^Opened 1 image in Markup\. Asking Claude to show the canvas/)
  expect(said.text).toMatch(/http:\/\/127\.0\.0\.1:4000\/\?t=tok&s=[a-z0-9]{12}/)
})
