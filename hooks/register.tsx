import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Doc, Img, Op, Pt, Shape, Tool } from '../types'
import { COLORS, describe, flatParts, hitTest, overlaySvg, pictureSvg, textNumber, translate } from './draw'

type Engine = EngineInterface

const PANE = 'markup'
const TITLE = 'Markup'
const EMPTY: Doc = {
  images: [],
  active: 0,
  tool: 'pen',
  color: '#ff3b30',
  size: 2,
  zoom: 100,
  nextId: 1,
  focus: 0,
  sent: 0,
  cw: 0,
  ch: 0,
  ox: 0,
  oy: 0,
  debug: '',
}
// Change the tag when Doc's fields change: it declines what an earlier
// version stored, which outlives a reload.
const doc = atom({ plugin: 'markup', key: 'doc' } as const, EMPTY, { shape: 'doc-4' })

const TOOLS: readonly (readonly [Tool, string, string])[] = [
  ['pen', 'Pen', 'p'],
  ['marker', 'Highlight', 'h'],
  ['line', 'Line', 'l'],
  ['arrow', 'Arrow', 'a'],
  ['rect', 'Box', 'r'],
  ['ellipse', 'Ellipse', 'e'],
  ['text', 'Text', 't'],
  ['pin', 'Pin', 'n'],
  ['erase', 'Erase', 'x'],
  ['move', 'Move', 'v'],
]
// The cell size assumed until the calibration drag measures it.
const GUESS = 8
type Layer = { n: number; drawn: number }
const HINT =
  'Click the picture to give it the keyboard: P pen · H highlight · L line · A arrow · R box · E ellipse · T text · N pin · X erase · V move · 1-8 colour · [ ] size · ⌘Z undo · ⇧⌘Z redo'

// Kept here and not in $.state so typing redraws nothing; a reload loses them.
const previews = new Map<string, string>()
const drafts = new Map<number, string>()
let message = ''
let dataDir: string | undefined

const home = async ($: Engine): Promise<string> => {
  dataDir ??= `${(await $.env.get('HOME')) ?? '/tmp'}/.claude/markup`

  return dataDir
}

let isCalibrationRead = false
const loadCalibration = async ($: Engine): Promise<void> => {
  if (isCalibrationRead) return
  isCalibrationRead = true
  const kept = await $.store.get('cell-2')
  if (typeof kept !== 'object' || kept === null || !('cw' in kept) || !('ch' in kept) || !('ox' in kept) || !('oy' in kept)) return
  const { cw, ch, ox, oy } = kept
  if (typeof cw !== 'number' || typeof ch !== 'number' || typeof ox !== 'number' || typeof oy !== 'number') return
  await update($, doc, d => (d.cw === 0 ? { ...d, cw, ch, ox, oy } : d))
}

const sh = ($: Engine, args: readonly string[], stdin?: string) =>
  $.process.run(['/bin/sh', `${$.plugin.root}/scripts/mk.sh`, ...args], {
    timeoutMs: 120000,
    ...(stdin === undefined ? {} : { stdin }),
  })

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

const addPaths = async ($: Engine, paths: readonly string[]): Promise<string> => {
  const dir = await home($)
  const fresh: Img[] = []
  const failed: string[] = []
  for (const path of paths) {
    const ran = await sh($, ['add', dir, path])
    if (ran.exitCode !== 0) {
      failed.push(path)
      continue
    }
    for (const line of ran.stdout.split('\n')) {
      const [file, w, h, prev, pw, ph] = line.split('\t')
      if (!file || !prev || !(Number(pw) > 0) || !(Number(ph) > 0)) continue
      fresh.push({
        id: baseName(prev).replace(/\.jpg$/, ''),
        path: file,
        name: baseName(file),
        w: Number(w),
        h: Number(h),
        prev,
        pw: Number(pw),
        ph: Number(ph),
        shapes: [],
        undo: [],
        redo: [],
      })
    }
  }
  if (fresh.length > 0) {
    await update($, doc, d => {
      const added = fresh.filter(one => !d.images.some(old => old.path === one.path))
      const images = [...d.images, ...added]
      const first = fresh[0]
      const active = Math.max(0, images.findIndex(one => one.path === first?.path))

      return { ...d, images, active }
    })
    await $.ui.open({ id: PANE, title: TITLE })
  }
  const said = [
    fresh.length > 0 ? `Opened ${fresh.length} image${fresh.length === 1 ? '' : 's'} in Markup.` : '',
    failed.length > 0 ? `Not an image I could read: ${failed.join(', ')}` : '',
  ].filter(Boolean)

  return said.join(' ') || 'No images found.'
}

const grab = async ($: Engine, kind: 'clip' | 'shot'): Promise<string> => {
  const ran = await sh($, [kind, await home($)])
  const path = ran.stdout.trim()
  if (ran.exitCode !== 0 || path === '') {
    return kind === 'clip'
      ? 'The clipboard holds no image.'
      : 'No screenshot was taken (cancelled, or the app lacks Screen Recording permission).'
  }

  return addPaths($, [path])
}

const applyOp = (shapes: readonly Shape[], op: Op): Shape[] => {
  if (op.t === 'add') return [...shapes, op.shape]
  if (op.t === 'move') return shapes.map(s => (s.id === op.id ? translate(s, op.dx, op.dy) : s))

  return shapes.filter(s => !op.items.some(item => item.shape.id === s.id))
}

const revertOp = (shapes: readonly Shape[], op: Op): Shape[] => {
  if (op.t === 'add') return shapes.filter(s => s.id !== op.shape.id)
  if (op.t === 'move') return shapes.map(s => (s.id === op.id ? translate(s, -op.dx, -op.dy) : s))
  const out = [...shapes]
  for (const item of [...op.items].sort((a, b) => a.i - b.i)) {
    out.splice(Math.min(item.i, out.length), 0, item.shape)
  }

  return out
}

const commit = (img: Img, op: Op): Img => ({
  ...img,
  shapes: applyOp(img.shapes, op),
  undo: [...img.undo, op].slice(-100),
  redo: [],
})

const editActive = (
  $: Engine,
  fn: (img: Img, d: Doc) => { img: Img; d?: Partial<Doc> },
): Promise<unknown> =>
  update($, doc, d => {
    const img = d.images[d.active]
    if (img === undefined) return d
    const out = fn(img, d)

    return { ...d, ...out.d, images: d.images.map((one, i) => (i === d.active ? out.img : one)) }
  })

const undo = ($: Engine): Promise<unknown> =>
  editActive($, img => {
    const op = img.undo[img.undo.length - 1]
    if (op === undefined) return { img }
    // An undone shape keeps the note it has now, for a redo.
    const now = op.t === 'add' ? img.shapes.find(s => s.id === op.shape.id) : undefined
    const kept: Op = op.t === 'add' && now !== undefined ? { t: 'add', shape: now } : op

    return {
      img: { ...img, shapes: revertOp(img.shapes, op), undo: img.undo.slice(0, -1), redo: [...img.redo, kept] },
    }
  })

const redo = ($: Engine): Promise<unknown> =>
  editActive($, img => {
    const op = img.redo[img.redo.length - 1]
    if (op === undefined) return { img }

    return {
      img: { ...img, shapes: applyOp(img.shapes, op), undo: [...img.undo, op], redo: img.redo.slice(0, -1) },
    }
  })

const clear = ($: Engine): Promise<unknown> =>
  editActive($, img =>
    img.shapes.length === 0
      ? { img }
      : { img: commit(img, { t: 'del', items: img.shapes.map((shape, i) => ({ i, shape })) }) },
  )

const clamp = (n: number): number => Math.max(0, Math.min(1, n))

/** Cells of the drawing layer to fractions of the picture under it. */
const toPts = (raw: unknown, layer: Layer, img: Img, d: Doc): Pt[] => {
  if (!Array.isArray(raw)) return []
  // The picture is `drawn` pixels wide; a cell is cw by ch pixels.
  const wide = layer.drawn / (d.cw || GUESS)
  const tall = (layer.drawn * img.ph) / img.pw / (d.ch || GUESS)
  const out: Pt[] = []
  for (const one of raw) {
    if (Array.isArray(one) && typeof one[0] === 'number' && typeof one[1] === 'number') {
      out.push([clamp((one[0] - d.ox) / wide), clamp((one[1] - d.oy) / tall)])
    }
  }
  const step = Math.max(1, Math.ceil(out.length / 240))

  return out.filter((_, i) => i % step === 0 || i === out.length - 1)
}

const ends = (raw: unknown): [number, number, number, number] | undefined => {
  if (!Array.isArray(raw)) return undefined
  const a: unknown = raw[0]
  const b: unknown = raw[raw.length - 1]
  if (!Array.isArray(a) || !Array.isArray(b)) return undefined
  const [x0, y0] = a as unknown[]
  const [x1, y1] = b as unknown[]
  if (typeof x0 !== 'number' || typeof y0 !== 'number' || typeof x1 !== 'number' || typeof y1 !== 'number') return undefined

  return [x0, y0, x1, y1]
}

// A drag from the picture's top-left corner to its bottom-right one says
// where the picture sits in the layer and how many cells it spans.
const calibrate = async ($: Engine, raw: unknown, layer: Layer): Promise<void> => {
  const drag = ends(raw)
  const d = await read($, doc)
  const img = d.images[d.active]
  if (drag === undefined || img === undefined) return
  const [x0, y0, x1, y1] = drag
  const cw = layer.drawn / (x1 - x0)
  const ch = (layer.drawn * img.ph) / img.pw / (y1 - y0)
  if (!(x1 - x0 > 4 && y1 - y0 > 2 && cw > 1 && cw < 60 && ch > 1 && ch < 120)) {
    $.ui.toast('Markup: drag from the top-left corner of the picture to its bottom-right corner.')

    return
  }
  const cell = { cw, ch, ox: x0, oy: y0 }
  await $.store.set('cell-2', cell)
  await update($, doc, x => ({ ...x, ...cell }))
  $.ui.toast(`Markup: calibrated (${cw.toFixed(2)} x ${ch.toFixed(2)} px a cell).`)
}

const gesture = async ($: Engine, raw: unknown, layer: Layer, size: string): Promise<unknown> => {
  if (!(layer.n > 0 && layer.drawn > 0)) return undefined
  const drag = ends(raw)
  const debug = drag === undefined ? '' : `last drag (${drag.map(v => v.toFixed(2)).join(', ')}) cells · layer ${size}`
  await update($, doc, d => ({ ...d, debug }))
  if ((await read($, doc)).cw === 0) return calibrate($, raw, layer)

  return editActive($, (img, d) => {
    const pts = toPts(raw, layer, img, d)
    const a = pts[0]
    const b = pts[pts.length - 1]
    if (a === undefined || b === undefined) return { img }
    const span = Math.hypot((b[0] - a[0]) * img.pw, (b[1] - a[1]) * img.ph)
    const isDrag = span > Math.max(img.pw, img.ph) * 0.012
    const base = { id: d.nextId, color: d.color, size: d.size }
    let shape: Shape
    switch (d.tool) {
      case 'pen':
      case 'marker':
        shape = { ...base, kind: d.tool, pts }
        break
      case 'line':
      case 'arrow':
      case 'rect':
      case 'ellipse':
        if (!isDrag) return { img }
        shape = { ...base, kind: d.tool, a, b }
        break
      case 'text':
        shape = { ...base, kind: 'text', at: b, text: '' }
        break
      case 'pin': {
        const n = 1 + Math.max(0, ...img.shapes.map(s => (s.kind === 'pin' ? s.n : 0)))
        shape = { ...base, kind: 'pin', at: b, text: '', n }
        break
      }
      case 'move': {
        // The shape under where the drag began goes where it ended; a click
        // alone picks a text or pin, so its field under the picture is marked.
        const found = img.shapes[hitTest(img.shapes, a, img.pw, img.ph)]
        if (found === undefined) return { img }
        const isNoted = found.kind === 'text' || found.kind === 'pin'
        const picked = isNoted ? { focus: found.id } : {}
        if (!isDrag) return { img, d: picked }

        return { img: commit(img, { t: 'move', id: found.id, dx: b[0] - a[0], dy: b[1] - a[1] }), d: picked }
      }
      case 'erase': {
        const hit = new Set<number>()
        let left: readonly Shape[] = img.shapes
        for (const p of pts) {
          const i = hitTest(left, p, img.pw, img.ph)
          const found = left[i]
          if (found === undefined) continue
          hit.add(found.id)
          left = left.filter(s => s.id !== found.id)
        }
        if (hit.size === 0) return { img }
        const items = img.shapes.flatMap((s, i) => (hit.has(s.id) ? [{ i, shape: s }] : []))

        return { img: commit(img, { t: 'del', items }) }
      }
    }
    const isNoted = shape.kind === 'text' || shape.kind === 'pin'

    return {
      img: commit(img, { t: 'add', shape }),
      d: { nextId: d.nextId + 1, focus: isNoted ? shape.id : d.focus },
    }
  })
}

const pressKey = ($: Engine, key: string, isCommand: boolean, isShift: boolean): Promise<unknown> | undefined => {
  const k = key.toLowerCase()
  if (isCommand) return k === 'z' ? (isShift ? redo($) : undo($)) : undefined
  if (k === 'backspace' || k === 'delete') return undo($)
  const tool = TOOLS.find(t => t[2] === k)
  if (tool !== undefined) return update($, doc, d => ({ ...d, tool: tool[0] }))
  const color = COLORS[Number(k) - 1]
  if (/^[1-8]$/.test(k) && color !== undefined) return update($, doc, d => ({ ...d, color: color[1] }))
  if (k === '[') return update($, doc, d => ({ ...d, size: Math.max(1, d.size - 1) }))
  if (k === ']') return update($, doc, d => ({ ...d, size: Math.min(3, d.size + 1) }))

  return undefined
}

const saveNote = ($: Engine, id: number, text: string): Promise<unknown> => {
  drafts.delete(id)

  return editActive($, img => ({
    img: { ...img, shapes: img.shapes.map(s => (s.id === id && (s.kind === 'text' || s.kind === 'pin') ? { ...s, text } : s)) },
    d: { focus: id },
  }))
}

const flushDrafts = async ($: Engine): Promise<void> => {
  if (drafts.size === 0) return
  const typed = new Map(drafts)
  drafts.clear()
  await update($, doc, d => ({
    ...d,
    focus: 0,
    images: d.images.map(img => ({
      ...img,
      shapes: img.shapes.map(s => {
        const text = typed.get(s.id)

        return text !== undefined && (s.kind === 'text' || s.kind === 'pin') ? { ...s, text } : s
      }),
    })),
  }))
}

const sendable = (img: Img): Shape[] => img.shapes.filter(s => s.kind !== 'text' || s.text.trim() !== '')

const flatten = async ($: Engine, img: Img): Promise<string | undefined> => {
  const longest = Math.max(img.w, img.h)
  const max = longest > 2000 ? 2000 : 0
  const k = max > 0 ? max / longest : 1
  const [head, tail] = flatParts(sendable(img), Math.round(img.w * k), Math.round(img.h * k))
  const stem = img.name.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'image'
  const base = `${await home($)}/out/${stem}-marked-${Date.now()}`
  await $.fs.write(`${base}.head`, head)
  await $.fs.write(`${base}.tail`, tail)
  const ran = await sh($, ['flat', `${base}.head`, `${base}.tail`, img.path, `${base}.png`, String(max)])

  return ran.exitCode === 0 ? `${base}.png` : undefined
}

const send = async ($: Engine, mode: 'submit' | 'fill'): Promise<void> => {
  await flushDrafts($)
  const d = await read($, doc)
  const marked = d.images.filter(img => img.shapes.length > 0)
  const note = message.trim()
  const targets = marked.length > 0 ? marked : note === '' ? [] : d.images.slice(d.active, d.active + 1)
  if (targets.length === 0) {
    $.ui.toast('Markup: nothing is marked yet.')

    return
  }
  $.ui.status('Markup: rendering…')
  const lines: string[] = []
  let n = 0
  for (const img of targets) {
    n += 1
    lines.push(`${n}. ${img.name} (${img.w}x${img.h})`, `   original: ${img.path}`)
    if (img.shapes.length === 0) continue
    const annotated = await flatten($, img)
    lines.push(
      annotated === undefined
        ? '   annotated: (could not be rendered; go by the list)'
        : `   annotated: ${annotated}`,
      ...sendable(img).map(s => `   - ${describe(s, img.w, img.h)}`),
    )
  }
  $.ui.status(undefined)
  const text = [
    note,
    `Markup on ${targets.length} image${targets.length === 1 ? '' : 's'}. Read each annotated PNG to see my marks. Coordinates are pixels in the original image, from its top-left corner.`,
    ...lines,
  ]
    .filter(Boolean)
    .join('\n')
  if (mode === 'fill') {
    const filled = await $.prompt.fill({ text, mode: 'append' })
    $.ui.toast(filled.isFilled ? 'Markup: added to the prompt box.' : 'Markup: could not reach the prompt box.')

    return
  }
  await $.prompt.submit({ text, asUser: true })
  message = ''
  await update($, doc, x => ({ ...x, sent: x.sent + 1 }))
  $.ui.toast('Markup: sent to Claude.')
}

const splitArgs = (args: string): string[] =>
  [...args.matchAll(/"([^"]+)"|'([^']+)'|((?:\\.|\S)+)/g)].map(m =>
    (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1'),
  )

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'markup',
      description: 'Mark up images in a pane and send the annotations to Claude',
      argumentHint: '[image or folder paths | paste | shot | clear]',
    })
    await $.tool.register({
      name: 'open',
      description:
        "Opens local image files in the person's Markup pane, where they draw on them and send the annotations back. Use it when they ask to mark up, annotate or point at something in an image or screenshot you have a file path for.",
      inputSchema: {
        type: 'object',
        properties: {
          paths: {
            type: 'array',
            items: { type: 'string' },
            description: 'Absolute paths of image files, or of folders of images',
          },
        },
        required: ['paths'],
      },
    })

    return next(e)
  })

  on('command.run', { command: 'markup' }, async ($, e) => {
    await loadCalibration($)
    const args = splitArgs(e.args)
    const word = args.length === 1 ? (args[0] ?? '').toLowerCase() : ''
    if (word === 'paste') return { text: await grab($, 'clip') }
    if (word === 'shot' || word === 'screenshot') return { text: await grab($, 'shot') }
    if (word === 'clear') {
      previews.clear()
      drafts.clear()
      await update($, doc, d => ({ ...EMPTY, sent: d.sent + 1, cw: d.cw, ch: d.ch, ox: d.ox, oy: d.oy }))

      return { text: 'Markup cleared.' }
    }
    if (args.length > 0) return { text: await addPaths($, args) }
    const opened = await $.ui.open({ id: PANE, title: TITLE })

    return { text: opened.isPlaced ? 'Markup pane opened.' : 'Markup pane is waiting for room.' }
  })

  // The tool exists only once this module has registered it, so the types
  // laid before that do not name it yet.
  on('tool.run', { tool: 'mcp__markup__open' } as unknown as { tool: 'Bash' }, async ($, e) => {
    const paths = (e as unknown as { paths?: unknown }).paths
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : []
    if (list.length === 0) return { deny: 'paths: give at least one image path.' }

    return { result: await addPaths($, list) }
  })

  // An image sent with the pane open, with `/markup`, or with the one word
  // "markup", lands in the pane.
  on('prompt.submit', async ($, e, next) => {
    const images = (e.attachments ?? []).filter(a => a.type === 'image')
    if (images.length === 0 || e.isMeta === true) return next(e)
    const isWord = /^mark ?up$/i.test(e.text.trim())
    const isOurs = e.command?.name === 'markup'
    const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
    if (!isWord && !isOurs && !isOpen) return next(e)
    const dir = await home($)
    const saved: string[] = []
    for (const [i, image] of images.entries()) {
      const out = `${dir}/inbox/chat-${Date.now()}-${i}.${(image.mediaType ?? 'image/png').split('/')[1] ?? 'png'}`
      if (image.id === undefined) continue
      const id = image.id
      let offset: number | undefined
      let mode = 'write'
      for (;;) {
        const media = await $.prompt.media({ id, ...(offset === undefined ? {} : { offset }) })
        if (media.base64 === undefined) break
        await sh($, ['b64', out, mode], media.base64)
        mode = 'append'
        if (media.next === undefined) break
        offset = media.next
      }
      if (mode === 'append') saved.push(out)
    }
    const said = saved.length > 0 ? await addPaths($, saved) : 'Markup could not read the image.'

    return isWord ? { drop: said } : next(e)
  })

  on('ui.focus', async ($, e, next) => {
    const id = e.requestId === PANE && e.element?.startsWith('note-') === true ? Number(e.element.slice(5)) : 0
    if (id > 0 && (await read($, doc)).focus !== id) await update($, doc, d => ({ ...d, focus: id }))

    return next(e)
  })

  on('ui.message', async ($, e, next) => {
    const data = e.data
    if (e.element === 'canvas' && typeof data === 'object' && data !== null) {
      if ('pts' in data) {
        const num = (key: string): number => {
          const value: unknown = (data as Record<string, unknown>)[key]

          return typeof value === 'number' ? value : 0
        }
        await gesture($, data.pts, { n: num('n'), drawn: num('drawn') }, `${num('columns')}x${num('rows')}`)
      }
      if ('key' in data && typeof data.key === 'string') {
        await pressKey($, data.key, 'isCommand' in data && data.isCommand === true, 'isShift' in data && data.isShift === true)
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (e.surface !== 'desktop') {
      const { Text } = $.ui.resolve(e)

      return <Text>Markup draws in the Claude desktop app.</Text>
    }
    const { Box, Text, Button, Input, Select, Svg, Client } = $.ui.resolve(e)
    const d = await read($, doc)
    const img = d.images[d.active]
    const set = (patch: Partial<Doc>) => () => update($, doc, x => ({ ...x, ...patch }))

    const adders = (
      <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
        <Input
          key="add"
          placeholder="Image or folder path, then Enter"
          submitLabel="Add"
          onSubmit={value => {
            if (value.trim() !== '') void addPaths($, splitArgs(value)).then(said => $.ui.toast(`Markup: ${said}`))
          }}
        />
        <Button key="paste" label="Paste clipboard" onPress={() => grab($, 'clip').then(said => $.ui.toast(`Markup: ${said}`))} />
        <Button key="shot" label="Screenshot" onPress={() => grab($, 'shot').then(said => $.ui.toast(`Markup: ${said}`))} />
      </Box>
    )
    if (img === undefined) {
      return (
        <Box flexDirection="column" gap={1}>
          <Text>No image yet. Add one below, run /markup with a path, or send an image in chat with the word "markup".</Text>
          {adders}
        </Box>
      )
    }

    let picture = previews.get(img.id)
    if (picture === undefined) {
      try {
        picture = (await $.fs.read(img.prev, { as: 'bytes' })).base64
        previews.set(img.id, picture)
      } catch {
        picture = undefined
      }
    }
    const notes = img.shapes.filter(s => s.kind === 'text' || s.kind === 'pin')
    // The picture is as wide as its box, so the layer over it is given the
    // same columns, and rows from the measured height of a row.
    const isCalibrating = d.cw === 0
    const cw = d.cw || GUESS
    const ch = d.ch || GUESS
    const n = Math.max(20, Math.floor(((e.props.bodyColumns ?? 80) * 0.84 * d.zoom) / 100))
    // The picture keeps one pixel size whatever the calibration says.
    const drawn = Math.round(n * GUESS)
    const tall = (drawn * img.ph) / img.pw
    // While measuring, the layer is generous, so both corners are inside it.
    const layerColumns = isCalibrating ? Math.ceil(n * 1.6) : Math.ceil(d.ox + drawn / cw) + 1
    const layerRows = isCalibrating ? Math.ceil(tall / 3) : Math.ceil(d.oy + tall / ch) + 1

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          {d.images.map((one, i) => (
            <Button
              key={`tab-${one.id}`}
              variant={i === d.active ? 'primary' : 'secondary'}
              label={`${one.name.length > 26 ? `${one.name.slice(0, 24)}…` : one.name}${one.shapes.length > 0 ? ` · ${one.shapes.length}` : ''}`}
              onPress={set({ active: i })}
            />
          ))}
          <Button
            key="close-image"
            plain
            label="✕ Remove"
            onPress={() =>
              update($, doc, x => ({
                ...x,
                images: x.images.filter((_, i) => i !== x.active),
                active: Math.max(0, Math.min(x.active, x.images.length - 2)),
              }))
            }
          />
        </Box>
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          {TOOLS.map(([tool, name]) => (
            <Button key={`tool-${tool}`} variant={tool === d.tool ? 'primary' : 'secondary'} label={name} onPress={set({ tool })} />
          ))}
        </Box>
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          <Text color={d.color}>●</Text>
          <Select
            key="color"
            value={d.color}
            options={COLORS.map(([name, hex], i) => ({ value: hex, label: `${i + 1} ${name}` }))}
            onSelect={value => void update($, doc, x => ({ ...x, color: value }))}
          />
          {(['S', 'M', 'L'] as const).map((name, i) => (
            <Button key={`size-${name}`} variant={d.size === i + 1 ? 'primary' : 'secondary'} label={name} onPress={set({ size: i + 1 })} />
          ))}
          <Select
            key="zoom"
            value={String(d.zoom)}
            options={[125, 100, 75, 50, 35].map(z => ({ value: String(z), label: `${z}%` }))}
            onSelect={value => void update($, doc, x => ({ ...x, zoom: Number(value) || 100 }))}
          />
          <Button key="undo" label="Undo" onPress={() => undo($)} />
          <Button key="redo" label="Redo" onPress={() => redo($)} />
          <Button key="clear" label="Clear" onPress={() => clear($)} />
        </Box>
        {isCalibrating && (
          <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
            <Text bold>One-time setup: drag from the exact top-left corner of the picture to its exact bottom-right corner.</Text>
            <Button key="calibration-skip" label="Skip" onPress={set({ cw: GUESS, ch: GUESS, ox: 0, oy: 0 })} />
          </Box>
        )}
        {picture === undefined ? (
          <Text>The preview of {img.name} is gone. Remove the image and add it again.</Text>
        ) : (
          <Box position="relative">
            <Svg source={pictureSvg(picture, img.pw, img.ph, drawn)} alt={img.name} width={drawn} height={Math.round(tall)} />
            <Box position="absolute" top={0} left={0}>
              <Svg source={overlaySvg(img.shapes, img.pw, img.ph, drawn, d.focus)} alt={`${img.shapes.length} annotations`} width={drawn} height={Math.round(tall)} />
            </Box>
            <Box position="absolute" top={0} left={0} width={layerColumns} height={layerRows}>
              <Client key="canvas" module="./canvas.tsx" props={{ tool: isCalibrating ? 'rect' : d.tool, color: d.color, n, row: ch / cw, drawn }} width={layerColumns} height={layerRows} />
            </Box>
          </Box>
        )}
        <Text dimColor>{HINT}</Text>
        {notes.map(s => (
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text color={s.color} bold={s.id === d.focus}>{`${s.id === d.focus ? '▶ ' : ''}${s.kind === 'pin' ? `Pin ${s.n}` : `T${textNumber(img.shapes, s.id)}`}`}</Text>
            <Input
              key={`note-${s.id}`}
              value={s.kind === 'pin' || s.kind === 'text' ? s.text : ''}
              placeholder={s.kind === 'pin' ? `Note for pin ${s.n}, then Enter` : `Text for T${textNumber(img.shapes, s.id)}, then Enter`}
              {...(s.id === d.focus ? { autoFocus: true as const } : {})}
              onInput={value => {
                drafts.set(s.id, value)
                if (s.id !== d.focus) void update($, doc, x => (x.focus === s.id ? x : { ...x, focus: s.id }))
              }}
              onSubmit={value => void saveNote($, s.id, value)}
            />
          </Box>
        ))}
        <Input
          key={`message-${d.sent}`}
          rows={2}
          placeholder="Anything to say with it? (optional)"
          submitLabel="Send to Claude"
          onInput={value => {
            message = value
          }}
          onSubmit={value => {
            message = value
            void send($, 'submit')
          }}
        />
        <Box flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
          <Button key="send" variant="primary" label="Send to Claude" onPress={() => send($, 'submit')} />
          <Button key="fill" label="Put in prompt box" onPress={() => send($, 'fill')} />
          <Button key="calibration-redo" plain label="Recalibrate" onPress={set({ cw: 0, ch: 0, ox: 0, oy: 0 })} />
        </Box>
        {adders}
      </Box>
    )
  })
}
