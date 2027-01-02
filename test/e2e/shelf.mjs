// What a book exists as: EPUB, audiobook, read-along. Matching, one card for each book, the symbols, on the isolated test server.
//   node test/e2e/shelf.mjs [--only text] [--keep]        makes a library of small files and removes it again
import { DEV, JELLYFIN } from '../../paths.mjs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { BlobWriter, TextReader, ZipWriter, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] ?? true : d }
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10', LIB = 'Shelf test'
const dir = join(DEV, 'pipeline-test', `shelf-${Date.now().toString(36)}`) // Jellyfin remembers what it knew about a path
const creds = JSON.parse(readFileSync(join(DEV, 'jellyfin-test/test-credentials.json'), 'utf8')), sleep = ms => new Promise(r => setTimeout(r, ms))
const WEB = { client: 'Jellyfin Web', agent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36' }, APP = { client: 'Findroid', agent: 'okhttp/5.1.0' }
const call = (method, path, token, { body, as = WEB } = {}) => fetch(base + path, { method, headers: { Authorization: `MediaBrowser Client="${as.client}", Device="shelf-test", DeviceId="gra-shelf-${as.client.length}", Version="1"${token ? `, Token="${token}"` : ''}`, 'User-Agent': as.agent, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
const json = async (...a) => { const r = await call(...a), t = await r.text(); if (!r.ok) throw new Error(`${a[0]} ${a[1]}: ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null }
let bad = 0, n = 0
const assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
const test = async (name, fn) => { if (arg('only') && !name.includes(arg('only'))) return; n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.stack ?? e).split('\n').filter(l => !/node_modules|node:internal/.test(l)).slice(0, 4).join('\n       ')}`) } }

// ---------- the books ----------
// a recording without a title in the file: then Jellyfin takes the name of the folder, number and all
const sound = join(tmpdir(), 'gra-shelf.m4b')
execFileSync(join(JELLYFIN, 'ffmpeg.exe'), ['-v', 'error', '-y', '-t', '20', '-i', join(DEV, 'pipeline-test/listen/Test Author/Old Favourites/Old First/Old First.m4b'), '-map', '0:a', '-map_metadata', '-1', '-map_chapters', '-1', '-c', 'copy', '-f', 'ipod', sound])
const put = (p, b) => { const f = join(dir, p); mkdirSync(dirname(f), { recursive: true }); b == null ? copyFileSync(sound, f) : writeFileSync(f, b); return f }
async function epub(title, author, voice, subject) {
    const z = new ZipWriter(new BlobWriter('application/epub+zip')), add = (name, text) => z.add(name, new TextReader(text))
    await z.add('mimetype', new TextReader('application/epub+zip'), { level: 0 })
    await add('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    await add('book.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator>${subject ? `<dc:subject>${subject}</dc:subject>` : ''}<dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"${voice ? ' media-overlay="s"' : ''}/>${voice ? '<item id="s" href="c.smil" media-type="application/smil+xml"/>' : ''}</manifest><spine><itemref idref="c"/></spine></package>`)
    await add('c.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><p id="a">One line.</p></body></html>`)
    if (voice) {
        await add('c.smil', '<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><par><text src="c.xhtml#a"/><audio src="audio/a.m4b" clipBegin="0s" clipEnd="2s"/></par></body></smil>')
        await add('META-INF/readalongfin.json', JSON.stringify({ v: 1, audio: { 'audio/a.m4b': voice } }))
    }
    return Buffer.from(await (await z.close()).arrayBuffer())
}
rmSync(dir, { recursive: true, force: true })
const size = statSync(sound).size, voice = file => ({ file, bytes: size })
put('Audio/Ann Author/Alpha Tales/First Light [B000000001]/Ann Author - First Light.m4b')
put('Text/Ann Author/Alpha Tales/First Light [B000000001]/first light (Ann Author) (some-site).epub', await epub('First Light: Alpha Tales Book 1', 'Ann Author'))
put('Both/Ann Author/First Light/First Light.epub', await epub('First Light', 'Ann Author', voice('Ann Author\\Alpha Tales\\First Light [B000000001]\\Ann Author - First Light.m4b')))
put('Audio/Ann Author/Alpha Tales/Second Wind_ A Novel [B000000002]/Ann Author - Second Wind.m4b')
put('Text/Ann Author/Elsewhere/2nd [B000000002]/2.epub', await epub('Second Wind', 'Ann Author'))
put('Audio/Ann Author/Third Time [B000000003]/Third Time.m4b')
put('Text/Ben Binder/Only Words/Only Words.epub', await epub('Only Words', 'Ben Binder', null, 'Teen &amp; Young Adult'))
put('Audio/Ben Binder/The Same Name [B000000004]/The Same Name.m4b')
put('Audio/Ben Binder/The Same Name_ Booktrack Edition [B000000005]/The Same Name_ Booktrack Edition.m4b')
put('Text/Loose/The Same Name.epub', await epub('The Same Name', 'Ben Binder'))
put('Text/Loose/Third Time.epub', await epub('Third Time', 'Somebody Else'))
put('Both/Cid Coder/No Recording/No Recording.epub', await epub('No Recording', 'Cid Coder', { file: 'gone\\gone.m4b', bytes: 1 }))
put('Text/Cid Coder/No Recording/No Recording.epub', await epub('No Recording', 'Cid Coder'))

const admin = await json('POST', '/Users/AuthenticateByName', null, { body: { Username: creds.admin.name, Pw: creds.admin.password } }), T = admin.AccessToken, U = admin.User.Id
const config = change => json('GET', `/Plugins/${PLUGIN}/Configuration`, T).then(async c => { await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: { ...c, ...change } }); return c })
const before = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T)
const drop = () => call('DELETE', `/Library/VirtualFolders?name=${encodeURIComponent(LIB)}`, T)
let browser
const scanning = async () => (await json('GET', '/ScheduledTasks', T)).some(t => t.Key === 'RefreshLibrary' && t.State !== 'Idle')
try {
    await drop()
    for (let i = 0; i < 300 && await scanning(); i++) await sleep(1000) // the next scan waits for this one, which may look up authors for minutes
    await config({ AudioRoots: [...before.AudioRoots, join(dir, 'Audio')], Formats: true, OneCard: true, TidyNames: true, Audiobooks: true, Enabled: true })
    await json('POST', `/Library/VirtualFolders?name=${encodeURIComponent(LIB)}&collectionType=books&refreshLibrary=true`, T, { body: { LibraryOptions: { Enabled: true, EnableRealtimeMonitor: false, EnableInternetProviders: false, SaveLocalMetadata: false, PathInfos: ['Both', 'Audio', 'Text'].map(p => ({ Path: join(dir, p) })), TypeOptions: [] } } })
    const lib = (await json('GET', '/Library/VirtualFolders', T)).find(l => l.Name === LIB).ItemId
    const all = async (more = '', o = { as: APP }) => (await json('GET', `/Items?userId=${U}&parentId=${lib}&recursive=true&includeItemTypes=Book,AudioBook&fields=Path,SortName&sortBy=SortName${more}`, T, o))
    const COUNT = 13
    for (const end = Date.now() + 120000; Date.now() < end; await sleep(1000)) { const r = await all(); if (r.TotalRecordCount === COUNT && r.Items.every(i => i.Type === 'Book' || i.RunTimeTicks) && r.Items.some(i => i.Name === 'Second Wind: A Novel')) break }
    await sleep(1500)
    const items = (await all()).Items, at = re => { const i = items.find(i => re.test(i.Path)); if (!i) throw new Error(`no item ${re} among ${items.map(i => i.Path.slice(dir.length)).join(' | ')}`); return i }
    const formats = async (t = T) => (await json('GET', '/ReadAlongFin/Formats', t)).books
    const F = { ra1: at(/Both.*First Light/), au1: at(/Audio.*First Light/), tx1: at(/Text.*first light/), au2: at(/Audio.*Second Wind/), tx2: at(/2\.epub/), au3: at(/Audio.*Third Time/), txOther: at(/Loose.*Third Time/), words: at(/Only Words/), same: at(/Audio.*The Same Name \[/), track: at(/Booktrack/), txSame: at(/Loose.*The Same Name/), raNo: at(/Both.*No Recording/), txNo: at(/Text.*No Recording/) }

    await test('all files are in the library', () => { assert(items.length === COUNT, items.map(i => i.Path)); return `${items.length} files` })
    await test('matching: by the recording, by the folder, by the number, by title and author; never by a title alone', async () => {
        const b = await formats(), is = (i, ...want) => { const got = b[i.Id]; assert(got && got.every((x, k) => x === (want[k]?.Id ?? 0)), [i.Path.slice(dir.length), got, want.map(w => w?.Id ?? 0)]) }
        for (const i of [F.ra1, F.au1, F.tx1]) is(i, F.tx1, F.au1, F.ra1)
        for (const i of [F.au2, F.tx2]) is(i, F.tx2, F.au2, null)
        is(F.au3, null, F.au3, null); is(F.txOther, F.txOther, null, null) // the same title by somebody else
        is(F.words, F.words, null, null)
        for (const i of [F.same, F.txSame]) is(i, F.txSame, F.same, null)
        is(F.track, null, F.track, null) // another recording keeps its own card
        for (const i of [F.raNo, F.txNo]) is(i, F.txNo, null, F.raNo)
    })
    const shown = [F.ra1, F.au2, F.au3, F.txOther, F.words, F.same, F.track, F.raNo], ids = r => r.Items.map(i => i.Id).sort().join()
    await test('one card for each book on Jellyfin\'s pages, with the right number; other apps see every file', async () => {
        const web = await all('&limit=5', { as: WEB }), rest = await all('&limit=5&startIndex=5', { as: WEB })
        assert(web.TotalRecordCount === shown.length && web.Items.length === 5 && rest.Items.length === 3, [web.TotalRecordCount, web.Items.length, rest.Items.length])
        assert(ids({ Items: [...web.Items, ...rest.Items] }) === ids({ Items: shown }), web.Items.map(i => i.Name)); assert((await all()).TotalRecordCount === COUNT)
        const old = await json('GET', `/Users/${U}/Items?parentId=${lib}&recursive=true&includeItemTypes=Book,AudioBook`, T); assert(ids(old) === ids({ Items: shown }), 'the old address'); return `${COUNT} files, ${web.TotalRecordCount} cards`
    })
    await test('what is asked for by name is never hidden: an id, favorites, what one is in the middle of', async () => {
        const one = await json('GET', `/Items?userId=${U}&ids=${F.au1.Id}`, T); assert(one.Items.length === 1, 'by id'); assert((await json('GET', `/Items/${F.tx1.Id}?userId=${U}`, T)).Id === F.tx1.Id)
        await json('POST', `/UserFavoriteItems/${F.au1.Id}?userId=${U}`, T); try { assert(ids(await all('&isFavorite=true', { as: WEB })) === F.au1.Id, 'favorite'); assert(ids(await all('&filters=IsFavorite', { as: WEB })) === F.au1.Id, 'favorite by filter') } finally { await json('DELETE', `/UserFavoriteItems/${F.au1.Id}?userId=${U}`, T) }
    })
    await test('folders whose books are all shown elsewhere do not open empty', async () => {
        const top = await json('GET', `/Items?userId=${U}&parentId=${lib}&recursive=false&includeItemTypes=Folder,AudioBook,Book`, T), every = await json('GET', `/Items?userId=${U}&parentId=${lib}&recursive=false&includeItemTypes=Folder,AudioBook,Book`, T, { as: APP })
        const names = r => r.Items.map(i => i.Name).sort().join(); assert(names(top) === 'Ann Author,Ann Author,Ben Binder,Ben Binder,Cid Coder,Loose', names(top)); assert(every.Items.length === 8, names(every))
    })
    await test('the newest and the search: one of each, and rows stay full', async () => {
        const l = await json('GET', `/Items/Latest?userId=${U}&parentId=${lib}&limit=8&includeItemTypes=Book,AudioBook`, T); assert(l.length === 8 && ids({ Items: l }) === ids({ Items: shown }), l.map(i => i.Name))
        const s = await json('GET', `/Items?userId=${U}&searchTerm=First Light&recursive=true&includeItemTypes=Book,AudioBook`, T); assert(ids(s) === F.ra1.Id, s.Items.map(i => i.Path))
    })
    await test('names of audiobooks: without number and underscore, sorted like the books; the files keep theirs', () => {
        const name = i => i.Name; assert(name(F.au2) === 'Second Wind: A Novel' && name(F.same) === 'The Same Name' && name(F.track) === 'The Same Name: Booktrack Edition', [F.au2, F.same, F.track].map(name)); assert(existsSync(F.au2.Path) && /_ A Novel \[/.test(F.au2.Path))
        assert(F.same.SortName === 'same name' && items.map(i => i.SortName).join() === items.map(i => i.SortName).sort().join(), items.map(i => i.SortName)); return name(F.track)
    })
    await test('everybody sees their own: no library, no books; nobody without signing in', async () => {
        const pw = randomBytes(12).toString('base64url'), u = await json('POST', '/Users/New', T, { body: { Name: `gra-shelf-${randomBytes(3).toString('hex')}`, Password: pw } })
        try { await json('POST', `/Users/${u.Id}/Policy`, T, { body: { ...u.Policy, EnableAllFolders: false, EnabledFolders: [] } }); const t = (await json('POST', '/Users/AuthenticateByName', null, { body: { Username: u.Name, Pw: pw } })).AccessToken; assert(Object.keys(await formats(t)).length === 0); assert((await call('GET', '/ReadAlongFin/Formats')).status === 401) } finally { await call('DELETE', `/Users/${u.Id}`, T) }
    })
    // ---------- age ratings ----------
    const ratings = (t = T) => json('GET', '/ReadAlongFin/Ratings', t), rate = (i, rating, t = T) => call('POST', '/ReadAlongFin/Ratings', t, { body: { ids: [].concat(i).map(x => x.Id), rating } })
    const official = async i => (await json('GET', `/Items/${i.Id}?userId=${U}`, T)).OfficialRating ?? null
    const somebody = async (policy, run) => {
        const pw = randomBytes(12).toString('base64url'), u = await json('POST', '/Users/New', T, { body: { Name: `gra-shelf-${randomBytes(3).toString('hex')}`, Password: pw } })
        try { await json('POST', `/Users/${u.Id}/Policy`, T, { body: { ...u.Policy, ...policy } }); return await run((await json('POST', '/Users/AuthenticateByName', null, { body: { Username: u.Name, Pw: pw } })).AccessToken, u, pw) } finally { await call('DELETE', `/Users/${u.Id}`, T) }
    }
    await test('age ratings: what is missing is named, the genre in the file suggests one; only administrators may ask or change', async () => {
        const r = await ratings(), of = i => r.books.find(b => b.title === i.Name && (b.id === i.Id)); assert(r.choices.map(c => c.value).join() === 'G,PG,PG-13,R,NC-17', r.choices)
        assert(r.books.filter(b => shown.some(s => s.Id === b.id)).length === shown.length && r.books.every(b => 'rating' in b), r.books.length); assert(of(F.words).hint === 'PG-13' && of(F.words).rating === '' && of(F.words).author === 'Ben Binder' && !of(F.au3).hint, [of(F.words), of(F.au3)])
        await somebody({}, async t => { assert((await call('GET', '/ReadAlongFin/Ratings', t)).status === 403 && (await rate(F.au1, 'G', t)).status === 403 && !('rated' in await json('GET', '/ReadAlongFin/Formats', t))) }); assert((await call('GET', '/ReadAlongFin/Ratings')).status === 401)
        assert((await rate(F.au1, 'Nonsense')).status === 400 && (await call('POST', '/ReadAlongFin/Ratings', T, { body: { ids: [U], rating: 'G' } })).status === 404 && await official(F.au1) === null)
    })
    await test('a rating belongs to the whole book, and a child\'s account keeps to it at once', async () => {
        assert((await rate(F.au1, 'R')).status === 204); assert((await Promise.all([F.ra1, F.au1, F.tx1].map(official))).join() === 'R,R,R' && await official(F.au2) === null); assert((await rate([F.words, F.au3], 'PG')).status === 204)
        await somebody({ MaxParentalRating: 13 }, async (t, u) => {
            const see = async as => (await json('GET', `/Items?userId=${u.Id}&parentId=${lib}&recursive=true&includeItemTypes=Book,AudioBook`, t, { as })).Items.map(i => i.Id)
            for (const as of [WEB, APP]) { const ids = await see(as); assert(![F.ra1, F.au1, F.tx1].some(i => ids.includes(i.Id)) && ids.includes(F.words.Id) && ids.includes(F.au2.Id), ids) }
            assert((await call('GET', `/ReadAlongFin/Items/${F.ra1.Id}/Info`, t)).status === 404, 'the narration of a hidden book'); assert(!(F.ra1.Id in await formats(t)))
            const me = (await ratings()).accounts.find(a => a.id === u.Id); assert(me.limit === 13 && me.withoutRating && me.sees >= shown.length - 1, me)
        })
        await json('POST', `/Items/${F.au1.Id}/Refresh?metadataRefreshMode=FullRefresh&replaceAllMetadata=true`, T); await sleep(2500); assert(await official(F.au1) === 'R', 'a scan took it away')
    })
    await test('a read-along made later gets the rating of its book', async () => {
        const f = join(dir, 'Both/Ann Author/Second Wind/Second Wind.epub'); await rate(F.au2, 'NC-17'); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, await epub('Second Wind', 'Ann Author', voice('Ann Author\\Alpha Tales\\Second Wind_ A Novel [B000000002]\\Ann Author - Second Wind.m4b')))
        try { await call('POST', `/Items/${lib}/Refresh?recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default`, T); let n; for (let i = 0; i < 60 && !(n?.OfficialRating); i++) { await sleep(500); n = (await all('&fields=Path')).Items.find(i => i.Path === f) } assert(n?.OfficialRating === 'NC-17', n) }
        finally { rmSync(f); await rate(F.au2, ''); await call('POST', `/Items/${lib}/Refresh?recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default`, T); for (let i = 0; i < 40 && (await all()).TotalRecordCount !== COUNT; i++) await sleep(500) }
        assert(await official(F.au2) === null, 'taken away again')
    })
    await test('Jellyfin\'s filter offers the ratings and "Not rated"; both together work', async () => {
        const menu = await json('GET', `/Items/Filters?userId=${U}&parentId=${lib}&includeItemTypes=Book,AudioBook`, T); assert(menu.OfficialRatings.join() === 'PG,R,Not rated', menu.OfficialRatings)
        const by = async r => ids(await all(`&officialRatings=${encodeURIComponent(r)}`, { as: WEB })); assert(await by('R') === ids({ Items: [F.ra1] }) && await by('PG') === ids({ Items: [F.words, F.au3] }))
        const rest = shown.filter(i => ![F.ra1, F.words, F.au3].includes(i)); assert(await by('Not rated') === ids({ Items: rest }), 'not rated'); assert(await by('Not rated|PG') === ids({ Items: [...rest, F.words, F.au3] }), 'both')
        const films = await json('GET', `/Items/Filters?userId=${U}&includeItemTypes=Movie`, T); assert(!films.OfficialRatings.includes('Not rated'), 'films')
        await rate([F.ra1, F.words, F.au3], ''); assert(!(await json('GET', `/Items/Filters?userId=${U}&parentId=${lib}&includeItemTypes=Book,AudioBook`, T)).OfficialRatings.length)
    })
    await test('a file that goes: the next best takes its place, at once', async () => {
        const f = F.raNo.Path, keep = readFileSync(f); rmSync(f); await call('POST', `/Items/${lib}/Refresh?recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default`, T)
        try { let r; for (let i = 0; i < 40; i++) { await sleep(500); r = await all('', { as: WEB }); if (r.Items.some(i => i.Id === F.txNo.Id)) break } assert(r.Items.some(i => i.Id === F.txNo.Id) && r.TotalRecordCount === shown.length, r.Items.map(i => i.Name)) }
        finally { writeFileSync(f, keep); await call('POST', `/Items/${lib}/Refresh?recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default`, T); for (let i = 0; i < 40 && (await all()).TotalRecordCount !== COUNT; i++) await sleep(500) }
    })

    // ---------- the pages ----------
    browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }), page = await ctx.newPage(), errors = [], asked = []
    page.on('pageerror', e => { if (e.message !== 'ApiClient is not available') errors.push(e.message) }); /* another plugin on this server says that when the machine is busy */ page.on('request', r => { if (/ReadAlongFin\/Formats/.test(r.url())) asked.push(r.url()) })
    const go = async (hash, sel) => { await page.goto(`${base}/web/${hash}`); if (sel) await page.waitForSelector(sel, { timeout: 30000 }) }
    await go('#/login')
    for (const end = Date.now() + 60000; await page.evaluate(() => location.hash.includes('login')).catch(() => true);) {
        assert(Date.now() < end, 'web login did not complete')
        try { const m = page.locator('#txtManualName:visible'); if (await m.count()) { await m.first().fill(creds.admin.name, { timeout: 3000 }); await page.locator('#txtManualPassword:visible').first().fill(creds.admin.password, { timeout: 3000 }); await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 }); await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: 10000 }).catch(() => { }); continue } const b = page.locator('.btnManual:visible'); if (await b.count()) await b.first().click({ timeout: 3000 }) } catch { /* look again */ }
        await sleep(300)
    }
    const PAGE = '.page:not(.hide)', books = `#/books?topParentId=${lib}&collectionType=books&tab=1`
    const cards = () => page.evaluate(p => [...document.querySelectorAll(`${p} .card[data-type="Book"],${p} .card[data-type="AudioBook"]`)].map(c => { const s = c.querySelectorAll('.graFormats'), cover = c.querySelector('.cardScalable').getBoundingClientRect(), b = s[0]?.getBoundingClientRect(); return { id: c.dataset.id, n: s.length, on: [...s[0]?.children ?? []].map(i => i.className === 'on' ? 1 : 0).join(''), says: s[0]?.getAttribute('aria-label'), fits: b && Math.abs(b.width - cover.width) < 1.5 && b.top >= cover.bottom - 0.5 && b.height > 14 } }), PAGE)
    await test('symbols below every cover, three for each, and they tell the truth', async () => {
        await go(books, `${PAGE} .graFormats`); await sleep(500); const c = await cards(), on = i => c.find(x => x.id === i.Id)
        assert(c.length === shown.length && c.every(x => x.n === 1 && x.fits), c); assert(on(F.ra1).on === '111' && on(F.au2).on === '110' && on(F.au3).on === '010' && on(F.words).on === '100' && on(F.raNo).on === '101', c)
        assert(on(F.au2).says === 'EPUB · Audiobook · No read-along yet', on(F.au2).says); if (arg('shot')) await page.screenshot({ path: join(arg('shot'), 'shelf.png') }); return `${c.length} cards`
    })
    await test('the page of a book: named, the one that is open is marked, a tap leads to the other', async () => {
        const see = () => page.evaluate(p => [...document.querySelectorAll(`${p} .graVersions > *`)].map(e => ({ tag: e.tagName, name: e.textContent.trim(), here: e.getAttribute('aria-current') === 'true', wide: e.scrollWidth - e.clientWidth, h: e.getBoundingClientRect().height })), PAGE)
        await go(`#/details?id=${F.ra1.Id}&serverId=${admin.ServerId}`, `${PAGE} .graVersions`); let v = await see(); assert(v.map(x => x.name).join() === 'EPUB,Audiobook,Read-along' && v.every(x => x.tag === 'A' && x.wide <= 1 && x.h >= 36) && v[2].here && !v[0].here, v); assert(await page.locator(`${PAGE} .detailImageContainer .graFormats`).count() === 0, 'twice')
        await page.locator(`${PAGE} .graVersions > a`).nth(1).tap(); await page.waitForFunction(([p, id]) => location.hash.includes(id) && document.querySelector(`${p} .graVersions > [aria-current]`)?.textContent.trim() === 'Audiobook', [PAGE, F.au1.Id], { timeout: 15000 })
        await go(`#/details?id=${F.au3.Id}&serverId=${admin.ServerId}`, `${PAGE} .graVersions`); await page.waitForFunction(p => document.querySelectorAll(`${p} .graVersions > span`).length === 2, PAGE); v = await see(); assert(v[1].here && v[0].tag === 'SPAN' && v[2].tag === 'SPAN' && v.length === 3, v)
    })
    await test('a library of books opens with its covers; whoever chose another page keeps it; switched off, it is as before', async () => {
        const plain = `#/books?topParentId=${lib}&collectionType=books`, tab = () => page.evaluate(() => document.querySelector('[aria-controls="library-view-menu"]')?.textContent), key = `${U}-landing-${lib}`
        const open = async () => { await page.goto('about:blank'); await go(plain, `${PAGE} .card`); await sleep(600); return tab() }
        assert(await page.evaluate(k => localStorage.getItem(k), key) === 'books', 'not put'); let t = await open(); assert(t === 'Books', t); let c = []; for (let i = 0; i < 20 && c.length !== shown.length; i++) { c = await cards(); await sleep(250) } assert(c.length === shown.length, c.map(x => x.says))
        await page.evaluate(k => localStorage.setItem(k, 'folders'), key); t = await open(); assert(t === 'Folders', t)
        await page.evaluate(k => localStorage.removeItem(k), key); t = await open(); assert(t === 'Books', t)
        await config({ BooksFirst: false }); t = await open(); assert(t === 'Folders' && await page.evaluate(k => localStorage.getItem(k), key) === null, t); await config({ BooksFirst: true })
    })
    await test('the page of a book lets an administrator rate it, and nobody else', async () => {
        await go(`#/details?id=${F.au1.Id}&serverId=${admin.ServerId}`, `${PAGE} .graRating select`); const s = page.locator(`${PAGE} .graRating select`); assert(await s.inputValue() === '' && await page.locator(`${PAGE} .graRating.none`).count() === 1)
        await s.selectOption('PG-13'); for (let i = 0; i < 20 && await official(F.ra1) !== 'PG-13'; i++) await sleep(200); assert(await official(F.ra1) === 'PG-13'); if (arg('shot')) await page.screenshot({ path: join(arg('shot'), 'rating.png') })
        await page.evaluate(h => { location.hash = h }, `#/details?id=${F.ra1.Id}&serverId=${admin.ServerId}`); await page.waitForFunction(p => document.querySelector(`${p} .graVersions > [aria-current]`)?.textContent.trim() === 'Read-along' && document.querySelector(`${p} .graRating select`)?.value === 'PG-13', PAGE, { timeout: 15000 }); await rate(F.ra1, '')
    })
    await test('the plugin\'s page: missing ratings, all of one writer, the suggestions', async () => {
        await go('#/configurationpage?name=ReadAlongFin', '.graRateList select'); await sleep(500); const sum = await page.locator('.graRateSum').textContent(); assert(/^\d+ of \d+ books have no age rating\.$/.test(sum), sum); assert(!/undefined|null/.test(await page.locator('.graRates').innerText()), await page.locator('.graAccounts').innerText())
        await page.locator('.graRateFind').fill('ben binder'); const titles = await page.locator('.graRateList > div select[aria-label^="Age rating"]').count(); assert(titles === 3, titles); await page.locator('.graRateList select[aria-label^="Rate all"]').selectOption('PG'); for (let i = 0; i < 30 && await official(F.words) !== 'PG'; i++) await sleep(200)
        assert(await official(F.words) === 'PG' && await official(F.same) === 'PG' && await official(F.txSame) === 'PG' && await official(F.track) === 'PG' && await official(F.au3) === null); if (arg('shot')) await page.screenshot({ path: join(arg('shot'), 'ratings-page.png'), fullPage: true })
        await rate(F.words, ''); await page.reload(); await page.waitForSelector('.graUseHints'); const says = await page.locator('.graHints').textContent(); assert(/PG-13/.test(says), says); await page.locator('.graUseHints').click(); for (let i = 0; i < 40 && await official(F.words) !== 'PG-13'; i++) await sleep(200); assert(await official(F.words) === 'PG-13')
        await rate([F.words, F.same, F.track], ''); assert(!errors.length, errors); return sum
    })
    await test('films and their pages have nothing of it; the list is fetched once, not for every page', async () => {
        const before = asked.length; await go('#/home'); await sleep(2500); await go(books, `${PAGE} .graFormats`); assert(asked.length - before <= 2, asked.length - before) // a full page load each
        await page.evaluate(h => { location.hash = h }, `#/details?id=${F.ra1.Id}&serverId=${admin.ServerId}`); await page.waitForSelector(`${PAGE} .graVersions`); await page.goBack(); await page.waitForSelector(`${PAGE} .graFormats`); await sleep(400); assert(asked.length - before <= 2, 'asked again'); assert((await cards()).every(c => c.n === 1), 'twice or missing after going back')
        const film = (await json('GET', `/Items?userId=${U}&recursive=true&includeItemTypes=Movie&limit=1`, T)).Items[0]; if (film) { await go(`#/details?id=${film.Id}&serverId=${admin.ServerId}`, `${PAGE} .mainDetailButtons`); await sleep(1200); assert(await page.locator(`${PAGE} .graVersions,${PAGE} .graFormats`).count() === 0, 'on the page of a film') } assert(!errors.length, errors)
    })
    await test('the server has no answer yet, or is gone: asked again after a while, not all the time, and then the symbols come', async () => {
        for (const no of [r => r.fulfill({ status: 503 }), r => r.abort()]) {
            const before = asked.length; await page.route('**/ReadAlongFin/Formats', no); await page.goto('about:blank'); await go(books, `${PAGE} .card[data-type="AudioBook"]`); await sleep(4000); const n = asked.length - before
            assert(n >= 1 && n <= 2, `asked ${n} times in 4 seconds`); await page.unroute('**/ReadAlongFin/Formats'); await page.waitForSelector(`${PAGE} .graFormats`, { timeout: 25000 })
        }
        assert(!errors.length, errors)
    })
    await test('a PDF stands where an EPUB would, and is named so; one that belongs to nothing is left alone', async () => {
        const files = ['Text/Ann Author/Third Time/Third Time.pdf', 'Text/Ben Binder/Only Words/Only Words.pdf', 'Text/Dan Drawer/Lonely Map/Lonely Map.pdf'].map(p => put(p, '%PDF-1.4\n%%EOF')), again = () => call('POST', `/Items/${lib}/Refresh?recursive=true&metadataRefreshMode=Default&imageRefreshMode=Default`, T)
        try {
            await again(); let now; for (let i = 0; i < 80; i++) { now = await all(); if (now.TotalRecordCount === COUNT + 3) break; await sleep(500) } assert(now.TotalRecordCount === COUNT + 3, now.TotalRecordCount); await sleep(3500)
            const [time, words, map] = files.map(f => now.Items.find(i => i.Path === f)), r = await json('GET', '/ReadAlongFin/Formats', T)
            assert(r.books[F.au3.Id].join() === `${time.Id},${F.au3.Id},0` && r.pdf.includes(time.Id), r.books[F.au3.Id]); assert(r.books[F.words.Id][0] === F.words.Id && r.books[words.Id][0] === words.Id, 'the EPUB comes first'); assert(!r.books[map.Id] && !r.pdf.includes(map.Id), 'the map')
            const web = await all('', { as: WEB }); assert(web.TotalRecordCount === shown.length + 1 && web.Items.some(i => i.Id === map.Id) && !web.Items.some(i => [time.Id, words.Id].includes(i.Id)), web.Items.map(i => i.Name))
            // Jellyfin's page remembers its lists in the browser and shows them without asking: as in a browser that was never here
            await page.goto(`${base}/ReadAlongFin/Client/readalongfin.js`); await page.evaluate(async () => { for (const k of Object.keys(localStorage)) if (!/credential|device/i.test(k)) localStorage.removeItem(k); await Promise.all((await indexedDB.databases()).map(d => new Promise(r => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r }))) })
            await go(books, `${PAGE} .graFormats`); let c; for (let i = 0; i < 40; i++) { c = await cards(); if (c.length === shown.length + 1) break; await sleep(250) } assert(c.length === shown.length + 1 && c.some(x => x.id === map.Id), [map.Id, c]); assert(c.find(x => x.id === F.au3.Id).says === 'PDF · Audiobook · No read-along yet' && c.find(x => x.id === map.Id).n === 0, c)
            await go(`#/details?id=${F.au3.Id}&serverId=${admin.ServerId}`, `${PAGE} .graVersions`); await page.waitForFunction(p => document.querySelector(`${p} .graVersions > a`)?.textContent.trim() === 'PDF', PAGE, { timeout: 15000 })
        } finally { for (const f of files) rmSync(f, { force: true }); await again(); for (let i = 0; i < 60 && (await all()).TotalRecordCount !== COUNT; i++) await sleep(500); await sleep(3500) }
    })
    await test('switched off: no symbols, every file has its card again, without a restart', async () => {
        await config({ OneCard: false }); assert((await all('', { as: WEB })).TotalRecordCount === COUNT, 'one card'); await config({ Formats: false }); assert((await call('GET', '/ReadAlongFin/Formats', T)).status === 404)
        await go('#/home'); await page.reload(); await go(books, `${PAGE} .card[data-type="AudioBook"]`); await sleep(1200); assert(await page.locator('.graFormats').count() === 0); await config({ Formats: true, OneCard: true }); await page.reload(); await page.waitForSelector(`${PAGE} .graFormats`)
    })
} finally {
    await browser?.close()
    await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: before })
    if (!arg('keep')) {
        await drop()
        rmSync(dir, { recursive: true, force: true })
        // without a scan its books stay in the database, and other tests would find them
        const left = async () => (await json('GET', `/Items?userId=${U}&recursive=true&includeItemTypes=Book,AudioBook,Folder&fields=Path&limit=5000`, T, { as: APP })).Items.filter(i => i.Path?.startsWith(dir)).length
        await call('POST', '/Library/Refresh', T)
        for (let i = 0; i < 120 && await left(); i++) await sleep(1000)
        for (let i = 0; i < 180 && await scanning(); i++) await sleep(1000)
        if (await left()) { bad++; console.log(`FAIL - ${await left()} files of this test are still in the library`) }
    }
    rmSync(sound, { force: true })
}
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
