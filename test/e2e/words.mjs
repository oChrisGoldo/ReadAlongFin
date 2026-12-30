// The single word: it is marked while it is spoken, the page turns when the voice is on the next one, and a page that
// somebody turned by hand stays where it is.
//   node test/e2e/words.mjs [--only text]
// The books are made from the same recording: one with word times, one without.
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdirSync, openAsBlob, writeFileSync } from 'node:fs'
import { BlobReader, TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), port = 18300 + Math.floor(Math.random() * 90), BASE = `http://127.0.0.1:${port}`
const shots = arg('shots', `${DEV}\\logs\\shots-words`); mkdirSync(shots, { recursive: true })
const folder = arg('books', `${DEV}\\work\\wordsbooks`)
{   // the same book with a list of people: two are known from "earlier", two come up in the story, one of them at its end
    const z = new ZipReader(new BlobReader(await openAsBlob(join(folder, 'The Velveteen Rabbit (words).epub')))), all = (await z.getEntries()).filter(e => !e.directory), w = new ZipWriter(new Uint8ArrayWriter())
    for (const e of all) await w.add(e.filename, new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())), e.filename === 'mimetype' ? { level: 0 } : {})
    const story = all.find(e => /-h-0\..*xhtml$/.test(e.filename)).filename, first = all.find(e => /wrap0000\.xhtml$/.test(e.filename)).filename
    await w.add('META-INF/who.json', new TextReader(JSON.stringify({ v: 1, model: 'a test', chapters: [first, story], people: [
        { name: 'Velveteen Rabbit', also: [[0, 'Bunny'], [1, 'SECRET NAME']], notes: [[0, 'A toy stuffed with sawdust.'], [1, 'SECRET of the Rabbit']] }, { name: 'Timothy', also: [], notes: [[0, 'A jointed wooden lion.'], [0, 'Pretends to be important.'], [0, 'Was made by soldiers.']] },
        { name: 'Skin Horse', also: [], notes: [[1, 'SECRET of the horse']] }, { name: 'Zebedee', also: [], notes: [[1, 'SECRET of somebody who comes later']] }, { name: 'Nana', also: [], notes: [[1, 'SECRET of Nana']] }] })))
    writeFileSync(join(folder, 'The Velveteen Rabbit (people).epub'), await w.close()); await z.close()
}
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', arg('books', `${DEV}\\work\\wordsbooks`), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', ok))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const WORDS = 'The Velveteen Rabbit (words)', OLD = 'The Velveteen Rabbit (readaloud)', PEOPLE = 'The Velveteen Rabbit (people)'
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
let bad = 0, n = 0
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    n++
    try { const x = await Promise.race([fn(), sleep(110000).then(() => { throw new Error('hung') })]); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) }
    catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, +arg('lines', 4)).join('\n       ')}`) }
    await Promise.all(browser.contexts().map(c => c.close().catch(() => {})))
}
const PHONE = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const DESK = { viewport: { width: 1280, height: 860 } }

async function open(device, book, { prefs } = {}) {
    const ctx = await browser.newContext(device), page = await ctx.newPage(), errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/404|503|ERR_/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${BASE}/dev/harness.html?user=u${Math.random()}&server=1`)
    if (prefs) await page.evaluate(p => localStorage.setItem('gold-readalong:prefs', JSON.stringify(p)), prefs)
    await page.waitForFunction(() => window.__ready)
    await page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), book)
    await page.waitForFunction(() => window.reader()?.view?.lastLocation && document.getElementById('goldReadAlong').shadowRoot.querySelector('.loading').hidden)
    const cdp = await ctx.newCDPSession(page), $ = sel => page.locator(`#goldReadAlong ${sel}`)
    const p = {
        ctx, page, errors, $,
        look: () => page.evaluate(() => {
            const r = window.reader(), now = r.view.renderer.getContents()[0], s = document.getElementById('goldReadAlong').shadowRoot, stage = s.querySelector('.stage').getBoundingClientRect(), f = now.doc.defaultView.frameElement.getBoundingClientRect()
            const shown = q => { const b = q.getBoundingClientRect(), x = b.left + b.width / 2 + f.left, y = b.top + b.height / 2 + f.top; return b.width > 0 && x > stage.left && x < stage.right && y > stage.top && y < stage.bottom }
            const mark = [...now.doc.defaultView.CSS.highlights.get('gra-word') ?? []][0], at = r.spoken.range
            return {
                word: mark?.toString() ?? null, wordShown: mark ? shown(mark) : null, spokenShown: at ? shown(at) : null, spoken: r.spoken.word, time: r.engine.position?.time, index: r.engine.index, section: now.index, away: r.away,
                sentence: now.doc.querySelector('.gra-active')?.id ?? null, sentenceText: now.doc.querySelector('.gra-active')?.textContent ?? null, page: r.view.renderer.page, pages: r.view.renderer.pages, start: Math.round(r.view.renderer.start), playing: r.engine.playing, button: !s.querySelector('[data-act=resume]').hidden,
            }
        }),
        run: (f, a) => page.evaluate(f, a),
        until: async (f, what, ms = 20000) => { for (const end = Date.now() + ms; ;) { const l = await p.look(); if (f(l)) return l; if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(l)}`); await sleep(30) } },
        async swipe(by) {
            const y = 420, x = by > 0 ? 330 : 80, to = by > 0 ? 60 : 350
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
            for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (to - x) * i / 8, y }] }); await sleep(16) }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
            await sleep(450)
        },
        /** Sentences that begin on one page and end on another: [entry, first word there], in this chapter from here on. */
        crossing: () => page.evaluate(() => {
            const r = window.reader(), now = r.view.renderer.getContents()[0], size = r.view.renderer.size, out = [], paged = !r.view.renderer.scrolled
            const f = now.doc.defaultView.frameElement.getBoundingClientRect(), pageOf = b => Math.floor((b.left + b.width / 2) / size)
            for (const [i, e] of r.timeline.entries.entries()) {
                if (e.section !== now.index || !/storyteller:matched/.test(e.type)) continue
                const el = now.doc.getElementById(e.fragment), q = el && [...el.getClientRects()].filter(b => b.width > 2)
                if (paged && q?.length > 2 && pageOf(q[0]) !== pageOf(q.at(-1))) out.push(i)
            }
            return out
        }),
    }
    return p
}
/** Start with a sentence in the middle of the story. */
const from = async (p, index, rate = 1) => {
    await p.run(async ([i, rate]) => { const r = window.reader(); r.engine.setRate(rate); await r.engine.playEntry(i); await r.showEntry(i, { force: true }) }, [index, rate])
    await p.until(l => l.playing && l.sentence, 'does not play')
}
const middle = p => p.run(() => { const r = window.reader(), list = r.timeline.entries; return list.findIndex((e, i) => i > list.length * 0.3 && /storyteller:matched/.test(e.type) && e.end - e.begin > 4) })
const normal = s => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

for (const [label, device] of [['phone', PHONE], ['desk', DESK]]) await test(`${label}: every word is marked when it is spoken, inside the marked sentence`, async () => {
    const p = await open(device, WORDS)
    await from(p, await middle(p))
    const seen = []
    for (const end = Date.now() + 14000; Date.now() < end; await sleep(25)) {
        const l = await p.look()
        if (!l.word) continue
        assert(normal(l.sentenceText ?? '').includes(normal(l.word)), l)
        assert(l.word === l.spoken.text && l.spoken.exact && l.time >= l.spoken.at - 0.01, l)
        if (seen.at(-1)?.word !== l.word) seen.push({ word: l.word, late: l.time - l.spoken.at })
    }
    assert(seen.length > 20, `only ${seen.length} words in 14 s`)
    const late = seen.slice(1).map(s => s.late).sort((a, b) => a - b), usual = late[late.length >> 1]
    assert(usual < 0.12, `marked ${usual.toFixed(3)} s late`)
    await p.page.screenshot({ path: join(shots, `${label}-word.png`) })
    assert(!p.errors.length, p.errors)
    return `${seen.length} words, usually ${(usual * 1000).toFixed(0)} ms after they begin; "${seen.slice(0, 6).map(s => s.word).join(' ')}"`
})

await test('the times are the ones in the book, at double speed as well', async () => {
    const p = await open(PHONE, WORDS)
    await from(p, await middle(p), 2)
    let words = 0, last = null
    for (const end = Date.now() + 8000; Date.now() < end; await sleep(20)) {
        const l = await p.look()
        if (l.spoken?.exact && l.spoken.at !== last) { words++; last = l.spoken.at; assert(l.time >= l.spoken.at - 0.01 && l.time < l.spoken.at + 2.5, l) }
    }
    assert(words > 25, words)
    return `${words} words in 8 s`
})

for (const [label, device, book] of [['with word times', PHONE, WORDS], ['with word times, two columns', { viewport: { width: 1500, height: 700 } }, WORDS], ['without word times', PHONE, OLD]]) await test(`the page turns in the middle of a sentence, ${label}`, async () => {
    const p = await open(device, book, { prefs: { fontScale: 1.3, columns: /two/.test(label) ? 2 : 1 } })
    await from(p, await middle(p))
    await p.run(() => window.reader().engine.pause())
    const all = await p.crossing()
    if (!all.length && /two/.test(label)) return 'no sentence crosses the pages of this layout'
    assert(all.length, 'no sentence crosses a page here')
    let checked = 0
    for (const i of all.slice(0, 3)) {
        await from(p, i)
        const first = await p.look(); assert(first.spokenShown, first)
        // until the sentence is over: wherever the voice is, is on the page
        let turned = null, off = 0, worst = 0
        for (; ;) {
            const l = await p.look()
            if (l.index !== i || !l.playing) break
            if (l.start !== first.start && !turned) turned = l
            if (l.spokenShown === false) { off ||= Date.now(); worst = Math.max(worst, Date.now() - off) } else off = 0
            await sleep(20)
        }
        assert(turned, `sentence ${i} went over the page end without a turn`)
        assert(worst < 500, `the spoken word was off the page for ${worst} ms`)
        if (/with word times/.test(label)) assert(turned.spoken.exact, turned)
        checked++
    }
    assert(!p.errors.length, p.errors)
    return `${checked} sentences`
})

for (const [label, turn] of [['with the button', p => p.$('[data-act=nextPage]').evaluate(b => b.click())], ['with a finger', p => p.swipe(1)], ['with the arrow key', p => p.page.keyboard.press('ArrowRight')]]) await test(`a page turned by hand ${label} stays while it plays`, async () => {
    const p = await open(PHONE, WORDS)
    await from(p, await middle(p))
    const before = await p.look()
    await turn(p); await sleep(300); await turn(p); await sleep(300); await turn(p); await sleep(600)
    const there = await p.look()
    assert(there.start !== before.start && there.away && there.playing, there)
    // well beyond the six seconds after which it used to jump back, and over several sentences
    for (const end = Date.now() + 14000; Date.now() < end; await sleep(100)) { const l = await p.look(); assert(l.start === there.start && l.section === there.section && l.playing, [there, l]); assert(l.button, l) }
    const l = await p.look(); assert(l.index > before.index, 'the voice went on')
    // and the button brings it back
    await p.$('[data-act=resume]').click(); const back = await p.until(l => l.spokenShown && !l.away && !l.button, 'did not come back')
    await sleep(3000); const after = await p.look(); assert(after.spokenShown && !after.away, after)
    assert(!p.errors.length, p.errors)
    return `stayed on page ${there.page} while the voice went from sentence ${before.index} to ${l.index}; back on ${back.page}`
})

await test('one page ahead: when the voice arrives there it is followed again', async () => {
    const p = await open(PHONE, WORDS)
    await from(p, await middle(p), 2)
    const before = await p.look()
    await p.swipe(1)
    const there = await p.look(); assert(there.start !== before.start && there.away, there)
    await p.until(l => !l.away && l.spokenShown && l.start === there.start, 'the voice did not arrive', 60000)
    const next = await p.until(l => l.start !== there.start, 'the page did not turn afterwards', 60000)
    assert(next.spokenShown && !next.away, next)
    return `page ${before.page}, by hand ${there.page}, then by itself ${next.page}`
})

await test('looking back a page: it stays, and play after a pause returns to the voice', async () => {
    const p = await open(PHONE, WORDS)
    await from(p, await middle(p))
    await p.swipe(-1); await p.swipe(-1)
    const there = await p.look(); assert(there.away, there)
    await sleep(8000); let l = await p.look(); assert(l.start === there.start && l.button, l)
    await p.$('.play').click(); await sleep(500); l = await p.look(); assert(!l.playing && !l.button && l.start === there.start, l)
    await p.$('.play').click(); l = await p.until(l => l.playing && l.spokenShown && !l.away, 'play did not return to the voice')
})

await test('a chapter chosen from the contents, a tap on a line: the voice comes along and is followed', async () => {
    const p = await open(PHONE, WORDS)
    await from(p, await middle(p)); await p.swipe(1); await p.swipe(1); assert((await p.look()).away)
    const spot = await p.run(() => { const r = window.reader(), now = r.view.renderer.getContents()[0], f = now.doc.defaultView.frameElement.getBoundingClientRect(); for (const e of r.timeline.entries) { if (e.section !== now.index) continue; const b = now.doc.getElementById(e.fragment)?.getClientRects()[0]; if (b && b.left + f.left > 20 && b.left + f.left < innerWidth - 80 && b.top + f.top > 120 && b.top + f.top < innerHeight - 320) return { x: b.left + f.left + 20, y: b.top + f.top + b.height / 2, index: e.index } } })
    await p.page.touchscreen.tap(spot.x, spot.y)
    const l = await p.until(l => Math.abs(l.index - spot.index) <= 1 && l.playing && l.spokenShown && !l.away, 'the tap was not followed')
    return `sentence ${l.index}`
})

await test('scrolling layout: the text follows the voice, and stays when it is scrolled away', async () => {
    const p = await open(PHONE, WORDS, { prefs: { flow: 'scrolled' } })
    await from(p, await middle(p), 2)
    for (const end = Date.now() + 9000; Date.now() < end; await sleep(100)) await p.look()
    let l = await p.look(); assert(l.spokenShown && !l.away, l)
    for (let i = 0; i < 4; i++) await p.run(() => { const r = window.reader().view.renderer; return r.next(500) }); await sleep(900)
    const there = await p.look(); assert(!there.spokenShown && there.away, there)
    await sleep(7000); l = await p.look(); assert(Math.abs(l.start - there.start) < 4 && l.button, [there, l])
    assert(!p.errors.length, p.errors)
})

await test('settings: the word mark can be switched off and gets its own color; an old book does not offer it', async () => {
    const p = await open(PHONE, WORDS)
    await from(p, await middle(p))
    await p.$('[data-act=settings]').click()
    const css = () => p.run(() => [...window.reader().view.renderer.getContents()[0].doc.querySelectorAll('style')].map(s => s.textContent).join('\n').match(/::highlight\(gra-word\)[^}]*/)?.[0] ?? null)
    assert(/background-color/.test(await css()), await css())
    await p.$('.settings [data-word=blue]').click(); assert(/#4596e6/.test(await css()), await css())
    await p.$('.settings').screenshot({ path: join(shots, 'settings.png') })
    await p.$('.settings [name=words]').click(); assert(await css() === null, await css())
    assert(await p.$('.word-row').isHidden(), 'color without a mark'); assert((await p.run(() => window.reader().prefs)).words === false)
    await p.ctx.close()
    const q = await open(PHONE, OLD); await q.$('[data-act=settings]').click(); assert(await q.$('.settings [name=words]').isHidden(), 'offered in a book without word times')
    await from(q, await middle(q)); await sleep(3000); const l = await q.look(); assert(l.word === null && l.spoken && !l.spoken.exact, l)
})

const tab = async p => { await p.$('header [data-act=toc]').click(); await p.$('[data-tab=who]').click(); await p.page.waitForFunction(() => document.getElementById('goldReadAlong').shadowRoot.querySelector('.who-list').children.length); return p.$('.who-list').innerText() }
await test('people: whoever has come up so far, and nothing of what is still to come', async () => {
    const p = await open(PHONE, PEOPLE)
    await from(p, await middle(p)); let t = await tab(p)
    assert(/In this chapter[\s\S]*Skin Horse[\s\S]*Has just appeared/i.test(t) && /Nana/.test(t) && /Velveteen Rabbit[\s\S]*also Bunny[\s\S]*sawdust/.test(t) && /Timothy[\s\S]*lion[\s\S]*1 more in between[\s\S]*made by soldiers/.test(t), t); assert(!/SECRET|Zebedee/.test(t), t)
    await p.page.screenshot({ path: join(shots, 'people.png') })
    await p.$('.who-all').click(); t = await p.$('.who-list').innerText(); assert(/Zebedee/.test(t) && /SECRET of the horse/.test(t), t); await p.$('.who-all').click(); t = await p.$('.who-list').innerText(); assert(!/SECRET/.test(t), t)
    // back at the beginning of the story the horse has not come up yet
    await p.run(() => window.reader().engine.pause()); await p.run(() => window.reader().view.renderer.goTo({ index: 1, anchor: 0 })); await p.$('[data-tab=contents]').click(); await p.$('[data-tab=who]').click(); await sleep(300); t = await p.$('.who-list').innerText(); assert(!/Nana/.test(t) && /Timothy/.test(t), t)
    assert(!p.errors.length, p.errors); await p.ctx.close()
    const q = await open(PHONE, WORDS); await q.$('header [data-act=toc]').click(); assert(await q.$('[data-tab=who]').isHidden(), 'offered in a book without a list')
})
await test('people: a name held in the text says who it is, with the dictionary below', async () => {
    const p = await open(PHONE, PEOPLE), touch = await p.ctx.newCDPSession(p.page)
    await from(p, await middle(p)); await p.run(() => window.reader().engine.pause())
    const at = await p.run(() => { const d = window.reader().view.renderer.getContents()[0].doc, f = d.defaultView.frameElement.getBoundingClientRect(), w = d.createTreeWalker(d.body, 4); for (let n = w.nextNode(); n; n = w.nextNode()) for (const m of n.data.matchAll(/Rabbit/g)) { const r = d.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + 6); const b = r.getBoundingClientRect(), x = b.left + b.width / 2 + f.left, y = b.top + b.height / 2 + f.top; if (x > 20 && x < innerWidth - 20 && y > 90 && y < innerHeight - 220) return { x, y } } })
    assert(at, 'no rabbit on this page'); await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }); await sleep(700); await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600)
    const t = await p.$('.meaning').innerText(); assert(/^Velveteen Rabbit[\s\S]*sawdust/.test(t) && /burrowing/.test(t) && !/SECRET/.test(t), t); await p.page.screenshot({ path: join(shots, 'person.png') }); assert(!p.errors.length, p.errors)
})

await test('word file damaged or for another text: the sentences are marked, the words are not', async () => {
    for (const how of ['{"v":1,"s":', 'shift']) {
        const p = await open(PHONE, WORDS)
        await p.run(how => {
            const r = window.reader(), load = r.book.loadText
            window.__how = how
        }, how)
        // the reader asks its loader, which is not reachable from here: take the answer apart where it is read
        await p.run(how => { const parse = JSON.parse; JSON.parse = (s, ...x) => { const o = parse(s, ...x); if (o?.v === 1 && o.s) { if (how === 'shift') for (const row of Object.values(o.s)) row[0] += 3; else throw new Error('damaged') } return o } }, how)
        await from(p, await middle(p)); await sleep(2500)
        const l = await p.look(); assert(l.sentence && l.word === null && l.spokenShown, l); assert(!p.errors.length, p.errors)
        await p.ctx.close()
    }
})

await browser.close(); server.kill()
console.log(`${n - bad} of ${n} passed`)
process.exit(bad ? 1 : 0)
