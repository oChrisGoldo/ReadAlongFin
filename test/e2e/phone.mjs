// The reader as "Jellyfin for Android" runs it: a phone screen, real finger taps, a line as slow as a
// phone's, and Android WebView's rule for sound. The app leaves that rule on: sound may only start
// from a tap made less than about 5 seconds ago. Desktop browsers are far more relaxed, which is why
// the other suites cannot see this.
//
//   node test/e2e/phone.mjs [--book "Pride and Prejudice.epub"] [--only text]
//
// Playwright's evaluate() counts as a tap for Chromium, so after the real tap everything is read
// through CDP with userGesture:false (peek).
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const base = arg('base', 'http://127.0.0.1:18096')
if (!/^http:\/\/127\.0\.0\.1:18\d\d\d$/.test(base)) throw new Error('only the local test instance may be used')
// --plain: by a name instead of 127.0.0.1, which the browser trusts like HTTPS. Without that trust it has no wake lock, for one.
const plain = process.argv.includes('--plain'), web = plain ? base.replace('127.0.0.1', 'readalong.test') : base
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const shots = `${DEV}\\logs\\shots-phone`
mkdirSync(shots, { recursive: true })
const BOOK = arg('book', 'Pride and Prejudice.epub')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const assert = (c, m) => { if (!c) throw new Error(m) }
const results = []
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    try { const n = await fn(); results.push(true); console.log(`ok   - ${name}  (${n})`) }
    catch (e) { results.push(false); console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n').slice(0, 5).join('\n       ')}`) }
}
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="phone", DeviceId="gra-phone", Version="0.1.0"${t ? `, Token="${t}"` : ''}`
const api = async (method, path, token, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: auth(token), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (!r.ok) throw new Error(`${method} ${path} ${r.status}`)
    const t = await r.text(); return t ? JSON.parse(t) : null
}
const me = await api('POST', '/Users/AuthenticateByName', null, { Username: creds.reader2.name, Pw: creds.reader2.password })
const books = (await api('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${me.User.Id}`, me.AccessToken)).Items
const book = books.find(i => i.Path?.endsWith(BOOK))
assert(book, `${BOOK} is not in the test library`)
/** Start every test without a stored place. */
const forget = () => api('POST', `/DisplayPreferences/goldreadalong-${book.Id}?userId=${me.User.Id}&client=GoldReadAlong`, me.AccessToken, { Id: `goldreadalong-${book.Id}`, Client: 'GoldReadAlong', CustomPrefs: {} })

const browser = await chromium.launch({
    executablePath: arg('browser', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'),
    headless: true, args: ['--autoplay-policy=user-gesture-required', '--mute-audio', '--host-resolver-rules=MAP readalong.test 127.0.0.1'],
})

/** Jellyfin's Android app as the page sees it: no mediaSession, but a NativeShell (its assets/native/*.js). */
const ANDROID_APP = () => {
    delete Navigator.prototype.mediaSession
    window.__native = []
    const none = () => { }
    window.NativeShell = {
        updateMediaSession: i => window.__native.push({ what: 'update', ...JSON.parse(JSON.stringify(i)) }), hideMediaSession: () => window.__native.push({ what: 'hide' }),
        enableFullscreen: none, disableFullscreen: none, openUrl: none, updateVolumeLevel: none, downloadFile: none, downloadFiles: none, openDownloadManager: none, openClientSettings: none, selectServer: none,
        getPlugins: () => ['NavigationPlugin'],
        AppHost: { init: none, getDefaultLayout: () => 'mobile', supports: c => ['htmlaudioautoplay', 'htmlvideoautoplay', 'physicalvolumecontrol', 'remotecontrol', 'exit'].includes(c.toLowerCase()), getDeviceProfile: b => b(),
            deviceName: () => 'Test phone', deviceId: () => 'gra-android-app', appName: () => 'Jellyfin for Android', appVersion: () => '2.7.3', exit: none },
    }
    window.__original = window.NativeShell.updateMediaSession
    window.NavigationPlugin = async () => class { constructor({ playbackManager }) { window.NavigationHelper = this; this.playbackManager = playbackManager } }
}
/** Remember which media key handlers the page has set. */
const MEDIA_KEYS = () => {
    window.__keys = {}
    const set = MediaSession.prototype.setActionHandler
    MediaSession.prototype.setActionHandler = function (a, f) { window.__keys[a] = f; return set.call(this, a, f) }
}

async function phone({ mbit = 0, delay = 80, init } = {}) {
    await forget()
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true })
    if (init) await ctx.addInitScript(init)
    const page = await ctx.newPage(), parts = []
    page.on('response', async r => { if (/GoldReadAlong.*\/Parts\?/.test(r.url())) parts.push(...(await r.json().catch(() => ({ parts: [] }))).parts) })
    await page.goto(`${web}/web/#/login`)
    const end = Date.now() + 60000
    while (!(await page.evaluate(() => !location.hash.includes('login')).catch(() => false))) {
        if (Date.now() > end) throw new Error('web login did not complete')
        try {
            const manual = page.locator('#txtManualName:visible')
            if (await manual.count()) {
                await manual.first().fill(creds.reader2.name, { timeout: 3000 })
                await page.locator('#txtManualPassword:visible').first().fill(creds.reader2.password, { timeout: 3000 })
                await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 })
                await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: 10000 }).catch(() => {})
                continue
            }
            const btn = page.locator('.btnManual:visible')
            if (await btn.count()) await btn.first().click({ timeout: 3000 })
        } catch { /* the view changed under us; look again */ }
        await sleep(300)
    }
    await page.goto(`${web}/web/#/details?id=${book.Id}`)
    const btn = page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first()
    await btn.waitFor({ timeout: 30000 })
    await btn.tap()
    await page.waitForFunction(() => document.getElementById('goldReadAlong')?.shadowRoot?.querySelector('.loading')?.hidden === true, null, { timeout: 60000 })
    // the first narrated page of the story, with text to tap on
    await page.evaluate(() => { const s = document.getElementById('goldReadAlong').shadowRoot.querySelector('.scrub input'); s.value = '30'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')) })
    await sleep(1500)
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    if (mbit) await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: delay, downloadThroughput: mbit * 125000, uploadThroughput: 250000 })
    const got = { bytes: 0, urls: new Set(), parts }
    cdp.on('Network.requestWillBeSent', e => { if (/GoldReadAlong\/Items\/.*\/Audio/.test(e.request.url)) got.urls.add(e.requestId) })
    cdp.on('Network.dataReceived', e => { if (got.urls.has(e.requestId)) got.bytes += e.encodedDataLength || e.dataLength })
    const peek = async () => JSON.parse((await cdp.send('Runtime.evaluate', { userGesture: false, returnByValue: true, expression: `(() => {
        const r = document.getElementById('goldReadAlong').shadowRoot, a = r.querySelector('audio'), d = r.querySelector('foliate-view').renderer.getContents()[0].doc
        return JSON.stringify({ sound: !a.paused && a.currentTime > 0 && a.readyState > 2, time: a.currentTime, paused: a.paused, active: d.querySelector('.gra-active')?.id ?? null,
            status: r.querySelector('.status').textContent, button: r.querySelector('[data-act=play]').getAttribute('aria-label'), finger: navigator.userActivation.isActive }) })()` })).result.value)
    /** Lines on the screen now, as places to put a finger. */
    const lines = () => page.evaluate(() => {
        const v = document.getElementById('goldReadAlong').shadowRoot.querySelector('foliate-view'), d = v.renderer.getContents()[0].doc
        const f = d.defaultView.frameElement.getBoundingClientRect(), out = []
        for (const el of d.querySelectorAll('[data-gra-seekable]')) for (const q of [...el.getClientRects()].slice(0, 1)) {
            const x = f.left + q.left + Math.min(q.width / 2, 40), y = f.top + q.top + q.height / 2
            if (q.width > 60 && x > 20 && x < innerWidth - 20 && y > 90 && y < innerHeight - 190) out.push({ id: el.id, x, y })
        }
        return out
    })
    const spot = act => page.evaluate(a => { const b = document.getElementById('goldReadAlong').shadowRoot.querySelector(`[data-act=${a}]`).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } }, act)
    /** Wait until every earlier tap (evaluate counts as one) has expired, then put a finger down once. */
    const finger = async ({ x, y }) => {
        for (let i = 0; i < 20 && (await peek()).finger; i++) await sleep(500)
        assert(!(await peek()).finger, 'an earlier tap still counts')
        await page.touchscreen.tap(x, y)
        return Date.now()
    }
    const sound = async (since, ms) => {
        let p
        while (Date.now() - since < ms) {
            p = await peek()
            if (p.sound) return { ...p, wait: ((Date.now() - since) / 1000).toFixed(1) }
            await sleep(200)
        }
        await page.screenshot({ path: join(shots, 'no-sound.png') })
        throw new Error(`no sound ${ms / 1000} s after the tap: status "${p.status}", button "${p.button}", marked line ${p.active}, ${(got.bytes / 1e6).toFixed(1)} MB of audio fetched`)
    }
    /** Run code in the page the way the app's evaluateJavascript() does: it does not count as a tap. */
    const app = async expression => (await cdp.send('Runtime.evaluate', { userGesture: false, returnByValue: true, awaitPromise: true, expression })).result.value
    return { ctx, page, peek, lines, spot, finger, sound, got, app }
}
/** The picture that keeps the screen on where there is no wake lock (src/awake.js). */
const FILM = '(() => { const v = document.getElementById("goldReadAlong").shadowRoot.querySelector("video.awake"); return !!v && !v.paused && v.videoWidth > 0 })()'
const near = (a, b) => Math.abs(+(a?.match(/(\d+)$/)?.[1] ?? NaN) - +(b?.match(/(\d+)$/)?.[1] ?? NaN)) <= 1
const mb = got => `${(got.bytes / 1e6).toFixed(1)} MB fetched`

await test('home Wi-Fi: a tap on a line starts the narration at that line', async () => {
    const p = await phone({ mbit: 100, delay: 10 })
    const line = (await p.lines())[3]
    const s = await p.sound(await p.finger(line), 20000)
    await p.page.screenshot({ path: join(shots, 'line-tapped.png') })
    await p.ctx.close()
    assert(near(s.active, line.id), `tapped ${line.id}, playing ${s.active}`)
    return `sound after ${s.wait} s on ${s.active}, ${mb(p.got)}`
})

await test('away from home, 8 Mbit/s: a tap on a line', async () => {
    const p = await phone({ mbit: 8 })
    const line = (await p.lines())[3]
    const s = await p.sound(await p.finger(line), 60000)
    await p.ctx.close()
    assert(near(s.active, line.id), `tapped ${line.id}, playing ${s.active}`)
    return `sound after ${s.wait} s on ${s.active}, ${mb(p.got)}`
})

await test('away from home, 8 Mbit/s: one tap on Play is enough', async () => {
    const p = await phone({ mbit: 8 })
    const since = await p.finger(await p.spot('play'))
    await sleep(3000)
    const early = await p.peek()
    await p.page.screenshot({ path: join(shots, 'loading.png') })
    const s = await p.sound(since, 60000)
    await sleep(1500)
    const late = await p.peek()
    await p.ctx.close()
    assert(early.sound || (/Loading/.test(early.status) && early.button === 'Pause'), `3 s after the tap: status "${early.status}", button "${early.button}"`)
    assert(late.status === '', `status "${late.status}" while playing`)
    return `sound after ${s.wait} s, "${early.status}" until then, ${mb(p.got)}`
})

await test('weak signal, 2.5 Mbit/s: keeps loading instead of giving up', async () => {
    const p = await phone({ mbit: 2.5, delay: 120 })
    const s = await p.sound(await p.finger(await p.spot('play')), 120000)
    await p.ctx.close()
    return `sound after ${s.wait} s, ${mb(p.got)}`
})

await test('paused, then a tap on another line: plays from there', async () => {
    const p = await phone({ mbit: 100, delay: 10 })
    await p.sound(await p.finger(await p.spot('play')), 30000)
    await p.finger(await p.spot('play'))
    await sleep(800)
    assert((await p.peek()).paused, 'Pause did not pause')
    const lines = await p.lines(), now = (await p.peek()).active
    const line = lines.filter(l => !near(l.id, now)).at(-1)
    const s = await p.sound(await p.finger(line), 20000)
    await sleep(600)
    const after = await p.peek()
    await p.ctx.close()
    assert(near(s.active, line.id) && near(after.active, line.id), `tapped ${line.id}, playing ${s.active} then ${after.active}`)
    return `sound after ${s.wait} s on ${s.active}`
})

// ---------- 0.4 ----------
await test('a chapter comes with a small index: little is fetched before the first sound', async () => {
    const p = await phone({ mbit: 8 })
    const line = (await p.lines())[3]
    await p.finger(line)
    let first = null
    for (let i = 0; i < 200 && !first; i++) { const s = await p.peek(); if (s.sound) first = p.got.bytes; else await sleep(60) }
    const src = await p.app(`document.getElementById('goldReadAlong').shadowRoot.querySelector('audio').currentSrc.replace(/ApiKey=[^&]+/, '')`)
    await p.ctx.close()
    assert(/[?&]a=\d+&b=\d+/.test(src), `not a part: ${src}`)
    assert(first && first < 3.5e6, `${first / 1e6} MB before the first sound`)
    return `${(first / 1e6).toFixed(1)} MB at the first sound`
})

await test('from one part to the next: no break to speak of, the highlight stays with the voice', async () => {
    const clips = new Map(), zip = await import('@zip.js/zip.js'); zip.configure({ useWebWorkers: false })
    const unread = [] // text that the narrator leaves out: nothing is highlighted then
    const { openAsBlob } = await import('node:fs')
    for (const e of await new zip.ZipReader(new zip.BlobReader(await openAsBlob(book.Path))).getEntries()) if (/\.smil$/.test(e.filename))
        for (const m of (await e.getData(new zip.TextWriter())).matchAll(/<text src="[^"#]*#([^"]+)"[\s\S]*?clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)) clips.set(m[1], [...clips.get(m[1]) ?? [], [+m[2], +m[3]]])
    for (const e of await new zip.ZipReader(new zip.BlobReader(await openAsBlob(book.Path))).getEntries()) if (/\.smil$/.test(e.filename))
        for (const m of (await e.getData(new zip.TextWriter())).matchAll(/<par\b[^>]*storyteller:dropped[^>]*>[\s\S]*?clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)) unread.push([+m[1], +m[2]])
    const p = await phone({ mbit: 8 })
    await p.sound(await p.finger(await p.spot('play')), 30000)
    // go close to the end of this part and listen on
    await p.page.evaluate(() => {
        const a = document.getElementById('goldReadAlong').shadowRoot.querySelector('audio')
        a.currentTime = a.duration - 6
        window.__seam = { src: a.currentSrc, last: 0, first: 0, log: [] }
        const look = () => {
            const s = window.__seam, now = performance.now()
            if (a.currentSrc === s.src) { if (!a.paused && !a.ended && a.readyState > 2) s.last = now } else if (!s.first && !a.paused && a.currentTime > 0 && a.readyState > 2) s.first = now
            if (s.first && now - s.first > 8000) return
            requestAnimationFrame(look)
        }
        look()
    })
    let s
    for (let i = 0; i < 120; i++) { await sleep(250); s = await p.page.evaluate(() => window.__seam); if (s.first) break }
    assert(s.first, 'the next part did not start')
    const seen = []
    for (let i = 0; i < 6; i++) {
        await sleep(900)
        const x = await p.peek(), [src, says] = await p.app(`(() => { const a = document.getElementById('goldReadAlong').shadowRoot.querySelector('audio'); return [a.currentSrc, +a.dataset.start] })()`)
        const a = +new URL(src).searchParams.get('a'), from = p.got.parts.find(q => q.a === a)?.from
        assert(from === says, `the server says the part begins at ${from}, the reader ${says}`)
        seen.push({ id: x.active, t: from + x.time, ok: x.active ? clips.get(x.active)?.some(c => from + x.time >= c[0] - 0.4 && from + x.time <= c[1] + 0.6) : unread.some(c => from + x.time >= c[0] - 0.1 && from + x.time <= c[1] + 0.6) })
    }
    await p.ctx.close()
    const gap = (s.first - s.last) / 1000
    assert(gap < 1.2, `${gap.toFixed(2)} s of silence`)
    assert(seen.every(x => x.ok), JSON.stringify(seen.filter(x => !x.ok).slice(0, 2)))
    return `${gap.toFixed(2)} s between the parts at 8 Mbit/s; ${seen.length}/${seen.length} samples agree`
})

await test('Android app: lock screen shows the chapter and works; unplugged headphones pause', async () => {
    const p = await phone({ mbit: 100, delay: 10, init: ANDROID_APP })
    const before = await p.app('window.__native.filter(x => x.what === "update").length')
    await p.sound(await p.finger(await p.spot('play')), 20000)
    await sleep(500)
    const last = () => p.app('window.__native.filter(x => x.what === "update").at(-1)')
    const a = { ...await last(), film: await p.app(FILM) }
    const pm = c => p.app(`window.NavigationHelper.playbackManager.${c}; 1`)
    await pm('pause()'); await sleep(500)
    const b = { ...await last(), ...await p.peek(), film: await p.app(FILM) }
    await sleep(6000) // no tap is fresh any more: this is a button on the lock screen
    await pm('unpause()'); const c = await p.sound(Date.now(), 8000)
    await pm('nextTrack()'); await sleep(2500); const d = { ...await last(), ...await p.peek() }
    await pm('seekMs(65000)'); await sleep(2500); const e = { ...await last(), ...await p.peek() }
    // faster: the app counts on by itself, one second per second, so its times have to be real time as well
    const speed = v => p.page.evaluate(v => { const s = document.getElementById('goldReadAlong').shadowRoot.querySelector('footer [name=speed]'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })) }, v)
    await speed('2'); await sleep(300); const fast = await last(); await pm('seekMs(20000)'); await sleep(400); const there = await last(); await speed('1'); await sleep(300); const slow = await last()
    await pm('playPause()'); await sleep(400); const f = await p.peek()
    const time = async () => (await last()).position
    const t0 = await time(); await pm('fastForward()'); await sleep(700); const t1 = await time(); await pm('rewind()'); await sleep(700); const t2 = await time()
    await p.page.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act=close]').click()); await sleep(1500)
    const end = await p.app('({ last: window.__native.at(-1).what, restored: window.NativeShell.updateMediaSession === window.__original, next: Object.hasOwn(window.NavigationHelper.playbackManager, "nextTrack"), pause: !Object.hasOwn(window.NavigationHelper.playbackManager, "pause") })')
    await p.ctx.close()
    assert(before === 0, `${before} reports before any narration`)
    assert(a.title && a.artist && a.album && a.duration > 60000 && a.duration < 4 * 3600e3 && !a.isPaused && a.canSeek && Number.isInteger(a.position), JSON.stringify(a))
    assert(a.film === plain && !b.film, `the picture: ${a.film} while playing, ${b.film} while paused`)
    assert(b.paused && b.isPaused, `pause: ${JSON.stringify(b)}`)
    assert(d.title !== a.title && d.itemId !== a.itemId && d.position < 8000 && d.sound, `next: ${JSON.stringify(d)}`)
    assert(Math.abs(e.position - 65000) < 4000 && e.sound, `seek: ${JSON.stringify(e)}`)
    assert(Math.abs(fast.duration * 2 - e.duration) < 4 && Math.abs(there.position - 20000) < 2500 && Math.abs(slow.position - 40000) < 5000 && slow.duration === e.duration, `at double speed: ${JSON.stringify([e, fast, there, slow])}`)
    assert(f.paused, 'playPause')
    assert(Math.abs(t1 - t0 - 15000) < 1200 && Math.abs(t1 - t2 - 15000) < 1200, `skips: ${t0} ${t1} ${t2}`)
    assert(end.last === 'hide' && end.restored && end.next && end.pause, JSON.stringify(end))
    return `"${a.title}", "${a.artist}", ${a.album}, ${(a.duration / 60000).toFixed(0)} min; next: "${d.title}"; play from the lock screen after ${c.wait} s`
})

await test('browser: media keys work for the book, and are given back to Jellyfin afterwards', async () => {
    const p = await phone({ mbit: 100, delay: 10, init: MEDIA_KEYS })
    const had = await p.app('Object.entries(window.__keys).filter(([, f]) => f).map(([a]) => a).sort().join()')
    await p.page.evaluate(() => { window.__before = { ...window.__keys } })
    await p.sound(await p.finger(await p.spot('play')), 20000)
    await sleep(400)
    const meta = await p.app('({ t: navigator.mediaSession.metadata?.title, a: navigator.mediaSession.metadata?.artist, s: navigator.mediaSession.playbackState, ours: window.__keys.pause !== window.__before.pause })')
    await p.app('window.__keys.pause({ action: "pause" }); 1'); await sleep(400)
    const paused = await p.peek()
    await p.app('window.__keys.play({ action: "play" }); 1'); await p.sound(Date.now(), 8000); const film = await p.app(FILM), state = await p.app('navigator.mediaSession.playbackState')
    await p.page.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act=close]').click()); await sleep(1500)
    const has = await p.app('Object.entries(window.__keys).filter(([, f]) => f).map(([a]) => a).sort().join()')
    const calm = await p.app('(() => { try { window.__keys.nexttrack({ action: "nexttrack" }); return "ok" } catch (e) { return String(e) } })()')
    await p.ctx.close()
    assert(meta.t && meta.a && meta.s === 'playing' && meta.ours, JSON.stringify(meta))
    assert(paused.paused, 'the pause key did nothing')
    assert(film === plain && state === 'playing', `the picture: ${film}, keys ${state}`)
    assert(had && has === had, `Jellyfin had ${had}; now ${has}`)
    return `"${meta.t}"; keys back with Jellyfin: ${has} (${calm})`
})

await browser.close()
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`)
process.exit(results.every(Boolean) ? 0 : 1)
