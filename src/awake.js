// Phones dim and switch off a screen that nobody touches. Somebody who reads along does not touch it for an hour.
// While the narration plays on a visible page, the screen is held on. Two ways:
//   - The Screen Wake Lock API: made for this, but browsers offer it only on pages with HTTPS.
//   - Everywhere else a video. Browsers keep the screen on for a video that is seen, and Jellyfin at home is mostly
//     plain HTTP. Ours is one still picture without a sound: a live stream, because Firefox takes only those without
//     sound seriously, and as large as the reader, because older Chromium asks for that. Nobody sees it, it needs no
//     decoding, and without a sound it does not touch the lock screen or the media keys.
// The power button works as always.

export class Awake {
    #host
    #nav
    #doc
    #wanted = false
    #closed = false
    #lock = null
    #asking = false
    #since = 0 // when the lock was given
    #video = null
    #seen = () => this.#update()

    /** @param {{append:(e:Element)=>void}} host  where the video goes: something that covers the whole reader */
    constructor(host, { nav = navigator, doc = document } = {}) {
        this.#host = host
        this.#nav = nav
        this.#doc = doc
        doc.addEventListener('visibilitychange', this.#seen)
    }

    /** How the screen is held at the moment, for tests and support. */
    get how() { return this.#lock ? 'lock' : this.#video ? 'video' : null }

    /** Call it from the tap that starts the narration, and whenever that may have changed. */
    set(wanted) {
        this.#wanted = !!wanted && !this.#closed
        this.#update()
    }

    destroy() {
        this.#closed = true
        this.set(false)
        this.#doc.removeEventListener('visibilitychange', this.#seen)
    }

    get #now() { return this.#wanted && this.#doc.visibilityState !== 'hidden' }

    #update() {
        if (!this.#now) {
            this.#lock?.release().catch(() => {})
            this.#lock = null
            this.#endVideo()
        } else if (!this.#lock && !this.#video && !this.#asking) this.#hold()
    }

    async #hold() {
        if (!this.#nav.wakeLock?.request) return this.#playVideo()
        this.#asking = true
        let lock = null
        try { lock = await this.#nav.wakeLock.request('screen') } catch { /* not allowed here, or the page has just been hidden */ }
        this.#asking = false
        if (!this.#now) return void lock?.release().catch(() => {})
        if (!lock) return this.#playVideo()
        this.#lock = lock
        this.#since = Date.now()
        lock.addEventListener('release', () => this.#lost(lock), { once: true })
        if (lock.released) this.#lost(lock)
    }

    /** The browser takes the lock away when the page is hidden, and sometimes for reasons of its own. */
    #lost(lock) {
        if (this.#lock !== lock) return
        this.#lock = null
        if (this.#now && Date.now() - this.#since < 1000) this.#playVideo() // do not quarrel with it
        else this.#update()
    }

    #playVideo() {
        try {
            const canvas = this.#doc.createElement('canvas')
            canvas.width = canvas.height = 16
            const pen = canvas.getContext('2d'), stream = canvas.captureStream?.()
            if (!stream) return
            const v = this.#video = this.#doc.createElement('video')
            v.className = 'awake'
            v.muted = true
            for (const [k, x] of [['muted', ''], ['playsinline', ''], ['disablepictureinpicture', ''], ['disableremoteplayback', ''], ['aria-hidden', 'true'], ['tabindex', '-1']]) v.setAttribute(k, x)
            v.srcObject = stream
            this.#host.append(v)
            pen.fillRect(0, 0, 16, 16) // the stream hands on what is drawn from now on
            v.play().catch(() => {}) // without a sound it is always allowed
        } catch { this.#endVideo() }
    }

    #endVideo() {
        const v = this.#video
        this.#video = null
        if (!v) return
        v.pause()
        for (const t of v.srcObject?.getTracks() ?? []) t.stop()
        v.srcObject = null
        v.remove()
    }
}
