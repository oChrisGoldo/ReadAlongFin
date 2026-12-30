// The server's part of 0.6: reading history, goals and fonts. Isolated test server only.
//   node test/e2e/history.mjs
import { DEV } from '../../paths.mjs'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const base = 'http://127.0.0.1:18096'
const creds = JSON.parse(readFileSync(join(DEV, 'jellyfin-test\\test-credentials.json'), 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="history", DeviceId="gra-history", Version="0.6.0"${t ? `, Token="${t}"` : ''}` })
const req = (method, path, token, body) => fetch(base + path, { method, headers: { ...auth(token), ...body === undefined ? {} : { 'Content-Type': 'application/json' } }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
const json = async (...a) => { const r = await req(...a); if (!r.ok) throw new Error(`${a[0]} ${a[1]} -> ${r.status}`); const t = await r.text(); return t ? JSON.parse(t) : null }
const status = async (...a) => (await req(...a)).status
let bad = 0, n = 0
const test = async (name, fn) => { n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0].slice(0, 600)}`) } }
const assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
const login = async u => json('POST', '/Users/AuthenticateByName', null, { Username: u.name, Pw: u.password })
const admin = await login(creds.admin), other = await login(Object.values(creds).find(u => u.name && u.name !== creds.admin.name)), T = admin.AccessToken, U = other.AccessToken
const items = async (who, type) => (await json('GET', `/Items?recursive=true&includeItemTypes=${type}&fields=Path&userId=${who.User.Id}`, who.AccessToken)).Items
const books = await items(admin, 'Book'), audio = await items(admin, 'AudioBook'), film = (await items(admin, 'Movie'))[0]
const book = books.find(i => /Pride and Prejudice\.epub$/.test(i.Path)), second = books.find(i => i.Id !== book.Id)
const FOLDER = join(DEV, 'jellyfin-test\\data\\plugins\\configurations\\GoldTV.ReadAlong\\history'), fileOf = who => join(FOLDER, `${who.User.Id.replaceAll('-', '')}.json`)
const day = n => { const d = new Date(Date.now() - n * 864e5); return d.toISOString().slice(0, 10) }
const time = (id, days, device = 'deviceaaa1', token = T) => req('PUT', `/GoldReadAlong/Items/${id}/Time`, token, { device, days })
const all = (token = T) => json('GET', '/GoldReadAlong/History', token), finish = (id, on = day(0), auto = false, token = T) => json('PUT', `/GoldReadAlong/Items/${id}/Finished`, token, { on, auto })
rmSync(FOLDER, { recursive: true, force: true })

await test('nothing yet: an empty history, and no file for asking', async () => {
    const h = await all(); assert(!Object.keys(h.days).length && !h.books.length && !h.finished.length && !h.off, h); assert(!existsSync(fileOf(admin)), 'a file was written')
})
await test('totals of a device: repeated, late and smaller messages change nothing; devices and books add up', async () => {
    assert((await time(book.Id, { [day(0)]: [600, 60] })).status === 204); await time(book.Id, { [day(0)]: [600, 60] }); await time(book.Id, { [day(0)]: [100, 5] }); await time(book.Id, { [day(0)]: [650.4, 60], [day(1)]: [30, 0] })
    await time(book.Id, { [day(0)]: [50, 0] }, 'phonebbbb2'); await time(second.Id, { [day(0)]: [0, 200] })
    const h = await all(); assert(h.days[day(0)].join() === '700,260' && h.days[day(1)].join() === '30,0', h.days)
    const b = h.books.find(b => b.title === 'Pride and Prejudice' || b.item === book.Id.replaceAll('-', '')); assert(b.listen === 730 && b.read === 60 && b.last === day(0) && b.author, h.books); assert(h.books.length === 2)
})
await test('twenty messages at once: none is lost', async () => {
    await Promise.all([...Array(20)].map((_, i) => time(book.Id, { [day(3)]: [10, 1] }, `many${String(i % 10).padStart(6, '0')}`))); assert((await all()).days[day(3)].join() === '100,10', (await all()).days)
})
await test('everybody has a history of their own; without signing in there is none', async () => {
    const seen = (await items(other, 'Book'))[0]; if (seen) await time(seen.Id, { [day(0)]: [7, 0] }, 'theirphone1', U)
    const h = await all(U); assert(Object.values(h.days).every(d => d[0] === 7), h.days); assert((await all()).days[day(0)].join() === '700,260')
    assert(await status('GET', '/GoldReadAlong/History') === 401 && await status('PUT', `/GoldReadAlong/Items/${book.Id}/Time`, null, {}) === 401 && await status('DELETE', '/GoldReadAlong/History') === 401)
})
await test('nonsense is refused, and days that cannot be are left out', async () => {
    const S = b => status('PUT', `/GoldReadAlong/Items/${book.Id}/Time`, T, b), d = { [day(0)]: [1, 1] }
    const got = [await S('{no'), await S('[1]'), await S({ days: d }), await S({ device: '../../x', days: d }), await S({ device: 'deviceaaa1', days: { yesterday: [1, 1] } }), await S({ device: 'deviceaaa1', days: { [day(0)]: [-1, 0] } }), await S({ device: 'deviceaaa1', days: { [day(0)]: [1e9, 0] } }), await S({ device: 'deviceaaa1', days: { [day(0)]: ['5', 0] } }), await S({ device: 'deviceaaa1', days: d, x: 'y'.repeat(20000) })]
    assert(got.join() === '400,400,400,400,400,400,400,400,413', got.join())
    assert(await status('PUT', `/GoldReadAlong/Items/${randomUUID()}/Time`, T, { device: 'deviceaaa1', days: d }) === 404); if (film) assert(await status('PUT', `/GoldReadAlong/Items/${film.Id}/Time`, T, { device: 'deviceaaa1', days: d }) === 404, 'a film')
    await time(book.Id, { '2031-01-01': [5, 5], '2001-01-01': [5, 5] }); const h = await all(); assert(!h.days['2031-01-01'] && !h.days['2001-01-01'], h.days)
    const G = b => status('PUT', '/GoldReadAlong/History', T, b); assert([await G({ goals: { 2027: 0 } }), await G({ goals: { 2027: 'x' } }), await G({ goals: { 'x': 3 } }), await G({ goals: { 1: 3 } })].every(s => s === 400))
})
await test('finished: once per reading, by hand again after a year, taken back stays taken back', async () => {
    const a = await finish(book.Id, day(200)); assert(a.isNew && a.finished.title && a.finished.on === day(200), a); assert(!(await finish(book.Id, day(190), true)).isNew, 'the same reading twice'); const b = await finish(book.Id, day(0), true); assert(b.isNew, 'the second reading')
    await req('DELETE', `/GoldReadAlong/History/Finished/${b.finished.id}`, T); assert((await finish(book.Id, day(0), true)).finished === null, 'came back by itself'); assert((await finish(book.Id, day(0))).isNew, 'by hand it must work')
    const h = await all(); assert(h.finished.length === 2 && h.finished[0].on === day(0) && !h.finished.some(f => f.deleted), h.finished); assert(await status('DELETE', '/GoldReadAlong/History/Finished/..%2Fx', T) >= 400)
    assert(await status('PUT', `/GoldReadAlong/Items/${book.Id}/Finished`, T, { on: '2031-01-01' }) === 400)
})
await test('goals: set, changed, taken away', async () => {
    await json('PUT', '/GoldReadAlong/History', T, { goals: { 2026: 10, 2027: 24 } }); const h = await json('PUT', '/GoldReadAlong/History', T, { goals: { 2026: null } }); assert(h.goals['2027'] === 24 && !('2026' in h.goals), h.goals)
})
await test('switched off: nothing is recorded; what was there stays; on again', async () => {
    const before = await all(); await json('PUT', '/GoldReadAlong/History', T, { off: true }); await time(book.Id, { [day(0)]: [9999, 0] }); assert((await finish(second.Id, day(0), true)).finished === null)
    let h = await all(); assert(h.off && JSON.stringify(h.days) === JSON.stringify(before.days) && h.goals['2027'] === 24, h); await json('PUT', '/GoldReadAlong/History', T, { off: false }); assert(!(await all()).off)
})
await test('a later version\'s fields stay; old days are summed up; a damaged file is set aside', async () => {
    const f = fileOf(admin), j = JSON.parse(readFileSync(f, 'utf8')), key = book.Id.replaceAll('-', ''); j.fromLater = { a: 1 }; j.time[key].days['2025-05-05'] = { one1one1: [10, 1], two2two2: [20, 2] }; writeFileSync(f, JSON.stringify(j))
    await time(book.Id, { [day(0)]: [800, 60] }); const k = JSON.parse(readFileSync(f, 'utf8')); assert(k.fromLater.a === 1 && JSON.stringify(k.time[key].days['2025-05-05']) === '{"all":[30,3]}', k.time[key].days['2025-05-05']); assert((await all()).days['2025-05-05'].join() === '30,3')
    writeFileSync(f, '{"v":1,"time":{'); await time(book.Id, { [day(0)]: [5, 0] }); assert((await all()).days[day(0)].join() === '5,0'); assert(readdirSync(FOLDER).some(x => x.includes('.damaged-')), 'thrown away')
})
await test('deleted: times and books are gone, damaged leftovers too; the goal stays', async () => {
    await json('PUT', '/GoldReadAlong/History', T, { goals: { 2027: 12 } }); await finish(book.Id); assert(await status('DELETE', '/GoldReadAlong/History', T) === 204); const h = await all(); assert(!Object.keys(h.days).length && !h.finished.length && !h.books.length && h.goals['2027'] === 12, h)
    assert(!readdirSync(FOLDER).some(x => x.includes('.damaged-') && x.startsWith(admin.User.Id.replaceAll('-', '').slice(0, 8))), readdirSync(FOLDER)); assert(Object.keys((await all(U)).days).length || !(await items(other, 'Book')).length, 'somebody else\'s too')
})
await test('deleted: another device that still holds today\'s total is told so once, and brings nothing back', async () => {
    await time(book.Id, { [day(0)]: [900, 0], [day(9)]: [50, 0] }, 'phonebbbb2'); await time(second.Id, { [day(1)]: [0, 40] }, 'tabletcc33'); await req('DELETE', '/GoldReadAlong/History', T)
    for (const [d, i] of [['phonebbbb2', book], ['tabletcc33', book]]) { const r = await time(i.Id, { [day(0)]: [960, 0] }, d); assert(r.status === 200 && (await r.json()).forget === true, [d, r.status]) }
    assert((await time(book.Id, { [day(9)]: [50, 0], [day(4)]: [1, 1] }, 'unheardof44')).status === 204, 'old days of an unknown device'); assert((await finish(second.Id, day(5), true)).finished === null, 'an old ending')
    let h = await all(); assert(!Object.keys(h.days).length && !h.books.length && !h.finished.length, h); await time(book.Id, { [day(0)]: [12, 0] }, 'phonenew55'); h = await all(); assert(h.days[day(0)].join() === '12,0', h.days)
    await json('PUT', '/GoldReadAlong/History', T, { off: true }); assert((await (await time(book.Id, { [day(0)]: [99, 0] }, 'phonenew55')).json()).off === true); await json('PUT', '/GoldReadAlong/History', T, { off: false }); await req('DELETE', '/GoldReadAlong/History', T)
})
await test('a user who is removed from Jellyfin leaves nothing here; the others keep theirs', async () => {
    const name = `leaving-${Date.now()}`, made = await json('POST', '/Users/New', T, { Name: name, Password: 'pw-for-a-test' }), them = await login({ name, password: 'pw-for-a-test' }), marks = join(FOLDER, '..', 'marks', made.Id)
    await time(book.Id, { [day(0)]: [5, 0] }, 'phonebbbb9', them.AccessToken); await time(book.Id, { [day(0)]: [5, 0] }, 'mine000001'); mkdirSync(marks, { recursive: true }); writeFileSync(join(marks, 'x.json'), '{}'); assert(existsSync(fileOf(them)), 'nothing recorded')
    assert(await status('DELETE', `/Users/${made.Id}`, T) === 204); await new Promise(r => setTimeout(r, 500)); assert(!existsSync(fileOf(them)) && !existsSync(marks), readdirSync(FOLDER)); assert(existsSync(fileOf(admin)), 'everybody\'s'); await req('DELETE', '/GoldReadAlong/History', T)
})
await test('an audiobook counts like a book', async () => { if (audio.length) { await time(audio[0].Id, { [day(0)]: [60, 0] }, 'afterwards6'); assert((await all()).books[0].listen === 60, await all()) } })
await test('the next book of a series: found by the tags of the file, nothing after the last one, nothing without a series', async () => {
    const [a, b] = ['First', 'Second'].map(x => audio.find(i => i.Path.endsWith(`Old ${x}.m4b`))); assert(a && b, 'node tools/test-audiobooks.mjs setup')
    const next = id => json('GET', `/GoldReadAlong/Items/${id}/Next`, T), x = await next(a.Id); assert(x.series === 'Old Favourites' && x.number === 1 && x.next.id === b.Id.replaceAll('-', '') && x.next.title === 'Old Second' && x.next.number === 2 && x.next.audio, x)
    const y = await next(b.Id), z = await next(book.Id); assert(y.number === 2 && !y.next && !z.series && !z.next, [y, z]); assert(await status('GET', `/GoldReadAlong/Items/${a.Id}/Next`) === 401 && await status('GET', `/GoldReadAlong/Items/${randomUUID()}/Next`, T) === 404)
})
await test('the pauses of a recording: searched once, kept in the cache, asked for by those who may hear the book', async () => {
    const a = audio.find(i => /Extinction Lost\.m4b$/.test(i.Path)), name = Object.keys((await json('GET', `/GoldReadAlong/Items/${a.Id}/Info`, T)).tracks)[0], url = `/GoldReadAlong/Items/${a.Id}/Silences?${new URLSearchParams({ path: name })}`, cache = join(DEV, 'jellyfin-test\\cache\\GoldTV.ReadAlong\\silences')
    let s, t = Date.now(), seen = []; for (let i = 0; i < 200; i++) { s = await json('GET', url, T); if (s.ready) break; seen.push(s.progress); await new Promise(r => setTimeout(r, 200)) }
    assert(s.ready && s.silences.length > 200, [s.ready, s.silences?.length]); assert(s.silences.every(([x, y], i) => y - x >= 0.59 && (!i || x >= s.silences[i - 1][1]) && y < 6200), 'not in order'); assert(existsSync(cache) && readdirSync(cache).some(f => /-1\.json$/.test(f)), 'not kept')
    assert(await status('GET', url) === 401 && await status('GET', `/GoldReadAlong/Items/${a.Id}/Silences?path=other.m4b`, T) === 404); const long = s.silences.filter(([x, y]) => y - x >= 0.8); return `${s.silences.length} pauses in 103 min, ${long.length} long ones; ${((Date.now() - t) / 1000).toFixed(1)} s`
})
await test('fonts: served to everybody, for good; nothing else can be asked for', async () => {
    const r = await fetch(`${base}/GoldReadAlong/Client/fonts/literata.woff2`), b = Buffer.from(await r.arrayBuffer()); assert(r.ok && r.headers.get('content-type') === 'font/woff2' && /immutable/.test(r.headers.get('cache-control')) && b.subarray(0, 4).toString() === 'wOF2' && b.length > 50000, [r.status, b.length])
    for (const x of ['nope', '..%2F..%2Fdictionary.bin', 'dictionary']) assert((await fetch(`${base}/GoldReadAlong/Client/fonts/${x}.woff2`)).status === 404, x)
    const names = readdirSync(join(DEV, 'poc\\plugin\\fonts')); for (const f of names) assert((await fetch(`${base}/GoldReadAlong/Client/fonts/${f}`)).ok, f); return `${names.length} files`
})
rmSync(FOLDER, { recursive: true, force: true })
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
