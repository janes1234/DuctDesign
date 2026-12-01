// Loads a plan file: from the browser cache if this exact file was parsed before,
// otherwise by parsing it in a worker and caching the result (IndexedDB).
import type { Plan } from './dxf'
import type { WorkerResponse } from './dxf.worker'

/** Identifies a plan file without storing it: same name, size and date = same file. */
export interface PlanRef {
  name: string
  size: number
  lastModified: number
}

export const planRef = (f: File): PlanRef => ({ name: f.name, size: f.size, lastModified: f.lastModified })
export const planKey = (r: PlanRef) => `${r.name}|${r.size}|${r.lastModified}`
const key = planKey

const DB = 'duct-design-plans'
const STORE = 'plans'
/** Bump when the Plan format or parser output changes, so stale caches are ignored. */
const CACHE_VERSION = 1

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, CACHE_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE)
      db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result as T)
    req.onerror = () => reject(req.error)
  })
}

/** The last plan used, kept in memory so switching tabs never re-reads IndexedDB. */
let memory: { key: string; plan: Plan } | null = null
const remember = (ref: PlanRef, plan: Plan) => {
  memory = { key: key(ref), plan }
  return plan
}

/** The plan in memory for this file, synchronously (for the first render). */
export const memoryPlan = (ref: PlanRef | null): Plan | null => (ref && memory?.key === key(ref) ? memory.plan : null)

/** A previously parsed plan, or undefined. Cache failures are never fatal. */
export async function cachedPlan(ref: PlanRef): Promise<Plan | undefined> {
  const hot = memoryPlan(ref)
  if (hot) return hot
  try {
    const plan = await idb<Plan | undefined>('readonly', (s) => s.get(key(ref)))
    return plan && remember(ref, plan)
  } catch {
    return undefined
  }
}

/** Parses the file in a worker (or returns the cached parse) and caches the result. */
export async function loadPlan(file: File): Promise<Plan> {
  const ref = planRef(file)
  const hit = await cachedPlan(ref)
  if (hit) return hit
  const plan = await new Promise<Plan>((resolve, reject) => {
    const worker = new Worker(new URL('./dxf.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      worker.terminate()
      if (e.data.ok) resolve(e.data.plan)
      else reject(new Error(e.data.error))
    }
    worker.onerror = (e) => {
      worker.terminate()
      reject(new Error(e.message || 'Could not read the plan'))
    }
    worker.postMessage({ file })
  })
  remember(ref, plan)
  // Keep only the latest plan: they are several MB each.
  idb('readwrite', (s) => s.clear())
    .then(() => idb('readwrite', (s) => s.put(plan, key(ref))))
    .catch(() => {})
  return plan
}
