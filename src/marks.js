// Bookmarks, highlights and notes of one person in one book.
//
// The device answers at once and keeps a copy; the server has the master and brings them to other devices.
// Every mark travels alone, with the time of its last change, so two devices never overwrite each other's
// work. What could not be sent waits here, also when the book is closed, and goes out the next time.
// A mark is kept exactly as it came: a later version may add fields that this one does not know.

/** Marker colors: strong enough on paper, quiet enough on black. */
export const MARKERS = { yellow: '#f0b429', green: '#4caf6e', blue: '#4596e6', pink: '#e4608f' }
export const COLORS = Object.keys(MARKERS)
export const NOTE_LIMIT = 4000, QUOTE_LIMIT = 500
const PREFIX = 'gold-readalong:marks:'
const RETRY = [5e3, 20e3, 60e3, 300e3]

const isId = v => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v)
const text = v => typeof v === 'string' ? v : ''
const time = m => Date.parse(m?.updated ?? '') || 0
/** crypto.randomUUID() exists only on https pages, and most Jellyfin servers at home are plain http. */
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')

/** A mark as the reader can use it, or null: damaged, or of a kind this version does not know. */
export function checkMark(m) {
    if (!m || typeof m !== 'object' || !isId(m.id) || m.deleted || !['bookmark', 'highlight'].includes(m.kind)) return null
    const s = m.spot && typeof m.spot === 'object' ? m.spot : {}
    const spot = { fraction: Number.isFinite(s.fraction) ? Math.min(1, Math.max(0, s.fraction)) : 0 }
    if (Number.isFinite(s.seconds) && s.seconds >= 0) spot.seconds = s.seconds
    if (text(s.cfi).startsWith('epubcfi(')) spot.cfi = s.cfi
    if (typeof s.narration?.track === 'string' && Number.isFinite(s.narration.time)) spot.narration = { track: s.narration.track, time: s.narration.time, entry: text(s.narration.entry) || null }
    return { id: m.id, kind: m.kind, created: text(m.created), updated: text(m.updated), color: COLORS.includes(m.color) ? m.color : COLORS[0],
        text: text(m.text), note: text(m.note), chapter: text(m.chapter), spot }
}

export class MarkBook extends EventTarget {
    #marks = new Map()   // id -> the mark as it came
    #unsent = new Map()  // id -> { at, gone?, refused? }
    #settled = new Set() // sent from here: an older copy in the device's storage must not send them again
    #remote
    #storage
    #key
    #sending = null
    #timer = 0
    #tries = 0
    #seen = false        // the server's list has been read
    #closed = false
    #now

    /**
     * @param {object} o
     * @param {string} o.key  server, user and book
     * @param {{list():Promise<object[]>, put(id:string, mark:object):Promise<object>, remove(id:string, at:string):Promise<void>}|null} [o.remote]
     *        errors carry `status` when the server did answer
     */
    constructor({ key, remote = null, storage = globalThis.localStorage, now = () => Date.now() }) {
        super()
        this.#key = PREFIX + key
        this.#remote = remote
        this.#storage = storage
        this.#now = now
        const had = this.#stored()
        this.#marks = had.marks
        this.#unsent = had.unsent
    }

    #stored() {
        const marks = new Map(), unsent = new Map()
        try {
            const f = JSON.parse(this.#storage.getItem(this.#key) ?? 'null')
            for (const m of Array.isArray(f?.marks) ? f.marks : []) if (isId(m?.id)) marks.set(m.id, m)
            for (const [id, u] of Object.entries(f?.unsent ?? {})) if (isId(id) && (u?.gone || marks.has(id))) unsent.set(id, { at: text(u.at), ...u.gone ? { gone: true } : {} })
        } catch { /* damaged: the server has the rest */ }
        return { marks, unsent }
    }
    #keep() {
        // the same book may be open in another tab: what waits there must not be lost
        const other = this.#stored()
        for (const [id, u] of other.unsent) if (!this.#unsent.has(id) && !this.#settled.has(id)) {
            this.#unsent.set(id, u)
            if (u.gone) this.#marks.delete(id); else this.#marks.set(id, other.marks.get(id))
        }
        try {
            if (!this.#marks.size && !this.#unsent.size) this.#storage.removeItem(this.#key)
            else this.#storage.setItem(this.#key, JSON.stringify({ v: 1, marks: [...this.#marks.values()], unsent: Object.fromEntries(this.#unsent) }))
        } catch { /* full or private: the server still gets them */ }
    }
    #changed() { this.#keep(); this.dispatchEvent(new Event('change')) }

    /** In the order of the book. */
    get list() {
        return [...this.#marks.values()].map(checkMark).filter(Boolean)
            .sort((a, b) => a.spot.fraction - b.spot.fraction || (a.spot.seconds ?? 0) - (b.spot.seconds ?? 0) || a.created.localeCompare(b.created))
    }
    get(id) { return checkMark(this.#marks.get(id)) }
    /** How many changes the server does not have yet; without a server part that is not worth a word. */
    get waiting() { return this.#remote ? this.#unsent.size : 0 }

    add(mark) {
        const at = new Date(this.#now()).toISOString(), id = newId()
        this.#marks.set(id, { ...mark, id, created: at, updated: at })
        this.#queue(id, { at })
        return id
    }
    edit(id, changes) {
        const m = this.#marks.get(id)
        if (!m) return
        const at = this.#after(m)
        this.#marks.set(id, { ...m, ...changes, updated: at })
        this.#queue(id, { at })
    }
    /** @returns {object|null} what was removed, for restore() */
    remove(id) {
        const m = this.#marks.get(id)
        if (!m) return null
        this.#marks.delete(id)
        this.#queue(id, { at: this.#after(m), gone: true })
        return m
    }
    restore(m) {
        const at = this.#after({ updated: this.#unsent.get(m.id)?.at ?? m.updated })
        this.#marks.set(m.id, { ...m, updated: at })
        this.#queue(m.id, { at })
    }
    /** Later than the mark's last change, even where this device's clock is slow. */
    #after(m) { return new Date(Math.max(this.#now(), time(m) + 1)).toISOString() }
    #queue(id, entry) {
        this.#unsent.set(id, entry)
        this.#settled.delete(id)
        this.#changed()
        this.#tries = 0
        this.sync()
    }

    /** Fetch, merge and send. Never rejects; it tries again by itself. */
    sync() {
        if (!this.#remote || this.#closed) return Promise.resolve()
        clearTimeout(this.#timer)
        return this.#sending ??= this.#exchange().then(() => { this.#tries = 0 }, () => {
            if (this.#closed) return
            this.#timer = setTimeout(() => this.sync(), RETRY[Math.min(this.#tries++, RETRY.length - 1)])
        }).finally(() => { this.#sending = null })
    }
    async #exchange() {
        if (!this.#seen) {
            const theirs = new Map((await this.#remote.list()).filter(m => isId(m?.id)).map(m => [m.id, m]))
            this.#seen = true
            for (const id of [...this.#marks.keys()]) if (!theirs.has(id) && !this.#unsent.has(id)) this.#marks.delete(id) // deleted on another device
            for (const [id, m] of theirs) {
                const mine = this.#unsent.get(id)
                if (mine && (Date.parse(mine.at) || 0) >= time(m)) continue
                this.#unsent.delete(id)
                this.#marks.set(id, m)
            }
            this.#changed()
        }
        for (let next; next = [...this.#unsent].find(([, u]) => !u.refused);) {
            const [id, u] = next
            try {
                const answer = u.gone ? await this.#remote.remove(id, u.at) : await this.#remote.put(id, this.#marks.get(id))
                if (this.#unsent.get(id) !== u) continue // changed again in the meantime
                this.#unsent.delete(id)
                this.#settled.add(id)
                if (answer?.deleted) this.#marks.delete(id)
                else if (answer?.id === id && !u.gone) this.#marks.set(id, answer) // or a later version from another device
            } catch (e) {
                // refused for good: it stays on this device, and the reader says so
                if ([400, 403, 404, 413, 507].includes(e?.status)) u.refused = true
                else throw e
            }
            this.#changed()
        }
    }
    close() {
        this.#closed = true
        clearTimeout(this.#timer)
    }

    /** Send what is still waiting from other books. @param {(item:string)=>object} remoteFor */
    static async sendLeftovers(owner, except, remoteFor, storage = globalThis.localStorage) {
        const keys = []
        for (let i = 0; i < storage.length; i++) keys.push(storage.key(i))
        for (const k of keys) {
            if (!k?.startsWith(`${PREFIX}${owner}:`) || k === `${PREFIX}${owner}:${except}`) continue
            const item = k.slice(`${PREFIX}${owner}:`.length)
            const book = new MarkBook({ key: `${owner}:${item}`, remote: remoteFor(item), storage })
            if (book.waiting) await book.sync()
            book.close()
        }
    }
}
