import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MarkBook, checkMark } from '../../src/marks.js'

const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), key: i => [...m.keys()][i], get length() { return m.size }, m } }
/** The server's rules, as in MarkStore.cs: the later change wins, a deletion is remembered. */
const server = () => {
    const all = new Map(), s = {
        all, down: false, refuse: 0, calls: [],
        check() { if (s.down) throw new Error('offline'); if (s.refuse) throw Object.assign(new Error('no'), { status: s.refuse }) },
        async list() { s.calls.push('list'); s.check(); return [...all.values()].filter(m => !m.deleted).map(m => structuredClone(m)) },
        async put(id, m) { s.calls.push('put'); s.check(); const old = all.get(id); if (old && (old.deleted ?? old.updated) > m.updated) return structuredClone(old); all.set(id, structuredClone({ ...m, id })); return structuredClone({ ...m, id }) },
        async remove(id, at) { s.calls.push('remove'); s.check(); const old = all.get(id); if (old && !old.deleted && old.updated <= at) all.set(id, { id, deleted: at }) },
    }
    return s
}
const mark = (o = {}) => ({ kind: 'highlight', color: 'blue', text: 'words', note: '', chapter: 'One', spot: { fraction: 0.5 }, ...o })
const book = (remote, s = storage(), now) => new MarkBook({ key: 'srv:user:book', remote, storage: s, now })

test('added, changed, removed: on the device at once, on the server soon after', async () => {
    const s = server(), b = book(s), id = b.add(mark())
    assert.equal(b.list.length, 1); assert.equal(b.waiting, 1)
    await b.sync(); assert.equal(b.waiting, 0); assert.equal(s.all.get(id).text, 'words')
    b.edit(id, { note: 'hm' }); await b.sync(); assert.equal(s.all.get(id).note, 'hm')
    const gone = b.remove(id); await b.sync(); assert.ok(s.all.get(id).deleted); assert.equal(b.list.length, 0)
    b.restore(gone); await b.sync(); assert.equal(s.all.get(id).note, 'hm'); assert.equal(b.list.length, 1)
})
test('no connection: nothing is lost, also when the book is closed', async () => {
    const s = server(), st = storage(); s.down = true
    const b = book(s, st), id = b.add(mark()); await b.sync(); b.close()
    assert.equal(b.waiting, 1)
    s.down = false
    const c = book(s, st); assert.equal(c.list.length, 1); await c.sync(); assert.ok(s.all.has(id)); assert.equal(c.waiting, 0)
})
test('leftovers of other books go out too', async () => {
    const s = server(), st = storage(); s.down = true
    const b = new MarkBook({ key: 'srv:user:other', remote: s, storage: st }); b.add(mark()); await b.sync(); b.close(); s.down = false
    const asked = []
    await MarkBook.sendLeftovers('srv:user', 'book', item => { asked.push(item); return s }, st)
    assert.deepEqual(asked, ['other']); assert.equal(s.all.size, 1)
})
test('another device: its marks appear, its deletions count, the later change wins', async () => {
    const s = server(), a = book(s), id = a.add(mark()), gone = a.add(mark()); await a.sync()
    const st = storage(), b = book(s, st); await b.sync(); assert.equal(b.list.length, 2); b.close()
    a.edit(id, { note: 'from a' }); a.remove(gone); await a.sync()
    const c = book(s, st); await c.sync()
    assert.deepEqual(c.list.map(m => m.note), ['from a'])
})
test('an old copy on this device does not bring back what was deleted elsewhere', async () => {
    const s = server(), st = storage(), a = book(s, st), id = a.add(mark()); await a.sync(); a.close()
    s.all.set(id, { id, deleted: new Date(Date.now() + 1000).toISOString() })
    const b = book(s, st); await b.sync(); assert.equal(b.list.length, 0)
    s.down = true; const c = book(s, storage()); c.add(mark()); s.down = false
})
test('a slow clock cannot make a change count as older', async () => {
    const s = server(), a = book(s), id = a.add(mark()); await a.sync()
    const late = book(s, storage(), () => Date.now() - 3600e3); await late.sync(); late.edit(id, { note: 'late clock' }); await late.sync()
    assert.equal(s.all.get(id).note, 'late clock')
})
test('fields of a later version survive a change made here', async () => {
    const s = server(); s.all.set('abcdefgh1', { ...mark({ color: 'purple', shape: { x: 1 } }), id: 'abcdefgh1', updated: '2026-01-01T00:00:00.000Z' })
    s.all.set('abcdefgh2', { id: 'abcdefgh2', kind: 'drawing', updated: '2026-01-01T00:00:00.000Z' })
    const b = book(s); await b.sync()
    assert.equal(b.list.length, 1); assert.equal(b.list[0].color, 'yellow')
    b.edit('abcdefgh1', { note: 'n' }); await b.sync()
    assert.equal(s.all.get('abcdefgh1').color, 'purple'); assert.deepEqual(s.all.get('abcdefgh1').shape, { x: 1 }); assert.ok(s.all.has('abcdefgh2'))
})
test('refused by the server: kept on the device and counted, without asking for ever', async () => {
    const s = server(), b = book(s); await b.sync(); s.refuse = 413; b.add(mark()); await b.sync(); await b.sync()
    assert.equal(b.waiting, 1); assert.equal(b.list.length, 1); assert.equal(s.calls.filter(c => c === 'put').length, 1)
})
test('two tabs: what waits in one is not wiped out by the other', async () => {
    const s = server(), st = storage(); s.down = true
    const a = book(s, st), b = book(s, st)
    a.add(mark({ text: 'a' })); b.add(mark({ text: 'b' })); await a.sync(); await b.sync(); a.close(); b.close()
    const c = book(s, st); assert.deepEqual(c.list.map(m => m.text).sort(), ['a', 'b'])
})
test('damaged storage and nonsense from the server do no harm', async () => {
    const st = storage(); st.setItem('gold-readalong:marks:srv:user:book', '{"marks":[1,{"id":"x"}],"unsent":')
    const s = server(); s.list = async () => [null, 5, { id: '../x' }, { id: 'abcdefgh1', kind: 'highlight', spot: null, text: 7 }]
    const b = book(s, st); await b.sync(); assert.equal(b.list.length, 1); assert.equal(b.list[0].text, '')
    assert.equal(checkMark({ id: 'abcdefgh1', kind: 'bookmark', spot: { fraction: 9, cfi: 'javascript:' } }).spot.cfi, undefined)
})
test('without the server part marks stay on the device', () => { const b = book(null); b.add(mark()); assert.equal(b.list.length, 1); assert.equal(b.waiting, 0) })
