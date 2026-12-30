import { test } from 'node:test'
import assert from 'node:assert/strict'
import { skipFrom, checkSilences, SilenceSkipper } from '../../src/silence.js'

const LIST = [[10, 10.7], [20, 22], [30, 30.9], [40, 60]]
test('only long pauses are shortened; a little of each stays at both ends', () => {
    assert.equal(skipFrom(LIST, 10.4), null, 'a short pause'); assert.equal(skipFrom(LIST, 20.1), null, 'just begun'); assert.equal(skipFrom(LIST, 20.3), 21.85); assert.equal(skipFrom(LIST, 21.8), null, 'nearly over'); assert.equal(skipFrom(LIST, 22.5), null)
    assert.equal(skipFrom(LIST, 5), null); assert.equal(skipFrom(LIST, 45), 59.85); assert.equal(skipFrom(LIST, 99), null); assert.equal(skipFrom([], 5), null)
})
test('nonsense from the server is left out', () => { assert.deepEqual(checkSilences([[5, 6], null, ['a', 2], [3, 1], [1, 2]]), [[1, 2], [5, 6]]); assert.deepEqual(checkSilences('x'), []) })
test('asks only when it is on, and once per recording; knows what it saved', async () => {
    let asked = 0; const s = new SilenceSkipper({ ask: async () => { asked++; return { ready: true, progress: 1, silences: LIST } } })
    s.want('a'); assert.equal(asked, 0); assert.equal(s.next('a', 45), null); s.on = true; s.want('a'); s.want('a'); await new Promise(r => setTimeout(r)); assert.equal(asked, 1); assert.equal(s.state, 'ready')
    assert.equal(s.next('a', 20.5), 21.85); assert.ok(Math.abs(s.saved - 1.35) < 1e-9); assert.equal(s.next('b', 20.5), null); s.on = false; assert.equal(s.next('a', 20.5), null); s.on = true; s.want('a'); assert.equal(asked, 1); s.close()
})
test('a server that cannot do it is asked once', async () => {
    let asked = 0; const s = new SilenceSkipper({ ask: async () => { asked++; throw Object.assign(new Error('no'), { status: 422 }) } }); s.on = true; s.want('a'); await new Promise(r => setTimeout(r)); assert.equal(s.state, 'none'); s.want('a'); await new Promise(r => setTimeout(r)); assert.equal(asked, 1); s.close()
})
