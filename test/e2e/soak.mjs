// Soak test: open, jump, play, pause, close, over and over, with a watchdog on every step.
// Catches intermittent hangs (a promise inside the reader that never settles) that a single
// pass of run.mjs can miss.
//
//   node test/e2e/soak.mjs --books <dir> [--rounds 40] [--only <book substring>] [--load 0]
//   --load N keeps N CPU burners running, because the hangs it hunts depend on timing.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const booksDir = resolve(arg('books', join(root, 'test/fixtures/out')))
const rounds = +arg('rounds', 40)
const port = 18300 + Math.floor(Math.random() * 90)
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', booksDir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', d => String(d).includes('dev server') && ok()))
const burners = Array.from({ length: +arg('load', 0) }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }))
const browser = await chromium.launch({
    executablePath: ['/usr/bin/google-chrome', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync),
    headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})
const names = readdirSync(booksDir).filter(f => f.endsWith('.epub')).map(f => f.slice(0, -5)).filter(n => n.includes(arg('only', '')))
let failures = 0

const dump = page => page.evaluate(() => {
    const r = window.reader?.()
    const root = document.getElementById('goldReadAlong')?.shadowRoot?.querySelector('.root')
    const c = r?.view?.renderer?.getContents?.()[0]
    const a = r?.engine?.audio
    return {
        stage: root?.dataset.stage, reader: !!r, step: window.__step, section: c?.index, body: !!c?.doc?.body, index: r?.engine?.index,
        playing: r?.engine?.playing, switching: r?.engine?.switching, src: !!a?.src, ready: a?.readyState, net: a?.networkState, t: a?.currentTime,
        status: root?.querySelector('.status')?.textContent,
    }
})
const withTimeout = (p, ms) => Promise.race([p.then(() => true), new Promise(r => setTimeout(() => r(false), ms))])

for (let i = 0; i < rounds; i++) {
    const name = names[i % names.length]
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
    const page = await ctx.newPage()
    const logs = []
    page.on('console', m => logs.push(m.text().slice(0, 200)))
    page.on('pageerror', e => logs.push(`pageerror ${e.message}`))
    await page.goto(`http://127.0.0.1:${port}/dev/harness.html?user=soak-${i}`)
    await page.waitForFunction(() => window.__ready)
    const run = page.evaluate(async ([name, frac]) => {
        const step = s => { window.__step = s }
        step('open')
        if (!await window.openBook(window.__books.find(b => b.Name === name).Id)) throw new Error('openBook failed: ' + window.__lastError)
        const r = window.reader()
        if (r.engine) {
            step('seek')
            const e = r.timeline.entries[Math.floor(r.timeline.entries.length * frac)]
            await r.engine.seekEntry(e.index)
            step('play')
            await r.engine.play()
            step('listen')
            await new Promise(res => setTimeout(res, 600))
            if (!(r.engine.audio.currentTime > 0)) throw new Error('play() returned but audio is not running')
            r.engine.pause()
        }
        step('close')
        await r.close()
        step('done')
    }, [name, 0.1 + 0.85 * ((i * 7) % 10) / 10]).catch(e => { logs.push(`ERROR ${e.message}`); throw e })
    let ok = false
    try { ok = await withTimeout(run, 30000) } catch { }
    if (!ok) {
        failures++
        console.log(`round ${i} [${name}] HUNG/FAILED`, JSON.stringify(await Promise.race([dump(page), new Promise(r => setTimeout(() => r('page unresponsive'), 5000))]).catch(e => e.message)))
        console.log('   ' + logs.slice(-8).join('\n   '))
        run.catch(() => { })
    } else if (i % 10 === 9) console.log(`round ${i + 1}: ok so far (${failures} failures)`)
    await Promise.race([ctx.close().catch(() => { }), new Promise(r => setTimeout(r, 8000))])
}
console.log(`${rounds - failures}/${rounds} rounds passed`)
for (const b of burners) b.kill()
await browser.close(); server.kill()
process.exit(failures ? 1 : 0)
