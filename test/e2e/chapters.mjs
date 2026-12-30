// Where chapters begin: an opening that is not in the book, and pauses with "Chapter Two" between the chapters.
//   node test/e2e/chapters.mjs [--only text]        (test/fixtures/make-fixtures.mjs first)
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), port = 18700 + Math.floor(Math.random() * 90), BASE = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', join(root, 'test/fixtures/out'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', ok))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
let bad = 0, n = 0
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    n++
    try { const x = await Promise.race([fn(), sleep(90000).then(() => { throw new Error('hung') })]); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) }
    catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, 4).join('\n       ')}`) }
    await Promise.all(browser.contexts().map(c => c.close().catch(() => {})))
}
const TAP = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
async function open(book = 'announced-fixture', prefs) {
    const ctx = await browser.newContext(TAP), page = await ctx.newPage(), errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${BASE}/dev/harness.html?user=u${Math.random()}&server=1`)
    if (prefs) await page.evaluate(p => localStorage.setItem('gold-readalong:prefs', JSON.stringify(p)), prefs)
    await page.waitForFunction(() => window.__ready)
    await page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), book)
    await page.waitForFunction(() => window.reader()?.view?.lastLocation && document.getElementById('goldReadAlong').shadowRoot.querySelector('.loading').hidden)
    const look = () => page.evaluate(() => { const r = window.reader(), s = document.getElementById('goldReadAlong').shadowRoot, c = r.view.renderer.getContents()[0], e = r.engine
        return { at: e.position?.global ?? null, page: c.index, marked: c.doc?.querySelector('.gra-active')?.id ?? null, entry: e.entry?.parId, playing: e.playing, status: s.querySelector('.status').textContent, chapter: s.querySelector('.chapter')?.textContent, first: r.view.lastLocation?.range?.startContainer?.ownerDocument === c.doc } })
    const lines = await page.evaluate(() => window.reader().timeline.entries.map(e => ({ id: e.parId, section: e.section, b: e.begin, e: e.end, lead: !!e.lead, unsure: !!e.unsure, audioOnly: e.audioOnly })))
    const until = async (what, ok, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) { const s = await look(); if (ok(s)) return s } throw new Error(`${what}: ${JSON.stringify(await look())}`) }
    const seek = t => page.evaluate(async t => { const e = window.reader().engine; await e.seekGlobal(t); await e.play() }, t)
    return { page, errors, look, lines, line: id => lines.find(l => l.id === id), until, seek, $: s => page.locator(`#goldReadAlong ${s}`) }
}

await test('the voice runs into the next chapter: its page is there as soon as the last line is over', async () => {
    const p = await open(), last = p.line('n1-s7'), next = p.line('n2-s0'); assert(next.b - last.e > 4.5, 'the fixture has no pause')
    await p.seek(last.b + 0.3); await p.until('the last line is not marked', s => s.marked === 'n1-s7' && s.page === 0)
    const s = await p.until('the page stayed', s => s.page === 1); assert(s.at - last.e < 0.6, `${(s.at - last.e).toFixed(2)} s late`); assert(s.at >= last.e - 0.1, 'too early')
    await sleep(500); const q = await p.look(); assert(q.marked === null && /Two/.test(q.chapter), q)
    const t = await p.until('the first line is not marked', s => s.marked === 'n2-s0'); assert(t.at >= next.b - 0.1 && t.at < next.b + 0.5, [t.at, next.b]); assert(!p.errors.length, p.errors); return `${(s.at - last.e).toFixed(2)} s after the last line`
})
await test('the button "next chapter" begins with the first line, not with the pause; back again as well', async () => {
    const p = await open(), first = p.line('n2-s0'); await p.seek(9); await p.until('no sound', s => s.at > 9.2)
    await p.$('[data-act=nextChapter]').first().tap(); let s = await p.until('no page', s => s.page === 1, 3000); assert(Math.abs(s.at - first.b) < 1, [s.at, first.b]); await p.until('not marked', s => s.marked === 'n2-s0', 3000)
    await p.$('[data-act=nextChapter]').first().tap(); s = await p.until('no page', s => s.page === 2, 3000); assert(Math.abs(s.at - p.line('n3-s0').b) < 1, s)
    await p.$('[data-act=prevChapter]').first().tap(); s = await p.until('no page', s => s.page === 1, 3000); assert(Math.abs(s.at - first.b) < 1.2, s)
})
await test('a chapter from the contents: the page does not wait for the sound, and does not come back later', async () => {
    const p = await open(); await p.seek(9); await p.until('no sound', s => s.at > 9.2)
    // the sound takes two seconds to arrive, as on a phone
    await p.page.evaluate(() => { const e = window.reader().engine, seek = e.seekEntry.bind(e); e.seekEntry = async i => { const r = seek(i); await new Promise(ok => setTimeout(ok, 2000)); return r } })
    await p.$('header [data-act=toc]').tap(); await sleep(250); const t = Date.now(); await p.$('.toc-list a').nth(2).tap(); await p.until('no page', s => s.page === 2, 1500); const wait = Date.now() - t
    await p.page.evaluate(() => window.reader().view.renderer.goTo({ index: 1, anchor: 0 })); await sleep(2500); const s = await p.look(); assert(s.page === 1, `thrown back to page ${s.page}`); return `${wait} ms`
})
await test('the opening: nothing is marked, the reader says when the text begins, and a line that is not sure stays unmarked', async () => {
    const p = await open(), one = p.line('n1-s0'), two = p.line('n1-s1'); assert(one.unsure && p.line('n1-s0-before0').audioOnly, 'the fixture is different')
    await p.seek(0); let s = await p.until('it does not say so', s => /^Opening\. The text begins in 0:0\d\.$/.test(s.status)); assert(s.marked === null && s.page === 0, s); if (arg('shot')) await p.page.screenshot({ path: arg('shot') })
    s = await p.until('the first line did not come', s => s.entry === 'n1-s0'); await sleep(300); s = await p.look(); assert(s.marked === null && /Opening/.test(s.status), s)
    s = await p.until('no line', s => s.marked === 'n1-s1'); assert(s.at >= two.b - 0.1 && s.at < two.b + 0.5, [s.at, two.b]); await sleep(300); assert((await p.look()).status === '', await p.look())
    await p.seek(1); await p.until('no opening', s => /Opening/.test(s.status)); await p.page.evaluate(() => window.reader().engine.pause()); await sleep(400); assert(!/Opening/.test((await p.look()).status), 'still there while paused'); assert(!p.errors.length, p.errors)
})
await test('a tap on the first line plays the line, not the opening', async () => {
    const p = await open(); await p.page.evaluate(() => window.reader().view.renderer.goTo({ index: 0, anchor: 0 })); await sleep(400)
    const spot = await p.page.evaluate(() => { const d = window.reader().view.renderer.getContents()[0].doc, f = d.defaultView.frameElement.getBoundingClientRect(), q = d.getElementById('n1-s0').getClientRects()[0]; return { x: f.left + q.left + q.width / 2, y: f.top + q.top + q.height / 2 } })
    await p.page.touchscreen.tap(spot.x, spot.y); const s = await p.until('no sound', s => s.playing && s.at > 1); assert(s.at >= p.line('n1-s0').b - 0.1, s)
})
await test('sleep timer "end of the chapter": it stops before the next one is announced', async () => {
    const p = await open(), end = p.line('n1-s7').e; await p.seek(end - 3); await p.until('no sound', s => s.at > end - 2.8); await p.$('[data-act=sleep]').first().tap(); await p.$('[data-sleep=chapter]').tap()
    const s = await p.until('it went on', s => !s.playing, 8000); assert(Math.abs(s.at - end) < 0.6, [s.at, end])
})
await test('pages turned by hand at the end of a chapter are left alone', async () => {
    const p = await open(), last = p.line('n1-s7'); await p.seek(last.b); await p.until('no sound', s => s.marked === 'n1-s7'); await p.page.evaluate(() => { const r = window.reader(); r.view.renderer.goTo({ index: 2, anchor: 0 }) }); await p.$('[data-act=nextPage]').first().click({ force: true }).catch(() => {})
    await sleep(300); const before = (await p.look()).page; await p.until('the pause did not come', s => s.at > last.e + 0.8); assert((await p.look()).page === before, [before, await p.look()])
})
await test('the screen was off: the page of the voice is there when it comes on again', async () => {
    const p = await open(); await p.seek(9); await p.until('no sound', s => s.at > 9.2)
    const screen = on => p.page.evaluate(on => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => on ? 'visible' : 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) }, on)
    await screen(false); await p.page.evaluate(() => window.reader().view.renderer.goTo({ index: 2, anchor: 0 })); await sleep(200); await screen(true); await p.until('another page', s => s.page === 0 && s.marked, 1200)
    // a page looked up by hand: still there after a glance at something else, forgotten after a long time in the dark
    await p.page.evaluate(() => window.reader().view.renderer.goTo({ index: 2, anchor: 0 })); await screen(false); await sleep(300); await screen(true); await sleep(1500); assert((await p.look()).page === 2, 'a glance away')
    await p.page.evaluate(() => { const now = Date.now; window.__later = 0; Date.now = () => now() + window.__later }); await screen(false); await p.page.evaluate(() => { window.__later = 60e3 }); await screen(true); await p.until('still there after a long time', s => s.page === 0 && s.marked, 3000)
})
const GONE = '**/Download*'
await test('no connection at the end of the chapter: the next one is there already', async () => {
    const p = await open(), last = p.line('n1-s7'); await p.seek(last.b - 3); await p.until('no sound', s => s.at > last.b - 2.8); await sleep(2200); await p.page.route(GONE, r => r.abort())
    const s = await p.until('the page stayed', s => s.page === 1); assert(s.at - last.e < 0.6, s); await p.until('not marked', s => s.marked === 'n2-s0')
})
await test('a chapter that cannot be loaded: the reader says so, the old page still works, and it comes with the connection', async () => {
    const p = await open(); await p.seek(9); await p.until('no sound', s => s.at > 9.2 && s.marked); await p.page.route(GONE, r => r.abort())
    await p.page.evaluate(() => { const r = window.reader(); r.engine.seekEntry(r.timeline.firstOfSection(2)) }); let s = await p.until('it says nothing', s => /could not be loaded/.test(s.status), 5000); assert(s.page === 0 && s.first, s)
    await p.page.evaluate(() => window.reader().view.renderer.goTo({ index: 0, anchor: 0 })); assert((await p.look()).page === 0); await p.page.unroute(GONE); s = await p.until('it did not come', s => s.page === 2 && s.marked, 6000); assert(!/could not/.test(s.status), s); assert(!p.errors.length, p.errors)
})
await test('the book was replaced on the server while it is open: it says what to do', async () => {
    const p = await open(); await p.seek(9); await p.until('no sound', s => s.at > 9.2)
    await p.page.route(GONE, r => { const [, a, b] = /bytes=(\d+)-(\d+)/.exec(r.request().headers().range ?? '') ?? [0, 0, 0], n = +b - +a + 1; r.fulfill({ status: 206, headers: { 'content-range': `bytes ${a}-${b}/123456`, 'content-type': 'application/epub+zip' }, body: Buffer.alloc(n, 7) }) })
    await p.page.evaluate(() => { const r = window.reader(); r.engine.seekEntry(r.timeline.firstOfSection(2)) }); await p.until('it says nothing', s => /was replaced on the server/.test(s.status), 6000); await sleep(3500); assert(/was replaced/.test((await p.look()).status), await p.look())
})
await browser.close(); server.kill()
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
