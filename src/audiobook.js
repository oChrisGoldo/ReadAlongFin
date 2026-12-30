// An audiobook without a text, as a book the reader can open: made up here from what Jellyfin knows about the
// file, never stored. One page per chapter and one "sentence" for every five minutes, so that chapters, the
// sleep timer, going back after a pause, parts for slow lines and bookmarks work as in every other book.

const PIECE = 300        // seconds: where a very long chapter may be cut for a slow line
const SHORT = 1          // a chapter this short is a slip of the software that wrote it
const NO_CHAPTERS = 1800 // a long file without chapters gets a stop every half hour, or it could not be navigated

const xml = s => String(s ?? '').replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd]/g, '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c])
/** Folder names carry "[B0…]" for the audio store. */
export const bookName = s => String(s ?? '').replace(/\s*\[[^\]]*\]\s*/g, ' ').trim()

const WORD = '(?:chapters?|parts?|pt|tracks?|discs?|disks?|cd|sections?|books?|episodes?)'
/**
 * Chapter names as people write them. Many files carry the name of the book in front of every number
 * ("Orson Scott Card - Earthfall - 07 of 35"), the length behind it ("Chapter 003 - 01:03:30"), or the same
 * name everywhere. What does not look like that stays as it is.
 */
export function tidyNames(titles) {
    let t = titles.map(s => s.replace(/\s*[-–]\s*\d{1,2}:\d\d:\d\d$/, '').replace(/_ /g, ': ').trim())
    // "02 - Dedication", "03  Chapter One": the numbers of the files the book was made from
    const filed = /^0*(\d{1,3})(?:\s+[-–]\s+|\s{2,})(?=\S)/
    const unfile = l => l.filter((s, i) => Math.abs((filed.exec(s)?.[1] ?? -9) - i) <= 1).length > l.length * 0.8 ? l.map(s => s.replace(filed, '')) : l
    t = unfile(t)
    // one name for (nearly) everything says nothing
    const often = t.length > 2 && [...new Set(t)].find(n => t.filter(s => s === n).length > (/\d$/.test(n) ? t.length - 1 : t.length / 2))
    if (often) return t.map((s, i) => s === often ? `Part ${i + 1}` : s)
    // the first and the last are often something else: credits, an afterword
    const core = t.length > 4 ? t.slice(1, -1) : t
    if (core.length > 1) {
        let p = core[0]
        for (const s of core) while (!s.startsWith(p)) p = p.slice(0, -1)
        p = p.replace(/[\p{L}\p{N}]*$/u, m => new RegExp(`${WORD}\\d*$`, 'i').test(m) ? m : '') // not in the middle of a word or number
        p = p.replace(new RegExp(`${WORD}[\\W_]*\\d*$`, 'i'), '')
        const rest = core.map(s => s.slice(p.length)), numbered = rest.filter(s => new RegExp(`^[\\W_]*(?:\\d|${WORD}\\b|${WORD}[\\W_]*\\d)`, 'i').test(s)).length
        if (p.length > 4 && numbered >= core.length * 0.8 && new Set(rest).size === new Set(core).size) {
            let end = rest[0]
            for (const s of rest) while (!s.endsWith(end)) end = end.slice(1)
            end = end.replace(/^[\p{L}\p{N}]+/u, '')
            t = unfile(t.map(s => s.startsWith(p) ? (s.slice(p.length, end && s.endsWith(end) ? -end.length : undefined).replace(/^[\s_:;,.-]+|[\s_:;,-]+$/g, '') || s) : s))
        }
    }
    const out = t.map(s => {
        const n = new RegExp(`^\\W*${WORD}?(\\d{1,4})(?:\\s*(?:of|[-_/])\\s*\\d+)?\\W*$`, 'i').exec(s) // a number, or "7 of 35"
        if (n && !/^\d{4}$/.test(s)) return +n[1] ? `Part ${+n[1]}` : 'Opening'
        return s.replace(new RegExp(`^(${WORD})[\\s_.-]*0*(\\d+)(?:\\s+of\\s+\\d+)?(?=\\W|$)`, 'i'), (_, w, d) => `${/^pt$/i.test(w) ? 'Part' : w[0].toUpperCase() + w.slice(1)} ${d}`).replace(/\s{2,}/g, ' ')
    })
    // "1-001, 1-002 … 2-001", or "Part 2" twenty times: then the order says more than the number
    const bare = s => /^(?:Part \d+|Opening)$/.test(s), bares = out.filter(bare)
    return bares.length >= out.length * 0.8 && new Set(bares).size < bares.length ? out.map((s, i) => bare(s) ? `Part ${i + 1}` : s) : out
}

/** @returns {{title:string, begin:number, end:number}[]} */
export function chaptersOf(item) {
    const total = (item.RunTimeTicks || 0) / 1e7
    const at = (item.Chapters ?? []).map(c => ({ title: String(c.Name ?? '').trim(), begin: (c.StartPositionTicks || 0) / 1e7 }))
        .filter(c => c.begin >= 0 && c.begin < total - SHORT).sort((a, b) => a.begin - b.begin)
        .filter((c, i, all) => i + 1 === all.length || all[i + 1].begin - c.begin >= SHORT)
    if (at.length < 2) {
        const n = total > NO_CHAPTERS * 4 / 3 ? Math.round(total / NO_CHAPTERS) : 1
        return Array.from({ length: n }, (_, i) => ({ title: n > 1 ? `Part ${i + 1}` : bookName(item.Name), begin: i * total / n, end: (i + 1) * total / n }))
    }
    if (at[0].begin > 5) at.unshift({ title: 'Opening', begin: 0 })
    at[0].begin = 0
    const names = tidyNames(at.map(c => c.title))
    return at.map((c, i) => ({ title: names[i] || `Chapter ${i + 1}`, begin: c.begin, end: at[i + 1]?.begin ?? total }))
}

const people = (item, type) => (item.People ?? []).filter(p => p.Type === type).map(p => p.Name)
export const authorsOf = item => { const a = people(item, 'Author'); return a.length ? a : (item.AlbumArtists ?? []).map(a => a.Name) }
/** For the listening screen. */
export function bylineOf(item) {
    const by = authorsOf(item).join(', '), read = people(item, 'Narrator').join(', ')
    return [by, read && `read by ${read}`].filter(Boolean).join(' · ')
}

/** The files of that book. @param {string} track  the audio file's name, as the server lists it */
export function makeFiles(item, track) {
    const chapters = chaptersOf(item), files = new Map(), sizes = new Map(), s = n => `${n.toFixed(3)}s`
    files.set('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    chapters.forEach((c, i) => {
        const pieces = Math.max(1, Math.floor((c.end - c.begin) / PIECE)), ids = Array.from({ length: pieces }, (_, k) => `t${k}`)
        const at = k => k === pieces ? c.end : c.begin + k * PIECE
        files.set(`c${i}.xhtml`, `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${xml(c.title)}</title></head><body><h1>${xml(c.title)}</h1>${ids.map(id => `<p id="${id}">&#160;</p>`).join('')}</body></html>`)
        files.set(`c${i}.smil`, `<?xml version="1.0"?><smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body>${ids.map((id, k) => `<par id="p${k}"><text src="c${i}.xhtml#${id}"/><audio src="${xml(encodeURIComponent(track))}" clipBegin="${s(at(k))}" clipEnd="${s(at(k + 1))}"/></par>`).join('')}</body></smil>`)
        sizes.set(`c${i}.xhtml`, Math.max(1, Math.round((c.end - c.begin) * 100))) // progress in the book is progress in time
    })
    files.set('nav.xhtml', `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>${chapters.map((c, i) => `<li><a href="c${i}.xhtml">${xml(c.title)}</a></li>`).join('')}</ol></nav></body></html>`)
    files.set('book.opf', `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">jellyfin:${xml(item.Id)}</dc:identifier><dc:title>${xml(bookName(item.Name))}</dc:title><dc:language>en</dc:language>${authorsOf(item).map(a => `<dc:creator>${xml(a)}</dc:creator>`).join('')}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml" media-overlay="s${i}"/><item id="s${i}" href="c${i}.smil" media-type="application/smil+xml"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`)
    return { files, sizes }
}

/** What loader.js offers for a real book. @param {{tracks:object, urlFor:Function, partsFor:Function}} streaming */
export function openAudiobook(item, streaming) {
    const track = Object.entries(streaming?.tracks ?? {}).find(([, t]) => t.available)?.[0]
    if (!track) throw new Error('the server cannot stream this audiobook')
    const { files, sizes } = makeFiles(item, track)
    return {
        info: { mode: 'audiobook', audio: 'stream' }, track,
        loadText: async path => files.get(path) ?? null,
        loadBlob: async (path, type) => files.has(path) ? new Blob([files.get(path)], { type }) : null,
        getSize: path => sizes.get(path) ?? 0,
        audioSource: path => path === track ? 'stream' : null,
        audioUrl: async path => streaming.urlFor(path),
        audioParts: async (path, cuts, free) => streaming.partsFor?.(path, cuts, free) ?? null,
        releaseAudio() { }, async close() { },
    }
}

/**
 * Where to begin. Jellyfin's place leads, because other apps write it as well; ours is exact to the second and
 * takes over when both mean the same. Jellyfin remembers nothing before the fifth minute, so there ours counts.
 * @param {{ticks:number, known:boolean, lastPlayed?:string, saved:object|null, duration:number}} o
 *        ticks: what Jellyfin asked for; known: it has a place of its own, so 0 means "from the beginning"
 */
export function startPlace({ ticks, known, lastPlayed, saved, duration }) {
    const start = (ticks || 0) / 1e7, mine = saved?.narration?.time, since = Date.parse(saved?.updated ?? '') || 0
    if (start > 0) return Math.abs((mine ?? Infinity) - start) < 30 ? { time: mine, since } : { time: Math.min(start, Math.max(0, duration - 1)), since: Date.parse(lastPlayed ?? '') || 0 }
    return !known && mine > 0 && mine < 600 && mine < duration - 60 ? { time: mine, since } : { time: 0, since: 0 }
}

/** The usual store for places, but it opens where Jellyfin wants to begin. @param {()=>Promise<object>} start  what startPlace() needs, and the track */
export function storeStartingAt(store, start) {
    return {
        async load() {
            const { track, ...asked } = await start(), saved = await store.load().catch(() => null)
            const p = startPlace({ ...asked, saved })
            return { v: 1, updated: p.since ? new Date(p.since).toISOString() : null, speed: saved?.speed, narration: { track, time: p.time, entry: null } }
        },
        save: (...a) => store.save(...a),
        recheck: () => store.recheck(),
        get unsure() { return store.unsure },
    }
}
