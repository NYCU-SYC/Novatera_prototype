// Screenshots of the home version at three screen sizes, using the labelled stand-in figure for the session screens.
//   node e2e/home-shots.mjs <outDir>
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const out = process.argv[2] ?? '/home/claude/shots/home'
const base = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const errors = []
const SIZES = { desk: { width: 1440, height: 900 }, tablet: { width: 1024, height: 768 }, phone: { width: 390, height: 844 } }
const only = process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(SIZES)

for (const name of only) {
  const ctx = await browser.newContext({ viewport: SIZES[name], deviceScaleFactor: name === 'phone' ? 2 : 1 })
  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text().slice(0, 200)}`) })
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e).slice(0, 200)}`))
  const shot = async (tag) => { await page.waitForTimeout(250); await page.screenshot({ path: `${out}/${name}-${tag}.png` }) }
  await page.goto(`${base}/home`)
  await page.getByRole('heading', { name: '在家坐著，跟著做運動' }).waitFor()
  await shot('01-welcome')
  await page.getByLabel(/要怎麼稱呼您/).fill('阿嬤')
  await page.getByRole('button', { name: '下一步' }).click()
  await page.getByRole('button', { name: '下一步' }).click()
  await shot('02-safety')
  await page.getByRole('button', { name: '我知道了' }).click()
  await page.getByRole('heading', { name: /阿嬤/ }).waitFor()
  await shot('03-today')
  await page.getByRole('button', { name: /開始肩膀與手臂/ }).click()
  await page.getByRole('heading', { name: /現在有沒有頭暈/ }).waitFor()
  await shot('04-before')
  // the one-minute demonstration with the stand-in figure
  await page.goto(`${base}/home/demo`)
  await page.getByRole('radio', { name: /模擬人形/ }).click()
  await shot('05-demo-pick')
  const t0 = Date.now()
  await page.getByRole('button', { name: '開始', exact: true }).click()
  const view = () => page.evaluate(() => document.querySelector('.hm-session') ? (document.querySelector('.hm-stage-msg')?.textContent ?? '') + '|' + (document.querySelector('.hm-ring strong')?.textContent ?? '') : 'gone')
  await page.locator('.hm-session').waitFor()
  await shot('06-setup')
  await page.getByRole('heading', { name: '先看示範' }).waitFor({ timeout: 15000 })
  await page.waitForTimeout(1500)
  await shot('07-intro')
  await page.locator('.hm-ring').waitFor({ timeout: 20000 })
  await page.waitForFunction(() => Number(document.querySelector('.hm-ring strong')?.textContent) >= 2, null, { timeout: 40000 })
  await page.waitForTimeout(1400)
  await shot('08-training')
  await page.getByRole('heading', { name: '做完了，辛苦了' }).waitFor({ timeout: 60000 })
  await page.waitForTimeout(700)
  await shot('09-celebrate')
  await page.getByRole('heading', { name: '今天的成果' }).waitFor({ timeout: 15000 })
  const seconds = Math.round((Date.now() - t0) / 1000)
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${out}/${name}-10-report.png`, fullPage: true })
  console.log(name, 'demo from start to report:', seconds, 's; last view', await view())
  await page.goto(`${base}/home/settings`)
  await page.getByRole('heading', { name: '設定' }).waitFor()
  await page.screenshot({ path: `${out}/${name}-11-settings.png`, fullPage: true })
  await ctx.close()
}
console.log('console errors', errors.length, errors.slice(0, 6))
await browser.close()
