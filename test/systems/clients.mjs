// The devices people read on: other browsers, small and large screens, touch and mouse. A real phone differs from this in
// what the system does (lock screen, silent switch, battery saving); how the pages look and work is the same engine.
//   node test/systems/systems.mjs --only docker-12.4 --keep     a Jellyfin with the plugin
//   node test/systems/clients.mjs [--only iphone,firefox]       every device on it
// Firefox and WebKit (Safari's engine): PLAYWRIGHT_BROWSERS_PATH=…\tools\browsers node node_modules/playwright-core/cli.js install firefox webkit
import { DEV } from '../../paths.mjs'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(DEV, 'tools', 'browsers')
const { chromium, firefox, webkit, devices } = await import('playwright-core')
const { EDGE, signIn, openBook, findBooks } = await import('./checks.mjs')

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const sys = arg('system', 'docker-12.4'), { base, name, password, user } = JSON.parse(readFileSync(join(DEV, 'jellyfin-test', `system-${sys}.json`), 'utf8')), shots = join(DEV, 'logs', 'clients'); mkdirSync(shots, { recursive: true })
const phone = (d, more) => ({ ...devices[d], ...more }), size = (width, height, more = {}) => ({ viewport: { width, height }, ...more })
const TV = 'Mozilla/5.0 (Linux; Android 12; TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const CLIENTS = {
    'edge-desktop': [chromium, size(1440, 900), 'Edge or Chrome on a PC'],
    'chrome-4k': [chromium, size(2560, 1440, { deviceScaleFactor: 1.5 }), 'a large 4K screen'],
    'chrome-small': [chromium, size(1024, 600), 'a small laptop'],
    'firefox-desktop': [firefox, size(1440, 900), 'Firefox on a PC'],
    'safari-mac': [webkit, size(1440, 900), 'Safari on a Mac'],
    'android-phone': [chromium, phone('Pixel 7'), 'a current Android phone'],
    'android-small': [chromium, { ...phone('Galaxy S8'), viewport: { width: 320, height: 640 } }, 'a small Android phone'],
    'android-fold': [chromium, { ...phone('Pixel 7'), viewport: { width: 720, height: 780 } }, 'a folding phone, opened'],
    'android-lying': [chromium, phone('Pixel 7 landscape'), 'an Android phone, lying'],
    'android-tablet': [chromium, phone('Galaxy Tab S4 landscape'), 'an Android tablet'],
    'firefox-phone': [firefox, size(412, 840, { hasTouch: true }), 'Firefox, as narrow as a phone'],
    iphone: [webkit, phone('iPhone 15'), 'an iPhone 15'],
    'iphone-se': [webkit, phone('iPhone SE'), 'the smallest iPhone'],
    'iphone-lying': [webkit, phone('iPhone 15 landscape'), 'an iPhone, lying'],
    ipad: [webkit, phone('iPad Pro 11'), 'an iPad'],
    'large-text': [chromium, size(1280, 800, { deviceScaleFactor: 1 }), 'large text in the browser (200%)', { zoom: 2 }],
    'high-contrast': [chromium, size(1280, 800, { forcedColors: 'active', reducedMotion: 'reduce' }), 'Windows high contrast, less motion'],
    'tv-browser': [chromium, size(1920, 1080, { userAgent: TV }), 'the web page on a TV'],
}
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
let T = null
const call = async (m, p, body) => { const r = await fetch(base + p, { method: m, headers: { Authorization: `MediaBrowser Client="ReadAlongFinTest", Device="clients", DeviceId="raf-clients", Version="1"${T ? `, Token="${T}"` : ''}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), t = await r.text(); if (!r.ok) throw new Error(`${m} ${p} -> ${r.status}`); return t ? JSON.parse(t) : null }
T = (await call('POST', '/Users/AuthenticateByName', { Username: name, Pw: password })).AccessToken
const { RABBIT, LOST } = await findBooks(call, user), lib = (await call('GET', `/UserViews?userId=${user}`)).Items.find(l => l.Name === 'Books')
const wanted = arg('only') ? Object.keys(CLIENTS).filter(k => arg('only').split(',').some(o => k.includes(o))) : Object.keys(CLIENTS), rows = [], running = new Map()

/** What is wrong with what is on the screen: things that stick out, buttons too small for a finger, text cut off. */
const look = page => page.evaluate(() => {
    const s = document.getElementById('readAlongFin').shadowRoot, W = innerWidth, H = innerHeight, bad = [], touch = matchMedia('(pointer:coarse)').matches
    for (const e of s.querySelectorAll('button,select,input,.title,.panel,header,footer')) {
        const b = e.getBoundingClientRect(), c = getComputedStyle(e); if (!b.width || c.visibility === 'hidden' || !e.checkVisibility?.({ opacityProperty: true })) continue
        const who = e.dataset?.act ?? e.className ?? e.tagName; if (b.right > W + 1 && b.left < W || b.left < -1 && b.right > 0) bad.push(`${who} sticks out by ${Math.round(Math.max(b.right - W, -b.left))}`)
        if (touch && e.tagName === 'BUTTON' && b.bottom > 0 && b.top < H && Math.min(b.width, b.height) < 32) bad.push(`${who} is only ${Math.round(b.width)}×${Math.round(b.height)}`)
    }
    if (document.documentElement.scrollWidth > W + 1) bad.push('the page scrolls sideways')
    return [...new Set(bad)]
})

for (const key of wanted) {
    const [engine, options, what, extra = {}] = CLIENTS[key], t0 = Date.now(), row = { key, what, notes: [], failed: null }; rows.push(row)
    let ctx
    try {
        if (!running.has(engine)) running.set(engine, await engine.launch(engine === chromium ? EDGE : { headless: true, ...engine === firefox ? { firefoxUserPrefs: { 'media.autoplay.default': 0, 'media.volume_scale': '0.0' } } : {} }))
        ctx = await running.get(engine).newContext(options); const page = await ctx.newPage(), errors = []; page.setDefaultTimeout(40000)
        page.on('pageerror', e => { if (/readalongfin/i.test(`${e.stack}`)) errors.push(e.message) })
        const app = (f, a, ms = 40000) => page.waitForFunction(f, a, { timeout: ms }), $ = s => page.locator(`#readAlongFin ${s}`), tap = async s => { const l = $(s).first(); options.hasTouch ? await l.tap() : await l.click() }, shot = n => page.screenshot({ path: join(shots, `${key} ${n}.png`) })
        const issues = []
        const see = async where => { for (const x of await look(page)) issues.push(`${where}: ${x}`) }
        if (extra.zoom) await page.addInitScript(z => addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = `${16 * z}px` }), extra.zoom)
        await signIn(page, base, { name, password })
        // the library
        await page.goto(key.startsWith('tv') ? `${base}/web/#/home` : `${base}/web/#/books?topParentId=${lib.Id}&collectionType=books`); await page.locator('.graFormats').first().waitFor(); await sleep(700); await shot('1 library')
        const strips = await page.evaluate(() => [...document.querySelectorAll('.graFormats')].filter(e => { const b = e.getBoundingClientRect(), c = e.closest('.cardBox').getBoundingClientRect(); return b.width < 20 || b.right > c.right + 1 }).length); if (strips) issues.push(`library: ${strips} strips do not fit their cards`)
        if (!key.startsWith('tv')) { // the authors, and the books of the first one
            const press = async s => { const l = page.locator(s).first(); await l.waitFor(); options.hasTouch ? await l.tap() : await l.click() }, wide = () => page.evaluate(() => [...document.querySelectorAll('.graAuthors .card')].filter(c => c.getBoundingClientRect().right > innerWidth + 2).length)
            await press('button:has([data-testid=SortByAlphaIcon]):visible'); await sleep(400); await press('#sort-popover .graSort'); await page.locator('.graAuthor').first().waitFor(); await sleep(700); await shot('1b authors'); if (await wide()) issues.push('authors: cards stick out')
            await press('.graAuthor .cardScalable'); await page.locator('.graAuthors .card[data-id] .graFormats').first().waitFor(); await sleep(500); await shot('1c author'); if (await wide()) issues.push('books of an author: cards stick out'); await page.evaluate(() => localStorage.removeItem('readalongfin:by-author'))
        }
        // a read-along: text, voice, the marked sentence, a page turned by hand, the panels
        await openBook(page, base, RABBIT.Id); await see('reader'); await shot('2 reader')
        const sound = await page.evaluate(() => document.createElement('audio').canPlayType('audio/mp4; codecs="mp4a.40.2"') || document.createElement('audio').canPlayType('audio/mpeg')); if (!sound) row.notes.push('no sound in this test browser')
        await page.evaluate(() => { const h = document.getElementById('readAlongFin').shadowRoot.querySelector('foliate-view'); return !!h })
        const word = () => page.evaluate(() => { const out = { sentence: null, page: null }, v = document.getElementById('readAlongFin').shadowRoot.querySelector('foliate-view'), r = v?.renderer; const d = r?.getContents?.()[0]?.doc; out.sentence = d?.querySelector('.gra-active')?.id ?? null; const c = d && out.sentence && d.defaultView.getComputedStyle(d.querySelector('.gra-active')); out.seen = !!c && (!/^rgba\(.*, 0\)$|^transparent$/.test(c.backgroundColor) || c.textDecorationLine !== 'none'); out.page = r?.page ?? null; out.pages = r?.pages ?? null; return out })
        if (sound) {
            await tap('[data-act=play]:visible'); await app(() => { const a = document.getElementById('readAlongFin').shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 0.6 })
            await tap('[data-act=nextChapter]:visible').catch(() => {}); for (let i = 0; i < 80 && !(await word()).sentence; i++) await sleep(500); const w = await word(); if (!w.sentence) issues.push('reader: no sentence was marked'); else if (!w.seen) issues.push('reader: the marked sentence does not look marked'); await shot('3 speaking')
            await tap('[data-act=play]:visible'); await app(() => document.getElementById('readAlongFin').shadowRoot.querySelector('audio').paused)
        }
        await tap('header [data-act=toc]'); await sleep(600); await see('contents'); await shot('4 contents'); await page.keyboard.press('Escape'); await sleep(400)
        await tap('header [data-act=settings]'); await sleep(600); await see('settings'); await shot('5 settings'); await page.keyboard.press('Escape'); await sleep(400)
        await tap('[data-act=close]'); await app(() => !document.getElementById('readAlongFin'))
        // an audiobook
        await openBook(page, base, LOST.Id).catch(e => { if (sound) throw e }); if (await page.locator('#readAlongFin').count()) {
            if (sound) await app(() => { const a = document.getElementById('readAlongFin').shadowRoot.querySelector('audio'); return a && a.currentTime > 0.3 }).catch(() => issues.push('listening: it did not begin by itself'))
            await sleep(500); await see('listening'); await shot('6 listening'); await tap('[data-act=close]'); await app(() => !document.getElementById('readAlongFin')) }
        if (errors.length) issues.push(`errors in the page: ${errors.join('; ')}`)
        if (issues.length) row.failed = issues.join('; ')
    } catch (e) { row.failed = String(e?.message ?? e).split('\n')[0].slice(0, 300); await ctx?.pages()[0]?.screenshot({ path: join(shots, `${key} failed.png`) }).catch(() => {}) }
    await ctx?.close().catch(() => {})
    console.log(`${row.failed ? 'FAIL' : 'ok  '} ${key.padEnd(16)} ${what}${row.notes.length ? ` (${row.notes.join(', ')})` : ''}, ${Math.round((Date.now() - t0) / 1000)} s${row.failed ? `\n       ${row.failed}` : ''}`)
}
for (const b of running.values()) await b.close()
console.log(`${rows.filter(r => !r.failed).length}/${rows.length} passed`)
process.exit(rows.some(r => r.failed) ? 1 : 0)
