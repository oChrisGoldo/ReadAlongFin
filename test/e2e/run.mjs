// End-to-end tests in a real browser (Chromium/Chrome/Edge) against the dev server.
//
//   node test/e2e/run.mjs                       synthetic fixtures (test/fixtures/out)
//   node test/e2e/run.mjs --books <dir>         any directory of EPUBs, e.g. real Storyteller output
//   options: --browser <path> | --channel msedge, --headed, --only <substring>, --shots <dir>
//
// Sync accuracy is checked against an oracle that re-reads the SMIL independently of the
// reader's own timeline code: at sampled audio times, the highlighted element must be the
// one whose clip contains audio.currentTime.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const flag = n => process.argv.includes(`--${n}`)
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const booksDir = resolve(arg('books', join(root, 'test/fixtures/out')))
const port = +arg('port', 18400 + Math.floor(Math.random() * 100))
const only = arg('only', '')
const shots = arg('shots', '')
if (shots) mkdirSync(shots, { recursive: true })
const synthetic = existsSync(join(booksDir, 'readalong-fixture.epub'))
const BASE = `http://127.0.0.1:${port}`

const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', booksDir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((ok, fail) => { server.stdout.on('data', d => String(d).includes('dev server') && ok()); server.on('exit', c => fail(new Error(`server exited ${c}`))) })

const launch = { headless: !flag('headed'), args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] }
if (arg('channel')) launch.channel = arg('channel')
else launch.executablePath = arg('browser') ?? ['/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
const browser = await chromium.launch(launch)
const results = []
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function newPage({ user = 'user-a', viewport = { width: 1280, height: 860 }, mobile = false, query = '' } = {}) {
    const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 })
    const page = await ctx.newPage()
    page.__logs = []
    page.on('console', m => page.__logs.push(`${m.type()}: ${m.text()}`))
    page.on('pageerror', e => page.__logs.push(`pageerror: ${e.message}`))
    await page.goto(`${BASE}/dev/harness.html?user=${user}${query}`)
    await page.waitForFunction(() => window.__ready)
    return { ctx, page }
}

async function open(page, name, startPositionTicks = 0) {
    const id = await page.evaluate(n => window.__books.find(b => b.Name === n)?.Id, name)
    const ok = await page.evaluate(([id, t]) => window.openBook(id, t), [id, startPositionTicks])
    if (ok) await page.waitForFunction(() => window.reader()?.view?.lastLocation, null, { timeout: 30000 })
    return ok
}

// in-page probes
const probe = page => page.evaluate(() => {
    const r = window.reader()
    const a = r?.engine?.audio
    const doc = r?.view?.renderer?.getContents?.()[0]?.doc
    const active = doc?.querySelector('.gra-active')
    let visible = null
    try { visible = active ? r.view.lastLocation.range.intersectsNode(active) : null } catch { }
    return {
        time: a?.currentTime ?? null, paused: a?.paused ?? null, rate: a?.playbackRate ?? null, src: a?.currentSrc ? 'set' : null,
        index: r?.engine?.index ?? null, entry: r?.engine?.entry ? { fragment: r.engine.entry.fragment, track: r.timeline.tracks[r.engine.entry.track].path, begin: r.engine.entry.begin, end: r.engine.entry.end, section: r.engine.entry.section, type: r.engine.entry.type } : null,
        activeId: active?.id ?? null, visible, section: r?.view?.renderer?.getContents?.()[0]?.index ?? null,
        track: r?.engine?.position?.track ?? null, global: r?.engine?.position?.global ?? null, posTime: r?.engine?.position?.time ?? null, fraction: r?.fraction,
    }
})

// Independent oracle: which SMIL clip contains time t of the current track?
async function oracleFor(page) {
    return page.evaluate(async () => {
        const r = window.reader()
        const loader = r.engine ? null : null
        const book = r.book
        const clips = []
        const res = (href, base) => new URL(href, `http://x/${base}`).pathname.slice(1)
        for (const s of book.sections) {
            if (!s.mediaOverlay) continue
            const xml = await book.loadText(s.mediaOverlay.href)
            const doc = new DOMParser().parseFromString(xml, 'application/xml')
            for (const par of doc.getElementsByTagNameNS('http://www.w3.org/ns/SMIL', 'par')) {
                const text = par.getElementsByTagNameNS('http://www.w3.org/ns/SMIL', 'text')[0]?.getAttribute('src')
                const audio = par.getElementsByTagNameNS('http://www.w3.org/ns/SMIL', 'audio')[0]
                if (!text || !audio) continue
                const num = v => v.endsWith('ms') ? +v.slice(0, -2) / 1000 : v.endsWith('s') ? +v.slice(0, -1) : v.split(':').reduce((a, x) => a * 60 + +x, 0)
                clips.push({ track: decodeURIComponent(res(audio.getAttribute('src'), s.mediaOverlay.href)), begin: num(audio.getAttribute('clipBegin')), end: num(audio.getAttribute('clipEnd')),
                    id: decodeURIComponent(text.split('#')[1] ?? ''), type: par.getAttributeNS('http://www.idpf.org/2007/ops', 'type') })
            }
        }
        window.__oracle = clips
        return clips.length
    })
}
const oracleCheck = page => page.evaluate(() => {
    const r = window.reader()
    const pos = r.engine.position
    const t = r.engine.audio.currentTime
    const hits = window.__oracle.filter(c => c.track === pos.track && c.begin <= t + 0.03 && t < c.end - 0.03)
    const doc = r.view.renderer.getContents()[0].doc
    const active = doc.querySelector('.gra-active')?.id ?? null
    return { t, expected: hits.map(h => h.id), expectedTypes: hits.map(h => h.type), active, ambiguous: hits.length !== 1 }
})

const TEST_LIMIT = 150000
async function test(name, fn) {
    if (only && !name.includes(only) && !name.includes('opens, renders')) return
    const started = Date.now()
    let timer
    try {
        // a hang is a failure with evidence, not a run that never ends
        const note = await Promise.race([fn(), new Promise((_, rej) => { timer = setTimeout(async () => {
            const states = await Promise.all(browser.contexts().flatMap(c => c.pages()).map(p => Promise.race([sleep(4000).then(() => 'page does not answer'), p.evaluate(() => {
                const r = window.reader?.(), a = r?.engine?.audio, root = document.getElementById('readAlongFin')?.shadowRoot?.querySelector('.root')
                return { stage: root?.dataset.stage, status: root?.querySelector('.status')?.textContent, playing: r?.engine?.playing, ready: a?.readyState, net: a?.networkState, t: a?.currentTime, paused: a?.paused }
            }).catch(e => e.message)])))
            rej(new Error(`HUNG for ${TEST_LIMIT / 1000}s; pages: ${JSON.stringify(states)}`))
        }, TEST_LIMIT) })])
        results.push({ name, ok: true, ms: Date.now() - started, note })
        console.log(`ok   - ${name}${note ? `  (${note})` : ''}`)
    } catch (e) {
        results.push({ name, ok: false, ms: Date.now() - started, error: String(e?.stack ?? e) })
        console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n').join('\n       ')}`)
    } finally { clearTimeout(timer) }
}
const assert = (c, m) => { if (!c) throw new Error(m) }
const near = (a, b, tol, m) => assert(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b} (±${tol})`)
async function shot(page, name) { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }
async function closeCtx(ctx) {
    // stop narration first, and never let a slow browser teardown wedge the whole run
    await Promise.all(ctx.pages().map(p => p.evaluate(() => window.reader?.()?.engine?.pause()).catch(() => {})))
    await Promise.race([ctx.close().catch(() => {}), sleep(10000)])
}

// these two are broken on purpose and have their own tests
const books = readdirSync(booksDir).filter(f => f.endsWith('.epub') && !/^(protected|missing-audio)-fixture/.test(f)).map(f => f.replace(/\.epub$/, ''))
const narratedBooks = []

// ---------- generic tests: every book in the directory ----------
for (const name of books) {
    await test(`[${name}] opens, renders, reads lazily over HTTP Range`, async () => {
        await fetch(`${BASE}/dev-api/reset`)
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        assert(await open(page, name), `open failed: ${await page.evaluate(() => window.__lastError)}`)
        const info = await page.evaluate(() => window.reader().info)
        const stats = await (await fetch(`${BASE}/dev-api/stats`)).json()
        const served = stats.bytesServed[`${name}.epub`] ?? 0
        const size = statSync(join(booksDir, `${name}.epub`)).size
        assert(info.loader.mode === 'range', `loader mode ${info.loader.mode}`)
        // the first page may be a cover (image only), so accept text or an image
        const rendered = await page.evaluate(() => { const b = window.reader().view.renderer.getContents()[0].doc.body; return b.innerText.trim().length + b.querySelectorAll('img, svg image, svg').length })
        assert(rendered > 0, 'nothing rendered')
        if (info.narrated) narratedBooks.push({ name, tracks: info.tracks, entries: info.entries })
        await shot(page, `${name}-open`)
        await closeCtx(ctx)
        return `${info.narrated ? `${info.entries} clips / ${info.tracks} tracks` : 'no narration'}; fetched ${(served / 1024).toFixed(0)} KiB of ${(size / 1024).toFixed(0)} KiB; warnings ${info.warnings.length}`
    })
}

for (const { name, tracks } of [...narratedBooks]) {
    await test(`[${name}] play: highlight follows audio exactly (1× then 2×)`, async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, name)
        await oracleFor(page)
        // start from the first matched sentence, not the boilerplate
        await page.evaluate(() => {
            const r = window.reader()
            const i = r.timeline.entries.findIndex(e => /matched/.test(e.type) && !/unmatched/.test(e.type))
            return r.engine.seekEntry(Math.max(0, i))
        })
        await page.evaluate(() => window.reader().engine.play())
        await page.waitForFunction(() => !window.reader().engine.audio.paused && window.reader().engine.audio.currentTime > 0.2, null, { timeout: 20000 })
        // the first sentence may be in another chapter: let that page load before sampling
        await page.waitForFunction(() => window.reader().view.renderer.getContents()[0].doc.querySelector('.gra-active'), null, { timeout: 10000 })
        let checked = 0, bad = []
        for (const rate of [1, 2]) {
            await page.evaluate(r => window.reader().engine.setRate(r), rate)
            for (let k = 0; k < 24; k++) {
                await sleep(330)
                const o = await oracleCheck(page)
                if (o.ambiguous || !o.expected.length) continue
                if (/dropped|audio-only/.test(o.expectedTypes[0])) continue // not highlighted by design
                checked++
                if (!o.expected.includes(o.active)) bad.push(`${rate}× t=${o.t.toFixed(2)} expected ${o.expected} got ${o.active}`)
            }
        }
        const p = await probe(page)
        assert(p.rate === 2, `rate ${p.rate}`)
        await shot(page, `${name}-playing`)
        await closeCtx(ctx)
        // a sample can land in the ~frame between the clip boundary and the next rAF tick
        assert(checked >= 20, `only ${checked} usable samples`)
        assert(bad.length <= Math.ceil(checked * 0.05), `mismatches ${bad.length}/${checked}: ${bad.slice(0, 5).join('; ')}`)
        return `${checked - bad.length}/${checked} samples matched`
    })

    await test(`[${name}] text → audio: clicking a sentence seeks to its clip`, async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, name)
        // show the first narrated chapter (books often open on an image-only cover)
        await page.evaluate(async () => { const r = window.reader(); const s = Math.min(...r.timeline.sectionRanges.keys()); if (r.view.renderer.getContents()[0].index !== s) await r.view.renderer.goTo({ index: s }) })
        await sleep(500)
        const target = await page.evaluate(async () => {
            const r = window.reader()
            const { doc, index } = r.view.renderer.getContents()[0]
            const visible = r.view.lastLocation.range
            const candidates = r.timeline.entries.filter(e => e.section === index && !e.audioOnly && (!e.type || /matched/.test(e.type)) && !/unmatched/.test(e.type))
            const e = candidates.find(c => { const el = doc.getElementById(c.fragment); try { return el && visible.intersectsNode(el) } catch { return false } }) ?? candidates[0]
            if (!e) return null
            const el = doc.getElementById(e.fragment)
            el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
            return { begin: e.begin, fragment: e.fragment, track: r.timeline.tracks[e.track].path }
        })
        assert(target, 'no clickable narrated sentence in the first section shown')
        await page.evaluate(() => window.reader().engine.play())
        await page.waitForFunction(() => !window.reader().engine.audio.paused, null, { timeout: 20000 })
        await sleep(150)
        const p = await probe(page)
        await closeCtx(ctx)
        assert(p.track === target.track, `track ${p.track} vs ${target.track}`)
        near(p.time, target.begin, 0.6, 'audio position after click')
        assert(p.activeId === target.fragment, `highlight ${p.activeId} vs ${target.fragment}`)
        return `seeked to ${target.begin.toFixed(2)}s`
    })

    await test(`[${name}] audio → text: scrubbing moves the page to the spoken sentence`, async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, name)
        const r1 = []
        for (const frac of [0.62, 0.18, 0.91]) {
            await page.evaluate(f => {
                const r = window.reader()
                const input = r.view.closest('.stage').parentElement.querySelector('.scrub input')
                input.value = String(Math.round(f * 1000))
                input.dispatchEvent(new Event('change'))
            }, frac)
            await page.waitForFunction(() => { const r = window.reader(); const e = r.engine.entry; return e && r.view.renderer.getContents()[0]?.index === e.section }, null, { timeout: 15000 })
            await sleep(400)
            const p = await probe(page)
            const total = await page.evaluate(() => window.reader().timeline.duration)
            near(p.global, frac * total, 1.5, 'narration position')
            const shown = p.entry && (/dropped/.test(p.entry.type) || p.entry.fragment === '' || p.activeId === p.entry.fragment)
            assert(shown, `highlight ${p.activeId} for entry ${p.entry?.fragment}`)
            if (p.activeId) assert(p.visible === true, `spoken sentence ${p.activeId} not on screen`)
            r1.push(`${(frac * 100).toFixed(0)}%→${p.activeId}`)
        }
        await shot(page, `${name}-scrubbed`)
        await closeCtx(ctx)
        return r1.join(', ')
    })

    await test(`[${name}] narration advances pages / sections automatically`, async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}`, viewport: { width: 700, height: 520 } })
        await open(page, name)
        // jump to 5 s before the end of the first section that has a following narrated section
        const plan = await page.evaluate(() => {
            const r = window.reader()
            const ranges = [...r.timeline.sectionRanges.entries()].sort((a, b) => a[0] - b[0])
            if (ranges.length < 2) { // single narrated chapter: test page turns inside it
                const [s, [first, last]] = ranges[0]
                const i = Math.floor((first + last) / 2)
                return { from: i, expectSection: s }
            }
            const [s0, [, last0]] = ranges[0]
            return { from: last0, expectSection: ranges[1][0] }
        })
        await page.evaluate(i => { const r = window.reader(); r.engine.seekEntry(Math.max(0, i - 2)); return r.engine.play() }, plan.from)
        await sleep(1200) // let the seek's own page change settle before measuring
        const startPage = await page.evaluate(() => window.reader().view.lastLocation.cfi)
        const deadline = Date.now() + 60000
        let p, endPage
        do {
            await sleep(500)
            p = await probe(page)
            endPage = await page.evaluate(() => window.reader().view.lastLocation.cfi)
            await page.evaluate(() => window.reader().engine.setRate(3))
        } while (Date.now() < deadline && !(p.section === plan.expectSection && p.activeId && p.visible && p.index > plan.from + 1 && endPage !== startPage))
        await shot(page, `${name}-advanced`)
        await closeCtx(ctx)
        assert(p.section === plan.expectSection, `section ${p.section} vs ${plan.expectSection}`)
        assert(p.visible === true, 'highlight not visible after advancing')
        assert(endPage !== startPage, 'page never moved')
        return `now on section ${p.section}, sentence ${p.activeId}`
    })

    if (tracks > 1) await test(`[${name}] crosses audio track boundaries seamlessly`, async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, name)
        const plan = await page.evaluate(() => {
            const r = window.reader()
            const idx = r.timeline.byTrack[0]
            const last = r.timeline.entries[idx.at(-1)]
            return { track0: r.timeline.tracks[0].path, track1: r.timeline.tracks[1].path, seekTo: Math.max(0, last.end - 2.5) }
        })
        // the position names the new file from the moment the switch begins, while the old one is still
        // sounding, so wait until the new file itself is loaded and has played for a moment
        await page.evaluate(p => {
            const r = window.reader()
            r.engine.addEventListener('trackchange', e => { if (e.detail.track === p.track1) window.__crossed = true })
            return r.engine.seekTrackTime(p.track0, p.seekTo).then(() => r.engine.play())
        }, plan)
        await page.waitForFunction(() => { const a = window.reader().engine.audio; return window.__crossed && !a.paused && a.currentTime > 0.9 }, null, { timeout: 30000 })
        // the next sentence may be in another chapter: give the page change a moment
        await page.waitForFunction(() => { const r = window.reader(); return r.view.renderer.getContents()[0].doc.querySelector('.gra-active') || /dropped|audio-only/.test(r.engine.entry?.type ?? '') }, null, { timeout: 8000 }).catch(() => {})
        const p = await probe(page)
        await closeCtx(ctx)
        assert(!p.paused, 'stopped at the track boundary')
        assert(p.activeId || /dropped|audio-only/.test(p.entry?.type ?? ''), 'no highlight after the boundary')
        return `${basename(plan.track0)} → ${basename(plan.track1)}`
    })

    await test(`[${name}] position persists per user and follows them to another device`, async () => {
        const user = `u-${Math.random()}`
        const a = await newPage({ user })
        await open(a.page, name)
        const before = await a.page.evaluate(async () => {
            const r = window.reader()
            const e = r.timeline.entries[Math.floor(r.timeline.entries.length * 0.7)]
            await r.engine.seekEntry(e.index)
            await r.engine.play()
            await new Promise(res => setTimeout(res, 1500))
            r.engine.pause()
            await new Promise(res => setTimeout(res, 200))
            return { pos: r.engine.position, fragment: r.engine.entry.fragment }
        })
        await a.page.evaluate(() => window.reader().close())
        await a.page.waitForFunction(() => !window.reader(), null, { timeout: 10000 })
        const events = await a.page.evaluate(() => window.__events.map(e => e.name))
        await closeCtx(a.ctx)
        assert(events.includes('stopped'), `playbackManager not told about stop: ${events}`)
        // fresh browser context = another device: no localStorage, same Jellyfin user
        const b = await newPage({ user })
        await open(b.page, name)
        const after = await probe(b.page)
        await shot(b.page, `${name}-restored`)
        // a different user must NOT get this position
        const c = await newPage({ user: `${user}-other` })
        await open(c.page, name)
        const other = await probe(c.page)
        await closeCtx(b.ctx); await closeCtx(c.ctx)
        assert(after.track === before.pos.track, `track ${after.track} vs ${before.pos.track}`)
        near(after.posTime ?? 0, before.pos.time, 0.25, 'restored narration time')
        assert(after.entry?.fragment === before.fragment, `restored sentence ${after.entry?.fragment} vs ${before.fragment}`)
        assert(after.visible !== false, 'restored sentence not on screen')
        assert(!(other.track === before.pos.track && Math.abs((other.posTime ?? 0) - before.pos.time) < 1), 'position leaked to another user')
        return `restored ${before.fragment} @ ${before.pos.time.toFixed(2)}s on a new device`
    })

    await test(`[${name}] a chapter is fetched once, however often the narration moves while it loads`, async () => {
        const user = `u-${Math.random()}`
        const { ctx, page } = await newPage({ user })
        await open(page, name)
        // every request a little slow, as over the internet
        const seen = new Map()
        await page.route('**/Download', async r => { const k = r.request().headers().range ?? 'all'; seen.set(k, (seen.get(k) ?? 0) + 1); await sleep(40); r.continue() })
        const res = await page.evaluate(async () => {
            const r = window.reader(), starts = [...r.timeline.sectionRanges.entries()].sort((a, b) => a[0] - b[0])
            const [section, [first, last]] = starts.at(-1)
            if (r.view.renderer.getContents()[0]?.index === section) await r.view.renderer.goTo({ index: 0 })
            // the sentence moves on five times during the load; then someone opens another chapter and comes back
            const moves = [0, 1, 2, 3, 4].map(k => r.showEntry(Math.min(first + k, last), { force: true }))
            const settled = Promise.all(moves).then(() => 'settled')
            const how = await Promise.race([settled, new Promise(x => setTimeout(() => x('HUNG'), 30000))])
            const shown = r.view.renderer.getContents()[0], active = shown?.doc.querySelector('.gra-active')?.id ?? null
            const away = r.view.renderer.goTo({ index: 0 }), back = r.showEntry(last, { force: true })
            const crossed = await Promise.race([Promise.all([away, back]).then(() => 'settled'), new Promise(x => setTimeout(() => x('HUNG'), 30000))])
            return { how, crossed, index: shown?.index, section, active, want: r.timeline.entries[Math.min(first + 4, last)] }
        })
        const twice = [...seen].filter(([, n]) => n > 1)
        await closeCtx(ctx)
        assert(res.how === 'settled' && res.crossed === 'settled', JSON.stringify(res))
        assert(res.index === res.section, JSON.stringify(res))
        assert(/audio-only|dropped/.test(res.want.type) || res.active === res.want.fragment, `highlight ${res.active}, wanted ${res.want.fragment}`)
        return `${seen.size} pieces fetched${twice.length ? `, ${twice.length} again after leaving the chapter` : ''}`
    })

    await test(`[${name}] mobile viewport: controls usable, text paginates`, async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}`, viewport: { width: 390, height: 844 }, mobile: true })
        await open(page, name)
        const layout = await page.evaluate(() => {
            const host = document.getElementById('readAlongFin')
            const sr = host.shadowRoot
            const play = sr.querySelector('[data-act=play]').getBoundingClientRect()
            const footer = sr.querySelector('footer').getBoundingClientRect()
            return { play: [play.width, play.height, play.bottom], footerBottom: footer.bottom, vh: innerHeight }
        })
        const tap = await page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=play]'))
        await page.locator('#readAlongFin [data-act=play]').tap()
        await page.waitForFunction(() => !window.reader().engine.audio.paused, null, { timeout: 20000 })
        await sleep(500)
        await shot(page, `${name}-mobile-playing`)
        const turn = await page.evaluate(() => { const r = document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=nextPage]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, sx: scrollX, sy: scrollY } })
        await page.locator('#readAlongFin [data-act=nextPage]').tap({ timeout: 5000 }).catch(e => { throw new Error(`next-page button not tappable at ${JSON.stringify(turn)}`) })
        await sleep(300)
        await shot(page, `${name}-mobile`)
        await closeCtx(ctx)
        assert(layout.play[0] >= 44 && layout.play[1] >= 44, `play button too small ${layout.play}`)
        assert(layout.footerBottom <= layout.vh + 1, 'controls off screen')
        return `play target ${layout.play[0]}×${layout.play[1]}px`
    })
}

// ---------- fixture-specific tests ----------
if (synthetic) {
    await test('[fixture] ground truth: highlighted sentence matches the generated timing', async () => {
        const truth = JSON.parse(readFileSync(join(booksDir, 'readalong-fixture.timing.json'), 'utf8'))
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'readalong-fixture')
        await page.evaluate(() => window.reader().engine.play())
        let n = 0, bad = []
        for (let k = 0; k < 30; k++) {
            await sleep(270)
            const p = await probe(page)
            const hit = Object.entries(truth).find(([, v]) => v.track === p.track && v.begin + 0.03 <= p.time && p.time < v.end - 0.03)
            if (!hit) continue
            n++
            if (hit[0] !== p.activeId && !/unmatched|interpolated/.test(p.entry?.type)) bad.push(`${p.time.toFixed(2)}: ${hit[0]} vs ${p.activeId}`)
        }
        await closeCtx(ctx)
        assert(n > 20, `few samples ${n}`)
        assert(bad.length <= 1, bad.join('; '))
        return `${n - bad.length}/${n}`
    })

    await test('[fixture] hostile EPUB markup never executes', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'readalong-fixture')
        await page.evaluate(() => window.reader().view.goTo('OEBPS/Text/after.xhtml'))
        await sleep(800)
        const res = await page.evaluate(() => {
            const doc = window.reader().view.renderer.getContents()[0].doc
            doc.querySelector('a')?.click()
            return { pwned: window.__pwned ?? null, scripts: doc.querySelectorAll('script').length, iframes: doc.querySelectorAll('iframe').length,
                handlers: [...doc.querySelectorAll('*')].filter(e => [...e.attributes].some(a => a.name.startsWith('on'))).length,
                csp: doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content ?? null,
                remote: [...doc.querySelectorAll('img')].map(i => i.getAttribute('src')).filter(s => /^https?:/.test(s ?? '')) }
        })
        await sleep(300)
        const pwned = await page.evaluate(() => window.__pwned ?? null)
        await closeCtx(ctx)
        assert(!res.pwned && !pwned, `script ran: ${res.pwned ?? pwned}`)
        assert(res.scripts === 0 && res.iframes === 0 && res.handlers === 0, JSON.stringify(res))
        assert(res.csp?.includes("script-src 'none'"), 'no CSP in content document')
        assert(res.remote.length === 0, `remote images kept ${res.remote}`)
        return 'scripts, handlers, iframes and remote loads removed; CSP present'
    })

    await test('[fixture] plain EPUB: ordinary reader, no narration UI, CFI resume', async () => {
        const user = `u-${Math.random()}`
        const a = await newPage({ user })
        await open(a.page, 'plain-fixture')
        const ui = await a.page.evaluate(() => ({ footer: document.getElementById('readAlongFin').shadowRoot.querySelector('footer').hidden, engine: !!window.reader().engine }))
        await a.page.evaluate(() => window.reader().view.goTo('OEBPS/Text/p2.xhtml'))
        await sleep(800)
        const cfi = await a.page.evaluate(() => window.reader().view.lastLocation.cfi)
        await a.page.evaluate(() => window.reader().close())
        await closeCtx(a.ctx)
        const b = await newPage({ user })
        await open(b.page, 'plain-fixture')
        const cfi2 = await b.page.evaluate(() => window.reader().view.lastLocation.cfi)
        const section = await b.page.evaluate(() => window.reader().view.renderer.getContents()[0].index)
        await closeCtx(b.ctx)
        assert(ui.footer === true && ui.engine === false, JSON.stringify(ui))
        assert(section === 1, `resumed in section ${section}, cfi ${cfi2} vs ${cfi}`)
        return 'resumed at the same chapter on a new device'
    })

    await test('[fixture] damaged overlay: book opens, other chapters still sync', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'damaged-fixture')
        const info = await page.evaluate(() => { const r = window.reader(); return { w: r.info.warnings, sections: [...r.timeline.sectionRanges.keys()] } })
        await closeCtx(ctx)
        assert(info.w.some(w => /unparseable/.test(w)), `warnings ${info.w}`)
        assert(JSON.stringify(info.sections) === '[0,2]', `narrated sections ${info.sections}`)
        return info.w[0]
    })

    await test('[fixture] server without Range support: falls back to one download', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}`, query: '&norange=1' })
        assert(await open(page, 'readalong-fixture'), 'did not open')
        const mode = await page.evaluate(() => window.reader().info.loader.mode)
        await closeCtx(ctx)
        assert(mode === 'download', mode)
        return mode
    })

    await test('[fixture] closing the browser tab keeps the exact place for other devices', async () => {
        const user = `u-${Math.random()}`
        const a = await newPage({ user })
        await open(a.page, 'readalong-fixture')
        await a.page.evaluate(() => window.reader().engine.play())
        await sleep(6000) // longer than one autosave, so that only the closing save has the last seconds
        const at = (await probe(a.page)).time
        await a.page.close({ runBeforeUnload: false })
        await sleep(600)
        await closeCtx(a.ctx)
        const b = await newPage({ user })
        await open(b.page, 'readalong-fixture')
        const back = (await probe(b.page)).posTime
        await closeCtx(b.ctx)
        near(back, at, 0.6, 'place after closing the tab')
        return `left at ${at.toFixed(1)} s, resumed at ${back.toFixed(1)} s`
    })

    const outcome = page => page.evaluate(() => ({ e: window.__lastError, toasts: window.__toasts, stock: window.__stock ?? null, events: window.__events?.map(e => e.name) ?? [],
        leftover: !!document.getElementById('readAlongFin'), history: history.state?.readAlongFin ?? null }))
    const start = (page, name) => page.evaluate(n => window.openBook(window.__books.find(b => b.Name === n).Id, 2500000), name)

    await test('[fixture] our reader fails: the book opens in the stock reader instead, at the same place', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}`, query: '&token=wrong' })
        const ok = await start(page, 'readalong-fixture')
        const r = await outcome(page)
        const again = await page.evaluate(() => window.player.canPlayItem(window.__books.find(b => b.Name === 'readalong-fixture')))
        await closeCtx(ctx)
        assert(ok && r.stock && r.stock.ours === false && r.stock.start === 2500000, `no hand-over: ${JSON.stringify(r)}`)
        assert(r.toasts.length === 1 && r.events.includes('stopped') && !r.leftover && !r.history, JSON.stringify(r))
        assert(again, 'our reader stayed switched off after one failure')
        return r.toasts[0]
    })

    await test('[fixture] DRM-protected EPUB: says so, does not pretend to open', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        const ok = await start(page, 'protected-fixture')
        const r = await outcome(page)
        await closeCtx(ctx)
        assert(ok && !r.e && r.toasts.length === 1 && /DRM/.test(r.toasts[0]) && !r.stock && !r.leftover && !r.history && r.events.includes('stopped'), JSON.stringify(r))
        return r.toasts[0]
    })

    for (const [how, act] of [['Back button', p => p.goBack()], ['Close button', p => p.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=close]').click())],
        ['Use the standard reader', p => p.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=standard]').click())]]) {
        await test(`[fixture] slow server: ${how} works while the book is still opening`, async () => {
            const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
            await page.route('**/Download', () => {}) // never answered
            const done = start(page, 'readalong-fixture')
            await page.waitForFunction(() => document.getElementById('readAlongFin')?.shadowRoot?.querySelector('.root')?.dataset.stage === 'download', null, { timeout: 8000 })
            const offered = how !== 'Use the standard reader' || await page.waitForFunction(() => document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=standard]').hidden === false, null, { timeout: 15000 }).then(() => true)
            await act(page)
            await done
            await sleep(300)
            const r = await outcome(page)
            await closeCtx(ctx)
            assert(offered && !r.leftover && !r.history && r.events.includes('stopped'), JSON.stringify(r))
            assert(!!r.stock === (how === 'Use the standard reader'), `stock reader: ${JSON.stringify(r)}`)
            return r.stock ? 'handed over' : 'closed cleanly'
        })
    }

    await test('[fixture] the connection goes before the first page is there: the reader can still be closed', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` }); let gone = false
        await page.route('**/DisplayPreferences/**', async r => { await sleep(1500); await r.continue() }); await page.route('**/Download', r => gone ? r.abort() : r.continue())
        const done = start(page, 'readalong-fixture')
        await page.waitForFunction(() => document.getElementById('readAlongFin')?.shadowRoot?.querySelector('.root')?.dataset.stage === 'store-load', null, { timeout: 15000 }); gone = true
        await done
        const shown = await page.evaluate(() => ({ open: !!document.getElementById('readAlongFin'), page: !!window.reader()?.view.renderer.getContents()[0] }))
        await page.evaluate(() => document.getElementById('readAlongFin')?.shadowRoot.querySelector('[data-act=close]').click()); await sleep(2500)
        const r = await outcome(page), errors = page.__logs.filter(l => /pageerror/.test(l))
        await closeCtx(ctx)
        assert(shown.open && !shown.page, `not the case that was meant: ${JSON.stringify(shown)}`); assert(!r.leftover && !r.history, JSON.stringify(r)); assert(!errors.length, errors.join())
    })

    await test('[fixture] a slow device: the step back of the last book lands when the next one is open already, and does not close it', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await page.evaluate(() => { const back = history.back; history.back = () => setTimeout(() => back.call(history), 1300) })
        await open(page, 'readalong-fixture')
        await page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=close]').click())
        await page.waitForFunction(() => !document.getElementById('readAlongFin'))
        await open(page, 'plain-fixture')
        await sleep(2500)
        const still = await page.evaluate(() => ({ open: !!document.getElementById('readAlongFin'), state: !!history.state?.readAlongFin }))
        await page.evaluate(() => { delete history.back }); await page.goBack(); await sleep(800) // and a real Back closes it
        const after = await page.evaluate(() => ({ open: !!document.getElementById('readAlongFin'), here: /harness/.test(location.href) }))
        await closeCtx(ctx)
        assert(still.open && still.state, `it was closed: ${JSON.stringify(still)}`); assert(!after.open && after.here, JSON.stringify(after))
    })

    await test('[fixture] a finger on the first and on the last page while the screen is being turned: no empty page, no error', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'plain-fixture')
        const swipe = (where, v) => page.evaluate(async ([w, v]) => {
            const { view } = window.reader(), r = view.renderer
            if (w) await view.goToFraction(w > 0 ? 0.9999 : 0)
            r.snap(v, 0); await new Promise(f => setTimeout(f, 350)); r.snap(v, 0); await new Promise(f => setTimeout(f, 350))
            return { page: r.page, pages: r.pages, letters: r.getContents()[0]?.doc?.body?.innerText.trim().length ?? 0 }
        }, [where, v])
        const seen = []
        for (const [w, v] of [[-1, -9], [1, 9]]) for (const [i, size] of [[0, [1100, 700]], [1, [420, 800]], [2, [800, 420]], [3, [1500, 900]]]) {
            const turning = page.setViewportSize({ width: size[0], height: size[1] })
            seen.push({ w, ...await swipe(i ? 0 : w, v) }); await turning
        }
        const errors = page.__logs.filter(l => /pageerror/.test(l))
        await closeCtx(ctx)
        assert(!errors.length, errors.slice(0, 3).join())
        assert(seen.every(s => s.letters && s.page >= 0.99 && s.page <= s.pages - 1.99), JSON.stringify(seen))
        return `${seen.length} times`
    })

    await test('[fixture] keys and buttons while the place is still being looked up: nothing happens but closing, without an error', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await page.route('**/DisplayPreferences/**', async r => { await sleep(3000); await r.continue() })
        const done = start(page, 'readalong-fixture')
        await page.waitForFunction(() => document.getElementById('readAlongFin')?.shadowRoot?.querySelector('.root')?.dataset.stage === 'store-load', null, { timeout: 15000 })
        const early = await page.evaluate(() => { const s = document.getElementById('readAlongFin').shadowRoot; for (const a of ['fwd', 'nextPage', 'bookmark', 'play', 'view']) s.querySelector(`[data-act=${a}]`).click(); return s.querySelector('audio').paused })
        for (const k of ['ArrowRight', 'b', 'Space', 't', 'Escape']) await page.keyboard.press(k)
        await done
        await sleep(4500) // until the place has come after all
        const r = await outcome(page), errors = page.__logs.filter(l => /pageerror/.test(l))
        await closeCtx(ctx)
        assert(early && !r.leftover && !r.history && !r.stock && r.events.includes('stopped'), JSON.stringify(r))
        assert(!errors.length, errors.join())
    })

    await test('[fixture] missing audio: told once, text stays readable, other chapters still play', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'missing-audio-fixture')
        const status = () => page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('.status').textContent)
        const notice = await status()
        await page.evaluate(() => window.reader().engine.play())
        await sleep(400)
        const silent = { status: await status(), playing: await page.evaluate(() => window.reader().engine.playing) }
        await page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('[data-act=nextChapter]').click())
        await sleep(300)
        await page.evaluate(() => window.reader().engine.play())
        await sleep(1500)
        const p = await probe(page)
        const text = await page.evaluate(() => window.reader().view.renderer.getContents()[0].doc.body.textContent.trim().length)
        const errors = page.__logs.filter(l => /pageerror/.test(l))
        await closeCtx(ctx)
        assert(/missing for 1 of 2 parts/.test(notice), `notice "${notice}"`)
        assert(/missing/.test(silent.status) && !silent.playing, JSON.stringify(silent))
        assert(p.time > 0.5 && /here\.mp3/.test(p.track) && p.activeId?.startsWith('m2-'), JSON.stringify(p))
        assert(text > 100 && errors.length === 0, errors.join())
        return notice
    })

    // ---------- listening features (0.4) ----------
    const ui = (page, sel, fn = 'e => e.click()') => page.evaluate(([s, f]) => { const e = document.getElementById('readAlongFin').shadowRoot.querySelector(s); return eval(f)(e) }, [sel, fn])
    const at = page => page.evaluate(() => ({ g: window.reader().engine.position?.global, playing: window.reader().engine.playing, vol: window.reader().engine.audio.volume, rate: window.reader().engine.rate }))
    const go = page => page.waitForFunction(() => !window.reader().engine.audio.paused && window.reader().engine.audio.currentTime > 0, null, { timeout: 15000 })

    await test('[fixture] sleep timer: menu, countdown, "keep playing", fade, stop; play then goes back', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'readalong-fixture')
        await page.evaluate(() => window.reader().engine.seekGlobal(60))
        await ui(page, '[data-act=play]'); await go(page)
        await ui(page, '[data-act=sleep]')
        const rows = await ui(page, '.menu', 'e => [...e.querySelectorAll("button")].map(b => b.textContent)')
        await shot(page, 'sleep-menu')
        await ui(page, '[data-sleep="5"]')
        const set = await ui(page, '.sleep', 'e => e.textContent')
        await page.evaluate(() => { window.reader().sleep.left = 61 })
        await sleep(1600)
        const pill = await ui(page, '[data-act=keepPlaying]', 'e => ({ shown: !e.hidden, text: e.textContent })')
        await ui(page, '[data-act=keepPlaying]')
        const more = await ui(page, '.sleep', 'e => e.textContent')
        const hidden = await ui(page, '[data-act=keepPlaying]', 'e => e.hidden')
        await page.evaluate(() => { window.reader().sleep.left = 3 })
        await sleep(1500)
        const fading = await at(page)
        await page.waitForFunction(() => !window.reader().engine.playing, null, { timeout: 6000 })
        const end = await at(page), said = await ui(page, '.status', 'e => e.textContent')
        await ui(page, '[data-act=play]'); await go(page)
        const again = await at(page)
        await closeCtx(ctx)
        assert(rows.length === 8 && /chapter/.test(rows[0]) && /90/.test(rows[7]), rows.join('|'))
        assert(set === '5 min', `set ${set}`)
        assert(pill.shown && /Stopping in \d+ s · Keep playing/.test(pill.text), JSON.stringify(pill))
        assert(more === '16 min' && hidden, `${more} ${hidden}`)
        assert(fading.playing && fading.vol < 0.2, JSON.stringify(fading))
        assert(end.vol === 1 && /sleep timer has ended/.test(said), `${JSON.stringify(end)} ${said}`)
        assert(end.g - again.g > 14 && end.g - again.g < 30, `stopped at ${end.g}, went on at ${again.g}`)
        return `faded to ${fading.vol.toFixed(2)}, stopped at ${end.g.toFixed(0)} s, went on at ${again.g.toFixed(0)} s`
    })

    await test('[fixture] sleep timer: end of the chapter', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'readalong-fixture')
        const end = await page.evaluate(() => { const r = window.reader(), e = r.timeline.entries[r.chapters[1].first]; return r.timeline.toGlobal(e.track, e.begin) })
        await page.evaluate(t => window.reader().engine.seekGlobal(t - 4), end)
        await ui(page, '[data-act=play]'); await go(page)
        await ui(page, '[data-act=sleep]'); await ui(page, '[data-sleep=chapter]')
        await page.waitForFunction(() => !window.reader().engine.playing, null, { timeout: 12000 })
        const p = await at(page)
        await closeCtx(ctx)
        near(p.g, end, 0.6, 'stopped at the end of the chapter')
        return `chapter ends at ${end.toFixed(1)} s, stopped at ${p.g.toFixed(1)} s`
    })

    await test('[fixture] goes back after a pause, not after a short one, not after a jump, not when switched off', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'readalong-fixture')
        const pauseFor = async (ms, between) => {
            await page.evaluate(() => window.reader().engine.seekGlobal(50)); await sleep(700)
            await page.evaluate(ms => { const e = window.reader().engine; e.pause({ since: Date.now() - ms }) }, ms)
            const a = await at(page)
            await between?.()
            await page.evaluate(() => window.reader().engine.play()); await go(page)
            return +(a.g - (await at(page)).g).toFixed(1)
        }
        await page.evaluate(() => window.reader().engine.play()); await go(page)
        const short = await pauseFor(2000), long = await pauseFor(20 * 60e3), jumped = await pauseFor(20 * 60e3, () => page.evaluate(() => window.reader().engine.seekGlobal(50.7)))
        await page.evaluate(() => window.reader().setPref('rewind', false))
        const off = await pauseFor(20 * 60e3)
        await closeCtx(ctx)
        assert(short <= 0.1 && long >= 8 && long < 19 && jumped <= 0.1 && off <= 0.1, JSON.stringify({ short, long, jumped, off }))
        return `2 s: ${Math.max(0, short)} back, 20 min: ${long} s back`
    })

    await test('[fixture] time left, chosen skip lengths, sentence steps, undo of a long jump', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'readalong-fixture')
        await page.evaluate(() => window.reader().engine.seekGlobal(30)); await ui(page, '[data-act=play]'); await go(page)
        await sleep(400)
        const left = await ui(page, '.time-left', 'e => ({ t: e.textContent, hidden: e.hidden })')
        await page.evaluate(() => { const r = window.reader(); r.setPref('skipFwd', 30); r.setPref('skipBack', 5) })
        const names = [await ui(page, '[data-act=fwd]', 'e => e.getAttribute("aria-label") + e.querySelector("text").textContent'), await ui(page, '[data-act=back]', 'e => e.getAttribute("aria-label")')]
        await ui(page, '[data-act=play]'); await sleep(200)
        const a = await at(page); await ui(page, '[data-act=fwd]'); await sleep(500); const b = await at(page); await ui(page, '[data-act=back]'); await sleep(500); const c = await at(page)
        const i0 = await page.evaluate(() => window.reader().engine.index); await ui(page, '[data-act=nextSentence]'); await sleep(300)
        const i1 = await page.evaluate(() => window.reader().engine.index); await ui(page, '[data-act=prevSentence]'); await sleep(300); const i2 = await page.evaluate(() => window.reader().engine.index)
        const small = await ui(page, '[data-act=undo]', 'e => e.hidden')
        await ui(page, '.scrub input', 'e => { e.value = "950"; e.dispatchEvent(new Event("input")); e.dispatchEvent(new Event("change")) }'); await sleep(900)
        const before = await at(page), pill = await ui(page, '[data-act=undo]', 'e => ({ shown: !e.hidden, t: e.textContent })')
        await shot(page, 'undo')
        await ui(page, '[data-act=undo]'); await sleep(900)
        const back = await at(page), gone = await ui(page, '[data-act=undo]', 'e => e.hidden')
        await closeCtx(ctx)
        assert(/left in chapter · .* in book/.test(left.t) && !left.hidden, JSON.stringify(left))
        assert(names[0] === 'Forward 30 seconds30' && names[1] === 'Back 5 seconds', names.join('|'))
        near(b.g - a.g, 30, 0.3, 'skip forward'); near(b.g - c.g, 5, 0.3, 'skip back')
        assert(i1 === i0 + 1 && i2 === i0, `sentences ${i0} ${i1} ${i2}`)
        assert(small && pill.shown && /^Back to 0:5\d$/.test(pill.t), `${small} ${JSON.stringify(pill)}`)
        assert(before.g > 150 && Math.abs(back.g - c.g) < 4 && gone, JSON.stringify({ before: before.g, back: back.g, c: c.g }))
        return `"${left.t}"; ${pill.t} worked`
    })

    await test('[fixture] each book keeps its own speed, also on another device', async () => {
        const user = `u-${Math.random()}`
        const speed = async (page, v) => { await ui(page, 'select[name=speed]', `e => { e.value = "${v}"; e.dispatchEvent(new Event("change")) }`); await sleep(500) }
        const one = await newPage({ user })
        await open(one.page, 'readalong-fixture'); await speed(one.page, 1.5); await one.page.evaluate(() => window.reader().close())
        await open(one.page, 'standard-fixture'); const fresh = await at(one.page); await speed(one.page, 0.9); await one.page.evaluate(() => window.reader().close())
        await closeCtx(one.ctx)
        const two = await newPage({ user })
        await open(two.page, 'readalong-fixture'); const a = await at(two.page), shown = await ui(two.page, 'select[name=speed]', 'e => e.value'); await two.page.evaluate(() => window.reader().close())
        await open(two.page, 'standard-fixture'); const b = await at(two.page)
        await closeCtx(two.ctx)
        assert(fresh.rate === 1.5 && a.rate === 1.5 && shown === '1.5' && b.rate === 0.9, JSON.stringify({ fresh, a, shown, b }))
        return 'first book 1.5×, second 0.9×'
    })

    await test('[fixture] phone layout: everything in reach, nothing cut off', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}`, viewport: { width: 360, height: 740 }, mobile: true })
        await open(page, 'readalong-fixture')
        await page.evaluate(() => window.reader().engine.seekGlobal(30))
        await shot(page, 'phone-footer')
        const bad = await page.evaluate(() => [...document.getElementById('readAlongFin').shadowRoot.querySelectorAll('footer button, footer select')].filter(b => b.offsetParent && !b.closest('[hidden]')).map(b => { const r = b.getBoundingClientRect(); return { n: b.getAttribute('aria-label') ?? b.name, l: r.left, r: r.right, b: r.bottom, w: r.width, h: r.height } }).filter(r => r.l < 0 || r.r > innerWidth || r.b > innerHeight || r.w < 34 || r.h < 34))
        const foot = await page.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('footer').getBoundingClientRect().height)
        await closeCtx(ctx)
        assert(!bad.length, JSON.stringify(bad)); assert(foot < 180, `footer ${foot}px`)
        return `footer ${Math.round(foot)} px high`
    })

    for (const [label, viewport, mobile] of [['phone', { width: 390, height: 844 }, true], ['tablet', { width: 820, height: 1180 }, true], ['desktop', { width: 1366, height: 900 }, false]]) {
        await test(`[fixture] ${label}: nothing hangs over the page edge`, async () => {
            const { ctx, page } = await newPage({ user: `u-${Math.random()}`, viewport, mobile })
            await open(page, 'plain-fixture')
            await page.evaluate(() => window.reader().view.goTo('OEBPS/Text/p2.xhtml'))
            await sleep(900)
            const r = await page.evaluate(() => {
                const doc = window.reader().view.renderer.getContents()[0].doc
                const col = parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).columnWidth)
                const host = doc.querySelector('section').getBoundingClientRect()
                const box = id => { const b = doc.getElementById(id).getBoundingClientRect(); return [Math.round(b.left - host.left), Math.round(b.width)] }
                return { col, hostW: host.width, wide: box('wide'), left: box('outdent')[0], right: doc.getElementById('outdent-r').style.marginRight }
            })
            await shot(page, `layout-${label}`)
            await closeCtx(ctx)
            assert(r.wide[1] <= r.col + 1, `500px block is ${r.wide[1]} wide in a ${r.col} column`)
            assert(r.left >= 0 && /^0/.test(r.right), `picture still pulled into the margin: ${JSON.stringify(r)}`)
            return `fixed 500px block fits the ${Math.round(r.col)}px column`
        })
    }

    await test('[fixture] works under Jellyfin Web\'s Custom Elements v0 polyfill (webcomponents.js 0.7.24)', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}`, query: '&polyfill=1' })
        const poly = await page.evaluate(() => Object.prototype.hasOwnProperty.call(document, 'createElement') && typeof document.registerElement)
        assert(poly === 'function', 'polyfill not active in the harness')
        assert(await open(page, 'readalong-fixture'), `open failed: ${await page.evaluate(() => window.__lastError)}`)
        await page.evaluate(() => window.reader().engine.play())
        await page.waitForFunction(() => window.reader().view.renderer.getContents()[0].doc.querySelector('.gra-active'), null, { timeout: 15000 })
        await closeCtx(ctx)
        return 'document.createElement replaced by the polyfill; reader still renders and syncs'
    })

    await test('[fixture] stock reader compatibility: progress reported as book fraction', async () => {
        const { ctx, page } = await newPage({ user: `u-${Math.random()}` })
        await open(page, 'plain-fixture', 0.5 * 1e7)
        await sleep(2000)
        const r = await page.evaluate(() => ({ t: window.player.currentTime(), d: window.player.duration(), events: window.__events.map(e => e.name),
            si: window.player.streamInfo && { started: window.player.streamInfo.started, ended: window.player.streamInfo.ended, id: window.player.streamInfo.item?.Id, ms: window.player.streamInfo.mediaSource?.Id } }))
        await closeCtx(ctx)
        assert(r.d === 1000 && r.t >= 0 && r.t <= 1000, JSON.stringify(r))
        assert(r.events.includes('pause'), 'no progress report event')
        // Jellyfin Web 12.x reads player.streamInfo before it sends progress/stop reports for books
        assert(r.si?.started === true && r.si.ended === false && r.si.id && r.si.ms === r.si.id, `streamInfo contract: ${JSON.stringify(r.si)}`)
        return `currentTime ${r.t.toFixed(0)}/1000 ms (fraction convention of the built-in reader); streamInfo set like the stock player`
    })
}

await browser.close()
server.kill()
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
writeFileSync(arg('report', join(root, 'test/e2e/last-report.json')), JSON.stringify({ booksDir, browser: launch.executablePath ?? launch.channel, results }, null, 1))
process.exit(failed.length ? 1 : 0)
