import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

// The canvas itself is a web page (web/index.html) served by a small local
// server (scripts/server.py) and shown in the app's browser pane. This module
// is the glue: it starts the server, hands it images, and brings what the
// person sends from the page back into the conversation.

type Engine = EngineInterface
type Server = { port: number; token: string }
// What scripts/server.py calls itself: a server of another version is replaced.
const VERSION = 5

const session = atom({ plugin: 'markup', key: 'session' } as const, '')

let onWindows: boolean | undefined
const isWindows = async ($: Engine): Promise<boolean> => {
  onWindows ??= (await $.session.info()).platform === 'windows'

  return onWindows
}

let dataDir: string | undefined
const home = async ($: Engine): Promise<string> => {
  if (dataDir !== undefined) return dataDir
  // Windows has no HOME of its own unless a shell such as Git Bash sets one.
  const base = (await isWindows($))
    ? ((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? 'C:/Temp').replace(/\\/g, '/')
    : ((await $.env.get('HOME')) ?? '/tmp')
  dataDir = `${base}/.claude/markup`

  return dataDir
}

// scripts/mk.sh on macOS, scripts/mk.ps1 (Windows PowerShell) on Windows:
// the same commands, each in the platform's own terms.
const helper = async ($: Engine, args: readonly string[], stdin?: string) =>
  $.process.run(
    (await isWindows($))
      ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', `${$.plugin.root}/scripts/mk.ps1`, ...args]
      : ['/bin/sh', `${$.plugin.root}/scripts/mk.sh`, ...args],
    {
      timeoutMs: 120000,
      ...(stdin === undefined ? {} : { stdin }),
    },
  )

const curl = async ($: Engine, srv: Server, path: string, body?: unknown) =>
  $.process.run(
    [
      (await isWindows($)) ? 'curl.exe' : 'curl',
      '-s',
      '-m',
      body === undefined ? '2' : '30',
      '-H',
      `X-Token: ${srv.token}`,
      ...(body === undefined ? [] : ['-X', 'POST', '--data-binary', '@-']),
      `http://127.0.0.1:${srv.port}${path}`,
    ],
    body === undefined ? {} : { stdin: JSON.stringify(body) },
  )

const parse = (text: string): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text)

    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The running server as its own file names it, or undefined if none answers. */
const running = async ($: Engine, key = ''): Promise<(Server & { pages: number }) | undefined> => {
  let info: Record<string, unknown>
  try {
    info = parse(await $.fs.read(`${await home($)}/server.json`))
  } catch {
    return undefined
  }
  if (typeof info.port !== 'number' || typeof info.token !== 'string') return undefined
  const srv = { port: info.port, token: info.token }
  const pong = parse((await curl($, srv, `/api/ping?s=${key}`)).stdout)
  if (pong.ok !== true) return undefined
  // A server of another version is not this mod's: `server` starts this one,
  // which takes the old one's place at the same address.
  if (pong.version !== VERSION) return undefined

  return { ...srv, pages: typeof pong.pages === 'number' ? pong.pages : 0 }
}

const server = async ($: Engine, key: string): Promise<(Server & { pages: number }) | undefined> => {
  const up = await running($, key)
  if (up !== undefined) return up
  await helper($, ['serve', `${$.plugin.root}/scripts/server.py`, await home($)])
  for (let i = 0; i < 25; i++) {
    await $.clock.sleep(150)
    const now = await running($, key)
    if (now !== undefined) return now
  }

  return undefined
}

const sessionKey = async ($: Engine): Promise<string> => {
  const kept = await read($, session)
  if (kept !== '') return kept
  const made = Array.from({ length: 12 }, () => Math.floor(Math.random() * 36).toString(36)).join('')
  await update($, session, () => made)

  return made
}

const pageUrl = (srv: Server, key: string): string => `http://127.0.0.1:${srv.port}/?t=${srv.token}&s=${key}`

// What the person sends from the page waits in the outbox as a file named
// for this session; each is taken once and put to Claude.
let isWatching = false
let isDraining = false
const drain = async ($: Engine): Promise<void> => {
  if (isDraining) return
  isDraining = true
  try {
    const key = await read($, session)
    if (key === '') return
    const dir = `${await home($)}/outbox`
    const waiting = (await $.fs.list(dir)).filter(f => f.name.startsWith(`${key}-`) && f.name.endsWith('.json'))
    for (const file of waiting.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = `${dir}/${file.name}`
      const sent = parse(await $.fs.read(path))
      await helper($, ['rm', path])
      if (typeof sent.text !== 'string' || sent.text === '') continue
      if (sent.mode === 'fill') await $.prompt.fill({ text: sent.text, mode: 'append' })
      else await $.prompt.submit({ text: sent.text, asUser: true })
    }
  } catch {
    // No outbox yet, or a file half written: the next tick tries again.
  } finally {
    isDraining = false
  }
}
const watch = ($: Engine): void => {
  if (isWatching) return
  isWatching = true
  $.clock.every(1000, () => void drain($))
}

type Opened = { text: string; url: string; isShown: boolean }

const open = async ($: Engine, paths: readonly string[], replaces?: string): Promise<Opened | undefined> => {
  const key = await sessionKey($)
  const srv = await server($, key)
  if (srv === undefined) return undefined
  watch($)
  let text = 'Markup is open.'
  if (paths.length > 0) {
    const done = parse((await curl($, srv, '/api/add', { session: key, paths, ...(replaces === undefined ? {} : { replaces }) })).stdout)
    const opened = Array.isArray(done.opened) ? done.opened.length : 0
    const failed = Array.isArray(done.failed) ? done.failed.filter((p): p is string => typeof p === 'string') : []
    text =
      [
        opened > 0 ? `Opened ${opened} image${opened === 1 ? '' : 's'} in Markup.` : '',
        failed.length > 0 ? `Not an image I could read: ${failed.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join(' ') || 'No images found.'
  }

  return { text, url: pageUrl(srv, key), isShown: srv.pages > 0 }
}

const DOWN = 'Markup could not start its canvas server (it needs Python 3: python3 on macOS; py, python3 or python on Windows).'

// A mod cannot open the browser pane itself, so Claude is asked to.
const show = ($: Engine, opened: Opened): string => {
  if (opened.isShown) return opened.text
  // Asked from a timer: a hook holding a command or a prompt cannot start a
  // turn of its own.
  $.clock.after(100, () => {
    void $.prompt.submit({
      text: `Open ${opened.url} in the built-in browser pane (the Claude Browser preview tool with that url) so I can mark up images there. Do nothing else, and say only that it is open.`,
    })
  })

  return `${opened.text} Asking Claude to show the canvas; or open it yourself: ${opened.url}`
}

const grab = async ($: Engine, kind: 'clip' | 'shot'): Promise<string> => {
  const ran = await helper($, [kind, await home($)])
  const path = ran.stdout.trim()
  if (ran.exitCode !== 0 || path === '') {
    return kind === 'clip'
      ? 'The clipboard holds no image.'
      : (await isWindows($))
        ? 'No screenshot was taken (the snip was cancelled or timed out).'
        : 'No screenshot was taken (cancelled, or the app lacks Screen Recording permission).'
  }
  const opened = await open($, [path])

  return opened === undefined ? DOWN : show($, opened)
}

type Block = { type?: unknown; text?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } }

/** The images of a `/markup` command's row, as base64; none for any other row. */
const markupImages = (content: unknown): { mediaType: string; data: string }[] => {
  if (!Array.isArray(content)) return []
  const blocks = content as Block[]
  const isMarkup = blocks.some(b => b.type === 'text' && typeof b.text === 'string' && b.text.includes('<command-name>/markup</command-name>'))
  if (!isMarkup) return []

  return blocks.flatMap(b =>
    b.type === 'image' && b.source?.type === 'base64' && typeof b.source.data === 'string'
      ? [{ mediaType: typeof b.source.media_type === 'string' ? b.source.media_type : 'image/png', data: b.source.data }]
      : [],
  )
}

const splitArgs = (args: string): string[] =>
  [...args.matchAll(/"([^"]+)"|'([^']+)'|((?:\\.|\S)+)/g)].map(m =>
    (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1'),
  )

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'markup',
      description: 'Mark up images on a canvas and send the annotations to Claude',
      argumentHint: '[image or folder paths | paste | shot | clear]',
    })
    await $.tool.register({
      name: 'open',
      description:
        "Opens local image files on the person's Markup canvas, where they draw on them and send the annotations back. Use it when they ask to mark up, annotate or point at something in an image or screenshot you have a file path for, and to show them a new version of an image they marked up (set `replaces`). If the result gives a URL to open, open it in the built-in browser pane.",
      inputSchema: {
        type: 'object',
        properties: {
          paths: {
            type: 'array',
            items: { type: 'string' },
            description: 'Absolute paths of image files, or of folders of images',
          },
          replaces: {
            type: 'string',
            description:
              'The original path of the image this one is a newer version of, so the canvas can flip between before and after. Give one path in `paths` with it.',
          },
        },
        required: ['paths'],
      },
    })
    await $.tool.register({
      name: 'resolve',
      description:
        "Reports what became of marks the person sent from their Markup canvas: each mark shows as done, skipped or being worked on, with a short note. Use it as you act on a Markup message's numbered marks.",
      inputSchema: {
        type: 'object',
        properties: {
          image: { type: 'string', description: 'The original path of the image the marks are on' },
          marks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                mark: { type: 'number', description: 'The mark number from the Markup message' },
                status: { type: 'string', enum: ['working', 'done', 'skipped'] },
                note: { type: 'string', description: 'One short line: what was changed, or why it was skipped' },
              },
              required: ['mark', 'status'],
            },
          },
        },
        required: ['marks'],
      },
    })
    // A session that used Markup before a reload goes on listening.
    if ((await read($, session)) !== '') watch($)

    return next(e)
  })

  on('command.run', { command: 'markup' }, async ($, e) => {
    const args = splitArgs(e.args)
    const word = args.length === 1 ? (args[0] ?? '').toLowerCase() : ''
    if (word === 'paste') return { text: await grab($, 'clip') }
    if (word === 'shot' || word === 'screenshot') return { text: await grab($, 'shot') }
    if (word === 'clear') {
      const srv = await running($)
      if (srv !== undefined) await curl($, srv, '/api/clear', { session: await read($, session) })

      return { text: 'Markup cleared.' }
    }
    const opened = await open($, args)

    return { text: opened === undefined ? DOWN : show($, opened) }
  })

  // The tools exist only once this module has registered them, so the types
  // laid before that do not name them yet.
  on('tool.run', { tool: 'mcp__markup__open' } as unknown as { tool: 'Bash' }, async ($, e) => {
    const { paths, replaces } = e as unknown as { paths?: unknown; replaces?: unknown }
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : []
    if (list.length === 0) return { deny: 'paths: give at least one image path.' }
    const opened = await open($, list, typeof replaces === 'string' && replaces !== '' ? replaces : undefined)
    if (opened === undefined) return { deny: DOWN }

    return {
      result: opened.isShown
        ? opened.text
        : `${opened.text} The canvas is not on screen yet: open ${opened.url} in the built-in browser pane (the Claude Browser preview tool with that url) so the person can draw.`,
    }
  })

  on('tool.run', { tool: 'mcp__markup__resolve' } as unknown as { tool: 'Bash' }, async ($, e) => {
    const { image, marks } = e as unknown as { image?: unknown; marks?: unknown }
    const srv = await running($)
    if (srv === undefined) return { result: 'Markup is not open.' }
    const done = parse((await curl($, srv, '/api/resolve', { session: await read($, session), image, marks })).stdout)
    const count = typeof done.count === 'number' ? done.count : 0

    return { result: count === 0 ? 'No mark of that number is open in Markup.' : `Marked ${count} mark${count === 1 ? '' : 's'} in Markup.` }
  })

  // An image sent with `/markup` lands on the canvas from the command's own
  // row: the app keeps the image there, beside the command's name, and
  // `prompt.submit` does not reach it for a command the mod answers itself.
  on('session.append', { door: 'command' }, async ($, e, next) => {
    const stored = await next(e)
    const images = e.agentId === undefined ? markupImages(e.message.content) : []
    if (images.length > 0) {
      // Saved after the row is kept, so the transcript never waits on it. The
      // command has already asked for the canvas to be shown.
      void (async () => {
        const dir = await home($)
        const saved: string[] = []
        for (const [i, image] of images.entries()) {
          const out = `${dir}/inbox/chat-${Date.now()}-${i}.${image.mediaType.split('/')[1] ?? 'png'}`
          if ((await helper($, ['b64', out, 'write'], image.data)).exitCode === 0) saved.push(out)
        }
        if (saved.length > 0) await open($, saved)
      })()
    }

    return stored
  })

  // An image sent with the one word "markup" lands on the canvas, and the
  // word goes no further.
  on('prompt.submit', async ($, e, next) => {
    const images = (e.attachments ?? []).filter(a => a.type === 'image')
    if (images.length === 0 || e.isMeta === true || e.command !== undefined) return next(e)
    const isWord = /^mark ?up$/i.test(e.text.trim())
    if (!isWord) return next(e)
    const dir = await home($)
    const saved: string[] = []
    for (const [i, image] of images.entries()) {
      if (image.id === undefined) continue
      const id = image.id
      const out = `${dir}/inbox/chat-${Date.now()}-${i}.${(image.mediaType ?? 'image/png').split('/')[1] ?? 'png'}`
      let offset: number | undefined
      let mode = 'write'
      for (;;) {
        const media = await $.prompt.media({ id, ...(offset === undefined ? {} : { offset }) })
        if (media.base64 === undefined) break
        if ((await helper($, ['b64', out, mode], media.base64)).exitCode !== 0) {
          mode = 'failed'
          break
        }
        mode = 'append'
        if (media.next === undefined) break
        offset = media.next
      }
      if (mode === 'append') saved.push(out)
    }
    if (saved.length === 0) return { drop: 'Markup could not read the image.' }
    const opened = await open($, saved)

    return { drop: opened === undefined ? DOWN : show($, opened) }
  })
}
