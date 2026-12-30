import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findPlace } from '../../src/restore.js'
import { normalizePosition, newest } from '../../src/store.js'

// two files, sentences of 10 seconds: a0…a59 in one.m4b, b0…b59 in two.m4b
const timeline = (() => {
    const entries = [], tracks = [{ path: 'one.m4b', index: 0, duration: 600 }, { path: 'two.m4b', index: 1, duration: 600 }]
    for (const [t, l] of ['a', 'b'].entries()) for (let i = 0; i < 60; i++) entries.push({ index: entries.length, textPath: `${l}.xhtml`, fragment: `${l}${i}`, track: t, begin: i * 10, end: i * 10 + 10 })
    return { entries, tracks, byText: new Map(entries.map(e => [`${e.textPath}#${e.fragment}`, e.index])),
        atTrackTime: (t, s) => ({ index: t * 60 + Math.min(59, Math.floor(s / 10)) }) }
})()
const find = (track, time, entry) => findPlace(timeline, { track, time, entry })

test('unchanged book: the exact second', () => assert.deepEqual(find('one.m4b', 123.4, 'a.xhtml#a12'), { track: 'one.m4b', time: 123.4 }))
test('new timings for the same recording: the second counts', () => assert.deepEqual(find('one.m4b', 123.4, 'a.xhtml#a20'), { track: 'one.m4b', time: 123.4 }))
test('another recording: the sentence counts', () => assert.deepEqual(find('one.m4b', 30, 'a.xhtml#a50'), { track: 'one.m4b', time: 500.001 }))
test('the audio file has another name now: the sentence counts', () => assert.deepEqual(find('old.mp3', 123.4, 'b.xhtml#b3'), { track: 'two.m4b', time: 30.001 }))
test('other sentence marks, same recording: the second counts', () => assert.deepEqual(find('two.m4b', 55, 'x.xhtml#s5'), { track: 'two.m4b', time: 55 }))
test('nothing fits: not found, instead of the end of the book', () => assert.equal(find('one.m4b', 99999, 'x.xhtml#s5'), null))
test('no narration saved', () => assert.equal(findPlace(timeline, undefined), null))
test('versions: later ones are read, unknown fields ignored, nonsense refused', () => {
    assert.deepEqual(normalizePosition({ v: 3, fraction: 0.5, shelf: 'x', updated: 'y' }), { v: 1, updated: 'y', fraction: 0.5 })
    for (const v of [0, -1, '1', 1.5, null, undefined]) assert.equal(normalizePosition({ v, fraction: 0.5 }), null)
})
test('newest wins; without a date a place is the oldest', () => {
    const a = { v: 1, fraction: 0.1, updated: '2026-12-01T00:00:00Z' }, b = { v: 2, fraction: 0.2, updated: '2026-12-02T00:00:00Z' }, c = { v: 1, fraction: 0.3 }
    assert.equal(newest(c, a, b).fraction, 0.2)
    assert.equal(newest(c, a).fraction, 0.1)
    assert.equal(newest(null, 'x'), null)
})
