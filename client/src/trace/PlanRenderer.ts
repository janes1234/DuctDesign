// Draws a Plan with WebGL: one vertex buffer per layer, uploaded once, one
// draw call per visible layer. Pan and zoom only change a uniform, so a
// frame costs the same at 1k or 1M segments.
import type { Plan } from './dxf'

/** Plan-relative mm at the canvas centre, and pixels per mm. */
export interface View {
  cx: number
  cy: number
  scale: number
}

const VS = `
attribute vec2 a_pos;
uniform vec2 u_center;
uniform vec2 u_halfSize; // half canvas size in CSS px
uniform float u_scale;   // CSS px per mm
void main() {
  gl_Position = vec4((a_pos - u_center) * u_scale / u_halfSize, 0.0, 1.0);
}`

const FS = `
precision mediump float;
uniform vec4 u_color;
void main() { gl_FragColor = u_color; }`

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error')
  return s
}

/** '#rrggbb' → [r, g, b, 1] in 0..1 */
export function hexToRgba(hex: string, alpha = 1): [number, number, number, number] {
  const h = hex.trim().replace('#', '')
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha]
}

export class PlanRenderer {
  private gl: WebGLRenderingContext
  private program: WebGLProgram
  private loc: { pos: number; center: WebGLUniformLocation; half: WebGLUniformLocation; scale: WebGLUniformLocation; color: WebGLUniformLocation }
  private buffers = new Map<string, { buf: WebGLBuffer; count: number }>()
  private canvas: HTMLCanvasElement

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false })
    if (!gl) throw new Error('WebGL is not available in this browser.')
    this.gl = gl
    const p = gl.createProgram()!
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS))
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error')
    this.program = p
    this.loc = {
      pos: gl.getAttribLocation(p, 'a_pos'),
      center: gl.getUniformLocation(p, 'u_center')!,
      half: gl.getUniformLocation(p, 'u_halfSize')!,
      scale: gl.getUniformLocation(p, 'u_scale')!,
      color: gl.getUniformLocation(p, 'u_color')!,
    }
  }

  /** Uploads every layer's segments once. */
  setPlan(plan: Plan | null) {
    const gl = this.gl
    for (const { buf } of this.buffers.values()) gl.deleteBuffer(buf)
    this.buffers.clear()
    if (!plan) return
    for (const layer of plan.layers) {
      const buf = gl.createBuffer()!
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.bufferData(gl.ARRAY_BUFFER, layer.segments, gl.STATIC_DRAW)
      this.buffers.set(layer.name, { buf, count: layer.segments.length / 2 })
    }
  }

  /** Matches the drawing buffer to the canvas's CSS size × device pixel ratio. */
  resize(cssW: number, cssH: number, dpr: number) {
    const w = Math.max(1, Math.round(cssW * dpr))
    const h = Math.max(1, Math.round(cssH * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
  }

  draw(view: View, visible: (layer: string) => boolean, color: [number, number, number, number]) {
    const gl = this.gl
    const { width, height } = this.canvas
    const dpr = width / Math.max(1, this.canvas.clientWidth)
    gl.viewport(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(this.program)
    gl.uniform2f(this.loc.center, view.cx, view.cy)
    gl.uniform2f(this.loc.half, width / dpr / 2, height / dpr / 2)
    gl.uniform1f(this.loc.scale, view.scale)
    gl.uniform4fv(this.loc.color, color)
    gl.enableVertexAttribArray(this.loc.pos)
    for (const [name, { buf, count }] of this.buffers) {
      if (!visible(name)) continue
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.vertexAttribPointer(this.loc.pos, 2, gl.FLOAT, false, 0, 0)
      gl.drawArrays(gl.LINES, 0, count)
    }
  }

  /**
   * Frees the GPU buffers. Deliberately does not lose the context: the canvas
   * keeps it, and a remount (React StrictMode, tab switch) reuses it.
   */
  dispose() {
    this.setPlan(null)
    this.gl.deleteProgram(this.program)
  }
}
