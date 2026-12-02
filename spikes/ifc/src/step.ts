// Minimal ISO 10303-21 (STEP / .ifc) text writer. IFC files are plain text: one
// numbered entity per line. Writing them directly keeps this tiny, synchronous,
// dependency-free and identical in the browser and Node.

export type Ref = `#${number}`

/** A STEP value: entity ref, enum, string, number, list, null ($) or derived (*). */
export type Val = Ref | Enum | Str | Num | Raw | Val[] | null

class Enum { constructor(readonly v: string) {} }
class Str { constructor(readonly v: string) {} }
class Num { constructor(readonly v: number, readonly int: boolean) {} }
class Raw { constructor(readonly v: string) {} }

/** .ENUM. value. */
export const e = (v: string) => new Enum(v)
/** 'string' value (escaped on write). */
export const s = (v: string) => new Str(v)
/** REAL value. */
export const r = (v: number) => new Num(v, false)
/** INTEGER value. */
export const i = (v: number) => new Num(v, true)
/** Typed value, e.g. t('IFCLABEL', s('x')) → IFCLABEL('x'). */
export const t = (type: string, v: Val) => new Raw(`${type}(${fmt(v)})`)
/** Derived attribute (*). */
export const STAR = new Raw('*')

function real(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Not a finite number: ${n}`)
  // Round away float noise; STEP REALs need a decimal point.
  const x = Math.round(n * 1e6) / 1e6
  if (Number.isInteger(x)) return x === 0 ? '0.' : `${x}.`
  const str = String(x)
  return str.includes('e') ? str.replace('e', 'E') : str
}

/** STEP string escaping: quotes and backslashes doubled, non-ASCII as \X2\hhhh\X0\. */
function str(v: string): string {
  let out = ''
  for (const ch of v) {
    const c = ch.codePointAt(0)!
    if (ch === "'") out += "''"
    else if (ch === '\\') out += '\\\\'
    else if (c >= 0x20 && c < 0x7f) out += ch
    else if (c <= 0xffff) out += `\\X2\\${c.toString(16).toUpperCase().padStart(4, '0')}\\X0\\`
    else out += `\\X4\\${c.toString(16).toUpperCase().padStart(8, '0')}\\X0\\`
  }
  return `'${out}'`
}

function fmt(v: Val): string {
  if (v === null) return '$'
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return `(${v.map(fmt).join(',')})`
  if (v instanceof Enum) return `.${v.v}.`
  if (v instanceof Str) return str(v.v)
  if (v instanceof Num) return v.int ? String(Math.round(v.v)) : real(v.v)
  return v.v
}

export class StepWriter {
  private lines: string[] = []
  private next = 1

  /** Adds `TYPE(args)` and returns its #ref. */
  add(type: string, ...args: Val[]): Ref {
    const id = this.next++
    this.lines.push(`#${id}=${type}(${args.map(fmt).join(',')});`)
    return `#${id}`
  }

  get count() {
    return this.next - 1
  }

  toString(header: { name: string; schema: string; app: string; timestamp?: string }): string {
    const ts = header.timestamp ?? new Date().toISOString().slice(0, 19)
    return [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');",
      `FILE_NAME(${str(header.name)},${str(ts)},(''),(''),${str(header.app)},${str(header.app)},'');`,
      `FILE_SCHEMA(('${header.schema}'));`,
      'ENDSEC;',
      'DATA;',
      ...this.lines,
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n')
  }
}

// ── IFC GlobalIds ───────────────────────────────────────────────────────────
// 128 bits in IFC's own 22-character base-64. Derived from a stable key (our
// element id), so re-exporting the same drawing gives the same GlobalIds and
// Revit / other BIM tools can update elements instead of duplicating them.

const B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$'

/** 128-bit hash as four 32-bit words (high first). FNV-1a lanes with different seeds; only needs to spread. */
function hash128(key: string): number[] {
  const out: number[] = []
  for (const seed of [0x811c9dc5, 0x01000193, 0xdeadbeef, 0x9e3779b9]) {
    let h = seed >>> 0
    for (let k = 0; k < key.length; k++) {
      h ^= key.charCodeAt(k)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    h ^= h >>> 15
    h = Math.imul(h, 0x2c1b3c6d) >>> 0
    h ^= h >>> 12
    out.push(h >>> 0)
  }
  return out
}

/** IFC GlobalId for a stable key: the 128-bit number written base-64, most significant digit first. */
export function guid(key: string): Str {
  const [w3, w2, w1, w0] = hash128(key) // w0 = lowest 32 bits
  const lo = [w0, w1, w2, w3, 0]
  let out = ''
  for (let k = 21; k >= 0; k--) {
    // Digit k holds bits 6k..6k+5, which may straddle two words.
    const bit = 6 * k, wi = bit >>> 5, off = bit & 31
    const v = off <= 26 ? lo[wi] >>> off : (lo[wi] >>> off) | (lo[wi + 1] << (32 - off))
    out += B64[v & 63]
  }
  return s(out)
}
