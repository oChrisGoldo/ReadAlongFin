// Diagnostic: which playback reports Jellyfin Web sends for the read-along player (test instance only).
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096'
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="dbg", DeviceId="gra-dbg", Version="0.1.0"${t ? `, Token="${t}"` : ''}`
const login = await (await fetch(`${base}/Users/AuthenticateByName`, { method: 'POST', headers: { Authorization: auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: creds.admin.name, Pw: creds.admin.password }) })).json()
const items = (await (await fetch(`${base}/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${login.User.Id}`, { headers: { Authorization: auth(login.AccessToken) } })).json()).Items
const book = items.find(i => /Velveteen Rabbit \(readaloud\)/.test(i.Path))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage()
page.on('request', r => { if (/\/Sessions\/Playing/.test(r.url())) { let b = {}; try { b = JSON.parse(r.postData() || '{}') } catch { } console.log('REPORT', r.url().replace(base, '').split('?')[0], JSON.stringify({ PositionTicks: b.PositionTicks, EventName: b.EventName, ItemId: b.ItemId?.slice(0, 8), IsPaused: b.IsPaused })) } })
page.on('console', m => { if (/GoldReadAlong|error/i.test(m.text())) console.log('console', m.type(), m.text().slice(0, 160)) })
await page.goto(`${base}/web/#/login`)
for (let i = 0; i < 100 && await page.evaluate(() => location.hash.includes('login')); i++) {
    try {
        const n = page.locator('#txtManualName:visible')
        if (await n.count()) { await n.first().fill(creds.admin.name); await page.locator('#txtManualPassword:visible').first().fill(creds.admin.password); await page.locator('.manualLoginForm button[type=submit]:visible').first().click(); await sleep(3000); continue }
        const b = page.locator('.btnManual:visible'); if (await b.count()) await b.first().click()
    } catch { }
    await sleep(300)
}
if (process.argv.includes('--stock')) {
    // baseline: the stock epub.js reader, our player switched off for this browser only
    await page.evaluate(() => localStorage.setItem('gold-readalong:disabled', '1'))
    await page.goto(`${base}/web/#/details?id=${book.Id}`)
    const b = page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first()
    await b.waitFor({ timeout: 30000 }); await b.click()
    await page.waitForSelector('#bookPlayer', { timeout: 30000 }); await sleep(6000)
    for (let i = 0; i < 6; i++) { await page.keyboard.press('ArrowRight'); await sleep(1200) }
    await sleep(3000)
    await page.keyboard.press('Escape'); await sleep(1500)
    await page.goBack().catch(() => { }); await sleep(4000)
    console.log('stock reader gone', await page.evaluate(() => !document.getElementById('bookPlayer')))
    const ud = await (await fetch(`${base}/UserItems/${book.Id}/UserData?userId=${login.User.Id}`, { headers: { Authorization: auth(login.AccessToken) } })).json()
    console.log('UserData', JSON.stringify({ Played: ud.Played, PlaybackPositionTicks: ud.PlaybackPositionTicks }))
    await browser.close(); process.exit(0)
}
await page.goto(`${base}/web/#/details?id=${book.Id}`)
const btn = page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first()
await btn.waitFor({ timeout: 30000 }); await btn.click()
await page.waitForFunction(() => document.getElementById('goldReadAlong')?.shadowRoot?.querySelector('.loading')?.hidden === true, null, { timeout: 60000 })
console.log('opened')
const sr = () => document.getElementById('goldReadAlong').shadowRoot
await page.evaluate(sr => { const v = eval(`(${sr})`)().querySelector('foliate-view'); return v.goToFraction(0.5) }, sr.toString())
await sleep(5000)
console.log('player state', JSON.stringify(await page.evaluate(() => { const v = document.getElementById('goldReadAlong').shadowRoot.querySelector('foliate-view'); return { fraction: v.lastLocation?.fraction } })))
await page.evaluate(sr => eval(`(${sr})`)().querySelector('[data-act=close]')?.click(), sr.toString())
await sleep(4000)
console.log('host gone', await page.evaluate(() => !document.getElementById('goldReadAlong')))
const ud = await (await fetch(`${base}/UserItems/${book.Id}/UserData?userId=${login.User.Id}`, { headers: { Authorization: auth(login.AccessToken) } })).json()
console.log('UserData', JSON.stringify({ Played: ud.Played, PlaybackPositionTicks: ud.PlaybackPositionTicks, PlayedPercentage: ud.PlayedPercentage }))
await browser.close()
