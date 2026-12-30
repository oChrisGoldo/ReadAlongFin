// Our stand-ins on Jellyfin's playbackManager must not damage what other add-ons put there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { NowPlaying } = await import('../../src/nowplaying.js')

const names = ['pause', 'unpause', 'playPause', 'rewind', 'fastForward', 'nextTrack', 'previousTrack', 'seekMs', 'stop']
function setup() {
    const calls = []
    class Manager { }
    for (const n of names) Manager.prototype[n] = function () { calls.push(`jellyfin ${n}`) }
    const m = new Manager(), book = { open: true }
    const commands = Object.fromEntries(['play', 'pause', 'playPause', 'back', 'forward', 'previousChapter', 'nextChapter', 'seekChapter'].map(n => [n, () => calls.push(`book ${n}`)]))
    const now = new NowPlaying({ playbackManager: m, isOurs: () => book.open, item: { Id: '1' }, commands })
    return { m, now, calls, book }
}
test('commands go to the book while it is open, to Jellyfin afterwards', () => {
    const { m, now, calls } = setup()
    m.pause(); now.close(); m.pause()
    assert.deepEqual(calls, ['book pause', 'jellyfin pause'])
    assert.deepEqual(Object.keys(m), [], 'nothing of ours is left on the object')
})
test('an add-on that wrapped a command while a book was open keeps its wrapper', () => {
    const { m, now, calls } = setup()
    const before = m.pause
    m.pause = function (...a) { calls.push('add-on'); return before.apply(this, a) }
    now.close()
    m.pause()
    assert.deepEqual(calls, ['add-on', 'jellyfin pause'])
})
test('a stand-in that is still in the chain after closing only passes on, also with the next book', () => {
    const { m, now, calls, book } = setup()
    const ours = m.unpause
    m.unpause = (...a) => ours.apply(m, a)
    now.close()
    book.open = true // the next book is open, but this object belongs to the old one
    m.unpause()
    assert.deepEqual(calls, ['jellyfin unpause'])
})
test('the app\'s own function is given back, or left alone when somebody replaced it', () => {
    const shown = []
    globalThis.NativeShell = { updateMediaSession: i => shown.push(i), hideMediaSession() { } }
    try {
        const { now } = setup()
        const ours = NativeShell.updateMediaSession
        const theirs = NativeShell.updateMediaSession = i => { shown.push('add-on'); ours(i) }
        now.close()
        assert.equal(NativeShell.updateMediaSession, theirs)
        NativeShell.updateMediaSession('film')
        assert.deepEqual(shown, ['add-on', 'film'])
    } finally { delete globalThis.NativeShell }
})
test('browsers: the times are real time already, so the system counts on at normal speed', () => {
    const told = [], had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: '', mediaSession: { setActionHandler() { }, setPositionState: s => told.push(s) } } })
    globalThis.MediaMetadata = class { constructor(m) { Object.assign(this, m) } }
    try {
        const { now } = setup()
        now.update({ title: 't', book: 'b', author: 'a', chapter: 1, position: 30, duration: 600, paused: false })
        assert.deepEqual(told, [{ duration: 600, position: 30, playbackRate: 1 }])
        now.close()
    } finally { Object.defineProperty(globalThis, 'navigator', had); delete globalThis.MediaMetadata }
})
