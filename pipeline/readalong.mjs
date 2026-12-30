// Read-along workflow: pair an ebook with its audiobook, align them with Storyteller, slim the
// result, verify it, publish it to a Jellyfin book library.
//
//   node pipeline/readalong.mjs scan   [--config file]            what is ready, what is missing
//   node pipeline/readalong.mjs make   --only <text> | --all [--limit n] [--keep]
//                                                 --all leaves out books that failed or were held before;
//                                                 --only tries them again
//   node pipeline/readalong.mjs auto   [--limit n]                what the scheduled task runs: makes what is new,
//                                                 waits while the graphics card is busy, writes status.json
//   node pipeline/readalong.mjs starts --only <text> | --all [--again] [--to <folder>]
//                                                 listens once more to where the book and its chapters begin, and corrects the
//                                                 published books; --to writes the result there and publishes nothing
//   node pipeline/readalong.mjs words  --only <text> | --all [--again] [--to <folder>]
//                                                 finds out when every single word is spoken, for books made before 0.10
//   node pipeline/readalong.mjs who    --only <text> | --all [--again] [--from <folder>] [--to <folder>]
//                                                 makes the list of the people in a book, with a language model ("ai" in config.json)
//   node pipeline/readalong.mjs publish --from <folder> [--only <text>]
//                                                 puts what "words --to" and "who --to" made into the library
//   node pipeline/readalong.mjs verify <read-along.epub>
//   node pipeline/readalong.mjs accept --only <text>              publish a book that was held for review
//
// Originals are only ever read. The published EPUB holds text and timings; the narration stays in
// the original audiobook file and is streamed from there by the plugin, so no
// second copy of the audio exists. Everything runs on this PC, at below-normal priority.
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, openAsBlob, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs'
import { constants, setPriority } from 'node:os'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BlobReader, TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, configure } from '@zip.js/zip.js'
import { DOMParser } from '@xmldom/xmldom'
import { buildTimeline, resolvePath } from '../src/timeline.js'
import { best, clean, similarity, rateLength } from './match.js'
import { placeOf, settle } from './starts.js'
import { chapterWords } from './words.js'
import { addChapter, askModel, namesOf, pieces } from './who.js'
import { packWords, wordsPath } from '../src/words.js'
import { WHO } from '../src/who.js'

configure({ useWebWorkers: false })
const here = dirname(fileURLToPath(import.meta.url))
const [command, ...rest] = process.argv.slice(2)
const flag = n => rest.includes(`--${n}`)
const arg = (n, d) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d }
const cfg = JSON.parse(readFileSync(arg('config', join(here, 'config.json')), 'utf8'))
const AUDIO = new Set(['.m4b', '.m4a', '.mp3', '.mp4', '.ogg', '.opus', '.flac', '.aac'])
const MAP = 'META-INF/readalongfin.json', MAP_WAS = 'META-INF/gold-readalong.json' // in books made before 0.11
const PASS = 0.9, REVIEW = 0.8

// ---------------------------------------------------------------- state between runs
// This runs unattended every few minutes: a file cut off by a power failure must cost a rescan, not every run after it.
function readJson(file, otherwise = null) {
    try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return otherwise }
}
function writeJson(file, value, indent) {
    writeFileSync(`${file}.partial`, JSON.stringify(value, null, indent))
    renameSync(`${file}.partial`, file)
}
const safe = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Untitled'
/** Report and work folder of a book. The title alone is not enough: different authors use the same one. */
const nameOf = b => safe(`${b.author} - ${b.title}`)
const reportFile = b => join(cfg.work, 'reports', `${nameOf(b)}.json`), workFolder = b => join(cfg.work, nameOf(b))
/** Up to version 0.4.0 both were named after the title. */
function adopt(b) {
    const old = join(cfg.work, 'reports', `${safe(b.title)}.json`)
    if (existsSync(reportFile(b)) || readJson(old)?.author !== b.author) return
    renameSync(old, reportFile(b))
    const folder = join(cfg.work, safe(b.title))
    if (existsSync(folder) && !existsSync(workFolder(b))) renameSync(folder, workFolder(b))
}

// ---------------------------------------------------------------- reading
function* folders(dir) {
    const entries = readdirSync(dir, { withFileTypes: true })
    yield { dir, files: entries.filter(e => e.isFile()).map(e => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) }
    for (const e of entries) if (e.isDirectory()) yield* folders(join(dir, e.name))
}
const probe = file => JSON.parse(execFileSync(cfg.ffprobe, ['-v', 'error', '-show_entries', 'format=duration:format_tags=title,album,artist,album_artist,series,series-part,composer,date,releasetime', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })).format
const parseXML = s => new DOMParser({ onError() { } }).parseFromString(s, 'application/xml')
const parsePage = s => new DOMParser({ onError() { } }).parseFromString(s, 'application/xhtml+xml')

async function openEpub(file) {
    const reader = new ZipReader(new BlobReader(await openAsBlob(file)))
    const entries = (await reader.getEntries()).filter(e => !e.directory)
    const map = new Map(entries.map(e => [e.filename, e]))
    const text = async p => map.has(p) ? map.get(p).getData(new TextWriter()) : p === MAP && map.has(MAP_WAS) ? map.get(MAP_WAS).getData(new TextWriter()) : null
    const container = await text('META-INF/container.xml')
    const opfPath = container && /full-path\s*=\s*["']([^"']+)/.exec(container)?.[1]
    const opf = opfPath && await text(opfPath)
    if (!opf) throw new Error('not a readable EPUB')
    const pick = tag => [...opf.matchAll(new RegExp(`<dc:${tag}[^>]*>([\\s\\S]*?)</dc:${tag}>`, 'g'))].map(m => m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&apos;|&#39;/g, "'").trim())
    const enc = await text('META-INF/encryption.xml')
    const locked = !!enc && [...enc.matchAll(/<(?:\w+:)?EncryptedData[\s>][\s\S]*?<\/(?:\w+:)?EncryptedData>/g)]
        .some(([d]) => !/idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/.test(d))
    return { file, reader, entries, map, text, opf, opfPath, locked, title: pick('title')[0] ?? '', authors: pick('creator'), language: pick('language')[0] || 'en' }
}

function manifest(epub) {
    const doc = parseXML(epub.opf)
    const items = new Map()
    for (const i of Array.from(doc.getElementsByTagName('item'))) items.set(i.getAttribute('id'), {
        id: i.getAttribute('id'), href: resolvePath(i.getAttribute('href'), epub.opfPath)?.path, overlay: i.getAttribute('media-overlay') || null, type: i.getAttribute('media-type') })
    const spine = Array.from(doc.getElementsByTagName('itemref')).map(r => items.get(r.getAttribute('idref'))).filter(Boolean)
    return { items, spine }
}

async function wordCount(epub) {
    let n = 0
    for (const s of manifest(epub).spine) n += ((await epub.text(s.href) ?? '').replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length
    return n
}

// ---------------------------------------------------------------- pairing
const cacheFile = join(cfg.work, 'scan-cache-4.json')
async function scan() {
    mkdirSync(cfg.work, { recursive: true })
    const cache = readJson(cacheFile, {})
    for (const f of readdirSync(cfg.work)) if (/^scan-cache-\d+\.json$/.test(f) && f !== basename(cacheFile)) rmSync(join(cfg.work, f), { force: true }) // of earlier versions
    const remember = async (file, kind, fn) => {
        const s = statSync(file), key = `${kind}|${file}`, stamp = `${s.size}:${Math.round(s.mtimeMs)}`
        if (cache[key]?.stamp !== stamp) cache[key] = { stamp, since: Date.now(), value: await fn().catch(e => ({ error: String(e.message ?? e) })) }
        return cache[key].value
    }
    const describe = file => remember(file, 'epub', async () => {
        const e = await openEpub(file)
        try { return { title: e.title, authors: e.authors, locked: e.locked, readalong: e.opf.includes('media-overlay='), words: e.locked ? 0 : await wordCount(e) } }
        finally { await e.reader.close() }
    })
    const aside = f => (cfg.skip ?? []).find(w => basename(f).toLowerCase().includes(w.toLowerCase()))
    const loose = []
    for (const root of (cfg.ebooks ?? []).filter(existsSync)) for (const { dir, files } of folders(root)) for (const f of files) if (/\.epub$/i.test(f) && !aside(f)) loose.push(join(dir, f))
    const books = []
    for (const root of cfg.audiobooks) for (const { dir, files } of folders(root)) {
        const audio = files.filter(f => AUDIO.has(extname(f).toLowerCase())).map(f => join(dir, f))
        if (!audio.length) continue
        const facts = []
        for (const a of audio) facts.push(await remember(a, 'audio', async () => { const f = probe(a); return { seconds: +f.duration, tags: Object.fromEntries(Object.entries(f.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v])) } }))
        const tags = facts[0].tags ?? {}, rel = relative(root, dir).split(sep)
        const book = {
            root, dir, audio, seconds: facts.reduce((n, f) => n + (f.seconds || 0), 0), bytes: audio.reduce((n, a) => n + statSync(a).size, 0),
            title: clean(rel.at(-1) || tags.album || tags.title || ''), author: tags.album_artist || tags.artist || rel[0] || '',
            titles: [rel.at(-1), tags.album, tags.title].filter(Boolean).map(clean),
            series: tags.series, part: tags['series-part'], narrator: tags.composer, date: tags.releasetime ?? tags.date,
            since: Math.max(...audio.map(a => cache[`audio|${a}`].since)), // when these files were first seen like this
        }
        // an ebook in the same folder is the strongest hint; otherwise search the ebook folders
        const beside = files.filter(f => /\.epub$/i.test(f)).map(f => join(dir, f)), near = beside.filter(f => !aside(f))
        const options = []
        for (const f of near.length ? near : loose) { const e = await describe(f); if (!e.error && !e.readalong) options.push({ file: f, ...e, score: best(book, e) }) }
        options.sort((a, b) => b.score - a.score)
        const top = options[0]
        const clear = top && top.score >= (near.length ? 0.5 : 0.75)
        if (!clear && beside.length > near.length) book.state = `ebook set aside: its file name contains "${aside(beside[0])}"`
        else if (!clear) book.state = near.length && top ? 'check: ebook in this folder looks like another book' : 'needs ebook'
        else {
            book.epub = top.file; book.score = top.score; book.ebookTitle = top.title
            book.since = Math.max(book.since, cache[`epub|${top.file}`].since)
            const length = rateLength(top.words, book.seconds)
            book.wpm = length.wpm
            book.state = top.locked ? 'ebook is DRM-protected'
                : options[1] && options[1].score > top.score - 0.05 ? 'check: two ebooks fit equally well'
                : length.ok ? 'ready' : `check: ${length.why}`
        }
        const target = published(book)
        if (existsSync(target)) {
            const made = await remember(target, 'made', async () => { const e = await openEpub(target); try { return JSON.parse(await e.text(MAP)) } finally { await e.reader.close() } })
            const moved = Object.values(made.audio ?? {}).find(a => { const f = join(root, a.file); return !existsSync(f) || statSync(f).size !== a.bytes })
            if (!book.epub) book.state = moved ? 'needs ebook' : 'done'
            else if (book.state === 'ready' && !moved && made.made?.ebookSha256 === await remember(book.epub, 'sha256', () => hashFile(book.epub))) book.state = 'done'
        }
        if (book.state === 'ready') {
            adopt(book)
            const before = readJson(reportFile(book))
            if (before && before.verdict !== 'pass' && before.stamp === stampOf(book)) book.state = `held (${before.verdict}): ${before.problems?.[0] ?? `${Math.round(before.coverage * 100)}% matched`}`
        }
        books.push(book)
    }
    // two recordings with the same author and title would overwrite each other's read-along
    const taken = new Map()
    for (const b of books) { const t = published(b).toLowerCase(); if (taken.has(t)) for (const x of [b, taken.get(t)]) { if (x.epub && x.state !== 'done') x.state = 'check: two audiobooks have this author and title' } else taken.set(t, b) }
    writeJson(cacheFile, cache)
    return books
}
const stampOf = b => [b.epub, ...b.audio].map(f => { const s = statSync(f); return `${s.size}.${Math.round(s.mtimeMs)}` }).join(',')
const published = b => join(cfg.library, safe(b.author), safe(b.title), `${safe(b.title)}.epub`)

function publish(small, to) {
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(`${to}.partial`, readFileSync(small)) // Jellyfin only ever sees the finished file
    for (let i = 0; ; i++) try { return renameSync(`${to}.partial`, to) } catch (e) { if (i > 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500) } // someone is reading the old one
}

// ---------------------------------------------------------------- aligning
/**
 * Long text that nobody reads aloud, in the same file as the last chapter, makes Storyteller lose
 * the narration of the ending: it has to fit every sentence of the file into the audio that is
 * left. Project Gutenberg books carry several pages of licence there, so align a copy without it.
 */
async function prepare(book, work) {
    const epub = await openEpub(book.epub), changed = new Map()
    for (const { href } of manifest(epub).spine) {
        const html = await epub.text(href) ?? ''
        if (!/id\s*=\s*["']pg-(?:header|footer)["']/.test(html)) continue
        const kept = html.replace(/<(section|div)\b[^>]*\bid\s*=\s*["']pg-(?:header|footer)["'][^>]*>/g, m => `\u0000${m}`).split('\u0000').map((part, i) => i ? cutElement(part) : part).join('')
        // a page that held nothing but the licence has to stay a valid page
        changed.set(href, /<(p|h\d|img|div|section)\b/.test(kept.replace(/^[\s\S]*?<body[^>]*>/, '')) ? kept : kept.replace(/<\/body>/, '<p></p></body>'))
    }
    if (!changed.size) { await epub.reader.close(); return book.epub }
    const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false })
    await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    for (const e of epub.entries) if (e.filename !== 'mimetype')
        await zip.add(e.filename, changed.has(e.filename) ? new TextReader(changed.get(e.filename)) : new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())))
    const out = join(work, 'prepared.epub')
    writeFileSync(out, await zip.close())
    await epub.reader.close()
    return out
}
/** Drop the element that `html` starts with, minding nested elements of the same name. */
function cutElement(html) {
    const name = /^<(\w+)/.exec(html)[1]
    let depth = 0
    for (const m of html.matchAll(new RegExp(`<(/?)${name}\\b[^>]*?(/?)>`, 'g'))) {
        if (!m[2]) depth += m[1] ? -1 : 1
        if (depth === 0) return html.slice(m.index + m[0].length)
    }
    return html // never closed: leave the page alone
}

function run(cmd, args, log, env, minutes) {
    return new Promise((ok, no) => {
        const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env, windowsHide: true })
        try { setPriority(p.pid, constants.priority.PRIORITY_BELOW_NORMAL) } catch { }
        for (const s of [p.stdout, p.stderr]) s.on('data', d => appendFileSync(log, d))
        const late = setTimeout(() => { p.kill(); no(new Error(`Storyteller was stopped after ${minutes} minutes; see ${log}`)) }, minutes * 60000)
        p.on('error', e => { clearTimeout(late); no(e) })
        p.on('exit', c => clearTimeout(late) || c ? no(new Error(`Storyteller stopped with code ${c}; see ${log}`)) : ok())
    })
}
/** @param {{words?:boolean}} [o]  words: a second pass that also says when each word is spoken; what the first one heard is used again */
async function align(book, work, { words = false } = {}) {
    const out = join(work, words ? 'words.epub' : 'full.epub'), log = join(work, 'storyteller.log')
    appendFileSync(log, '')
    const temp = join(work, 'temp') // Storyteller leaves its temporary files behind: give it a place that goes with the book
    mkdirSync(temp, { recursive: true })
    const language = (await openEpub(book.epub)).language, epub = await prepare(book, work)
    await run(process.execPath, [cfg.stalign, '--ctc', '--audiobook', book.dir, '--epub', epub, '--output', out,
        '--emissions', join(work, 'emissions'), '--markedup', join(work, words ? 'words-markedup.epub' : 'markedup.epub'), ...words ? ['--granularity', 'word'] : [], '--language', language.length === 2 ? { en: 'en-US' }[language] ?? language : language,
        '--autoupgrade', '--gap-seconds', '4', '--no-progress', '--log-level', 'info', '--time'], log,
    { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, PATH: `${dirname(cfg.ffprobe)};${process.env.PATH}`, STORYTELLER_WHISPER_VARIANT: 'windows-x64-cpu' }, Math.max(30, Math.round(book.seconds / 3600 * 4)))
    return out
}

const hashFile = f => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no) })
async function hashEntry(entry) {
    const h = createHash('sha256')
    await entry.getData(new WritableStream({ write(chunk) { h.update(chunk) } }))
    return h.digest('hex')
}

function describeBook(opf, book) {
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
    let s = opf.replace(/(<dc:title\b[^>]*>)[\s\S]*?(<\/dc:title>)/, (_, a, b) => a + esc(book.title) + b)
    if (book.series && !/name\s*=\s*["']calibre:series["']/.test(s)) s = s.replace(/<\/((?:\w+:)?)metadata>/, (end, p) =>
        `<${p}meta name="calibre:series" content="${esc(book.series)}"/>${/^[\d.]+$/.test(book.part ?? '') ? `<${p}meta name="calibre:series_index" content="${book.part}"/>` : ''}${end}`)
    // converters write dates such as 0101-01-01; Jellyfin would show the year 100
    // (and it needs a full date: a bare year is ignored)
    const d = /^(\d{4})(-\d\d-\d\d)?/.exec(book.date ?? ''), stated = /<dc:date\b[^>]*>\s*(\d{4})(-\d\d-\d\d)?/.exec(s)
    if (d && (!stated?.[2] || +stated[1] < 1400)) { const day = d[1] + (d[2] ?? '-01-01'); s = stated ? s.replace(/(<dc:date\b[^>]*>)[^<]*/, (_, a) => a + day) : s.replace(/<\/(?:\w+:)?metadata>/, end => `<dc:date>${day}</dc:date>${end}`) }
    return s
}
/** Copy everything but the audio, and note which original file each narration track is. */
async function slim(full, book, out, facts) {
    const epub = await openEpub(full)
    const audio = {}, tracks = epub.entries.filter(e => AUDIO.has(extname(e.filename).toLowerCase()))
    for (const t of tracks) {
        const original = book.audio.find(a => basename(a) === basename(t.filename) && statSync(a).size === t.uncompressedSize)
        // the timings only fit the original if Storyteller embedded exactly that file
        if (!original || await hashFile(original) !== await hashEntry(t)) throw new Error(`embedded audio differs from the original: ${basename(t.filename)}`)
        audio[t.filename] = { file: relative(book.root, original).split(sep).join('/'), bytes: t.uncompressedSize }
    }
    if (!tracks.length) throw new Error('Storyteller produced no narration')
    const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false })
    await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    for (const e of epub.entries) {
        if (e.filename === 'mimetype' || e.filename === MAP || e.filename in audio) continue
        if (e.filename === epub.opfPath) {
            const kept = epub.opf.replace(/<item\b[^>]*?\/?>(?:\s*<\/item>)?/g, tag => {
                const href = /href\s*=\s*["']([^"']+)/.exec(tag)?.[1]
                return href && resolvePath(href.replace(/&amp;/g, '&'), epub.opfPath)?.path in audio ? '' : tag
            })
            await zip.add(e.filename, new TextReader(describeBook(kept, book)))
        } else await zip.add(e.filename, new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())))
    }
    await zip.add(MAP, new TextReader(JSON.stringify({ v: 1, audio, made: { ...facts, aligner: 'storyteller 0.2.16 ctc', at: new Date().toISOString() } }, null, 1)))
    writeFileSync(out, await zip.close())
    await epub.reader.close()
    return { audio, bytes: statSync(out).size }
}

// ---------------------------------------------------------------- where the chapters begin
/** The words of an element, whatever is nested in it. */
function textOf(html, id) {
    const open = new RegExp(`<(\\w+)\\b[^>]*\\sid\\s*=\\s*["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`).exec(html)
    if (!open) return ''
    let depth = 1, end = html.length
    const from = open.index + open[0].length
    for (const m of html.slice(from).matchAll(new RegExp(`<(/?)${open[1]}\\b[^>]*?(/?)>`, 'g'))) if (!m[2] && !(depth += m[1] ? -1 : 1)) { end = from + m.index; break }
    return html.slice(from, end).replace(/<[^>]+>/g, '').replace(/&#x([\da-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&#(\d+);/g, (_, x) => String.fromCodePoint(+x)).replace(/&\w+;/g, ' ').replace(/\s+/g, ' ').trim()
}
/** Speech recognition for some places of the recording (hear.py). */
function hear(windows, language) {
    return new Promise((ok, no) => {
        const p = spawn(cfg.hear, [join(here, 'hear.py')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } })
        try { setPriority(p.pid, constants.priority.PRIORITY_BELOW_NORMAL) } catch { }
        let out = '', err = ''
        p.stdout.setEncoding('utf8').on('data', d => out += d); p.stderr.setEncoding('utf8').on('data', d => err = (err + d).slice(-2000))
        const late = setTimeout(() => { p.kill(); no(new Error('speech recognition took too long')) }, 90 * 60000)
        p.on('error', e => { clearTimeout(late); no(e) })
        p.on('exit', c => { clearTimeout(late); try { c ? no(new Error(`speech recognition stopped with code ${c}: ${err.trim().split('\n').at(-1)}`)) : ok(JSON.parse(out)) } catch (e) { no(e) } })
        p.stdin.on('error', () => { }).end(JSON.stringify({ ffmpeg: join(dirname(cfg.ffprobe), basename(cfg.ffprobe).replace('ffprobe', 'ffmpeg')), language: language.slice(0, 2).toLowerCase(), windows }))
    })
}
/**
 * Corrects the times around the beginning of the book and of every chapter (see starts.js) and writes the result to `out`.
 * @returns what was done, or null when nothing could be checked
 */
async function refineStarts(file, roots, out) {
    if (!cfg.hear || !existsSync(cfg.hear)) return null
    const epub = await openEpub(file), map = JSON.parse(await epub.text(MAP) ?? '{}'), { items, spine } = manifest(epub), chapters = []
    const plain = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    for (const s of spine) {
        const href = s.overlay && items.get(s.overlay)?.href, smil = href && await epub.text(href)
        if (!smil) continue
        const html = await epub.text(s.href) ?? '', found = [...smil.matchAll(/<par\b([^>]*)>([\s\S]*?)<\/par>/g)]
        // only the plain form the aligner writes: one entry after the other
        const between = found.slice(1).some((m, i) => smil.slice(found[i].index + found[i][0].length, m.index).trim())
        const pars = found.map(m => { const a = (s, k) => new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`).exec(s)?.[1], text = a(m[2].match(/<text\b[^>]*>/)?.[0] ?? '', 'src'), sound = m[2].match(/<audio\b[^>]*>/)?.[0] ?? '', id = plain(text ?? '').split('#')[1]
            return { id: a(m[1], 'id'), state: /storyteller:([\w-]+)/.exec(a(m[1], 'epub:type') ?? '')?.[1] ?? '', src: text, audio: a(sound, 'src'), b: parseFloat(a(sound, 'clipBegin')), e: parseFloat(a(sound, 'clipEnd')), text: id ? textOf(html, decodeURIComponent(id)) : '' } })
        if (between || !pars.length || pars.some(p => !p.id || !p.audio || !p.state || !(p.e >= p.b))) { await epub.reader.close(); return { checked: 0, why: `${basename(href)} has a form this step does not know` } }
        chapters.push({ href, smil, start: found[0].index, end: found.at(-1).index + found.at(-1)[0].length, pars })
    }
    const original = src => { const f = map.audio?.[resolvePath(plain(src), 'x/y')?.path ?? '']?.file ?? map.audio?.[Object.keys(map.audio).find(k => basename(k) === basename(decodeURIComponent(plain(src)))) ?? '']?.file; return f && roots.map(r => join(r, f)).find(existsSync) }
    const ahead = k => { const now = chapters[k].pars, old = chapters[k - 1]?.pars; return [old && old.at(-1).audio === now[0].audio ? old : [], now] }
    const jobs = chapters.map((c, k) => ({ k, place: placeOf(...ahead(k)), sound: original(c.pars[0].audio) })).filter(j => j.place && j.sound)
    if (flag('verbose')) console.log(`      ${jobs.length} places, ${Math.round(jobs.reduce((n, j) => n + j.place.to - j.place.from, 0) / 60)} minutes of sound; the longest: ${Math.round(Math.max(...jobs.map(j => j.place.to - j.place.from)))} s`)
    const heard = jobs.length ? await hear(jobs.map(j => ({ file: j.sound, from: Math.max(0, j.place.from - 0.2), to: j.place.to + 0.3 })), epub.language) : []
    let corrected = 0, longest = 0, opening = 0, unheard = 0
    for (const [n, { k, place }] of jobs.entries()) {
        const [old, now] = ahead(k), again = placeOf(old, now) // the end of a short chapter may just have changed
        if (!again || again.from < place.from - 0.3 || again.to > place.to + 0.3) { unheard++; continue }
        const was = again.head[0].b, r = settle(again, heard[n])
        if (!r) { unheard++; continue }
        const like = (list, l) => ({ ...list.find(p => p.id === l.id || p.src && l.id.startsWith(`${p.id}-`)), ...l })
        if (old.length) old.splice(old.findIndex(p => p.id === again.tail[0].id), Infinity, ...r.before.map(l => like(again.tail, l)))
        now.splice(0, now.findIndex(p => p.id === again.head.at(-1).id) + 1, ...r.after.map(l => like(again.head, l)))
        const by = Math.abs(r.first - was)
        if (k === 0) opening = r.first
        if (by > 0.75) { corrected++; longest = Math.max(longest, by) }
    }
    const made = { checked: jobs.length - unheard, unheard, corrected, longest: +longest.toFixed(1), opening: +opening.toFixed(1), at: new Date().toISOString() }
    const par = p => `<par id="${p.id}" epub:type="storyteller:${p.state}"><text src="${p.src}"/><audio src="${p.audio}" clipBegin="${p.b.toFixed(3)}s" clipEnd="${p.e.toFixed(3)}s"/></par>`
    const changed = new Map(chapters.map(c => [c.href, c.smil.slice(0, c.start) + c.pars.map(par).join('') + c.smil.slice(c.end)]))
    changed.set(MAP, JSON.stringify({ ...map, made: { ...map.made, starts: made } }, null, 1))
    const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false })
    await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    for (const e of epub.entries) if (e.filename !== 'mimetype') await zip.add(e.filename, changed.has(e.filename) ? new TextReader(changed.get(e.filename)) : new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())))
    const bytes = await zip.close()
    await epub.reader.close()
    writeFileSync(out, bytes)
    return made
}
const sayStarts = s => !s ? 'chapter starts not checked: no speech recognition' : s.why ? `chapter starts not checked: ${s.why}` : `${s.checked} chapter starts checked, ${s.corrected} corrected (by up to ${s.longest} s), text begins at ${s.opening} s${s.unheard ? `; ${s.unheard} not understood and left as they were` : ''}`

// ---------------------------------------------------------------- the single words
/**
 * Puts the time of every word next to the text of a finished read-along (see words.js).
 * @param {string} file    the read-along
 * @param {string} marked  what the second pass made of the same ebook
 */
async function addWords(file, marked, out) {
    const epub = await openEpub(file), other = await openEpub(marked), { items, spine } = manifest(epub), files = new Map()
    let of = 0, with_ = 0, words = 0, apart = 0
    for (const s of spine) {
        const href = s.overlay && items.get(s.overlay)?.href, smil = href && await epub.text(href)
        const heard = href && await other.text(href), page = smil && await epub.text(s.href), same = page && await other.text(s.href)
        if (!heard || !same) continue
        const seen = new Map()
        for (const m of smil.matchAll(/<par\b([^>]*)>([\s\S]*?)<\/par>/g)) {
            const a = k => new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`).exec(m[2])?.[1], text = /<text\b[^>]*\ssrc\s*=\s*"([^"]*)"/.exec(m[2])?.[1], audio = /<audio\b[^>]*\ssrc\s*=\s*"([^"]*)"/.exec(m[2])?.[1]
            const id = text?.includes('#') && decodeURIComponent(text.replace(/&amp;/g, '&').split('#')[1])
            if (!id || !audio || /audio-only|dropped/.test(m[1])) continue
            if (seen.has(id)) { seen.set(id, null); continue } // in two pieces: its words cannot be told apart
            seen.set(id, { id, audio: audio.replace(/&amp;/g, '&'), begin: parseFloat(a('clipBegin')), end: parseFloat(a('clipEnd')) })
        }
        const r = chapterWords({ marked: parsePage(same), markedSmil: heard, page: parsePage(page), sentences: [...seen.values()].filter(Boolean) })
        of += seen.size
        if (!r.sentences.size) continue
        with_ += r.sentences.size
        for (const x of r.sentences.values()) words += x.words.length
        apart += r.apart * r.sentences.size
        files.set(wordsPath(s.href), packWords(r.sentences))
    }
    const made = { sentences: with_, of, words, apart: with_ ? +(apart / with_).toFixed(2) : 0, at: new Date().toISOString() }
    if (files.size) {
        const map = JSON.parse(await epub.text(MAP) ?? '{}')
        files.set(MAP, JSON.stringify({ ...map, made: { ...map.made, words: made } }, null, 1))
        await rewrite(epub, files, out, name => name.startsWith('META-INF/words/'))
    } else await epub.reader.close()
    await other.reader.close()
    return files.size ? made : null
}
/** The same book with some files more, or other ones. */
async function rewrite(epub, files, out, drop = () => false) {
    const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false })
    await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    for (const e of epub.entries) if (e.filename !== 'mimetype' && !files.has(e.filename) && !(e.filename === MAP_WAS && files.has(MAP)) && !drop(e.filename)) await zip.add(e.filename, new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())))
    for (const [name, text] of files) await zip.add(name, new TextReader(text))
    const bytes = await zip.close()
    await epub.reader.close() // it may be the same file
    writeFileSync(out, bytes)
}
const sayWords = w => !w ? 'no times for single words' : w.why ? `no times for single words: ${w.why}` : `${w.words} words timed in ${w.sentences} of ${w.of} narrated sentences (${(w.sentences / w.of * 100).toFixed(1)}%)`

// ---------------------------------------------------------------- the people
const BLOCKS = /^(?:p|div|h\d|li|br|blockquote|td|section)$/i
function plainText(doc) {
    const out = [], walk = n => { for (let c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 || c.nodeType === 4) out.push(c.data); else if (c.nodeType === 1 && !/^(?:script|style|head)$/i.test(c.localName)) { walk(c); if (BLOCKS.test(c.localName)) out.push('\n') } }
    walk(doc.documentElement)
    return out.join('').replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
}
/**
 * Lets the language model read the book and puts its list of people into it (see who.js). That takes a while, so what
 * is done is kept in `diary` and a run that was cut off goes on where it stopped.
 */
async function addWho(file, out, diary, say = () => { }) {
    if (!cfg.ai?.model) return null
    const epub = await openEpub(file), { spine } = manifest(epub), chapters = spine.map(s => s.href), voiced = spine.some(s => s.overlay), t0 = Date.now()
    const kept = readJson(diary), state = kept?.model === cfg.ai.model && JSON.stringify(kept.chapters) === JSON.stringify(chapters) ? kept : { model: cfg.ai.model, chapters, next: 0, read: 0, people: [] }
    const ai = askModel(cfg.ai)
    try {
        for (let i = state.next; i < spine.length; i++) {
            const text = voiced && !spine[i].overlay ? '' : plainText(parsePage(await epub.text(spine[i].href) ?? ''))
            if (text.length >= 1200) {
                for (const part of pieces(text)) {
                    const close = [...state.people].sort((a, b) => b.notes.at(-1)[0] - a.notes.at(-1)[0] || b.notes.length - a.notes.length).slice(0, 60)
                    const found = await ai.chapter(part, close.map(p => p.name + (p.also.length ? ` (also ${namesOf(p).slice(1).join(', ')})` : ''))).catch(e => { if (/JSON/.test(e.message)) return { people: [] }; throw e }) // cut off in the middle of its answer
                    addChapter(state.people, found.people, i, part)
                }
                state.read++
            }
            state.next = i + 1
            writeJson(diary, state)
            say(i, state)
        }
    } finally { await ai.done() }
    const made = { people: state.people.length, chapters: state.read, model: cfg.ai.model, at: new Date().toISOString(), minutes: Math.round((Date.now() - t0) / 60000) }
    const map = JSON.parse(await epub.text(MAP) ?? '{}')
    await rewrite(epub, new Map([[MAP, JSON.stringify({ ...map, made: { ...map.made, who: made } }, null, 1)], [WHO, JSON.stringify({ v: 1, model: cfg.ai.model, chapters, people: state.people })]]), out)
    rmSync(diary, { force: true })
    return made
}
const sayWho = w => !w ? 'no list of people: no language model is set up' : w.why ? `no list of people: ${w.why}` : `${w.people} people in ${w.chapters} chapters, by ${w.model} in ${w.minutes} min`

// ---------------------------------------------------------------- verifying
export async function verify(file, { audioSeconds } = {}) {
    const epub = await openEpub(file), problems = []
    const { items, spine } = manifest(epub)
    const sections = spine.map(s => ({ id: s.href, mediaOverlay: s.overlay ? { href: items.get(s.overlay)?.href } : null }))
    const tl = await buildTimeline({ sections, loadText: epub.text, parseXML })
    if (tl.isEmpty) return { verdict: 'fail', problems: ['no narration timings'], coverage: 0 }
    const states = {}, ids = new Set(), spans = [], words = new Map()
    for (const s of sections) {
        const html = await epub.text(s.id) ?? ''
        for (const m of html.matchAll(/\sid\s*=\s*["']([^"']+)["']/g)) ids.add(`${s.id}#${m[1]}`)
        for (const m of html.matchAll(/<span\b[^>]*storyteller:sentence-span[^>]*>/g)) {
            const id = /\sid\s*=\s*["']([^"']+)/.exec(m[0])?.[1]
            if (!id) continue
            spans.push(`${s.id}#${id}`)
            words.set(`${s.id}#${id}`, html.slice(m.index + m[0].length, m.index + m[0].length + 300).split('</span>')[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 70))
        }
    }
    const matched = new Set(), dangling = []
    for (const e of tl.entries) {
        const key = `${e.textPath}#${e.fragment}`, state = /storyteller:(\w[\w-]*)/.exec(e.type)?.[1] ?? 'none'
        states[state] = (states[state] ?? 0) + 1
        if (state === 'matched') matched.add(key)
        if (!ids.has(key) && !e.lead) dangling.push(key)
    }
    // front and back matter is usually not read aloud, so judge from the first to the last matched sentence
    const first = spans.findIndex(k => matched.has(k)), last = spans.findLastIndex(k => matched.has(k))
    const body = first < 0 ? [] : spans.slice(first, last + 1)
    const coverage = body.length ? body.filter(k => matched.has(k)).length / body.length : 0
    let longest = 0, run = 0, gapEnd = -1
    body.forEach((k, i) => { run = matched.has(k) ? 0 : run + 1; if (run > longest) { longest = run; gapEnd = i } })
    const gap = longest > 10 ? { from: words.get(body[gapEnd - longest + 1]), to: words.get(body[gapEnd]), after: `${Math.round((gapEnd - longest + 1) / body.length * 100)}% of the text` } : null
    let backwards = 0
    for (let i = 1; i < tl.entries.length; i++) if (tl.entries[i].track === tl.entries[i - 1].track && tl.entries[i].begin < tl.entries[i - 1].begin - 0.01) backwards++
    const heard = tl.entries.filter(e => /matched/.test(e.type) && !/unmatched/.test(e.type)).reduce((n, e) => n + e.end - e.begin, 0)
    const total = audioSeconds ?? tl.duration
    if (dangling.length) problems.push(`${dangling.length} timings point at text that is not there`)
    if (backwards) problems.push(`${backwards} timings run backwards`)
    if (tl.warnings.length) problems.push(...tl.warnings.slice(0, 3))
    if (audioSeconds && tl.duration > audioSeconds + 2) problems.push('timings run past the end of the audio')
    if (longest > 40) problems.push(`${longest} sentences in a row are not narrated, at ${gap.after}: "${gap.from}" … "${gap.to}"`)
    if (heard / total < 0.75) problems.push(`only ${Math.round(heard / total * 100)}% of the audio is tied to text`)
    await epub.reader.close()
    const verdict = coverage < REVIEW || dangling.length || backwards ? 'fail' : coverage < PASS || problems.length ? 'review' : 'pass'
    return { verdict, coverage: +coverage.toFixed(4), sentences: body.length, longestGap: longest, gap, audioTied: +(heard / total).toFixed(4), states, tracks: tl.tracks.length, problems }
}

// ---------------------------------------------------------------- commands
/**
 * One run at a time. A run that was cut off leaves its lock behind, and Windows soon gives its process number to
 * another program: the number alone would then block every later run. So a living run also touches the file.
 */
function takeLock() {
    const lock = join(cfg.work, 'running.lock')
    mkdirSync(cfg.work, { recursive: true })
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }) } catch {
        try {
            if (Date.now() - statSync(lock).mtimeMs < 10 * 60000) { process.kill(+readFileSync(lock, 'utf8'), 0); return null }
        } catch { }
        writeFileSync(lock, String(process.pid)) // left behind by a crash
    }
    setInterval(() => { try { const now = new Date(); utimesSync(lock, now, now) } catch { } }, 60000).unref()
    return lock
}
/** Someone is watching a converted stream, or another program has the memory: let them go first. */
function cardBusy() {
    try {
        const [free, streams] = execFileSync('nvidia-smi', ['--query-gpu=memory.free,encoder.stats.sessionCount', '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true }).split(',').map(Number)
        return streams > 0 && cfg.waitForStreams !== false ? 'the graphics card is converting a video stream' : free < (cfg.freeCardMB ?? 4200) ? `only ${free} MB of graphics memory is free` : null
    } catch { return null }
}
function writeStatus(books, now = {}) {
    const report = b => { adopt(b); return readJson(reportFile(b)) }
    const list = books.map(b => { const r = b.state === 'done' || b.state.startsWith('held') ? report(b) : null
        return { title: b.title, author: b.author, series: b.series, part: b.part, hours: +(b.seconds / 3600).toFixed(1), state: b.state, matched: r?.coverage, made: r?.at } })
    const out = join(cfg.work, 'status.json')
    writeJson(out, { at: new Date().toISOString(), making: now.making ?? null, waiting: now.waiting ?? null, books: list })
}
/** Align, slim, check and publish one book. Returns pass, review, fail or error. */
async function makeOne(b) {
    const work = workFolder(b), t0 = Date.now()
    const tidy = () => { for (const big of ['full.epub', 'words.epub', 'words-markedup.epub', 'emissions', 'prepared.epub', 'temp']) if (!flag('keep')) rmSync(join(work, big), { recursive: true, force: true }) }
    rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
    try {
        const full = await align(b, work)
        const small = join(work, 'slim.epub')
        const s = await slim(full, b, small, { ebook: basename(b.epub), ebookSha256: await hashFile(b.epub) })
        const starts = await refineStarts(small, [b.root], small).catch(e => ({ checked: 0, why: String(e.message) })) // without it the book is as good as before
        rmSync(full, { force: true }) // it holds the whole narration, and the next one does too
        const words = await align(b, work, { words: true }).then(marked => addWords(small, marked, small)).catch(e => ({ why: String(e.message) })) // the same
        const who = await addWho(small, small, join(work, 'who.json')).catch(e => ({ why: String(e.message) })) // the same
        const v = await verify(small, { audioSeconds: b.seconds })
        const report = { starts, words, who, title: b.title, author: b.author, hours: +(b.seconds / 3600).toFixed(2), minutes: +((Date.now() - t0) / 60000).toFixed(1), epubMB: +(s.bytes / 1e6).toFixed(1), audioMB: +(b.bytes / 1e6).toFixed(0), ...v }
        note(b, report)
        if (v.verdict === 'pass') {
            publish(small, published(b))
        }
        console.log(`${v.verdict.toUpperCase()}  ${b.title}: ${(v.coverage * 100).toFixed(1)}% of ${v.sentences} sentences matched, ${report.minutes} min for ${hours(b.seconds)}, ${report.epubMB} MB instead of ${report.audioMB} MB${v.problems.length ? `\n      ${v.problems.join('\n      ')}` : ''}\n      ${sayStarts(starts)}\n      ${sayWords(words)}\n      ${sayWho(who)}${v.verdict === 'pass' ? '' : `\n      not published; kept in ${work}`}`)
        if (v.verdict === 'pass' && !flag('keep')) rmSync(work, { recursive: true, force: true })
        else tidy()
        return v.verdict
    } catch (e) { try { tidy() } catch { } note(b, { title: b.title, author: b.author, verdict: 'error', problems: [String(e.message)] }); console.log(`ERROR ${b.title}: ${e.message}`); return 'error' }
}
function note(book, report) {
    mkdirSync(join(cfg.work, 'reports'), { recursive: true })
    writeJson(reportFile(book), { ...report, at: new Date().toISOString(), stamp: stampOf(book) }, 1)
}
const hours = s => `${(s / 3600).toFixed(1)} h`
if (command === 'scan') {
    const books = await scan(), groups = Object.groupBy(books, b => b.state.split(':')[0])
    console.log(`${books.length} audiobooks, ${hours(books.reduce((n, b) => n + b.seconds, 0))}`)
    for (const [state, list] of Object.entries(groups)) console.log(`  ${String(list.length).padStart(4)}  ${state}`)
    for (const b of books) if (b.state !== 'needs ebook' && !flag('quiet')) console.log(`- ${b.title} (${hours(b.seconds)}): ${b.state}${b.wpm ? `, ${b.wpm} words/min, match ${b.score.toFixed(2)}` : ''}`)
    writeJson(join(cfg.work, 'scan.json'), books, 1)
    const lock = takeLock()
    if (lock) { writeStatus(books); rmSync(lock, { force: true }) } // otherwise the running job keeps it up to date
} else if (command === 'verify') {
    const r = await verify(rest[0])
    console.log(JSON.stringify(r, null, 1))
    process.exit(r.verdict === 'fail' ? 1 : 0)
} else if (command === 'accept') {
    const only = arg('only', '').toLowerCase()
    if (!only) throw new Error('say which book with --only <text>')
    for (const b of (await scan()).filter(b => b.epub && b.title.toLowerCase().includes(only))) {
        const small = join(workFolder(b), 'slim.epub'), to = published(b)
        if (!existsSync(small)) { console.log(`${b.title}: nothing is waiting for review`); continue }
        if ((await verify(small, { audioSeconds: b.seconds })).verdict === 'fail') { console.log(`${b.title}: the timings are wrong, not published`); continue }
        publish(small, to)
        rmSync(workFolder(b), { recursive: true, force: true })
        console.log(`published ${to}`)
    }
} else if (command === 'make') {
    const only = arg('only', '').toLowerCase()
    if (!only && !flag('all')) throw new Error('say which book with --only <text>, or --all')
    const lock = takeLock()
    if (!lock) throw new Error('another run is still busy')
    let bad = 0
    try {
        const queue = (await scan()).filter(b => (b.state === 'ready' || only && b.state.startsWith('held')) && b.title.toLowerCase().includes(only)).slice(0, +arg('limit', 1000))
        console.log(queue.length ? `${queue.length} to make` : 'nothing to do')
        for (const b of queue) if (await makeOne(b) !== 'pass') bad++
        writeStatus(await scan())
    } finally { rmSync(lock, { force: true }) }
    process.exit(bad ? 1 : 0)
} else if (command === 'auto') {
    const lock = takeLock()
    if (!lock) process.exit(0) // the previous run is still working
    try {
        let books = await scan(), waiting = null, tried = new Set()
        for (let n = +arg('limit', 6); n > 0; n--) {
            // files that arrived in the last two minutes may still be copying
            const b = books.find(b => b.state === 'ready' && !tried.has(b.dir) && Date.now() - b.since > (cfg.settleSeconds ?? 120) * 1000)
            if (!b) break
            waiting = cardBusy()
            if (waiting) break
            tried.add(b.dir)
            writeStatus(books, { making: { title: b.title, author: b.author, hours: +(b.seconds / 3600).toFixed(1), since: new Date().toISOString() } })
            await makeOne(b)
            books = await scan()
        }
        writeStatus(books, { waiting })
    } finally { rmSync(lock, { force: true }) }
} else if (command === 'starts') {
    const only = arg('only', '').toLowerCase(), to = arg('to')
    if (!only && !flag('all')) throw new Error('say which book with --only <text>, or --all')
    if (!cfg.hear || !existsSync(cfg.hear)) throw new Error('this needs speech recognition: "hear" in config.json names the python.exe that has faster-whisper')
    const lock = takeLock()
    if (!lock) throw new Error('another run is still busy')
    let bad = 0
    try {
        for (const b of (await scan()).filter(b => b.state === 'done' && b.title.toLowerCase().includes(only))) {
            const file = published(b), aside = join(cfg.work, 'before-starts', `${nameOf(b)}.epub`), small = to ? join(to, `${safe(b.title)}.epub`) : join(cfg.work, 'starts.epub'), t0 = Date.now()
            const e = await openEpub(file), had = JSON.parse(await e.text(MAP)).made?.starts
            await e.reader.close()
            if (had && !flag('again')) { console.log(`${b.title}: done before`); continue }
            mkdirSync(dirname(small), { recursive: true }); mkdirSync(dirname(aside), { recursive: true })
            const s = await refineStarts(file, [b.root], small).catch(x => ({ checked: 0, why: String(x.message) }))
            console.log(`${b.title}: ${sayStarts(s)} (${Math.round((Date.now() - t0) / 1000)} s)`)
            if (!s?.checked) { bad++; continue }
            const was = await verify(file, { audioSeconds: b.seconds }), now = await verify(small, { audioSeconds: b.seconds })
            if (now.verdict === 'fail' || now.coverage < was.coverage - 0.002 || now.sentences < was.sentences) { bad++; console.log(`      not published: ${JSON.stringify(now.problems)}, ${now.coverage} instead of ${was.coverage}`); continue }
            console.log(`      ${(now.coverage * 100).toFixed(2)}% of the sentences matched, ${(was.coverage * 100).toFixed(2)}% before`)
            if (to) continue
            if (!existsSync(aside)) writeFileSync(aside, readFileSync(file)) // the book as it was
            publish(small, file); rmSync(small)
        }
    } finally { rmSync(lock, { force: true }) }
    process.exit(bad ? 1 : 0)
} else if (command === 'words') {
    const only = arg('only', '').toLowerCase(), to = arg('to')
    if (!only && !flag('all')) throw new Error('say which book with --only <text>, or --all')
    const lock = takeLock()
    if (!lock) throw new Error('another run is still busy')
    let bad = 0
    try {
        for (const b of (await scan()).filter(b => b.state === 'done' && b.epub && b.title.toLowerCase().includes(only)).sort((a, b) => a.seconds - b.seconds)) {
            const file = published(b), aside = join(cfg.work, 'before-words', `${nameOf(b)}.epub`), work = join(cfg.work, `words - ${nameOf(b)}`), small = to ? join(to, `${safe(b.title)}.epub`) : join(work, 'slim.epub'), t0 = Date.now()
            const e = await openEpub(file), had = JSON.parse(await e.text(MAP)).made?.words
            await e.reader.close()
            if ((had || to && existsSync(small)) && !flag('again')) { console.log(`${b.title}: done before`); continue }
            mkdirSync(dirname(small), { recursive: true }); mkdirSync(dirname(aside), { recursive: true }); mkdirSync(work, { recursive: true })
            try {
                const w = await addWords(file, await align(b, work, { words: true }), small)
                if (!w) { bad++; console.log(`${b.title}: ${sayWords(w)}`); continue }
                console.log(`${b.title}: ${sayWords(w)}, a guess would be ${w?.apart} s off, ${(statSync(small).size / 1e6).toFixed(1)} MB instead of ${(statSync(file).size / 1e6).toFixed(1)} MB (${Math.round((Date.now() - t0) / 60000)} min for ${hours(b.seconds)})`)
                const was = await verify(file, { audioSeconds: b.seconds }), now = await verify(small, { audioSeconds: b.seconds })
                if (JSON.stringify(was) !== JSON.stringify(now)) { bad++; console.log('      not published: the book itself changed'); continue }
                if (to) continue
                if (!existsSync(aside)) writeFileSync(aside, readFileSync(file)) // the book as it was
                publish(small, file)
            } catch (x) { bad++; console.log(`${b.title}: ${x.message}`) } finally { if (!flag('keep')) rmSync(work, { recursive: true, force: true }) }
        }
    } finally { rmSync(lock, { force: true }) }
    process.exit(bad ? 1 : 0)
} else if (command === 'who') {
    const only = arg('only', '').toLowerCase(), from = arg('from'), to = arg('to')
    if (!only && !flag('all')) throw new Error('say which book with --only <text>, or --all')
    if (!cfg.ai?.model) throw new Error('this needs a language model: "ai": { "url", "model" } in config.json')
    const lock = takeLock()
    if (!lock) throw new Error('another run is still busy')
    let bad = 0
    try {
        for (const b of (await scan()).filter(b => b.state === 'done' && b.epub && b.title.toLowerCase().includes(only)).sort((a, b) => a.seconds - b.seconds)) {
            const file = from ? join(from, `${safe(b.title)}.epub`) : published(b), aside = join(cfg.work, 'before-words', `${nameOf(b)}.epub`), small = to ? join(to, `${safe(b.title)}.epub`) : join(cfg.work, 'who.epub'), diary = join(cfg.work, `who - ${nameOf(b)}.json`)
            if (!existsSync(file)) { console.log(`${b.title}: not in that folder`); continue }
            const e = await openEpub(file), had = JSON.parse(await e.text(MAP) ?? '{}').made?.who
            await e.reader.close()
            if ((had || to && existsSync(small)) && !flag('again')) { console.log(`${b.title}: done before`); continue }
            mkdirSync(dirname(small), { recursive: true }); mkdirSync(dirname(aside), { recursive: true })
            try {
                const w = await addWho(file, small, diary, (i, s) => { if (flag('verbose')) console.log(`      ${b.title}: ${s.read} chapters read, ${s.people.length} people`) })
                console.log(`${b.title}: ${sayWho(w)}`)
                if (to || !w) continue
                if (!existsSync(aside)) writeFileSync(aside, readFileSync(file))
                publish(small, file); rmSync(small)
            } catch (x) { bad++; console.log(`${b.title}: ${x.message}`) }
        }
    } finally { rmSync(lock, { force: true }) }
    process.exit(bad ? 1 : 0)
} else if (command === 'publish') {
    const only = arg('only', '').toLowerCase(), from = arg('from')
    if (!from) throw new Error('say where the books are with --from <folder>')
    const lock = takeLock()
    if (!lock) throw new Error('another run is still busy')
    let bad = 0
    try {
        for (const b of (await scan()).filter(b => b.state === 'done' && b.title.toLowerCase().includes(only))) {
            const small = join(from, `${safe(b.title)}.epub`), file = published(b), aside = join(cfg.work, 'before-words', `${nameOf(b)}.epub`)
            if (!existsSync(small)) continue
            // everything but what was added has to be the book that is there now
            const [x, y] = [await openEpub(small), await openEpub(file)], added = n => n === MAP || n === MAP_WAS || n === WHO || n.startsWith('META-INF/words/')
            const sum = async z => { const h = createHash('sha256'); for (const e of [...z.entries].sort((a, b) => a.filename < b.filename ? -1 : 1)) if (!added(e.filename)) h.update(`${e.filename} ${await hashEntry(e)}\n`); await z.reader.close(); return h.digest('hex') }
            const [a, c] = [await sum(x), await sum(y)]
            if (a !== c || (await verify(small, { audioSeconds: b.seconds })).verdict === 'fail') { bad++; console.log(`${b.title}: not published, it is not the book that is in the library`); continue }
            mkdirSync(dirname(aside), { recursive: true })
            if (!existsSync(aside)) writeFileSync(aside, readFileSync(file)) // the book as it was
            publish(small, file)
            console.log(`${b.title}: published`)
        }
    } finally { rmSync(lock, { force: true }) }
    process.exit(bad ? 1 : 0)
} else if (command === 'add-words') { // for tests: <read-along.epub> <result of a word pass over the same ebook> <out.epub>
    console.log(sayWords(await addWords(...rest)))
} else if (command === 'relabel') {
    for (const b of (await scan()).filter(b => b.state === 'done' && b.epub)) {
        const to = published(b), epub = await openEpub(to), opf = describeBook(epub.opf, b)
        if (opf !== epub.opf) {
            const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false })
            await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
            for (const e of epub.entries) if (e.filename !== 'mimetype') await zip.add(e.filename, e.filename === epub.opfPath ? new TextReader(opf) : new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())))
            const small = join(cfg.work, 'relabel.epub')
            writeFileSync(small, await zip.close()); await epub.reader.close()
            publish(small, to); rmSync(small)
            console.log(`relabelled ${b.title}`)
        } else await epub.reader.close()
    }
} else console.log('commands: scan | make | auto | accept | starts | words | who | publish | relabel | verify')
