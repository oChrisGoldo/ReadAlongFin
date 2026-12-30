// Diagnostic: replay the text→audio test step by step with timeouts and print state.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
const books = process.argv[2], name = process.argv[3]
const port = 8790
const server = spawn(process.execPath, ['dev/server.mjs', '--books', books, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', d => String(d).includes('dev server') && ok()))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage()
const logs = []
page.on('console', m => logs.push(`${m.type()}: ${m.text()}`))
page.on('pageerror', e => logs.push(`pageerror: ${e.message}`))
const step = async (label, fn, ms = 15000) => {
    const t = Date.now()
    try { const r = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT')), ms))]); console.log(`${label}: ok ${Date.now() - t}ms ${JSON.stringify(r ?? null)?.slice(0, 300)}`) }
    catch (e) { console.log(`${label}: ${e.message.slice(0, 300)} after ${Date.now() - t}ms`) }
}
const state = () => page.evaluate(() => { const r = window.reader(); const c = r?.view?.renderer?.getContents?.()[0]; return { section: c?.index, body: !!c?.doc?.body, entry: r?.engine?.index, paused: r?.engine?.audio?.paused, t: r?.engine?.audio?.currentTime, src: !!r?.engine?.audio?.src, status: document.getElementById('goldReadAlong')?.shadowRoot?.querySelector('.status')?.textContent } })
await page.goto(`http://127.0.0.1:${port}/dev/harness.html?user=dbg`)
await page.waitForFunction(() => window.__ready)
await step('open', () => page.evaluate(n => window.openBook(window.__books.find(b => b.Name === n).Id), name), 60000)
await step('state0', state)
await step('goTo first narrated', () => page.evaluate(async () => { const r = window.reader(); const s = Math.min(...r.timeline.sectionRanges.keys()); await r.view.renderer.goTo({ index: s }); return s }))
await step('state1', state)
await step('click', () => page.evaluate(() => { const r = window.reader(); const { doc, index } = r.view.renderer.getContents()[0]; const e = r.timeline.entries.find(e => e.section === index && /matched/.test(e.type) && !/unmatched/.test(e.type)); doc.getElementById(e.fragment).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); return e.fragment }))
await step('state2', state)
await step('play', () => page.evaluate(() => window.reader().engine.play()), 30000)
await step('state3', state)
await new Promise(r => setTimeout(r, 2000))
await step('state4', state)
console.log(logs.slice(-25).join('\n'))
await browser.close(); server.kill()
