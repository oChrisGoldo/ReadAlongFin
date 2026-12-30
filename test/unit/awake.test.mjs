import test from 'node:test'
import assert from 'node:assert/strict'
import { Awake } from '../../src/awake.js'

const settle = () => new Promise(r => setTimeout(r, 5))

/** A browser as far as this matters: a page that can be hidden, wake locks, and a video. */
function device({ locks = 'yes', video = true } = {}) {
    const doc = new EventTarget(), held = new Set(), asked = [], videos = []
    doc.visibilityState = 'visible'
    doc.createElement = tag => tag === 'canvas'
        ? { getContext: () => ({ fillRect() {} }), ...video ? { captureStream: () => ({ getTracks: () => [{ stop() { videos.at(-1).stopped = true } }] }) } : {} }
        : videos[videos.push({ style: {}, setAttribute() {}, playing: false, there: true, async play() { this.playing = true }, pause() { this.playing = false }, remove() { this.there = false } }) - 1]
    const nav = locks === 'none' ? {} : { wakeLock: { async request(kind) {
        asked.push(kind)
        await null
        if (locks === 'refused' || doc.visibilityState === 'hidden') throw new DOMException('no', 'NotAllowedError')
        const lock = new EventTarget()
        lock.release = async () => { if (held.delete(lock)) lock.dispatchEvent(new Event('release')) }
        held.add(lock)
        return lock
    } } }
    const host = { append() {} }
    return {
        held, asked, videos, awake: new Awake(host, { nav, doc }),
        filming: () => videos.filter(v => v.playing && v.there).length,
        show(state) { doc.visibilityState = state; if (state === 'hidden') for (const l of [...held]) l.release(); doc.dispatchEvent(new Event('visibilitychange')) },
        takeAway() { for (const l of [...held]) l.release() },
    }
}

test('the screen is held while it is wanted, once, and let go afterwards', async () => {
    const d = device()
    d.awake.set(true); d.awake.set(true); await settle(); d.awake.set(true); await settle()
    assert.equal(d.held.size, 1); assert.deepEqual(d.asked, ['screen']); assert.equal(d.awake.how, 'lock')
    d.awake.set(false); await settle()
    assert.equal(d.held.size, 0); assert.equal(d.awake.how, null); assert.equal(d.videos.length, 0)
})
test('stopped before the browser has answered: nothing stays behind', async () => {
    const d = device(); d.awake.set(true); d.awake.set(false); await settle(); assert.equal(d.held.size, 0)
    d.awake.set(true); d.awake.set(false); d.awake.set(true); await settle(); assert.equal(d.held.size, 1)
})
test('browsers let go when the page is hidden: it is held again when the page is back, if it still plays', async () => {
    const d = device(); d.awake.set(true); await settle()
    d.show('hidden'); await settle(); assert.equal(d.held.size, 0)
    d.show('visible'); await settle(); assert.equal(d.held.size, 1)
    d.show('hidden'); d.awake.set(false); d.show('visible'); await settle(); assert.equal(d.held.size, 0)
})
test('begun while the screen is off: held as soon as the page is seen', async () => {
    const d = device(); d.show('hidden'); d.awake.set(true); await settle()
    assert.equal(d.held.size, 0); assert.equal(d.asked.length, 0); assert.equal(d.filming(), 0)
    d.show('visible'); await settle(); assert.equal(d.held.size, 1)
})
test('taken away while the page is visible: asked for again; taken away at once: the picture instead, no quarrel', async t => {
    const d = device(); d.awake.set(true); await settle()
    const now = Date.now(); t.mock.method(Date, 'now', () => now + 60000)
    d.takeAway(); await settle(); assert.equal(d.held.size, 1); assert.equal(d.asked.length, 2)
    d.takeAway(); await settle(); assert.equal(d.held.size, 0); assert.equal(d.asked.length, 2); assert.equal(d.awake.how, 'video')
    d.awake.set(false); assert.equal(d.filming(), 0)
})
for (const locks of ['none', 'refused']) test(`no wake lock (${locks}): a silent picture plays instead, only while wanted and seen`, async () => {
    const d = device({ locks }); d.awake.set(true); await settle(); d.awake.set(true); await settle()
    assert.equal(d.filming(), 1); assert.equal(d.videos.length, 1); assert.equal(d.awake.how, 'video')
    const v = d.videos[0]; assert.equal(v.muted, true); assert.ok(v.srcObject)
    d.show('hidden'); await settle(); assert.equal(d.filming(), 0); assert.ok(v.stopped)
    d.show('visible'); await settle(); assert.equal(d.filming(), 1)
    d.awake.set(false); await settle(); assert.equal(d.filming(), 0); assert.equal(d.awake.how, null)
})
test('neither of the two works: the book plays as before', async () => {
    const d = device({ locks: 'none', video: false }); d.awake.set(true); await settle(); assert.equal(d.awake.how, null); d.awake.set(false); d.awake.destroy()
})
test('a closed book holds nothing any more', async () => {
    for (const locks of ['yes', 'none']) {
        const d = device({ locks }); d.awake.set(true); await settle(); d.awake.destroy(); await settle()
        assert.equal(d.held.size + d.filming(), 0)
        d.show('hidden'); d.show('visible'); d.awake.set(true); await settle(); assert.equal(d.held.size + d.filming(), 0)
    }
    const d = device(); d.awake.set(true); d.awake.destroy(); await settle(); assert.equal(d.held.size, 0) // before the answer
})
