// Development server that imitates the parts of Jellyfin the reader uses:
//   GET  /Items/{id}/Download        EPUB bytes, HTTP Range (like PhysicalFile(enableRangeProcessing))
//   GET  /NoRange/Items/{id}/Download  same file, Range ignored (tests the fallback path)
//   GET/POST /DisplayPreferences/{id}?userId=&client=   per-user CustomPrefs (in memory)
//   GET/PUT/DELETE /GoldReadAlong/Items/{id}/Marks[/{mark}], /GoldReadAlong/Define   the plugin's notes (in memory) and three words
//   GET/PUT/DELETE /GoldReadAlong/History[/Finished/{id}], PUT .../Items/{id}/Time and /Finished   the plugin's history (in memory)
//   GET  /GoldReadAlong/Client/fonts/{name}.woff2
//   POST /dev-api/marks {down:true}   the plugin's part stops answering
//   GET/POST /dev-api/history         what is stored; POST puts it there
// Auth: requires  Authorization: MediaBrowser Token="dev-token"  like Jellyfin.
// Also serves /dist (bundle) and /dev (harness). Zero dependencies.
//
//   node dev/server.mjs --books <dir> [--port 8799]
import { createServer } from 'node:http'
import { createReadStream, statSync, readdirSync, existsSync, readFileSync } from 'node:fs'
import { join, extname, resolve, basename, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def }
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const booksDir = resolve(arg('books', join(root, 'test/fixtures/out')))
const port = +arg('port', 8799)
const TOKEN = 'dev-token'
const prefs = new Map(), marks = new Map()
const EMPTY = () => ({ time: {}, finished: [], goals: {}, off: false })
let past = EMPTY()
const searched = new Set()
let marksDown = false
const WORDS = { rabbit: [{ kind: 'noun', meanings: ['any of various burrowing animals of the family Leporidae'] }], velvet: [{ kind: 'adjective', meanings: ['smooth and soft to sight or hearing or touch or taste'] }], chapter: [{ kind: 'noun', meanings: ['a subdivision of a written work; usually numbered and titled'] }] }
export const stats = { bytesServed: new Map(), requests: [] }

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.epub': 'application/epub+zip', '.map': 'application/json' }

function books() {
    return readdirSync(booksDir).filter(f => f.toLowerCase().endsWith('.epub'))
        .map(f => ({ Id: Buffer.from(f).toString('base64url'), Name: f.replace(/\.epub$/i, ''), Path: join(booksDir, f), MediaType: 'Book', Container: 'epub', ServerId: 'dev' }))
}

function authed(req) {
    const h = req.headers.authorization ?? ''
    const url = new URL(req.url, 'http://x')
    return h.includes(`Token="${TOKEN}"`) || url.searchParams.get('api_key') === TOKEN
}

function sendFile(req, res, file, { ranges = true, type } = {}) {
    const size = statSync(file).size
    const headers = { 'Content-Type': type ?? TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }
    if (ranges) headers['Accept-Ranges'] = 'bytes'
    const m = ranges && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    let start = 0, end = size - 1, status = 200
    if (m) {
        if (m[1] === '' && m[2] !== '') { start = Math.max(0, size - +m[2]) }
        else { start = +m[1]; if (m[2] !== '') end = Math.min(+m[2], size - 1) }
        if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end() }
        status = 206
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    }
    headers['Content-Length'] = end - start + 1
    res.writeHead(status, headers)
    if (req.method === 'HEAD') return res.end()
    const key = basename(file)
    stats.bytesServed.set(key, (stats.bytesServed.get(key) ?? 0) + (end - start + 1))
    createReadStream(file, { start, end }).pipe(res)
}

const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    stats.requests.push(`${req.method} ${url.pathname}${req.headers.range ? ' ' + req.headers.range : ''}`)
    try {
        if (url.pathname === '/' ) { res.writeHead(302, { Location: '/dev/harness.html' }); return res.end() }
        if (url.pathname.startsWith('/dist/') || url.pathname.startsWith('/dev/') || url.pathname.startsWith('/node_modules/webcomponents.js/')) {
            const file = join(root, ...url.pathname.split('/').filter(Boolean).map(decodeURIComponent))
            if (!file.startsWith(root + sep) || !existsSync(file)) { res.writeHead(404); return res.end('not found') }
            return sendFile(req, res, file, { ranges: false })
        }
        if (url.pathname === '/dev-api/books') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify(books().map(({ Path, ...b }) => ({ ...b, Path: basename(Path) }))))
        }
        if (url.pathname === '/dev-api/stats') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify({ bytesServed: Object.fromEntries(stats.bytesServed), requests: stats.requests.slice(-200) }))
        }
        if (url.pathname === '/dev-api/reset') { stats.bytesServed.clear(); stats.requests.length = 0; res.writeHead(204); return res.end() }
        const dl = /^\/(NoRange\/)?Items\/([^/]+)\/Download$/.exec(url.pathname)
        if (dl) {
            if (!authed(req)) { res.writeHead(401); return res.end('unauthorized') }
            const book = books().find(b => b.Id === dl[2])
            if (!book) { res.writeHead(404); return res.end('no such item') }
            return sendFile(req, res, book.Path, { ranges: !dl[1] })
        }
        if (url.pathname === '/dev-api/marks') {
            let body = ''
            for await (const chunk of req) body += chunk
            if (body) marksDown = !!JSON.parse(body).down
            res.writeHead(200, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify(Object.fromEntries([...marks].map(([k, m]) => [k, [...m.values()]]))))
        }
        if (url.pathname === '/dev-api/history') {
            let body = ''
            for await (const chunk of req) body += chunk
            if (body) past = { ...EMPTY(), ...JSON.parse(body) }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify(past))
        }
        const font = /^\/GoldReadAlong\/Client\/fonts\/([a-z0-9-]+\.woff2)$/.exec(url.pathname)
        if (font) {
            const file = join(root, 'plugin/fonts', font[1])
            if (!existsSync(file)) { res.writeHead(404); return res.end() }
            return sendFile(req, res, file, { ranges: false, type: 'font/woff2' })
        }
        const si = /^\/GoldReadAlong\/Items\/([^/]+)\/Silences$/.exec(url.pathname)
        if (si) { // the first question starts the search, the second has the answer: a pause of 2.5 s in every 6 s
            const again = searched.has(si[1]); searched.add(si[1])
            res.writeHead(marksDown ? 422 : 200, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify(marksDown ? {} : { ready: again, progress: again ? 1 : 0.4, silences: again ? [...Array(400)].map((_, i) => [i * 6 + 2, i * 6 + 4.5]) : [] }))
        }
        const nx = /^\/GoldReadAlong\/Items\/([^/]+)\/Next$/.exec(url.pathname)
        if (nx) { // the rabbit is followed by Pride and Prejudice
            const me = books().find(x => x.Id === nx[1]), next = /Rabbit \(readaloud/.test(me?.Name) && books().find(x => /Pride/.test(x.Name))
            res.writeHead(200, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify({ series: next ? 'Old Favourites' : null, number: next ? 1 : null, next: next ? { id: next.Id, title: next.Name, number: 2, audio: false } : null }))
        }
        const hi = /^\/GoldReadAlong\/(?:History(?:\/Finished\/([^/]+))?|Items\/([^/]+)\/(Time|Finished))$/.exec(url.pathname)
        if (hi) {
            if (marksDown) { res.writeHead(503); return res.end() }
            if (!authed(req)) { res.writeHead(401); return res.end('unauthorized') }
            let body = ''
            for await (const chunk of req) body += chunk
            const b = body ? JSON.parse(body) : {}, name = id => books().find(x => x.Id === id)?.Name ?? id
            const nothing = () => { res.writeHead(204); res.end() }, say = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
            if (hi[3] === 'Time') {
                const days = past.time[hi[2]] ??= {}
                for (const [d, v] of Object.entries(b.days)) { const had = (days[d] ??= {})[b.device] ?? [0, 0]; days[d][b.device] = v.map((x, i) => Math.max(x, had[i])) }
                return nothing()
            }
            if (hi[3]) {
                const had = past.finished.find(f => f.item === hi[2])
                if (had?.deleted && b.auto) return say({ finished: null, isNew: false })
                if (had && !had.deleted) return say({ finished: had, isNew: false })
                past.finished = past.finished.filter(f => f !== had)
                const f = { id: `f${past.finished.length}abcdefgh`, item: hi[2], title: name(hi[2]), author: 'Somebody', on: b.on }
                past.finished.push(f)
                return say({ finished: f, isNew: true })
            }
            if (hi[1]) { for (const f of past.finished) if (f.id === hi[1]) f.deleted = true; return nothing() }
            if (req.method === 'DELETE') { past = { ...past, time: {}, finished: [] }; return nothing() }
            if (req.method === 'PUT') { for (const [y, n] of Object.entries(b.goals ?? {})) if (n === null) delete past.goals[y]; else past.goals[y] = n; if ('off' in b) past.off = b.off }
            const days = {}, list = []
            for (const [item, own] of Object.entries(past.time)) {
                let l = 0, r = 0
                for (const [d, dev] of Object.entries(own)) for (const [x, y] of Object.values(dev)) { const t = days[d] ??= [0, 0]; t[0] += x; t[1] += y; l += x; r += y }
                list.push({ item, title: name(item), author: 'Somebody', listen: l, read: r, last: Object.keys(own).sort().at(-1) })
            }
            return say({ days, books: list, finished: past.finished.filter(f => !f.deleted), goals: past.goals, off: past.off })
        }
        const mk = /^\/GoldReadAlong\/(?:Items\/([^/]+)\/Marks(?:\/([^/]+))?|Define)$/.exec(url.pathname)
        if (mk) {
            if (marksDown) { res.writeHead(503); return res.end() }
            if (!authed(req)) { res.writeHead(401); return res.end('unauthorized') }
            const say = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
            if (!mk[1]) { const w = url.searchParams.get('word').toLowerCase().replace(/s$/, ''); return say({ found: WORDS[w] ? [{ word: w, senses: WORDS[w] }] : [] }) }
            const all = marks.get(mk[1]) ?? marks.set(mk[1], new Map()).get(mk[1])
            if (req.method === 'GET') return mk[2] === 'Export' ? (res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment; filename=notes.txt' }), res.end('notes')) : say({ marks: [...all.values()] })
            if (req.method === 'DELETE') { all.delete(mk[2]); res.writeHead(204); return res.end() }
            let body = ''
            for await (const chunk of req) body += chunk
            all.set(mk[2], { ...JSON.parse(body), id: mk[2] })
            return say(all.get(mk[2]))
        }
        const dp = /^\/DisplayPreferences\/([^/]+)$/.exec(url.pathname)
        if (dp) {
            if (!authed(req)) { res.writeHead(401); return res.end('unauthorized') }
            const key = `${url.searchParams.get('userId')}|${url.searchParams.get('client')}|${dp[1]}`
            if (req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' })
                return res.end(JSON.stringify(prefs.get(key) ?? { Id: dp[1], CustomPrefs: {} }))
            }
            if (req.method === 'POST') {
                let body = ''
                for await (const chunk of req) body += chunk
                const dto = JSON.parse(body)
                prefs.set(key, { ...(prefs.get(key) ?? {}), ...dto, CustomPrefs: { ...(dto.CustomPrefs ?? {}) } }) // like Jellyfin: what is not sent is gone
                res.writeHead(204)
                return res.end()
            }
        }
        res.writeHead(404); res.end('not found')
    } catch (e) {
        console.error(e)
        res.writeHead(500); res.end(String(e))
    }
})

server.listen(port, '127.0.0.1', () => console.log(`gold-readalong dev server http://127.0.0.1:${port}/  books: ${booksDir}`))
export default server
