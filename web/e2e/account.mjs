// Accounts and passwords, in the browser, against the real API and database.
//
// The manager creates an account; the new person must choose their own password before anything opens;
// the manager resets a forgotten password and the person's open page is signed out. The account this run
// creates is switched off at the end (accounts are never deleted).
//
//   node e2e/account.mjs <password of the demonstration accounts>
import { createRequire } from 'node:module'
import { chromium } from '@playwright/test'

// The browser the tests drive. On a Mac that is the installed Chrome; set CHROME_PATH to use another.
const CHROME = process.env.CHROME_PATH ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

const [password] = process.argv.slice(2)
const base = 'http://127.0.0.1:5173'
const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js')
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })
const errors = []
const check = (ok, what) => { if (!ok) throw new Error(`FAILED: ${what}`); console.log('  ✓', what) }
const watch = (page, name) => {
  // Being told "no" by the server is part of this run; a script error is not.
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e)}`))
  page.on('response', (r) => { if (r.status() >= 500) errors.push(`${name}: ${r.status()} ${r.url()}`) })
}
async function axe(page, name) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) await page.addScriptTag({ path: axePath })
  const found = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }))
  check(found.violations.length === 0, `${name}: nothing found by the accessibility check${found.violations.length ? ' — ' + found.violations.map((v) => v.id).join(', ') : ''}`)
}
async function signIn(page, email, pw) {
  await page.goto(`${base}/login`)
  await page.getByLabel('電子郵件').fill(email)
  await page.getByLabel('密碼').fill(pw)
  await page.getByRole('button', { name: '登入' }).click()
}

const email = `e2e-${Date.now().toString(36)}@demo.novatera.test`
const first = 'first-password-from-manager'
const own = 'a sentence only I would think of'
const second = 'another sentence of my very own'

// Accounts left switched on by an earlier, interrupted run of this script are switched off first.
{
  const token = (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@demo.novatera.test', password }) })).json()).token
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  for (const u of (await (await fetch(`${base}/api/v1/users`, { headers: h })).json()).users) {
    if (u.active && /^e2e-[a-z0-9]+@demo\.novatera\.test$/.test(u.email)) await fetch(`${base}/api/v1/users/${u.id}`, { method: 'PATCH', headers: h, body: JSON.stringify({ active: false }) })
  }
}

console.log('· 1. the manager creates an account')
const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const admin = await adminCtx.newPage()
watch(admin, 'admin')
await signIn(admin, 'admin@demo.novatera.test', password)
await admin.waitForURL(/\/console/)
await admin.getByRole('link', { name: '機構設定' }).click()
await admin.getByRole('radio', { name: '機構與帳號' }).click()
await admin.getByLabel('姓名').fill('測試人員（自動化）')
await admin.getByLabel('電子郵件').fill(email)
await admin.getByLabel('初始密碼').fill(first)
await admin.getByRole('button', { name: '建立帳號' }).click()
const row = admin.getByRole('listitem').filter({ hasText: email })
await row.waitFor()
check(await row.getByText('還沒設定自己的密碼').count() === 1, 'the new account is listed as not having chosen a password yet')

console.log('· 2. the new person must choose their own password first')
const userCtx = await browser.newContext({ viewport: { width: 820, height: 1180 } })
const user = await userCtx.newPage()
watch(user, 'user')
await signIn(user, email, first)
await user.getByRole('heading', { name: '請先設定自己的密碼' }).waitFor()
check(true, 'signing in with the manager\'s password leads only to choosing a password')
await axe(user, 'the password page')
await user.goto(`${base}/staff`)
await user.getByRole('heading', { name: '請先設定自己的密碼' }).waitFor()
check(true, 'opening the staff app by its address comes back to the same page')
const direct = await user.evaluate(async () => (await fetch('/api/v1/today', { headers: { Authorization: `Bearer ${localStorage.getItem('nv.staff')}` } })).status)
check(direct === 403, `asking the server directly is refused (${direct})`)
await user.getByLabel('拿到的密碼').fill(first)
await user.getByLabel('新密碼', { exact: true }).fill('short')
check(await user.getByText(/還差 \d+ 個字元/).count() === 1, 'a short password says how many characters are missing')
await user.getByLabel('新密碼', { exact: true }).fill(own)
await user.getByLabel('再輸入一次新密碼').fill(own + 'x')
check(await user.getByText('兩次輸入的不一樣').count() === 1 && await user.getByRole('button', { name: '設定密碼' }).isDisabled(), 'two different entries cannot be sent')
await user.getByLabel('再輸入一次新密碼').fill(own)
await user.getByLabel('拿到的密碼').fill('not what I was given')
await user.getByRole('button', { name: '設定密碼' }).click()
await user.getByText('目前的密碼不對').waitFor()
check(true, 'a wrong current password is refused, in words')
await user.getByLabel('拿到的密碼').fill(first)
await user.getByRole('button', { name: '設定密碼' }).click()
await user.waitForURL(/\/staff/)
await user.getByRole('link', { name: '變更密碼' }).waitFor()
check(true, 'after choosing a password the staff app opens')
await admin.reload()
await admin.getByRole('radio', { name: '機構與帳號' }).click()
await row.waitFor()
check(await row.getByText('還沒設定自己的密碼').count() === 0, 'the manager\'s list no longer marks the account')

console.log('· 3. changing it again, by choice')
await user.getByRole('link', { name: '變更密碼' }).click()
await user.getByRole('heading', { name: '變更密碼' }).waitFor()
await user.getByRole('link', { name: '不變更，回去' }).click()
await user.waitForURL(/\/staff/)
check(true, 'the page can be left without changing anything')
// A second device signed in with the same account: it is signed out by the change.
const otherCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
const other = await otherCtx.newPage()
watch(other, 'second device')
await signIn(other, email, own)
await other.waitForURL(/\/staff/)
await user.getByRole('link', { name: '變更密碼' }).click()
await user.getByLabel('目前的密碼').fill(own)
await user.getByLabel('新密碼', { exact: true }).fill(second)
await user.getByLabel('再輸入一次新密碼').fill(second)
await user.waitForTimeout(1100) // sign-in times are whole seconds
await user.getByRole('button', { name: '變更密碼' }).click()
await user.waitForURL(/\/staff/)
await other.reload()
await other.getByRole('heading', { name: '工作人員登入' }).waitFor()
check(true, 'the other device is back at the sign-in page')

console.log('· 4. a forgotten password')
await row.getByRole('button', { name: '重設密碼' }).click()
await admin.getByText('目前的密碼會立刻失效').waitFor()
await axe(admin, 'the reset dialog')
await admin.waitForTimeout(1100)
await admin.getByRole('dialog').getByRole('button', { name: '重設密碼' }).click()
const oneTime = (await admin.locator('[data-one-time]').innerText()).trim()
check(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(oneTime), 'a one-time password is shown to the manager')
await admin.getByRole('button', { name: '我已經交給對方' }).click()
check(await admin.locator('[data-one-time]').count() === 0, 'it is gone once the dialog is closed')
await user.reload()
await user.getByRole('heading', { name: '工作人員登入' }).waitFor()
check(true, 'the person\'s open page is signed out')
await signIn(user, email, second)
await user.getByText('帳號或密碼不對').waitFor()
check(true, 'the forgotten password no longer works')
await signIn(user, email, oneTime)
await user.getByRole('heading', { name: '請先設定自己的密碼' }).waitFor()
await user.getByLabel('拿到的密碼').fill(oneTime)
await user.getByLabel('新密碼', { exact: true }).fill(own)
await user.getByLabel('再輸入一次新密碼').fill(own)
await user.getByRole('button', { name: '設定密碼' }).click()
await user.waitForURL(/\/staff/)
check(true, 'the one-time password only led to choosing a new one, and then the app opens')

console.log('· 5. tidy up: the account made by this run is switched off')
await row.getByRole('button', { name: '停用' }).click()
await row.getByText('已停用').waitFor()
await user.reload()
await user.getByRole('heading', { name: '工作人員登入' }).waitFor()
check(true, 'a switched-off account is signed out at its next step')

console.log('errors', errors.length, errors.slice(0, 5))
check(errors.length === 0, 'no script errors and no server errors')
await browser.close()
