// End-to-end run against the real API and database, in headless Chrome.
//
// Staff sign in and start a session; the station (real shell, real live link, with the labelled replay
// figure in place of camera and pose model) runs it to the end; the record reaches the server; the
// therapist reads and signs the report; a family member opens their view. Screenshots are saved along the way.
//
//   node e2e/full.mjs <outDir> <password>
// Pairing and activation codes are issued fresh through the API, so the run can be repeated.
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const [out = '/home/claude/shots/full', password] = process.argv.slice(2)
const base = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const errors = []
const failed = []
function watch(page, name) {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`) })
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e)}`))
  page.on('response', (r) => { if (r.status() >= 500) failed.push(`${name}: ${r.status()} ${r.url()}`) })
}
const step = (s) => console.log('·', s)
async function apiAs(email) {
  const r = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const { token } = await r.json()
  return async (path, method = 'GET', body) => (await fetch(`${base}/api/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()
}
const admin = await apiAs('admin@demo.novatera.test')
const therapist = await apiAs('ot@demo.novatera.test')
const stationRow = (await admin('/stations')).stations.find((x) => x.name === '1 號站')
const pairCode = (await admin(`/stations/${stationRow.id}/pair-code`, 'POST')).pairCode
const wang = (await therapist('/clients')).clients.find((c) => c.addressAs === '王伯伯')
const link = (await therapist(`/clients/${wang.id}/family`)).links.find((l) => !l.revoked)
const familyCode = (await therapist(`/family-links/${link.id}/code`, 'POST')).code
// Alerts left open by an earlier, interrupted run of this script are closed first (demonstration data only).
for (const a of (await therapist('/alerts')).alerts) await therapist(`/alerts/${a.id}/resolve`, 'POST', { resolution: '其他', note: '自動化測試中斷後清理' })
async function signIn(ctx, email, name) {
  const page = await ctx.newPage()
  watch(page, name)
  await page.goto(`${base}/login`)
  await page.getByLabel('電子郵件').fill(email)
  await page.getByLabel('密碼').fill(password)
  await page.getByRole('button', { name: '登入' }).click()
  await page.waitForURL(/\/(staff|console)/)
  return page
}

if (!process.env.SKIP_SESSION) {
// ---- station
const stationCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } })
const station = await stationCtx.newPage()
watch(station, 'station')
await station.clock.install({ time: new Date() })
await station.goto(`${base}/dev/station-live`)
await station.getByLabel('配對碼').fill(pairCode)
await station.screenshot({ path: `${out}/station-00-pair.png` })
await station.getByRole('button', { name: '配對' }).click()
await station.getByText('請等工作人員').waitFor()
await station.clock.runFor(1500)
await station.screenshot({ path: `${out}/station-03-standby.png` })
step('station paired and waiting')

// ---- staff
const staffCtx = await browser.newContext({ viewport: { width: 1180, height: 820 } })
const staff = await signIn(staffCtx, 'staff@demo.novatera.test', 'staff')
await staff.getByRole('heading', { name: '今日名單' }).waitFor()
await staff.screenshot({ path: `${out}/staff-01-roster.png` })
await staff.getByRole('button', { name: /王伯伯/ }).first().click()
await staff.getByRole('heading', { name: '王伯伯' }).waitFor()
await staff.getByText(/個動作，約/).waitFor()
await staff.waitForTimeout(1500)
await staff.screenshot({ path: `${out}/staff-01-selected.png` })
await staff.getByRole('button', { name: '開始', exact: true }).click()
await Promise.race([staff.getByText('今天的環境檢查').waitFor(), staff.getByText('今天已經做過了').waitFor(), staff.waitForURL(/monitor/)])
if (await staff.getByText('今天的環境檢查').count()) {
  await staff.screenshot({ path: `${out}/staff-01-envcheck.png` })
  for (const box of await staff.getByRole('checkbox').all()) await box.check()
  await staff.getByRole('button', { name: '都確認了，開始' }).click()
}
if (await staff.getByRole('button', { name: '再做一次' }).count()) await staff.getByRole('button', { name: '再做一次' }).click()
await staff.waitForURL(/monitor/)
step('staff started a session for 王伯伯')

// ---- the station runs the session
let chairTurned = false
const view = () => station.evaluate(() => document.querySelector('.st-stage')?.getAttribute('data-stage'))
async function until(stage, limit = 1_500_000, stepMs = 500) {
  let waited = 0
  for (;;) {
    const now = await view()
    if (now === stage) return
    if (now === 'turnChair' && !chairTurned) {
      // The plan has side-view exercises: the station asks staff to turn the chair, and waits for them.
      chairTurned = true
      await staff.getByText(/請協助把椅子轉 90 度/).waitFor()
      await staff.screenshot({ path: `${out}/staff-02-monitor-orange.png` })
      await station.screenshot({ path: `${out}/station-turnchair.png` })
      const row = staff.locator('div.border-t', { hasText: '請協助把椅子轉' })
      await row.getByRole('button', { name: '我去看看' }).click()
      await row.getByRole('button', { name: '椅子轉好了' }).click()
      step('staff answered the turn-chair request from the monitor')
    }
    if (process.env.DIAG && waited % 60000 === 0) {
      const v = await station.evaluate(() => { const v = window.__nvStation.director.view; return { stage: v.stage, ex: v.exercise && { id: v.exercise.id, phase: v.exercise.phase, count: v.exercise.count, set: v.exercise.set, play: v.exercise.demoPlay }, clarity: v.clarity, follow: v.followAlong, pos: v.positioning, overlay: v.overlay, blocked: v.blocked } })
      console.log(waited / 1000, JSON.stringify(v))
    }
    if (waited > limit) throw new Error(`timeout waiting for ${stage}; at ${now}`)
    await station.clock.runFor(stepMs)
    waited += stepMs
  }
}
await until('checkin')
await station.clock.runFor(1500)
await station.screenshot({ path: `${out}/station-01-checkin.png` })
await until('training')
await station.clock.runFor(9000)
await station.screenshot({ path: `${out}/station-07-training.png` })
await staff.waitForTimeout(1500)
await staff.screenshot({ path: `${out}/staff-02-monitor.png` })
step('monitor shows the running station')
await until('summary', 2_500_000, 1000)
await station.clock.runFor(1200)
await station.screenshot({ path: `${out}/station-09-summary.png` })
await until('postcheck')
// The session ends, the record is sent, and the closing page (the progress comparison) appears.
await station.getByText('看看您的進步').waitFor({ timeout: 60_000 }).catch(async () => { for (let i = 0; i < 60 && !(await station.getByText('看看您的進步').count()); i++) await station.clock.runFor(1000) })
await station.waitForTimeout(2500)
await station.clock.runFor(1500)
await station.screenshot({ path: `${out}/station-10-progress.png` })
step('session finished; closing page shown')
await station.clock.runFor(25_000)
await station.getByText('請等工作人員').waitFor()

// ---- staff see it done; open the coach
await staff.goto(`${base}/staff`)
await staff.getByText(/個動作，\d+ 下/).first().waitFor()
await staff.screenshot({ path: `${out}/staff-01-roster-done.png` })
await staff.goto(`${base}/staff/person/` + (await staff.evaluate(async () => {
  const t = localStorage.getItem('nv.staff')
  const r = await fetch('/api/v1/today', { headers: { Authorization: `Bearer ${t}` } })
  return (await r.json()).clients.find((c) => c.addressAs === '王伯伯').id
})))
await staff.getByText('預覽字幕').waitFor()
await staff.screenshot({ path: `${out}/staff-12-settings.png`, fullPage: true })
step('roster updated; personal settings page')

}
// ---- therapist
const otCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const ot = await signIn(otCtx, 'ot@demo.novatera.test', 'therapist')
await ot.getByRole('heading', { name: '需要您看的個案' }).waitFor()
await ot.screenshot({ path: `${out}/console-03-dashboard.png`, fullPage: true })
await ot.getByRole('link', { name: '個案', exact: true }).click()
await ot.getByRole('link', { name: /王大明/ }).click()
await ot.getByText('給現場人員的一句話').first().waitFor()
await ot.screenshot({ path: `${out}/console-04-client.png`, fullPage: true })
await ot.getByRole('tab', { name: '家屬' }).click()
await ot.getByRole('heading', { name: '家屬連結' }).waitFor()
await ot.screenshot({ path: `${out}/console-04-family.png`, fullPage: true })
await ot.getByRole('link', { name: /成效分析/ }).click()
await ot.getByText('個人基線').first().waitFor()
await ot.screenshot({ path: `${out}/console-08-trends.png`, fullPage: true })
await ot.getByRole('link', { name: /調整方案/ }).click()
await ot.getByRole('button', { name: '開始調整' }).click()
await ot.getByRole('heading', { name: '發佈前檢查' }).waitFor()
await ot.getByLabel('每組次數').first().fill('14')
await ot.getByText(/需再確認/).first().waitFor()
await ot.screenshot({ path: `${out}/console-05-plan.png`, fullPage: true })
await ot.getByRole('button', { name: '捨棄草稿' }).click()
await ot.getByRole('link', { name: '動作庫' }).click()
await ot.getByText('坐姿雙手側舉').first().waitFor()
await ot.screenshot({ path: `${out}/console-06-library.png`, fullPage: true })
await ot.getByRole('link', { name: '事件紀錄' }).click()
await ot.getByRole('button', { name: '近 90 天' }).or(ot.getByRole('radio', { name: '近 90 天' })).first().click()
await ot.getByRole('row').nth(1).click().catch(() => undefined)
await ot.waitForTimeout(600)
await ot.screenshot({ path: `${out}/console-07-events.png`, fullPage: true })
await ot.getByRole('link', { name: '成效報表' }).click()
await ot.getByText('來源檢查').waitFor()
await ot.screenshot({ path: `${out}/console-09-report.png`, fullPage: true })
const before = await ot.getByRole('button', { name: /批次簽核/ }).innerText()
await ot.getByRole('button', { name: '修改' }).click()
const box = ot.getByRole('textbox', { name: '敘述' })
await box.fill((await box.inputValue()) + '\n另外完成 999 下。')
await ot.getByRole('button', { name: '儲存並重新核對' }).click()
await ot.getByText('來源檢查沒有通過').waitFor()
await ot.screenshot({ path: `${out}/console-09-report-inconsistent.png`, fullPage: true })
const signDisabled = await ot.getByRole('button', { name: '簽核', exact: true }).isDisabled()
await ot.getByRole('button', { name: '改回固定句型' }).click()
await ot.getByText('每一句的數字都對得上數據').waitFor()
await ot.getByRole('button', { name: '簽核', exact: true }).click()
await ot.getByText(/已簽核｜/).waitFor()
step(`report: inconsistent wording blocked signing (${signDisabled}); then signed. ${before}`)
await ot.getByRole('link', { name: '機構設定' }).click()
await ot.getByText('目前是示範模式').waitFor()
await ot.screenshot({ path: `${out}/console-settings-signoff.png`, fullPage: true })
await ot.getByRole('radio', { name: '功能開關' }).click()
await ot.screenshot({ path: `${out}/console-settings-features.png`, fullPage: true })

// ---- family, on a phone
const famCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
const fam = await famCtx.newPage()
watch(fam, 'family')
await fam.goto(`${base}/family`)
await fam.screenshot({ path: `${out}/family-00-activate.png` })
await fam.getByLabel('開通碼').fill(familyCode)
await fam.getByRole('button', { name: '開通' }).click()
await fam.getByRole('heading', { name: /今天/ }).waitFor()
await fam.waitForTimeout(800)
await fam.screenshot({ path: `${out}/family-01-05.png`, fullPage: true })
const famText = await fam.locator('main').innerText()
step(`family view: "${famText.split('\n').find((l) => l.startsWith('今天'))}"; mentions angle or score: ${/度|°|分數|%/.test(famText)}`)

console.log('console errors', errors.length, errors.slice(0, 8))
console.log('server errors', failed.length, failed.slice(0, 5))
await browser.close()
