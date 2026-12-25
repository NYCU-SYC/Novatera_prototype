// A look at the production build as the API serves it (one origin, production settings):
// the security headers are there, nothing the pages need is blocked by the content security policy,
// development-only routes and the API documentation are absent, and each role can sign in and open
// its pages. The station page is opened with Chrome's stand-in camera (a moving test pattern, no person).
//
//   npm run build && (cd ../api && NOVATERA_ENV=production NOVATERA_SECRET_KEY=... uvicorn app.main:create_app --factory --port 8010)
//   node e2e/prod-smoke.mjs http://127.0.0.1:8010 <password of the demonstration accounts>
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const [base = 'http://127.0.0.1:8010', password] = process.argv.slice(2)
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
const blocked = []
const errors = []
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); console.log('  ✓', what) }
function watch(page, name) {
  page.on('console', (m) => {
    const t = m.text()
    if (/Content Security Policy|Refused to/i.test(t)) blocked.push(`${name}: ${t.slice(0, 220)}`)
    else if (m.type() === 'error') errors.push(`${name}: ${t.slice(0, 200)}`)
  })
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e).slice(0, 200)}`))
}

console.log('· headers')
const home = await fetch(`${base}/`)
const h = (k) => home.headers.get(k) ?? ''
check(home.status === 200 && /<div id="root">/.test(await home.text()), 'the app is served')
check(/default-src 'self'/.test(h('content-security-policy')) && /frame-ancestors 'none'/.test(h('content-security-policy')) && !/unsafe-eval'(?<!wasm-unsafe-eval')/.test(h('content-security-policy')), 'content security policy: this origin only, no framing, no eval')
check(h('x-content-type-options') === 'nosniff' && h('referrer-policy') === 'no-referrer' && h('x-frame-options') === 'DENY', 'nosniff, no referrer, no framing')
check(/camera=\(self\)/.test(h('permissions-policy')), 'the camera is allowed to this origin only')
check(/max-age=\d{7,}/.test(h('strict-transport-security')), 'HTTPS is insisted on (takes effect behind the HTTPS proxy)')
check((await fetch(`${base}/api/docs`)).status === 404 && (await fetch(`${base}/api/openapi.json`)).status === 404, 'the API documentation is not served')
const api = await fetch(`${base}/api/v1/health`)
check(api.headers.get('cache-control') === 'no-store', 'API answers are not cached')
const cors = await fetch(`${base}/api/v1/health`, { headers: { Origin: 'https://elsewhere.example' } })
check(!cors.headers.get('access-control-allow-origin'), 'another website is not allowed to call the API from a browser')

console.log('· pages')
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
watch(page, 'visitor')
await page.goto(`${base}/dev/station`)
await page.getByText('找不到這一頁').waitFor()
check(true, 'the development replay route does not exist in this build')
async function signIn(email, name) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await c.newPage()
  watch(p, name)
  await p.goto(`${base}/login`)
  await p.getByLabel('電子郵件').fill(email)
  await p.getByLabel('密碼').fill(password)
  await p.getByRole('button', { name: '登入' }).click()
  await p.waitForURL(/\/(staff|console)/)
  return p
}
const staff = await signIn('staff@demo.novatera.test', 'staff')
await staff.getByRole('heading', { name: '今日名單' }).waitFor()
await staff.getByRole('link', { name: /進行中/ }).click()
await staff.waitForLoadState('networkidle')
check(true, 'floor staff: roster and monitor open')
const ot = await signIn('ot@demo.novatera.test', 'therapist')
await ot.getByRole('heading', { name: '需要您看的個案' }).waitFor()
for (const name of ['個案', '動作庫', '事件紀錄', '成效報表', '機構設定']) {
  await ot.getByRole('link', { name, exact: true }).click()
  await ot.waitForLoadState('networkidle')
}
check(true, 'therapist: every console section opens')
const live = await staff.evaluate(() => new Promise((resolve) => {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/staff`)
  const done = (v) => { try { ws.close() } catch { /* closed */ } resolve(v) }
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'auth', token: localStorage.getItem('nv.staff') })); ws.send('{"type":"ping"}') }
  ws.onmessage = (e) => done(/"type": ?"(pong|snapshot)"/.test(String(e.data)) ? 'answered' : String(e.data).slice(0, 40))
  ws.onerror = () => done('error')
  setTimeout(() => done('timeout'), 5000)
}))
check(live === 'answered', `the live link connects and answers under the policy (${live})`)

console.log('· station page with the stand-in camera')
const adminToken = (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@demo.novatera.test', password }) })).json()).token
const A = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }
const st = (await (await fetch(`${base}/api/v1/stations`, { headers: A })).json()).stations.find((x) => x.name === '1 號站')
const code = (await (await fetch(`${base}/api/v1/stations/${st.id}/pair-code`, { method: 'POST', headers: A })).json()).pairCode
const sctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, permissions: ['camera'] })
const station = await sctx.newPage()
watch(station, 'station')
await station.goto(`${base}/station`)
await station.getByLabel('配對碼').fill(code)
await station.getByRole('button', { name: '配對' }).click()
await station.waitForTimeout(2500)
const start = station.getByRole('button', { name: /開始待機|開始/ }).first()
if (await start.count()) await start.click().catch(() => undefined)
await station.waitForTimeout(9000)
const seen = (await station.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 260)
const camera = await station.evaluate(() => [...document.querySelectorAll('video')].map((v) => `${v.videoWidth}×${v.videoHeight} ${v.paused ? 'paused' : 'playing'}`))
const wasm = await station.evaluate(() => performance.getEntriesByType('resource').filter((r) => /wasm|\.task/.test(r.name)).map((r) => `${r.name.split('/').pop()} ${r.responseStatus ?? ''}`))
console.log('    station shows:', seen)
console.log('    camera:', camera.join(', ') || 'no video element', '| model files asked for:', wasm.join(', ') || 'none')

// The pose model's own code under the policy: its loader script runs and its WebAssembly compiles.
// (The model's weights file is not on this test machine, so a pose is not computed here.)
const engine = await station.evaluate(async () => {
  const out = {}
  try {
    const mod = await WebAssembly.compileStreaming(fetch('/mediapipe/vision_wasm_internal.wasm'))
    out.wasm = `compiled, ${WebAssembly.Module.exports(mod).length} exports`
  } catch (e) { out.wasm = `failed: ${String(e).slice(0, 120)}` }
  out.loader = await new Promise((resolve) => {
    const el = document.createElement('script')
    el.src = '/mediapipe/vision_wasm_internal.js'
    el.onload = () => resolve('ran')
    el.onerror = () => resolve('blocked or missing')
    document.head.append(el)
  })
  return out
})
check(engine.wasm.startsWith('compiled') && engine.loader === 'ran', `the pose engine's script runs and its WebAssembly compiles under the policy (${engine.wasm})`)

console.log('\nblocked by the content security policy:', blocked.length, blocked.slice(0, 6))
console.log('other console errors:', errors.length, errors.slice(0, 6))
check(blocked.length === 0, 'nothing the pages asked for was blocked by the policy')
await browser.close()
