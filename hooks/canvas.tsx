import type { ClientModule, RenderElement } from 'claude-code'

type Props = { tool: string; color: string; n: number; row: number; drawn: number }

// The stroke being drawn, in the region's cells. The module's own, since
// several pointer events can arrive between two draws.
let live: [number, number][] = []
let isDown = false

const Canvas: ClientModule<Props, number> = (props, surface) => {
  const { Box, Text } = surface.elements
  const tool = props?.tool ?? 'pen'
  const color = props?.color ?? '#ff3b30'
  // How many times taller a row is than a column is wide.
  const ROW = props?.row ?? 1
  const redraw = (): void => surface.setState((surface.state ?? 0) + 1)

  surface.onPointer(e => {
    if (e.type === 'enter' || e.type === 'leave') return
    const x = e.fine?.x ?? e.x + 0.5
    const y = e.fine?.y ?? e.y + 0.5
    if (e.type === 'down') {
      if (e.button !== undefined && e.button !== 'left') return
      isDown = true
      live = [[x, y]]
      redraw()

      return
    }
    if (!isDown) return
    const last = live[live.length - 1]
    if (e.type === 'move') {
      if (last !== undefined && Math.hypot(x - last[0], (y - last[1]) * ROW) < 0.2) return
      live.push([x, y])
      if (live.length > 480) live = live.filter((_, i) => i % 2 === 0 || i === live.length - 1)
      redraw()

      return
    }
    live.push([x, y])
    surface.post({
      n: props?.n ?? 0,
      drawn: props?.drawn ?? 0,
      columns: surface.columns,
      rows: surface.rows,
      pts: live.map(([px, py]) => [Math.round(px * 1000) / 1000, Math.round(py * 1000) / 1000]),
    })
    isDown = false
    live = []
    redraw()
  })

  surface.onKey(e => {
    surface.post({
      key: e.key,
      isCommand: e.meta === true || e.ctrl === true,
      isShift: e.shift === true,
    })
  })

  const dot = (x: number, y: number, key: string) => (
    <Box key={key} position="absolute" left={x - 0.5} top={y - 0.5}>
      <Text color={color}>•</Text>
    </Box>
  )
  const first = live[0]
  const last = live[live.length - 1]
  const preview: RenderElement[] = []
  if (first !== undefined && last !== undefined) {
    if (tool === 'rect' || tool === 'ellipse') {
      preview.push(
        <Box
          key="band"
          position="absolute"
          left={Math.min(first[0], last[0])}
          top={Math.min(first[1], last[1])}
          width={Math.max(1, Math.abs(first[0] - last[0]))}
          height={Math.max(1, Math.abs(first[1] - last[1]))}
          borderStyle={tool === 'rect' ? 'single' : 'round'}
          borderColor={color}
        />,
      )
    } else if (tool === 'line' || tool === 'arrow' || tool === 'move') {
      const span = Math.hypot(last[0] - first[0], (last[1] - first[1]) * ROW)
      const count = Math.max(1, Math.min(70, Math.round(span)))
      for (let i = 0; i <= count; i++) {
        const t = i / count
        preview.push(dot(first[0] + (last[0] - first[0]) * t, first[1] + (last[1] - first[1]) * t, `d${i}`))
      }
    } else if (tool === 'pen' || tool === 'marker') {
      const step = Math.max(1, Math.ceil(live.length / 140))
      live.forEach(([x, y], i) => {
        if (i % step === 0 || i === live.length - 1) preview.push(dot(x, y, `d${i}`))
      })
    }
  }

  return (
    <Box position="relative" width={surface.columns || props?.n || 1} height={surface.rows || 1}>
      {preview}
    </Box>
  )
}

export default Canvas
