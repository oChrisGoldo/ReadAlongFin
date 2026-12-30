// Every way a person can start a book in Jellyfin Web has to end in the read-along reader, not only the
// button on the book's own page. ISOLATED test instance.
//   node test/e2e/ways-in.mjs
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096'
const creds = JSON.parse(readFileSync(DEV + '\\jellyfin-test\\test-credentials.json', 'utf8'))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
async function login(who) {
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage()
    page.__log = []; page.on('console', m => page.__log.push(m.text()))
    await page.goto(base + '/web/#/login')
    for (let i = 0; i < 120 && await page.evaluate(() => location.hash.includes('login')).catch(() => true); i++) {
        try {
            if (await page.locator('#txtManualName:visible').count()) {
                await page.locator('#txtManualName:visible').first().fill(creds[who].name, { timeout: 2000 }); await page.locator('#txtManualPassword:visible').first().fill(creds[who].password, { timeout: 2000 })
                await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 2000 }); await sleep(3000)
            } else if (await page.locator('.btnManual:visible').count()) await page.locator('.btnManual:visible').first().click({ timeout: 2000 })
        } catch { }
        await sleep(300)
    }
    return page
}
/** What opened after `start`, and which item our player was asked about. */
async function outcome(page, name, start) {
    await page.evaluate(() => { // watch what Jellyfin hands to our player
        window.__asked = []
        const pm = window.__gra_seen
        return pm
    })
    let how
    try { how = await start() } catch (e) { how = 'could not start: ' + String(e.message).split('\n')[0].slice(0, 120) }
    let r = null
    for (let i = 0; i < 60; i++) {
        r = await page.evaluate(() => { const h = document.getElementById('goldReadAlong'); return { ours: h?.shadowRoot?.querySelector('.loading')?.hidden === true, controls: h ? !h.shadowRoot?.querySelector('footer')?.hidden : false, stock: !!document.getElementById('bookPlayer') } })
        if (r.ours || r.stock) break
        await sleep(300)
    }
    const ok = r.ours && r.controls && !r.stock; if (!ok) failed++
    console.log(`${ok ? 'ok   -' : 'FAIL -'} ${name}: ${r.ours ? 'read-along reader' + (r.controls ? ' with controls' : ' WITHOUT controls') : r.stock ? "Jellyfin's standard reader" : 'nothing opened'}${typeof how === 'string' ? ' (' + how + ')' : ''}`)
    await page.reload(); await sleep(2500)
}
for (const who of ['admin', 'reader2']) {
    const page = await login(who)
    const me = await page.evaluate(async () => { const u = await ApiClient.getCurrentUser(); const v = (await ApiClient.getUserViews({}, u.Id)).Items.find(x => x.Name === 'Read-Along Library'); const b = (await ApiClient.getItems(u.Id, { Recursive: true, IncludeItemTypes: 'Book', ParentId: v?.Id })).Items.find(x => /Pride/.test(x.Name)); return { view: v?.Id, book: b?.Id, parent: b && (await ApiClient.getItem(u.Id, b.Id)).ParentId, server: ApiClient.serverId() } })
    if (!me.book) { console.log(who, 'has no book library'); continue }
    const go = async hash => { await page.goto(base + '/web/' + hash); await sleep(3500) }
    const overlay = async () => { // the play icon that appears on a cover
        const card = page.locator(`.card[data-id="${me.book}"]:visible, .card:visible:has(a[href*="${me.book}"])`).first()
        await card.waitFor({ timeout: 10000 }); await card.hover(); await sleep(400)
        const b = card.locator('button[data-action="play"], button[data-action="resume"], .cardOverlayFab-primary, button:has-text("play_arrow"), button[title="Play"], button[aria-label="Play"]').first()
        await b.evaluate(x => x.click())
    }
    await go(`#/details?id=${me.book}&serverId=${me.server}`)
    await outcome(page, `${who}: button on the book page`, async () => page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first().evaluate(b => b.click()))
    await go(`#/list?parentId=${me.parent}&serverId=${me.server}`)
    await outcome(page, `${who}: play icon on the cover, author's list`, overlay)
    // "Play All" is left out: Jellyfin Web asks the server for audio and video only, so it does nothing for books, with or without us
    await go('#/home'); await sleep(3000)
    await outcome(page, `${who}: play icon on the cover, home page`, overlay)
    await go(`#/list?type=Book&parentId=${me.view}&serverId=${me.server}`)
    await outcome(page, `${who}: play icon on the cover, all books`, overlay)
    await page.context().close()
}
await browser.close()
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0)
