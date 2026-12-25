// Accessibility and elder-friendliness check of every page, in headless Chrome.
//
// For each page and state it records:
//   - axe-core findings against WCAG 2.1 A and AA (what a tool can judge; a tool cannot judge everything);
//   - the smallest text on screen, the smallest control, and anything cut off or outside the screen.
// The station pages run on the labelled replay figure with a controlled clock, so no server is needed for
// them; the staff, console and family pages need the API and the demonstration data.
//
//   node e2e/a11y.mjs <outFile.json> <password>      (STATION_ONLY=1 skips the pages that need the server;
//                                                     SKIP_STATION=1 runs only those)
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const [outFile = '/home/claude/shots/a11y.json', password] = process.argv.slice(2)
const base = 'http://127.0.0.1:5173'
const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const results = []

/** What a ruler would say about the page as it is drawn now. */
const measure = () => {
  const shown = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    // 1×1 px is the screen-reader-only pattern: there for a listener, not drawn.
    if (r.width <= 1 || r.height <= 1 || s.visibility === 'hidden' || s.display === 'none') return false
    for (let e = el; e; e = e.parentElement) if (Number(getComputedStyle(e).opacity) < 0.05) return false
    return true
  }
  const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.getAttribute('name') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 24)
  // Contrast, measured directly: the text's colour against the nearest painted background behind it.
  // Any CSS colour format is read by painting one pixel. Text over a picture, a gradient or the camera
  // view is not judged here (there is no single background colour to compare with).
  const cv = document.createElement('canvas')
  cv.width = cv.height = 1
  const cx = cv.getContext('2d', { willReadFrequently: true })
  const rgba = (css) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1)
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
  const backdrop = (el) => {
    const layers = []
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e)
      if (cs.backgroundImage !== 'none' || e.tagName === 'VIDEO' || e.tagName === 'CANVAS') return null
      const c = rgba(cs.backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] === 1) break
    }
    let bg = [255, 255, 255, 1]
    for (const c of layers.reverse()) bg = over(c, bg)
    return bg
  }
  const lowContrast = []
  let judged = 0
  let unjudged = 0
  const texts = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent.trim()
    const el = n.parentElement
    if (!t || !el || !shown(el) || el.closest('script,style,svg title,[data-dev]')) continue
    const range = document.createRange()
    range.selectNodeContents(n)
    const r = range.getBoundingClientRect()
    if (r.width < 1) continue
    // Text inside a scaled drawing is as large as it is drawn, not as large as its style says.
    const drawn = el.ownerSVGElement ? Math.abs(el.getScreenCTM()?.a ?? 1) : 1
    const cs = getComputedStyle(el)
    const size = parseFloat(cs.fontSize) * drawn
    if (!el.closest('[disabled], [aria-disabled="true"]')) {  // a disabled control is exempt from the contrast rule
      const bg = el.ownerSVGElement ? backdrop(el.ownerSVGElement) : backdrop(el)
      if (!bg) unjudged += 1
      else {
        judged += 1
        const ink = over(rgba(el.ownerSVGElement ? cs.fill : cs.color), bg)
        const need = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700) ? 3 : 4.5
        const got = ratio(ink, bg)
        if (got < need - 0.005) lowContrast.push(`${got.toFixed(2)}:1（需 ${need}）「${t.slice(0, 16)}」`)
      }
    }
    texts.push({ px: Math.round(size * 10) / 10, text: t.slice(0, 24), staff: el.closest('[data-audience="staff"]') !== null, outside: r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1 })
  }
  texts.sort((a, b) => a.px - b.px)
  const controls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=switch], summary')]
    .filter((el) => shown(el) && !el.disabled)
    .map((el) => {
      // A small radio or checkbox inside a label is pressed through the label: the label is the target.
      const box = (el.matches('input[type=radio],input[type=checkbox]') && el.closest('label')) || el
      const r = box.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), what: label(box) }
    })
  controls.sort((a, b) => Math.min(a.w, a.h) - Math.min(b.w, b.h))
  // A control with both words on it and an aria-label: the label a listener hears should contain the words a
  // sighted person reads, or speech control ("press Save") cannot find it.
  const norm = (x) => x.replace(/\s+/g, '').toLowerCase()
  const nameMismatch = [...document.querySelectorAll('[aria-label]')]
    .filter((el) => shown(el) && el.matches('button, a[href], [role=button], [role=switch], [role=tab], [role=radio]'))
    .filter((el) => { const seen = norm([...el.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : n.getAttribute?.('aria-hidden') === 'true' ? '' : n.innerText ?? '')).join('')); return seen && !norm(el.getAttribute('aria-label')).includes(seen) })
    .map((el) => `「${el.innerText.trim().slice(0, 12)}」≠「${el.getAttribute('aria-label').slice(0, 16)}」`)
  const cut = [...document.querySelectorAll('body *')]
    .filter((el) => shown(el) && el.childElementCount === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 && ['hidden', 'clip'].includes(getComputedStyle(el).overflowX))
    .map(label)
  return {
    smallestText: texts[0] ?? null,
    under: (px) => texts.filter((t) => t.px < px).map((t) => `${t.px}px「${t.text}」`).slice(0, 6),
    texts: texts.map((t) => [t.px, t.text, t.outside, t.staff]),
    smallestControl: controls[0] ?? null,
    controls,
    cut,
    lowContrast: [...new Set(lowContrast)],
    contrastJudged: judged,
    contrastUnjudged: unjudged,
    nameMismatch: [...new Set(nameMismatch)],
    scrolls: document.documentElement.scrollHeight > innerHeight + 1 || document.documentElement.scrollWidth > innerWidth + 1,
  }
}

async function axe(page, pump) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) await page.addScriptTag({ path: axePath })
  const run = page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations', 'incomplete'] }))
  if (!pump) return run
  // With the page's clock under control, axe's own timers only move when the clock is moved.
  let done = false
  run.finally(() => { done = true }).catch(() => undefined)
  while (!done) await page.clock.runFor(30)
  return run
}

async function check(page, surface, name, { pump = false, minText, minControl, fixedScreen = false } = {}) {
  const found = await axe(page, pump)
  const m = await page.evaluate(measure)
  const violations = found.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, count: v.nodes.length, where: v.nodes.slice(0, 3).map((n) => n.target.join(' ')), detail: v.nodes[0]?.failureSummary?.split('\n').slice(1, 3).join(' ') }))
  const unsure = found.incomplete.map((v) => ({ id: v.id, count: v.nodes.length }))
  // On the station, a strip marked as being for the staff standing beside it is held to the hand-held floor.
  const smallText = m.texts.filter((t) => t[0] < (t[3] ? Math.min(minText, 14) : minText)).map((t) => `${t[0]}px「${t[1]}」`)
  const elderTexts = m.texts.filter((t) => !t[3])
  const smallControls = m.controls.filter((c) => Math.min(c.w, c.h) < minControl).map((c) => `${c.w}×${c.h}「${c.what}」`)
  const outside = fixedScreen ? m.texts.filter((t) => t[2]).map((t) => `「${t[1]}」`) : []
  const row = { surface, name, violations, unsure, smallestText: elderTexts.length ? { px: elderTexts[0][0], text: elderTexts[0][1] } : null, smallText: [...new Set(smallText)], smallestControl: m.smallestControl, smallControls: [...new Set(smallControls)], cut: m.cut, lowContrast: m.lowContrast, contrastJudged: m.contrastJudged, contrastUnjudged: m.contrastUnjudged, nameMismatch: m.nameMismatch, outside, scrolls: fixedScreen ? m.scrolls : undefined }
  results.push(row)
  const marks = [violations.length && `axe ${violations.map((v) => `${v.id}(${v.count})`).join(', ')}`, row.smallText.length && `small text ${row.smallText.slice(0, 3).join(' ')}`, row.smallControls.length && `small control ${row.smallControls.slice(0, 3).join(' ')}`, row.cut.length && `cut off ${row.cut.slice(0, 3).join(' ')}`, row.lowContrast.length && `low contrast ${row.lowContrast.slice(0, 4).join(' ')}`, row.nameMismatch.length && `label not in name ${row.nameMismatch.slice(0, 3).join(' ')}`, outside.length && `outside the screen ${outside.slice(0, 3).join(' ')}`, row.scrolls && 'page scrolls'].filter(Boolean)
  console.log(marks.length ? '  ✗' : '  ✓', `${surface} / ${name}`, marks.join(' | '), `· smallest text ${row.smallestText?.px}px, smallest control ${m.smallestControl ? `${m.smallestControl.w}×${m.smallestControl.h}` : '—'}`)
}

// ---------------------------------------------------------------- station (elder-facing, 2 m away)
// Floors used for the station: text 28 px and controls 64 px at 1600×900. These are this product's own
// design floors for reading from the chair, not a figure from a standard.
const STATION = { pump: true, minText: 28, minControl: 64, fixedScreen: true }
async function stationRun(query, label, stops) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  await page.clock.install({ time: new Date('2026-12-24T09:30:00') })
  await page.goto(`${base}/dev/station?${query}`)
  await page.waitForFunction(() => window.__station !== undefined)
  const view = () => page.evaluate(() => window.__station.runtime.director.view)
  for (const [name, pred, settle = 1200, limit = 900_000, step = 400] of stops) {
    let waited = 0
    let reached = true
    for (;;) {
      if (pred(await view())) break
      if (waited > limit) { reached = false; break }
      await page.clock.runFor(step)
      waited += step
    }
    if (!reached) { console.log('  –', `station / ${label}${name}`, 'state not reached in this run'); results.push({ surface: 'station', name: label + name, notReached: true }); continue }
    await page.clock.runFor(settle)
    await check(page, 'station', label + name, STATION)
  }
  await page.close()
}
if (!process.env.SKIP_STATION) {
console.log('· station')
await stationRun('', '', [
  ['報到', (v) => v.stage === 'checkin', 1500],
  ['問答（今天好嗎）', (v) => v.question?.id === 'wellbeing', 900],
  ['問答（痛不痛）', (v) => v.question?.id === 'pain', 900],
  ['今日內容', (v) => v.stage === 'plan', 1500],
  ['就位', (v) => v.stage === 'positioning', 1200],
  ['暖身', (v) => v.stage === 'warmup', 4000],
  ['示範', (v) => v.stage === 'demo' && v.exercise?.demoPlay === 1, 2600],
  ['試做', (v) => v.exercise?.phase === 'try', 2500],
  ['預備', (v) => v.stage === 'training' && v.exercise?.phase === 'ready' && v.exercise.lights >= 2, 0, 900_000, 100],
  ['訓練中', (v) => v.stage === 'training' && v.exercise?.phase === 'go' && v.exercise.count >= 2 && v.exercise.progress > 0.8, 0, 900_000, 100],
  ['休息', (v) => v.stage === 'rest', 7500],
  ['總結', (v) => v.stage === 'summary', 1500, 2_500_000, 1000],
  ['問答（累不累）', (v) => v.stage === 'postcheck', 900],
  ['待機', (v) => v.stage === 'standby', 600],
])
await stationRun('contrast=high', '高對比：', [
  ['報到', (v) => v.stage === 'checkin', 1500],
  ['問答', (v) => v.question?.id === 'wellbeing', 900],
  ['訓練中', (v) => v.stage === 'training' && v.exercise?.phase === 'go' && v.exercise.count >= 2 && v.exercise.progress > 0.8, 0, 900_000, 100],
  ['休息', (v) => v.stage === 'rest', 7500],
])
await stationRun('shrug=1', '需要調整：', [
  ['訓練中（提醒）', (v) => v.stage === 'training' && v.exercise?.phase === 'go' && (v.exercise.cue != null || v.exercise.guide?.fix != null), 300, 900_000, 100],
])
await stationRun('leave=15000', '人離開：', [
  ['暫停畫面', (v) => v.overlay != null, 800, 900_000, 200],
])
await stationRun('onboarding=1&sessions=0', '第一次來：', [
  ['認識系統', (v) => v.stage === 'onboarding', 1500, 120_000],
])
await stationRun('answers=0', '沒有舉手：', [
  ['報到（等了十二秒）', (v) => v.stage === 'checkin', 12_000, 60_000],
])
// The big button during training: the stop question.
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  await page.clock.install({ time: new Date('2026-12-24T09:30:00') })
  await page.goto(`${base}/dev/station?`)
  await page.waitForFunction(() => window.__station !== undefined)
  const view = () => page.evaluate(() => window.__station.runtime.director.view)
  for (let i = 0; i < 4000; i++) {
    const v = await view()
    if (v.stage === 'training' && v.exercise?.phase === 'go' && v.exercise.count >= 1) break
    await page.clock.runFor(400)
  }
  await page.keyboard.press('Space')
  await page.clock.runFor(1200)
  await check(page, 'station', '按了大按鈕：' + ((await view()).overlay?.kind ?? '沒有反應'), STATION)
  await page.close()
}
}

if (!process.env.STATION_ONLY) {
  const login = async (email) => (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()).token
  const apiWith = (token) => async (path, method = 'GET', body) => (await fetch(`${base}/api/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()
  const therapist = apiWith(await login('ot@demo.novatera.test'))
  const wang = (await therapist('/clients')).clients.find((c) => c.addressAs === '王伯伯')
  const signIn = async (ctx, email) => {
    const page = await ctx.newPage()
    await page.goto(`${base}/login`)
    await page.getByLabel('電子郵件').fill(email)
    await page.getByLabel('密碼').fill(password)
    await page.getByRole('button', { name: '登入' }).click()
    await page.waitForURL(/\/(staff|console)/)
    return page
  }

  // ------------------------------------------------------------ entry pages
  console.log('· entry')
  const ENTRY = { minText: 14, minControl: 44 }
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await page.goto(`${base}/`)
    await page.waitForLoadState('networkidle')
    await check(page, 'entry', '首頁', ENTRY)
    await page.goto(`${base}/login`)
    await page.getByLabel('電子郵件').waitFor()
    await check(page, 'entry', '登入', ENTRY)
    await page.getByLabel('電子郵件').fill('nobody@demo.novatera.test')
    await page.getByLabel('密碼').fill('wrong-password')
    await page.getByRole('button', { name: '登入' }).click()
    await page.waitForTimeout(900)
    await check(page, 'entry', '登入（密碼錯誤）', ENTRY)
    await page.goto(`${base}/station`)
    await page.getByLabel('配對碼').waitFor()
    await check(page, 'entry', '訓練站配對', ENTRY)
    await page.close()
  }

  // ------------------------------------------------------------ staff app (hand-held, used standing up)
  console.log('· staff app')
  const STAFF = { minText: 14, minControl: 44 }
  {
    const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 } })
    const page = await signIn(ctx, 'staff@demo.novatera.test')
    await page.waitForLoadState('networkidle')
    await check(page, 'staff', '今日名單', STAFF)
    const first = page.getByRole('button', { name: /開始|選這位|王伯伯/ }).first()
    if (await first.count()) { await first.click().catch(() => undefined); await page.waitForTimeout(500); await check(page, 'staff', '今日名單（選了人）', STAFF) }
    await page.goto(`${base}/staff/monitor`)
    await page.waitForLoadState('networkidle')
    await check(page, 'staff', '監看', STAFF)
    await page.goto(`${base}/staff/person/${wang.id}`)
    await page.getByText('預覽字幕').waitFor()
    await check(page, 'staff', '個人設定', STAFF)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/staff`)
    await page.waitForLoadState('networkidle')
    await check(page, 'staff', '今日名單（手機寬度）', STAFF)
    await ctx.close()
  }

  // ------------------------------------------------------------ therapist console (desk)
  console.log('· console')
  const DESK = { minText: 13, minControl: 32 }
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await signIn(ctx, 'ot@demo.novatera.test')
    await page.getByRole('heading', { name: '需要您看的個案' }).waitFor()
    await check(page, 'console', '儀表板', DESK)
    await page.getByRole('link', { name: '個案', exact: true }).click()
    await page.getByRole('link', { name: /王大明/ }).waitFor()
    await check(page, 'console', '個案列表', DESK)
    await page.getByRole('link', { name: /王大明/ }).click()
    await page.getByText('給現場人員的一句話').first().waitFor()
    await check(page, 'console', '個案資料', DESK)
    await page.getByRole('tab', { name: '家屬' }).click()
    await page.getByRole('heading', { name: '家屬連結' }).waitFor()
    await check(page, 'console', '個案資料（家屬）', DESK)
    await page.getByRole('link', { name: /成效分析/ }).click()
    await page.getByText('個人基線').first().waitFor()
    await check(page, 'console', '成效分析', DESK)
    await page.getByRole('link', { name: /調整方案/ }).click()
    await page.getByRole('button', { name: '開始調整' }).click()
    await page.getByRole('heading', { name: '發佈前檢查' }).waitFor()
    await page.getByLabel('每組次數').first().fill('14')
    await page.getByText(/需再確認/).first().waitFor()
    await check(page, 'console', '方案編輯（有警示）', DESK)
    await page.getByRole('button', { name: '捨棄草稿' }).click()
    await page.getByRole('link', { name: '動作庫' }).click()
    await page.getByText('坐姿雙手側舉').first().waitFor()
    await check(page, 'console', '動作庫', DESK)
    await page.getByRole('link', { name: '事件紀錄' }).click()
    await page.waitForLoadState('networkidle')
    await check(page, 'console', '事件紀錄', DESK)
    await page.getByRole('link', { name: '成效報表' }).click()
    await page.getByText('來源檢查').waitFor()
    await check(page, 'console', '成效報表', DESK)
    await page.getByRole('link', { name: '機構設定' }).click()
    await page.getByText('目前是示範模式').waitFor()
    await check(page, 'console', '機構設定（臨床參數）', DESK)
    await page.getByRole('radio', { name: '功能開關' }).click()
    await page.waitForTimeout(300)
    await check(page, 'console', '機構設定（功能開關）', DESK)
    await page.goto(`${base}/console/does-not-exist`)
    await page.waitForLoadState('networkidle')
    await check(page, 'console', '找不到這一頁', DESK)
    await ctx.close()
  }

  // ------------------------------------------------------------ family view (a phone, often an older reader)
  console.log('· family')
  const FAMILY = { minText: 16, minControl: 44 }
  {
    const link = (await therapist(`/clients/${wang.id}/family`)).links.find((l) => !l.revoked)
    const code = (await therapist(`/family-links/${link.id}/code`, 'POST')).code
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const page = await ctx.newPage()
    await page.goto(`${base}/family`)
    await page.getByLabel('開通碼').waitFor()
    await check(page, 'family', '開通', FAMILY)
    await page.getByLabel('開通碼').fill('ZZZZZZZZ')
    await page.getByRole('button', { name: '開通' }).click()
    await page.waitForTimeout(900)
    await check(page, 'family', '開通（碼不對）', FAMILY)
    await page.getByLabel('開通碼').fill(code)
    await page.getByRole('button', { name: '開通' }).click()
    await page.getByRole('heading', { name: /今天/ }).waitFor()
    await page.waitForTimeout(800)
    await check(page, 'family', '今天與本週', FAMILY)
    await ctx.close()
  }
}

writeFileSync(outFile, JSON.stringify(results, null, 1))
const reached = results.filter((r) => !r.notReached)
const clean = reached.filter((r) => !r.violations.length && !r.smallText.length && !r.smallControls.length && !r.cut.length && !r.lowContrast.length && !r.nameMismatch.length && !r.outside.length && !r.scrolls)
console.log(`\n${reached.length} pages and states checked; ${clean.length} with nothing found; ${results.length - reached.length} states not reached`)
const byRule = {}
for (const r of reached) for (const v of r.violations) byRule[v.id] = (byRule[v.id] ?? 0) + v.count
console.log('axe findings by rule:', JSON.stringify(byRule))
console.log(`contrast measured directly on ${reached.reduce((n, r) => n + r.contrastJudged, 0)} pieces of text; ${reached.reduce((n, r) => n + r.contrastUnjudged, 0)} over a picture, gradient or camera view were not judged`)
await browser.close()
