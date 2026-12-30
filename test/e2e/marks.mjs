// The server's part of 0.5: bookmarks and notes, audiobooks, the dictionary. Isolated test server only.
//   node test/e2e/marks.mjs
import { DEV } from '../../paths.mjs'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const creds = JSON.parse(readFileSync(join(DEV, 'jellyfin-test\\test-credentials.json'), 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="marks", DeviceId="gra-marks", Version="0.5.0"${t ? `, Token="${t}"` : ''}` })
const req = (method, path, token, body, headers) => fetch(base + path, { method, headers: { ...auth(token), ...body === undefined ? {} : { 'Content-Type': 'application/json' }, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
const json = async (...a) => { const r = await req(...a); if (!r.ok) throw new Error(`${a[0]} ${a[1]} -> ${r.status}`); const t = await r.text(); return t ? JSON.parse(t) : null }
let bad = 0, n = 0
const test = async (name, fn) => { n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0]}`) } }
const assert = (c, m) => { if (!c) throw new Error(m) }
const login = async u => json('POST', '/Users/AuthenticateByName', null, { Username: u.name, Pw: u.password })
const admin = await login(creds.admin), other = await login(Object.values(creds).find(u => u.name && u.name !== creds.admin.name))
const T = admin.AccessToken, U = other.AccessToken
const all = (await json('GET', `/Items?recursive=true&includeItemTypes=Book,AudioBook&fields=Path&userId=${admin.User.Id}`, T)).Items
const book = all.find(i => /Pride and Prejudice\.epub$/.test(i.Path)), audio = all.filter(i => i.Type === 'AudioBook')
const seen = (await json('GET', `/Items?recursive=true&includeItemTypes=Book,AudioBook&fields=Path&userId=${other.User.Id}`, U)).Items
const shared = seen.find(i => i.Type === 'Book') ?? book
const marks = (id, more = '') => `/GoldReadAlong/Items/${id}/Marks${more}`
const mark = (o = {}) => ({ kind: 'highlight', created: new Date().toISOString(), updated: new Date().toISOString(), color: 'yellow', text: 'It is a truth universally acknowledged', chapter: 'Chapter 1', spot: { fraction: 0.01, seconds: 61.5 }, ...o })
const FOLDER = join(DEV, 'jellyfin-test\\data\\plugins\\configurations\\GoldTV.ReadAlong\\marks')
const fileOf = (user, item) => join(FOLDER, user.replaceAll('-', ''), `${item.replaceAll('-', '')}.json`)
rmSync(FOLDER, { recursive: true, force: true })

await test('a mark is kept, changed, and comes back as it was, with fields this version does not know', async () => {
    const id = randomUUID()
    await json('PUT', marks(book.Id, `/${id}`), T, mark({ fromLater: { a: [1] } }))
    await json('PUT', marks(book.Id, `/${id}`), T, mark({ note: 'Mr. Bennet – “fun”', color: 'blue', fromLater: { a: [1] } }))
    const l = (await json('GET', marks(book.Id), T)).marks
    assert(l.length === 1 && l[0].id === id && l[0].color === 'blue' && l[0].note === 'Mr. Bennet – “fun”' && l[0].fromLater.a[0] === 1, JSON.stringify(l))
})
await test('nobody sees another person\'s marks, not even an administrator', async () => {
    const id = randomUUID()
    await json('PUT', marks(shared.Id, `/${id}`), U, mark({ note: 'private' }))
    const mine = (await json('GET', marks(shared.Id), T)).marks
    assert(!mine.some(m => m.id === id), 'the administrator got it')
    assert((await req('GET', marks(shared.Id))).status === 401, 'without signing in')
    await req('DELETE', marks(shared.Id, `/${id}`), T)
    assert((await json('GET', marks(shared.Id), U)).marks.some(m => m.id === id), 'somebody else could delete it')
})
await test('two devices at once: both marks stay; the later change of one mark wins, in any order of arrival', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
    await Promise.all([...Array(20)].map((_, i) => json('PUT', marks(book.Id, `/${i % 2 ? a : b}`), T, mark({ note: `n${i}` }))))
    const t = s => new Date(Date.now() - s * 1000).toISOString()
    await json('PUT', marks(book.Id, `/${c}`), T, mark({ note: 'new', updated: t(10) }))
    const back = await json('PUT', marks(book.Id, `/${c}`), T, mark({ note: 'old', updated: t(100) }))
    assert(back.note === 'new', 'the older version won')
    const l = (await json('GET', marks(book.Id), T)).marks
    assert([a, b, c].every(i => l.some(m => m.id === i)), 'a mark was lost')
})
await test('deleted stays deleted when a phone that was offline sends its old copy', async () => {
    const id = randomUUID(), before = new Date(Date.now() - 60000).toISOString()
    await json('PUT', marks(book.Id, `/${id}`), T, mark({ updated: before }))
    assert((await req('DELETE', marks(book.Id, `/${id}?at=${new Date().toISOString()}`), T)).status === 204)
    await json('PUT', marks(book.Id, `/${id}`), T, mark({ updated: before }))
    assert(!(await json('GET', marks(book.Id), T)).marks.some(m => m.id === id), 'it came back')
    // a clock that runs a year ahead must not make a mark unchangeable
    const z = randomUUID()
    await json('PUT', marks(book.Id, `/${z}`), T, mark({ note: 'wrong clock', updated: '2031-01-01T00:00:00Z' })); await new Promise(r => setTimeout(r, 20))
    assert((await json('PUT', marks(book.Id, `/${z}`), T, mark({ note: 'right clock' }))).note === 'right clock', 'the wrong clock won')
})
await test('nonsense is refused: bad ids, bad JSON, too much, unknown kinds, books that do not exist', async () => {
    const id = randomUUID(), S = async (...a) => (await req(...a)).status
    const got = [await S('PUT', marks(book.Id, '/x'), T, mark()), await S('PUT', marks(book.Id, '/..%2F..%2Fsystem'), T, mark()), await S('PUT', marks(book.Id, `/${id}`), T, '{no'), await S('PUT', marks(book.Id, `/${id}`), T, '[1]'),
        await S('PUT', marks(book.Id, `/${id}`), T, mark({ kind: 'virus' })), await S('PUT', marks(book.Id, `/${id}`), T, mark({ note: 'x'.repeat(20000) })), await S('PUT', marks(randomUUID(), `/${id}`), T, mark())]
    assert(got.join() === '400,400,400,400,400,413,404' || got.join() === '400,404,400,400,400,413,404', got.join())
})
await test('a damaged file is set aside, not overwritten', async () => {
    const f = fileOf(admin.User.Id, book.Id)
    writeFileSync(f, readFileSync(f, 'utf8').slice(0, 200))
    const id = randomUUID()
    await json('PUT', marks(book.Id, `/${id}`), T, mark())
    assert((await json('GET', marks(book.Id), T)).marks.length === 1, 'not started afresh')
    assert(readdirSync(join(f, '..')).some(x => x.includes('.damaged-')), 'the damaged file is gone')
})
await test('marks follow a book that was moved, but not to a second copy', async () => {
    const f = fileOf(admin.User.Id, book.Id), gone = randomUUID().replaceAll('-', '')
    renameSync(f, join(f, '..', `${gone}.json`)) // as if the item had had another id before
    assert((await json('GET', marks(book.Id), T)).marks.length === 1, 'not found again')
    const second = all.find(i => i.Type === 'Book' && i.Id !== book.Id)
    assert((await json('GET', marks(second.Id), T)).marks.every(m => m.text !== 'moved'), 'another book took them')
    assert(existsSync(f), 'the file did not move')
})
await test('text file: in the order of the book, with chapter, time and note', async () => {
    await json('PUT', marks(book.Id, `/${randomUUID()}`), T, mark({ kind: 'bookmark', text: 'Later on', chapter: 'Chapter 9', note: 'reread\nthis', spot: { fraction: 0.4, seconds: 9000 } }))
    const r = await req('GET', marks(book.Id, '/Export'), T), t = await r.text()
    assert(/attachment; filename=.*Pride and Prejudice - notes\.txt/.test(r.headers.get('content-disposition')), r.headers.get('content-disposition'))
    assert(t.indexOf('truth universally') < t.indexOf('Later on') && t.includes('Bookmark · Chapter 9 · 2:30:00') && t.includes('Note: reread this'), t)
})
await test('dictionary: plain, inflected, irregular and unknown words', async () => {
    const d = async w => (await json('GET', `/GoldReadAlong/Define?word=${encodeURIComponent(w)}`, T)).found
    const run = await d('running'), mice = await d('mice'), went = await d('“Went,”'), own = await d('Bennet’s'), odd = await d('zzyzx')
    assert(run.some(f => f.word === 'run') && mice[0].word === 'mouse' && went.some(f => f.word === 'go'), JSON.stringify([run.map(f => f.word), mice.map(f => f.word), went.map(f => f.word)]))
    assert(odd.length === 0 && Array.isArray(own), 'unknown word')
    // the small words, which WordNet leaves out or takes for units and chemical signs
    const first = async w => { const f = await d(w); return `${f[0]?.word}: ${f[0]?.senses[0].kind}, ${f[0]?.senses[0].meanings[0]}` }
    for (const [w, says] of [['of', /^of: preposition, belonging/], ['Of', /^of:/], ['the', /article/], ['it', /^it: pronoun, the thing/], ['He', /^he: pronoun/], ['in', /^in: preposition/], ["It's", /it is; it has/], ['don’t', /do not/], ["Tom's", /^tom:/], ['were', /^were: verb/], ['whom', /pronoun/], ['would', /auxiliary/]]) { const s = await first(w); assert(says.test(s), `${w} -> ${s}`) }
    for (const w of 'and or but if as at by for from into on onto over than that then these they this those through to under until up upon us was we what when where which while who why will with you your'.split(' ')) assert((await d(w)).length, `${w} is missing`)
    const t = performance.now(); for (const w of ['truth', 'universally', 'acknowledged', 'fortune', 'neighbourhood']) assert((await d(w)).length, `${w} is missing`)
    assert((await req('GET', '/GoldReadAlong/Define?word=a')).status === 401)
    return `"universally": ${(await d('universally'))[0].senses[0].meanings[0]}; ${((performance.now() - t) / 5).toFixed(0)} ms a word`
})
await test('audiobooks: named, streamed in pieces, byte for byte; music and films are not', async () => {
    const a = audio.find(i => /Extinction Lost\.m4b$/.test(i.Path)), info = await json('GET', `/GoldReadAlong/Items/${a.Id}/Info`, T), name = Object.keys(info.tracks)[0]
    assert(info.tracks[name].available && name === 'Nicholas Sansbury Smith - Extinction Lost.m4b', JSON.stringify(info))
    const { parts, v } = await json('GET', `/GoldReadAlong/Items/${a.Id}/Parts?${new URLSearchParams({ path: name, cuts: '0,977.049,2386.407' })}`, T)
    assert(parts.length === 3, `${parts.length} parts`)
    const part = Buffer.from(await (await req('GET', `/GoldReadAlong/Items/${a.Id}/Audio?${new URLSearchParams({ path: name, a: parts[1].a, b: parts[1].b, v })}`, T)).arrayBuffer())
    const at = part.indexOf('mdat') + 4, file = readFileSync(a.Path), from = file.indexOf(part.subarray(at, at + 4000))
    assert(from > 0 && part.subarray(at).equals(file.subarray(from, from + part.length - at)), 'not the original sound')
    const film = (await json('GET', `/Items?recursive=true&includeItemTypes=Movie&userId=${admin.User.Id}`, T)).Items[0]
    assert(!film || (await req('GET', `/GoldReadAlong/Items/${film.Id}/Info`, T)).status === 404, 'a film was answered')
    return `index ${(at / 1024).toFixed(0)} KB`
})
await test('an audiobook: a cut inside a long chapter moves into the pause before it, a chapter start does not', async () => {
    const a = audio.find(i => /Extinction Lost\.m4b$/.test(i.Path)), name = Object.keys((await json('GET', `/GoldReadAlong/Items/${a.Id}/Info`, T)).tracks)[0]
    const ask = async () => (await json('GET', `/GoldReadAlong/Items/${a.Id}/Parts?${new URLSearchParams({ path: name, cuts: '0,977.049,1700,3000', free: '1700,3000' })}`, T)).parts.map(p => p.from)
    let p; for (let i = 0; i < 40; i++) { p = await ask(); if (p[2] < 1699.9 && p[3] < 2999.9) break; await new Promise(r => setTimeout(r, 250)) }
    // sound comes in frames of 46 ms (1024 samples at 22,050 a second): a chapter starts with the frame its first sample is in
    assert(p.length === 4 && p[1] <= 977.05 && p[1] > 977.049 - 0.047 && p[2] < 1699.9 && p[2] > 1691.9 && p[3] < 2999.9 && p[3] > 2991.9, p.join())
    assert((await req('GET', `/GoldReadAlong/Items/${a.Id}/Parts?${new URLSearchParams({ path: name, cuts: '0', free: 'x' })}`, T)).ok) // nonsense there changes nothing
    return p.map(x => x.toFixed(2)).join(' ')
})
await test('audiobooks can be switched off without a restart; the page is told', async () => {
    const cfg = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T), page = async () => (await (await fetch(`${base}/web/index.html`)).text()).match(/"audiobooks":(\w+)/)?.[1]
    assert(await page() === 'true', `page says ${await page()}`)
    try {
        await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { ...cfg, Audiobooks: false })
        assert(await page() === 'false' && (await req('GET', `/GoldReadAlong/Items/${audio[0].Id}/Info`, T)).status === 404 && (await req('GET', `/GoldReadAlong/Items/${book.Id}/Info`, T)).ok)
    } finally { await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { ...cfg, Audiobooks: true }) }
})
rmSync(FOLDER, { recursive: true, force: true })
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
