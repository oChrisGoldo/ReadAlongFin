// Louder than the recording. A browser's own volume ends at 100 %, so the sound has to take a detour through Web
// Audio. That detour has a price: a sound that has taken it once cannot leave it again, and a phone may stop it
// while the player goes on "playing" in silence. Therefore:
//   - it is only taken for a book that needs it, never for the others;
//   - only once Web Audio is really running, which browsers allow only after a tap;
//   - and if it stops, the narration stops with it and says so.

export const BOOSTS = [1, 1.5, 2, 3]
export const checkBoost = v => BOOSTS.includes(v) ? v : 1

/** iPhones and iPads silence Web Audio as soon as the screen is locked. */
const isApple = (n = globalThis.navigator) => /iP(hone|ad|od)/.test(n?.userAgent ?? '') || n?.platform === 'MacIntel' && n.maxTouchPoints > 1
export const canBoost = () => typeof globalThis.AudioContext === 'function' && !isApple()

/** From another address, Web Audio hands on nothing but silence. */
const isForeign = src => { try { const u = new URL(src, globalThis.location?.href); return u.protocol !== 'blob:' && u.origin !== globalThis.location.origin } catch { return true } }

const detours = new WeakMap() // audio element -> { context, gain }; it may outlive a book (see jellyfin.js)

export class Boost {
    #audio
    #level = 1
    #waiting = null // a context that is not running yet
    #onSilent
    #timer = 0
    #closed = false
    #gone = new AbortController()

    /** @param {{onSilent?:()=>void}} [o]  the sound was taken away by the device while it should have been playing */
    constructor(audio, { onSilent = () => {} } = {}) {
        this.#audio = audio
        this.#onSilent = onSilent
        audio.addEventListener('loadstart', () => this.#join(), { signal: this.#gone.signal })
        const had = detours.get(audio)
        if (had) { had.gain.gain.value = 1; had.context.onstatechange = () => this.#check() }
    }

    get level() { return this.#level }
    get active() { return detours.has(this.#audio) }

    /** Call it from the tap that asks for it. */
    set(level) {
        this.#level = checkBoost(level)
        const d = detours.get(this.#audio)
        if (d) d.gain.gain.setTargetAtTime(this.#level, d.context.currentTime, 0.05)
        else this.wake()
    }

    /** Before every start of the narration, still within the tap. */
    wake() {
        const d = detours.get(this.#audio)
        if (d) { if (d.context.state !== 'running') d.context.resume().catch(() => {}); return }
        if (this.#level === 1 || !canBoost()) return
        try {
            const context = this.#waiting ??= new AudioContext({ latencyHint: 'playback' })
            context.onstatechange = () => this.#join()
            if (context.state === 'running') this.#join()
            else context.resume().catch(() => {}) // not allowed yet: the next tap asks again, the sound stays as it is
        } catch { this.#waiting = null }
    }

    #join() {
        const context = this.#waiting
        if (this.#closed || !context || context.state !== 'running' || detours.has(this.#audio)) return
        const from = this.#audio.getAttribute('src')
        if (!from || isForeign(from)) return
        this.#waiting = null
        const gain = context.createGain(), limit = context.createDynamicsCompressor()
        // quiet passages are lifted; what would be too loud is held just below the top instead of being torn
        for (const [k, v] of Object.entries({ threshold: -6, knee: 4, ratio: 20, attack: 0.003, release: 0.2 })) limit[k].value = v
        gain.gain.value = this.#level
        context.createMediaElementSource(this.#audio).connect(gain).connect(limit).connect(context.destination)
        detours.set(this.#audio, { context, gain, limit })
        context.onstatechange = () => this.#check()
    }

    /** The device has stopped Web Audio: try to go on, and if that does not work, do not pretend to play. */
    #check() {
        const { context } = detours.get(this.#audio) ?? {}
        clearTimeout(this.#timer)
        if (this.#closed || !context || context.state === 'running' || this.#audio.paused) return
        context.resume().catch(() => {})
        this.#timer = setTimeout(() => { if (!this.#closed && context.state !== 'running' && !this.#audio.paused) this.#onSilent() }, 1500)
    }

    /** @param {{keep?:boolean}} [o]  keep: the next book uses the same audio element */
    destroy({ keep = false } = {}) {
        this.#closed = true
        this.#gone.abort()
        clearTimeout(this.#timer)
        this.#waiting?.close().catch(() => {})
        const d = detours.get(this.#audio)
        if (!d) return
        d.context.onstatechange = null
        d.gain.gain.value = 1
        if (keep) return
        detours.delete(this.#audio)
        d.context.close().catch(() => {})
    }

    /** For tests and support. */
    get detour() { return detours.get(this.#audio) ?? null }
}
