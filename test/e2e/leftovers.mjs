// Old data meets this version: places saved by an earlier or a later release, for a book that was replaced
// since, on a device that lost its connection, and settings that make no sense (any more).
//   node test/e2e/leftovers.mjs [--only <text>]
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : ''
const port = 18600 + Math.floor(Math.random() * 90), BASE = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', join(root, 'test/fixtures/out'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((ok, no) => { server.stdout.on('data', d => String(d).includes('dev server') && ok()); server.on('exit', c => no(new Error(`server exited ${c}`))) })
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    executablePath: ['/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const assert = (c, m) => { if (!c) throw new Error(m) }
let bad = 0, count = 0
async function test(name, fn) {
    if (only && !name.includes(only)) return
    count++
    try { const n = await fn(); console.log(`ok   - ${name}${n ? `  (${n})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0]}`) }
    for (const c of browser.contexts()) await Promise.race([c.close().catch(() => {}), sleep(5000)])
}
const H = { Authorization: 'MediaBrowser Token="dev-token"', 'Content-Type': 'application/json' }
const books = await (await fetch(`${BASE}/dev-api/books`)).json()
const idOf = name => books.find(b => b.Name === name).Id
let n = 0
/** One user with one book: what the server holds for it, and a page to read it on. */
async function reader(name, { before, local, settings } = {}) {
    const user = `left-${++n}-${Math.random()}`, id = idOf(name), url = `${BASE}/DisplayPreferences/goldreadalong-${id}?userId=${user}&client=GoldReadAlong`
    const server = { get: async () => (await (await fetch(url, { headers: H })).json()).CustomPrefs, put: p => fetch(url, { method: 'POST', headers: H, body: JSON.stringify({ CustomPrefs: p }) }) }
    if (before) await server.put(before)
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
    await ctx.addInitScript(([key, local, settings]) => {
        if (sessionStorage.getItem('set')) return
        sessionStorage.setItem('set', '1')
        if (local) localStorage.setItem(key, local)
        if (settings) localStorage.setItem('gold-readalong:prefs', settings)
    }, [`gold-readalong:pos:dev:${user}:${id}`, local, settings])
    const page = await ctx.newPage()
    await page.goto(`${BASE}/dev/harness.html?user=${user}`)
    await page.waitForFunction(() => window.__ready)
    const open = async () => {
        const ok = await page.evaluate(id => window.openBook(id, 0), id)
        assert(ok && !await page.evaluate(() => window.__stock), 'the book did not open in our reader')
        await page.waitForFunction(() => window.reader()?.view?.lastLocation, null, { timeout: 20000 })
    }
    const close = async () => { await page.evaluate(() => window.reader().close()); await page.waitForFunction(() => !window.reader(), null, { timeout: 10000 }) }
    const now = () => page.evaluate(() => {
        const r = window.reader(), e = r.engine
        return { index: e?.index, time: e?.position?.time, track: e?.position?.track, section: r.view.renderer.getContents()[0]?.index, entrySection: e?.entry?.section, fraction: r.fraction, rate: e?.rate, prefs: r.prefs }
    })
    return { page, open, close, now, server }
}
// what the fixture book looks like, read once from the reader itself
const map = await (async () => {
    const r = await reader('readalong-fixture'); await r.open()
    const m = await r.page.evaluate(() => { const t = window.reader().timeline; return { tracks: t.tracks.map(x => ({ path: x.path, duration: x.duration })), entries: t.entries.map(e => ({ key: `${e.textPath}#${e.fragment}`, section: e.section, track: e.track, begin: e.begin, end: e.end, audioOnly: e.audioOnly })) } })
    await browser.contexts()[0].close()
    return m
})()
const place = (i, more = {}) => { const e = map.entries[i]; return { v: 1, updated: '2026-12-20T10:00:00.000Z', fraction: 0.5, narration: { track: map.tracks[e.track].path, time: e.begin + 0.2, entry: e.key }, ...more } }
const far = map.entries.findIndex(e => e.section === map.entries.at(-1).section && !e.audioOnly) + 5

await test('opening a book and closing it again changes nothing that was saved', async () => {
    const saved = JSON.stringify(place(far)), r = await reader('readalong-fixture', { before: { position: saved } })
    await r.open(); await sleep(5000); await r.close(); await sleep(300)
    assert((await r.server.get()).position === saved, 'the saved place was written again')
})
await test('every way to another page counts as reading: page button, contents list, a link; a new window size does not', async () => {
    const ways = {
        'page button': p => p.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act="nextPage"]').click()),
        'contents list': p => p.evaluate(() => [...document.getElementById('goldReadAlong').shadowRoot.querySelectorAll('.toc-list a')].at(-1).click()),
        'link in the text': p => p.evaluate(() => { return window.reader().view.goTo('OEBPS/Text/p2.xhtml') }),
        'a changed window size is not': p => p.setViewportSize({ width: 900, height: 700 }),
    }
    for (const [way, go] of Object.entries(ways)) {
        const saved = JSON.stringify({ v: 1, updated: '2026-12-20T10:00:00.000Z', fraction: 0.02 }), r = await reader('plain-fixture', { before: { position: saved } })
        await r.open(); await sleep(500); await go(r.page); await sleep(900); await r.close(); await sleep(300)
        const same = (await r.server.get()).position === saved
        assert(same === way.endsWith('is not'), `${way}: ${same ? 'the new place was not saved' : 'saved without reading'}`)
        await browser.contexts().at(-1).close()
    }
})
await test('data that a later version keeps with the book survives this version', async () => {
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify(place(far)), bookmarks: '[{"at":12}]' } })
    await r.open(); await r.page.evaluate(() => window.reader().engine.play()); await sleep(1500); await r.close(); await sleep(300)
    const p = await r.server.get()
    assert(JSON.parse(p.position).updated > '2026-12-21', 'the new place was not saved')
    assert(p.bookmarks === '[{"at":12}]', `bookmarks are gone: ${JSON.stringify(Object.keys(p))}`)
})
await test('a place saved by a later version is understood, not thrown away', async () => {
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify(place(far, { v: 2, shelf: 'new' })) } })
    await r.open()
    const p = await r.now()
    assert(p.index === far, `opened at sentence ${p.index} instead of ${far}`)
})
await test('no connection while opening: an old copy on the device does not overwrite the newer place', async () => {
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify(place(far)) }, local: JSON.stringify(place(3, { updated: '2026-12-01T10:00:00.000Z' })) })
    let off = true
    await r.page.route('**/DisplayPreferences/**', x => off ? x.abort() : x.continue())
    await r.open()
    assert((await r.now()).index === 3, 'should start from the copy on the device')
    off = false
    await r.page.waitForFunction(() => { const b = document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act="undo"]'); return b && !b.hidden && /other device/i.test(b.textContent) }, null, { timeout: 15000 })
        .catch(() => { throw new Error('the newer place on the server is not offered') })
    await r.close(); await sleep(300)
    assert(JSON.parse((await r.server.get()).position).narration.entry === map.entries[far].key, 'the newer place was overwritten')
    await r.open()
    assert((await r.now()).index === far, 'the next opening should use the newer place')
})
await test('no connection while opening: "go there" goes there; reading on saves the new place', async () => {
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify(place(far)) }, local: JSON.stringify(place(3, { updated: '2026-12-01T10:00:00.000Z' })) })
    let off = true
    await r.page.route('**/DisplayPreferences/**', x => off ? x.abort() : x.continue())
    await r.open(); off = false
    await r.page.waitForFunction(() => /other device/i.test(document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act="undo"]:not([hidden])')?.textContent ?? ''), null, { timeout: 15000 })
    await r.page.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act="undo"]').click())
    await r.page.waitForFunction(i => window.reader().engine.index === i, far, { timeout: 5000 })
    await r.page.evaluate(() => window.reader().engine.play()); await sleep(1500); await r.close(); await sleep(300)
    const p = JSON.parse((await r.server.get()).position)
    assert(p.updated > '2026-12-21' && p.narration.time > map.entries[far].begin, 'reading on was not saved')
})
await test('replaced by an edition with shorter audio: finds the sentence, not the end of the book', async () => {
    const p = place(20); p.narration.time = 99999
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify(p) } })
    await r.open()
    const now = await r.now()
    assert(now.index === 20 && now.time < map.entries[20].end, `at sentence ${now.index}, ${now.time} s`)
})
await test('replaced by an edition with other sentence marks and shorter audio: same part of the text, and play starts there', async () => {
    const p = place(20, { fraction: 0.85 }); p.narration = { track: p.narration.track, time: 99999, entry: 'OEBPS/gone.xhtml#nowhere' }
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify(p) } })
    await r.open()
    const a = await r.now()
    assert(Math.abs(a.fraction - 0.85) < 0.12, `text opened at ${a.fraction}`)
    await r.page.evaluate(() => window.reader().engine.play()); await sleep(1200)
    const b = await r.now()
    assert(b.entrySection === a.section, `the page shows section ${a.section}, the voice reads section ${b.entrySection}`)
})
await test('read as a plain ebook before it became a read-along: play starts on the page that is shown', async () => {
    const r = await reader('readalong-fixture', { before: { position: JSON.stringify({ v: 1, updated: '2026-12-20T10:00:00.000Z', fraction: 0.6 }) } })
    await r.open()
    const a = await r.now()
    assert(a.section > 0, `opened in section ${a.section}`)
    await r.page.evaluate(() => window.reader().engine.play()); await sleep(1200)
    const b = await r.page.evaluate(() => { const r = window.reader(); const el = r.view.renderer.getContents()[0].doc.querySelector('.gra-active'); return { section: r.engine.entry.section, seen: !!el && r.view.lastLocation.range.intersectsNode(el) } })
    assert(b.section === a.section && b.seen, `page in section ${a.section}, voice in section ${b.section}, sentence visible: ${b.seen}`)
})
await test('damaged places never keep a book from opening', async () => {
    const all = ['{not json', 'null', '[]', '"x"', '{"v":1}', JSON.stringify({ v: 1, cfi: 'epubcfi(/6/9998!/4/2)', fraction: 0.4 }), JSON.stringify({ v: 1, cfi: 'epubcfi(((', fraction: 7 }),
        JSON.stringify({ v: 1, fraction: 'x', narration: { track: 5, time: 'a' } }), JSON.stringify({ v: 1, narration: { track: map.tracks[0].path, time: 1e12, entry: 7 } }), JSON.stringify({ v: 'one', fraction: 0.2 })]
    for (const position of all) for (const name of ['readalong-fixture', 'plain-fixture']) {
        const r = await reader(name, { before: { position }, local: position })
        await r.open().catch(e => { throw new Error(`${name} with ${position}: ${e.message}`) })
        await browser.contexts().at(-1).close()
    }
    return `${all.length * 2} openings`
})
await test('settings that make no sense fall back one by one, the good ones stay', async () => {
    const r = await reader('readalong-fixture', { settings: JSON.stringify({ theme: 'neon', fontScale: 'big', lineHeight: null, margin: -50, flow: 'sideways', columns: 99, justify: 'yes', follow: 0, highlight: 7, speed: 'fast', skipBack: 'abc', skipFwd: 30, rewind: true, fromLater: 1 }) })
    await r.open()
    const { prefs: p, rate } = await r.now()
    assert(p.theme === 'paper' && p.fontScale === 1 && p.lineHeight === 1.5 && p.flow === 'paginated' && p.columns === 1 && p.highlight === 'all' && p.skipBack === 15 && p.speed === 1 && rate === 1, JSON.stringify(p))
    assert(p.skipFwd === 30, 'a good setting was lost')
    const label = await r.page.evaluate(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('[data-act="back"]').getAttribute('aria-label'))
    assert(label === 'Back 15 seconds', label)
    await r.page.evaluate(() => window.reader().setPref('theme', 'night')); await sleep(100)
    assert(await r.page.evaluate(() => JSON.parse(localStorage.getItem('gold-readalong:prefs')).fromLater) === 1, 'a setting of a later version was dropped')
})
console.log(`${count - bad}/${count} passed`)
await browser.close(); server.kill()
process.exit(bad ? 1 : 0)
