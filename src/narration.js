// Narration engine: plays the Media Overlay timeline through one <audio> element and
// reports which text fragment is being spoken.
//
// Sync rule: the active entry is always derived from audio.currentTime of the current
// track (binary search in the SMIL clips). Nothing accumulates wall-clock time, so there
// is no drift, playback speed needs no scaling, and seeking in either direction is exact.

import { rewindFor, rewindTarget } from './listening.js'

const SEEK_JUMP = 0.35 // a gap between consecutive clips larger than this is skipped by seeking
const READY_TIMEOUT = 25000 // longest wait without new data while the browser reads an audio file's index
const AHEAD = 45            // fetch the beginning of the next part this many seconds before it is due
const WHOLE = { start: 0, end: Infinity, whole: true }
const STALL_LIMIT = 20000   // playing, but not one new moment of sound for this long

export class NarrationEngine extends EventTarget {
    #tl
    #audio
    #resolveUrl
    #track = -1
    #index = -1          // active entry
    #raf = 0
    #wantPlay = false
    #switching = null
    #rate = 1
    #lastEmit = 0
    #pending = null      // cued position, applied on first play
    #target = null       // where a running switch is heading; the true position until it lands
    #seekId = 0          // newest seek wins when several are queued
    #loading = false
    #broken = false      // the current source failed and must be loaded again
    #retried = false     // one quiet retry per failure
    #lastTime = 0        // last good second in the current track, survives a dead element
    #lastMoved = 0
    #watch = 0
    #ended = false
    #allowed = false     // the browser has accepted a tap for this audio element
    #part = WHOLE        // which stretch of the track the audio element holds (see parts.js)
    #prepare             // fetches the beginning of the part for a moment, ahead of time
    #aheadDone = false
    #gone = new AbortController() // ends all listeners on the audio element, which may outlive this book
    #stoppedAt = 0       // clock time of the last pause; 0 after any jump, which means: do not go back
    #hop = 0             // clock time of the last skipped pause: the short stop that a jump makes is not worth a word
    /** @type {((trackPath:string, time:number)=>number|null)|null} where to go on instead, while playing (see silence.js) */
    endOfPause = null
    /** @type {((time:number)=>void)|null} told many times a second which second of the track is playing (see spoken.js) */
    onMoment = null
    /** Go back a little when narration resumes after a pause. */
    autoRewind = true

    /**
     * @param {import('./timeline.js').Timeline} timeline
     * @param {(trackPath:string, attempt:number, time:number)=>Promise<string|{url:string, start:number, end:number, whole:boolean, duration?:number}>} resolveUrl
     *        where the sound for this second of a track is; attempt 1 is asked for when the first answer
     *        did not work. A plain address stands for the whole track.
     * @param {{audio?:HTMLAudioElement, prepare?:(trackPath:string, time:number)=>void}} [o]
     */
    constructor(timeline, resolveUrl, { audio = new Audio(), prepare } = {}) {
        super()
        this.#tl = timeline
        this.#resolveUrl = resolveUrl
        this.#prepare = prepare ?? (() => {})
        this.#audio = audio
        audio.preload = 'auto'
        const on = (type, run) => audio.addEventListener(type, run, { signal: this.#gone.signal })
        on('timeupdate', () => this.#tick())
        on('seeked', () => this.#tick(true))
        on('ended', () => this.#onTrackEnded())
        on('loadedmetadata', () => {
            this.#tl.setTrackDuration(this.#track, this.#part.whole ? audio.duration : this.#part.duration)
            this.#emit('durationchange', { duration: this.#tl.duration })
        })
        on('play', () => this.#emit('state', this.state))
        on('pause', () => this.#emit('state', this.state))
        on('waiting', () => { if (this.#wantPlay && Date.now() - this.#hop > 700) this.#emit('state', { ...this.state, buffering: true }) })
        on('playing', () => this.#emit('state', this.state))
        on('progress', () => { this.#lastMoved = Date.now() }) // slow, but arriving
        on('error', () => {
            // #load reports its own failures; this is a source that died while in use
            if (!this.#loading && this.#track >= 0 && audio.getAttribute('src')) this.#sourceFailed('The narration stopped loading')
        })
    }

    get audio() { return this.#audio }
    get timeline() { return this.#tl }
    get index() { return this.#index }
    get entry() { return this.#tl.entries[this.#index] ?? null }
    get playing() { return this.#wantPlay }
    get rate() { return this.#rate }
    /** True once narration has been asked for since the book was opened. */
    get started() { return this.#track >= 0 || this.#wantPlay }
    /** Second of the track that is playing: the audio element only knows its own part. */
    get #now() { return (this.#audio.currentTime || 0) + this.#part.start }
    get state() {
        return { playing: this.#wantPlay, paused: this.#audio.paused, rate: this.#rate, buffering: this.#loading }
    }
    /** Canonical narration position: track + local seconds (+ entry for context). */
    get position() {
        // While a switch is running the element still reports the old track (or 0 of the new
        // one), so the target is the position; otherwise a save at that moment loses the place.
        const p = this.#target ?? (this.#track < 0 ? this.#pending
            : { track: this.#track, time: this.#broken ? this.#lastTime : this.#now })
        const tr = this.#tl.tracks[p?.track]
        if (!tr) return null
        return {
            track: tr.path, time: p.time, global: this.#tl.toGlobal(tr.index, p.time),
            entry: this.entry ? `${this.entry.textPath}#${this.entry.fragment}` : null,
        }
    }

    #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })) }

    async #load(trackIndex, time) {
        if (trackIndex === this.#track && this.#audio.src && !this.#broken
            && time >= this.#part.start - 0.002 && time < this.#part.end - 0.002) return
        const tr = this.#tl.tracks[trackIndex]
        if (!tr) throw new Error(`No such narration track ${trackIndex}`)
        this.#emit('state', { ...this.state, buffering: true })
        this.#loading = true
        try {
            for (let attempt = 0; ; attempt++) {
                try {
                    const from = await this.#resolveUrl(tr.path, attempt, time)
                    this.#track = trackIndex
                    this.#part = typeof from === 'string' ? WHOLE : from
                    this.#aheadDone = false
                    this.#audio.dataset.start = this.#part.start // for tests and support: where in the track this sound begins
                    this.#audio.src = this.#part === WHOLE ? from : from.url
                    this.#audio.playbackRate = this.#rate
                    this.#audio.defaultPlaybackRate = this.#rate
                    await this.#ready(tr)
                    break
                } catch (e) {
                    if (attempt || e?.missing) throw e
                }
            }
            this.#broken = false
        } finally { this.#loading = false }
        this.#emit('trackchange', { track: tr.path, index: trackIndex })
    }

    /**
     * Resolves once the browser can seek in the file. A long audiobook has an index of 10 MB and more,
     * which takes a phone a while, so it only gives up when nothing has arrived for READY_TIMEOUT.
     */
    #ready(tr) {
        const a = this.#audio
        return new Promise((resolve, reject) => {
            if (a.readyState >= 1) return resolve()
            const done = (settle, value) => {
                clearTimeout(timer)
                a.removeEventListener('progress', wait)
                a.removeEventListener('loadedmetadata', ok)
                a.removeEventListener('error', fail)
                settle(value)
            }
            const ok = () => done(resolve)
            const fail = () => done(reject, new Error(`Narration track failed to load: ${tr.path}`))
            let timer = 0
            const wait = () => {
                clearTimeout(timer)
                timer = setTimeout(() => done(reject, new Error(`Narration track did not load in time: ${tr.path}`)), READY_TIMEOUT)
            }
            wait()
            a.addEventListener('progress', wait)
            a.addEventListener('loadedmetadata', ok)
            a.addEventListener('error', fail)
        })
    }

    /** Never rejects: a failure is reported through 'error' and leaves the text readable. */
    #seekTrack(trackIndex, time) {
        const id = ++this.#seekId
        const target = this.#target = { track: trackIndex, time: Math.max(0, time) }
        this.#ended = false
        // serialise track switches so rapid clicks cannot interleave src changes
        const job = (this.#switching ?? Promise.resolve()).then(async () => {
            if (id !== this.#seekId) return // a newer seek is queued
            try {
                await this.#load(trackIndex, target.time)
                if (id !== this.#seekId) return
                this.#audio.currentTime = Math.max(0, target.time - this.#part.start)
                this.#lastTime = target.time
                this.#target = null
                this.#tick(true)
                // not awaited: play() settles only when sound starts, and on a slow line that
                // would hold up every later seek
                if (this.#wantPlay) this.#start()
            } catch (e) {
                if (id !== this.#seekId) return
                this.#track = trackIndex
                this.#lastTime = target.time
                this.#target = null
                this.#broken = true
                this.#halt(e?.missing ? 'The narration audio for this part is missing. You can keep reading.'
                    : 'The narration could not be loaded. Tap play to try again.')
            }
        }).finally(() => { if (this.#switching === job) this.#switching = null })
        this.#switching = job
        return job
    }

    /**
     * Phones let sound start only from a tap made a few seconds ago at most (Jellyfin's Android app keeps
     * that rule), and the audio can take longer than that to arrive. So ask during the tap itself and put
     * it on hold again: the browser remembers the permission for this element.
     */
    #allow() {
        const a = this.#audio
        if (this.#allowed || !a.paused) return
        const asked = a.play()
        a.pause()
        asked?.then(() => { this.#allowed = true }, e => { this.#allowed = e?.name !== 'NotAllowedError' })
    }

    #start() {
        this.#lastMoved = Date.now()
        this.#audio.play().catch(e => {
            // AbortError: paused or moved on before sound started, which is not a failure
            if (e?.name === 'AbortError' || !this.#wantPlay) return
            // autoplay policies: tell the UI so it can ask for a tap
            this.#allowed = false
            this.#halt(e?.name === 'NotAllowedError' ? 'Tap play to start narration' : `Playback failed: ${e?.message ?? e}`)
        })
    }

    /** The source died or went silent mid-chapter: retry once from the same second, then say so. */
    #sourceFailed(message) {
        this.#broken = true
        if (this.#wantPlay && !this.#retried) {
            this.#retried = true
            this.#emit('state', { ...this.state, buffering: true })
            const id = this.#seekId
            setTimeout(() => { if (this.#wantPlay && id === this.#seekId) this.#seekTrack(this.#track, this.#lastTime) }, 1500)
        } else this.#halt(`${message}. Tap play to try again.`)
    }

    #halt(message) {
        this.#wantPlay = false
        this.#audio.pause()
        this.#stopLoop()
        this.#emit('error', { message, recoverable: true })
        this.#emit('state', this.state)
    }

    /**
     * Set the position without loading any audio yet (restoring a saved place).
     * @param {{since?:number}} [o]  since: when that place was left, to go back a little on resuming
     */
    cue(trackPath, time, { since = 0 } = {}) {
        const tr = this.#tl.tracks.find(t => t.path === trackPath)
        if (!tr || !Number.isFinite(time)) return false
        if (this.#track >= 0) { this.#seekTrack(tr.index, time); return true }
        this.#pending = { track: tr.index, time: Math.max(0, time) }
        this.#stoppedAt = since
        const hit = this.#tl.atTrackTime(tr.index, time)
        if (hit) this.#setIndex(hit.index, 'cue')
        return true
    }

    /** Cue the start of an entry without loading audio. */
    cueEntry(index) {
        const e = this.#tl.entries[index]
        if (!e) return false
        if (this.#track >= 0) { this.seekEntry(index); return true }
        this.#pending = { track: e.track, time: e.begin + 0.001 }
        this.#stoppedAt = 0
        this.#setIndex(index, 'cue')
        return true
    }

    /** Start playing. Call it directly from the tap or key press, not after waiting for something. */
    async play() {
        this.#wantPlay = true
        this.#retried = false
        this.#allow()
        this.#startLoop()
        const back = this.autoRewind && this.#stoppedAt ? rewindFor(Date.now() - this.#stoppedAt) : 0
        this.#stoppedAt = 0
        if (this.#ended) return this.seekEntry(0)
        if (this.#broken) return this.#seekTrack(this.#track, this.#lastTime)
        if (this.#track < 0) {
            const p = this.#pending
            this.#pending = null
            if (p) return this.#seekTrack(p.track, rewindTarget(this.#tl, p.track, p.time, back))
            const first = this.#tl.entries[this.#index >= 0 ? this.#index : 0]
            if (!first) return
            return this.#seekTrack(first.track, first.begin)
        }
        await (this.#switching ?? Promise.resolve())
        if (back && this.#wantPlay && this.#audio.paused) return this.#seekTrack(this.#track, rewindTarget(this.#tl, this.#track, this.#now, back))
        if (this.#wantPlay && this.#audio.paused) this.#start()
        this.#emit('state', this.state)
    }

    /** @param {{since?:number}} [o]  count the pause from this clock time (the sleep timer lets it begin earlier) */
    pause({ since = Date.now() } = {}) {
        if (this.#wantPlay) this.#stoppedAt = since
        this.#wantPlay = false
        this.#audio.pause()
        this.#stopLoop()
        this.#emit('state', this.state)
    }

    toggle() { return this.#wantPlay ? this.pause() : this.play() }

    /** 1 = normal, towards 0 = fading out. (iPhones ignore it.) */
    fade(level) { this.#audio.volume = Math.min(1, Math.max(0, level)) }

    setRate(rate) {
        this.#rate = Math.min(4, Math.max(0.5, +rate || 1))
        this.#audio.playbackRate = this.#rate
        this.#audio.defaultPlaybackRate = this.#rate
        this.#emit('state', this.state)
    }

    /** Jump to the start of a timeline entry (text → audio). */
    seekEntry(index) {
        const e = this.#tl.entries[index]
        if (!e) return Promise.resolve()
        this.#stoppedAt = 0
        if (this.#track < 0 && !this.#wantPlay) { this.cueEntry(index); this.#emit('time', this.position); return Promise.resolve() }
        this.#setIndex(index, 'seek')
        return this.#seekTrack(e.track, e.begin + 0.001)
    }

    /** Start, or go on, playing from an entry: a tap on a sentence. Call it directly from the tap. */
    playEntry(index) {
        if (!this.#tl.entries[index]) return Promise.resolve()
        if (!this.#wantPlay) {
            this.#wantPlay = true
            this.#retried = false
            this.#pending = null
            this.#startLoop()
        }
        this.#allow()
        this.#emit('state', this.state)
        return this.seekEntry(index)
    }

    /** Jump to a narration position (audio → text). */
    seekGlobal(seconds) {
        const p = this.#tl.fromGlobal(seconds)
        if (!p) return Promise.resolve()
        this.#stoppedAt = 0
        if (this.#track < 0 && !this.#wantPlay) {
            this.cue(this.#tl.tracks[p.track].path, p.time)
            this.#emit('time', this.position)
            return Promise.resolve()
        }
        return this.#seekTrack(p.track, p.time)
    }

    seekTrackTime(trackPath, time) {
        const tr = this.#tl.tracks.find(t => t.path === trackPath)
        if (!tr) return Promise.resolve()
        return this.#seekTrack(tr.index, time)
    }

    skip(seconds) {
        const pos = this.position
        if (!pos) return this.seekGlobal(Math.max(0, seconds))
        return this.seekGlobal(pos.global + seconds)
    }

    /** Previous / next spoken sentence (entry), skipping audio-only fillers. */
    step(direction) {
        let i = this.#index < 0 ? 0 : this.#index
        // within the first 1.5 s of an entry, "previous" means the one before it
        const e = this.entry
        if (direction < 0 && e && ((this.position?.time ?? 0) - e.begin) > 1.5) return this.seekEntry(i)
        do { i += direction } while (this.#tl.entries[i]?.audioOnly)
        return this.seekEntry(Math.max(0, Math.min(i, this.#tl.entries.length - 1)))
    }

    #startLoop() {
        this.#lastMoved = Date.now()
        // timer, not animation frames: it has to work with the screen off as well
        this.#watch ||= setInterval(() => {
            if (this.#wantPlay && !this.#switching && Date.now() - this.#lastMoved > STALL_LIMIT) {
                this.#lastMoved = Date.now()
                this.#sourceFailed('The narration stopped arriving')
            }
        }, 2000)
        if (this.#raf) return
        const loop = () => { this.#tick(); this.#raf = requestAnimationFrame(loop) }
        this.#raf = requestAnimationFrame(loop)
    }
    #stopLoop() {
        if (this.#raf) cancelAnimationFrame(this.#raf)
        this.#raf = 0
        clearInterval(this.#watch)
        this.#watch = 0
    }

    #setIndex(i, reason) {
        if (i === this.#index) return
        const prev = this.#index
        this.#index = i
        this.#emit('entry', { index: i, prev, entry: this.#tl.entries[i] ?? null, reason })
    }

    #tick(force = false) {
        if (this.#track < 0 || this.#broken || this.#loading || this.#switching && !force) return
        const t = this.#now
        if (this.endOfPause && !force && this.#wantPlay && !this.#audio.paused && !this.#audio.seeking) {
            const to = this.endOfPause(this.#tl.tracks[this.#track].path, t)
            if (to !== null && to < this.#part.end - 0.5) { this.#hop = Date.now(); this.#audio.currentTime = to - this.#part.start; return }
        }
        if (!this.#aheadDone && this.#wantPlay && this.#part.end - t < AHEAD * this.#rate) {
            this.#aheadDone = true
            this.#prepare(this.#tl.tracks[this.#track].path, this.#part.end + 0.01)
        }
        if (t !== this.#lastTime) {
            this.#lastTime = t
            this.#lastMoved = Date.now()
            if (!this.#audio.paused) this.#retried = false
        }
        const cur = this.#tl.entries[this.#index]
        let found
        // fast path: still inside the current clip, or just moved into the next one
        if (cur && cur.track === this.#track && t >= cur.begin && t < cur.end) found = this.#index
        else {
            const next = this.#tl.entries[this.#index + 1]
            if (next && next.track === this.#track && t >= next.begin && t < next.end) found = this.#index + 1
            else found = this.#tl.atTrackTime(this.#track, t)?.index ?? -1
        }
        if (found >= 0) this.#setIndex(found, 'time')
        this.onMoment?.(t)

        // honour SMIL order across discontinuities: if this clip is over and the next
        // clip is elsewhere (another track, or a jump inside this one), go there.
        const active = this.#tl.entries[this.#index]
        if (this.#wantPlay && active && active.track === this.#track && t >= active.end - 0.02) {
            const next = this.#tl.entries[this.#index + 1]
            if (next && (next.track !== this.#track || Math.abs(next.begin - active.end) > SEEK_JUMP)
                && !this.#switching) {
                this.#setIndex(this.#index + 1, 'advance')
                this.#seekTrack(next.track, next.begin)
            } else if (!next && t >= active.end + 0.5 && active.end < this.#part.start + this.#audio.duration - 0.5) {
                this.#finish() // narration ends before the audio file does
            }
        }
        const now = performance.now()
        if (force || now - this.#lastEmit > 240) {
            this.#lastEmit = now
            this.#emit('time', this.position)
        }
    }

    #onTrackEnded() {
        // only this part is over: the next one goes on where it stops
        if (Number.isFinite(this.#part.end)) {
            if (this.#wantPlay) this.#seekTrack(this.#track, this.#part.end)
            return
        }
        const last = this.#tl.byTrack[this.#track]?.at(-1)
        const nextIndex = last == null ? -1 : last + 1
        const next = this.#tl.entries[nextIndex]
        if (next && this.#wantPlay) {
            this.#setIndex(nextIndex, 'advance')
            this.#seekTrack(next.track, next.begin)
        } else this.#finish()
    }

    #finish() {
        this.pause()
        this.#ended = true
        this.#emit('ended', {})
    }

    destroy() {
        this.#seekId++ // drops anything still queued
        this.#wantPlay = false
        this.#track = -1
        this.#stopLoop()
        this.#gone.abort()
        this.#audio.pause()
        this.#audio.removeAttribute('src')
        this.#audio.load()
    }
}
