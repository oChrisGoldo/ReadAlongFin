// Long audiobooks in parts.
//
// Before a browser makes a sound it reads the whole index of an audio file, and the index of a 16 hour
// audiobook is 11 MB: 40 seconds on a weak signal. So the reader asks the server for one chapter at a
// time, as a small file with a small index. The seams lie between chapters, where the narrator is silent
// anyway; only very long chapters are also cut between two sentences.
//
// Every failure ends in the old way: the whole file.

const SHORTEST = 240 // seconds; shorter chapters stay together with their neighbour
const LONGEST = 2700
const MOST = 300 // cuts in one file: they travel in an address, and servers refuse one of more than 8 KB

/** Seconds at which to cut a narration track, always starting with 0. */
export function planCuts(timeline, trackIndex, { shortest = SHORTEST, longest = LONGEST } = {}) {
    const spoken = timeline.byTrack[trackIndex] ?? []
    const end = timeline.tracks[trackIndex]?.duration ?? 0
    shortest = Math.max(shortest, end / MOST)
    longest = Math.max(longest, shortest * 2)
    const coarse = [0]
    let section = null
    for (const i of spoken) {
        const e = timeline.entries[i]
        if (e.section === section) continue
        section = e.section
        if (e.begin - coarse.at(-1) >= shortest && end - e.begin >= shortest) coarse.push(e.begin)
    }
    const cuts = []
    coarse.forEach((from, k) => {
        cuts.push(from)
        const span = (coarse[k + 1] ?? end) - from
        const pieces = span > longest * 1.25 ? Math.ceil(span / longest) : 1
        for (let j = 1; j < pieces; j++) {
            const hit = timeline.atTrackTime(trackIndex, from + span * j / pieces)
            const at = hit && timeline.entries[hit.index].begin
            if (at > cuts.at(-1) + 60) cuts.push(at)
        }
    })
    return cuts.map(s => Math.round(s * 1000) / 1000)
}

/** Decides where the sound for a given moment comes from. */
export class NarrationSource {
    #loader
    #timeline
    #log
    #parts = new Map()    // track path -> promise of [{ from, to, url, first }]
    #prepared = new Set() // addresses whose beginning was fetched ahead

    #free

    /** @param {boolean} [o.free]  an audiobook without a text: long chapters are cut at round numbers, and the server may move those into a pause */
    constructor({ loader, timeline, free = false, log = () => {} }) {
        this.#free = free
        this.#loader = loader
        this.#timeline = timeline
        this.#log = log
    }

    #partsOf(path) {
        let p = this.#parts.get(path)
        if (!p) {
            const track = this.#timeline.tracks.find(t => t.path === path)
            const cuts = track ? planCuts(this.#timeline, track.index) : []
            const chapters = new Set([...this.#timeline.sectionRanges.values()].map(([first]) => Math.round(this.#timeline.entries[first].begin * 1000) / 1000))
            const free = this.#free ? cuts.filter(c => !chapters.has(c)) : []
            p = Promise.resolve(track ? this.#loader.audioParts?.(path, cuts, free) : null)
                .catch(e => { this.#log('narration in parts is not available, using the whole file', e); return null })
            // the server looks for the pauses only when it is asked, and that takes it a moment
            if (free.length) setTimeout(() => this.#parts.delete(path), 90000)
            this.#parts.set(path, p)
        }
        return p
    }

    /**
     * @param {string} path     narration track
     * @param {number} attempt  0 first; 1 when that did not work, which then gets the whole file
     * @param {number} time     the second that is wanted
     * @returns {Promise<{url:string, start:number, end:number, whole:boolean, duration?:number}>}
     *          `start`: what second of the track the address begins at; `end`: where it stops
     */
    async resolve(path, attempt, time = 0) {
        const parts = attempt ? null : await this.#partsOf(path)
        if (parts?.length) {
            const i = Math.max(0, parts.findLastIndex(p => p.from <= time + 0.001))
            const p = parts[i], last = i === parts.length - 1
            return { url: p.url, start: p.from, end: last ? Infinity : p.to, whole: false, duration: parts.at(-1).to }
        }
        return { url: await this.#loader.audioUrl(path, { embedded: attempt > 0 }), start: 0, end: Infinity, whole: true }
    }

    /** Fetch the beginning of the part for this moment now, so that it can start at once later. */
    async prepare(path, time) {
        const parts = await this.#partsOf(path)
        const p = parts?.[Math.max(0, parts.findLastIndex(p => p.from <= time + 0.001))]
        if (!p || this.#prepared.has(p.url)) return
        this.#prepared.add(p.url)
        try {
            const r = await fetch(p.url, { headers: { Range: `bytes=0-${p.first - 1}` }, priority: 'low' })
            await r.arrayBuffer()
        } catch { this.#prepared.delete(p.url) }
    }
}
