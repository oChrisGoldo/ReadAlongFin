// Small rules for listening that do not need a browser, so that they can be tested on their own:
// chapters, how far to go back after a pause, the sleep timer, and how times are written.

// ---------------------------------------------------------------- chapters
const decoded = s => { try { return decodeURIComponent(s) } catch { return s } }
/** Flatten a table of contents to [{ label, section, fragment, depth }]. */
export function flattenToc(toc, sectionOf, depth = 0, out = []) {
    for (const item of toc ?? []) {
        out.push({ label: (item.label ?? '').trim(), section: item.href ? sectionOf(item.href) : -1, fragment: decoded((item.href ?? '').split('#')[1] ?? ''), depth })
        flattenToc(item.subitems, sectionOf, depth + 1, out)
    }
    return out
}

/**
 * The chapters of the narration, in order. The table of contents decides: a chapter spread over several
 * files is one chapter. Books without a usable one get a chapter per file.
 * @returns {{title:string, section:number, first:number}[]}  first: index of the chapter's first sentence
 */
export function buildChapters(timeline, toc = []) {
    const names = new Map()
    for (const t of toc) {
        const had = names.get(t.section)
        // "Part One" and "Chapter 1" can start on the same page: the deeper one is the chapter
        if (t.section >= 0 && t.label && (!had || t.depth > had.depth && had.open)) names.set(t.section, { ...t, open: true })
        for (const [s, n] of names) if (s !== t.section) n.open = false
    }
    const sections = [...timeline.sectionRanges].sort((a, b) => a[0] - b[0])
    const useNames = sections.filter(([s]) => names.has(s)).length >= 2
    const chapters = []
    for (const [section, [first]] of sections) {
        const title = names.get(section)?.label ?? ''
        if (useNames && !title && chapters.length) continue
        chapters.push({ title, section, first })
    }
    return chapters
}
/** Where each id stands in a chapter's source. */
export function idPlaces(source) {
    const at = new Map()
    for (const m of source.matchAll(/\s(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) if (!at.has(m[1] ?? m[2])) at.set(m[1] ?? m[2], m.index)
    return at
}
/** Files with more than one entry in the table of contents: their chapters begin somewhere in the middle. */
export const sharedSections = (timeline, toc) => [...timeline.sectionRanges.keys()].filter(s => toc.filter(t => t.section === s && t.label).length > 1)
/**
 * The same as buildChapters(), but exact where several chapters share a file. Old books and converted ones are
 * cut into files of equal size, not at chapters.
 * @param {Map<number, Map<string,number>>} places  section -> idPlaces() of its source
 */
export function exactChapters(timeline, toc, places) {
    const at = new Map() // first sentence -> chapter; of several headings before one sentence the last one counts
    for (const [i, t] of toc.entries()) {
        const range = timeline.sectionRanges.get(t.section)
        if (!range || !t.label) continue
        const ids = places.get(t.section), from = ids?.get(t.fragment)
        let first = range[0]
        if (from !== undefined) while (first <= range[1] && !(ids.get(timeline.entries[first].fragment) >= from)) first++
        while (first > range[0] && timeline.entries[first - 1]?.audioOnly) first-- // its announcement
        if (first <= range[1]) at.set(first, { title: t.label, section: t.section, first, item: i })
    }
    if (at.size < 2) return null
    const out = [...at.values()].sort((a, b) => a.first - b.first)
    if (out[0].first > 0) out.unshift({ title: '', section: timeline.entries[0].section, first: 0 })
    return out
}
export const chapterAt = (chapters, entry) => chapters.findLastIndex(c => c.first <= entry)

/** Where chapter i begins and ends, in seconds of the whole narration. */
export function chapterSpan(timeline, chapters, i) {
    const at = c => { const e = timeline.entries[c.first]; return timeline.toGlobal(e.track, e.begin) }
    return chapters[i] ? { begin: at(chapters[i]), end: chapters[i + 1] ? at(chapters[i + 1]) : timeline.duration } : null
}

// ---------------------------------------------------------------- going back after a pause
/** Seconds to go back after a pause this long: the longer away, the more is forgotten. */
export function rewindFor(milliseconds) {
    if (!(milliseconds > 8000)) return 0
    return milliseconds < 60e3 ? 3 : milliseconds < 3600e3 ? 10 : 20
}

/** Where to go on: at the start of a sentence if one is near, and never in the chapter before. */
export function rewindTarget(timeline, track, time, seconds) {
    if (!seconds) return time
    const here = timeline.entries[timeline.atTrackTime(track, time)?.index]
    const first = timeline.entries[timeline.sectionRanges.get(here?.section)?.[0]]
    const floor = first?.track === track ? first.begin : 0
    let to = Math.max(floor, time - seconds)
    const e = timeline.entries[timeline.atTrackTime(track, to)?.index]
    if (e && e.begin <= to && to - e.begin < 8) to = Math.max(floor, e.begin)
    return Math.min(time, Math.max(0, to))
}

// ---------------------------------------------------------------- sleep timer
export const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60, 90]
const FADE = 20 // the last seconds get quieter
const LAST_CALL = 60 // "stopping soon" is shown this long before

/**
 * Counts listening time, not clock time: a pause holds it. It is driven by the audio's own events, which
 * keep coming with the screen off, when browsers slow ordinary timers down.
 */
export class SleepTimer {
    /** @param {{onChange:()=>void, onFade:(level:number)=>void, onEnd:()=>void}} o */
    constructor({ onChange = () => {}, onFade = () => {}, onEnd = () => {} } = {}) {
        this.o = { onChange, onFade, onEnd }
        this.mode = null // null | 'time' | 'chapter'
        this.left = 0
        this.last = null
    }
    get active() { return this.mode !== null }
    get closing() { return this.active && this.left <= LAST_CALL }
    get label() { return !this.active ? '' : this.left > 60 ? `${Math.ceil(this.left / 60)} min` : `${Math.max(0, Math.ceil(this.left))} s` }

    minutes(n) { this.#set('time', n * 60) }
    chapterEnd(left) { this.#set('chapter', left) }
    /** One tap to go on: from "end of chapter" this becomes an ordinary timer. */
    extend(minutes = 15) { this.#set('time', (this.mode === 'time' ? Math.max(0, this.left) : 0) + minutes * 60) }
    off() { if (this.active) this.#set(null, 0) }

    #set(mode, left) {
        this.mode = mode
        this.left = left
        this.last = null
        this.o.onFade(1)
        this.o.onChange()
    }

    /**
     * @param {{now:number, playing:boolean, chapterLeft:number}} t  now in seconds, any clock;
     *        chapterLeft in seconds of listening
     */
    tick({ now, playing, chapterLeft }) {
        const since = this.last === null ? 0 : now - this.last
        this.last = playing ? now : null
        if (!this.active || !playing) return
        const before = this.left, shown = this.label
        if (this.mode === 'chapter') {
            // it jumps up when the next chapter has begun between two ticks
            if (before < 2 && chapterLeft > before + 5) return this.#end()
            this.left = chapterLeft
        } else this.left -= Math.min(since, 5) // a sleeping computer must not use it up
        if (this.left <= 0.15) return this.#end()
        this.o.onFade(this.left >= FADE ? 1 : Math.max(0.05, this.left / FADE))
        if (this.label !== shown) this.o.onChange()
    }

    #end() {
        this.mode = null
        this.left = 0
        this.last = null
        this.o.onEnd()
        this.o.onFade(1)
        this.o.onChange()
    }
}

// ---------------------------------------------------------------- times in words
/** 754 -> "13 min", 9000 -> "2 h 30 min" */
export function inWords(seconds) {
    const m = Math.ceil(Math.max(0, seconds) / 60 - 0.01)
    if (m <= 1) return seconds < 50 ? 'under a minute' : '1 min'
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}
