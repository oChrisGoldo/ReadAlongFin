// "Author" in the sort menu of a library of books: first the authors, then their books, series by series. On the isolated test server.
//   node test/e2e/authors.mjs [--only text] [--keep] [--shot dir]        makes a library of small files and removes it again
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { BlobWriter, TextReader, ZipWriter, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] ?? true : d }
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10', LIB = 'Author test', dir = join(DEV, 'pipeline-test', `authors-${Date.now().toString(36)}`)
const creds = JSON.parse(readFileSync(join(DEV, 'jellyfin-test/test-credentials.json'), 'utf8')), sleep = ms => new Promise(r => setTimeout(r, ms))
const call = (method, path, token, body) => fetch(base + path, { method, headers: { Authorization: `MediaBrowser Client="Jellyfin Web", Device="author-test", DeviceId="gra-authors", Version="1"${token ? `, Token="${token}"` : ''}`, 'User-Agent': 'Mozilla/5.0 (test)', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
const json = async (...a) => { const r = await call(...a), t = await r.text(); if (!r.ok) throw new Error(`${a[0]} ${a[1]}: ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null }
let bad = 0, n = 0
const assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
const test = async (name, fn) => { if (arg('only') && !name.includes(arg('only'))) return; n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, 4).join('\n       ')}`) } }

async function put(path, title, author, { series, number, rating } = {}) {
    const z = new ZipWriter(new BlobWriter('application/epub+zip')), add = (name, text) => z.add(name, new TextReader(text)), x = s => s.replace(/&/g, '&amp;')
    await z.add('mimetype', new TextReader('application/epub+zip'), { level: 0 })
    await add('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    await add('book.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:identifier id="i">${x(title)}</dc:identifier><dc:title>${x(title)}</dc:title>${author ? `<dc:creator opf:role="aut">${x(author)}</dc:creator>` : ''}<dc:language>en</dc:language>${series ? `<meta name="calibre:series" content="${series}"/><meta name="calibre:series_index" content="${number}"/>` : ''}</metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`)
    await add('c.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>One line.</p></body></html>`)
    const f = join(dir, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, Buffer.from(await (await z.close()).arrayBuffer())); if (rating) rated.push([title, rating])
}
const rated = [], ROW = 'The Long Row'
rmSync(dir, { recursive: true, force: true })
await put('P/Zeta/Zeta.epub', 'Zeta', 'J.K. Penner', { series: ROW, number: 10 })
await put('P/Alpha/Alpha.epub', 'Alpha', 'J. K. Penner', { series: ROW, number: 2 })
await put('P/Mid/Mid.epub', 'Mid', 'J. K. Penner', { series: ROW, number: 1 })
await put('P/Loner/Loner.epub', 'Loner', 'J. K. Penner', { series: 'Only One of It', number: 1 })
await put('P/Both/Both.epub', 'Both', 'Ben Binder & J. K. Penner')
await put('B/Comma/Comma.epub', 'Comma', 'Binder, Ben')
await put('Z/Accent/Accent.epub', 'Accent', 'Émile Zephyr')
await put('Audiobooks/Fay Folder/Without a Name/Without a Name.epub', 'Without a Name', '')
await put('Nobody.epub', 'Nobody', '')
await put('O/Grown/Grown.epub', 'Grown', 'Only Adult', { rating: 'R' })
await put('M/Many/Many.epub', 'Many', 'Cy Twain; Robin Buss - translator')
const COUNT = 11

const admin = await json('POST', '/Users/AuthenticateByName', null, { Username: creds.admin.name, Pw: creds.admin.password }), T = admin.AccessToken, U = admin.User.Id
const config = change => json('GET', `/Plugins/${PLUGIN}/Configuration`, T).then(c => json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { ...c, ...change })), before = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T)
const drop = () => call('DELETE', `/Library/VirtualFolders?name=${encodeURIComponent(LIB)}`, T), scanning = async () => (await json('GET', '/ScheduledTasks', T)).some(t => t.Key === 'RefreshLibrary' && t.State !== 'Idle')
const somebody = async (policy, run) => {
    const pw = randomBytes(12).toString('base64url'), u = await json('POST', '/Users/New', T, { Name: `gra-authors-${randomBytes(3).toString('hex')}`, Password: pw })
    try { await json('POST', `/Users/${u.Id}/Policy`, T, { ...u.Policy, ...policy }); return await run((await json('POST', '/Users/AuthenticateByName', null, { Username: u.Name, Pw: pw })).AccessToken, u, pw) } finally { await call('DELETE', `/Users/${u.Id}`, T) }
}
let browser
try {
    await drop(); for (let i = 0; i < 300 && await scanning(); i++) await sleep(1000)
    await config({ Enabled: true, Formats: true, OneCard: true, ByAuthor: true, BooksFirst: true })
    await json('POST', `/Library/VirtualFolders?name=${encodeURIComponent(LIB)}&collectionType=books&refreshLibrary=true`, T, { LibraryOptions: { Enabled: true, EnableRealtimeMonitor: false, EnableInternetProviders: false, SaveLocalMetadata: false, PathInfos: [{ Path: dir }], TypeOptions: [] } })
    const lib = (await json('GET', '/Library/VirtualFolders', T)).find(l => l.Name === LIB).ItemId, all = async () => (await json('GET', `/Items?userId=${U}&parentId=${lib}&recursive=true&includeItemTypes=Book,AudioBook&fields=Path,SeriesName,People`, T)).Items
    let items = []; for (const end = Date.now() + 120000; Date.now() < end; await sleep(1000)) { items = await all(); if (items.length === COUNT && items.some(i => i.Name === 'Without a Name') && !await scanning()) break }
    assert(items.length === COUNT, items.map(i => i.Name)); const id = title => items.find(i => i.Name === title).Id, nameOf = x => items.find(i => i.Id === x)?.Name ?? x
    for (const [t, rating] of rated) await call('POST', '/ReadAlongFin/Ratings', T, { ids: [id(t)], rating })
    const L = `/ReadAlongFin/Libraries/${lib}`, authors = async (t = T) => (await json('GET', `${L}/Authors`, t)).authors, books = async (a, t = T) => (await json('GET', `${L}/Books?author=${encodeURIComponent(a)}`, t)).series.map(s => [s.name, s.books.map(b => nameOf(b.id)).join()])

    await test('every author once, from A to Z, however the files spell the name; without a name at the end', async () => {
        const a = await authors(), want = 'Ben Binder 2,Cy Twain 1,Émile Zephyr 1,Fay Folder 1,J. K. Penner 5,Only Adult 1, 1'; assert(a.map(x => `${x.name} ${x.books}`).join() === want, a.map(x => `${x.name} ${x.books}`).join()); return `${a.length - 1} authors`
    })
    await test('the books of one: a series in its order, then what stands alone; a series of one book is none', async () => {
        const b = await books('jk penner'); assert(JSON.stringify(b) === JSON.stringify([[ROW, 'Mid,Alpha,Zeta'], ['', 'Both,Loner']]), b); assert((await books('Ben Binder'))[0][1] === 'Both,Comma'); assert((await books(''))[0][1] === 'Nobody'); assert((await call('GET', `${L}/Books?author=nobody%20else`, T)).status === 404)
    })
    await test('everybody sees their own: no library, no authors; a child does not see who writes for adults', async () => {
        assert((await call('GET', `${L}/Authors`)).status === 401); assert((await call('GET', `/ReadAlongFin/Libraries/${'0'.repeat(32)}/Authors`, T)).status === 404 && (await call('GET', `/ReadAlongFin/Libraries/${id('Zeta')}/Authors`, T)).status === 404)
        await somebody({ EnableAllFolders: false, EnabledFolders: [] }, async t => { for (const p of ['Authors', 'Books?author=J.K.%20Penner']) assert((await call('GET', `${L}/${p}`, t)).status === 404, p) })
        await somebody({ MaxParentalRating: 13 }, async t => { const a = await authors(t); assert(a.length === 6 && !a.some(x => x.name === 'Only Adult'), a.map(x => x.name)); assert((await call('GET', `${L}/Books?author=Only%20Adult`, t)).status === 404) })
    })

    // ---------- the pages ----------
    browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
    for (const [where, device] of [['a phone', { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }], ['a desk', { viewport: { width: 1280, height: 720 } }]]) {
        const page = await (await browser.newContext(device)).newPage(), errors = [], PAGE = '#booksPage:not(.hide)', plain = `#/books?topParentId=${lib}&collectionType=books`
        page.on('pageerror', e => { if (/readalongfin/i.test(`${e.stack}`)) errors.push(e.message) })
        await page.goto(`${base}/web/#/login`)
        for (const end = Date.now() + 60000; await page.evaluate(() => location.hash.includes('login')).catch(() => true);) {
            assert(Date.now() < end, 'web login did not complete')
            try { const m = page.locator('#txtManualName:visible'); if (await m.count()) { await m.first().fill(creds.admin.name, { timeout: 3000 }); await page.locator('#txtManualPassword:visible').first().fill(creds.admin.password, { timeout: 3000 }); await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 }); await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: 10000 }).catch(() => { }); continue } const b = page.locator('.btnManual:visible'); if (await b.count()) await b.first().click({ timeout: 3000 }) } catch { /* look again */ }
            await sleep(300)
        }
        const go = async (hash, sel) => { await page.goto('about:blank'); await page.goto(`${base}/web/${hash}`); await page.waitForSelector(sel, { timeout: 30000 }) }
        const sort = async what => { await page.locator('button:has([data-testid=SortByAlphaIcon]):visible').first().click(); await page.waitForSelector('#sort-popover .graSort'); await sleep(350); const m = await page.evaluate(() => [...document.querySelectorAll('#sort-popover li')].map(l => { const s = l.querySelector('.MuiListItemIcon-root svg'); return l.innerText.trim() + (s && s.style.visibility !== 'hidden' ? '*' : '') })); if (what) { await page.locator('#sort-popover li', { hasText: what }).first().click(); await sleep(500) } return m }
        const leave = async what => { await sort(what); if (await page.locator('#sort-popover').count()) await page.keyboard.press('Escape'); await closed() } // Jellyfin leaves its menu open
        const names = () => page.evaluate(p => [...document.querySelectorAll(`${p} .graAuthor .cardText-first`)].map(e => e.innerText.trim()), PAGE), shown = () => page.evaluate(p => [...document.querySelectorAll(`${p} .card`)].filter(c => c.offsetParent).map(c => c.querySelector('.cardText-first').innerText.trim()), PAGE), closed = () => page.waitForFunction(() => !document.querySelector('#sort-popover'))
        const shot = async w => { if (arg('shot')) { await sleep(700); await page.screenshot({ path: join(arg('shot'), `authors-${where.slice(2)}-${w}.png`) }) } }

        await test(`${where}: "Author" is in the sort menu; it shows only the authors`, async () => {
            await go(plain, `${PAGE} .card`); await sleep(500); const m = await sort('Author'); assert(m[0] === 'Name*' && m[1] === 'Author', m); await page.waitForSelector(`${PAGE} .graAuthor`); await closed()
            const a = await names(); assert(a.join() === 'Ben Binder,Cy Twain,Émile Zephyr,Fay Folder,J. K. Penner,Only Adult,Unknown author', a); assert((await shown()).join() === a.join(), 'books are shown as well'); await shot('1'); return `${a.length} cards`
        })
        await test(`${where}: a tap on one shows the books in order, with their symbols; a book opens; Back leads to the author, then to all`, async () => {
            await page.locator(`${PAGE} .graAuthor .cardScalable`).nth(4).click(); await page.waitForSelector(`${PAGE} .graAuthors .card[data-id] .graFormats`); const s = await shown(); assert(s.join() === 'Mid,Alpha,Zeta,Both,Loner', s)
            const t = await page.evaluate(p => [document.querySelector(`${p} .graTop bdi`).innerText, ...[...document.querySelectorAll(`${p} .graAuthors h3`)].map(h => h.innerText), document.querySelector(`${p} .graAuthors .cardText-secondary`).innerText], PAGE); assert(t.join() === `J. K. Penner,${ROW},Other books,Book 1`, t); await shot('2')
            await page.locator(`${PAGE} .graAuthors .card[data-id] .cardScalable`).nth(1).click(); await page.waitForFunction(i => location.hash.includes(i) && document.querySelector('.itemDetailPage:not(.hide)'), id('Alpha')); await sleep(500)
            await page.goBack(); await page.waitForSelector(`${PAGE} .graAuthors .card[data-id]`); assert((await shown()).length === 5, await shown()); await page.goBack(); await page.waitForSelector(`${PAGE} .graAuthor`); assert((await shown()).length === 7, await shown())
            await page.locator(`${PAGE} .graAuthor .cardScalable`).first().click(); await page.waitForSelector(`${PAGE} .graTop button`); await page.locator(`${PAGE} .graTop button`).click(); await page.waitForSelector(`${PAGE} .graAuthor`); assert((await names()).length === 7)
        })
        await test(`${where}: the choice stays, also after a reload; chosen again it goes from Z to A; the letters lead to an author`, async () => {
            await go(plain, `${PAGE} .graAuthor`); await sleep(400); let m = await sort('Author'); assert(m[0] === 'Name' && m[1] === 'Author*', m); await closed(); let a = await names(); assert(a.join() === 'Only Adult,J. K. Penner,Fay Folder,Émile Zephyr,Cy Twain,Ben Binder,Unknown author', a); await sort('Author'); await closed(); assert((await names())[0] === 'Ben Binder')
            const letter = page.locator(`${PAGE} .alphaPicker-fixed-right button[value="O"]`); if (await letter.count()) { // Jellyfin shows them only on screens that are high enough
                await letter.click(); await sleep(900); const top = await page.evaluate(p => { const c = [...document.querySelectorAll(`${p} .graAuthor`)].find(c => c.innerText.includes('Only Adult')).getBoundingClientRect(); return [c.top, c.bottom, innerHeight, scrollY] }, PAGE); assert(top[0] >= 0 && top[0] < top[2] && (top[3] > 0 || where === 'a desk'), top); assert((await names()).length === 7, 'the letter filtered something') } else assert(false, 'no letters')
        })
        await test(`${where}: another order brings the books back as they were; folders and films know nothing of it`, async () => {
            await leave('Name'); await page.waitForFunction(p => !document.querySelector(`${p} .graAuthors`), PAGE); const s = await shown(); assert(s.length === COUNT && s.join() === [...s].sort((a, b) => a.localeCompare(b)).join(), s); assert(await page.locator('[data-gra-off]').count() === 0); assert((await sort())[0] === 'Name*'); await page.keyboard.press('Escape'); await closed()
            await sort('Author'); await closed(); await go(`${plain}&tab=0`, PAGE); await sleep(1500); assert(await page.locator('.graAuthors, #booksPage.graByAuthor').count() === 0, 'in the folders'); await go(plain, `${PAGE} .graAuthor`); await leave('Date Added'); await sleep(500); assert((await shown()).length === COUNT); assert(!errors.length, errors)
            await page.evaluate(() => localStorage.removeItem('readalongfin:by-author')); await leave('Name')
        })
        await test(`${where}: the server is gone: said, with a way to try again`, async () => {
            await go(plain, `${PAGE} .card`); await page.route('**/Libraries/**', r => r.abort()); await sleep(300); await sort('Author'); await page.waitForSelector(`${PAGE} .graTell button`); await page.unroute('**/Libraries/**'); await page.locator(`${PAGE} .graTell button`).click(); await page.waitForSelector(`${PAGE} .graAuthor`); await leave('Name'); assert(!errors.length, errors)
        })
        if (where === 'a desk') await test('switched off: no "Author", and nothing to ask for', async () => {
            await config({ ByAuthor: false }); assert((await call('GET', `${L}/Authors`, T)).status === 404); await go(plain, `${PAGE} .card`); await sleep(400); await page.locator('button:has([data-testid=SortByAlphaIcon]):visible').first().click(); await page.waitForSelector('#sort-popover li'); await sleep(400); assert(await page.locator('.graSort').count() === 0); await config({ ByAuthor: true })
        })
        await page.context().close()
    }
} catch (e) { bad++; console.log(`FAIL - ${e.stack}`) } finally {
    await browser?.close(); await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, before)
    if (!arg('keep')) {
        await drop(); rmSync(dir, { recursive: true, force: true })
        const left = async () => (await json('GET', `/Items?userId=${U}&recursive=true&includeItemTypes=Book,AudioBook,Folder&fields=Path&limit=5000`, T)).Items.filter(i => i.Path?.startsWith(dir)).length
        await call('POST', '/Library/Refresh', T); for (let i = 0; i < 120 && await left(); i++) await sleep(1000); for (let i = 0; i < 180 && await scanning(); i++) await sleep(1000)
        if (await left()) { bad++; console.log(`FAIL - ${await left()} files of this test are still in the library`) }
    }
}
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
