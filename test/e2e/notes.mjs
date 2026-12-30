// What 0.5 adds to a book with a text: the hold menu, highlights, notes, bookmarks, search and the listening
// screen. A real read-along on the dev server, with fingers and with a mouse.
//   node test/e2e/notes.mjs [--only text]
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), port = 18200 + Math.floor(Math.random() * 90), BASE = `http://127.0.0.1:${port}`
const shots = arg('shots', `${DEV}\\logs\\shots-050`); mkdirSync(shots, { recursive: true })
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', arg('books', `${DEV}\\work\\notesbooks`), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', ok))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const RABBIT = 'The Velveteen Rabbit (readaloud)', PLAIN = 'The Velveteen Rabbit (plain gutenberg)', PRIDE = 'Pride and Prejudice (readaloud)'
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
let bad = 0, n = 0
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    n++
    try { const x = await Promise.race([fn(), sleep(90000).then(() => { throw new Error('hung') })]); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) }
    catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, 4).join('\n       ')}`) }
    await Promise.all(browser.contexts().map(c => c.close().catch(() => {})))
    await fetch(`${BASE}/dev-api/marks`, { method: 'POST', body: '{"down":false}' })
}
const PHONE = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
const DESK = { viewport: { width: 1280, height: 860 } }

async function open(device, book, { user = `u${Math.random()}`, prefs, ctx } = {}) {
    ctx ??= await browser.newContext(device)
    const page = await ctx.newPage(), errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/404|503|ERR_/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${BASE}/dev/harness.html?user=${user}&server=1`)
    if (prefs) await page.evaluate(p => localStorage.setItem('gold-readalong:prefs', JSON.stringify(p)), prefs)
    await page.waitForFunction(() => window.__ready)
    await page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), book)
    await page.waitForFunction(() => window.reader()?.view?.lastLocation && document.getElementById('goldReadAlong').shadowRoot.querySelector('.loading').hidden)
    const cdp = await ctx.newCDPSession(page), $ = sel => page.locator(`#goldReadAlong ${sel}`)
    const p = {
        ctx, page, errors, $,
        /** The start of the story, not the title page. */
        async story(section = 1) { await page.evaluate(async i => { await window.reader().view.renderer.goTo({ index: i, anchor: 0 }) }, section); await sleep(500) },
        /** Words on the screen now, as places for a finger. */
        words: () => page.evaluate(() => {
            const now = window.reader().view.renderer.getContents()[0], d = now.doc, f = d.defaultView.frameElement.getBoundingClientRect(), out = []
            const w = d.createTreeWalker(d.body, 4)
            for (let t = w.nextNode(); t; t = w.nextNode()) for (const m of t.data.matchAll(/[A-Za-z]{4,}/g)) {
                const r = d.createRange(); r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length)
                const q = r.getBoundingClientRect(), x = f.left + q.left + q.width / 2, y = f.top + q.top + q.height / 2
                if (q.width > 8 && x > 30 && x < innerWidth - 30 && y > 90 && y < innerHeight - 200) out.push({ word: m[0], x, y, id: t.parentElement.closest('[id]')?.id })
            }
            return out
        }),
        async hold({ x, y }, ms = 700, move = 0) {
            const at = (x, y) => [{ x, y }]
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(x, y) })
            await sleep(ms)
            for (let i = 1; i <= 5 && move; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x + move * i / 5, y) }); await sleep(16) }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
            await sleep(350)
        },
        look: () => page.evaluate(() => {
            const r = window.reader(), now = r.view.renderer.getContents()[0], s = document.getElementById('goldReadAlong').shadowRoot, f = now.doc.defaultView.frameElement.getBoundingClientRect()
            const boxes = [...now.overlayer.element.children].map(g => ({ fill: g.getAttribute('fill') ?? g.querySelector('[fill]')?.getAttribute('fill'), n: g.querySelectorAll('rect').length, dot: !!g.querySelector('circle') }))
            return { sheet: !s.querySelector('.sheet').hidden, quote: s.querySelector('.sheet .quote p').textContent, meaning: s.querySelector('.meaning').textContent, playing: r.engine?.playing ?? null, index: r.engine?.index ?? null, entry: r.engine?.entry?.fragment, section: now.index,
                selection: now.doc.getSelection().toString(), boxes, marks: r.marks.list, pill: s.querySelector('[data-act=undo]').hidden ? null : s.querySelector('[data-act=undo]').textContent, ribbon: !s.querySelector('.ribbon').hidden, view: s.querySelector('.root').dataset.view, global: r.engine?.position?.global ?? null, waiting: r.marks.waiting }
        }),
        onServer: async () => Object.values(await (await fetch(`${BASE}/dev-api/marks`)).json()).flat(),
        /** Nothing of the listening screen lies on top of something else, or outside of its place. */
        tidy: () => page.evaluate(() => {
            const s = document.getElementById('goldReadAlong').shadowRoot, box = q => s.querySelector(q).getBoundingClientRect(), all = [['cover', '.listen .cover > *'], ['name', '.listen .name'], ['by', '.listen .by'], ['chapter', '.listen .which'], ['bar', '.scrub input'], ['play', '.main .play'], ['speed', '.controls select'], ['times', '.time-left']].map(([n, q]) => [n, box(q)])
            const wrong = []
            for (const [i, [n, a]] of all.entries()) { if (a.width < 8 || a.left < 0 || a.right > innerWidth || a.top < 0 || a.bottom > innerHeight) wrong.push(`${n} outside`); for (const [m, b] of all.slice(i + 1)) if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) wrong.push(`${n} over ${m}`) }
            return wrong.join(', ')
        }),
        visible: words => page.evaluate(q => { const { range } = window.reader().view.lastLocation; return range.toString().replace(/\s+/g, ' ').includes(q) }, words),
        shot: name => page.screenshot({ path: join(shots, `${name}.png`) }),
        close: async () => { await $('[data-act=close]').first().click(); await page.waitForFunction(() => !document.getElementById('goldReadAlong')) },
    }
    return p
}
const wipe = async p => { for (const m of (await p.look()).marks) await p.page.evaluate(id => window.reader().marks.remove(id), m.id); await p.page.evaluate(() => window.reader().marks.sync()) }
/** A highlight on this page, made with a finger. */
async function mark(p, color = 'green', pick = w => w.length >> 1) {
    const words = (await p.words()).filter(w => w.id), w = words[pick(words)]
    await p.hold(w)
    const quote = (await p.look()).quote
    await p.$(`.sheet [data-color=${color}]`).tap()
    await sleep(250)
    return { w, quote }
}

await test('leaving a chapter before it has come up, while the page gets its look: no error', async () => {
    const p = await open(PHONE, RABBIT)
    await p.page.evaluate(async () => {
        const r = window.reader().view.renderer, n = r.sections.length, wait = ms => new Promise(ok => setTimeout(ok, ms))
        for (let i = 0; i < 60; i++) {
            r.goTo({ index: i % n, anchor: i % 3 ? 0 : 0.5 }).catch(() => {}); r.setStyles(['', 'p { color: inherit }'])
            await wait(i % 4 * 7)
            if (i % 5 === 0) r.next().catch(e => console.error(`next: ${e.message}`))
        }
        await wait(400) // the turning of a page is over by then
        for (const i of [5, 3, 1]) r.goTo({ index: i, anchor: 0 }).catch(() => {}) // three taps in the list of contents: the last one counts
    })
    await sleep(600); assert(!p.errors.length, [p.errors.length, ...new Set(p.errors)])
    const at = await p.page.evaluate(() => { const r = window.reader().view.renderer, c = r.getContents(); return { n: r.sections.length, shown: c.map(x => x.index), text: c[0]?.doc?.body?.textContent.trim().slice(0, 60), page: r.page, pages: r.pages } })
    assert((await p.words()).length > 20 && at.shown[0] === 1, at)
})
await test('scrolling: before the first page and after the last one there is nothing, and turning pages goes on working', async () => {
    const p = await open(DESK, RABBIT, { prefs: { flow: 'scrolled' } })
    const at = await p.page.evaluate(async () => {
        const r = window.reader().view.renderer, last = r.sections.length - 1, out = [], where = () => `${r.getContents()[0].index}:${r.start > 5 ? 'on' : 'top'}`
        const turn = by => Promise.race([r[by]().then(() => 'done', e => e.message), new Promise(ok => setTimeout(ok, 2000, 'hung'))])
        await r.goTo({ index: 0, anchor: 0 }); out.push(await turn('prev'), where()); await turn('next'); out.push(where())
        await r.goTo({ index: last, anchor: 1 }); for (let i = 0; i < 3; i++) out.push(await turn('next')); out.push(where().split(':')[0] == last)
        await r.goTo({ index: 3, anchor: 0 }); out.push(where()); return out
    })
    assert(at[0] === 'done' && at[1] === '0:top' && at[2] !== '0:top', at); assert(at.slice(3, 6).every(x => x === 'done') && at[6] === true && at[7] === '3:top', at)
})
await test('finger: hold opens the menu for the sentence and the word, and nothing else happens', async () => {
    const p = await open(PHONE, RABBIT); await p.story()
    const words = await p.words(), w = words.find(w => /^rabbits?$/i.test(w.word)) ?? words[10], before = await p.look()
    await p.hold(w); await sleep(300)
    const a = await p.look(); await p.shot('phone-menu')
    assert(a.sheet, 'no menu'); assert(!a.playing && a.index === before.index && a.section === before.section, 'the hold did something else')
    assert(a.selection === '', `the phone's own selection: ${a.selection}`)
    assert(a.quote.includes(w.word), [w.word, a.quote]); assert(/^rabbit/i.test(w.word) ? /burrowing/.test(a.meaning) : true, a.meaning)
    assert(!p.errors.length, p.errors)
    // a tap beside it only closes it
    await p.page.touchscreen.tap(words[2].x, words[2].y); await sleep(500)
    const b = await p.look(); assert(!b.sheet && !b.playing, 'the tap that closes the menu also played')
    return `"${w.word}": ${a.meaning.slice(0, 40)}`
})
await test('finger: a short tap still plays at once, a swipe still turns the page', async () => {
    const p = await open(PHONE, RABBIT); await p.story()
    const w = (await p.words()).filter(w => w.id).at(-3)
    await p.page.touchscreen.tap(w.x, w.y); await sleep(700)
    const a = await p.look(); assert(a.playing && !a.sheet && a.entry === w.id, a.entry + ' instead of ' + w.id)
    await p.$('.main [data-act=play]').tap()
    const from = await p.page.evaluate(() => window.reader().fraction)
    await p.hold({ x: 300, y: 400 }, 60, -200); await sleep(700)
    assert(await p.page.evaluate(() => window.reader().fraction) > from && !(await p.look()).sheet, 'the page did not turn')
})
await test('highlight: painted on its words, kept, there on another device, gone after removal, back after undo', async () => {
    const user = 'h1', p = await open(PHONE, RABBIT, { user }); await wipe(p); await p.story()
    const { w, quote } = await mark(p, 'green'); await p.shot('phone-highlight')
    let a = await p.look()
    assert(a.marks.length === 1 && a.marks[0].color === 'green' && a.marks[0].text === quote && a.marks[0].spot.cfi && a.marks[0].spot.narration, a.marks)
    const on = await p.page.evaluate(([x, y]) => { const now = window.reader().view.renderer.getContents()[0], f = now.doc.defaultView.frameElement.getBoundingClientRect(); return [...now.overlayer.element.querySelectorAll('rect')].some(r => { const [l, t, b, h] = ['x', 'y', 'width', 'height'].map(k => +r.getAttribute(k)); return x - f.left >= l && x - f.left <= l + b && y - f.top >= t && y - f.top <= t + h }) }, [w.x, w.y])
    assert(on, 'the color is not where the finger was')
    await p.page.waitForFunction(() => !window.reader().marks.waiting); assert((await p.onServer()).length === 1, 'not on the server')
    // bigger text: the color moves with the words
    await p.page.evaluate(() => window.reader().setPref('fontScale', 1.4)); await sleep(500)
    const q = await open(PHONE, RABBIT, { user }); await q.story(); await sleep(400)
    a = await q.look(); assert(a.boxes.some(b => b.fill === '#4caf6e'), a.boxes)
    const again = (await q.words()).find(x => x.word === w.word && x.id === w.id)
    await q.hold(again); await q.$('.sheet [data-do=remove]').tap(); await sleep(200)
    a = await q.look(); assert(!a.marks.length && !a.boxes.some(b => b.fill === '#4caf6e') && /Undo/.test(a.pill), a)
    await q.$('[data-act=undo]').tap(); await sleep(200)
    a = await q.look(); assert(a.marks.length === 1 && a.boxes.some(b => b.fill === '#4caf6e'), a)
    await q.page.waitForFunction(() => !window.reader().marks.waiting); assert((await q.onServer()).length === 1)
})
await test('menu: more and less, another color, a note; the note is text and nothing else', async () => {
    const p = await open(PHONE, RABBIT, { user: 'h2' }); await wipe(p); await p.story()
    const w = (await p.words()).filter(w => w.id)[6]
    await p.hold(w); const one = (await p.look()).quote
    assert(await p.$('.sheet [data-do=less]').isDisabled(), 'less than one sentence')
    await p.$('.sheet [data-do=more]').tap(); const two = (await p.look()).quote; assert(two.length > one.length && two.startsWith(one), [one, two])
    await p.$('.sheet [data-do=less]').tap(); assert((await p.look()).quote === one)
    await p.$('.sheet [data-do=more]').tap(); await p.$('.sheet [data-do=note]').tap()
    const evil = 'Look: <img src=x onerror="window.__evil=1"> “ok”\nsecond line'
    await p.$('.note-editor textarea').fill(evil); await p.shot('phone-note'); await p.$('.note-editor [type=submit]').tap(); await sleep(200)
    let a = await p.look(); assert(a.marks.length === 1 && a.marks[0].note === evil && a.marks[0].text === two && a.boxes.some(b => b.dot), a)
    await p.hold(w); await p.$('.sheet [data-color=pink]').tap(); a = await p.look(); assert(a.marks.length === 1 && a.marks[0].color === 'pink' && a.marks[0].note === evil, a.marks)
    await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=marks]').tap(); await p.shot('phone-list')
    assert((await p.$('.marks-list .note').innerText()).includes('<img'), 'markup was not shown as text'); assert(!(await p.page.evaluate(() => window.__evil)), 'the note was run as code')
    assert(!p.errors.length, p.errors)
})
await test('list: a tap leads to the words, and the narration goes with it', async () => {
    const p = await open(PHONE, PRIDE, { user: 'h3' }); await wipe(p); await p.story(3)
    const { w, quote } = await mark(p, 'blue')
    await p.story(6); await sleep(300)
    await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=marks]').tap(); await p.$('.marks-list .go').tap(); await sleep(900)
    const a = await p.look(); assert(await p.visible(quote.slice(0, 40)), 'the words are not on the page'); assert(a.entry === w.id && !a.playing, [a.entry, w.id])
    await p.$('.main [data-act=play]').tap(); await sleep(900); const b = await p.look(); assert(b.playing && Math.abs(+b.entry.match(/\d+$/) - +w.id.match(/\d+$/)) <= 1, [b.entry, w.id])
})
await test('a new edition moved everything: the words are found, in this chapter or another', async () => {
    const p = await open(PHONE, PRIDE, { user: 'h4' }); await wipe(p); await p.story(3)
    const { quote } = await mark(p, 'blue')
    await p.page.evaluate(() => { const r = window.reader(), m = r.marks.list[0]; r.marks.edit(m.id, { spot: { ...m.spot, narration: null, cfi: r.view.getCFI(5, null) } }) })
    await p.story(6); await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=marks]').tap(); await p.$('.marks-list .go').tap(); await sleep(1500)
    const a = await p.look(); assert(await p.visible(quote.slice(0, 40)), 'not found'); assert(a.boxes.some(b => b.fill === '#4596e6'), 'found, but not painted')
})
await test('bookmark: on, ribbon, list, there and back, off', async () => {
    const p = await open(PHONE, PRIDE, { user: 'h5' }); await wipe(p); await p.story(3)
    const b = p.$('header [data-act=bookmark]')
    await b.tap(); await sleep(200); let a = await p.look(); await p.shot('phone-bookmark')
    const pill = await p.$('[data-act=undo]').boundingBox(); assert(pill.height < 45 && pill.x > 0, pill)
    assert(a.marks.length === 1 && a.ribbon && await b.getAttribute('aria-pressed') === 'true', a); assert(await p.visible(a.marks[0].text.slice(0, 30)), a.marks[0].text)
    await p.story(5); a = await p.look(); assert(!a.ribbon, 'ribbon on the wrong page')
    await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=marks]').tap(); await p.$('.marks-list .go').tap(); await sleep(900)
    a = await p.look(); assert(a.ribbon && a.section === 3, a); await b.tap(); a = await p.look(); assert(!a.marks.length && !a.ribbon, a)
})
await test('no connection: nothing is lost, the reader says so, and it is sent later', async () => {
    const p = await open(PHONE, RABBIT, { user: 'h6' }); await wipe(p); await p.story(); const had = (await p.onServer()).length
    await fetch(`${BASE}/dev-api/marks`, { method: 'POST', body: '{"down":true}' })
    await mark(p, 'yellow'); await sleep(400); assert((await p.look()).waiting === 1)
    await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=marks]').tap(); assert(/not reached the server/.test(await p.$('.marks-hint').innerText())); await p.$('header [data-act=toc]').tap()
    await p.close(); await fetch(`${BASE}/dev-api/marks`, { method: 'POST', body: '{"down":false}' })
    // another book is opened next: it takes the forgotten one along
    await p.page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), PLAIN); await sleep(6500)
    assert((await p.onServer()).length === had + 1, 'it never arrived')
})
await test('search: results as you type, a tap shows the words and play begins there', async () => {
    const p = await open(PHONE, PRIDE, { user: 'h7' }); await wipe(p)
    await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=search]').tap()
    await p.$('.search-form input').fill("MR. BINGLEY'S"); await p.page.waitForFunction(() => /places?/.test(document.getElementById('goldReadAlong').shadowRoot.querySelector('.found').textContent)); await p.shot('phone-search')
    const found = await p.$('.found').innerText(), row = p.$('.results button').nth(4), text = await row.innerText()
    await row.tap(); await sleep(1000); const a = await p.look(); await p.shot('phone-found')
    assert(a.boxes.some(b => b.n) && await p.visible(text.replace(/\s+/g, ' ').slice(12, 45)), [text, a.boxes])
    const says = await p.page.evaluate(() => { const r = window.reader(), e = r.engine.entry; return r.view.renderer.getContents()[0].doc.getElementById(e.fragment).textContent }); assert(/bingley/i.test(says), says)
    await p.$('.main [data-act=play]').tap(); await sleep(900); assert((await p.look()).playing); assert(!p.errors.length, p.errors)
    return found
})
await test('search: nothing found; markup as words', async () => {
    const p = await open(PHONE, RABBIT, { user: 'h8' }); await p.$('header [data-act=toc]').tap(); await p.$('[data-tab=search]').tap()
    for (const q of ['<b>xyzzy</b>', '.*']) { await p.$('.search-form input').fill(q); await p.$('.search-form input').press('Enter'); await p.page.waitForFunction(() => /Not found/.test(document.getElementById('goldReadAlong').shadowRoot.querySelector('.found').textContent)) }
})
await test('mouse: selected words get the menu beside them; the right button works; Escape closes only the menu', async () => {
    const p = await open(DESK, RABBIT, { user: 'h9' }); await wipe(p); await p.story()
    const words = (await p.words()).filter(w => w.id), a = words[12], b = words[15]
    await p.page.mouse.move(a.x, a.y); await p.page.mouse.down(); await p.page.mouse.move(b.x, b.y, { steps: 6 }); await p.page.mouse.up(); await sleep(300)
    let s = await p.look(); await p.shot('desk-menu'); assert(s.sheet && !s.playing, s); assert(s.quote.length < 90, s.quote)
    await p.page.keyboard.press('Escape'); s = await p.look(); assert(!s.sheet && s.selection === '', s)
    await p.page.mouse.click(words[20].x, words[20].y, { button: 'right' }); await sleep(200); s = await p.look(); assert(s.sheet && s.quote.includes(words[20].word), s)
    await p.$('.sheet [data-color=blue]').click(); s = await p.look(); assert(s.marks.length === 1, s.marks)
    await p.page.mouse.click(words[30].x, words[30].y); await sleep(600); s = await p.look(); assert(s.playing && s.entry === words[30].id, [s.entry, words[30].id])
})
await test('keys: H, B, T and /; letters typed into a note or a search stay there', async () => {
    const p = await open(DESK, PRIDE, { user: 'h10' }); await wipe(p); await p.story(4)
    const all = (await p.words()).filter(w => w.id), w = all[all.length >> 1]; await p.page.mouse.click(w.x, w.y); await sleep(500); await p.page.keyboard.press('Space')
    await p.page.keyboard.press('h'); await p.page.keyboard.press('b'); await sleep(200)
    let s = await p.look(); assert(s.marks.map(m => m.kind).sort().join() === 'bookmark,highlight', s.marks)
    await p.page.keyboard.press('/'); await p.page.keyboard.type('both the hobby'); await sleep(200); s = await p.look(); assert(s.marks.length === 2 && s.view === 'text' && !s.playing, s)
    await p.page.keyboard.press('Escape'); assert(await p.$('nav.panel').isHidden()); await p.page.keyboard.press('t'); assert((await p.look()).view === 'listen')
    await p.page.keyboard.press('t'); assert((await p.look()).view === 'text')
})
await test('listening screen: large controls, chapter bar, the text follows, remembered next time', async () => {
    const user = 'h11', p = await open(PHONE, PRIDE, { user }); await wipe(p); await p.page.evaluate(() => window.reader().seekTo(3000)); await sleep(500)
    await p.$('header [data-act=view]').tap(); await sleep(300); await p.shot('phone-listen'); assert(!await p.tidy(), await p.tidy())
    for (const [act, least] of [['play', 80], ['back', 60], ['fwd', 60], ['prevChapter', 60], ['nextChapter', 60]]) { const b = await p.$(`.main [data-act=${act}]`).boundingBox(); assert(b.width >= least && b.x >= 0 && b.x + b.width <= 412, [act, b]) }
    const bar = await p.page.evaluate(() => { const r = window.reader(), s = document.getElementById('goldReadAlong').shadowRoot, i = r.chapters.findLastIndex(c => c.first <= r.engine.index); return { name: s.querySelector('.which').innerText.trim(), title: r.chapters[i].title, left: s.querySelector('.remaining').textContent, value: +s.querySelector('.scrub input').value } })
    assert(bar.name === bar.title && /^-\d+:\d\d$/.test(bar.left), bar)
    await p.$('.main [data-act=play]').tap(); await sleep(600); assert((await p.look()).playing)
    await p.$('.main [data-act=nextChapter]').tap(); await sleep(1200)
    await p.$('.controls [data-act=bookmark]').tap(); await sleep(200); let a = await p.look(); assert(a.marks.length === 1 && Math.abs(a.marks[0].spot.seconds - a.global) < 3 && a.marks[0].text, a.marks)
    await p.$('.main [data-act=fwd]').tap(); await sleep(300) // the heading was not recognized: it is not marked
    await p.$('header [data-act=view]').tap(); await sleep(900); a = await p.look()
    assert(a.view === 'text' && await p.page.evaluate(() => { const r = window.reader(), el = r.view.renderer.getContents()[0].doc.querySelector('.gra-active'); return !!el && r.view.lastLocation.range.intersectsNode(el) }), 'the text is not at the voice')
    await p.$('header [data-act=view]').tap(); await p.$('.main [data-act=play]').tap(); await p.close()
    await p.page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), PRIDE); await p.page.waitForFunction(() => document.getElementById('goldReadAlong')?.shadowRoot.querySelector('.loading')?.hidden)
    assert((await p.look()).view === 'listen', 'not remembered'); assert(!p.errors.length, p.errors)
})
await test('listening screen in the car: a phone lying down, and a big screen', async () => {
    const p = await open({ ...PHONE, viewport: { width: 915, height: 412 } }, PRIDE, { prefs: { view: 'listen' } }); await p.page.evaluate(() => window.reader().seekTo(3000)); await sleep(500); await p.shot('land-listen'); assert(!await p.tidy(), await p.tidy())
    for (const act of ['play', 'back', 'fwd', 'prevChapter', 'nextChapter', 'bookmark', 'sleep']) { const b = await p.$(`footer [data-act=${act}]`).boundingBox(); assert(b && b.y > 0 && b.y + b.height <= 412 && b.x + b.width <= 915, [act, b]) }
    const small = await open({ ...PHONE, viewport: { width: 360, height: 640 } }, PRIDE, { prefs: { view: 'listen' } }); await sleep(300); await small.shot('small-listen'); assert(!await small.tidy(), await small.tidy())
    for (const act of ['play', 'prevChapter', 'nextChapter', 'bookmark']) { const b = await small.$(`footer [data-act=${act}]`).boundingBox(); assert(b.x >= 0 && b.x + b.width <= 360 && b.y + b.height <= 640, [act, b]) }
    const d = await open(DESK, PRIDE, { prefs: { view: 'listen', theme: 'night' } }); await d.page.evaluate(() => window.reader().seekTo(3000)); await sleep(500); await d.shot('desk-listen'); assert(!await d.tidy(), await d.tidy())
})
await test('a book without narration: highlights and search yes, listening no', async () => {
    const p = await open(PHONE, PLAIN, { user: 'h12' }); await wipe(p); await p.story(1)
    const words = await p.words(), w = words[words.length >> 1]
    assert(await p.$('header [data-act=view]').isHidden(), 'listening screen offered')
    await p.hold(w); await p.shot('plain-menu'); assert(await p.$('.sheet [data-do=play]').isHidden(), 'play offered')
    await p.$('.sheet [data-color=yellow]').tap(); await sleep(200); let a = await p.look(); assert(a.marks.length === 1 && a.marks[0].spot.seconds === undefined && a.marks[0].text.includes(w.word), a.marks)
    await p.hold(w); await p.$('.sheet [data-do=copy]').tap(); await sleep(200); a = await p.look(); assert(/Copied|does not allow/.test(a.pill), a.pill)
    assert(!p.errors.length, p.errors)
})
await test('dark page, two columns: the menu and the colors', async () => {
    const p = await open(DESK, PRIDE, { user: 'h13', prefs: { theme: 'night', columns: 2 } }); await wipe(p); await p.story(3)
    const words = (await p.words()).filter(w => w.id)
    for (const [i, c] of [[10, 'yellow'], [60, 'green'], [110, 'blue'], [160, 'pink']]) { const w = words[Math.min(i, words.length - 1)]; await p.page.mouse.click(w.x, w.y, { button: 'right' }); await p.$(`.sheet [data-color=${c}]`).click(); await sleep(100) }
    await p.page.mouse.click(words[130].x, words[130].y, { button: 'right' }); await sleep(200); await p.shot('desk-dark')
})

await browser.close(); server.kill()
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
