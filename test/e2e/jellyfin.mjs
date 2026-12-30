// End-to-end test inside the REAL Jellyfin Web 12.4 client, served by the isolated test
// instance (tools/jellyfin-test.ps1) with the File Transformation injection active.
// Proves: extension point, player selection, lazy bundle load, real auth/Range download,
// playback, server-side per-user progress (DisplayPreferences + UserData), cross-device
// resume, user isolation, back-button handling, and that other media types are untouched.
//
//   node test/e2e/jellyfin.mjs [--base http://127.0.0.1:18096] [--shots dir]
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const base = arg('base', 'http://127.0.0.1:18096')
if (!/^http:\/\/127\.0\.0\.1:18\d\d\d$/.test(base)) throw new Error('only the local test instance may be used')
const creds = JSON.parse(readFileSync(arg('creds', `${DEV}\\jellyfin-test\\test-credentials.json`), 'utf8'))
const shots = arg('shots', `${DEV}\\logs\\shots-jellyfin`)
mkdirSync(shots, { recursive: true })
const BOOK = arg('book', 'The Happy Prince and Other Tales (readaloud)')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    try { const n = await fn(); results.push({ name, ok: true, n }); console.log(`ok   - ${name}${n ? `  (${n})` : ''}`) }
    catch (e) { results.push({ name, ok: false, e: String(e?.stack ?? e) }); console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n').slice(0, 6).join('\n       ')}`) }
}
const assert = (c, m) => { if (!c) throw new Error(m) }

const auth = t => `MediaBrowser Client="ReadAlongFinTest", Device="e2e", DeviceId="gra-e2e", Version="0.1.0"${t ? `, Token="${t}"` : ''}`
const api = async (method, path, token, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: auth(token), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (!r.ok) throw new Error(`${method} ${path} ${r.status}`)
    const t = await r.text(); return t ? JSON.parse(t) : null
}
const loginApi = async who => api('POST', '/Users/AuthenticateByName', null, { Username: creds[who].name, Pw: creds[who].password })

const browser = await chromium.launch({
    executablePath: arg('browser', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'),
    headless: !process.argv.includes('--headed'), args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})

async function webLogin(who, { viewport = { width: 1366, height: 900 }, mobile = false } = {}) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile })
    const page = await ctx.newPage()
    page.__log = []
    page.on('console', m => page.__log.push(`${m.type()}: ${m.text()}`))
    page.on('pageerror', e => page.__log.push(`pageerror: ${e.message} ${(e.stack ?? '').split('\n').slice(1, 5).join(' < ')}`))
    await page.goto(`${base}/web/#/login`)
    // Jellyfin re-renders the login view while it connects and keeps earlier views in the DOM,
    // so poll for whichever visible control is there instead of assuming one state
    const loggedIn = () => page.evaluate(() => !location.hash.includes('login')).catch(() => false)
    const deadline = Date.now() + 60000
    while (!(await loggedIn())) {
        if (Date.now() > deadline) {
            await page.screenshot({ path: `${shots}/login-failed-${who}.png` }).catch(() => {})
            throw new Error(`web login as ${who} did not complete`)
        }
        try {
            const manual = page.locator('#txtManualName:visible')
            if (await manual.count()) {
                await manual.first().fill(creds[who].name, { timeout: 3000 })
                await page.locator('#txtManualPassword:visible').first().fill(creds[who].password, { timeout: 3000 })
                await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 })
                await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: 10000 }).catch(() => {})
                continue
            }
            const btn = page.locator('.btnManual:visible')
            if (await btn.count()) await btn.first().click({ timeout: 3000 })
        } catch { /* the view changed under us; look again */ }
        await new Promise(r => setTimeout(r, 300))
    }
    return { ctx, page }
}

async function openBook(page, itemId) {
    await page.goto(`${base}/web/#/details?id=${itemId}`)
    const btn = page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first()
    await btn.waitFor({ timeout: 30000 })
    const before = await page.evaluate(() => ({ bundleLoaded: !!window.ReadAlongFin?.openReader, stub: typeof window.ReadAlongFinPlayer }))
    await btn.click()
    await page.waitForFunction(() => document.getElementById('readAlongFin')?.shadowRoot?.querySelector('.loading')?.hidden === true, null, { timeout: 60000 })
    return before
}
const reader = page => page.evaluate(() => {
    const host = document.getElementById('readAlongFin')
    const sr = host?.shadowRoot
    const a = sr?.querySelector('audio')
    const fv = sr?.querySelector('foliate-view')
    const doc = fv?.renderer?.getContents?.()[0]?.doc
    return { open: !!host, stockReader: !!document.getElementById('bookPlayer'), title: sr?.querySelector('.title')?.textContent,
        chapter: sr?.querySelector('.chapter')?.textContent, audioTime: a ? a.currentTime + (+a.dataset.start || 0) : null, // second of the whole file, not of the part paused: a?.paused ?? null,
        active: doc?.querySelector('.gra-active')?.id ?? null, elapsed: sr?.querySelector('.elapsed')?.textContent }
})
const click = (page, act) => page.evaluate(a => document.getElementById('readAlongFin').shadowRoot.querySelector(`[data-act=${a}]`).click(), act)

const admin = await loginApi('admin')
const reader2 = await loginApi('reader2')
const items = (await api('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${admin.User.Id}`, admin.AccessToken)).Items
const book = items.find(i => i.Path?.endsWith(`${BOOK}.epub`)) // names come from OPF metadata after the scan
assert(book, `book ${BOOK} not indexed`)
let saved

await test('index.html and config.json are transformed in memory (no files changed)', async () => {
    const html = await (await fetch(`${base}/web/index.html`)).text()
    const cfg = await (await fetch(`${base}/web/config.json`)).json()
    assert(html.includes('id="readalongfin-player"'), 'player stub missing from index.html')
    assert(cfg.plugins.indexOf('ReadAlongFinPlayer') >= 0 && cfg.plugins.indexOf('ReadAlongFinPlayer') < cfg.plugins.indexOf('bookPlayer/plugin'), 'plugin not registered before bookPlayer')
    const disk = readFileSync(`${DEV}\\jellyfin-test\\web\\config.json`, 'utf8')
    assert(!disk.includes('ReadAlongFin'), 'config.json on disk was modified')
    return `plugins: ${cfg.plugins.slice(5, 8).join(', ')}â€¦`
})

await test('Read button opens the ReadAlongFin reader (not the stock reader), bundle loaded lazily', async () => {
    const { ctx, page } = await webLogin('admin')
    const before = await openBook(page, book.Id)
    const r = await reader(page)
    await page.screenshot({ path: join(shots, 'jellyfin-reader-open.png') })
    await ctx.close()
    assert(before.stub === 'function' && before.bundleLoaded === false, `before click: ${JSON.stringify(before)}`)
    assert(r.open && !r.stockReader, JSON.stringify(r))
    return `title "${r.title}", stock reader not used, bundle fetched on first Read`
})

await test('narration plays with sync highlight inside Jellyfin; progress saved to the server per user', async () => {
    const { ctx, page } = await webLogin('admin')
    await openBook(page, book.Id)
    await click(page, 'play')
    await page.waitForFunction(() => { const a = document.getElementById('readAlongFin').shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 1 }, null, { timeout: 30000 })
    // skip ahead to the story itself so the screenshot shows real narration
    await page.evaluate(() => { const i = document.getElementById('readAlongFin').shadowRoot.querySelector('.scrub input'); i.value = '120'; i.dispatchEvent(new Event('change')) })
    await sleep(4000)
    const r1 = await reader(page)
    await page.screenshot({ path: join(shots, 'jellyfin-reader-playing.png') })
    await click(page, 'play') // pause
    await sleep(800)
    const r2 = await reader(page)
    await click(page, 'close')
    await page.waitForFunction(() => !document.getElementById('readAlongFin'), null, { timeout: 15000 })
    await sleep(2500) // playbackManager reports the stop
    const logs = page.__log.filter(l => /error|ReadAlongFin/i.test(l)).slice(0, 8)
    await ctx.close()
    const prefs = await api('GET', `/DisplayPreferences/readalongfin-${book.Id}?userId=${admin.User.Id}&client=ReadAlongFin`, admin.AccessToken)
    saved = JSON.parse(prefs.CustomPrefs.position)
    const ud = await api('GET', `/UserItems/${book.Id}/UserData?userId=${admin.User.Id}`, admin.AccessToken).catch(() => null)
    assert(r1.active && !r1.paused, `not playing/highlighting: ${JSON.stringify(r1)} ${logs.join(' | ')}`)
    assert(saved?.narration?.time > 1, `no narration position stored: ${prefs.CustomPrefs.position}`)
    assert(Math.abs(saved.narration.time - r2.audioTime) < 1, `stored ${saved.narration.time} vs paused at ${r2.audioTime}`)
    // Jellyfin's own resume data (book card progress, Continue Reading) uses the stock reader's
    // convention: PositionTicks = fraction of the book x 1e7 against a 1 s runtime
    assert(ud && ud.PlaybackPositionTicks > 0, `Jellyfin UserData has no reading position: ${JSON.stringify(ud)}`)
    assert(Math.abs(ud.PlaybackPositionTicks / 1e7 - saved.fraction) < 0.02, `UserData ${ud.PlaybackPositionTicks} vs reader fraction ${saved.fraction}`)
    assert(ud.Played === false, 'book was marked played after reading part of it')
    return `highlight ${r1.active}; stored ${saved.narration.track.split('/').pop()} @ ${saved.narration.time.toFixed(1)}s; Jellyfin UserData ${(ud.PlaybackPositionTicks / 1e5).toFixed(1)}% (reader ${(saved.fraction * 100).toFixed(1)}%)`
})

await test('same user on another device resumes the same sentence; another user does not', async () => {
    const a = await webLogin('admin', { viewport: { width: 390, height: 844 }, mobile: true })
    await openBook(a.page, book.Id)
    await sleep(1500)
    const pos = await a.page.evaluate(() => {
        const r = document.getElementById('readAlongFin').shadowRoot
        return r.querySelector('.elapsed').textContent
    })
    const resumed = await a.page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('foliate-view').renderer.getContents()[0].doc.querySelector('.gra-active')?.id ?? null)
    await a.page.screenshot({ path: join(shots, 'jellyfin-reader-mobile-resumed.png') })
    await a.ctx.close()
    const two = await loginApi('reader2'); await api('DELETE', `/UserPlayedItems/${book.Id}?userId=${two.User.Id}`, two.AccessToken) // Jellyfin's own place, from an earlier round
    const b = await webLogin('reader2')
    await openBook(b.page, book.Id)
    await sleep(1500)
    const other = await b.page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('.elapsed').textContent)
    await b.ctx.close()
    const expect = saved.narration.entry.split('#')[1]
    assert(resumed === expect, `resumed ${resumed}, expected ${expect}`)
    assert(other === '0:00', `second user got a position: ${other}`)
    return `admin resumed at ${pos} on ${resumed}; reader2 starts at ${other}`
})

await test('browser Back closes the reader and stays on the book page', async () => {
    const { ctx, page } = await webLogin('admin')
    await openBook(page, book.Id)
    const url = page.url()
    await page.goBack()
    await page.waitForFunction(() => !document.getElementById('readAlongFin'), null, { timeout: 15000 })
    await sleep(800)
    const after = page.url()
    await ctx.close()
    assert(after.includes('details'), `navigated to ${after}`)
    return `closed; still on ${after.split('#')[1]}`
})

await test('plain EPUB opens in the same reader without narration controls', async () => {
    const plain = items.find(i => /plain/.test(i.Path ?? ''))
    const { ctx, page } = await webLogin('admin')
    await openBook(page, plain.Id)
    const footerHidden = await page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('footer').hidden)
    await page.screenshot({ path: join(shots, 'jellyfin-reader-plain.png') })
    await ctx.close()
    assert(footerHidden, 'narration controls shown for a book without overlays')
    return `${plain.Name} (${plain.Path.split('\\').pop()})`
})

// ---------- slim read-alongs: narration streamed from the original audiobook file ----------
/** Count the bytes the page really receives for narration. */
async function meter(page) {
    const cdp = await page.context().newCDPSession(page), urls = new Map(), m = { bytes: 0, requests: 0 }
    await cdp.send('Network.enable')
    cdp.on('Network.requestWillBeSent', e => { if (/ReadAlongFin\/Items\/.*\/Audio/.test(e.request.url)) { urls.set(e.requestId, 1); m.requests++ } })
    cdp.on('Network.dataReceived', e => { if (urls.has(e.requestId)) m.bytes += e.encodedDataLength || e.dataLength })
    return m
}
const act = (page, fn, a) => page.evaluate(`(${fn})(document.getElementById('readAlongFin').shadowRoot, ${JSON.stringify(a ?? null)})`)
const playing = (page, ms = 20000) => page.waitForFunction(() => { const a = document.getElementById('readAlongFin')?.shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 0 && a.readyState > 2 }, null, { timeout: ms })
const fileOf = re => items.find(i => re.test(i.Path ?? ''))
const slim = fileOf(/The Happy Prince M4B\.epub$/), long = fileOf(/twelve-hours\.epub$/)

if (slim) await test('slim read-along: plays from the original M4B in pieces, highlight follows', async () => {
    const { ctx, page } = await webLogin('reader2')
    await openBook(page, slim.Id)
    const m = await meter(page)
    await act(page, (r) => { const s = r.querySelector('.scrub input'); s.value = '500'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')) })
    await click(page, 'play') // at once, while the chapter is still loading
    await playing(page)
    await sleep(4000)
    const r = await reader(page)
    const src = await act(page, r => r.querySelector('audio').currentSrc.replace(/ApiKey=[^&]+/, 'ApiKey=â€¦'))
    await click(page, 'play')
    await ctx.close()
    assert(/ReadAlongFin\/Items\/.*\/Audio\?/.test(src) && !src.startsWith('blob:'), `source ${src}`)
    assert(r.active && r.audioTime > 3000, JSON.stringify(r))
    assert(m.bytes < 25e6, `fetched ${(m.bytes / 1e6).toFixed(1)} MB`)
    return `at ${r.elapsed}, sentence ${r.active}; ${(m.bytes / 1e6).toFixed(1)} of 114 MB fetched in ${m.requests} requests`
})

if (long) await test('12-hour, 700 MB audiobook file: starts quickly in the tenth hour', async () => {
    const { ctx, page } = await webLogin('reader2')
    await openBook(page, long.Id)
    const m = await meter(page)
    const t0 = Date.now()
    await click(page, 'play')
    await playing(page, 30000)
    const wait = Date.now() - t0
    await act(page, r => { const el = r.querySelector('foliate-view').renderer.getContents()[0].doc.getElementById('pg-header-s300'); el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
    await sleep(3000)
    const r = await reader(page)
    const heap = await page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6))
    await ctx.close()
    assert(r.audioTime > 9 * 3600 && r.active, JSON.stringify(r))
    assert(m.bytes < 60e6, `fetched ${(m.bytes / 1e6).toFixed(1)} MB`)
    return `sound after ${(wait / 1000).toFixed(1)} s at ${(r.audioTime / 3600).toFixed(2)} h; ${(m.bytes / 1e6).toFixed(1)} MB fetched, page memory ${heap} MB`
})

// A whole novel made by the workflow and published to the watched library, on a phone-sized screen
const novel = fileOf(/library.*Pride and Prejudice\.epub$/)
if (novel) await test('a full novel from the workflow: opens fast, sentence and voice agree all through the book', async () => {
    const zip = await import('@zip.js/zip.js'); zip.configure({ useWebWorkers: false })
    const { openAsBlob } = await import('node:fs')
    const clips = new Map()
    for (const e of await new zip.ZipReader(new zip.BlobReader(await openAsBlob(novel.Path))).getEntries()) if (/\.smil$/.test(e.filename))
        for (const m of (await e.getData(new zip.TextWriter())).matchAll(/<text src="[^"#]*#([^"]+)"[\s\S]*?clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)) clips.set(m[1], [...clips.get(m[1]) ?? [], [+m[2], +m[3]]]) // a sentence can have several clips (sound before or after it)
    const { ctx, page } = await webLogin('reader2', { viewport: { width: 390, height: 844 }, mobile: true })
    const t0 = Date.now()
    await openBook(page, novel.Id)
    const open = Date.now() - t0
    const seen = [], waits = []
    for (const at of [40, 330, 610, 980]) {
        await act(page, (r, v) => { const s = r.querySelector('.scrub input'); s.value = String(v); s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')) }, at)
        const t = Date.now()
        if (seen.length === 0) await click(page, 'play')
        await sleep(400)
        await playing(page, 30000)
        waits.push(Date.now() - t)
        for (let i = 0; i < 5; i++) {
            await sleep(1500)
            const x = await reader(page)
            const visible = await act(page, r => { const v = r.querySelector('foliate-view'), el = v.renderer.getContents()[0].doc.querySelector('.gra-active'); if (!el) return null
                const b = el.getBoundingClientRect(), f = el.ownerDocument.defaultView.frameElement.getBoundingClientRect(); return [...el.getClientRects()].some(q => f.left + q.right > 0 && f.left + q.left < innerWidth) })
            seen.push({ at, t: x.audioTime, id: x.active, clip: clips.get(x.active), visible })
        }
    }
    await page.screenshot({ path: join(shots, 'novel-phone.png') })
    await click(page, 'close'); await sleep(1500)
    // Jellyfin's home page throws one of its own when it is left quickly; only errors that do not start in its files count
    const errors = page.__log.filter(l => /^pageerror/.test(l) && !/^pageerror: .*? {2,}at [^<]*\/web\/[\w.-]+\.(?:chunk|bundle)\.js/.test(l))
    await ctx.close()
    const bad = seen.filter(x => !x.clip?.some(c => x.t >= c[0] - 0.35 && x.t <= c[1] + 0.6) || !x.visible)
    assert(!bad.length, `${bad.length} of ${seen.length} samples off: ${JSON.stringify(bad.slice(0, 3))}`)
    assert(!errors.length, errors.join(' | '))
    return `opened in ${(open / 1000).toFixed(1)} s including Jellyfin's page; ${seen.length}/${seen.length} samples agree and are on screen, ${(seen[0].t / 3600).toFixed(1)}-${(seen.at(-1).t / 3600).toFixed(1)} h; sound after ${waits.map(w => (w / 1000).toFixed(1)).join(', ')} s`
})

if (slim) await test('narration server not answering: other sentences still react, and it recovers', async () => {
    const { ctx, page } = await webLogin('reader2')
    await openBook(page, slim.Id)
    let blocked = true
    const held = []
    await page.route(/ReadAlongFin\/Items\/.*\/Audio/, r => blocked ? held.push(r) : r.continue())
    await act(page, r => { const s = r.querySelector('.scrub input'); s.value = '300'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')) })
    await sleep(800)
    await click(page, 'play')
    await sleep(1500)
    const status = await act(page, r => r.querySelector('.status').textContent)
    // a tap on another sentence while nothing arrives must not queue behind the dead request
    const wanted = await act(page, r => { const d = r.querySelector('foliate-view').renderer.getContents()[0].doc, v = r.querySelector('foliate-view').lastLocation.range
        const el = [...d.querySelectorAll('[data-gra-seekable]')].filter(e => v.intersectsNode(e))[3]; el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); return el.id })
    await sleep(500)
    blocked = false
    for (const h of held) await h.abort().catch(() => {})
    await playing(page, 45000).catch(async () => { await click(page, 'play'); await playing(page, 30000) })
    await sleep(700)
    const r = await reader(page)
    await ctx.close()
    assert(/Loading/.test(status), `status "${status}"`)
    const near = Math.abs(+r.active.split('-s')[1] - +wanted.split('-s')[1])
    assert(near <= 2, `tapped ${wanted}, playing ${r.active}`)
    return `tapped ${wanted} while blocked, playing ${r.active} afterwards`
})

await test('our reader cannot load: Jellyfin\'s own reader opens the book instead', async () => {
    const { ctx, page } = await webLogin('admin')
    await page.route(/readalongfin\.js/, r => r.abort())
    await page.goto(`${base}/web/#/details?id=${book.Id}`)
    const btn = page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first()
    await btn.waitFor({ timeout: 30000 })
    await btn.click()
    await page.waitForSelector('#bookPlayer', { timeout: 30000 })
    await sleep(4000)
    const r = await page.evaluate(() => ({ stock: !!document.getElementById('bookPlayer'), text: !!document.querySelector('#bookPlayer iframe'), ours: !!document.getElementById('readAlongFin') }))
    await page.screenshot({ path: join(shots, 'jellyfin-stock-fallback.png') })
    await ctx.close()
    assert(r.stock && r.text && !r.ours, JSON.stringify(r))
    return 'stock reader showing the book'
})

await browser.close()
writeFileSync(arg('report', `${DEV}\\logs\\e2e-jellyfin.json`), JSON.stringify(results, null, 1))
console.log(`\n${results.filter(r => r.ok).length}/${results.length} passed`)
process.exit(results.every(r => r.ok) ? 0 : 1)
