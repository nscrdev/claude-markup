import type { Pt, Shape } from '../types'

export const COLORS: readonly (readonly [string, string])[] = [
  ['red', '#ff3b30'],
  ['orange', '#ff9500'],
  ['yellow', '#ffd60a'],
  ['green', '#34c759'],
  ['blue', '#0a84ff'],
  ['purple', '#bf5af2'],
  ['white', '#ffffff'],
  ['black', '#111111'],
]

export const colorName = (hex: string): string =>
  COLORS.find(c => c[1] === hex)?.[0] ?? hex

const FONT = 'font-family="Helvetica, Arial, sans-serif" font-weight="bold"'
const f = (n: number): string => (Math.round(n * 10) / 10).toString()

const esc = (s: string): string =>
  s
    .replace(/[\u0000-\u001f\u007f\\]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const contrast = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16)
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)

  return lum > 150 ? '#000000' : '#ffffff'
}

type Metrics = { u: number; sw: number; fs: number; r: number }

const metrics = (shape: Shape, W: number, H: number): Metrics => {
  const u = Math.max(W, H) / 500
  const i = Math.min(2, Math.max(0, shape.size - 1))

  return {
    u,
    sw: ([1.5, 3, 5.5][i] ?? 3) * u,
    fs: ([11, 15, 22][i] ?? 15) * u,
    r: ([8, 10, 13][i] ?? 10) * u,
  }
}

const label = (x: number, y: number, fs: number, color: string, text: string, anchor = 'start'): string => {
  const at = `x="${f(x)}" y="${f(y)}" ${FONT} font-size="${f(fs)}" text-anchor="${anchor}"`

  return (
    `<text ${at} fill="none" stroke="${contrast(color)}" stroke-opacity="0.8" stroke-width="${f(fs * 0.22)}" stroke-linejoin="round">${esc(text)}</text>` +
    `<text ${at} fill="${color}">${esc(text)}</text>`
  )
}

const one = (s: Shape, W: number, H: number): string => {
  const m = metrics(s, W, H)
  const stroke = `fill="none" stroke="${s.color}" stroke-width="${f(m.sw)}" stroke-linecap="round" stroke-linejoin="round"`
  switch (s.kind) {
    case 'pen':
    case 'marker': {
      const p = s.pts.map(([x, y]) => [x * W, y * H] as const)
      const first = p[0]
      if (first === undefined) return ''
      const look =
        s.kind === 'marker'
          ? `fill="none" stroke="${s.color}" stroke-opacity="0.38" stroke-width="${f(m.sw * 5)}" stroke-linecap="round" stroke-linejoin="round"`
          : stroke
      if (p.length === 1) {
        return `<path d="M${f(first[0])} ${f(first[1])}l0.1 0" ${look}/>`
      }
      let d = `M${f(first[0])} ${f(first[1])}`
      for (let i = 1; i < p.length - 1; i++) {
        const a = p[i]
        const b = p[i + 1]
        if (a === undefined || b === undefined) continue
        d += `Q${f(a[0])} ${f(a[1])} ${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)}`
      }
      const last = p[p.length - 1]
      if (last !== undefined) d += `L${f(last[0])} ${f(last[1])}`

      return `<path d="${d}" ${look}/>`
    }
    case 'line':
    case 'arrow': {
      const ax = s.a[0] * W
      const ay = s.a[1] * H
      const bx = s.b[0] * W
      const by = s.b[1] * H
      if (s.kind === 'line') {
        return `<path d="M${f(ax)} ${f(ay)}L${f(bx)} ${f(by)}" ${stroke}/>`
      }
      const len = Math.hypot(bx - ax, by - ay) || 1
      const head = Math.min(len * 0.6, Math.max(m.sw * 4.5, 9 * m.u))
      const ux = (bx - ax) / len
      const uy = (by - ay) / len
      const cx = bx - ux * head
      const cy = by - uy * head
      const wx = -uy * head * 0.45
      const wy = ux * head * 0.45

      return (
        `<path d="M${f(ax)} ${f(ay)}L${f(cx)} ${f(cy)}" ${stroke}/>` +
        `<path d="M${f(bx)} ${f(by)}L${f(cx + wx)} ${f(cy + wy)}L${f(cx - wx)} ${f(cy - wy)}Z" fill="${s.color}" stroke="${s.color}" stroke-width="${f(m.sw * 0.5)}" stroke-linejoin="round"/>`
      )
    }
    case 'rect': {
      const x = Math.min(s.a[0], s.b[0]) * W
      const y = Math.min(s.a[1], s.b[1]) * H
      const w = Math.abs(s.a[0] - s.b[0]) * W
      const h = Math.abs(s.a[1] - s.b[1]) * H

      return `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${f(m.u)}" ${stroke}/>`
    }
    case 'ellipse': {
      const cx = ((s.a[0] + s.b[0]) / 2) * W
      const cy = ((s.a[1] + s.b[1]) / 2) * H
      const rx = (Math.abs(s.a[0] - s.b[0]) / 2) * W
      const ry = (Math.abs(s.a[1] - s.b[1]) / 2) * H

      return `<ellipse cx="${f(cx)}" cy="${f(cy)}" rx="${f(rx)}" ry="${f(ry)}" ${stroke}/>`
    }
    case 'text':
      return label(s.at[0] * W, s.at[1] * H, m.fs, s.color, s.text === '' ? 'Text' : s.text)
    case 'pin': {
      const x = s.at[0] * W
      const y = s.at[1] * H
      const fs = m.r * 1.15

      return (
        `<circle cx="${f(x)}" cy="${f(y)}" r="${f(m.r)}" fill="${s.color}" stroke="${contrast(s.color)}" stroke-width="${f(m.u * 1.2)}"/>` +
        `<text x="${f(x)}" y="${f(y + fs * 0.36)}" ${FONT} font-size="${f(fs)}" text-anchor="middle" fill="${contrast(s.color)}">${s.n}</text>`
      )
    }
  }
}

/** The shapes as SVG elements in a `W` by `H` box. */
export const shapesSvg = (shapes: readonly Shape[], W: number, H: number): string =>
  shapes.map(s => one(s, W, H)).join('')

const open = (W: number, H: number, drawn: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${drawn}" height="${Math.round((drawn * H) / W)}" viewBox="0 0 ${W} ${H}">`

/** What the pane draws: the picture, and over it the shapes alone. */
export const pictureSvg = (jpegBase64: string, W: number, H: number, drawn: number): string =>
  `${open(W, H, drawn)}<image href="data:image/jpeg;base64,${jpegBase64}" width="${W}" height="${H}" preserveAspectRatio="none"/></svg>`

/** The number a text item goes by in the pane: its place among the texts. */
export const textNumber = (shapes: readonly Shape[], id: number): number =>
  shapes.filter(s => s.kind === 'text').findIndex(s => s.id === id) + 1

// What only the pane shows: a numbered tag on each text, matching its field
// under the picture, and a dashed frame round the item being edited.
const guides = (shapes: readonly Shape[], W: number, H: number, focus: number): string =>
  shapes
    .map(s => {
      if (s.kind !== 'text' && s.kind !== 'pin') return ''
      const m = metrics(s, W, H)
      const x = s.at[0] * W
      const y = s.at[1] * H
      let out = ''
      let box: [number, number, number, number]
      if (s.kind === 'text') {
        const tag = `T${textNumber(shapes, s.id)}`
        const fs = 9 * m.u
        const w = fs * (0.75 * tag.length + 0.6)
        const h = fs * 1.35
        const top = y - m.fs - h
        out +=
          `<rect x="${f(x)}" y="${f(top)}" width="${f(w)}" height="${f(h)}" rx="${f(h * 0.25)}" fill="#111111" stroke="#ffffff" stroke-width="${f(m.u * 0.6)}"/>` +
          `<text x="${f(x + w / 2)}" y="${f(top + h * 0.74)}" ${FONT} font-size="${f(fs)}" text-anchor="middle" fill="#ffffff">${tag}</text>`
        const wide = Math.max(4, (s.text === '' ? 'Text' : s.text).length) * m.fs * 0.6
        box = [x - m.fs * 0.3, y - m.fs * 1.1, wide + m.fs * 0.6, m.fs * 1.5]
      } else {
        box = [x - m.r * 1.6, y - m.r * 1.6, m.r * 3.2, m.r * 3.2]
      }
      if (s.id === focus) {
        out += `<rect x="${f(box[0])}" y="${f(box[1])}" width="${f(box[2])}" height="${f(box[3])}" rx="${f(m.u * 2)}" fill="none" stroke="#ffffff" stroke-width="${f(m.u * 1.4)}" stroke-dasharray="${f(m.u * 4)} ${f(m.u * 3)}"/>`
      }

      return out
    })
    .join('')

export const overlaySvg = (shapes: readonly Shape[], W: number, H: number, drawn: number, focus: number): string =>
  `${open(W, H, drawn)}${shapesSvg(shapes, W, H)}${guides(shapes, W, H, focus)}</svg>`

/** The two halves of the flattened file; the PNG's base64 goes between. */
export const flatParts = (shapes: readonly Shape[], W: number, H: number): [string, string] => [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><image href="data:image/png;base64,`,
  `" width="${W}" height="${H}" preserveAspectRatio="none"/>${shapesSvg(shapes, W, H)}</svg>`,
]

/** The shape shifted by a fraction of the picture on each axis. */
export const translate = (s: Shape, dx: number, dy: number): Shape => {
  const go = (p: Pt): Pt => [p[0] + dx, p[1] + dy]
  switch (s.kind) {
    case 'pen':
    case 'marker':
      return { ...s, pts: s.pts.map(go) }
    case 'line':
    case 'arrow':
    case 'rect':
    case 'ellipse':
      return { ...s, a: go(s.a), b: go(s.b) }
    case 'text':
    case 'pin':
      return { ...s, at: go(s.at) }
  }
}

const segment = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len))

  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

const distance = (s: Shape, p: Pt, W: number, H: number): number => {
  const px = p[0] * W
  const py = p[1] * H
  const m = metrics(s, W, H)
  switch (s.kind) {
    case 'pen':
    case 'marker': {
      let best = Infinity
      for (let i = 0; i < s.pts.length; i++) {
        const a = s.pts[i]
        const b = s.pts[i + 1] ?? a
        if (a === undefined || b === undefined) continue
        best = Math.min(best, segment(px, py, a[0] * W, a[1] * H, b[0] * W, b[1] * H))
      }

      return best
    }
    case 'line':
    case 'arrow':
      return segment(px, py, s.a[0] * W, s.a[1] * H, s.b[0] * W, s.b[1] * H)
    case 'rect':
    case 'ellipse': {
      const x0 = Math.min(s.a[0], s.b[0]) * W
      const x1 = Math.max(s.a[0], s.b[0]) * W
      const y0 = Math.min(s.a[1], s.b[1]) * H
      const y1 = Math.max(s.a[1], s.b[1]) * H
      const edge = Math.min(
        segment(px, py, x0, y0, x1, y0),
        segment(px, py, x1, y0, x1, y1),
        segment(px, py, x1, y1, x0, y1),
        segment(px, py, x0, y1, x0, y0),
      )
      const isInside = px >= x0 && px <= x1 && py >= y0 && py <= y1

      return isInside ? Math.min(edge, m.u * 6) : edge
    }
    case 'text': {
      const x0 = s.at[0] * W
      const y1 = s.at[1] * H
      const x1 = x0 + Math.max(4, s.text.length) * m.fs * 0.58
      const y0 = y1 - m.fs
      const isInside = px >= x0 && px <= x1 && py >= y0 && py <= y1

      return isInside ? 0 : Math.hypot(px - Math.max(x0, Math.min(x1, px)), py - Math.max(y0, Math.min(y1, py)))
    }
    case 'pin':
      return Math.max(0, Math.hypot(px - s.at[0] * W, py - s.at[1] * H) - m.r)
  }
}

/** The index of the shape nearest `p`, close enough to count as hit; else -1. */
export const hitTest = (shapes: readonly Shape[], p: Pt, W: number, H: number): number => {
  const reach = Math.max(W, H) * 0.025
  let best = -1
  let bestDistance = reach
  shapes.forEach((s, i) => {
    const d = distance(s, p, W, H)
    if (d <= bestDistance) {
      best = i
      bestDistance = d
    }
  })

  return best
}

/** One shape in words, its coordinates in the original image's pixels. */
export const describe = (s: Shape, w: number, h: number): string => {
  const at = (p: Pt): string => `(${Math.round(p[0] * w)}, ${Math.round(p[1] * h)})`
  const color = colorName(s.color)
  switch (s.kind) {
    case 'pen':
    case 'marker': {
      const xs = s.pts.map(p => p[0])
      const ys = s.pts.map(p => p[1])
      const box = `${at([Math.min(...xs), Math.min(...ys)])} to ${at([Math.max(...xs), Math.max(...ys)])}`

      return s.kind === 'pen' ? `${color} freehand stroke within ${box}` : `${color} highlight over ${box}`
    }
    case 'line':
      return `${color} line from ${at(s.a)} to ${at(s.b)}`
    case 'arrow':
      return `${color} arrow from ${at(s.a)} pointing at ${at(s.b)}`
    case 'rect':
      return `${color} box from ${at([Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1])])} to ${at([Math.max(s.a[0], s.b[0]), Math.max(s.a[1], s.b[1])])}`
    case 'ellipse':
      return `${color} ellipse around ${at([(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2])}, spanning ${at([Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1])])} to ${at([Math.max(s.a[0], s.b[0]), Math.max(s.a[1], s.b[1])])}`
    case 'text':
      return `${color} text at ${at(s.at)}: "${s.text}"`
    case 'pin':
      return `pin ${s.n} at ${at(s.at)}: ${s.text === '' ? '(no note)' : `"${s.text}"`}`
  }
}
