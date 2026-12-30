// Reading-position persistence.
//
// A position is screen-size independent:
//   { v: 1, cfi, fraction, speed, boost, narration: { track, time, entry }, updated }
// `narration` (audio track + seconds) is canonical for read-along books; the EPUB CFI
// is canonical for text-only books; `fraction` is only a coarse fallback.
//
// Versions meet here: a phone can keep an old page open for weeks after the server was updated, and people go
// back to an older version. Therefore:
//   - A field never changes its meaning. A later version adds fields (and may raise `v`); an older one reads
//     what it knows and ignores the rest.
//   - Every new kind of data (bookmarks, highlights …) gets a record of its own, with its own id. Jellyfin
//     replaces a record as a whole, and version 0.4.0 sends back nothing but the place.

export const POSITION_VERSION = 1

export function normalizePosition(p) {
    if (!p || typeof p !== 'object' || !(Number.isInteger(p.v) && p.v >= 1)) return null
    const out = { v: POSITION_VERSION, updated: typeof p.updated === 'string' ? p.updated : null }
    if (typeof p.cfi === 'string' && p.cfi.startsWith('epubcfi(') && p.cfi.length < 2048) out.cfi = p.cfi
    if (Number.isFinite(p.speed) && p.speed >= 0.25 && p.speed <= 5) out.speed = p.speed
    if (Number.isFinite(p.boost) && p.boost > 1 && p.boost <= 4) out.boost = p.boost
    if (Number.isFinite(p.fraction)) out.fraction = Math.min(1, Math.max(0, p.fraction))
    const n = p.narration
    if (n && typeof n.track === 'string' && Number.isFinite(n.time) && n.time >= 0)
        out.narration = { track: n.track.slice(0, 1024), time: n.time,
            entry: typeof n.entry === 'string' ? n.entry.slice(0, 1024) : null }
    return out
}

const timeOf = p => Date.parse(p?.updated ?? '') || 0

/** Newest of several candidate positions (e.g. local cache vs. server). */
export function newest(...positions) {
    return positions.map(normalizePosition).filter(Boolean)
        .sort((a, b) => timeOf(b) - timeOf(a))[0] ?? null
}

export class LocalStore {
    constructor(key) { this.key = `gold-readalong:pos:${key}` }
    async load() {
        try { return normalizePosition(JSON.parse(localStorage.getItem(this.key))) } catch { return null }
    }
    async save(pos) {
        try { localStorage.setItem(this.key, JSON.stringify(pos)) } catch { /* private mode */ }
    }
}

/**
 * Per-user position stored on the Jellyfin server, so it follows the account to
 * every device. Uses Jellyfin's DisplayPreferences API (CustomPrefs are free-form
 * per user + id + client) — no server plugin required. A local copy covers offline
 * moments and is reconciled by timestamp.
 */
// Jellyfin adds these to every record it hands out; sent back, they would be stored as home page settings
const JELLYFINS_OWN = /^(homesection|landing-|chromecastVersion|skip(Forward|Back)Length|enableNextVideoInfoOverlay|tvhome|dashboardTheme)/i

export class JellyfinStore {
    static CLIENT = 'GoldReadAlong'
    #api
    #prefsId
    #local
    #lastSent = ''
    #known = false // the server's record has been seen since the book was opened
    #others = {}   // what else is in it: not ours, so it goes back as it came
    #base = 0      // when the place was saved that this reader started from
    constructor(apiClient, itemId) {
        this.#api = apiClient
        this.#prefsId = `goldreadalong-${itemId}`
        this.#local = new LocalStore(`${apiClient.serverId?.() ?? 'server'}:${apiClient.getCurrentUserId()}:${itemId}`)
    }
    async #read() {
        const dto = await this.#api.getDisplayPreferences(this.#prefsId, this.#api.getCurrentUserId(), JellyfinStore.CLIENT)
        const { position, ...others } = dto?.CustomPrefs ?? {}
        this.#others = Object.fromEntries(Object.entries(others).filter(([k]) => !JELLYFINS_OWN.test(k)))
        this.#known = true
        try { return normalizePosition(JSON.parse(position ?? 'null')) } catch { return null }
    }
    async load() {
        const remote = await this.#read().catch(() => null) // no connection
        const p = newest(remote, await this.#local.load())
        this.#base = timeOf(p)
        return p
    }
    /** The server did not answer when the book was opened, so there may be a newer place there. */
    get unsure() { return !this.#known }
    /** Asks again; throws as long as there is no answer. Returns the server's place if that is newer. */
    async recheck() {
        const remote = await this.#read()
        return timeOf(remote) > this.#base ? remote : null
    }
    async save(pos, { leaving = false } = {}) {
        await this.#local.save(pos)
        if (!this.#known) { // never write over something that has not been seen
            if (leaving) return
            throw new Error('the server has not answered yet')
        }
        const json = JSON.stringify(pos)
        if (json === this.#lastSent) return
        this.#lastSent = json
        const dto = {
            Id: this.#prefsId, Client: JellyfinStore.CLIENT,
            CustomPrefs: { ...this.#others, position: json },
            SortBy: 'SortName', SortOrder: 'Ascending', RememberIndexing: false, RememberSorting: false,
            PrimaryImageHeight: 0, PrimaryImageWidth: 0, ScrollDirection: 'Horizontal',
            ShowBackdrop: false, ShowSidebar: false,
        }
        try {
            if (leaving) {
                await fetch(this.#api.getUrl(`DisplayPreferences/${encodeURIComponent(this.#prefsId)}`, { userId: this.#api.getCurrentUserId(), client: JellyfinStore.CLIENT }), {
                    method: 'POST', keepalive: true, body: JSON.stringify(dto),
                    headers: { 'Content-Type': 'application/json', Authorization: `MediaBrowser Token="${this.#api.accessToken()}"` },
                })
            } else await this.#api.updateDisplayPreferences(this.#prefsId, dto, this.#api.getCurrentUserId(), JellyfinStore.CLIENT)
        } catch (e) {
            this.#lastSent = '' // retry next time
            throw e
        }
    }
}
