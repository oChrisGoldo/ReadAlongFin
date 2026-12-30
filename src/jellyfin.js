// Jellyfin Web media-player plugin.
//
// Extension point (verified in jellyfin-web v12.4 source):
//   src/index.jsx loadPlugins() -> pluginManager.loadPlugin(name) for every name in
//   web/config.json "plugins". A name that exists on `window` must be an (async) function
//   returning a class; it is constructed with { events, loading, playbackManager,
//   ServerConnections, appRouter, ... }. Media players are sorted by `priority`
//   ascending and the first whose canPlayItem() accepts the item is used
//   (playbackmanager.js getPlayer). The stock book player has priority 1, so 0 wins
//   for EPUBs while every other media type is untouched.
//
// Audiobooks take another way through Jellyfin than books. It treats them like music: play(streamInfo), the
// real time in milliseconds, 'timeupdate' / 'pause' / 'unpause' / 'stopped', and afterwards the next item of
// the queue. Music has the same media type and stays with Jellyfin's own player.

// The player class is tiny and has no static dependency on the reader, so the head-
// injected stub (src/player-entry.js) can register it on every page load and fetch the
// reader bundle only when a book is actually opened.

import { NowPlaying } from './nowplaying.js'

export const PLAYER_ID = 'readalongfin'
const isAudiobook = item => item?.Type === 'AudioBook'

/** @param {{ loadApi: () => Promise<{openReader, openRemote, JellyfinStore}> }} o */
export function createPlayerClass({ loadApi }) {
    return class ReadAlongFinPlayer {
        constructor(deps = {}) {
            this.name = 'ReadAlongFin'
            this.type = 'mediaplayer'
            this.id = PLAYER_ID
            this.priority = 0
            this.isLocalPlayer = true
            this.deps = deps
            this.progress = 0
            this._at = 0         // audiobooks: milliseconds, also after closing, when Jellyfin asks for the last place
            this._ended = false
            this._reader = null
            this._host = null
            this._onPop = this._onPop.bind(this)
        }

        canPlayMediaType(mediaType) {
            return ['book', 'audio'].includes((mediaType || '').toLowerCase())
        }

        canPlayItem(item) {
            if (window.localStorage?.getItem('readalongfin:disabled') === '1') return false
            if (this._bypass && item?.Id === this._bypass) return false // handed to the stock reader
            const config = globalThis.ReadAlongFinConfig
            if (isAudiobook(item)) return !!config?.server && config.audiobooks !== false
            const path = item?.Path || ''
            return /\.epub$/i.test(path) || (item?.Container || '').toLowerCase() === 'epub'
        }

        async play(options) {
            if (isAudiobook(options.item)) return this._playAudiobook(options)
            const { events: Events, loading } = this.deps
            const item = options.items[0]
            this.item = item
            this.progress = 0
            // Same contract as the stock book player: Jellyfin Web 12.x hands books straight to
            // player.play() and its playbackManager then reads player.streamInfo to decide whether
            // 'pause'/'stopped' produce progress/stop reports (UserData resume position, Continue Reading)
            this.streamInfo = { started: true, ended: false, item, mediaSource: { Id: item.Id } }
            loading?.show()
            try {
                await this._teardown()
                await this._open(item, options)
                Events?.trigger(this, 'playing')
            } catch (e) {
                await this._teardown()
                if (e?.closed) { Events?.trigger(this, 'stopped', [{ src: item }]); return }
                return await this._useStockReader(item, options, e)
            } finally {
                loading?.hide()
            }
        }

        /**
         * Jellyfin waits for this promise, and then takes this player for the current one. So a failure must
         * not be reported here; it is answered right after that.
         */
        async _playAudiobook(options) {
            const { events: Events, loading, playbackManager, toast } = this.deps
            const { item } = options, startPositionTicks = options.playerStartPositionTicks || 0
            this.item = item
            this._at = startPositionTicks / 1e4
            this._ended = false
            try {
                await this._teardown()
                await this._landed
                await this._open(item, { startPositionTicks })
                Events?.trigger(this, 'playing')
                setTimeout(() => this._now?.refresh(), 50) // Jellyfin writes its own title when it takes over
            } catch (e) {
                await this._teardown()
                setTimeout(async () => {
                    if (playbackManager) playbackManager._playNextAfterEnded = false
                    Events?.trigger(this, 'stopped', [{ src: item }])
                    if (e?.closed) return
                    if (!e?.standard) {
                        console.error('[ReadAlongFin] could not open audiobook', e)
                        toast?.('The listening screen could not open this audiobook. Using the standard player.')
                    }
                    this._bypass = item.Id
                    try { await playbackManager?.play({ items: [item], startPositionTicks }) }
                    finally { this._bypass = null }
                })
            } finally { loading?.hide() }
        }

        /** Jellyfin hears what the narration does; it reports to the server and to remote controls. */
        _followAudiobook(reader) {
            const tell = what => this.deps.events?.trigger(this, what)
            const { engine } = reader
            let playing = engine.playing, told = 0
            engine.addEventListener('time', e => {
                if (!e.detail) return
                this._at = e.detail.global * 1000
                if (Date.now() - told > 1000) { told = Date.now(); tell('timeupdate') }
            })
            engine.addEventListener('state', e => {
                if (e.detail.playing === playing) return
                playing = e.detail.playing
                if (playing) this._ended = false // back from the end
                tell(playing ? 'unpause' : 'pause')
                this._now?.refresh() // Jellyfin has just written over the lock screen
            })
            engine.addEventListener('ended', async () => {
                this._ended = true
                this._at = this.duration()
                // nothing waits in Jellyfin's queue, but the series goes on: stay, with the next book on the screen
                if (!this.deps.playbackManager?.getNextItem?.() && await reader.offersNext()) return
                if (this._reader === reader && this._ended) reader.close() // Jellyfin marks it as played and goes on with its queue
            })
        }

        /** The next book of a series, from the card at the end. */
        async _openNext(id) {
            const { ServerConnections, playbackManager } = this.deps, api = ServerConnections.getApiClient(this.item.ServerId)
            const item = await api.getItem(api.getCurrentUserId(), id)
            await this._reader?.close()
            await this._landed
            await playbackManager.play({ items: [item], startPositionTicks: item.UserData?.PlaybackPositionTicks || 0 })
        }

        /** Anything that stops our reader from opening ends in Jellyfin's own reader, not in a dead end. What no reader can open is said. */
        async _useStockReader(item, options, reason) {
            const { events: Events, playbackManager, toast } = this.deps
            if (!reason?.standard) console.error('[ReadAlongFin] could not open book', reason)
            Events?.trigger(this, 'stopped', [{ src: item }])
            if (reason?.unreadable || !playbackManager?.play) {
                toast?.(`Could not open this book: ${reason?.message ?? reason}`)
                return
            }
            if (!reason?.standard) toast?.('The read-along reader could not open this book. Using the standard reader.')
            this._bypass = item.Id
            try { return await playbackManager.play({ items: [item], startPositionTicks: options.startPositionTicks }) }
            finally { this._bypass = null }
        }

        async _open(item, options) {
            const { loading, ServerConnections } = this.deps
            const { openReader, openRemote, openAudiobook, storeStartingAt, people, bookName, notesOf, JellyfinStore } = await loadApi()
            const api = ServerConnections.getApiClient(item.ServerId), audiobook = isAudiobook(item)
            const url = api.getUrl(`Items/${item.Id}/Download`)
            const headers = { Authorization: `MediaBrowser Token="${api.accessToken()}"` }
            const { playbackManager } = this.deps
            const tag = item.ImageTags?.Primary
            const image = tag ? api.getUrl(`Items/${item.Id}/Images/Primary`, { maxHeight: 800, tag }) : undefined
            // before anything is reported: Jellyfin's own notification would come first otherwise
            const now = this._now = new NowPlaying({
                playbackManager, item,
                isOurs: p => {
                    if (!this._reader?.controls) return false
                    const current = p ?? playbackManager?.getCurrentPlayer?.()
                    return !current || current === this || !p && this._reader.engine.started // music may be playing on behind the book
                },
                image,
                commands: Object.fromEntries(['play', 'pause', 'playPause', 'back', 'forward', 'previousChapter', 'nextChapter', 'seekChapter']
                    .map(name => [name, arg => this._reader?.controls?.[name](arg)])),
            })
            const host = document.createElement('div')
            host.id = 'readAlongFin'
            host.setAttribute('role', 'dialog')
            host.setAttribute('aria-label', item.Name || 'Reader')
            document.body.append(host)
            this._host = host
            history.pushState({ ...(history.state ?? {}), readAlongFin: item.Id }, '')
            window.addEventListener('popstate', this._onPop)
            loading?.hide() // from here on the reader shows its own progress, with a way out
            let left = false
            const leave = new Promise((_, reject) => {
                this._leave = how => { left = true; reject(Object.assign(new Error('left while opening'), { [how]: true })) }
            })
            const opening = (async () => {
                const streaming = this._streaming(api, item, headers)
                const places = new JellyfinStore(api, item.Id)
                let its
                if (audiobook) {
                    const all = api.getItem(api.getCurrentUserId(), item.Id) // chapters, people and the newest place
                    const loader = Promise.all([all, streaming]).then(([full, s]) => openAudiobook(full, s))
                    const start = async () => {
                        const { UserData: u, RunTimeTicks } = await all
                        return { track: (await loader).track, ticks: options.startPositionTicks, known: u?.PlaybackPositionTicks > 0, lastPlayed: u?.LastPlayedDate, duration: RunTimeTicks / 1e7 }
                    }
                    its = { loader, title: bookName(item.Name), store: storeStartingAt(places, start), textless: true, autoplay: true, byline: all.then(people),
                        audio: this._audio ??= new Audio() } // allowed to play once, allowed for the next in the queue
                } else its = {
                    loader: openRemote(url, { headers }).then(async l => { const s = await streaming; if (s) l.attachStreaming(s); return l }),
                    title: item.Name, store: places,
                    startFraction: (options.startPositionTicks || 0) / 1e7,
                    onProgress: f => this._reportProgress(f),
                }
                const reader = await openReader({
                    host, ...its, cover: image, notes: notesOf(api, globalThis.ReadAlongFinConfig?.server, item.Id),
                    onNowPlaying: n => n ? now.update(n) : now.close(),
                    onClose: f => { this.progress = f; if (!left) this._closedByReader() },
                    onLeave: how => this._leave?.(how),
                    onOpenNext: this.deps.playbackManager?.play ? id => this._openNext(id) : undefined,
                })
                if (left) await reader.close() // finished after the user had already gone
                else if (audiobook) this._followAudiobook(reader)
                return reader
            })()
            try { this._reader = await Promise.race([opening, leave]) }
            finally { this._leave = null; opening.catch(() => {}) }
        }

        /** Ask the server plugin (if it is installed) which narration files it can stream. */
        async _streaming(api, item, headers) {
            const root = globalThis.ReadAlongFinConfig?.server
            if (!root) return null
            try {
                const res = await fetch(api.getUrl(`${root}/Items/${item.Id}/Info`), { headers, signal: AbortSignal.timeout(8000) })
                if (!res.ok) return null
                const { tracks } = await res.json()
                // <audio> cannot send headers, so the token goes in the address, as in Jellyfin's own player
                const audio = more => api.getUrl(`${root}/Items/${item.Id}/Audio`, { ...more, ApiKey: api.accessToken() })
                return {
                    tracks, urlFor: path => audio({ path }),
                    partsFor: async (path, cuts, free = []) => {
                        const r = await fetch(api.getUrl(`${root}/Items/${item.Id}/Parts`, { path, cuts: cuts.join(','), ...free.length ? { free: free.join(',') } : {} }), { headers, signal: AbortSignal.timeout(8000) })
                        if (!r.ok) return null
                        const { parts, v } = await r.json()
                        // `first`: the index of the part (about 4 bytes per frame) and a few seconds of sound
                        return parts.map(p => ({ from: p.from, to: p.to, first: Math.round((p.b - p.a) * 4.3) + 120000, url: audio({ path, a: p.a, b: p.b, ...v ? { v } : {} }) }))
                    },
                }
            } catch { return null }
        }

        _reportProgress(fraction) {
            this.progress = fraction
            clearTimeout(this._progressTimer)
            // same convention as the stock book player: 'pause' makes playbackManager
            // report currentTime()/duration() == fraction of the book to the server
            this._progressTimer = setTimeout(() => this.deps.events?.trigger(this, 'pause'), 1500)
        }

        _onPop(e) {
            if (e.state?.readAlongFin === this.item?.Id) return
            if (e === this._late) return history.pushState({ ...(history.state ?? {}), readAlongFin: this.item?.Id }, '') // nobody pressed Back: see _stepBack
            if (this._reader) this._reader.close()
            else this._leave?.('closed')
        }

        _closedByReader() {
            window.removeEventListener('popstate', this._onPop)
            this._stepBack()
            this._host?.remove()
            this._host = null
            this._reader = null
            // closed by hand is not the end: the next one in the queue must not start
            if (isAudiobook(this.item) && !this._ended && this.deps.playbackManager) this.deps.playbackManager._playNextAfterEnded = false
            this.deps.events?.trigger(this, 'stopped', [{ src: this.item }])
        }

        /** Take back the history entry that Back would have used. It lands later, and must not close what is opened then. */
        _stepBack() {
            if (history.state?.readAlongFin !== this.item?.Id) return
            this._landed = new Promise(r => {
                // on a slow device it lands when another book is open already: then it is not for that one
                const landed = e => { this._late = e; r() }
                window.addEventListener('popstate', landed, { once: true })
                setTimeout(r, 500)
                setTimeout(() => window.removeEventListener('popstate', landed), 5000) // it does not land at all when somebody goes elsewhere meanwhile
            })
            history.back()
        }

        async _teardown() {
            clearTimeout(this._progressTimer)
            if (!this._reader) this._now?.close() // opening did not finish
            if (this._reader) await this._reader.close()
            else if (this._host) {
                // opening did not finish
                window.removeEventListener('popstate', this._onPop)
                this._stepBack()
                await this._landed // the stock reader opens a dialog that a late popstate would close
            }
            this._host?.remove()
            this._host = null
            this._reader = null
        }

        async stop() { if (this._reader) await this._reader.close(); else await this._teardown() }
        destroy() { }
        currentItem() { return this.item }
        currentSrc() { return this.item ? `readalongfin:${this.item.Id}` : null }
        // Of a book Jellyfin saves the place in the text, as a fraction. A time coming in is a seek from the lock
        // screen or a remote control, in milliseconds of the chapter that was shown there.
        currentTime(milliseconds) {
            if (isAudiobook(this.item)) return milliseconds == null ? this._at : this._reader?.seekTo(milliseconds / 1000)
            if (milliseconds == null) return this.progress * 1000
            this._reader?.controls?.seekChapter(milliseconds / 1000)
        }
        pause() { this._reader?.controls?.pause() }
        unpause() { return this._reader?.controls?.play() }
        playPause() { return this._reader?.controls?.playPause() }
        rewind() { this._reader?.controls?.back() }
        fastForward() { this._reader?.controls?.forward() }
        duration() { return isAudiobook(this.item) ? (this.item.RunTimeTicks || 0) / 1e4 : 1000 }
        getPlaybackRate() { return this._reader?.engine?.rate ?? 1 }
        getBufferedRanges() { return [{ start: 0, end: 10000000 }] }
        volume() { return 100 }
        isMuted() { return false }
        paused() { const e = this._reader?.engine; return isAudiobook(this.item) ? !e?.playing : !!e?.started && !e.playing }
        seekable() { return true }
        canSetAudioStreamIndex() { return false }
        setAudioStreamIndex() { }
        setSubtitleStreamIndex() { }
        /** Jellyfin builds an address for music from this, also for audiobooks; ours come from the plugin. */
        getDeviceProfile() {
            return Promise.resolve({ DirectPlayProfiles: [], CodecProfiles: [], TranscodingProfiles: [{ Type: 'Audio', Context: 'Streaming', Container: 'mp3', AudioCodec: 'mp3', Protocol: 'http' }] })
        }
    }
}
