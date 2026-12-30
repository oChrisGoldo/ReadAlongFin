// Lock screen, headphones, car: tells the system what is being read and takes its commands.
//
// Jellyfin Web has all the plumbing, but knows nothing about narration: to it a book is a page number.
//   - Browsers: navigator.mediaSession. Its buttons belong to Jellyfin; they are borrowed while a book is
//     open and given back afterwards, or the media keys would stop working for films and music.
//   - Jellyfin's Android app has no mediaSession in its web view. Instead it shows a notification fed by
//     NativeShell.updateMediaSession(), and sends every button, a pulled-out headphone plug and a lost
//     Bluetooth connection to playbackManager. Jellyfin's remote control ends up there as well.
// playbackManager would drop all of it: it hands books to their player without making that the current one
// (playOther() in playbackmanager.js). So its commands are answered here while a book is open.
// Times are those of the chapter: a bar for 16 hours is of no use on a lock screen. And they are real time, whatever
// the speed: the app counts on by itself, one second per second, and browsers are told to do the same.

const APPLE = /iP(hone|ad|od)/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1

export class NowPlaying {
    #manager
    #commands
    #item
    #image
    #session = navigator.mediaSession ?? null
    #shell = null        // the app's own function, while ours stands in for it
    #borrowed = false
    #restore = []
    #active = true       // false after closing: an add-on may still call a stand-in of ours
    #shown = ''
    #last = null

    /**
     * @param {object} o
     * @param {object} o.playbackManager  Jellyfin's
     * @param {(player?:object)=>boolean} o.isOurs  whether a command for this player (or for "the current one") is for the book
     * @param {{Id:string}} o.item
     * @param {string} [o.image]
     * @param {object} o.commands  play, pause, playPause, back, forward, previousChapter, nextChapter, seekChapter
     */
    constructor({ playbackManager, isOurs, item, image, commands }) {
        this.#manager = playbackManager
        this.#commands = commands
        this.#item = item
        this.#image = image
        const c = commands
        const answers = {
            pause: c.pause, unpause: c.play, playPause: c.playPause, rewind: c.back, fastForward: c.forward,
            nextTrack: c.nextChapter, previousTrack: c.previousChapter, // there is no next item, but a next chapter
            seekMs: ms => c.seekChapter(ms / 1000),
            stop: c.pause, // a stop button must not close the book
        }
        const active = () => this.#active
        for (const [name, run] of Object.entries(answers)) {
            const original = playbackManager?.[name]
            if (typeof original !== 'function') continue
            const own = Object.hasOwn(playbackManager, name)
            const standIn = playbackManager[name] = function (...args) {
                const player = name === 'seekMs' ? args[1] : args[0]
                // Jellyfin itself stops a player by name: that is meant
                return active() && isOurs(player) && !(name === 'stop' && player) ? run(...args) : original.apply(this, args)
            }
            this.#restore.push(() => {
                if (playbackManager[name] !== standIn) return // an add-on put its own on top of ours: leave it
                if (own) playbackManager[name] = original; else delete playbackManager[name]
            })
        }
        const shell = globalThis.NativeShell
        if (!this.#session && typeof shell?.updateMediaSession === 'function') {
            const original = shell.updateMediaSession
            this.#shell = info => original.call(shell, info)
            // Jellyfin's own reports would show a book of one second
            const standIn = shell.updateMediaSession = info => { if (!active()) original.call(shell, info) }
            this.#restore.push(() => { if (shell.updateMediaSession === standIn) shell.updateMediaSession = original })
        }
    }

    /** @param {{title:string, book:string, author:string, chapter:number, position:number, duration:number, paused:boolean}} n */
    update(n) {
        this.#last = n
        const position = Math.min(Math.max(0, n.position), n.duration)
        if (this.#shell) {
            this.#shown = 'app'
            this.#shell({
                action: 'timeupdate', isLocalPlayer: true,
                itemId: `${this.#item.Id}-${n.chapter}`, // the app takes over a new title only with a new id
                title: n.title, artist: n.book, album: n.author, imageUrl: this.#image,
                duration: Math.round(n.duration * 1000), position: Math.round(position * 1000),
                canSeek: true, isPaused: n.paused,
            })
            return
        }
        const s = this.#session
        if (!s) return
        if (!this.#borrowed) this.#borrow()
        const key = `${n.chapter}|${n.title}`
        if (this.#shown !== key || s.metadata?.title !== n.title) {
            this.#shown = key
            s.metadata = new MediaMetadata({ title: n.title, artist: n.book, album: n.author, artwork: this.#image ? [{ src: this.#image }] : [] })
        }
        s.playbackState = n.paused ? 'paused' : 'playing'
        try { if (n.duration > 0) s.setPositionState?.({ duration: n.duration, position, playbackRate: 1 }) } catch { }
    }

    /** Say it again: Jellyfin has written over it. */
    refresh() { if (this.#last && this.#active) this.update(this.#last) }

    #handle(actions) {
        for (const [a, f] of Object.entries(actions)) try { this.#session.setActionHandler(a, f) } catch { } // not every browser knows every action
    }
    #borrow() {
        this.#borrowed = true
        const c = this.#commands
        this.#handle({
            play: c.play, pause: c.pause, stop: c.pause,
            seekbackward: c.back, seekforward: c.forward,
            // iPhones show either these or the two above
            previoustrack: APPLE ? null : c.previousChapter, nexttrack: APPLE ? null : c.nextChapter,
            seekto: d => c.seekChapter(d.seekTime ?? 0),
        })
    }

    close() {
        this.#active = false
        for (const undo of this.#restore.reverse()) undo()
        this.#restore = []
        if (this.#shell) {
            if (this.#shown) globalThis.NativeShell?.hideMediaSession?.()
            this.#shell = null
        }
        if (this.#borrowed) {
            this.#borrowed = false
            const m = this.#manager, has = n => typeof m?.[n] === 'function'
            // the same as Jellyfin's mediaSessionSubscriber
            this.#handle({
                play: has('unpause') ? () => m.unpause() : null, pause: has('pause') ? () => m.pause() : null, stop: has('stop') ? () => m.stop() : null,
                seekto: has('seekMs') ? d => m.seekMs((d.seekTime || 0) * 1000) : null,
                previoustrack: has('previousTrack') ? () => m.previousTrack() : null, nexttrack: has('nextTrack') ? () => m.nextTrack() : null,
                seekbackward: !APPLE && has('rewind') ? () => m.rewind() : null, seekforward: !APPLE && has('fastForward') ? () => m.fastForward() : null,
            })
            this.#session.metadata = null
            this.#session.playbackState = 'none'
        }
    }
}
