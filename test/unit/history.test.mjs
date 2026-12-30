import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TimeKeeper, dayOf, addDays, weekStart, overview, pace, firstDayOf } from '../../src/history.js'

const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m } }
/** The server's rules, as in HistoryStore.cs: the larger total of a device stays, devices add up. */
const server = () => {
    const s = { time: {}, finished: [], down: false, refuse: 0, sent: 0, check() { if (s.down) throw new Error('offline'); if (s.refuse) throw Object.assign(new Error('no'), { status: s.refuse }) } }
    s.time_ = s.time
    return { s, async time(item, { device, days }) { s.sent++; s.check(); for (const [d, v] of Object.entries(days)) { const own = (s.time_[item] ??= {})[d] ??= {}; own[device] = v.map((x, i) => Math.max(x, own[device]?.[i] ?? 0)) } },
        async finish(item, { on, auto }) { s.check(); const had = s.finished.find(f => f.item === item); if (had) return { finished: had, isNew: false }; const f = { id: 'x1', item, on, auto }; s.finished.push(f); return { finished: f, isNew: true } },
        total: (item, day) => Object.values(s.time_[item]?.[day] ?? {}).reduce((a, v) => [a[0] + v[0], a[1] + v[1]], [0, 0]) }
}
const TODAY = '2026-12-29', noon = () => new Date(2026, 11, 29, 12)
const keep = (remote, st = storage(), item = 'book', now = noon) => new TimeKeeper({ owner: 'srv:user', item, remote, storage: st, now })

test('seconds add up over several visits; a repeated message changes nothing', async () => {
    const r = server(), st = storage(), a = keep(r, st)
    a.add('listen', 100); a.add('read', 20); await a.flush(); a.add('listen', 50); await a.flush()
    assert.deepEqual(r.total('book', TODAY), [150, 20])
    const b = keep(r, st); b.add('listen', 10); await b.flush(); await b.flush(); assert.deepEqual(r.total('book', TODAY), [160, 20])
    const n = r.s.sent; await b.flush(); assert.equal(r.s.sent, n, 'nothing new, but sent')
})
test('two devices on one day add up; two tabs of one device do not lose each other', async () => {
    const r = server(), a = keep(r), b = keep(r); a.add('listen', 100); b.add('listen', 40); await a.flush(); await b.flush(); assert.deepEqual(r.total('book', TODAY), [140, 0])
    const st = storage(), c = keep(r, st, 'other'), d = keep(r, st, 'other'); c.add('listen', 5); d.add('listen', 7); await c.flush(); await d.flush(); c.add('listen', 5); await c.flush()
    assert.deepEqual(r.total('other', TODAY), [17, 0])
})
test('no connection: kept, and sent later, also by another book and on another day', async () => {
    const r = server(), st = storage(); r.s.down = true
    const a = keep(r, st); a.add('listen', 300); await a.flush(); assert.equal(await a.finish(true), null)
    r.s.down = false
    const b = keep(r, st, 'next', () => new Date(2026, 11, 31, 9)); b.add('read', 60); await b.flush()
    assert.deepEqual(r.total('book', TODAY), [300, 0]); assert.deepEqual(r.total('next', '2026-12-31'), [0, 60]); assert.equal(r.s.finished[0].on, TODAY)
})
test('old days are cleared away once they were sent, and only then', async () => {
    const r = server(), st = storage(), a = keep(r, st); a.add('listen', 60); await a.flush()
    const later = keep(r, st, 'book', () => new Date(2027, 0, 9)); later.add('listen', 5); await later.flush()
    const f = JSON.parse([...st.m.values()][0]); assert.deepEqual(Object.keys(f.items.book), ['2027-01-09'])
})
test('a book that is gone does not hold up the others', async () => {
    const r = server(), st = storage(); r.s.refuse = 404
    const a = keep(r, st); a.add('listen', 60); await a.flush(); r.s.refuse = 0
    const b = keep(r, st, 'next'); b.add('listen', 9); await b.flush(); assert.deepEqual(r.total('next', TODAY), [9, 0]); assert.deepEqual(r.total('book', TODAY), [0, 0])
})
test('switched off: nothing is counted, here or later; deleted: today begins at zero again', async () => {
    const r = server(), st = storage(), a = keep(r, st); a.add('listen', 60); a.off = true; a.add('listen', 60); await a.flush(); assert.equal(r.s.sent, 0); assert.equal(await a.finish(true), null)
    a.off = false; a.add('listen', 30); await a.flush(); assert.deepEqual(r.total('book', TODAY), [30, 0])
    a.forget(); for (const k of Object.keys(r.s.time_)) delete r.s.time_[k]
    a.add('listen', 4); await a.flush(); assert.deepEqual(r.total('book', TODAY), [4, 0])
})
test('an expired sign-in or a server that is starting loses nothing', async () => {
    for (const no of [401, 500, 503]) {
        const r = server(), st = storage(), a = keep(r, st); r.s.refuse = no; a.add('listen', 60); await a.flush(); await a.finish(true); r.s.refuse = 0
        const b = keep(r, st, 'next'); await b.wake(); assert.deepEqual(r.total('book', TODAY), [60, 0], no); assert.equal(r.s.finished.length, 1, no)
    }
})
test('deleted on another device: this one begins again too, under a new name', async () => {
    const r = server(), st = storage(), a = keep(r, st); a.add('listen', 500); await a.flush()
    const old = Object.keys(r.s.time_.book[TODAY])[0], time = r.time; delete r.s.time_.book
    r.time = async (item, b) => b.device === old ? { forget: true } : time(item, b)
    a.add('listen', 20); await a.flush(); assert.deepEqual(r.total('book', TODAY), [0, 0]); a.add('listen', 7); await a.flush(); assert.deepEqual(r.total('book', TODAY), [7, 0], 'the deleted time came back')
})
test('switched off on another device: it stops here; switched on again: it goes on here', async () => {
    const r = server(), st = storage(), a = keep(r, st), time = r.time; let off = true
    r.time = async (...x) => off ? { off: true } : time(...x); r.load = async () => ({ off })
    a.add('listen', 60); await a.flush(); assert.equal(a.off, true); await a.wake(); assert.equal(a.off, true)
    off = false; const b = keep(r, st); await b.wake(); assert.equal(b.off, false); b.add('listen', 9); await b.flush(); assert.deepEqual(r.total('book', TODAY), [9, 0], 'time from before came along')
})
test('a full storage: the time still reaches the server, as one device', async () => {
    const r = server(), st = storage(); st.setItem = () => { throw new Error('QuotaExceededError') }
    const a = keep(r, st); for (let i = 0; i < 30; i++) { a.add('listen', 10); await a.flush() } assert.deepEqual(r.total('book', TODAY), [300, 0]); assert.equal(Object.keys(r.s.time_.book[TODAY]).length, 1)
})
test('damaged storage does no harm', async () => {
    for (const bad of ['{', '5', '{"device":"../x","items":{"a":{"nope":{"all":[1,2]}},"b":5},"finished":[{"item":3}]}', '{"items":{"book":{"2026-12-29":{"all":["x",-1]}}}}']) {
        const r = server(), st = storage(); st.setItem('gold-readalong:time:srv:user', bad)
        const a = keep(r, st); a.add('listen', 3); await a.flush(); assert.deepEqual(r.total('book', TODAY), [3, 0], bad)
    }
})
test('days and weeks: summer time, the turn of the year, both ways to begin a week', () => {
    assert.equal(addDays('2026-03-07', 2), '2026-03-09'); assert.equal(addDays('2026-12-31', 1), '2027-01-01'); assert.equal(addDays('2026-11-02', -2), '2026-10-31')
    assert.equal(weekStart('2026-12-29', 7), '2026-12-27'); assert.equal(weekStart('2026-12-29', 1), '2026-12-28'); assert.equal(weekStart('2026-12-27', 7), '2026-12-27'); assert.equal(weekStart('2026-12-27', 1), '2026-12-21')
    assert.equal(dayOf(new Date(2026, 0, 5, 23, 59)), '2026-01-05'); assert.equal(firstDayOf('en-US'), 7); assert.equal(firstDayOf('de-DE'), 1)
})
test('overview: this week by day, twelve weeks in a row', () => {
    const o = overview({ '2026-12-28': [3600, 600], '2026-12-29': [60, 0], '2026-12-20': [1000, 0], 'x': 5 }, '2026-12-29', { first: 7 })
    assert.deepEqual(o.week.map(d => d.seconds), [0, 4200, 60, 0, 0, 0, 0]); assert.deepEqual(o.week.map(d => d.future), [false, false, false, true, true, true, true])
    assert.equal(o.weeks.length, 12); assert.deepEqual(o.weeks.slice(-2).map(w => [w.day, w.seconds]), [['2026-12-20', 1000], ['2026-12-27', 4260]])
})
test('a goal: on schedule, behind, ahead, reached, and in another year', () => {
    assert.equal(pace(null, 3, 2027, '2027-07-01'), null)
    assert.equal(pace(12, 6, 2027, '2027-07-02').ahead, 0); assert.match(pace(12, 4, 2027, '2027-07-05').text, /2 behind/); assert.match(pace(12, 9, 2027, '2027-07-05').text, /3 ahead/)
    assert.match(pace(12, 14, 2027, '2027-07-01').text, /2 more/); assert.match(pace(24, 0, 2027, TODAY).text, /January 1/); assert.match(pace(24, 20, 2025, TODAY).text, /4 short/)
})
