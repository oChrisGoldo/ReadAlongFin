// What is looked at on every system: what depends on it, such as paths, ffmpeg, file rights, the address. The details of
// the reader are tested elsewhere (test/e2e).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'

const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
export const EDGE = { executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] }

export async function signIn(page, base, creds, ms = 90000) {
    await page.goto(`${base}/web/#/login`)
    const manual = page.locator('#txtManualName')
    await Promise.race([manual.waitFor({ timeout: ms }), page.locator('.btnManual:visible').waitFor({ timeout: ms }).then(() => page.locator('.btnManual:visible').click())])
    // on a slow server the form is drawn again while somebody types: then once more
    for (let i = 0; ; i++) {
        await manual.fill(creds.name); await page.locator('#txtManualPassword').fill(creds.password); await page.locator('.manualLoginForm button[type=submit]').click()
        if (await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: ms / 6 }).then(() => true, () => false)) return
        if (i > 4) throw new Error('could not sign in')
    }
}
export async function openBook(page, base, id, ms = 60000) {
    // a reader that was just closed takes its step back in the history a moment later; nobody is faster than that, but a test is
    await page.waitForFunction(() => !history.state?.readAlongFin, null, { timeout: 10000 }).catch(() => {})
    // the page of the last book may still be there for a moment, with a play button of its own
    if (await page.locator('.itemDetailPage:not(.hide)').count()) { await page.goto(`${base}/web/#/home`); await page.waitForFunction(() => !document.querySelector('.itemDetailPage:not(.hide)'), null, { timeout: ms }) }
    await page.goto(`${base}/web/#/details?id=${id}`)
    const b = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible, .mainDetailButtons .btnResume:not(.hide):visible').first()
    // Jellyfin may draw its button anew under the finger, and then nothing was pressed: people press again
    for (let i = 0; i < 3; i++) { await b.waitFor({ timeout: ms }); await sleep(500); await b.click(); if (await page.waitForFunction(() => document.getElementById('readAlongFin'), null, { timeout: Math.min(ms / 4, 12000) }).then(() => true, () => false)) break }
    await page.waitForFunction(() => document.getElementById('readAlongFin')?.shadowRoot.querySelector('.loading')?.hidden, null, { timeout: ms })
}
/** The test books, once Jellyfin has found them. */
export async function findBooks(call, user, slow = 1) {
    let items = []
    for (let i = 0; i < 120 * slow; i++) { items = (await call('GET', `/Items?recursive=true&includeItemTypes=Book,AudioBook&fields=Path&userId=${user}`)).Items; if (items.filter(x => x.Type === 'AudioBook').length >= 8 && items.filter(x => x.Type === 'Book').length >= 4) break; if (i % 40 === 39) await call('POST', '/Library/Refresh'); await sleep(1000) } // on a slow system the scan of the second library can be lost behind the first
    const of = re => items.find(i => re.test(i.Path)), all = { LOST: of(/Extinction Lost\.m4b$/), FIRST: of(/Old First\.m4b$/), RABBIT: of(/Velveteen Rabbit \(readaloud\)/), PLAIN: of(/plain gutenberg/) }
    if (Object.values(all).some(x => !x)) throw new Error(`Jellyfin found ${items.length} books: ${items.map(i => i.Path).join(', ').slice(0, 300)}`)
    return all
}

export async function checks({ base, call, user, creds, slow, shots, headers }) {
    mkdirSync(shots, { recursive: true })
    const { LOST, FIRST, RABBIT, PLAIN } = await findBooks(call, user, slow)
    const g = (id, what) => `/ReadAlongFin/Items/${id}/${what}`, raw = (p, h = {}) => fetch(base + p, { headers: { ...headers(), ...h } })
    return [
        ['the page carries the player, and the reader is served', async () => {
            const html = await (await fetch(`${base}/web/index.html`)).text(), cfg = await (await fetch(`${base}/web/config.json`)).json(), s = await call('GET', '/ReadAlongFin/Setup')
            assert(s.fileTransformation && s.inPages, s); assert(/id="readalongfin-player"/.test(html), 'no player in the page'); assert(cfg.plugins.includes('ReadAlongFinPlayer'), cfg.plugins)
            const r = await fetch(`${base}/ReadAlongFin/Client/readalongfin.js`); assert(r.ok && (await r.text()).length > 3e5); return `File Transformation ${s.fileTransformation}`
        }],
        ['a read-along: its narration is found and streamed', async () => {
            const t = (await call('GET', g(RABBIT.Id, 'Info'))).tracks, [name, x] = Object.entries(t)[0]; assert(x.available && x.kind === 'epub', t)
            const r = await raw(`${g(RABBIT.Id, 'Audio')}?${new URLSearchParams({ path: name })}`, { Range: 'bytes=1000-1999' }), b = await r.arrayBuffer(); assert(r.status === 206 && b.byteLength === 1000, [r.status, b.byteLength])
        }],
        ['an audiobook: cut at a pause by the server\'s own ffmpeg, streamed', async () => {
            const name = Object.keys((await call('GET', g(LOST.Id, 'Info'))).tracks)[0]; let p
            for (let i = 0; i < 80 * slow; i++) { p = await call('GET', g(LOST.Id, `Parts?${new URLSearchParams({ path: name, cuts: '0,1700,3000', free: '1700,3000' })}`)); if (p.parts[1].from < 1699.9 && p.parts[2].from < 2999.9) break; await sleep(400) }
            assert(p.parts.length === 3 && p.parts[1].from < 1699.9 && p.parts[2].from < 2999.9, ['no pauses found', p.parts])
            const r = await raw(g(LOST.Id, `Audio?${new URLSearchParams({ path: name, a: p.parts[1].a, b: p.parts[1].b, v: p.v })}`)), b = Buffer.from(await r.arrayBuffer()); assert(r.ok && b.subarray(4, 8).toString() === 'ftyp' && b.length > 1e6, [r.status, b.length]); return p.parts.map(x => x.from.toFixed(2)).join(' ')
        }],
        ['shorter pauses: the whole recording is listened to', async () => {
            const name = Object.keys((await call('GET', g(FIRST.Id, 'Info'))).tracks)[0]; let s
            for (let i = 0; i < 120 * slow; i++) { s = await call('GET', g(FIRST.Id, `Silences?${new URLSearchParams({ path: name })}`)); if (s.ready) break; await sleep(500) } assert(s.ready, s); return `${s.silences.length} pauses`
        }],
        ['marks, history, goals: written, read back, deleted', async () => {
            const id = randomUUID(), day = new Date().toISOString().slice(0, 10), at = new Date().toISOString()
            await call('PUT', g(LOST.Id, `Marks/${id}`), { kind: 'bookmark', created: at, updated: at, text: '', note: 'Größe – “ok” 日本', chapter: 'Part 1', spot: { fraction: 0.1, seconds: 600 } }); assert((await call('GET', g(LOST.Id, 'Marks'))).marks.some(m => m.note === 'Größe – “ok” 日本'))
            const x = await raw(g(LOST.Id, 'Marks/Export')); assert(/notes\.txt/.test(x.headers.get('content-disposition')) && (await x.text()).includes('日本')); await call('DELETE', g(LOST.Id, `Marks/${id}`))
            await call('PUT', g(LOST.Id, 'Time'), { device: 'systemtest1', days: { [day]: [61, 5] } }); await call('PUT', g(LOST.Id, 'Finished'), { on: day, auto: true }); await call('PUT', '/ReadAlongFin/History', { goals: { 2027: 12 } })
            const h = await call('GET', '/ReadAlongFin/History'); assert(h.days[day].join() === '61,5' && h.finished.length === 1 && h.goals['2027'] === 12, h); await call('DELETE', '/ReadAlongFin/History')
        }],
        ['dictionary, fonts, the next of a series, symbols', async () => {
            assert((await call('GET', '/ReadAlongFin/Define?word=mice')).found[0].word === 'mouse'); assert((await fetch(`${base}/ReadAlongFin/Client/fonts/dyslexic-400.woff2`)).ok)
            const x = await call('GET', g(FIRST.Id, 'Next')); assert(x.next?.title === 'Old Second', x); const f = (await call('GET', '/ReadAlongFin/Formats')).books; assert(f[RABBIT.Id]?.[2] && f[LOST.Id]?.[1], [f[RABBIT.Id], f[LOST.Id]])
        }],
        ['an age rating is given, and holds', async () => {
            await call('POST', '/ReadAlongFin/Ratings', { ids: [FIRST.Id], rating: 'PG-13' }); assert((await call('GET', `/Items/${FIRST.Id}?userId=${user}`)).OfficialRating === 'PG-13'); await call('POST', '/ReadAlongFin/Ratings', { ids: [FIRST.Id], rating: '' })
        }],
        ['settings are kept', async () => {
            const url = '/Plugins/b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10/Configuration', c = await call('GET', url); await call('POST', url, { ...c, AudioRoots: ['/listen', '/not/there'] }); const n = await call('GET', url), s = await call('GET', '/ReadAlongFin/Setup'); await call('POST', url, c); assert(n.AudioRoots.length === 2 && s.missing.join() === '/not/there', [n, s])
        }],
        ['by author: only the authors, then the books of one', async () => {
            const lib = (await call('GET', `/UserViews?userId=${user}`)).Items.find(l => l.Name === 'Audiobooks') ?? (await call('GET', `/UserViews?userId=${user}`)).Items.find(l => l.Name === 'Books'), { authors } = await call('GET', `/ReadAlongFin/Libraries/${lib.Id}/Authors`); assert(authors.length > 1, authors)
            const browser = await chromium.launch(EDGE)
            try {
                const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, ignoreHTTPSErrors: true })).newPage(), errors = [], ms = 60000 * slow
                page.on('pageerror', e => { if (/readalongfin/i.test(e.stack ?? '')) errors.push(e.message) }); page.setDefaultTimeout(ms); await signIn(page, base, creds, ms); await page.goto(`${base}/web/#/books?topParentId=${lib.Id}&collectionType=books`); await page.locator('.graFormats').first().waitFor()
                await page.locator('button:has([data-testid=SortByAlphaIcon]):visible').first().click(); await page.locator('#sort-popover .graSort').click(); await page.locator('.graAuthor').first().waitFor(); assert(await page.locator('.graAuthor').count() === authors.length, 'not every author'); assert(await page.locator('#booksPage .card[data-id]:visible').count() === 0, 'books are still shown')
                await page.screenshot({ path: join(shots, 'authors.png') }); await page.locator('.graAuthor .cardScalable').first().click(); await page.locator('.graAuthors .card[data-id] .graFormats').first().waitFor(); const n = await page.locator('.graAuthors .card[data-id]').count(); assert(n === authors[0].books, [n, authors[0]]); await page.screenshot({ path: join(shots, 'author.png') }); assert(!errors.length, errors); return `${authors.length} authors`
            } finally { await browser.close() }
        }],
        ['in the browser: symbols, a book that speaks, an audiobook, a plain book, and the place is kept', async () => {
            const browser = await chromium.launch(EDGE)
            try {
                const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, ignoreHTTPSErrors: true }), page = await ctx.newPage(), errors = [], ms = 60000 * slow
                page.on('pageerror', e => { if (/readalongfin/i.test(e.stack ?? '')) errors.push(e.message) }); page.setDefaultTimeout(30000 * slow)
                await signIn(page, base, creds, ms)
                const app = f => page.waitForFunction(f, null, { timeout: ms }), close = async () => { await page.locator('#readAlongFin [data-act=close]').first().click(); await app(() => !document.getElementById('readAlongFin')) }
                const lib = (await call('GET', `/UserViews?userId=${user}`)).Items.find(l => l.Name === 'Books')
                await page.goto(`${base}/web/#/books?topParentId=${lib.Id}&collectionType=books`); await page.locator('.graFormats').first().waitFor({ timeout: ms }); await page.screenshot({ path: join(shots, 'library.png') })
                await openBook(page, base, RABBIT.Id, ms); await page.locator('#readAlongFin [data-act=play]:visible').first().click()
                await app(() => { const a = document.getElementById('readAlongFin').shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 1 }); await sleep(1500); await page.screenshot({ path: join(shots, 'reading.png') })
                await close()
                let p = null; for (let i = 0; i < 20 * slow && !p; i++) { await sleep(1000); p = (await call('GET', `/DisplayPreferences/readalongfin-${RABBIT.Id}?userId=${user}&client=ReadAlongFin`)).CustomPrefs?.position } // a slow server takes its time
                assert(p && JSON.parse(p).narration?.time > 0, ['no place was saved', p])
                await openBook(page, base, LOST.Id, ms); await app(() => { const a = document.getElementById('readAlongFin').shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 0.5 }); await page.screenshot({ path: join(shots, 'listening.png') }); await close()
                await openBook(page, base, PLAIN.Id, ms); await close()
                assert(!errors.length, errors)
            } finally { await browser.close() }
        }],
    ]
}

/** Without File Transformation the reader cannot be in the pages. The plugin's page has to say so, and Jellyfin has to work as before. */
export async function checksAlone({ base, call, user, creds, slow, shots }) {
    mkdirSync(shots, { recursive: true })
    const { PLAIN } = await findBooks(call, user, slow)
    return [
        ['the pages are Jellyfin\'s own', async () => { const html = await (await fetch(`${base}/web/index.html`)).text(), cfg = await (await fetch(`${base}/web/config.json`)).json(); assert(!/readalongfin/i.test(html) && !cfg.plugins.includes('ReadAlongFinPlayer')) }],
        ['what is missing is said, on the plugin\'s page', async () => {
            const s = await call('GET', '/ReadAlongFin/Setup'); assert(!s.fileTransformation && s.inPages === false, s)
            const browser = await chromium.launch(EDGE)
            try {
                const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); await signIn(page, base, creds)
                await page.goto(`${base}/web/#/configurationpage?name=ReadAlongFin`); const t = page.locator('.graTrouble:not([hidden])'); await t.waitFor({ timeout: 30000 }); await page.screenshot({ path: join(shots, 'settings.png') }); assert(/File Transformation/.test(await t.innerText()))
                // the standard reader opens the book
                await page.goto(`${base}/web/#/details?id=${PLAIN.Id}`); const b = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible').first(); await b.waitFor(); await sleep(500); await b.click(); await page.locator('#bookPlayer').waitFor({ timeout: 30000 })
            } finally { await browser.close() }
        }],
    ]
}
