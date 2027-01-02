// HTTP-level tests of the server plugin on the isolated test instance: streaming is exact,
// nobody gets audio they may not have, a book cannot reach other files, the off switch works.
//
//   node test/e2e/plugin.mjs
import { DEV } from '../../paths.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const base = 'http://127.0.0.1:18096'
const PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const creds = JSON.parse(readFileSync(join(DEV, 'jellyfin-test\\test-credentials.json'), 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="ReadAlongFinTest", Device="plugin-test", DeviceId="gra-plugin", Version="0.2.0"${t ? `, Token="${t}"` : ''}` })
const req = (method, path, token, { body, headers } = {}) => fetch(base + path, { method, headers: { ...auth(token), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
const json = async (...a) => { const r = await req(...a); if (!r.ok) throw new Error(`${a[0]} ${a[1]} -> ${r.status}`); const t = await r.text(); return t ? JSON.parse(t) : null }
const login = async (name, pw) => json('POST', '/Users/AuthenticateByName', null, { body: { Username: name, Pw: pw } })
const sha = b => createHash('sha256').update(b).digest('hex')
const shaFile = f => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no) })
const results = []
const test = async (name, fn) => {
    try { const n = await fn(); results.push({ name, ok: true, n }); console.log(`ok   - ${name}${n ? `  (${n})` : ''}`) }
    catch (e) { results.push({ name, ok: false, e: String(e?.message ?? e) }); console.log(`FAIL - ${name}\n       ${e?.message ?? e}`) }
}
const assert = (c, m) => { if (!c) throw new Error(m) }

const admin = await login(creds.admin.name, creds.admin.password)
const T = admin.AccessToken
const items = (await json('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${admin.User.Id}`, T)).Items
const byFile = re => items.find(i => re.test(i.Path ?? ''))
const prince = byFile(/The Happy Prince and Other Tales \(readaloud\)\.epub$/)
assert(prince, 'test book not indexed')
const audio = (id, path, q = '') => `/ReadAlongFin/Items/${id}/Audio?path=${encodeURIComponent(path)}${q}`
const info = await json('GET', `/ReadAlongFin/Items/${prince.Id}/Info`, T)
const tracks = Object.keys(info.tracks)

await test('book info lists every narration file as streamable', async () => {
    assert(tracks.length === 5 && Object.values(info.tracks).every(t => t.available && t.kind === 'epub' && t.bytes > 1e6), JSON.stringify(info))
    return `${tracks.length} files, plugin ${info.version}`
})

await test('streamed audio is byte-identical to the original MP3', async () => {
    const src = join(DEV, 'fixtures\\happy-prince\\audio')
    let n = 0
    for (const t of tracks) {
        const body = Buffer.from(await (await req('GET', audio(prince.Id, t), T)).arrayBuffer())
        assert(sha(body) === await shaFile(join(src, t.split('/').pop())), `${t} differs`)
        n += body.length
    }
    return `${tracks.length} files, ${(n / 1e6).toFixed(0)} MB compared by SHA-256`
})

await test('HTTP ranges: middle, open end, last bytes, past the end, HEAD, If-Range', async () => {
    const t = tracks[0], original = readFileSync(join(DEV, 'fixtures\\happy-prince\\audio', t.split('/').pop())), size = original.length
    for (const [range, from, to] of [['bytes=1000000-1000999', 1000000, 1000999], [`bytes=${size - 500}-`, size - 500, size - 1], ['bytes=-256', size - 256, size - 1], ['bytes=0-0', 0, 0]]) {
        const r = await req('GET', audio(prince.Id, t), T, { headers: { Range: range } })
        const b = Buffer.from(await r.arrayBuffer())
        assert(r.status === 206 && r.headers.get('content-range') === `bytes ${from}-${to}/${size}` && b.equals(original.subarray(from, to + 1)), `${range}: ${r.status} ${r.headers.get('content-range')} ${b.length}`)
    }
    const past = await req('GET', audio(prince.Id, t), T, { headers: { Range: `bytes=${size}-` } })
    const head = await req('HEAD', audio(prince.Id, t), T)
    const stale = await req('GET', audio(prince.Id, t), T, { headers: { Range: 'bytes=0-9', 'If-Range': '"old"' } })
    await stale.body.cancel()
    assert(past.status === 416, `past end ${past.status}`)
    assert(head.status === 200 && +head.headers.get('content-length') === size && head.headers.get('content-type') === 'audio/mpeg' && head.headers.get('accept-ranges') === 'bytes', 'HEAD')
    assert(stale.status === 200, `changed file must restart from 0, got ${stale.status}`)
})

await test('no sign-in, no audio; a wrong token is refused; the reader script itself is public', async () => {
    const codes = []
    for (const [path, t] of [[`/ReadAlongFin/Items/${prince.Id}/Info`], [audio(prince.Id, tracks[0])], [audio(prince.Id, tracks[0], '&ApiKey=0123456789abcdef0123456789abcdef')], [audio(prince.Id, tracks[0]), 'nonsense']]) codes.push((await req('GET', path, t)).status)
    assert(codes.every(c => c === 401), codes.join())
    const js = await fetch(`${base}/ReadAlongFin/Client/readalongfin.js?v=whatever`)
    assert(js.status === 200 && js.headers.get('cache-control') === 'no-cache' && (await js.text()).includes('ReadAlongFin'), 'bundle')
    const viaUrl = await fetch(base + audio(prince.Id, tracks[0], `&ApiKey=${T}`), { headers: { Range: 'bytes=0-9' } })
    assert(viaUrl.status === 206, `token in the address (what <audio> uses): ${viaUrl.status}`)
    return '401 four times out of four'
})

await test('a user without access to the library gets the same answer as for a book that does not exist', async () => {
    const pw = randomBytes(12).toString('base64url'), name = `gra-nolib-${randomBytes(3).toString('hex')}`
    const u = await json('POST', '/Users/New', T, { body: { Name: name, Password: pw } })
    try {
        await json('POST', `/Users/${u.Id}/Policy`, T, { body: { ...u.Policy, EnableAllFolders: false, EnabledFolders: [] } })
        const t = (await login(name, pw)).AccessToken
        const codes = [(await req('GET', `/ReadAlongFin/Items/${prince.Id}/Info`, t)).status, (await req('GET', audio(prince.Id, tracks[0]), t)).status, (await req('GET', audio('00000000-0000-0000-0000-0000000000aa', tracks[0]), t)).status]
        assert(codes.every(c => c === 404), codes.join())
        return '404, 404, 404'
    } finally { await req('DELETE', `/Users/${u.Id}`, T) }
})

await test('the path parameter cannot reach anything but this book\'s own audio', async () => {
    const tries = ['OEBPS/content.opf', 'META-INF/container.xml', '../../../../Windows/win.ini', 'C:\\Windows\\win.ini', '\\\\localhost\\C$\\Windows\\win.ini', prince.Path, `${tracks[0]}/../../content.opf`, '', 'oebps/audio/' + tracks[0].split('/').pop()]
    const codes = []
    for (const p of tries) codes.push((await req('GET', audio(prince.Id, p), T)).status)
    assert(codes.every(c => c === 404 || c === 400), codes.join())
    return `${tries.length} attempts refused`
})

// slim books (audio stays in the audiobook folder); made by the pipeline, plus hostile ones made here
const hostile = join(DEV, 'books\\hostile-map.epub')
if (existsSync(hostile)) await test('a hostile book that names other files on the server gets nothing', async () => {
    const h = byFile(/hostile-map\.epub$/)
    assert(h, 'hostile-map.epub is not indexed yet')
    const t = (await json('GET', `/ReadAlongFin/Items/${h.Id}/Info`, T)).tracks
    assert(Object.keys(t).length >= 6 && Object.values(t).every(x => !x.available), JSON.stringify(t))
    for (const p of Object.keys(t)) assert((await req('GET', audio(h.Id, p), T)).status === 404, `${p} served`)
    return `${Object.keys(t).length} outside references, none served`
})
const slim = byFile(/The Happy Prince M4B\.epub$/)
if (slim) await test('slim read-along: audio comes from the original M4B, by range', async () => {
    const t = (await json('GET', `/ReadAlongFin/Items/${slim.Id}/Info`, T)).tracks
    const [name, v] = Object.entries(t)[0]
    const file = join(DEV, 'fixtures\\happy-prince-m4b\\audio\\The Happy Prince.m4b')
    assert(Object.keys(t).length === 1 && v.available && v.kind === 'library' && v.bytes === statSync(file).size, JSON.stringify(t))
    const r = await req('GET', audio(slim.Id, name), T, { headers: { Range: 'bytes=5000000-5099999' } })
    assert(r.status === 206 && r.headers.get('content-type') === 'audio/mp4' && Buffer.from(await r.arrayBuffer()).equals(readFileSync(file).subarray(5000000, 5100000)), `range ${r.status}`)
    return `EPUB ${(statSync(slim.Path).size / 1e6).toFixed(1)} MB, audio ${(v.bytes / 1e6).toFixed(0)} MB not copied`
})

const parts = (id, path, cuts = '') => `/ReadAlongFin/Items/${id}/Parts?path=${encodeURIComponent(path)}&cuts=${cuts}`
if (slim) await test('parts of an audiobook: complete files with a small index, made of the original bytes', async () => {
    const name = Object.keys((await json('GET', `/ReadAlongFin/Items/${slim.Id}/Info`, T)).tracks)[0]
    const file = readFileSync(join(DEV, 'fixtures\\happy-prince-m4b\\audio\\The Happy Prince.m4b'))
    const { parts: list, v } = await json('GET', parts(slim.Id, name, '0,600.5,1500'), T)
    const versioned = async v => (await req('HEAD', audio(slim.Id, name, `&a=${list[1].a}&b=${list[1].b}&v=${v}`), T)).status
    assert(v && await versioned(v) === 200 && await versioned(`${v}0`) === 404, 'a part cut from another version of the file must be refused')
    assert(list.length === 3 && list[0].a === 0 && list[0].from <= 0.001 && list[1].a === list[0].b && list[2].a === list[1].b, JSON.stringify(list))
    assert(Math.abs(list[1].from - 600.5) < 0.05 && list[1].from <= 600.5 && list[1].to === list[2].from, `cut at ${list[1].from}`)
    const url = audio(slim.Id, name, `&a=${list[1].a}&b=${list[1].b}`)
    const whole = Buffer.from(await (await req('GET', url, T)).arrayBuffer())
    const at = whole.indexOf('mdat'), head = at + 4
    assert(whole.toString('latin1', 4, 8) === 'ftyp' && at > 0 && whole.readUInt32BE(at - 4) === whole.length - at + 4, 'not a complete file')
    assert(file.indexOf(whole.subarray(head, head + 4000)) > 0, 'the sound is not the original')
    const from = file.indexOf(whole.subarray(head, head + 4000))
    assert(whole.subarray(head).equals(file.subarray(from, from + whole.length - head)), 'the sound differs from the original further on')
    // by range, also across the seam between our index and the original bytes
    for (const [a, b] of [[0, 99], [head - 50, head + 49], [head + 100000, head + 100099], [whole.length - 100, whole.length - 1]]) {
        const r = await req('GET', url, T, { headers: { Range: `bytes=${a}-${b}` } })
        assert(r.status === 206 && r.headers.get('content-range') === `bytes ${a}-${b}/${whole.length}` && Buffer.from(await r.arrayBuffer()).equals(whole.subarray(a, b + 1)), `range ${a}-${b}`)
    }
    const other = await req('HEAD', audio(slim.Id, name, `&a=${list[0].a}&b=${list[0].b}`), T)
    assert(other.headers.get('etag') !== (await req('HEAD', url, T)).headers.get('etag'), 'two parts share a tag')
    return `part of ${((list[1].to - list[1].from) / 60).toFixed(0)} min: index ${(head / 1024).toFixed(0)} KB, sound byte-identical`
})
await test('parts: same doors as the audio, nonsense is refused, files that cannot be cut say so', async () => {
    const mp3 = await json('GET', parts(prince.Id, tracks[0], '0,60'), T)
    const codes = {
        noSignIn: (await req('GET', parts(prince.Id, tracks[0]))).status,
        otherFile: (await req('GET', parts(prince.Id, 'C:\\Windows\\win.ini'), T)).status,
        noBook: (await req('GET', parts('00000000-0000-0000-0000-0000000000aa', tracks[0]), T)).status,
        words: (await req('GET', parts(prince.Id, tracks[0], '0,abc'), T)).status,
        negative: (await req('GET', parts(prince.Id, tracks[0], '-5'), T)).status,
        tooMany: (await req('GET', parts(prince.Id, tracks[0], Array.from({ length: 2100 }, (_, i) => i).join()), T)).status,
        mp3Part: (await req('GET', audio(prince.Id, tracks[0], '&a=0&b=100'), T)).status,
    }
    if (slim) {
        const name = Object.keys((await json('GET', `/ReadAlongFin/Items/${slim.Id}/Info`, T)).tracks)[0]
        for (const [k, q] of Object.entries({ backwards: '&a=500&b=100', beyond: '&a=0&b=2000000000', half: '&a=5', below: '&a=-1&b=100' })) codes[k] = (await req('GET', audio(slim.Id, name, q), T)).status
    }
    assert(mp3.parts.length === 0, JSON.stringify(mp3))
    const want = { noSignIn: 401, otherFile: 404, noBook: 404, words: 400, negative: 400, tooMany: 414, mp3Part: 404, backwards: 404, beyond: 404, half: 404, below: 404 }
    assert(Object.entries(codes).every(([k, v]) => v === want[k]), JSON.stringify(codes))
    return `${Object.keys(codes).length} refused`
})

await test('off switch: stock reader at once, no restart; and back on', async () => {
    const cfg = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T)
    const seen = async () => ({
        stub: (await (await fetch(`${base}/web/index.html`)).text()).includes('id="readalongfin-player"'),
        listed: (await (await fetch(`${base}/web/config.json`)).json()).plugins.includes('ReadAlongFinPlayer'),
        api: (await req('GET', `/ReadAlongFin/Items/${prince.Id}/Info`, T)).status,
    })
    const before = await seen()
    let off, after
    try {
        await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: { ...cfg, Enabled: false } })
        off = await seen()
    } finally { await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: cfg }) }
    after = await seen()
    assert(before.stub && before.listed && before.api === 200, `before ${JSON.stringify(before)}`)
    assert(!off.stub && !off.listed && off.api === 404, `off ${JSON.stringify(off)}`)
    assert(after.stub && after.listed && after.api === 200, `after ${JSON.stringify(after)}`)
})

await test('workflow status: administrators only, and the setting cannot be pointed at other files', async () => {
    const dir = join(DEV, 'jellyfin-test'), good = join(dir, 'status.json'), bad = join(dir, 'test-credentials.json')
    writeFileSync(good, JSON.stringify({ at: new Date().toISOString(), making: null, waiting: null, books: [{ title: '<img src=x onerror=alert(1)>', author: 'A', hours: 1, state: 'done', matched: 0.97 }] }))
    const cfg = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T)
    const other = (await login(creds.reader2.name, creds.reader2.password)).AccessToken
    const set = f => json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: { ...cfg, WorkflowStatus: f } })
    const get = async t => (await req('GET', '/ReadAlongFin/Status', t)).status
    try {
        await set(good)
        const r = await req('GET', '/ReadAlongFin/Status', T), seen = [r.status, await get(other), await get(null)]
        assert(r.status === 200 && (await r.json()).books.length === 1, 'admin did not get the status')
        assert(seen[1] === 403 && seen[2] === 401, `other user ${seen[1]}, nobody ${seen[2]}`)
        const refused = []
        for (const f of [bad, 'status.json', join(dir, 'missing', 'status.json'), 'C:\\Windows\\win.ini', '']) { await set(f); refused.push(await get(T)) }
        writeFileSync(good, '{"half":'); await set(good); refused.push(await get(T))
        assert(refused.every(x => x === 404), refused.join())
        return `admin 200, other user 403, not signed in 401; ${refused.length} wrong settings refused`
    } finally { await set(cfg.WorkflowStatus ?? '') }
})

await test('held books: an administrator decides, and only what the workflow offers', async () => {
    const dir = join(DEV, 'jellyfin-test', 'decide'), box = join(dir, 'decisions'), id = '0123456789ab', cfg = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T)
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ at: new Date().toISOString(), making: null, waiting: null, books: [{ id, can: ['approve', 'again', 'reject'], title: 'Held', author: 'A', hours: 1, state: 'held (review)' }, { title: 'Fine', author: 'A', hours: 1, state: 'done' }] }))
    const other = (await login(creds.reader2.name, creds.reader2.password)).AccessToken, go = async (m, p, t = T) => (await req(m, `/ReadAlongFin/Status/${p}`, t)).status, seen = async () => (await json('GET', '/ReadAlongFin/Status', T)).decided
    try {
        await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: { ...cfg, WorkflowStatus: join(dir, 'status.json') } })
        assert(JSON.stringify(await seen()) === '{}', 'nothing is decided yet')
        const doors = [await go('POST', `${id}/approve`, other), await go('POST', `${id}/approve`, null), await go('DELETE', id, other)]
        assert(doors.join() === '403,401,403' && !existsSync(box), doors.join())
        const wrong = [await go('POST', `${id}/back`), await go('POST', `${id}/delete`), await go('POST', 'aaaaaaaaaaaa/approve'), await go('POST', '0123456789AB/approve'), await go('POST', '0123456789abc/approve'), await go('POST', '..%2F..%2Fstatus/approve'), await go('POST', `${id}%0A/approve`), await go('DELETE', '..%2Fstatus')]
        assert(wrong.every(c => [400, 404, 409].includes(c)) && wrong[0] === 409 && !existsSync(box), wrong.join())
        assert(await go('POST', `${id}/approve`) === 204 && JSON.parse(readFileSync(join(box, `${id}.json`))).action === 'approve' && (await seen())[id] === 'approve', 'approve')
        assert(await go('POST', `${id}/reject`) === 204 && (await seen())[id] === 'reject' && readdirSync(box).length === 1, 'another decision takes its place')
        assert(await go('DELETE', id) === 204 && !(await seen())[id] && !readdirSync(box).length && await go('DELETE', id) === 204, 'taken back')
        writeFileSync(join(box, `${id}.json`), '{"act'); writeFileSync(join(box, 'notes.json'), '{"action":"approve"}'); assert((await req('GET', '/ReadAlongFin/Status', T)).status === 200, 'half a decision')
        rmSync(box, { recursive: true }); writeFileSync(box, 'in the way'); assert(await go('POST', `${id}/approve`) === 503, 'a folder that cannot be written must be said')
        return `${doors.length + wrong.length} refused`
    } finally { await json('POST', `/Plugins/${PLUGIN}/Configuration`, T, { body: cfg }); rmSync(dir, { recursive: true, force: true }) }
})

writeFileSync(join(DEV, 'logs\\e2e-plugin.json'), JSON.stringify(results, null, 1))
console.log(`\n${results.filter(r => r.ok).length}/${results.length} passed`)
process.exit(results.every(r => r.ok) ? 0 : 1)
