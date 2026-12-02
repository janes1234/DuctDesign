// Screenshots of the viewer via Chrome DevTools (no puppeteer). Needs a running
// dev server: npx tsx scripts/shot.ts http://localhost:5173/ out/
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const url = process.argv[2] ?? 'http://localhost:5173/'
const dir = process.argv[3] ?? 'out/'
const port = 9333
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${port}`, '--window-size=1400,850', 'about:blank'], { stdio: 'ignore' })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
let target: any
for (let i = 0; i < 50 && !target; i++) {
  await wait(200)
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t: any) => t.type === 'page') } catch {}
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const pending = new Map<number, (v: any) => void>()
ws.onmessage = (m) => {
  const msg = JSON.parse(String(m.data))
  if (msg.id && pending.has(msg.id)) pending.get(msg.id)!(msg.result ?? msg)
  if (msg.method === 'Runtime.exceptionThrown') console.log('page error:', msg.params.exceptionDetails.exception?.description)
}
const send = (method: string, params: any = {}) => new Promise<any>((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const evalJs = async (expr: string) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.value
const shot = async (name: string) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`${dir}${name}.png`, Buffer.from(data, 'base64'))
  console.log(name, '·', await evalJs(`document.getElementById('status').textContent`), '·', await evalJs(`document.getElementById('gstats')?.textContent ?? ''`))
}
const untilStatus = async (re: string) => {
  for (let i = 0; i < 120; i++) { if (await evalJs(`/${re}/.test(document.getElementById('status').textContent)`)) return; await wait(500) }
}
await send('Runtime.enable')
await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 850, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url })
await untilStatus('parametric')
await wait(1500)
await shot('shot-sample')
await evalJs(`document.getElementById('gallery').click()`)
await wait(1500)
await shot('shot-gallery')
await evalJs(`(() => { const c = document.getElementById('ground'); c.checked = true; c.dispatchEvent(new Event('change')) })()`)
await wait(1000)
await shot('shot-gallery-round')
ws.close()
await send("Browser.close").catch(() => {})
process.exit(0)
