// Diagnostic: does an author's list show its books when you come from the library page? Test instance.
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096'
const c = JSON.parse(readFileSync(DEV + '\\jellyfin-test\\test-credentials.json', 'utf8')).admin
const sleep = ms => new Promise(r => setTimeout(r, ms))
const b = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--mute-audio'] })
const p = await (await b.newContext({ viewport: { width: 1366, height: 900 } })).newPage()
const log = []; p.on('console', m => /error|warn/.test(m.type()) && log.push(`${m.type()}: ${m.text().slice(0, 300)}`)); p.on('pageerror', e => log.push('PAGEERROR ' + (e.stack || e.message || JSON.stringify(e)).slice(0, 400)))
await p.goto(base + '/web/#/login')
for (let i = 0; i < 100 && await p.evaluate(() => location.hash.includes('login')).catch(() => true); i++) {
    try { if (await p.locator('#txtManualName:visible').count()) { await p.locator('#txtManualName:visible').first().fill(c.name, { timeout: 2000 }); await p.locator('#txtManualPassword:visible').first().fill(c.password, { timeout: 2000 }); await p.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 2000 }); await sleep(3000) } else if (await p.locator('.btnManual:visible').count()) await p.locator('.btnManual:visible').first().click({ timeout: 2000 }) } catch { }
    await sleep(300)
}
const me = await p.evaluate(async () => { const u = await ApiClient.getCurrentUser(); const v = (await ApiClient.getUserViews({}, u.Id)).Items.find(x => x.Name === 'Read-Along Library'); return { view: v.Id } })
const state = () => p.evaluate(() => ({
    hash: location.hash.slice(0, 60), cards: document.querySelectorAll('.card').length, visible: [...document.querySelectorAll('.card')].filter(x => x.offsetParent).length,
    pages: [...document.querySelectorAll('.page')].map(x => `${x.id || x.className.slice(0, 30)}${x.classList.contains('hide') ? ' (hide)' : ''} ${Math.round(x.getBoundingClientRect().width)}x${Math.round(x.getBoundingClientRect().height)} cards ${x.querySelectorAll('.card').length} display ${getComputedStyle(x).display} opacity ${getComputedStyle(x).opacity}`),
    body: document.body.className.slice(0, 200), html: document.documentElement.className.slice(0, 200) }))
// the way a person goes: home, sidebar, library, author; several rounds, because it only goes wrong sometimes
const rail = async (title, choice) => { await p.locator(`#gold-tv-rail button[title="${title}"]`).click(); const c = p.locator('.gtv-panel .gtv-choice', { hasText: choice }).first(); await c.waitFor({ timeout: 8000 }); await c.click() }
let blank = 0
for (let n = 1; n <= 8; n++) {
    if (n % 2) { await p.goto(base + '/web/#/home'); await sleep(2500) }
    await rail(n % 4 < 2 ? 'Books' : 'Settings', 'Read-Along Library'); await sleep(2500); log.length = 0
    await p.locator('.card:visible').first().locator('a.cardImageContainer, a.cardContent, .cardText a, a, button').first().evaluate(x => x.click()); await sleep(5000)
    const s = await state(); console.log(`round ${n}: ${s.hash.slice(0, 20)} cards ${s.cards}, visible ${s.visible}`)
    if (!s.visible) { blank++; console.log(JSON.stringify(s, null, 1)); console.log(log.slice(0, 12).join('\n')); await p.screenshot({ path: `${DEV}\\logs\\shots-jellyfin\\author-blank.png` }) }
}
console.log(blank ? `${blank} of 8 blank` : 'never blank')
await b.close()