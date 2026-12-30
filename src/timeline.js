// Builds one ordered narration timeline from an EPUB 3 publication's Media Overlays.
//
// The SMIL documents are the authoritative sync data: every entry's begin/end comes
// straight from clipBegin/clipEnd. Nothing is estimated from reading speed.
//
// Handles what Storyteller emits (verified against @storyteller-platform/align 0.2.16):
//   - one SMIL per spine item, <seq epub:textref> containing <par> elements
//   - nested <seq epub:type="text-range-large|text-range-small"> (block / word granularity)
//   - several <par> for one sentence when its audio spans tracks (ids "...-s12-a1")
//   - "storyteller:audio-only" pars (narration with no matching text, e.g. credits)
//   - percent-encoded audio paths ("../Audio/00001%20Part.mp4")
//   - text-fragment refs ("ch1.xhtml#:~:text=...") when aligned with --text-ref text-fragment
// and is defensive about malformed or partial overlays (missing/invalid clocks,
// end before begin, missing files, out-of-order clips).

import { parseClock } from './clock.js'

export const SMIL_NS = 'http://www.w3.org/ns/SMIL'
export const OPS_NS = 'http://www.idpf.org/2007/ops'
export const AUDIO_ONLY = 'storyteller:audio-only'

/** Resolve a relative href against the zip path of the document that contains it. */
export function resolvePath(href, base) {
    if (!href) return null
    const hashAt = href.indexOf('#')
    const path = hashAt >= 0 ? href.slice(0, hashAt) : href
    const fragment = hashAt >= 0 ? href.slice(hashAt + 1) : ''
    if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null // absolute URLs are never local resources
    const parts = path ? (path.startsWith('/') ? [] : base.split('/').slice(0, -1)) : base.split('/')
    if (path) for (const seg of path.split('/')) {
        if (seg === '' || seg === '.') continue
        if (seg === '..') parts.pop()
        else parts.push(safeDecode(seg))
    }
    return { path: parts.join('/'), fragment: safeDecode(fragment) }
}

function safeDecode(s) {
    try { return decodeURIComponent(s) } catch { return s }
}

const localName = el => el.localName ?? el.nodeName.replace(/^.*:/, '')

function getEpubType(el) {
    return el.getAttributeNS?.(OPS_NS, 'type') || el.getAttribute('epub:type') || ''
}

/** Walk a SMIL document in document order and yield raw par records. */
export function* walkSmil(doc) {
    const body = Array.from(doc.getElementsByTagNameNS(SMIL_NS, 'body'))[0]
        ?? Array.from(doc.getElementsByTagName('body'))[0]
    if (!body) return
    const stack = [body]
    // iterative pre-order traversal so very large overlays do not blow the stack
    const order = []
    while (stack.length) {
        const node = stack.pop()
        order.push(node)
        const kids = Array.from(node.childNodes).filter(n => n.nodeType === 1)
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
    }
    for (const node of order) {
        if (localName(node) !== 'par') continue
        const kids = Array.from(node.childNodes).filter(n => n.nodeType === 1)
        const text = kids.find(k => localName(k) === 'text')
        const audio = kids.find(k => localName(k) === 'audio')
        yield {
            id: node.getAttribute('id') || null,
            type: getEpubType(node),
            text: text?.getAttribute('src') ?? null,
            audio: audio?.getAttribute('src') ?? null,
            clipBegin: audio?.getAttribute('clipBegin') ?? null,
            clipEnd: audio?.getAttribute('clipEnd') ?? null,
        }
    }
}

export class Timeline {
    constructor() {
        this.entries = []       // in narration (document) order
        this.tracks = []        // [{ path, index, duration, offset }]
        this.warnings = []
        this.byText = new Map() // "path#fragment" -> entry index (first occurrence)
        this.byTrack = []       // track index -> entry indices sorted by begin
        this.sectionRanges = new Map() // section index -> [first, last] entry index
    }

    get isEmpty() { return this.entries.length === 0 }
    get duration() {
        const last = this.tracks.at(-1)
        return last ? last.offset + last.duration : 0
    }

    track(path) {
        let t = this.tracks.find(t => t.path === path)
        if (!t) {
            t = { path, index: this.tracks.length, duration: 0, offset: 0 }
            this.tracks.push(t)
            this.byTrack.push([])
        }
        return t
    }

    /** Called after all SMILs are parsed: fill open-ended clips, compute offsets and indexes. */
    finalize() {
        // open-ended clipEnd: until the next clip of the same track, else the track end (unknown yet)
        for (const [ti] of this.tracks.entries()) {
            const idx = this.entries.map((e, i) => i).filter(i => this.entries[i].track === ti)
                .sort((a, b) => this.entries[a].begin - this.entries[b].begin)
            this.byTrack[ti] = idx
            for (let k = 0; k < idx.length; k++) {
                const e = this.entries[idx[k]]
                if (e.end === Infinity) {
                    const next = this.entries[idx[k + 1]]
                    if (next) e.end = Math.max(e.begin, next.begin)
                    else e.openEnded = true
                }
            }
            const finite = idx.map(i => this.entries[i]).map(e => Number.isFinite(e.end) ? e.end : e.begin)
            this.tracks[ti].duration = finite.length ? Math.max(...finite) : 0
        }
        this.#recomputeOffsets()
        this.entries.forEach((e, i) => {
            e.index = i
            // what is not in the book is no place in the text: a tap on the first line must not start the opening
            if (e.textPath && !e.audioOnly && !this.byText.has(`${e.textPath}#${e.fragment}`))
                this.byText.set(`${e.textPath}#${e.fragment}`, i)
            const r = this.sectionRanges.get(e.section)
            if (r) r[1] = i
            else this.sectionRanges.set(e.section, [i, i])
        })
        return this
    }

    #recomputeOffsets() {
        let offset = 0
        for (const t of this.tracks) { t.offset = offset; offset += t.duration }
    }

    /** The audio element reports the real length once loaded; keep global time exact. */
    setTrackDuration(trackIndex, seconds) {
        const t = this.tracks[trackIndex]
        if (!t || !Number.isFinite(seconds) || seconds <= 0) return
        if (Math.abs(t.duration - seconds) < 0.01) return
        t.duration = Math.max(seconds, ...this.byTrack[trackIndex].map(i => this.entries[i].begin))
        for (const i of this.byTrack[trackIndex]) {
            const e = this.entries[i]
            if (e.openEnded) e.end = t.duration
        }
        this.#recomputeOffsets()
    }

    /** Entry playing at local time t of a track (last entry that began at or before t). */
    atTrackTime(trackIndex, t) {
        const idx = this.byTrack[trackIndex]
        if (!idx?.length) return null
        let lo = 0, hi = idx.length - 1, found = -1
        while (lo <= hi) {
            const mid = (lo + hi) >> 1
            if (this.entries[idx[mid]].begin <= t + 1e-6) { found = mid; lo = mid + 1 }
            else hi = mid - 1
        }
        if (found < 0) return { index: idx[0], inside: false, before: true }
        const e = this.entries[idx[found]]
        return { index: idx[found], inside: t < e.end }
    }

    toGlobal(trackIndex, t) {
        const tr = this.tracks[trackIndex]
        return tr ? tr.offset + t : 0
    }

    fromGlobal(g) {
        if (!this.tracks.length) return null
        g = Math.max(0, Math.min(g, this.duration))
        let tr = this.tracks.findLast(t => t.offset <= g) ?? this.tracks[0]
        return { track: tr.index, time: Math.min(g - tr.offset, tr.duration) }
    }

    atGlobal(g) {
        const p = this.fromGlobal(g)
        return p ? { ...p, ...this.atTrackTime(p.track, p.time) } : null
    }

    findText(path, fragment) {
        if (fragment == null) return null
        const i = this.byText.get(`${path}#${fragment}`)
        return i ?? null
    }

    firstOfSection(section) {
        const first = this.sectionRanges.get(section)?.[0]
        return first === undefined ? null : this.afterPause(first)
    }

    /** Where to begin when somebody jumps to a chapter: not in the pause that comes before it. */
    afterPause(index) {
        while (this.entries[index]?.lead && this.entries[index + 1]) index++
        return index
    }

    /** First entry in this section or any later one (for chapters without narration). */
    firstFromSection(section) {
        let best = null
        for (const [s, [first]] of this.sectionRanges)
            if (s >= section && (best === null || s < best[0])) best = [s, first]
        return best ? this.afterPause(best[1]) : null
    }
}

/**
 * Between the last line of a chapter and the first of the next one lies a pause, often with "Chapter Two" in it. The
 * aligner counts it to the chapter that is over, and the page would stay there for ten seconds and more. It belongs to
 * the chapter that comes (`lead`).
 */
function handOver(entries) {
    const section = entries.map(e => e.section)
    for (let k = 0; k + 1 < entries.length; k++) {
        const next = entries[k + 1]
        if (section[k] === section[k + 1] || next.track !== entries[k].track) continue
        let j = k
        while (j >= 0 && section[j] === section[k] && entries[j].audioOnly && entries[j].track === next.track) j--
        if (j < 0 || section[j] !== section[k]) continue // nothing but sound: a page of its own, a picture perhaps
        for (let i = j + 1; i <= k; i++) Object.assign(entries[i], { section: section[k + 1], textPath: next.textPath, fragment: '', lead: true })
    }
}
/**
 * Lines at the beginning of a chapter that the aligner did not hear. It gives them the time that is left, and that is
 * where the opening of the recording is: they are only marked again once a line was recognized for sure.
 */
function markUnsure(entries) {
    let section = -1, sure = false
    for (const e of entries) {
        if (e.section !== section) { section = e.section; sure = false }
        if (e.audioOnly) continue
        if (!/storyteller:(unmatched|interpolated|dropped)/.test(e.type)) sure = true
        else if (!sure) e.unsure = true
    }
}

/**
 * Parse every Media Overlay referenced by the spine.
 * @param {object} p
 * @param {{index:number, id:string, mediaOverlay?:{href:string}|null}[]} p.sections
 * @param {(path:string)=>Promise<string|null>} p.loadText
 * @param {(xml:string)=>Document} p.parseXML
 */
export async function buildTimeline({ sections, loadText, parseXML }) {
    const tl = new Timeline()
    for (const [index, section] of sections.entries()) {
        const mo = section.mediaOverlay
        if (!mo?.href) continue
        let xml
        try { xml = await loadText(mo.href) } catch (e) { xml = null }
        if (!xml) { tl.warnings.push(`missing media overlay ${mo.href}`); continue }
        let doc
        try {
            doc = parseXML(xml)
            if (doc.getElementsByTagName('parsererror').length) throw new Error('parsererror')
        } catch {
            tl.warnings.push(`unparseable media overlay ${mo.href}`)
            continue
        }
        for (const par of walkSmil(doc)) {
            const audio = resolvePath(par.audio, mo.href)
            if (!audio?.path) {
                if (par.text) tl.warnings.push(`par without audio in ${mo.href}${par.id ? ' #' + par.id : ''}`)
                continue
            }
            const text = par.text ? resolvePath(par.text, mo.href) : null
            const begin = par.clipBegin == null ? 0 : parseClock(par.clipBegin)
            const endRaw = par.clipEnd == null ? Infinity : parseClock(par.clipEnd)
            if (begin == null || endRaw == null) {
                tl.warnings.push(`invalid clock in ${mo.href}${par.id ? ' #' + par.id : ''}`)
                continue
            }
            if (endRaw < begin) {
                tl.warnings.push(`clipEnd before clipBegin in ${mo.href}${par.id ? ' #' + par.id : ''}`)
                continue
            }
            const track = tl.track(audio.path)
            tl.entries.push({
                section: index,
                smil: mo.href,
                parId: par.id,
                type: par.type,
                audioOnly: par.type.split(/\s+/).includes(AUDIO_ONLY),
                textPath: text?.path ?? section.id,
                fragment: text?.fragment ?? '',
                track: track.index,
                begin,
                end: endRaw,
            })
        }
    }
    handOver(tl.entries)
    markUnsure(tl.entries)
    return tl.finalize()
}
