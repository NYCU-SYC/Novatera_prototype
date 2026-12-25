// The coach, end to end: staff open it on a free station, tap a question for the person, and close it.
//   node e2e/coach.mjs <outDir> <password>     (needs scripts/dev.sh running)
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const [out = '/home/claude/shots/full', password] = process.argv.slice(2)
const base = 'http://127.0.0.1:5173'
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const errors = []
const login = async (email) => (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()).token
const adminToken = await login('admin@demo.novatera.test')
const call = async (path, method = 'GET') => (await fetch(`${base}/api/v1${path}`, { method, headers: { Authorization: `Bearer ${adminToken}` } })).json()
const st = (await call('/stations')).stations.find((x) => x.name === '2 號站')
const pairCode = (await call(`/stations/${st.id}/pair-code`, 'POST')).pairCode

const station = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage()
station.on('console', (m) => { if (m.type() === 'error') errors.push('station: ' + m.text()) })
await station.goto(`${base}/dev/station-live?answers=0`)
await station.getByLabel('配對碼').fill(pairCode)
await station.getByRole('button', { name: '配對' }).click()
await station.getByText('請等工作人員').waitFor()

const staff = await (await browser.newContext({ viewport: { width: 1180, height: 820 } })).newPage()
staff.on('console', (m) => { if (m.type() === 'error') errors.push('staff: ' + m.text()) })
await staff.goto(`${base}/login`)
await staff.getByLabel('電子郵件').fill('staff@demo.novatera.test')
await staff.getByLabel('密碼').fill(password)
await staff.getByRole('button', { name: '登入' }).click()
await staff.getByRole('button', { name: /陳奶奶/ }).first().click()
await staff.getByRole('radio', { name: /2 號站/ }).check()
await staff.getByRole('button', { name: '在訓練站開啟教練問答' }).click()
await staff.getByText('正在和教練說話').waitFor()
await station.getByText('想問哪一個，請舉手').waitFor({ timeout: 15_000 })
await station.screenshot({ path: `${out}/station-11-coach.png` })
await staff.getByRole('button', { name: '這星期做了幾次' }).click()
await station.getByText(/這星期做了 \d+ 次|這星期還沒有做/).waitFor({ timeout: 15_000 })
const answer = await station.locator('.st-command').first().innerText()
await station.screenshot({ path: `${out}/station-11-coach-answer.png` })
await staff.screenshot({ path: `${out}/staff-coach-dialog.png` })
await staff.getByRole('button', { name: '結束對話' }).click()
await station.getByText('請等工作人員').waitFor({ timeout: 15_000 })
console.log('coach answered:', answer.replace(/\n/g, ' '))
console.log('console errors', errors.length, errors.slice(0, 5))
await browser.close()
