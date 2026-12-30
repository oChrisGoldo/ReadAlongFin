// Diagnostic: how long the page takes to follow into a new chapter, in real Jellyfin Web on the isolated test server.
//   node test/diagnostics/chapter-turns.mjs "<title>" voice|next|contents [rate] [only this many chapters] [mbit]
//     voice     the narration runs from one chapter into the next
//     next      the button "next chapter" while playing
//     contents  a tap on the chapter in the list of contents while playing
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const [title, how = 'voice', rate = '1', most = '99', mbit = '0'] = process.argv.slice(2), base = 'http://127.0.0.1:18096'
const { reader2 } = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8')), sleep = ms => new Promise(r => setTimeout(r, ms))
const api = async (method, path, body, token) => { const r = await fetch(base + path, { method, headers: { Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="turns", DeviceId="gra-turns", Version="0.8.3"${token ? `, Token="${token}"` : ''}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${path} ${r.status}`); const t = await r.text(); return t && JSON.parse(t) }
const me = await api('POST', '/Users/AuthenticateByName', { Username: reader2.name, Pw: reader2.password }), book = (await api('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${me.User.Id}`, undefined, me.AccessToken)).Items.find(i => i.Path.includes(title))
if (!book) throw new Error(`no such book: ${title}`)
await api('POST', `/DisplayPreferences/goldreadalong-${book.Id}?userId=${me.User.Id}&client=GoldReadAlong`, { Id: `goldreadalong-${book.Id}`, Client: 'GoldReadAlong', CustomPrefs: {} }, me.AccessToken)
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
await ctx.addInitScript(() => { let f; Object.defineProperty(window, 'GoldReadAlongPlayer', { configurable: true, get: () => f, set(make) { f = async () => { const C = await make(); return class extends C { constructor(d) { super(d); window.__player = this } } } } }) })
const page = await ctx.newPage(); page.on('pageerror', e => { if (/gold-?readalong/i.test(e.stack)) console.log('ERROR', e.message) })
await page.goto(`${base}/web/#/login`)
for (const end = Date.now() + 60000; Date.now() < end && !(await page.evaluate(() => !location.hash.includes('login')).catch(() => false));) {
    const m = page.locator('#txtManualName:visible'), b = page.locator('.btnManual:visible')
    if (await m.count()) { await m.first().fill(reader2.name); await page.locator('#txtManualPassword:visible').first().fill(reader2.password); await page.locator('.manualLoginForm button[type=submit]:visible').first().click(); await sleep(2500) } else if (await b.count()) await b.first().click().catch(() => {})
    await sleep(300)
}
await page.goto(`${base}/web/#/details?id=${book.Id}`)
const go = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible, .mainDetailButtons .btnResume:not(.hide):visible').first(); await go.waitFor({ timeout: 30000 }); await sleep(500); await go.tap()
await page.waitForFunction(() => window.__player?._reader && document.getElementById('goldReadAlong')?.shadowRoot.querySelector('.loading')?.hidden, null, { timeout: 60000 })
if (+mbit) { const cdp = await ctx.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: mbit * 125000, uploadThroughput: 250000 }) }
const rows = await page.evaluate(async ({ how, rate, most }) => {
    const r = window.__player._reader, e = r.engine, tl = r.timeline, root = document.getElementById('goldReadAlong').shadowRoot, wait = ms => new Promise(ok => setTimeout(ok, ms)), out = []
    const shown = () => r.view.renderer.getContents()[0], drawn = () => { const c = shown(); return c?.doc?.body && r.view.lastLocation?.range?.startContainer?.ownerDocument === c.doc ? c.index : -1 }
    e.setRate(rate); await e.play()
    const sections = [...tl.sectionRanges.keys()].sort((a, b) => a - b)
    for (let k = 1; k < sections.length && out.length < most; k++) {
        const [, last] = tl.sectionRanges.get(sections[k - 1]), [first] = tl.sectionRanges.get(sections[k])
        let l = last; while (tl.entries[l].audioOnly) l--
        const line = tl.entries[l], next = tl.entries.slice(first).find(x => !x.audioOnly), tr = tl.tracks[line.track].path
        await e.seekTrackTime(tr, Math.max(line.begin, line.end - 3)); if (!e.playing) await e.play()
        for (let i = 0; i < 100 && (drawn() !== sections[k - 1] || e.audio.paused || e.audio.currentTime === 0); i++) await wait(50)
        await wait(400)
        const t0 = performance.now(), at0 = e.position.time; let page = null, sound = null, over = null
        if (how === 'next') root.querySelector('[data-act=nextChapter]').click()
        if (how === 'contents') { const a = [...root.querySelectorAll('.toc-list a')].find(a => r.view.book.resolveHref(a.dataset.href)?.index === sections[k]); if (!a) { out.push({ to: sections[k], page: 'not in the contents' }); continue } a.click() }
        while (performance.now() - t0 < 40000 / rate) {
            const t = e.position?.time ?? 0
            if (how === 'voice' && over === null && t >= line.end) over = performance.now()
            if (page === null && drawn() === sections[k]) page = performance.now()
            if (sound === null && t >= next.begin && !e.audio.paused && e.audio.readyState > 2) sound = performance.now()
            if (page !== null && sound !== null) break
            await wait(20)
        }
        const from = how === 'voice' ? over ?? t0 : t0
        out.push({ to: sections[k], lastLine: line.type.replace('storyteller:', ''), page: page === null ? 'NEVER' : +((page - from) / 1000).toFixed(2), firstLine: sound === null ? 'NEVER' : +((sound - from) / 1000).toFixed(2), started: at0.toFixed(1), pageAfterFirstLine: page && sound ? +((page - sound) / 1000).toFixed(2) : null })
    }
    return out
}, { how, rate: +rate, most: +most })
console.table(rows)
await page.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act=close]').click()); await sleep(800)
await browser.close(); process.exit(0)
