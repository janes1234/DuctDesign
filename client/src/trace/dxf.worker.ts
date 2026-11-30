// Parses a DXF off the main thread so the page never freezes on large plans.
import { parseDxf, type Plan } from './dxf'

export type WorkerRequest = { file: File }
export type WorkerResponse = { ok: true; plan: Plan } | { ok: false; error: string }

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  try {
    const text = await e.data.file.text()
    if (!/^\s*0\s*[\r\n]+\s*SECTION/.test(text.slice(0, 200))) {
      throw new Error('This is not a DXF text file. Binary DXF and DWG are not supported: save as DXF (ASCII) first.')
    }
    const plan = parseDxf(text)
    // Transfer the segment buffers instead of copying them.
    const res: WorkerResponse = { ok: true, plan }
    ;(self as unknown as Worker).postMessage(res, plan.layers.map((l) => l.segments.buffer))
  } catch (err) {
    const res: WorkerResponse = { ok: false, error: (err as Error).message }
    ;(self as unknown as Worker).postMessage(res)
  }
}
