// Audiobooks without a text in real Jellyfin Web, against the isolated test server (library "Audiobooks" from
// tools/test-audiobooks.mjs). A phone, Android WebView's rule for sound, and Jellyfin's own queue and reports.
//   node test/e2e/audiobooks.mjs [--only text]
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const base = 'http://127.0.0.1:18096', shots = `${DEV}\\logs\\shots-050`; mkdirSync(shots, { recursive: true })
const { reader2 } = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
let bad = 0, n = 0
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="audiobooks", DeviceId="gra-ab", Version="0.5.0"${t ? `, Token="${t}"` : ''}`
const api = async (method, path, body, token = T) => { const r = await fetch(base + path, { method, headers: { Authorization: auth(token), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${path} ${r.status}`); const t = await r.text(); return t && t[0] === '{' || t[0] === '[' ? JSON.parse(t) : t }
let T = null; const me = await api('POST', '/Users/AuthenticateByName', { Username: reader2.name, Pw: reader2.password }), U = me.User.Id; T = me.AccessToken
const items = (await api('GET', `/Items?recursive=true&includeItemTypes=AudioBook&fields=Path,ParentId&userId=${U}`)).Items
const LOST = items.find(i => /Extinction Lost\.m4b/.test(i.Path)), PRETTY = items.find(i => /Pretty Boy/.test(i.Path)), MP3 = items.find(i => /\.mp3$/.test(i.Path)), PARTS = items.filter(i => /Book in Parts/.test(i.Path)).sort((a, b) => a.Path < b.Path ? -1 : 1), [FIRST, SECOND] = ['First', 'Second'].map(x => items.find(i => new RegExp(`Old ${x}\\.m4b$`).test(i.Path)))
assert(LOST && PRETTY && MP3 && PARTS.length === 3, 'the audiobooks are not in the test library, or this user may not see them')
const state = id => api('GET', `/Users/${U}/Items/${id}`).then(i => i.UserData)
const forget = async id => {
    await api('DELETE', `/UserPlayedItems/${id}?userId=${U}`); await api('POST', `/UserItems/${id}/UserData?userId=${U}`, { PlaybackPositionTicks: 0, Played: false })
    await api('POST', `/DisplayPreferences/goldreadalong-${id}?userId=${U}&client=GoldReadAlong`, { Id: `goldreadalong-${id}`, Client: 'GoldReadAlong', CustomPrefs: {} })
    for (const m of (await api('GET', `/GoldReadAlong/Items/${id}/Marks`)).marks) await api('DELETE', `/GoldReadAlong/Items/${id}/Marks/${m.id}`)
}
const place = (id, seconds) => api('POST', `/UserItems/${id}/UserData?userId=${U}`, { PlaybackPositionTicks: Math.round(seconds * 1e7), Played: false })

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=user-gesture-required', '--mute-audio'] })
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    n++
    try { const x = await Promise.race([fn(), sleep(120000).then(() => { throw new Error('hung') })]); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) }
    catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, 4).join('\n       ')}`) }
    await Promise.all(browser.contexts().map(c => c.close().catch(() => {})))
}
/** A way to Jellyfin's playbackManager, which is otherwise private. */
const PEEK = () => { let f; Object.defineProperty(window, 'GoldReadAlongPlayer', { configurable: true, get: () => f, set(make) { f = async () => { const C = await make(); return class extends C { constructor(d) { super(d); window.__pm = d.playbackManager; window.__player = this; window.__toasts = []; const t = d.toast; this.deps = { ...d, toast: (...a) => { window.__toasts.push(a[0]); t?.(...a) } } } } } } }) }
const APP = () => {
    delete Navigator.prototype.mediaSession; window.__native = []; const none = () => { }
    window.NativeShell = { updateMediaSession: i => window.__native.push({ what: 'update', ...JSON.parse(JSON.stringify(i)) }), hideMediaSession: () => window.__native.push({ what: 'hide' }), enableFullscreen: none, disableFullscreen: none, openUrl: none, updateVolumeLevel: none, downloadFile: d => window.__native.push({ what: 'download', ...d }), downloadFiles: none, openDownloadManager: none, openClientSettings: none, selectServer: none, getPlugins: () => [],
        AppHost: { init: none, getDefaultLayout: () => 'mobile', supports: c => ['htmlaudioautoplay', 'htmlvideoautoplay', 'physicalvolumecontrol', 'remotecontrol', 'exit'].includes(c.toLowerCase()), getDeviceProfile: b => b(), deviceName: () => 'Test phone', deviceId: () => 'gra-android-ab', appName: () => 'Jellyfin for Android', appVersion: () => '2.7.3', exit: none } }
}
async function phone({ viewport = { width: 412, height: 915 }, init, mbit } = {}) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    if (init) await ctx.addInitScript(init)
    await ctx.addInitScript(PEEK)
    const page = await ctx.newPage(), errors = []
    page.on('pageerror', e => { if (/gold-?readalong/i.test(e.stack)) errors.push(e.message) }); // Jellyfin's home page and KefinTweaks throw some of their own
    page.on('console', m => { if (/GoldReadAlong/.test(m.text()) && m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${base}/web/#/login`)
    for (const end = Date.now() + 60000; !(await page.evaluate(() => !location.hash.includes('login')).catch(() => false));) {
        if (Date.now() > end) throw new Error('web login did not complete')
        try {
            const manual = page.locator('#txtManualName:visible')
            if (await manual.count()) { await manual.first().fill(reader2.name, { timeout: 3000 }); await page.locator('#txtManualPassword:visible').first().fill(reader2.password, { timeout: 3000 }); await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 }); await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: 10000 }).catch(() => {}); continue }
            const btn = page.locator('.btnManual:visible'); if (await btn.count()) await btn.first().click({ timeout: 3000 })
        } catch { }
        await sleep(300)
    }
    const cdp = await ctx.newCDPSession(page), $ = s => page.locator(`#goldReadAlong ${s}`)
    if (mbit) { await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: mbit * 125000, uploadThroughput: 250000 }) }
    // read without giving the page the rights of a tap
    const app = async expression => (await cdp.send('Runtime.evaluate', { userGesture: false, returnByValue: true, awaitPromise: true, expression })).result.value
    const peek = async () => JSON.parse(await app(`(() => { const h = document.getElementById('goldReadAlong'), s = h?.shadowRoot, r = window.__player?._reader, a = s?.querySelector('audio')
        return JSON.stringify(!s ? { open: false } : { open: true, ready: s.querySelector('.loading')?.hidden, sound: !!a && !a.paused && a.readyState > 2 && a.currentTime > 0, at: r?.engine?.position?.global ?? null, playing: r?.engine?.playing, title: s.querySelector('.name')?.textContent, by: s.querySelector('.by')?.textContent, chapter: s.querySelector('.which')?.innerText.trim(), chapters: r?.chapters.map(c => c.title), view: s.querySelector('.root')?.dataset.view,
            cover: s.querySelector('.cover img')?.naturalWidth ?? 0, status: s.querySelector('.status')?.textContent, pill: s.querySelector('[data-act=undo]')?.hidden ? null : s.querySelector('[data-act=undo]')?.textContent, src: a?.currentSrc.replace(/ApiKey=[^&]+/, ''), marks: r?.marks.list }) })()`))
    const until = async (what, ok, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { const s = await peek(); if (ok(s)) return s } throw new Error(`${what}: ${JSON.stringify(await peek())}`) }
    const details = async (id, button = '.btnPlay, .mainDetailButtons .btnResume') => {
        await page.goto(`${base}/web/#/details?id=${id}`); await sleep(400)
        const b = page.locator(button.split(', ').map(x => `${x.startsWith('.main') ? '' : '.mainDetailButtons '}${x}:not(.hide):visible`).join(', ')).first(); await b.waitFor({ timeout: 30000 }); await sleep(300); await b.tap(); return Date.now()
    }
    return { ctx, page, $, app, peek, until, details, errors, shot: name => page.screenshot({ path: join(shots, `${name}.png`) }), sound: ms => until('no sound', s => s.sound, ms),
        close: async () => { await $('[data-act=close]').first().tap(); await until('still open', s => !s.open); await sleep(600) } }
}

await test('one tap on Play: the listening screen opens and the sound begins', async () => {
    await forget(LOST.Id); const p = await phone(), t = await p.details(LOST.Id), s = await p.sound(), wait = ((Date.now() - t) / 1000).toFixed(1)
    await p.until('no cover', s => s.cover > 0); await p.shot('ab-phone')
    assert(s.view === 'listen' && s.title === 'Extinction Lost' && /Nicholas Sansbury Smith · read by Bronson Pinchot/.test(s.by), s); assert(s.chapters.join() === 'Part 1,Part 2,Part 3,Part 4,Part 5' && s.chapter === 'Part 1', s)
    for (const sel of ['header [data-act=view]', '[data-tab=search]', '.sentence']) assert(await p.$(sel).first().isHidden(), `${sel} is of no use here`)
    assert(/[?&]a=\d+&b=\d+/.test(s.src), `not in parts: ${s.src}`)
    await p.$('header [data-act=settings]').tap(); await p.shot('ab-settings'); assert(await p.$('.settings [name=fontScale]').isHidden(), 'text settings'); await p.$('header [data-act=settings]').tap()
    await p.$('header [data-act=toc]').tap(); await sleep(200); await p.shot('ab-chapters'); await p.$('.toc-list a').nth(2).tap(); const c = await p.until('chapter by list', s => s.chapter === 'Part 3' && s.sound); assert(Math.abs(c.at - 2386.4) < 6, c)
    assert(!p.errors.length, p.errors)
    return `sound after ${wait} s`
})
await test('Jellyfin knows: playing, the place while listening, paused, and the exact place afterwards', async () => {
    await forget(LOST.Id); const p = await phone(); await p.details(LOST.Id); await p.sound(); await p.app('window.__player._reader.seekTo(3000); 1'); await p.until('seek', s => s.at > 3000 && s.sound); await sleep(2500)
    const session = async () => (await api('GET', '/Sessions')).find(s => s.NowPlayingItem?.Id === LOST.Id)
    await p.app('window.__player.deps.events.trigger(window.__player, "pause"); 1') // report now instead of within ten seconds
    let s; for (let i = 0; i < 30; i++) { s = await session(); if (s?.PlayState.PositionTicks > 3e10) break; await sleep(500) }
    assert(s && Math.abs(s.PlayState.PositionTicks / 1e7 - 3003) < 12 && !s.PlayState.IsPaused, s?.PlayState)
    await p.$('.main [data-act=play]').tap(); await sleep(1200); assert((await session()).PlayState.IsPaused, 'not paused'); const at = (await p.peek()).at
    await p.close(); assert(!await session(), 'still playing for Jellyfin'); const u = await state(LOST.Id); assert(Math.abs(u.PlaybackPositionTicks / 1e7 - at) < 2 && !u.Played, [u, at])
    // Resume: the same place, a little back, as after every pause
    await p.details(LOST.Id, '.btnResume, .btnPlay'); let b = await p.sound(); assert(b.at > at - 8 && b.at < at + 3, [b.at, at]); await p.close()
    // another app went further: Jellyfin's place counts
    await place(LOST.Id, 4000); await p.details(LOST.Id, '.btnResume, .btnPlay'); b = await p.sound(); assert(b.at > 3975 && b.at < 4006, b.at); await p.close()
    assert(!p.errors.length, p.errors); return `closed at ${at.toFixed(1)} s, Jellyfin has ${(u.PlaybackPositionTicks / 1e7).toFixed(1)} s`
})
await test('from the beginning means from the beginning; the first minutes are remembered too', async () => {
    await forget(LOST.Id); await place(LOST.Id, 2000); const p = await phone(); await p.details(LOST.Id, '.btnResume, .btnPlay'); await p.sound(); await p.close()
    await p.app(`window.__pm.play({ items: [window.__player.item], startPositionTicks: 0 }); 1`); let s = await p.sound(); assert(s.at < 5, s.at)
    await p.app('window.__player._reader.seekTo(200); 1'); await p.until('seek', s => s.at > 200 && s.sound); await sleep(800); await p.close()
    await p.details(LOST.Id); s = await p.sound(); assert(s.at > 190 && s.at < 212, s.at)
})
await test('the end: marked as played, closed, and next time it starts anew', async () => {
    await forget(PRETTY.Id); const p = await phone(); await p.details(PRETTY.Id); let s = await p.sound(); assert(s.chapters.length === 2 && s.chapter === 'Part 1', s.chapters)
    await p.app(`window.__player._reader.seekTo(${PRETTY.RunTimeTicks / 1e7 - 4}); 1`); await p.until('still open at the end', s => !s.open, 25000); await sleep(800)
    const u = await state(PRETTY.Id); assert(u.Played && !u.PlaybackPositionTicks, u); assert(!p.errors.length, p.errors)
    await p.details(PRETTY.Id); s = await p.sound(); assert(s.at < 5, s.at)
})
await test('three files in a row: the next begins by itself, without a tap; closed by hand it does not', async () => {
    for (const x of PARTS) await forget(x.Id); const p = await phone(), ids = PARTS.map(x => x.Id)
    await p.page.goto(`${base}/web/#/details?id=${ids[0]}`); await sleep(1500)
    await p.page.evaluate(ids => { window.__pm.play({ ids, serverId: window.ApiClient.serverId() }) }, ids); await p.sound(); assert(await p.app('window.__player.item.Id') === ids[0])
    await sleep(6000) // the tap no longer counts
    assert(!await p.app('navigator.userActivation.isActive'), 'a tap still counts')
    await p.app('window.__player._reader.seekTo(window.__player.duration() / 1000 - 3); 1')
    for (let i = 0; i < 100 && await p.app('window.__player.item.Id') !== ids[1]; i++) await sleep(200)
    assert(await p.app('window.__player.item.Id') === ids[1], 'the second did not come'); const s = await p.sound(15000); assert(s.at < 15, s)
    assert((await state(ids[0])).Played, 'the first is not marked as played')
    await p.close(); await sleep(2500); assert(!(await p.peek()).open, 'the third came although closed'); assert(!p.errors.length, p.errors)
})
await test('the end of a book in a series: the next one is offered, one tap plays it, and Jellyfin has the first as played', async () => {
    assert(FIRST && SECOND, 'node tools/test-audiobooks.mjs setup'); for (const x of [FIRST, SECOND]) await forget(x.Id); await api('DELETE', '/GoldReadAlong/History'); const p = await phone(); await p.details(FIRST.Id); await p.sound(); await p.app('window.__player._reader.seekTo(window.__player.duration() / 1000 - 6); 1')
    await p.$('.end-card').waitFor({ timeout: 15000 }); await sleep(8000); let s = await p.peek(); assert(s.open && !s.playing, ['closed at the end, or still playing', s]); await p.shot('next-in-series'); const card = await p.$('.end-card').innerText(); assert(/Next in Old Favourites, book 2:/.test(card) && /Old Second/.test(card), card)
    await p.$('.end-card .go').tap(); await p.until('the next book', s => s.title === 'Old Second' && s.sound && s.at < 20, 25000); assert((await state(FIRST.Id)).Played, 'not marked as played'); await p.close(); await sleep(500); assert(!(await p.peek()).open)
    const h = await api('GET', '/GoldReadAlong/History'); assert(h.finished.length === 1 && h.finished[0].title === 'Old First', h.finished); await api('DELETE', '/GoldReadAlong/History'); assert(!p.errors.length, p.errors)
})
await test('a queue of your own goes on by itself, whatever the series says', async () => {
    for (const x of [FIRST, MP3]) await forget(x.Id); const p = await phone(); await p.page.goto(`${base}/web/#/details?id=${FIRST.Id}`); await sleep(1500); await p.page.evaluate(ids => { window.__pm.play({ ids, serverId: window.ApiClient.serverId() }) }, [FIRST.Id, MP3.Id]); await p.sound()
    await p.app('window.__player._reader.seekTo(window.__player.duration() / 1000 - 3); 1'); for (let i = 0; i < 100 && await p.app('window.__player.item.Id') !== MP3.Id; i++) await sleep(200); assert(await p.app('window.__player.item.Id') === MP3.Id, 'the queue stopped'); await p.sound(20000); await p.close(); await api('DELETE', '/GoldReadAlong/History')
})
await test('Back closes it, twice in a row as well', async () => {
    const p = await phone(); for (let i = 0; i < 2; i++) { await p.details(LOST.Id); await p.sound(); await p.page.goBack(); await p.until('Back did not close it', s => !s.open, 5000); assert(/details/.test(p.page.url()), p.page.url()) }
})
await test('an MP3, away from home at 8 Mbit/s', async () => {
    await forget(MP3.Id); const p = await phone({ mbit: 8 }), t = await p.details(MP3.Id); await p.sound(40000); return `sound after ${((Date.now() - t) / 1000).toFixed(1)} s`
})
await test('bookmarks: a second in the book, a note, there again, the text file', async () => {
    await forget(LOST.Id); const p = await phone({ init: APP }); await p.details(LOST.Id); await p.sound(); await p.app('window.__player._reader.seekTo(1234); 1'); await p.until('seek', s => s.at > 1234 && s.sound)
    await p.$('.controls [data-act=bookmark]').tap(); await sleep(200); const a = await p.peek(); assert(a.marks.length === 1 && Math.abs(a.marks[0].spot.seconds - 1235) < 4 && a.marks[0].chapter === 'Part 2', a.marks)
    await p.$('[data-act=undo]').tap(); await p.$('.note-editor textarea').fill('Good part'); await p.$('.note-editor [type=submit]').tap(); await p.app('window.__player._reader.seekTo(5000); 1'); await sleep(500)
    await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=marks]').tap(); await p.shot('ab-notes'); await p.$('[data-act=export]').tap()
    let d; for (let i = 0; i < 30 && !d; i++) { await sleep(200); d = await p.app('window.__native.find(x => x.what === "download")') }
    assert(d && /notes\.txt$/.test(d.filename), 'no download in the app'); const text = await (await fetch(d.url)).text(); assert(/Bookmark · Part 2 · 0:20:3\d/.test(text) && /Note: Good part/.test(text), text)
    await p.$('.marks-list .go').tap(); const b = await p.until('not there', s => Math.abs(s.at - a.marks[0].spot.seconds) < 4 && s.sound); assert(b.chapter === 'Part 2', b.chapter); assert(!p.errors.length, p.errors)
})
await test('Android app: the lock screen shows the chapter, also after a pause, and its buttons work', async () => {
    await forget(LOST.Id); const p = await phone({ init: APP }); await p.details(LOST.Id); await p.sound(); await sleep(600); const last = () => p.app('window.__native.filter(x => x.what === "update").at(-1)')
    const a = await last(); assert(a.title === 'Part 1' && a.artist === 'Extinction Lost' && /Smith/.test(a.album) && Math.abs(a.duration - 977049) < 50 && !a.isPaused && a.canSeek, a)
    await p.app('window.__pm.pause(); 1'); await sleep(500); const b = await last(); assert(b.isPaused && b.title === 'Part 1' && !(await p.peek()).sound, b); await sleep(6000)
    await p.app('window.__pm.unpause(); 1'); await p.sound(8000); await p.app('window.__pm.nextTrack(); 1'); await p.until('next chapter', s => s.chapter === 'Part 2' && s.sound); await sleep(300); const c = await last(); assert(c.title === 'Part 2', c)
    await p.app('window.__pm.seekMs(60000); 1'); await p.until('seek in the chapter', s => Math.abs(s.at - 1037) < 4); await p.close(); assert((await p.app('window.__native.at(-1).what')) === 'hide'); assert(!p.errors.length, p.errors)
})
await test('browser: Jellyfin does not write over the lock screen', async () => {
    await forget(LOST.Id); const p = await phone(); await p.details(LOST.Id); await p.sound(); const meta = () => p.app('({ t: navigator.mediaSession.metadata?.title, a: navigator.mediaSession.metadata?.artist, s: navigator.mediaSession.playbackState })')
    await sleep(500); const a = await meta(); await p.$('.main [data-act=play]').tap(); await sleep(400); const b = await meta(); await p.$('.main [data-act=play]').tap(); await sleep(400); const c = await meta()
    assert([a, b, c].every(m => m.t === 'Part 1' && m.a === 'Extinction Lost') && a.s === 'playing' && b.s === 'paused' && c.s === 'playing', [a, b, c])
})
await test('remote control from another device: pause, jump, stop', async () => {
    await forget(LOST.Id); const p = await phone(); await p.details(LOST.Id); await p.sound(); let id; for (let i = 0; i < 20 && !id; i++) { id = (await api('GET', '/Sessions')).find(s => s.NowPlayingItem?.Id === LOST.Id)?.Id; await sleep(300) }
    await api('POST', `/Sessions/${id}/Playing/Pause`); await p.until('pause', s => !s.playing); await api('POST', `/Sessions/${id}/Playing/Unpause`); await p.until('play', s => s.playing)
    await api('POST', `/Sessions/${id}/Playing/Seek?seekPositionTicks=${2000e7}`); await p.until('jump', s => Math.abs(s.at - 2000) < 6)
    await api('POST', `/Sessions/${id}/Playing/Stop`); await p.until('stop', s => !s.open || !s.playing)
})
await test('the plugin cannot stream it: Jellyfin\'s own player takes over at the same place', async () => {
    await forget(LOST.Id); await place(LOST.Id, 2000); const p = await phone(); await p.page.route('**/GoldReadAlong/Items/*/Info*', r => r.fulfill({ status: 500 })); await p.details(LOST.Id, '.btnResume, .btnPlay')
    let s; for (let i = 0; i < 60; i++) { s = await p.app('(() => { const a = document.querySelector("audio.mediaPlayerAudio"), c = window.__pm.getCurrentPlayer(); return { own: c?.name, t: a?.currentTime, paused: a?.paused, toast: window.__toasts, ours: !!document.getElementById("goldReadAlong") } })()'); if (s.own && s.t > 1 && !s.paused) break; await sleep(300) } // the sound begins a moment before Jellyfin names its player
    assert(!s.ours && /Html Audio/i.test(s.own) && s.t > 1990 && !s.paused, s); assert(s.toast.length === 1, s.toast)
    const u = await state(LOST.Id); assert(u.PlaybackPositionTicks / 1e7 > 1900, u)
})
await test('music stays with Jellyfin; audiobooks too when switched off', async () => {
    const p = await phone(); const can = i => p.app(`window.__player.canPlayItem(${JSON.stringify(i)})`)
    assert(!await can({ Type: 'Audio', MediaType: 'Audio', Path: 'x.mp3' }) && !await can({ Type: 'Movie', MediaType: 'Video', Path: 'x.mkv' }) && await can(LOST)); await p.app('window.GoldReadAlongConfig.audiobooks = false; 1'); assert(!await can(LOST))
})
await test('an audiobook, then a book, then an audiobook: each keeps its own kind of place', async () => {
    const book = (await api('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${U}`)).Items.find(i => /Pride and Prejudice\.epub$/.test(i.Path)); assert(book, 'no book')
    await forget(LOST.Id); await forget(book.Id); const p = await phone(); await p.details(LOST.Id); await p.sound(); await p.app('window.__player._reader.seekTo(2000); 1'); await p.until('seek', s => s.at > 2000 && s.sound); await p.close()
    await p.details(book.Id, '.btnPlay, .btnResume'); await p.until('book not open', s => s.ready, 40000); assert((await p.peek()).view === 'text' && !(await p.peek()).playing, 'the book began to speak by itself')
    await p.app('window.__player._reader.seekTo(9000); 1'); await sleep(1500); const f = await p.app('window.__player._reader.fraction'); await p.close(); await sleep(500)
    const u = await state(book.Id); assert(Math.abs(u.PlaybackPositionTicks / 1e7 - f) < 0.02 && f > 0.1 && f < 0.5 && !u.Played, [u, f])
    const a = await state(LOST.Id); assert(Math.abs(a.PlaybackPositionTicks / 1e7 - 2001) < 5, a)
    await p.details(LOST.Id, '.btnResume, .btnPlay'); const s = await p.sound(); assert(s.view === 'listen' && s.at > 1980 && s.at < 2006, s); await p.close(); await forget(book.Id); assert(!p.errors.length, p.errors)
})
await test('Jellyfin\'s "continue" row knows the audiobook', async () => {
    await forget(LOST.Id); await place(LOST.Id, 2000); const r = await api('GET', `/UserItems/Resume?userId=${U}&mediaTypes=Audio`); assert(r.Items.some(i => i.Id === LOST.Id), r.Items.map(i => i.Name))
})
await test('a phone lying down', async () => { const p = await phone({ viewport: { width: 915, height: 412 } }); await p.details(LOST.Id); await p.sound(); await p.until('cover', s => s.cover > 0); await sleep(300); await p.shot('ab-land') })
for (const x of [LOST, PRETTY, MP3, FIRST, SECOND, ...PARTS]) await forget(x.Id)
await browser.close()
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
