/** A point in an image, each axis from 0 to 1. */
export type Pt = [number, number]

export type Tool =
  | 'pen'
  | 'marker'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'pin'
  | 'erase'
  | 'move'

export type Shape =
  | { id: number; kind: 'pen' | 'marker'; color: string; size: number; pts: Pt[] }
  | { id: number; kind: 'line' | 'arrow' | 'rect' | 'ellipse'; color: string; size: number; a: Pt; b: Pt }
  | { id: number; kind: 'text'; color: string; size: number; at: Pt; text: string }
  | { id: number; kind: 'pin'; color: string; size: number; at: Pt; text: string; n: number }

export type Op =
  | { t: 'add'; shape: Shape }
  | { t: 'del'; items: { i: number; shape: Shape }[] }
  | { t: 'move'; id: number; dx: number; dy: number }

export type Img = {
  id: string
  /** The original file, absolute. */
  path: string
  name: string
  w: number
  h: number
  /** The downscaled JPEG the pane shows, absolute, and its size. */
  prev: string
  pw: number
  ph: number
  shapes: Shape[]
  undo: Op[]
  redo: Op[]
}

export type Doc = {
  images: Img[]
  active: number
  tool: Tool
  color: string
  size: number
  zoom: number
  nextId: number
  /** The shape whose note field takes the keyboard next. */
  focus: number
  /** Bumped at each send, so the message field starts empty again. */
  sent: number
  /**
   * The size of one layout cell in CSS pixels, measured by the calibration
   * click; 0 until then, and a guess is used.
   */
  cw: number
  ch: number
  /** Where the picture's top-left corner sits in the drawing layer, in cells. */
  ox: number
  oy: number
  /** The last drag as the layer reported it, shown under the picture. */
  debug: string
}

declare module 'claude-code' {
  interface PluginState {
    markup: { doc: Shaped<Doc> }
  }
}
