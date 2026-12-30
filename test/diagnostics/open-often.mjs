// Opens a book from its page again and again in real Jellyfin Web (isolated test server) and tells what happened
// whenever our reader did not come up.
//   node test/diagnostics/open-often.mjs [times] [admin|reader2] [off]     off: Jellyfin's own reader, to compare
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096', times = +(process.argv[2] ?? 30), who = process.argv[3] ?? 'reader2', off = process.argv[4] === 'off', sleep = ms => new Promise(r => setTimeout(r, ms))
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))[who]
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--mute-audio'] })
const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage(), log = []
const open = new Map() // requests that have not come to an end
page.on('request', r => open.set(r, Date.now())); page.on('requestfinished', r => open.delete(r)); page.on('requestfailed', r => open.delete(r))
const waiting = () => [...open].filter(([, t]) => Date.now() - t > 3000).map(([r, t]) => `${((Date.now() - t) / 1000).toFixed(0)} s ${r.method()} ${r.resourceType()} ${r.url().replace(base, '').replace(/(ApiKey|api_key)=[^&]+/i, '').slice(0, 150)} ${r.headers().range ?? ''}`)
page.on('pageerror', e => log.push('ERROR ' + e.message.slice(0, 160))); page.on('console', m => { if (/GoldReadAlong|error/i.test(m.text() + m.type())) log.push(m.text().slice(0, 160)) })
if (off) await page.addInitScript(() => localStorage.setItem('gold-readalong:disabled', '1'))
await page.addInitScript(() => {
    let f; window.__steps = []
    Object.defineProperty(window, 'GoldReadAlongPlayer', { configurable: true, get: () => f, set(make) { f = async () => { const C = await make(); return class extends C { constructor(d) { super(d); window.__player = this; window.__steps.push('constructed') } canPlayItem(i) { const y = super.canPlayItem(i); window.__steps.push(`asked ${i?.Name}: ${y}`); return y } play(o) { window.__steps.push('play'); return super.play(o) } } } } })
})
await page.goto(`${base}/web/#/login`, { waitUntil: 'domcontentloaded' })
while (!(await page.evaluate(() => !location.hash.includes('login')).catch(() => false))) {
    try {
        if (await page.locator('#txtManualName:visible').count()) { await page.locator('#txtManualName:visible').first().fill(creds.name, { timeout: 3000 }); await page.locator('#txtManualPassword:visible').first().fill(creds.password, { timeout: 3000 }); await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 }); await sleep(2500) }
        else if (await page.locator('.btnManual:visible').count()) await page.locator('.btnManual:visible').first().click({ timeout: 3000 })
    } catch { }
    await sleep(300)
}
const me = await page.evaluate(async () => { const u = await ApiClient.getCurrentUser(), v = (await ApiClient.getUserViews({}, u.Id)).Items.find(x => x.Name === 'Read-Along Library'); return { book: (await ApiClient.getItems(u.Id, { Recursive: true, IncludeItemTypes: 'Book', ParentId: v.Id })).Items.find(x => /Pride/.test(x.Name)).Id, server: ApiClient.serverId() } })
let bad = 0; const took = []
for (let i = 0; i < times; i++) {
    log.length = 0
    if (waiting().length) console.log(`#${i} still waiting:\n   ` + waiting().join('\n   '))
    if (i % 3 === 0) { await page.goto(`${base}/web/#/home`); await page.reload() } else await page.goto(`${base}/web/#/home`)
    await sleep(i % 2 ? 300 : 2000)
    await page.goto(`${base}/web/#/details?id=${me.book}&serverId=${me.server}`)
    const b = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible, .mainDetailButtons .btnResume:not(.hide):visible').first()
    const shown = Date.now(); let there = true
    await b.waitFor({ timeout: 15000 }).catch(() => { there = false })
    if (!there) {
        bad++
        console.log(`#${i} NO BUTTON after ${Date.now() - shown} ms`, JSON.stringify(await page.evaluate(() => ({ hash: location.hash.slice(0, 60), ready: document.readyState, steps: window.__steps.slice(-6), pages: [...document.querySelectorAll('.page')].map(p => p.id + (p.classList.contains('hide') ? ' (hidden)' : '')), title: document.querySelector('.itemName, .nameContainer')?.innerText?.slice(0, 40), open: !!document.getElementById('goldReadAlong'), buttons: document.querySelectorAll('.mainDetailButtons button').length }))), log.slice(-5))
        await page.screenshot({ path: `${DEV}\\logs\\no-button-${i}.png` }); await page.reload(); await sleep(3000); continue
    }
    await b.evaluate(x => x.click()); const t = Date.now(); let up = false
    while (!up && Date.now() - t < 20000) { up = await page.evaluate(() => document.getElementById('goldReadAlong')?.shadowRoot?.querySelector('.loading')?.hidden === true || !!document.getElementById('bookPlayer')); if (!up) await sleep(100) }
    if (up && off) { took.push(Date.now() - t); await sleep(1500); await page.goBack(); await sleep(800) }
    else if (up) { took.push(Date.now() - t); await page.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act=close]').click()); await page.waitForFunction(() => !document.getElementById('goldReadAlong'), null, { timeout: 8000 }).catch(() => log.push('did not close')); await sleep(200) }
    else { bad++; console.log(`#${i} NOT OPEN`, JSON.stringify(await page.evaluate(() => ({ hash: location.hash, steps: window.__steps.slice(-6), stage: document.getElementById('goldReadAlong')?.shadowRoot?.querySelector('.root')?.dataset.stage, stock: !!document.getElementById('bookPlayer'), buttons: [...document.querySelectorAll('.mainDetailButtons button')].filter(b => b.offsetParent).map(b => b.className.slice(0, 60)) }))), log.slice(-6), '\n   ' + waiting().join('\n   ')); break }
}
took.sort((a, b) => a - b); console.log(`${times - bad}/${times} opened; median ${took[took.length >> 1]} ms, slowest ${took.at(-1)} ms`)
await browser.close()
