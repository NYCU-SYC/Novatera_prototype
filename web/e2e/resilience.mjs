// Resilience run against the real API and database, in headless Chrome, with the labelled replay figure
// standing in for the camera and pose model.
//
//   node e2e/resilience.mjs <password>
//
// 1. A station whose page is not in front cannot be started on, and says so; hidden mid-session, staff are told.
// 2. The network goes away in the middle of a session: the session finishes, the record waits on the station,
//    and reaches the server when the network returns.
// 3. Three sessions in a row on one station: no errors, and the page does not keep growing.
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const [password] = process.argv.slice(2)
const base = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--enable-precise-memory-info', '--js-flags=--expose-gc'] })
const errors = []
const step = (s) => console.log('·', s)
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); console.log('  ✓', what) }

async function apiAs(email) {
  const r = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const { token } = await r.json()
  return async (path, method = 'GET', body) => {
    const res = await fetch(`${base}/api/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
}
const admin = await apiAs('admin@demo.novatera.test')
const staff = await apiAs('staff@demo.novatera.test')
const therapist = await apiAs('ot@demo.novatera.test')
const stationRow = (await admin('/stations')).body.stations.find((x) => x.name === '1 號站')
const sid = stationRow.id
const pairCode = (await admin(`/stations/${sid}/pair-code`, 'POST')).body.pairCode
const clients = (await therapist('/clients')).body.clients
const byName = (n) => clients.find((c) => c.addressAs === n)
for (const a of (await therapist('/alerts')).body.alerts) await therapist(`/alerts/${a.id}/resolve`, 'POST', { resolution: '其他', note: '自動化測試前清理' })
await staff(`/stations/${sid}/env-check`, 'POST', { items: { chair: true, wheelchair: true, clear: true, camera: true } })

const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } })
const station = await ctx.newPage()
station.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
station.on('pageerror', (e) => errors.push(String(e)))
await station.clock.install({ time: new Date() })
await station.goto(`${base}/dev/station-live`)
await station.getByLabel('配對碼').fill(pairCode)
await station.getByRole('button', { name: '配對' }).click()
await station.getByText('請等工作人員').waitFor()
await station.clock.runFor(1500)

const stage = () => station.evaluate(() => window.__nvStation.director.view.stage)
const liveStatus = async () => (await staff('/stations')).body.stations.find((x) => x.id === sid)
const setHidden = (hidden) => station.evaluate((h) => {
  // Stands in for the browser's own signal that the tab is no longer in front.
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)
let offline = false
let answeredOnStation = 0
async function runUntil(pred, what, limitMs = 1_800_000, stepMs = 500) {
  let waited = 0
  for (;;) {
    const s = await stage()
    if (await pred(s)) return s
    if (s === 'turnChair') {
      if (offline) {
        // The staff member's device cannot reach the station: they answer on the station's own screen.
        await station.getByRole('button', { name: '椅子轉好了' }).click()
        answeredOnStation += 1
      } else {
        await staff(`/stations/${sid}/command`, 'POST', { type: 'chairTurned' })
      }
    }
    if (waited > limitMs) throw new Error(`timeout waiting for ${what}; at ${s}`)
    await station.clock.runFor(stepMs)
    waited += stepMs
  }
}
const start = (name) => staff(`/stations/${sid}/start`, 'POST', { clientId: byName(name).id })
const openAlerts = async () => (await staff('/alerts')).body.alerts.map((a) => a.code)
// The sessions on file for a person, as a sorted list of ids joined into one string. A new record changes it.
// (Neither a count nor "the newest" would do: the list is capped, and the made-up clock of an earlier run
// can have dated its records later than this run's.)
const sessionsOf = async (name) => (await therapist(`/clients/${byName(name).id}/sessions?limit=100`)).body.sessions.map((x) => x.id).sort().join(',')

if (!process.env.ONLY_SOAK) {
// ------------------------------------------------------------------ 1. a station page that is not in front
step('1. station page not in front')
await setHidden(true)
await station.clock.runFor(1200)
await new Promise((r) => setTimeout(r, 400))
check((await liveStatus()).status?.hidden === true, 'staff are told the station page is hidden')
const refused = await start('王伯伯')
check(refused.status === 409 && refused.body.detail.includes('不在最前面'), `start is refused with the reason: ${refused.body?.detail}`)
await setHidden(false)
await station.clock.runFor(1200)
await new Promise((r) => setTimeout(r, 400))
check((await liveStatus()).status?.hidden === false, 'and told when it is back in front')
check((await start('王伯伯')).status === 200, 'then the session starts')
await runUntil((s) => s === 'training', 'training')
await setHidden(true)
await station.clock.runFor(4000)
await new Promise((r) => setTimeout(r, 600))
check((await openAlerts()).includes('stationHidden'), 'hidden during a session: staff get a notice')
await setHidden(false)
await station.clock.runFor(1500)
await new Promise((r) => setTimeout(r, 600))
check(!(await openAlerts()).includes('stationHidden'), 'back in front: the notice is withdrawn')

// ------------------------------------------------------------------ 2. the network goes away mid-session
step('2. network lost in the middle of a session')
const before = await sessionsOf('王伯伯')
await ctx.setOffline(true)
offline = true
await station.clock.runFor(3000)
check((await station.getByRole('group', { name: /離線中，工作人員/ }).count()) === 0, 'no staff controls on the station while nothing is waiting for staff')
await runUntil((s) => s === 'standby', 'the session to finish offline')
check(answeredOnStation > 0, 'the step that waits for staff was answered on the station itself')
await station.clock.runFor(2000)
const waiting = await station.evaluate(() => document.body.innerText.match(/(\d+) 筆[^\n]*/)?.[0] ?? null)
check(waiting !== null, `the station says a record is waiting: "${waiting}"`)
check((await sessionsOf('王伯伯')) === before, 'nothing has reached the server yet')
await ctx.setOffline(false)
offline = false
let arrived = false
for (let i = 0; i < 60 && !arrived; i++) {
  await station.clock.runFor(2000)
  await new Promise((r) => setTimeout(r, 500))
  arrived = (await sessionsOf('王伯伯')) !== before
}
check(arrived, 'the record reaches the server once the network is back')
const again = await station.evaluate(() => /\d+ 筆/.test(document.body.innerText))
check(!again, 'and the station no longer shows anything waiting')

}
// ------------------------------------------------------------------ 3. three sessions in a row
step('3. three sessions in a row on one station')
const cdp = await ctx.newCDPSession(station)
await cdp.send('Performance.enable')
const sample = async () => {
  await cdp.send('HeapProfiler.collectGarbage')
  const { metrics } = await cdp.send('Performance.getMetrics')
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]))
  const dom = await station.evaluate(() => ({ nodes: document.querySelectorAll('*').length, canvases: document.querySelectorAll('canvas').length, videos: document.querySelectorAll('video').length }))
  return { heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), listeners: m.JSEventListeners, ...dom }
}
const samples = []
for (const name of ['陳奶奶', '林伯伯', '吳奶奶']) {
  // The closing pages are shown first; wait for the station to be free.
  for (let i = 0; i < 120; i++) {
    const st = await liveStatus()
    if (st.online && (st.status?.stage ?? 'standby') === 'standby') break
    await station.clock.runFor(2000)
    await new Promise((r) => setTimeout(r, 200))
  }
  const count = await sessionsOf(name)
  const res = await start(name)
  check(res.status === 200, `started ${name}`)
  await runUntil((s) => s !== 'standby', 'the session to begin', 60_000, 250)
  await runUntil((s) => s === 'standby', 'the session to finish')
  let saved = false
  for (let i = 0; i < 40 && !saved; i++) {
    await station.clock.runFor(1500)
    await new Promise((r) => setTimeout(r, 300))
    saved = (await sessionsOf(name)) !== count
  }
  check(saved, `${name}: record saved`)
  // Let the closing pages time out so the station is back to idle before measuring.
  await station.clock.runFor(120_000)
  samples.push(await sample())
  console.log('   ', name, JSON.stringify(samples.at(-1)))
}
const growth = (samples[2].heapMB - samples[1].heapMB) / samples[1].heapMB
check(samples[2].nodes <= samples[0].nodes * 1.1, `the page is no larger after three sessions (${samples.map((s) => s.nodes).join(' → ')} elements)`)
check(growth < 0.25, `memory is steady between the second and third session (${samples.map((s) => s.heapMB).join(' → ')} MB)`)
check(samples[2].listeners <= samples[0].listeners * 1.2, `event listeners are not piling up (${samples.map((s) => s.listeners).join(' → ')})`)
check(samples.every((s) => s.videos <= 1), 'no stray video elements')

console.log('console errors', errors.length, errors.slice(0, 5))
check(errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED|WebSocket/.test(e)).length === 0, 'no errors other than the network being cut on purpose')
await browser.close()
