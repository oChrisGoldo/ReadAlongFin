// What the reader does, moment by moment, when narration crosses from one audio file to the next.
//   node test/diagnostics/boundary.mjs [--root <project folder>] [--book damaged-fixture] [--rounds 20]
// --root: another copy of the project, to compare versions.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const here = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const root = resolve(arg('root', here)), name = arg('book', 'damaged-fixture'), rounds = +arg('rounds', 20)
const port = 18300 + Math.floor(Math.random() * 90)
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', join(here, 'test/fixtures/out'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((ok, no) => { server.stdout.on('data', d => String(d).includes('dev server') && ok()); server.on('exit', c => no(new Error(`server exited ${c}`))) })
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    executablePath: ['/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync) })
let bad = 0
for (let i = 1; i <= rounds; i++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
    const page = await ctx.newPage()
    await page.goto(`http://127.0.0.1:${port}/dev/harness.html?user=u-${Math.random()}`)
    await page.waitForFunction(() => window.__ready)
    await page.evaluate(n => window.openBook(window.__books.find(b => b.Name === n).Id, 0), name)
    await page.waitForFunction(() => window.reader()?.view?.lastLocation, null, { timeout: 30000 })
    const r = await page.evaluate(async () => {
        const r = window.reader(), e = r.engine, a = e.audio, tl = r.timeline, t0 = performance.now(), log = []
        const page = () => { const c = r.view.renderer.getContents()[0]; return { sec: c?.index, hl: c?.doc?.querySelector('.gra-active')?.id ?? null } }
        const note = (what, x = '') => log.push(`${String(Math.round(performance.now() - t0)).padStart(6)} ${what} ${x} | t=${a.currentTime.toFixed(2)}/${(a.duration || 0).toFixed(2)} paused=${a.paused} want=${e.playing} entry=${e.index} ${JSON.stringify(page())}`)
        for (const n of ['play', 'pause', 'playing', 'waiting', 'ended', 'seeking', 'seeked', 'emptied', 'loadedmetadata', 'error', 'stalled', 'suspend']) a.addEventListener(n, () => note(`audio:${n}`))
        for (const n of ['trackchange', 'error', 'ended']) e.addEventListener(n, ev => note(`engine:${n}`, JSON.stringify(ev.detail)))
        e.addEventListener('entry', ev => note('engine:entry', `${ev.detail.prev}->${ev.detail.index} (${ev.detail.reason})`))
        r.view.addEventListener?.('load', ev => note('view:load', ev.detail?.index))
        const last = tl.entries[tl.byTrack[0].at(-1)]
        await e.seekTrackTime(tl.tracks[0].path, Math.max(0, last.end - 2.5)); await e.play()
        // same waits as the test
        const until = async (f, ms) => { const end = performance.now() + ms; while (performance.now() < end) { if (f()) return true; await new Promise(q => requestAnimationFrame(q)) } return false }
        // the position names the new file as soon as the switch begins, so wait for its own sound
        let left = 0, back = 0, there = false
        e.addEventListener('entry', ev => { if (ev.detail.reason === 'advance') left ||= performance.now() })
        e.addEventListener('trackchange', ev => { there ||= ev.detail.index === 1 })
        a.addEventListener('playing', () => { if (there) back ||= performance.now() })
        const announced = await until(() => e.position?.track === tl.tracks[1].path && a.currentTime > 0.3, 30000)
        const early = announced && !there
        const crossed = await until(() => there && !a.paused && a.currentTime > 0.9, 30000)
        note('TEST crossed', crossed)
        const lit = await until(() => page().hl, 8000)
        note('TEST highlight', lit)
        const out = { crossed, lit, early, gap: Math.round(back - left), paused: a.paused, dur: a.duration, entries: tl.entries.map(x => `${x.index}:${x.track}[${x.begin}-${x.end}]${x.fragment}`), log }
        e.pause()
        return out
    })
    const ok = r.crossed && r.lit && !r.paused
    console.log(`${ok ? 'ok  ' : 'BAD '} round ${i}  crossed=${r.crossed} highlight=${r.lit} paused=${r.paused} silent for ${r.gap} ms; announced before the switch: ${r.early}`)
    if (!ok) { if (i === 1) console.log(r.entries.join('\n')); console.log(r.log.join('\n')) }
    bad += !ok
    await ctx.close()
}
console.log(`${rounds - bad}/${rounds} good`)
await browser.close()
server.kill()
process.exit(0)
