import { exactChapters, sharedSections, idPlaces } from '../../src/listening.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Timeline } from '../../src/timeline.js'
import { planCuts, NarrationSource } from '../../src/parts.js'
import { buildChapters, chapterAt, chapterSpan, flattenToc, inWords, rewindFor, rewindTarget, SleepTimer } from '../../src/listening.js'

/** chapters: [[section, sentences, secondsEach], ...] on one track, back to back */
function book(chapters, track = 'a.m4b') {
    const tl = new Timeline()
    let t = 0
    for (const [section, n, each] of chapters) for (let i = 0; i < n; i++) {
        tl.track(track)
        tl.entries.push({ section, type: '', textPath: `c${section}.xhtml`, fragment: `s${i}`, track: 0, begin: t, end: t += each })
    }
    return tl.finalize()
}

test('cuts lie at chapter starts; short chapters stay with their neighbour', () => {
    const tl = book([[0, 10, 6], [1, 200, 6], [2, 20, 6], [3, 250, 6], [4, 10, 6]]) // 60, 1200, 120, 1500, 60 s
    assert.deepEqual(planCuts(tl, 0), [0, 1260]) // [1] is only 60 s in, [2] at 1260, [3] 120 s later, [4] too short an end
})

test('a very long chapter is cut between sentences', () => {
    const tl = book([[0, 1500, 7]]) // 10500 s
    const cuts = planCuts(tl, 0)
    assert.equal(cuts.length, 4)
    for (const c of cuts) assert.ok(Number.isInteger(c / 7), `${c} is inside a sentence`)
    for (let i = 1; i < cuts.length; i++) assert.ok(cuts[i] - cuts[i - 1] < 3000)
})

test('a book of 200 hours still fits into one address', () => {
    const tl = book(Array.from({ length: 2400 }, (_, i) => [i, 50, 6])) // 2400 chapters of 5 minutes
    const cuts = planCuts(tl, 0), address = new URLSearchParams({ cuts: cuts.join(',') }).toString()
    assert.ok(cuts.length > 100 && cuts.length <= 301 && address.length < 6000, `${cuts.length} cuts, ${address.length} characters`)
})

test('no narration, no cuts beyond the start', () => {
    assert.deepEqual(planCuts(new Timeline(), 0), [0])
})

test('the right part for every second, the whole file when parts fail', async () => {
    const tl = book([[0, 100, 6], [1, 100, 6], [2, 100, 6]])
    const asked = []
    const loader = {
        audioParts: async (path, cuts) => { asked.push(cuts); return [{ from: 0, to: 599.98, url: 'p0', first: 10 }, { from: 599.98, to: 1199.99, url: 'p1', first: 10 }, { from: 1199.99, to: 1801, url: 'p2', first: 10 }] },
        audioUrl: async (path, o) => `whole:${o.embedded}`,
    }
    const s = new NarrationSource({ loader, timeline: tl })
    assert.deepEqual(await s.resolve('a.m4b', 0, 0), { url: 'p0', start: 0, end: 599.98, whole: false, duration: 1801 })
    assert.equal((await s.resolve('a.m4b', 0, 599.98)).url, 'p1')
    const last = await s.resolve('a.m4b', 0, 5000)
    assert.equal(last.url, 'p2'); assert.equal(last.end, Infinity)
    assert.deepEqual(asked, [[0, 600, 1200]])                                        // asked for once
    assert.deepEqual(await s.resolve('a.m4b', 1, 700), { url: 'whole:true', start: 0, end: Infinity, whole: true }) // second attempt
    const none = new NarrationSource({ loader: { ...loader, audioParts: async () => { throw new Error('old server') } }, timeline: tl })
    assert.equal((await none.resolve('a.m4b', 0, 700)).url, 'whole:false')
    const cannot = new NarrationSource({ loader: { ...loader, audioParts: async () => [] }, timeline: tl })
    assert.equal((await cannot.resolve('a.m4b', 0, 700)).whole, true)
})

test('chapters follow the table of contents, also over several files', () => {
    const tl = book([[1, 5, 10], [2, 5, 10], [3, 5, 10], [5, 5, 10]])
    const toc = flattenToc([{ label: 'Part One', href: '1', subitems: [{ label: 'Chapter 1', href: '1' }, { label: 'Chapter 2', href: '3' }] }, { label: 'Notes', href: '4' }, { label: 'Chapter 3', href: '5' }], h => +h)
    const ch = buildChapters(tl, toc)
    assert.deepEqual(ch.map(c => [c.title, c.section, c.first]), [['Chapter 1', 1, 0], ['Chapter 2', 3, 10], ['Chapter 3', 5, 15]])
    assert.equal(chapterAt(ch, 9), 0); assert.equal(chapterAt(ch, 10), 1); assert.equal(chapterAt(ch, 19), 2)
    assert.deepEqual(chapterSpan(tl, ch, 0), { begin: 0, end: 100 })
    assert.deepEqual(chapterSpan(tl, ch, 2), { begin: 150, end: 200 })
})

test('without a usable table of contents every narrated file is a chapter', () => {
    const tl = book([[1, 5, 10], [2, 5, 10]])
    assert.deepEqual(buildChapters(tl, [{ label: 'Everything', section: 1, depth: 0 }]).map(c => c.section), [1, 2])
    assert.deepEqual(buildChapters(tl, []).map(c => c.section), [1, 2])
})

test('goes back further after a longer pause, to a sentence, never into the chapter before', () => {
    assert.deepEqual([2e3, 8e3, 30e3, 10 * 60e3, 5 * 3600e3].map(rewindFor), [0, 0, 3, 10, 20])
    const tl = book([[0, 10, 6], [1, 10, 6]])
    assert.equal(rewindTarget(tl, 0, 33, 0), 33)
    assert.equal(rewindTarget(tl, 0, 33, 3), 30)  // 30 is a sentence start
    assert.equal(rewindTarget(tl, 0, 33, 10), 18) // 23 -> start of its sentence
    assert.equal(rewindTarget(tl, 0, 62, 20), 60) // chapter 2 begins at 60
    assert.equal(rewindTarget(tl, 0, 1, 20), 0)
})

test('sleep timer: counts listening time only, fades, ends once', () => {
    const log = []
    const s = new SleepTimer({ onEnd: () => log.push('end'), onFade: v => log.push(v) })
    s.minutes(5)
    log.length = 0
    let now = 0
    const listen = (sec, playing = true) => { for (let i = 0; i < sec; i++) s.tick({ now: ++now, playing, chapterLeft: 999 }) }
    listen(101); assert.equal(Math.round(s.left), 200)
    listen(500, false); assert.equal(Math.round(s.left), 200) // paused
    listen(1); listen(140); assert.ok(s.closing); assert.equal(s.label, '60 s')
    listen(50); assert.ok(log.at(-1) < 1 && log.at(-1) > 0)
    assert.equal(log.includes('end'), false)
    listen(30); assert.deepEqual(log.slice(-2), ['end', 1]); assert.equal(s.active, false)
    assert.equal(log.filter(x => x === 'end').length, 1)
})

test('sleep timer: a long gap between two ticks does not use it up', () => {
    let ended = 0
    const s = new SleepTimer({ onEnd: () => ended++ })
    s.minutes(5); s.tick({ now: 0, playing: true, chapterLeft: 0 }); s.tick({ now: 4000, playing: true, chapterLeft: 0 })
    assert.equal(ended, 0); assert.equal(s.left, 295)
})

test('sleep timer: end of chapter, also when the end falls between two ticks; extending', () => {
    let ended = 0
    const s = new SleepTimer({ onEnd: () => ended++ })
    s.chapterEnd(100)
    s.tick({ now: 1, playing: true, chapterLeft: 100 }); s.tick({ now: 2, playing: true, chapterLeft: 900 }) // jumped to a longer chapter: follow it
    assert.equal(s.left, 900); assert.equal(ended, 0)
    s.tick({ now: 3, playing: true, chapterLeft: 1.2 }); s.tick({ now: 4, playing: true, chapterLeft: 1500 })
    assert.equal(ended, 1)
    s.chapterEnd(30); s.extend(); assert.equal(s.mode, 'time'); assert.equal(s.left, 900)
    s.minutes(5); s.extend(10); assert.equal(s.left, 900)
    s.off(); assert.equal(s.active, false); assert.equal(ended, 1)
})

test('times in words', () => {
    assert.deepEqual([10, 55, 61, 754, 3600, 9000, 50000].map(inWords), ['under a minute', '1 min', '2 min', '13 min', '1 h', '2 h 30 min', '13 h 54 min'])
})

test('several chapters in one file: each begins at its own heading', () => {
    // two files of five sentences; chapters begin at s0, s3 (after a heading that is not read out) and t2
    const entries = ['s', 't'].flatMap((l, section) => Array.from({ length: 5 }, (_, i) => ({ section, fragment: `${l}${i}`, track: 0, begin: section * 50 + i * 10 })))
    const timeline = { entries, sectionRanges: new Map([[0, [0, 4]], [1, [5, 9]]]) }
    const places = new Map([[0, idPlaces(`<h1 id="part">P</h1><h2 id='c1'>1</h2><p id="s0"/><p id="s1"/><p id="s2"/><a id="ad"/><a name="c2"/><p id="s3"/><p id="s4"/><h2 id="late"/>`)], [1, idPlaces(`<p id="t0"/><p id="t1"/><h2 id="c3"/><p id="t2"/><p id="t3"/><p id="t4"/>`)]])
    const toc = [['Part One', 0, 'part'], ['Chapter 1', 0, 'c1'], ['An advertisement', 0, 'ad'], ['Chapter 2', 0, 'c2'], ['Not narrated', 0, 'late'], ['Chapter 3', 1, 'c3'], ['Elsewhere', 7, 'x']].map(([label, section, fragment]) => ({ label, section, fragment, depth: 0 }))
    assert.deepEqual(sharedSections(timeline, toc), [0])
    assert.deepEqual(exactChapters(timeline, toc, places).map(c => [c.title, c.first]), [['Chapter 1', 0], ['Chapter 2', 3], ['Chapter 3', 7]])
    assert.equal(exactChapters(timeline, toc.slice(0, 1), places), null)
    assert.deepEqual(exactChapters(timeline, toc.slice(3), places).map(c => c.title), ['', 'Chapter 2', 'Chapter 3'])
})
