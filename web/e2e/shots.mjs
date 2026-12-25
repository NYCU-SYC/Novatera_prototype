// Captures the station screens from the replay route, moving time forward under control.
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const out = process.argv[2] ?? '/home/claude/shots'
const query = process.argv[3] ?? ''
const only = process.argv[4] ? process.argv[4].split(',') : null
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
const errors = []
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push(String(e)))
await page.clock.install({ time: new Date('2026-12-24T09:30:00') })
await page.goto(`http://127.0.0.1:5173/dev/station?${query}`)
await page.waitForFunction(() => window.__station !== undefined)

const view = () => page.evaluate(() => window.__station.runtime.director.view)
async function until(name, pred, limitMs = 400_000, step = 400) {
  let waited = 0
  for (;;) {
    const v = await view()
    if (pred(v)) return v
    if (waited > limitMs) throw new Error(`timeout waiting for ${name}; at stage ${v.stage}`)
    await page.clock.runFor(step)
    waited += step
  }
}
async function shot(name) {
  if (only && !only.includes(name)) return
  await page.clock.runFor(120)
  await page.screenshot({ path: `${out}/${name}.png` })
  console.log('shot', name)
}

await until('checkin', (v) => v.stage === 'checkin')
await page.clock.runFor(1500)
await shot('01-checkin')
await page.clock.runFor(1700)
await shot('01-checkin-raising')
await until('q1', (v) => v.question?.id === 'wellbeing')
await page.clock.runFor(900)
await shot('13-question-wellbeing')
await until('q2', (v) => v.question?.id === 'pain')
await page.clock.runFor(900)
await shot('13-question-pain')
await until('plan', (v) => v.stage === 'plan')
await page.clock.runFor(1500)
await shot('04-plan')
await until('positioning', (v) => v.stage === 'positioning')
await page.clock.runFor(1200)
await shot('05-positioning')
await until('warmup', (v) => v.stage === 'warmup')
await page.clock.runFor(4000)
await shot('07-warmup')
await until('demo', (v) => v.stage === 'demo' && v.exercise?.demoPlay === 1)
await page.clock.runFor(2600)
await shot('06-demo')
await until('try', (v) => v.exercise?.phase === 'try')
await page.clock.runFor(2500)
await shot('07-try')
await until('ready', (v) => v.stage === 'training' && v.exercise?.phase === 'ready' && v.exercise.lights >= 2, 400_000, 100)
await shot('07-ready')
await until('go', (v) => v.stage === 'training' && v.exercise?.phase === 'go' && v.exercise.count >= 2 && v.exercise.progress > 0.8, 400_000, 100)
await shot('07-training')
await until('rest', (v) => v.stage === 'rest')
await page.clock.runFor(7500)
await shot('08-rest')
await until('summary', (v) => v.stage === 'summary', 900_000, 1000)
await page.clock.runFor(1500)
await shot('09-summary')
await until('postcheck', (v) => v.stage === 'postcheck')
await page.clock.runFor(900)
await shot('13-question-fatigue')
await until('standby', (v) => v.stage === 'standby')
await shot('03-standby')
const records = await page.evaluate(() => window.__station.records)
console.log('records', records.length, records[0]?.endReason, JSON.stringify(records[0]?.exercises.map((e) => [e.exerciseId, e.outcome, e.sets.map((s) => s.reps.length)])))
console.log('alerts', JSON.stringify(await page.evaluate(() => window.__station.alerts.map((a) => a.code))))
console.log('console errors', errors.length, errors.slice(0, 5))
await browser.close()
