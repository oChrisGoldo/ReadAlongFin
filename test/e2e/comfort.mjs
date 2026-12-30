// What 0.6 adds: fonts, night, brightness, the look of the spoken sentence, the ruler, louder sound, the history.
// Real read-alongs on the dev server.
//   node test/e2e/comfort.mjs [--only text]
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), port = 18500 + Math.floor(Math.random() * 90), BASE = `http://127.0.0.1:${port}`, PLAIN_HTTP = `http://readalong.test:${port}` // the browser trusts 127.0.0.1 like HTTPS, but no name
const shots = arg('shots', `${DEV}\\logs\\shots-060`); mkdirSync(shots, { recursive: true })
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', arg('books', `${DEV}\\work\\notesbooks`), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', ok))
const launch = policy => chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: [`--autoplay-policy=${policy}`, '--mute-audio', '--host-resolver-rules=MAP readalong.test 127.0.0.1'] })
const browser = await launch('no-user-gesture-required'), strict = await launch('user-gesture-required') // the rule of Jellyfin's Android app
const RABBIT = 'The Velveteen Rabbit (readaloud)', PLAIN = 'The Velveteen Rabbit (plain gutenberg)', PRIDE = 'Pride and Prejudice (readaloud)'
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
const past = async body => (await fetch(`${BASE}/dev-api/history`, body ? { method: 'POST', body: JSON.stringify(body) } : {})).json()
const down = v => fetch(`${BASE}/dev-api/marks`, { method: 'POST', body: JSON.stringify({ down: v }) })
let bad = 0, n = 0
const test = async (name, fn) => {
    if (arg('only') && !name.includes(arg('only'))) return
    n++
    await past({})
    try { const x = await Promise.race([fn(), sleep(90000).then(() => { throw new Error('hung') })]); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) }
    catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, 4).join('\n       ')}`) }
    for (const b of [browser, strict]) await Promise.all(b.contexts().map(c => c.close().catch(() => {})))
    await down(false)
}
const PHONE = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, DESK = { viewport: { width: 1280, height: 860 } }

async function open(device, book, { user = `u${Math.random()}`, prefs, ctx, from = browser, time, wait = true, base = BASE } = {}) {
    ctx ??= await from.newContext(device)
    const page = await ctx.newPage(), errors = []
    if (time) await page.clock.install({ time: new Date(time) })
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/404|422|503|ERR_/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${base}/dev/harness.html?user=${user}&server=1`)
    if (prefs) await page.evaluate(p => localStorage.setItem('gold-readalong:prefs', JSON.stringify(p)), prefs)
    await page.waitForFunction(() => window.__ready)
    const $ = sel => page.locator(`#goldReadAlong ${sel}`)
    const p = {
        ctx, page, errors, $,
        async book(name) { await page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), name); await page.waitForFunction(() => window.reader()?.view?.lastLocation && document.getElementById('goldReadAlong')?.shadowRoot.querySelector('.loading').hidden) },
        async story(section = 1) { await page.evaluate(async i => { await window.reader().view.renderer.goTo({ index: i, anchor: 0 }) }, section); await sleep(500) },
        run: (fn, a) => page.evaluate(fn, a),
        set: (k, v) => page.evaluate(([k, v]) => window.reader().setPref(k, v), [k, v]).then(() => sleep(350)),
        /** The page as it looks: colors, font, the clear windows of the ruler, the spoken sentence, all in screen pixels. */
        look: () => page.evaluate(() => {
            const r = window.reader(), now = r.view.renderer.getContents()[0], s = document.getElementById('goldReadAlong').shadowRoot, f = now.doc.defaultView.frameElement.getBoundingClientRect(), win = now.doc.defaultView
            const para = [...now.doc.querySelectorAll('p')].find(p => p.textContent.trim().length > 40) ?? now.doc.body, el = now.doc.querySelector('.gra-active'), cs = el && win.getComputedStyle(el), ruler = s.querySelector('.ruler'), stage = s.querySelector('.stage').getBoundingClientRect()
            return {
                theme: s.querySelector('.root').dataset.theme, bg: win.getComputedStyle(now.doc.body).backgroundColor, font: win.getComputedStyle(para).fontFamily, faces: [...now.doc.fonts].filter(x => x.status === 'loaded').map(x => x.family.replace(/"/g, '')),
                dim: s.querySelector('.dim').hidden ? 0 : +s.querySelector('.dim').style.opacity, pressed: s.querySelector('.themes [aria-pressed=true]')?.dataset.theme, playing: r.engine?.playing ?? null, index: r.engine?.index ?? null,
                spoken: el && { bg: cs.backgroundColor, line: `${cs.textDecorationLine} ${cs.textDecorationStyle} ${cs.textDecorationColor}`, boxes: [...el.getClientRects()].map(b => ({ left: b.left + f.left, top: b.top + f.top, right: b.right + f.left, bottom: b.bottom + f.top })) },
                windows: ruler.hidden ? null : [...ruler.style.clipPath.matchAll(/M ?([\d.-]+) ([\d.-]+) ?H ?([\d.-]+) ?V ?([\d.-]+)/g)].slice(1).map(m => ({ left: +m[1] + stage.left, top: +m[2] + stage.top, right: +m[3] + stage.left, bottom: +m[4] + stage.top })),
                lines: ruler.dataset.lines, pill: s.querySelector('[data-act=undo]').hidden ? null : s.querySelector('[data-act=undo]').textContent, says: s.querySelector('.status').textContent,
                fraction: r.fraction, start: r.view.lastLocation.range.toString().replace(/\s+/g, ' ').trim().slice(0, 40),
            }
        }),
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
        shot: name => page.screenshot({ path: join(shots, `${name}.png`) }),
        close: async () => { await $('[data-act=close]').first().click(); await page.waitForFunction(() => !document.getElementById('goldReadAlong')) },
    }
    await p.book(book)
    return p
}
const inside = (boxes, windows) => boxes.every(b => windows.some(w => b.left >= w.left - 1 && b.right <= w.right + 1 && b.top >= w.top - 2 && b.bottom <= w.bottom + 2))

await test('fonts: every one arrives, the place stays, the book gets its own back', async () => {
    const p = await open(PHONE, RABBIT); await p.story(); await p.run(() => window.reader().view.next()); await sleep(400)
    const before = await p.look(), seen = []
    for (const [font, family] of [['literata', 'GRA Literata'], ['atkinson', 'GRA Atkinson'], ['dyslexic', 'GRA OpenDyslexic'], ['sans', null]]) {
        await p.set('font', font); await sleep(500)
        const a = await p.look(); assert(family ? a.font.includes(family) && a.faces.includes(family) : /system-ui/.test(a.font), [font, a.font, a.faces])
        assert(await p.run(t => window.reader().view.renderer.getContents()[0].doc.body.textContent.replace(/\s+/g, ' ').includes(t), before.start.slice(0, 20)) && Math.abs(a.fraction - before.fraction) < 0.03, ['moved', before.start, a.start])
        seen.push(a.start.slice(0, 12)); if (font === 'dyslexic') await p.shot('font-dyslexic')
    }
    await p.set('font', 'book'); const b = await p.look(); assert(b.font === before.font && b.start === before.start, [b.font, before.font, b.start, before.start]); assert(!p.errors.length, p.errors)
    await p.$('header [data-act=settings]').tap(); await p.shot('settings'); assert((await p.$('.settings [name=font] option').count()) === 5)
    await p.$('.settings [name=font]').selectOption('literata'); assert((await p.look()).font.includes('Literata'), 'the menu does nothing')
})
await test('fonts: without the plugin only those of the device are offered', async () => {
    const page = await (await browser.newContext(PHONE)).newPage(); await page.goto(`${BASE}/dev/harness.html?user=x`); await page.waitForFunction(() => window.__ready)
    await page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), RABBIT); await page.waitForFunction(() => window.reader())
    const o = await page.evaluate(() => { const s = document.getElementById('goldReadAlong').shadowRoot; return { fonts: [...s.querySelectorAll('[name=font] option')].map(x => x.value), history: s.querySelector('[data-act=history]').hidden } })
    assert(o.fonts.join() === 'book,sans' && o.history, o)
})
await test('night by the clock: dark at nine, light in the morning, and a tap changes the theme that is seen', async () => {
    const p = await open(PHONE, RABBIT, { prefs: { theme: 'sepia', night: 'clock', nightTheme: 'black' }, time: '2026-12-29T20:58:00' })
    let a = await p.look(); assert(a.theme === 'sepia' && a.pressed === 'sepia', a)
    await p.page.clock.fastForward('03:00'); await sleep(500); a = await p.look(); assert(a.theme === 'black' && a.bg === 'rgb(0, 0, 0)' && a.pressed === 'black', a)
    await p.$('header [data-act=settings]').tap(); assert(await p.$('.theme-label').innerText() === 'Theme at night'); await p.$('.themes [data-theme=night]').tap(); await sleep(300); await p.shot('night-settings')
    const wide = await p.run(() => { const s = document.getElementById('goldReadAlong').shadowRoot.querySelector('.settings'); return s.scrollWidth - s.clientWidth }); assert(wide <= 0, `settings ${wide} px too wide`)
    a = await p.look(); const kept = await p.run(() => window.reader().prefs); assert(a.theme === 'night' && kept.theme === 'sepia' && kept.nightTheme === 'night', [a.theme, kept])
    await p.page.clock.fastForward('10:00:00'); await sleep(500); a = await p.look(); assert(a.theme === 'sepia', a.theme)
    await p.$('.settings [name=nightFrom]').fill('06:30'); await sleep(300); assert((await p.look()).theme === 'sepia'); await p.$('.settings [name=nightTo]').fill('08:00'); await sleep(300); assert((await p.look()).theme === 'night', 'new times do nothing')
    await p.$('.settings [name=night]').selectOption('off'); await sleep(300); assert((await p.look()).theme === 'sepia' && await p.$('.night-clock').isHidden())
})
await test('night with the device: at once when it turns dark', async () => {
    const p = await open(DESK, RABBIT, { prefs: { night: 'device' } }); assert((await p.look()).theme === 'paper')
    await p.page.emulateMedia({ colorScheme: 'dark' }); await sleep(300); assert((await p.look()).theme === 'night'); await p.page.emulateMedia({ colorScheme: 'light' }); await sleep(300); assert((await p.look()).theme === 'paper')
})
await test('brightness: darker, and every tap still gets through', async () => {
    const p = await open(PHONE, RABBIT); await p.story(); await p.$('header [data-act=settings]').tap(); await p.$('.settings [name=brightness]').fill('0.4'); await sleep(200)
    assert(Math.abs((await p.look()).dim - 0.6) < 0.01, 'not darker'); await p.$('.settings [name=brightness]').fill('0.3'); await p.$('header [data-act=settings]').tap(); await p.shot('dim')
    const w = (await p.words()).filter(w => w.id)[8]; await p.page.touchscreen.tap(w.x, w.y); await sleep(600); assert((await p.look()).playing, 'the tap did not arrive')
    await p.set('brightness', 1); assert((await p.look()).dim === 0)
})
await test('spoken sentence: colors and underline, on light and dark', async () => {
    const p = await open(PHONE, PRIDE); await p.story(4); const all = (await p.words()).filter(w => w.id), w = all[all.length >> 1]; await p.page.touchscreen.tap(w.x, w.y); await sleep(500); await p.$('.main [data-act=play]').tap()
    const gold = (await p.look()).spoken; assert(/218, 183, 101/.test(gold.bg), gold.bg)
    await p.$('header [data-act=settings]').tap(); await p.$('.swatches [data-spoken=blue]').tap(); await sleep(300); let s = (await p.look()).spoken; assert(/69, 150, 230/.test(s.bg), s.bg)
    assert(await p.$('.swatches [data-spoken=blue]').getAttribute('aria-pressed') === 'true')
    await p.$('.settings [name=spokenStyle]').selectOption('line'); await sleep(300); s = (await p.look()).spoken; assert(/underline solid rgb\(69, 150, 230\)/.test(s.line) && s.bg === 'rgba(0, 0, 0, 0)', s)
    await p.$('header [data-act=settings]').tap(); await p.shot('underline')
})
await test('ruler with the voice: the clear window holds the spoken sentence and moves with it', async () => {
    const p = await open(PHONE, PRIDE); await p.story(4); await p.set('ruler', true)
    const all = (await p.words()).filter(w => w.id), w = all[all.length >> 1]; await p.page.touchscreen.tap(w.x, w.y); await sleep(700)
    let a = await p.look(); assert(a.windows?.length === 1 && inside(a.spoken.boxes, a.windows), [a.windows, a.spoken?.boxes]); await p.shot('ruler-voice')
    const high = a.windows[0].bottom - a.windows[0].top, own = Math.max(...a.spoken.boxes.map(b => b.bottom)) - Math.min(...a.spoken.boxes.map(b => b.top)); assert(high < own + 40, `window ${high}, sentence ${own}`)
    for (let i = 0; i < 6; i++) { await p.run(() => window.reader().engine.step(1)); await sleep(450); a = await p.look(); assert(a.windows && inside(a.spoken.boxes.filter(b => b.left > 0 && b.right < 412), a.windows), ['step', i, a.windows, a.spoken?.boxes]) }
    await p.$('header [data-act=view]').tap(); await sleep(300); assert(!(await p.look()).windows, 'over the listening screen'); await p.$('header [data-act=view]').tap(); await sleep(900); assert((await p.look()).windows, 'not back')
    await p.set('fontScale', 1.5); await sleep(400); a = await p.look(); assert(inside(a.spoken.boxes.filter(b => b.left > 0 && b.right < 412), a.windows), 'larger text'); assert(!p.errors.length, p.errors)
})
await test('ruler without a voice: a finger, the arrow keys, over the end of the page and back', async () => {
    const p = await open(PHONE, PLAIN); await p.story(1); await p.set('ruler', true)
    let a = await p.look(); assert(a.lines?.startsWith('0'), a.lines)
    const w = (await p.words()).at(-4); await p.page.touchscreen.tap(w.x, w.y); await sleep(600); a = await p.look(); assert(a.windows.some(b => w.y > b.top && w.y < b.bottom), [w, a.windows]); await p.shot('ruler-plain')
    const start = a.start
    for (let i = 0; i < 60 && (await p.look()).start === start; i++) { await p.page.keyboard.press('ArrowDown'); await sleep(60) }
    await sleep(400); a = await p.look(); assert(a.start !== start && a.lines.startsWith('0'), ['no new page', a.lines])
    await p.page.keyboard.press('ArrowUp'); await sleep(600); a = await p.look(); assert(a.start === start && +a.lines.split(',').at(-1) > 5, ['not back to the last line', a.lines, a.start])
    assert(!p.errors.length, p.errors)
})
await test('ruler: two columns and scrolling', async () => {
    const p = await open(DESK, PRIDE, { prefs: { columns: 2, ruler: true } }); await p.story(4)
    const words = (await p.words()).filter(w => w.id), right = words.filter(w => w.x > 700)[10]; await p.page.mouse.click(right.x, right.y); await sleep(700)
    let a = await p.look(); assert(inside(a.spoken.boxes, a.windows), [a.windows, a.spoken.boxes]); assert(a.windows.every(w => w.right - w.left < 640), 'as wide as both columns'); await p.shot('ruler-columns')
    await p.page.keyboard.press('Space'); await p.set('flow', 'scrolled'); await sleep(500); a = await p.look(); assert(a.windows && inside(a.spoken.boxes, a.windows), ['scrolled', a.windows, a.spoken?.boxes])
    await p.page.mouse.move(640, 400); await p.page.mouse.wheel(0, 200); await sleep(900); a = await p.look(); assert(a.windows, 'gone after scrolling'); assert(!p.errors.length, p.errors)
})
const sound = p => p.run(async () => {
    const d = window.reader().boost.detour; if (!d) return null
    const a = d.context.createAnalyser(); a.fftSize = 32768; d.gain.connect(a); await new Promise(r => setTimeout(r, 900))
    const x = new Float32Array(a.fftSize); let top = 0; for (let i = 0; i < 4; i++) { a.getFloatTimeDomainData(x); for (const v of x) top = Math.max(top, Math.abs(v)); await new Promise(r => setTimeout(r, 300)) }
    a.disconnect(); return { state: d.context.state, gain: +d.gain.gain.value.toFixed(2), top }
})
await test('louder: no detour until it is asked for; then it is louder, for this book only, and remembered', async () => {
    const user = 'b1', p = await open(PHONE, RABBIT, { user }); await p.story(); const w = (await p.words()).filter(w => w.id)[8]; await p.page.touchscreen.tap(w.x, w.y); await sleep(500)
    assert(!await p.run(() => window.reader().boost.active), 'a detour without need')
    await p.$('header [data-act=settings]').tap(); await p.$('.settings [name=boost]').selectOption('1.5'); await sleep(400); const a = await sound(p); assert(a?.state === 'running' && a.gain === 1.5 && a.top > 0.01, a)
    await p.$('.settings [name=boost]').selectOption('3'); await sleep(400); const b = await sound(p); assert(b.gain === 3 && (await p.look()).playing, b)
    await p.$('header [data-act=settings]').tap(); await p.close()
    await p.book(PRIDE); assert(await p.run(() => window.reader().boost.level) === 1, 'it went along to another book'); await p.close()
    await p.book(RABBIT); assert(await p.run(() => window.reader().boost.level) === 3, 'forgotten'); await p.$('.main [data-act=play]').tap(); await sleep(900)
    const c = await sound(p); assert(c?.state === 'running' && c.gain === 3 && c.top > 0.01, c); assert(!p.errors.length, p.errors)
    return `peak ${a.top.toFixed(2)} at 1.5, ${b.top.toFixed(2)} at 3`
})
await test('louder on a phone that wants a tap for every sound: it plays, and never in silence', async () => {
    const user = 'b2', p = await open(PHONE, RABBIT, { user, from: strict }); await p.story(); const w = (await p.words()).filter(w => w.id)[8]; await p.page.touchscreen.tap(w.x, w.y); await sleep(600); assert((await p.look()).playing, 'no sound at all')
    await p.$('header [data-act=settings]').tap(); await p.$('.settings [name=boost]').selectOption('2'); await sleep(300); await p.$('header [data-act=settings]').tap(); await p.$('.main [data-act=play]').tap(); await sleep(300); await p.$('.main [data-act=play]').tap(); await sleep(700)
    const a = await sound(p); assert(a?.state === 'running' && a.top > 0.01, a); await p.close()
    const q = await open(PHONE, RABBIT, { user, from: strict }); await sleep(300); assert(!await q.run(() => window.reader().boost.active)); await q.$('.main [data-act=play]').tap(); await sleep(1200); const b = await sound(q); assert(b?.state === 'running' && b.gain === 2 && b.top > 0.01 && (await q.look()).playing, b)
    // the phone takes Web Audio away and does not give it back
    await q.run(() => { const c = window.reader().boost.detour.context; c.resume = () => Promise.reject(new Error('no')); return c.suspend() }); await sleep(2200); const c = await q.look(); assert(!c.playing && /stopped the louder sound/.test(c.says), c)
})
await test('long pauses: the server is asked once, then they become short; the voice and the highlight stay together', async () => {
    const p = await open(PHONE, PRIDE, { user: 's1' }); await p.run(() => window.reader().seekTo(0)); await p.$('.main [data-act=play]').tap(); await sleep(800); assert(await p.run(() => window.reader().skipper.state) === 'off', 'asked although switched off')
    await p.run(() => { window.__says = []; const s = document.getElementById('goldReadAlong').shadowRoot.querySelector('.status'); new MutationObserver(() => window.__says.push(s.textContent)).observe(s, { childList: true, characterData: true, subtree: true }) })
    await p.$('header [data-act=settings]').tap(); await p.$('.settings [name=skipSilence]').tap(); await sleep(300); assert(/pauses of this book: 40%/.test(await p.$('.silence-note').innerText()), await p.$('.silence-note').innerText()); await p.$('.silence-note').scrollIntoViewIfNeeded(); await p.shot('silence')
    await p.page.waitForFunction(() => window.reader().skipper.state === 'ready', null, { timeout: 8000 }); assert(await p.$('.silence-note').isHidden()); await p.$('header [data-act=settings]').tap(); await p.run(() => { window.reader().seekTo(600); window.__says.length = 0 }); await sleep(700)
    const a = await p.run(() => [window.reader().engine.position.global, performance.now(), window.reader().skipper.saved]); await sleep(9000); const b = await p.run(() => [window.reader().engine.position.global, performance.now(), window.reader().skipper.saved]), went = b[0] - a[0], took = (b[1] - a[1]) / 1000, saved = b[2] - a[2]
    assert(saved > 2 && Math.abs(went - took - saved) < 1.2, { went, took, saved }); assert(!(await p.run(() => window.__says)).some(s => /Loading/.test(s)), await p.run(() => window.__says))
    const same = await p.run(() => { const r = window.reader(), e = r.engine.entry, t = r.engine.position.time; return t >= e.begin - 0.3 && t <= e.end + 0.3 }); assert(same, 'the highlight is somewhere else'); const from = await p.run(() => window.reader().engine.position.global); await p.$('.main [data-act=fwd]').tap(); await sleep(300); const to = await p.run(() => window.reader().engine.position.global); assert(to - from > 14 && to - from < 20, ['the skip button', from, to]); await p.$('.main [data-act=play]').tap(); await p.close()
    // remembered, and a server that cannot do it is no reason to stop
    await down(true); await p.page.evaluate(() => 0); await p.book(RABBIT); await p.$('.main [data-act=play]').tap(); await sleep(1500); assert((await p.look()).playing && await p.run(() => window.reader().skipper.state) === 'none'); assert(!p.errors.length, p.errors); return `${saved.toFixed(1)} s saved in ${took.toFixed(0)} s`
})
const DAY = new Date(), ISO = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, ago = n => ISO(new Date(DAY.getFullYear(), DAY.getMonth(), DAY.getDate() - n, 12))
const total = async () => Object.values((await past()).time).flatMap(d => Object.values(d)).flatMap(d => Object.values(d)).reduce((a, v) => [a[0] + v[0], a[1] + v[1]], [0, 0])
await test('times are real time: at double speed everything takes half as long, and the clock ticks like a clock', async () => {
    const p = await open(PHONE, PRIDE), sec = t => t.replace('-', '').split(':').reduce((a, b) => a * 60 + +b, 0), near = (a, b, d, what) => assert(Math.abs(a - b) <= d, `${what}: ${a}, not ${b}`)
    const see = async () => { const x = await p.run(() => { const r = window.reader(), s = document.getElementById('goldReadAlong').shadowRoot, q = k => s.querySelector(k), i = r.chapters.findLastIndex(c => c.first <= r.engine.index); return { at: r.engine.position.global, all: r.timeline.duration, now: performance.now(), gone: q('.elapsed').textContent, left: q('.remaining').textContent, bar: +q('.scrub input').value, line: q('.time-left').textContent, pill: q('[data-act=undo]').hidden ? null : q('[data-act=undo]').textContent, first: q('.toc-list a small')?.textContent, notes: [...s.querySelectorAll('.marks-list small')].map(e => e.textContent), chapter: r.chapters[i].title } }); return { ...x, gone: sec(x.gone), left: sec(x.left) } }
    const speed = v => p.$('footer [name=speed]').selectOption(String(v)); await p.run(() => window.reader().seekTo(3000)); await sleep(400)
    let a = await see(); near(a.gone, a.at, 1, 'elapsed at 1'); near(a.left, a.all - a.at, 1, 'left at 1'); await p.run(() => window.reader().marks.add({ kind: 'bookmark', note: '', text: 'x', chapter: 'c', spot: { fraction: 0.1, seconds: 3000 } })); assert(/50:00/.test((await see()).notes[0]), (await see()).notes)
    await speed(2); let b = await see(); near(b.gone, a.at / 2, 1, 'elapsed at 2'); near(b.left, (a.all - a.at) / 2, 1, 'left at 2'); assert(b.bar === a.bar, 'the bar moved'); assert(/25:00/.test(b.notes[0]), b.notes)
    await p.$('.main [data-act=play]').tap(); await p.page.waitForFunction(() => { const x = window.reader().engine.audio; return !x.paused && x.readyState > 2 }); await sleep(700); a = await see(); await sleep(6000); b = await see()
    const real = (b.now - a.now) / 1000; near(b.at - a.at, real * 2, 1.2, 'the sound'); near(b.gone - a.gone, real, 1.3, 'the clock'); near(a.left - b.left, real, 1.3, 'the time left')
    await p.$('.main [data-act=play]').tap(); await p.run(() => window.reader().seekTo(9000)); await sleep(400); b = await see(); assert(/^Back to 25:\d\d$/.test(b.pill), b.pill); await p.shot('real-time')
    await p.$('.scrub input').fill('500'); await sleep(300); b = await see(); near(b.gone, b.all / 4, 30, 'dragged to the middle'); await p.$('header [data-act=view]').tap(); await sleep(300); const c = await see(), span = await p.run(() => { const r = window.reader(), i = r.chapters.findLastIndex(c => c.first <= r.engine.index), e = r.timeline.entries[r.chapters[i].first], n = r.chapters[i + 1] && r.timeline.entries[r.chapters[i + 1].first]; return { begin: r.timeline.toGlobal(e.track, e.begin), end: n ? r.timeline.toGlobal(n.track, n.begin) : r.timeline.duration } })
    near(c.gone, (c.at - span.begin) / 2, 2, 'elapsed in the chapter'); near(c.left, (span.end - c.at) / 2, 2, 'left in the chapter'); await speed(1); const d = await see(); near(d.left, span.end - d.at, 2, 'at 1 again'); assert(!p.errors.length, p.errors); return `${(b.all / 3600).toFixed(1)} h of sound, at 2x ${(b.all / 7200).toFixed(1)} h`
})
for (const [name, base, way, from] of [['wake lock', BASE, 'lock', browser], ['plain http: a picture nobody sees', PLAIN_HTTP, 'video', strict]]) await test(`the screen stays on while it plays (${name})`, async () => {
    const p = await open(PHONE, PRIDE, { base, from }), how = () => p.run(() => window.reader().awake.how), is = async (want, what) => { for (let i = 0; i < 20 && await how() !== want; i++) await sleep(50); assert(await how() === want, `${what}: ${await how()}`) }
    const film = () => p.run(() => { const s = document.getElementById('goldReadAlong').shadowRoot, all = [...s.querySelectorAll('video')], v = all[0], b = v?.getBoundingClientRect(); return { n: all.length, on: !!v && !v.paused && v.readyState > 1 && v.videoWidth > 0, sound: v?.srcObject.getAudioTracks().length, covers: b && b.width * b.height / (innerWidth * innerHeight), seen: v && getComputedStyle(v).opacity } })
    const play = () => p.$('.main [data-act=play]').tap(); await p.story(4); await is(null, 'not playing yet'); await play(); await is(way, 'playing')
    if (way === 'video') { await sleep(300); const f = await film(); assert(f.n === 1 && f.on && f.sound === 0 && f.covers > 0.95 && f.seen === '0', f); await p.shot('awake') } else assert((await film()).n === 0)
    const w = (await p.words()).filter(w => w.id).at(-3); await p.page.touchscreen.tap(w.x, w.y); await p.page.waitForFunction(() => { const e = window.reader().engine; return e.position.global > 60 && !e.audio.paused && e.audio.readyState > 2 }); await is(way, 'after a tap')
    const at = () => p.run(() => window.reader().engine.position.global), t = await at(); await sleep(1500); assert(await at() - t > 0.9, 'the sound stands still'); assert((await p.look()).spoken, 'nothing is marked')
    await p.$('header [data-act=view]').tap(); await is(way, 'listening screen'); await play(); await is(null, 'paused'); assert((await film()).n === 0); await play(); await is(way, 'playing again')
    const panel = () => p.$('header [data-act=settings]').tap(), box = p.$('.settings [name=awake]'); await panel(); assert(await box.isChecked()); await box.tap(); await is(null, 'switched off'); assert((await p.look()).playing)
    await panel(); await play(); await play(); await sleep(300); assert((await p.look()).playing); await is(null, 'still switched off')
    await panel(); await box.tap(); await is(way, 'switched on again'); assert((await p.run(() => window.reader().prefs)).awake === true); await p.run(() => window.reader().sleep.minutes(0.02)); await p.page.waitForFunction(() => !window.reader().engine.playing, null, { timeout: 8000 }); await is(null, 'the sleep timer has ended'); assert(!p.errors.length, p.errors)
    await p.run(() => { window.held = window.reader().awake; return window.reader().engine.play() }); await is(way, 'once more'); await p.close(); assert(await p.run(() => window.held.how) === null, 'held after the book was closed')
})
await test('history: listening and reading are counted, apart from each other, and arrive when the book is closed', async () => {
    const p = await open(PHONE, RABBIT, { user: 't1' }); await p.story(); await sleep(6000); const w = (await p.words()).filter(w => w.id)[8]; await p.page.touchscreen.tap(w.x, w.y); await sleep(12000); await p.$('.main [data-act=play]').tap(); await sleep(400)
    const [l, r] = await total(); assert(l > 9 && l < 14 && r > 3 && r < 9, [l, r]); await sleep(5500); await p.close(); await sleep(400); const [l2, r2] = await total(); assert(l2 === l && r2 > r && r2 < r + 9, [l2, r2]); return `${l} s listening, ${r2} s reading`
})
await test('history: nobody there, nothing counted; the listening screen is not reading', async () => {
    const p = await open(PHONE, RABBIT, { user: 't2', time: '2026-12-29T12:00:00' }); await p.story()
    await p.page.clock.runFor(170e3); const a = await p.run(() => window.reader().keeper.pending); await p.page.clock.runFor(600e3); const b = await p.run(() => window.reader().keeper.pending); await p.run(() => window.reader().keeper.flush()); const [, r] = await total(); assert(r > 120 && r < 200, [a, b, r])
    await p.$('header [data-act=view]').tap(); await p.page.clock.runFor(60e3); await p.run(() => window.reader().keeper.flush()); assert((await total())[1] < r + 12, 'the listening screen counted')
})
await test('history on the screen: week, weeks, goal, finished, time per book', async () => {
    const id = await fetch(`${BASE}/dev-api/books`).then(r => r.json()).then(b => b.find(x => x.Name === PRIDE).Id)
    const days = Object.fromEntries([...Array(70)].map((_, i) => [ago(i), { devone12: [i % 3 ? 1800 + i * 37 : 0, i % 4 ? 0 : 900] }]))
    await past({ time: { [id]: days }, finished: [{ id: 'abcdefgh1', item: 'other', title: 'Dune <b>', author: 'Frank Herbert', on: ago(0) }, { id: 'abcdefgh2', item: 'older', title: 'Hyperion', author: 'Dan Simmons', on: `${DAY.getFullYear() - 1}-06-01` }], goals: { [DAY.getFullYear()]: 4 } })
    const p = await open(PHONE, RABBIT, { user: 't3' }); await p.$('header [data-act=settings]').tap(); await p.$('[data-act=history]').tap(); await p.$('.columns').first().waitFor(); await sleep(300); await p.shot('history')
    const text = await p.$('.history').innerText(); assert(/This week/i.test(text) && /1\s*of a goal of/.test(text) && text.includes('Dune <b>') && !text.includes('Hyperion') && text.includes(PRIDE), text)
    assert((await p.$('.column').count()) === 19); const wide = await p.run(() => { const h = document.getElementById('goldReadAlong').shadowRoot.querySelector('.history'); return h.scrollWidth - h.clientWidth }); assert(wide <= 0, `${wide} px too wide`)
    await p.$('.columns').nth(1).locator('.column').nth(9).tap(); assert(/Week of .*: \d/.test(await p.$('.says').nth(1).innerText()), await p.$('.says').nth(1).innerText())
    await p.$('.year button').first().tap(); assert((await p.$('.history').innerText()).includes('Hyperion')); await p.$('.year button').last().tap(); await p.$('.year button').last().tap(); await p.$('[name=goal]').fill('24'); await p.$('[name=goal]').press('Enter'); await sleep(300)
    assert((await past()).goals[DAY.getFullYear() + 1] === 24, await past()); await p.$('.history').evaluate(e => e.scrollTo(0, 420)); await p.shot('history-goal')
    await p.$('.year button').first().tap(); await p.$('[data-do=finish]').tap(); await sleep(300); let h = await past(); assert(h.finished.some(f => f.title === RABBIT), h.finished); assert(await p.$('.history').isHidden() && (await p.$('.end-card').innerText()).includes(PRIDE) && await p.$('[data-act=notFinished]').isHidden(), 'the next book is not offered'); await p.$('[data-act=endClose]').tap()
    await p.$('header [data-act=settings]').tap(); await p.$('[data-act=history]').tap(); await p.$('.columns').first().waitFor(); await sleep(300); assert(await p.$('[data-do=finish]').count() === 0, 'offered twice')
    await p.$('.finished button').first().tap(); await sleep(300); h = await past(); assert(h.finished.filter(f => !f.deleted).length === 2, h.finished); assert(!p.errors.length, p.errors)
    await p.page.keyboard.press('Escape'); assert(await p.$('.history').isHidden() && await p.page.evaluate(() => !!window.reader()), 'Escape closed the book')
    const d = await open(DESK, PRIDE, { user: 't3', prefs: { theme: 'night' } }); await d.$('header [data-act=settings]').click(); await d.$('[data-act=history]').click(); await d.$('.columns').first().waitFor(); await sleep(300); await d.shot('history-desk')
})
await test('the end of a book: noticed in the last minute, taken back with one tap, and not again', async () => {
    const p = await open(PHONE, RABBIT, { user: 't4' }); await p.run(() => window.reader().seekTo(window.reader().timeline.duration - 63)); await sleep(500); assert(!(await past()).finished.length)
    await p.$('.main [data-act=play]').tap(); for (let i = 0; i < 60 && !(await past()).finished.length; i++) await sleep(200)
    assert((await past()).finished.length === 1, 'not noticed'); await sleep(400); assert(await p.$('.end-card').isHidden(), 'the card covers the last lines'); await p.$('.main [data-act=play]').tap(); await p.$('.end-card').waitFor({ timeout: 3000 }); await p.shot('finished'); const card = await p.$('.end-card').innerText(); assert(/Next in Old Favourites, book 2:/.test(card) && card.includes(PRIDE), card)
    assert((await past()).finished.length === 1); await p.$('[data-act=notFinished]').tap(); await sleep(300); assert(await p.$('.end-card').isHidden()); assert((await past()).finished[0].deleted, 'not taken back'); await p.close()
    await p.book(RABBIT); await p.run(() => window.reader().seekTo(window.reader().timeline.duration - 40)); await p.$('.main [data-act=play]').tap(); await sleep(2500); assert((await past()).finished.every(f => f.deleted), 'it came back'); await p.$('header [data-act=view]').tap(); await p.$('.end-card').waitFor({ timeout: 3000 }); await p.shot('finished-listening')
    assert(await p.$('[data-act=notFinished]').isHidden(), 'offered to take back what is not there'); await p.$('.end-card .go').tap(); await p.page.waitForFunction(n => document.getElementById('goldReadAlong')?.shadowRoot.querySelector('.title')?.textContent === n && window.reader()?.view?.lastLocation, PRIDE); assert(await p.page.evaluate(() => document.querySelectorAll('#goldReadAlong').length) === 1); assert(!p.errors.length, p.errors)
})
await test('the last page of a book without a voice: finished after a while, not at a glance', async () => {
    const p = await open(PHONE, PLAIN, { user: 't7', time: '2026-12-29T12:00:00' }); await p.run(() => window.reader().view.goToFraction(0.999)); await sleep(500); await p.page.clock.runFor(8000); await p.run(() => window.reader().view.goToFraction(0.3)); await p.page.clock.runFor(30000); assert(!(await past()).finished.length, 'a glance was enough')
    await p.run(() => window.reader().view.goToFraction(0.999)); await sleep(600); await p.page.clock.runFor(22000); await sleep(400); assert((await past()).finished.length === 1, 'not noticed'); assert(/in your reading history/.test(await p.$('.end-card').innerText())); await p.$('[data-act=endClose]').tap(); assert(await p.$('.end-card').isHidden()); await p.close()
    await past({}); await p.page.evaluate(() => localStorage.removeItem('gold-readalong:time:dev:t7')); await p.book(PLAIN); await p.page.clock.runFor(30000); await sleep(300); assert(!(await past()).finished.length, 'opened at the end, nothing done, and finished')
    await p.run(() => window.reader().view.prev()); await sleep(600); await p.run(() => window.reader().view.next()); await sleep(600); await p.page.clock.runFor(22000); await sleep(400); assert((await past()).finished.length === 1, 'the first page turned was the last one: not noticed')
})
await test('switched off and deleted: nothing is kept, here or there', async () => {
    const p = await open(PHONE, RABBIT, { user: 't5' }); await p.story(); await sleep(6000); await p.run(() => window.reader().keeper.flush()); assert((await total())[1] > 3)
    await p.$('header [data-act=settings]').tap(); await p.$('[data-act=history]').tap(); await p.$('[name=keepHistory]').waitFor(); await p.$('.history .wide').last().tap(); assert(/Really/.test(await p.$('.history .wide').last().innerText())); assert((await total())[1] > 3, 'deleted without asking'); await p.$('.history .wide').last().tap(); await sleep(400); assert((await total())[1] === 0, 'still there')
    await p.$('[name=keepHistory]').tap(); await sleep(400); assert((await past()).off); await p.$('header [data-act=settings]').tap(); await p.run(() => window.reader().view.next()); await sleep(6000); await p.close(); await sleep(300); assert((await total())[1] === 0, 'counted while off')
})
await test('no connection: the times wait, and the panel says so', async () => {
    const p = await open(PHONE, RABBIT, { user: 't6' }); await down(true); await p.story(); await sleep(6000); await p.$('header [data-act=settings]').tap(); await p.$('[data-act=history]').tap(); await sleep(400); assert(/does not answer/.test(await p.$('.history').innerText())); await p.close(); await down(false)
    await p.book(PLAIN); await sleep(800); assert((await total())[1] > 3, 'lost')
})

await browser.close(); await strict.close(); server.kill()
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
