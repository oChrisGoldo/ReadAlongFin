// The plugin on Linux, in the container from tools/linux-test.ps1: every address once, and one book and one audiobook
// in a browser. The details are tested on Windows; this looks for what depends on the system: paths, ffmpeg, files.
//   powershell -ExecutionPolicy Bypass -File tools\linux-test.ps1 up; ... test
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const base = arg('base', 'http://127.0.0.1:18097'), creds = JSON.parse(readFileSync(arg('creds', `${DEV}\\jellyfin-test\\linux-credentials.json`), 'utf8'))
if (!/^http:\/\/127\.0\.0\.1:18097$/.test(base)) throw new Error('only the test container')
const auth = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="linux", DeviceId="gra-linux", Version="0.7.0"${t ? `, Token="${t}"` : ''}` })
const req = (m, p, b, t = T) => fetch(base + p, { method: m, headers: { ...auth(t), ...b === undefined ? {} : { 'Content-Type': 'application/json' } }, body: b === undefined ? undefined : JSON.stringify(b) })
const json = async (...a) => { const r = await req(...a), t = await r.text(); if (!r.ok) throw new Error(`${a[0]} ${a[1]} -> ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null }
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
let bad = 0, n = 0, T = null
const test = async (name, fn) => { n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0].slice(0, 500)}`) } }
const me = await json('POST', '/Users/AuthenticateByName', { Username: creds.admin.name, Pw: creds.admin.password }), U = me.User.Id; T = me.AccessToken
const info = await json('GET', '/System/Info'); console.log(`Jellyfin ${info.Version} on ${info.OperatingSystemDisplayName || info.OperatingSystem || info.SystemArchitecture}`)
if (!(await json('GET', '/Library/VirtualFolders')).some(v => v.Name === 'Audiobooks'))
    await json('POST', `/Library/VirtualFolders?${new URLSearchParams({ name: 'Audiobooks', collectionType: 'books', paths: '/listen', refreshLibrary: 'true' })}`, { LibraryOptions: { EnableRealtimeMonitor: false, SaveLocalMetadata: false, PathInfos: [{ Path: '/listen' }] } })
let items = []
for (let i = 0; i < 90; i++) { items = (await json('GET', `/Items?recursive=true&includeItemTypes=Book,AudioBook&fields=Path&userId=${U}`)).Items; if (items.filter(x => x.Type === 'AudioBook').length >= 8) break; await sleep(1000) }
const audio = items.filter(i => i.Type === 'AudioBook'), book = items.find(i => i.Type === 'Book' && /readaloud|Pride/.test(i.Path)) ?? items.find(i => i.Type === 'Book'), at = re => audio.find(i => re.test(i.Path)), LOST = at(/Extinction Lost\.m4b$/), FIRST = at(/Old First\.m4b$/)
console.log(`${items.length - audio.length} books, ${audio.length} audiobooks; ${book?.Path}`)
const g = (id, what) => `/GoldReadAlong/Items/${id}/${what}`

await test('the page carries the player, and the reader is served', async () => {
    const html = await (await fetch(`${base}/web/index.html`)).text(), cfg = await (await fetch(`${base}/web/config.json`)).json(); assert(/id="gold-readalong-player"/.test(html), 'no player in the page'); assert(cfg.plugins.includes('GoldReadAlongPlayer'), cfg.plugins)
    const r = await fetch(`${base}/GoldReadAlong/Client/gold-readalong.js`); assert(r.ok && (await r.text()).length > 3e5)
})
await test('an audiobook: named, cut at a pause by the server\'s own ffmpeg, streamed', async () => {
    const name = Object.keys((await json('GET', g(LOST.Id, 'Info'))).tracks)[0]; assert(/Extinction Lost\.m4b$/.test(name), name); let p
    for (let i = 0; i < 60; i++) { p = await json('GET', g(LOST.Id, `Parts?${new URLSearchParams({ path: name, cuts: '0,1700,3000', free: '1700,3000' })}`)); if (p.parts[1].from < 1699.9 && p.parts[2].from < 2999.9) break; await sleep(250) }
    assert(p.parts.length === 3 && p.parts[1].from < 1699.9 && p.parts[2].from < 2999.9, ['no pauses found', p.parts]); const r = await req('GET', g(LOST.Id, `Audio?${new URLSearchParams({ path: name, a: p.parts[1].a, b: p.parts[1].b, v: p.v })}`)), b = Buffer.from(await r.arrayBuffer()); assert(r.ok && b.subarray(4, 8).toString() === 'ftyp' && b.length > 1e6, [r.status, b.length])
    return p.parts.map(x => x.from.toFixed(2)).join(' ')
})
await test('marks, history, goals: written, read back, deleted', async () => {
    const id = randomUUID(); await json('PUT', g(LOST.Id, `Marks/${id}`), { kind: 'bookmark', created: new Date().toISOString(), updated: new Date().toISOString(), text: '', note: 'Größe – “ok”', chapter: 'Part 1', spot: { fraction: 0.1, seconds: 600 } }); assert((await json('GET', g(LOST.Id, 'Marks'))).marks.some(m => m.note === 'Größe – “ok”'))
    const x = await req('GET', g(LOST.Id, 'Marks/Export')); assert(/notes\.txt/.test(x.headers.get('content-disposition')) && (await x.text()).includes('Größe')); assert((await req('DELETE', g(LOST.Id, `Marks/${id}`))).status === 204)
    const day = new Date().toISOString().slice(0, 10); await req('PUT', g(LOST.Id, 'Time'), { device: 'linuxtest1', days: { [day]: [61, 5] } }); await json('PUT', g(LOST.Id, 'Finished'), { on: day, auto: true }); await json('PUT', '/GoldReadAlong/History', { goals: { 2027: 12 } })
    const h = await json('GET', '/GoldReadAlong/History'); assert(h.days[day].join() === '61,5' && h.finished.length === 1 && h.goals['2027'] === 12 && h.books[0].title, h); assert((await req('DELETE', '/GoldReadAlong/History')).status === 204)
})
await test('dictionary, fonts, next in the series', async () => {
    assert((await json('GET', '/GoldReadAlong/Define?word=mice')).found[0].word === 'mouse'); assert((await fetch(`${base}/GoldReadAlong/Client/fonts/dyslexic-400.woff2`)).ok); const x = await json('GET', g(FIRST.Id, 'Next')); assert(x.next?.title === 'Old Second', x)
})
await test('in the browser: a book opens and speaks when it can, an audiobook plays', async () => {
    const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
    try {
        const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage(); await page.goto(`${base}/web/#/login`)
        const manual = page.locator('#txtManualName'); await Promise.race([manual.waitFor(), page.locator('.btnManual:visible').waitFor().then(() => page.locator('.btnManual:visible').click())]); await manual.fill(creds.admin.name); await page.locator('#txtManualPassword').fill(creds.admin.password); await page.locator('.manualLoginForm button[type=submit]').click(); await page.waitForFunction(() => !location.hash.includes('login'))
        const open = async id => { await page.goto(`${base}/web/#/details?id=${id}`); const b = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible, .mainDetailButtons .btnResume:not(.hide):visible').first(); await b.waitFor({ timeout: 30000 }); await sleep(500); await b.click(); await page.waitForFunction(() => document.getElementById('goldReadAlong')?.shadowRoot.querySelector('.loading')?.hidden, null, { timeout: 40000 }) }
        await open(book.Id); assert((await page.locator('#goldReadAlong .title').innerText()).length > 2); await page.locator('#goldReadAlong [data-act=close]').first().click(); await page.waitForFunction(() => !document.getElementById('goldReadAlong'))
        await open(LOST.Id); await page.waitForFunction(() => { const a = document.getElementById('goldReadAlong').shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 0.5 }, null, { timeout: 30000 })
    } finally { await browser.close() }
})
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
