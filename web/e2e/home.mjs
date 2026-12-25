// The home version, end to end in headless Chrome.
//
// Sessions run on the labelled stand-in figure (a test machine has no camera and no pose model), so this
// proves the screens, the flow, the timing and the on-device records. It proves nothing about recognising
// a real person, and the AI coach is not exercised here (it refuses to look at a drawn figure).
//
//   node e2e/home.mjs
import { createRequire } from 'node:module'
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const base = 'http://127.0.0.1:5173'
const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
const errors = []
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); console.log('  ✓', what) }
function watch(page, name) {
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text().slice(0, 200)}`) })
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e).slice(0, 200)}`))
}

// ---- what a ruler says about a page: axe, the smallest text, the smallest control, contrast, anything cut off
const measure = () => {
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); if (r.width <= 1 || r.height <= 1 || s.visibility === 'hidden' || s.display === 'none') return false; for (let e = el; e; e = e.parentElement) if (Number(getComputedStyle(e).opacity) < 0.05) return false; return true }
  const cv = document.createElement('canvas'); cv.width = cv.height = 1
  const cx = cv.getContext('2d', { willReadFrequently: true })
  const rgba = (css) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1)
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
  const backdrop = (el) => { const layers = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage !== 'none') return null; const c = rgba(cs.backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break } let bg = [255, 255, 255, 1]; for (const c of layers.reverse()) bg = over(c, bg); return bg }
  const small = []; const low = []; let judged = 0; let minText = 999
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent.trim(); const el = n.parentElement
    if (!t || !el || !shown(el) || el.closest('script,style')) continue
    const cs = getComputedStyle(el); const drawn = el.ownerSVGElement ? Math.abs(el.getScreenCTM()?.a ?? 1) : 1
    const px = Math.round(parseFloat(cs.fontSize) * drawn * 10) / 10
    minText = Math.min(minText, px)
    if (px < 18) small.push(`${px}px「${t.slice(0, 14)}」`)
    if (el.closest('[disabled]')) continue
    const bg = backdrop(el.ownerSVGElement ?? el); if (!bg) continue
    judged += 1
    const need = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700) ? 3 : 4.5
    const got = ratio(over(rgba(el.ownerSVGElement ? cs.fill : cs.color), bg), bg)
    if (got < need - 0.005) low.push(`${got.toFixed(2)}:1（需 ${need}）「${t.slice(0, 12)}」`)
  }
  const controls = [...document.querySelectorAll('button, a[href], input, select, [role=radio]')].filter((el) => shown(el) && !el.disabled).map((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), what: (el.getAttribute('aria-label') || el.innerText || el.tagName).trim().slice(0, 14), inline: getComputedStyle(el).display === 'inline' } })
  const tiny = controls.filter((c) => !c.inline && Math.min(c.w, c.h) < 56).map((c) => `${c.w}×${c.h}「${c.what}」`)
  const minControl = controls.filter((c) => !c.inline).reduce((m, c) => Math.min(m, c.w, c.h), 999)
  const cut = [...document.querySelectorAll('body *')].filter((el) => shown(el) && el.childElementCount === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 && ['hidden', 'clip'].includes(getComputedStyle(el).overflowX)).map((el) => el.textContent.trim().slice(0, 14))
  const sideways = document.documentElement.scrollWidth > innerWidth + 1
  return { small: [...new Set(small)], low: [...new Set(low)], tiny: [...new Set(tiny)], cut, sideways, judged, minText, minControl }
}
const rows = []
async function audit(page, size, name) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) await page.addScriptTag({ path: axePath })
  const found = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }))
  const m = await page.evaluate(measure)
  const bad = [found.violations.length && `axe ${found.violations.map((v) => `${v.id}(${v.nodes.length}: ${v.nodes[0].target.join(' ').slice(0, 50)})`).join(', ')}`, m.small.length && `small text ${m.small.slice(0, 3).join(' ')}`, m.low.length && `low contrast ${m.low.slice(0, 3).join(' ')}`, m.tiny.length && `small control ${m.tiny.slice(0, 3).join(' ')}`, m.cut.length && `cut off ${m.cut.slice(0, 2).join(' ')}`, m.sideways && 'scrolls sideways'].filter(Boolean)
  rows.push({ size, name, ok: bad.length === 0, minText: m.minText, minControl: m.minControl, judged: m.judged })
  console.log(bad.length ? '  ✗' : '  ✓', `${size} / ${name}`, bad.join(' | '), `· text ≥ ${m.minText}px, controls ≥ ${m.minControl}px`)
}

const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 1024, height: 768 }, desk: { width: 1440, height: 900 } }
const seed = (history) => `localStorage.setItem('nv.home.profile', JSON.stringify({ name: '阿嬤', textSize: 'standard', voice: true, speechRate: 'normal', mirror: true, highContrast: false, cues: 'standard', gentle: false, onboardedAt: Date.now() })); localStorage.setItem('nv.home.history', ${JSON.stringify(JSON.stringify(history))})`
const day = 86_400_000
const past = (daysAgo, over = {}) => ({ id: `seed-${daysAgo}`, planId: 'arms', planName: '肩膀與手臂', startedAt: Date.now() - daysAgo * day, endedAt: Date.now() - daysAgo * day + 420_000, durationMs: 420_000, demo: false, simulated: false, framing: 'upper', endReason: 'completed', followAlong: false, exercises: [], totals: { reps: 26, goal: 26, reached: 22, steady: 24, paced: 26, led: 0 }, coach: [], summary: { headline: '做了 26 下，其中 22 下到位。', tip: null, source: 'template' }, feeling: 'ok', ...over })

// ---------------------------------------------------------------- 1. every page and state, three screen sizes
console.log('· 1. pages and states at three screen sizes')
for (const [size, viewport] of process.env.SKIP_PAGES || process.env.ONLY ? [] : Object.entries(SIZES)) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: size === 'phone' ? 2 : 1 })
  const page = await ctx.newPage()
  watch(page, size)
  await page.goto(`${base}/home`)
  await page.getByRole('heading', { name: '在家坐著，跟著做運動' }).waitFor()
  await audit(page, size, '第一次使用 1')
  await page.getByRole('button', { name: '下一步' }).click()
  await audit(page, size, '第一次使用 2')
  await page.getByRole('button', { name: '下一步' }).click()
  await audit(page, size, '第一次使用 3（安全說明）')
  await page.getByRole('button', { name: '我知道了' }).click()
  await page.getByRole('heading', { name: '今天想做哪一種' }).waitFor()
  await audit(page, size, '今天（還沒做）')
  await page.evaluate(seed([past(2), past(1), past(0)]))
  await page.reload()
  await page.getByText('今天做過了').waitFor()
  await audit(page, size, '今天（做過了，連續三天）')
  await page.getByRole('link', { name: '我的紀錄' }).click()
  await page.getByText(/一共做了 3 次/).waitFor()
  await audit(page, size, '我的紀錄')
  await page.goto(`${base}/home/settings`)
  await page.getByRole('heading', { name: '設定' }).waitFor()
  await audit(page, size, '設定')
  await page.getByRole('radio', { name: '加大' }).click()
  await page.getByRole('radio', { name: '高對比' }).click()
  await audit(page, size, '設定（加大字、高對比）')
  await page.goto(`${base}/home`)
  await page.getByRole('heading', { name: '今天想做哪一種' }).waitFor()
  await audit(page, size, '今天（加大字、高對比）')
  await page.goto(`${base}/home/settings`)
  await page.getByRole('radio', { name: '標準' }).first().click()
  await page.getByRole('radio', { name: '一般' }).first().click()
  await page.goto(`${base}/home/about`)
  await page.getByRole('heading', { name: '安全與隱私說明' }).waitFor()
  await audit(page, size, '安全與隱私說明')
  await page.goto(`${base}/home/go/arms`)
  await page.getByRole('heading', { name: /現在有沒有頭暈/ }).waitFor()
  await audit(page, size, '開始之前')
  await page.getByRole('button', { name: '有，不太舒服' }).click()
  await page.getByRole('heading', { name: '今天先休息' }).waitFor()
  await audit(page, size, '今天先休息')
  await page.goto(`${base}/home/demo`)
  await page.getByRole('radio', { name: /模擬人形/ }).click()
  await audit(page, size, '一分鐘體驗（選擇）')
  await page.getByRole('button', { name: '開始', exact: true }).click()
  await page.locator('.hm-session').waitFor()
  await page.waitForTimeout(600)
  await audit(page, size, '訓練：就位確認')
  await page.getByRole('heading', { name: '先看示範' }).waitFor({ timeout: 15_000 })
  await page.waitForTimeout(800)
  await audit(page, size, '訓練：示範')
  await page.locator('.hm-ring').waitFor({ timeout: 20_000 })
  await page.waitForFunction(() => Number(document.querySelector('.hm-ring strong')?.textContent) >= 1, null, { timeout: 30_000 })
  await audit(page, size, '訓練：計次中')
  await page.getByRole('button', { name: '暫停' }).click()
  await page.getByRole('heading', { name: '已經暫停' }).waitFor()
  await audit(page, size, '訓練：暫停')
  await page.getByRole('button', { name: '繼續' }).click()
  await page.getByRole('heading', { name: '做完了，辛苦了' }).waitFor({ timeout: 70_000 })
  await page.waitForTimeout(700)
  await audit(page, size, '完成（蓋章）')
  await page.getByRole('heading', { name: '今天的成果' }).waitFor({ timeout: 15_000 })
  await audit(page, size, '成果報告')
  await ctx.close()
}

// ---------------------------------------------------------------- 2. an ordinary routine, start to finish
console.log('· 2. an ordinary routine with rests, a pause, and the record that is kept (or not)')
if (!process.env.ONLY || process.env.ONLY.split(',').includes('2')) {
  const ctx = await browser.newContext({ viewport: SIZES.tablet })
  const page = await ctx.newPage()
  watch(page, 'routine')
  await page.addInitScript(seed([]))
  await page.goto(`${base}/home/go/light?source=sim`)
  await page.getByRole('button', { name: '沒有，開始' }).click()
  await page.locator('.hm-session').waitFor()
  check(await page.getByText('模擬人形，不是即時辨識').count() === 1, 'the stand-in figure is labelled on the session screen the whole time')
  await page.getByRole('heading', { name: /休息一下，換下一個動作/ }).waitFor({ timeout: 120_000 })
  const nextUp = await page.getByText(/等等做：/).innerText()
  check(/等等做：.{2,}/.test(nextUp), `between exercises the rest says what comes next (${nextUp})`)
  await page.getByRole('button', { name: '我準備好了' }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.hm-panel button[disabled]'), null, { timeout: 10_000 })
  await page.getByRole('button', { name: '我準備好了' }).click()
  await page.getByRole('heading', { name: '先看示範' }).waitFor({ timeout: 10_000 })
  check(true, 'the rest can be ended early by the person')
  await page.getByRole('heading', { name: '做完了，辛苦了' }).waitFor({ timeout: 180_000 })
  await page.getByRole('button', { name: '看今天的成果' }).click()
  await page.getByRole('heading', { name: '做完感覺怎麼樣？' }).waitFor()
  await page.getByRole('button', { name: '剛剛好' }).click()
  await page.getByRole('heading', { name: '今天的成果' }).waitFor()
  const text = await page.locator('main').innerText()
  check(/14 下/.test(text.replace(/\s+/g, ' ')) && /每個動作/.test(text), 'the result lists each exercise and the count (6 + 8 movements)')
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('nv.home.history') ?? '[]').length)
  check(kept === 0, 'a session done by the stand-in figure is not kept as a record')
  await ctx.close()
}

// ---------------------------------------------------------------- 3. "I don't feel well"
console.log('· 3. stopping because of discomfort')
if (!process.env.ONLY || process.env.ONLY.split(',').includes('3')) {
  const ctx = await browser.newContext({ viewport: SIZES.phone })
  const page = await ctx.newPage()
  watch(page, 'discomfort')
  await page.addInitScript(seed([]))
  await page.goto(`${base}/home/go/arms?source=sim`)
  await page.getByRole('button', { name: '沒有，開始' }).click()
  await page.locator('.hm-ring').waitFor({ timeout: 60_000 })
  await page.waitForFunction(() => Number(document.querySelector('.hm-ring strong')?.textContent) >= 2, null, { timeout: 40_000 })
  const t0 = Date.now()
  await page.getByRole('button', { name: '不舒服，先停' }).click()
  await page.getByRole('heading', { name: '先停下來，休息一下' }).waitFor()
  check(Date.now() - t0 < 1500, `one press stops the session at once (${Date.now() - t0} ms to the rest page)`)
  check(await page.getByText(/請聯絡家人或醫療人員/).count() >= 1, 'the rest page says when to get help')
  await page.getByRole('button', { name: '我休息好了' }).click()
  await page.getByRole('heading', { name: '今天先到這裡' }).waitFor()
  check(/2 下/.test((await page.locator('.hm-result').innerText()).replace(/\s+/g, ' ')), 'what was done before stopping is still shown')
  await ctx.close()
}

// ---------------------------------------------------------------- 4. the camera
console.log('· 4. the camera: refused, and present but without the pose model')
if (!process.env.ONLY || process.env.ONLY.split(',').includes('4')) {
  const ctx = await browser.newContext({ viewport: SIZES.tablet, permissions: [] })
  const page = await ctx.newPage()
  watch(page, 'camera')
  await page.addInitScript(seed([]))
  // Refuse the camera the way a person pressing "Block" does.
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) })
  await page.goto(`${base}/home/go/arms`)
  await page.getByRole('button', { name: '沒有，開始' }).click()
  await page.getByRole('alertdialog').waitFor({ timeout: 20_000 })
  const dialog = (await page.getByRole('alertdialog').innerText()).replace(/\s+/g, ' ')
  console.log('    shown:', dialog.slice(0, 120))
  check(/鏡頭|裝置/.test(dialog) && (await page.getByRole('button', { name: '回上一頁' }).count()) === 1, 'a camera that cannot be used is explained, with a way back')
  await audit(page, 'tablet', '鏡頭不能用')
  await page.getByRole('button', { name: '回上一頁' }).click()
  await page.getByRole('heading', { name: '今天想做哪一種' }).waitFor()
  check(true, 'and the way back leads home')

  // The other way out: carry on without the camera. Nothing is watched, so nothing may be judged.
  await page.goto(`${base}/home/go/light`)
  await page.getByRole('button', { name: '沒有，開始' }).click()
  await page.getByRole('alertdialog').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: '不用鏡頭，跟著做' }).click()
  await page.getByRole('heading', { name: '先看示範' }).waitFor({ timeout: 15_000 })
  check(await page.getByText('示範動畫｜沒有用鏡頭，不判斷動作').count() === 1, 'without a camera the stage is the demonstration figure, labelled as such')
  check(await page.locator('video').count() === 0 && await page.locator('.hm-stage canvas').count() === 0, 'and there is no camera picture or skeleton on the page')
  await audit(page, 'tablet', '不用鏡頭：示範')
  await page.locator('.hm-ring').waitFor({ timeout: 40_000 })
  await page.waitForFunction(() => Number(document.querySelector('.hm-ring strong')?.textContent) >= 2, null, { timeout: 40_000 })
  await audit(page, 'tablet', '不用鏡頭：帶著做')
  const side = (await page.locator('.hm-side').innerText()).replace(/\s+/g, ' ')
  check(/跟著做了 2 下/.test(side) && !/到位/.test(side), `the count is said as "followed", never as "reached" (${side.slice(0, 60)})`)
  check(/這一次沒有用鏡頭，我看不到您/.test(side), 'the coach says it cannot see the person')
  // A pause in the middle: the count must not run on while paused.
  await page.getByRole('button', { name: '暫停' }).click()
  await page.getByRole('heading', { name: '已經暫停' }).waitFor()
  await page.waitForTimeout(9000)
  await page.getByRole('button', { name: '繼續' }).click()
  await page.locator('.hm-ring').waitFor({ timeout: 15_000 })
  const after = Number(await page.locator('.hm-ring strong').innerText())
  check(after === 2, `after a nine-second pause the count carries on from where it was (${after})`)
  await page.getByRole('heading', { name: '做完了，辛苦了' }).waitFor({ timeout: 240_000 })
  await page.getByRole('button', { name: '看今天的成果' }).click()
  await page.getByRole('button', { name: '剛剛好' }).click()
  await page.getByRole('heading', { name: '今天的成果' }).waitFor()
  const report = (await page.locator('main').innerText()).replace(/\s+/g, ' ')
  check(/跟著做了 14 下/.test(report) && /這一次沒有用鏡頭/.test(report) && !/姿勢穩|節奏剛好/.test(report), 'the result says 14 were followed, that no camera was used, and shows no quality measures')
  await audit(page, 'tablet', '不用鏡頭：成果')
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('nv.home.history') ?? '[]'))
  check(kept.length === 1 && kept[0].noPicture === true && kept[0].totals.led === 14 && kept[0].totals.reached === 0, 'it is kept as a record of a led session, with nothing marked as reached')
  await page.getByRole('button', { name: '回首頁' }).click()
  await page.getByText('今天做過了').waitFor()
  check(true, 'and today gets its stamp')
  await ctx.close()
}

// ---------------------------------------------------------------- 5. the one-minute demonstration, timed
console.log('· 5. the demonstration, timed from "start" to the result page (stand-in figure)')
if (!process.env.ONLY || process.env.ONLY.split(',').includes('5')) {
  const ctx = await browser.newContext({ viewport: SIZES.desk })
  const page = await ctx.newPage()
  watch(page, 'demo')
  const times = []
  for (const name of ['坐姿雙手側舉', '手摸頭頂', '手摸對側肩']) {
    await page.goto(`${base}/home/demo`)
    await page.getByRole('radio', { name: new RegExp(name) }).click()
    await page.getByRole('radio', { name: /模擬人形/ }).click()
    const t0 = Date.now()
    await page.getByRole('button', { name: '開始', exact: true }).click()
    const marks = {}
    await page.getByRole('heading', { name: '先看示範' }).waitFor({ timeout: 20_000 }); marks.demo = Date.now() - t0
    await page.locator('.hm-ring').waitFor({ timeout: 20_000 }); marks.go = Date.now() - t0
    await page.getByRole('heading', { name: '做完了，辛苦了' }).waitFor({ timeout: 70_000 }); marks.done = Date.now() - t0
    await page.getByRole('heading', { name: '今天的成果' }).waitFor({ timeout: 15_000 }); marks.report = Date.now() - t0
    times.push(marks.report)
    console.log(`    ${name}: demonstration at ${(marks.demo / 1000).toFixed(1)} s, counting from ${(marks.go / 1000).toFixed(1)} s, finished at ${(marks.done / 1000).toFixed(1)} s, result at ${(marks.report / 1000).toFixed(1)} s`)
    check(await page.getByRole('button', { name: '再示範一次' }).count() === 1, `${name}: the result offers "again"`)
  }
  check(Math.max(...times) < 50_000 && Math.min(...times) > 25_000, `start to result takes ${Math.round(Math.min(...times) / 1000)} to ${Math.round(Math.max(...times) / 1000)} s, leaving about ten seconds each for the opening and for reading the result`)
  await page.getByRole('button', { name: '再示範一次' }).click()
  await page.getByRole('heading', { name: '一分鐘體驗' }).waitFor()
  check(true, '"again" goes straight back to the start of the demonstration')
  await ctx.close()
}

const failed = rows.filter((r) => !r.ok)
console.log(`\n${rows.length} pages and states checked at three sizes; ${rows.length - failed.length} with nothing found`)
console.log('smallest text', Math.min(...rows.map((r) => r.minText)), 'px; smallest control', Math.min(...rows.map((r) => r.minControl)), 'px; contrast measured on', rows.reduce((n, r) => n + r.judged, 0), 'pieces of text')
console.log('console errors', errors.length, errors.slice(0, 6))
check(failed.length === 0, 'nothing found on any page checked')
check(errors.length === 0, 'no script errors')
await browser.close()
