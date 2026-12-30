// Skip silence: long pauses become short ones. The server knows where they are (plugin/Silences.cs); it has to listen to
// the recording once for that, which takes a minute or so, and only does it for books where this is switched on.

const LONG = 0.8    // seconds; shorter pauses are the narrator's rhythm and stay
const BEFORE = 0.25 // left standing at the beginning of a pause
const AFTER = 0.15  // and at its end, so that no first letter is cut

/** @param {[number,number][]} silences  in order  @returns {number|null} where to go on from this second, if it lies in a long pause */
export function skipFrom(silences, time) {
    let lo = 0, hi = silences.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (silences[mid][0] <= time) lo = mid; else hi = mid - 1 }
    const [from, to] = silences[lo] ?? [Infinity, 0]
    return to - from >= LONG && time >= from + BEFORE && time < to - AFTER - 0.1 ? to - AFTER : null
}
/** A list that can be trusted: numbers, in order. */
export const checkSilences = list => (Array.isArray(list) ? list : []).filter(s => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[1] > s[0]).sort((a, b) => a[0] - b[0])

export class SilenceSkipper {
    #ask
    #known = new Map() // track -> list | null while the server is looking
    #timer = 0
    #on = false
    #onChange
    #closed = false
    /** Seconds of the recording that were left out since the book was opened. */
    saved = 0
    /** 'off' | 'searching' | 'ready' | 'none' (the server cannot tell) */
    state = 'off'
    progress = 0

    /** @param {{ask:(track:string)=>Promise<{ready:boolean, progress:number, silences:[number,number][]}>, onChange?:()=>void}} o  ask: throws when the server cannot do it */
    constructor({ ask, onChange = () => {} }) {
        this.#ask = ask
        this.#onChange = onChange
    }

    get on() { return this.#on }
    set on(v) { this.#on = !!v; clearTimeout(this.#timer); if (!v) { this.state = 'off'; for (const [k, l] of this.#known) if (!l) this.#known.delete(k) } this.#onChange() }

    /** The recording that is playing. It asks until the server has an answer. */
    want(track) {
        if (!this.#on || this.#closed || !track) return
        if (this.#known.has(track)) { const l = this.#known.get(track); if (l && this.state !== 'ready') { this.state = 'ready'; this.#onChange() } return }
        this.#known.set(track, null)
        this.state = 'searching'
        this.progress = 0
        this.#onChange()
        const look = async () => {
            if (!this.#on || this.#closed) return
            let a
            try { a = await this.#ask(track) } catch (e) {
                if (e?.status >= 400 && e.status < 500 && e.status !== 401) { this.state = 'none'; this.#onChange(); return } // it stays "known": no use in asking again
                this.#timer = setTimeout(look, 30000) // no connection, or the server is starting
                return
            }
            if (this.#closed || !this.#on) return
            if (!a.ready) { this.progress = a.progress || 0; this.#onChange(); this.#timer = setTimeout(look, 4000); return }
            this.#known.set(track, checkSilences(a.silences))
            this.state = 'ready'
            this.#onChange()
        }
        look()
    }

    /** For the narration engine, many times a second. */
    next(track, time) {
        const list = this.#on && this.#known.get(track)
        const to = list ? skipFrom(list, time) : null
        if (to !== null) this.saved += to - time
        return to
    }
    close() { this.#closed = true; clearTimeout(this.#timer) }
}
