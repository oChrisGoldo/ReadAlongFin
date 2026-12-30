// How long somebody listens and reads, day by day, and which books are finished.
//
// A device sends its own total for a day and a book, never a difference: a message that arrives twice, late or in
// the wrong order cannot count anything twice. What has not been sent waits on the device.

const PREFIX = 'gold-readalong:time:'
const KEEP_DAYS = 3 // after that a day is over everywhere, and only what was not sent stays here
const pad = n => String(n).padStart(2, '0')

/** The date where the reader is, not in Greenwich. */
export const dayOf = (t = new Date()) => `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
const dateOf = day => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 12) } // noon: no trouble with summer time
export const addDays = (day, n) => { const d = dateOf(day); d.setDate(d.getDate() + n); return dayOf(d) }
const isDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)
const pair = v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isFinite(n) && n >= 0) ? [...v] : [0, 0]
/** The server did answer, and the answer will not change. An expired sign-in (401) or a server that is starting (503) is not such an answer. */
const isFinal = e => [400, 403, 404, 413].includes(e?.status)
const newId = () => [...crypto.getRandomValues(new Uint8Array(10))].map(b => b.toString(16).padStart(2, '0')).join('')

export class TimeKeeper {
    #key
    #item
    #remote
    #storage
    #now
    #new = [0, 0] // seconds not yet in the storage
    #sending = null
    #memory = null // what the storage did not take (full, or switched off): it lasts as long as the page

    /**
     * @param {object} o
     * @param {string} o.owner  server and user
     * @param {string} o.item   the open book
     * @param {{time(item:string, body:object):Promise<{off?:boolean, forget?:boolean}|null>, load?():Promise<{off:boolean}>, finish(item:string, body:object):Promise<object>}} o.remote  errors carry `status` when the server did answer
     */
    constructor({ owner, item, remote, storage = globalThis.localStorage, now = () => new Date() }) {
        this.#key = PREFIX + owner
        this.#item = item
        this.#remote = remote
        this.#storage = storage
        this.#now = now
    }

    #read() {
        let f = null
        try { f = JSON.parse(this.#memory ?? this.#storage.getItem(this.#key) ?? 'null') } catch { /* damaged: begin again */ }
        const out = { v: 1, device: typeof f?.device === 'string' && /^[a-z0-9]{8,32}$/.test(f.device) ? f.device : newId(), off: f?.off === true, items: {}, finished: [] }
        for (const [item, days] of Object.entries(f?.items ?? {})) {
            const good = Object.entries(days ?? {}).filter(([d, v]) => isDay(d) && Array.isArray(v?.all))
            if (good.length) out.items[item] = Object.fromEntries(good.map(([d, v]) => [d, { all: pair(v.all), sent: pair(v.sent) }]))
        }
        for (const x of Array.isArray(f?.finished) ? f.finished : []) if (typeof x?.item === 'string' && isDay(x.on)) out.finished.push({ item: x.item, on: x.on, auto: x.auto === true })
        return out
    }
    #write(f) {
        const s = JSON.stringify(f)
        try { this.#storage.setItem(this.#key, s); this.#memory = null } catch { this.#memory = s }
    }

    /** The reader does not want a history. Remembered here too, for the times without a connection. */
    get off() { return this.#read().off }
    set off(v) {
        const f = this.#read()
        this.#write(v ? { ...f, off: true, items: {}, finished: [] } : { ...f, off: false })
        this.#new = [0, 0]
    }
    /** The history was deleted: this device must not bring its part back. A new name, so that today starts at zero as well. */
    forget() { const f = this.#read(); this.#write({ ...f, device: newId(), items: {}, finished: [] }); this.#new = [0, 0] }

    /** @param {'listen'|'read'} what */
    add(what, seconds) { if (seconds > 0) this.#new[what === 'listen' ? 0 : 1] += seconds }
    get pending() { return this.#new[0] + this.#new[1] }

    /** Into the storage: another tab may have written there meanwhile, so the new seconds are added to what is there now. */
    #settle() {
        const f = this.#read()
        if (f.off) { this.#new = [0, 0]; return f }
        if (this.pending >= 1) {
            const day = dayOf(this.#now()), days = f.items[this.#item] ??= {}, d = days[day] ??= { all: [0, 0], sent: [0, 0] }
            for (const i of [0, 1]) d.all[i] = Math.round((d.all[i] + this.#new[i]) * 10) / 10
            this.#new = [0, 0]
            this.#write(f)
        }
        return f
    }

    /** When a book opens: what waited is sent. Switched off here, it may have been switched on again on another device. */
    async wake() {
        if (this.off) try { if ((await this.#remote.load()).off === false) this.off = false } catch { /* no connection: it stays off */ }
        return this.flush()
    }

    /** Store and send. Never rejects. */
    flush() {
        const f = this.#settle()
        if (f.off || !this.#remote) return Promise.resolve()
        return this.#sending ??= this.#send(f).catch(() => {}).finally(() => { this.#sending = null })
    }
    async #send(f) {
        for (const [item, days] of Object.entries(f.items)) {
            const news = Object.entries(days).filter(([, d]) => d.all[0] > d.sent[0] || d.all[1] > d.sent[1])
            let answer = null
            if (news.length) try { answer = await this.#remote.time(item, { device: f.device, days: Object.fromEntries(news.slice(-60).map(([k, d]) => [k, d.all])) }) } catch (e) {
                if (!isFinal(e)) throw e // no connection: later. Refused, or the book is gone: asking again does not help
            }
            // switched off or deleted on another device: what is here must not come back later
            if (answer?.off) { this.off = true; return }
            if (answer?.forget) { const now = this.#read(); if (now.device === f.device) this.#write({ ...now, device: newId(), items: {} }); break }
            const now = this.#read(), mine = now.items[item], old = addDays(dayOf(this.#now()), -KEEP_DAYS)
            if (!mine || now.device !== f.device) continue
            for (const [k, d] of news) if (mine[k]) mine[k].sent = d.all
            for (const [k, d] of Object.entries(mine)) if (k < old && d.sent[0] >= d.all[0] && d.sent[1] >= d.all[1]) delete mine[k]
            if (!Object.keys(mine).length) delete now.items[item]
            this.#write(now)
        }
        for (const x of f.finished) await this.#finish(x)
    }

    /**
     * @param {boolean} auto  the reader noticed it by itself
     * @returns {Promise<{id:string, isNew:boolean}|null>}  null: it waits here, or the server knows that it was taken back before
     */
    async finish(auto) {
        const f = this.#read(), x = { item: this.#item, on: dayOf(this.#now()), auto }
        if (f.off && auto) return null
        this.#write({ ...f, finished: [...f.finished, x] })
        return this.#finish(x).catch(() => null)
    }
    async #finish(x) {
        let answer = null
        try { answer = await this.#remote.finish(x.item, { on: x.on, auto: x.auto }) } catch (e) { if (!isFinal(e)) throw e }
        const f = this.#read(), i = f.finished.findIndex(y => y.item === x.item && y.on === x.on)
        if (i >= 0) { f.finished.splice(i, 1); this.#write(f) }
        return answer?.finished ? { id: answer.finished.id, isNew: answer.isNew === true } : null
    }
}

// ---------------------------------------------------------------- what the page shows
/** The day a week begins with: 1 = Monday … 7 = Sunday. */
export function firstDayOf(language) {
    try { const l = new Intl.Locale(language), w = l.getWeekInfo?.() ?? l.weekInfo; if (w?.firstDay) return w.firstDay } catch { }
    return /^(en-US|en-CA|en-AU|es-(MX|US)|pt-BR|ja|ko|zh-TW|he)/i.test(language ?? '') || language === 'en' ? 7 : 1
}
export const weekStart = (day, first = 7) => addDays(day, -((dateOf(day).getDay() - first % 7 + 7) % 7))

/** Seconds per day of this week, and per week for the weeks before. */
export function overview(days, today, { first = 7, weeks = 12 } = {}) {
    const total = day => { const [l, r] = pair(days?.[day]); return l + r }
    const start = weekStart(today, first)
    const sum = from => [...Array(7)].reduce((a, _, i) => a + total(addDays(from, i)), 0)
    return {
        week: [...Array(7)].map((_, i) => { const day = addDays(start, i); return { day, seconds: total(day), listen: pair(days?.[day])[0], read: pair(days?.[day])[1], future: day > today } }),
        weeks: [...Array(weeks)].map((_, i) => { const from = addDays(start, -7 * (weeks - 1 - i)); return { day: from, seconds: sum(from) } }),
    }
}

/** How a goal stands on this day: the number of books ahead (or behind, below zero), and a sentence about it. */
export function pace(goal, done, year, today) {
    const y = +today.slice(0, 4)
    if (!goal) return null
    if (done >= goal) return { ahead: done - goal, text: done === goal ? 'Goal reached.' : `Goal reached, and ${done - goal} more.` }
    if (year !== y) return { ahead: 0, text: year > y ? 'It starts on January 1.' : `${goal - done} short of the goal.` }
    const of = Math.round((dateOf(`${y + 1}-01-01`) - dateOf(`${y}-01-01`)) / 864e5), day = Math.round((dateOf(today) - dateOf(`${y}-01-01`)) / 864e5) + 1
    const ahead = done - Math.floor(goal * day / of)
    return { ahead, text: ahead > 0 ? `${ahead} ahead of schedule.` : ahead < 0 ? `${-ahead} behind schedule.` : 'On schedule.' }
}
export { dateOf }
