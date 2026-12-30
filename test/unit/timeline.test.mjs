import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOMParser } from '@xmldom/xmldom'
import { parseClock, formatClock } from '../../src/clock.js'
import { buildTimeline, resolvePath } from '../../src/timeline.js'
import { parseTextDirective, resolveFragment } from '../../src/fragments.js'
import { normalizePosition, newest } from '../../src/store.js'

const parseXML = s => new DOMParser().parseFromString(s, 'application/xml')

// Mirrors the structure @storyteller-platform/align 0.2.16 wrote for the Velveteen
// Rabbit fixture on the test PC (states, ids, paths, audio-only tail), plus the
// word-granularity / multi-track variants its source can emit.
const SMIL_CH1 = `<?xml version="1.0" encoding="UTF-8"?><smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0" epub:prefix="storyteller: https://storyteller-platform.gitlab.io/storyteller/docs/vocabulary"><body><seq id="ch1_overlay" epub:textref="../Text/ch1.xhtml" epub:type="chapter">
<par id="ch1-s0" epub:type="storyteller:dropped"><text src="../Text/ch1.xhtml#ch1-s0"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="0.000s" clipEnd="1.328s"/></par>
<par id="ch1-s1" epub:type="storyteller:matched"><text src="../Text/ch1.xhtml#ch1-s1"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="1.328s" clipEnd="5.286s"/></par>
<par id="ch1-s2" epub:type="storyteller:interpolated"><text src="../Text/ch1.xhtml#ch1-s2"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="00:05.286" clipEnd="0:00:09.091"/></par>
<par id="ch1-s3" epub:type="storyteller:matched"><text src="../Text/ch1.xhtml#ch1-s3"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="9091ms" clipEnd="12.640s"/></par>
<par id="ch1-bad" epub:type="storyteller:matched"><text src="../Text/ch1.xhtml#ch1-bad"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="banana" clipEnd="13s"/></par>
<par id="ch1-rev" epub:type="storyteller:matched"><text src="../Text/ch1.xhtml#ch1-rev"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="20s" clipEnd="19s"/></par>
<par id="ch1-s4" epub:type="storyteller:matched"><text src="../Text/ch1.xhtml#ch1-s4"/><audio src="../Audio/00001%20Part%201.mp3" clipBegin="12.640s" clipEnd="20.5s"/></par>
<par id="ch1-s4-a1" epub:type="storyteller:matched"><text src="../Text/ch1.xhtml#ch1-s4"/><audio src="../Audio/00002%20Part%202.mp3" clipBegin="0s" clipEnd="2.25s"/></par>
<par id="ch1-s4-after0" epub:type="storyteller:audio-only"><text src="../Text/ch1.xhtml#ch1-s4"/><audio src="../Audio/00002%20Part%202.mp3" clipBegin="2.25s" clipEnd="4s"/></par>
</seq></body></smil>`

const SMIL_CH2_WORDS = `<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0"><body><seq id="ch2_overlay" epub:textref="../Text/ch2.xhtml" epub:type="chapter">
<seq id="ch2-s0" epub:type="text-range-small storyteller:matched" epub:textref="../Text/ch2.xhtml#ch2-s0">
  <par id="ch2-s0-w0" epub:type="storyteller:matched"><text src="../Text/ch2.xhtml#ch2-s0-w0"/><audio src="../Audio/00002%20Part%202.mp3" clipBegin="4.000s" clipEnd="4.400s"/></par>
  <par id="ch2-s0-w1" epub:type="storyteller:matched"><text src="../Text/ch2.xhtml#ch2-s0-w1"/><audio src="../Audio/00002%20Part%202.mp3" clipBegin="4.400s"/></par>
</seq>
<par id="ch2-s1" epub:type="storyteller:matched"><text src="../Text/ch2.xhtml#:~:text=Real%20isn't,made"/><audio src="../Audio/00002%20Part%202.mp3" clipBegin="5.1s" clipEnd="9s"/></par>
<par id="ch2-noaudio"><text src="../Text/ch2.xhtml#figure-1"/></par>
</seq></body></smil>`

const files = {
    'OEBPS/MediaOverlays/ch1.smil': SMIL_CH1,
    'OEBPS/MediaOverlays/ch2.smil': SMIL_CH2_WORDS,
    'OEBPS/MediaOverlays/broken.smil': '<smil><body><par>',
}
const sections = [
    { id: 'OEBPS/Text/cover.xhtml', mediaOverlay: null },
    { id: 'OEBPS/Text/ch1.xhtml', mediaOverlay: { href: 'OEBPS/MediaOverlays/ch1.smil' } },
    { id: 'OEBPS/Text/ch2.xhtml', mediaOverlay: { href: 'OEBPS/MediaOverlays/ch2.smil' } },
    { id: 'OEBPS/Text/ch3.xhtml', mediaOverlay: { href: 'OEBPS/MediaOverlays/missing.smil' } },
    { id: 'OEBPS/Text/ch4.xhtml', mediaOverlay: { href: 'OEBPS/MediaOverlays/broken.smil' } },
]
const build = () => buildTimeline({ sections, loadText: async p => files[p] ?? null, parseXML })

test('SMIL clock values', () => {
    assert.equal(parseClock('0:00:09.091'), 9.091)
    assert.equal(parseClock('5:34:31.396'), 5 * 3600 + 34 * 60 + 31.396)
    assert.equal(parseClock('00:05.286'), 5.286)
    assert.equal(parseClock('12.640s'), 12.64)
    assert.equal(parseClock('9091ms'), 9.091)
    assert.equal(parseClock('1.5min'), 90)
    assert.equal(parseClock('2h'), 7200)
    assert.equal(parseClock('7'), 7)
    assert.equal(parseClock(' 3.5s '), 3.5)
    for (const bad of ['banana', '', null, '1:2:3:4', '-1s', '12:60', '1e3s']) assert.equal(parseClock(bad), null, String(bad))
    assert.equal(formatClock(3725.9), '1:02:05')
    assert.equal(formatClock(65), '1:05')
    assert.equal(formatClock(NaN), '0:00')
})

test('resolvePath decodes and resolves relative refs', () => {
    assert.deepEqual(resolvePath('../Audio/00001%20Part%201.mp3', 'OEBPS/MediaOverlays/ch1.smil'), { path: 'OEBPS/Audio/00001 Part 1.mp3', fragment: '' })
    assert.deepEqual(resolvePath('../Text/ch1.xhtml#ch1-s1', 'OEBPS/MediaOverlays/ch1.smil'), { path: 'OEBPS/Text/ch1.xhtml', fragment: 'ch1-s1' })
    assert.deepEqual(resolvePath('#x', 'OEBPS/Text/ch1.xhtml'), { path: 'OEBPS/Text/ch1.xhtml', fragment: 'x' })
    assert.equal(resolvePath('https://evil.example/a.mp3', 'OEBPS/x.smil'), null)
    assert.equal(resolvePath('../../../../etc/passwd', 'OEBPS/MO/x.smil').path, 'etc/passwd') // cannot escape the zip root
})

test('timeline: order, tracks, states, malformed clips', async () => {
    const tl = await build()
    const ids = tl.entries.map(e => e.parId)
    assert.deepEqual(ids, ['ch1-s0', 'ch1-s1', 'ch1-s2', 'ch1-s3', 'ch1-s4', 'ch1-s4-a1', 'ch1-s4-after0', 'ch2-s0-w0', 'ch2-s0-w1', 'ch2-s1'])
    assert.equal(tl.tracks.length, 2)
    assert.equal(tl.tracks[0].path, 'OEBPS/Audio/00001 Part 1.mp3')
    assert.equal(tl.tracks[1].offset, 20.5)
    assert.ok(tl.entries.find(e => e.parId === 'ch1-s4-after0').audioOnly)
    assert.equal(tl.entries.find(e => e.parId === 'ch1-s2').type, 'storyteller:interpolated')
    // open-ended clipEnd is closed by the next clip of the same track
    assert.equal(tl.entries.find(e => e.parId === 'ch2-s0-w1').end, 5.1)
    // text-fragment ref kept verbatim for the reader to resolve
    assert.equal(tl.entries.find(e => e.parId === 'ch2-s1').fragment, ":~:text=Real isn't,made")
    const w = tl.warnings.join('\n')
    for (const needle of ['invalid clock', 'clipEnd before clipBegin', 'par without audio', 'missing media overlay', 'unparseable media overlay'])
        assert.match(w, new RegExp(needle))
    assert.deepEqual([...tl.sectionRanges.entries()], [[1, [0, 5]], [2, [6, 9]]])
})

test('timeline: audio → text lookups are exact', async () => {
    const tl = await build()
    const at = (track, t) => tl.entries[tl.atTrackTime(track, t).index].parId
    assert.equal(at(0, 0), 'ch1-s0')
    assert.equal(at(0, 1.328), 'ch1-s1')
    assert.equal(at(0, 5.2859), 'ch1-s1')
    assert.equal(at(0, 9.1), 'ch1-s3')
    assert.equal(at(0, 20.49), 'ch1-s4')
    assert.equal(at(1, 1), 'ch1-s4-a1')
    assert.equal(at(1, 4.2), 'ch2-s0-w0')
    assert.equal(tl.atTrackTime(0, 25).inside, false) // past the last clip of the track
    const g = tl.atGlobal(20.5 + 4.45)
    assert.equal(tl.entries[g.index].parId, 'ch2-s0-w1')
    assert.equal(tl.fromGlobal(-5).time, 0)
    assert.equal(tl.fromGlobal(1e9).track, 1)
})

test('timeline: text → audio and chapter helpers', async () => {
    const tl = await build()
    assert.equal(tl.entries[tl.findText('OEBPS/Text/ch1.xhtml', 'ch1-s3')].begin, 9.091)
    // a sentence split across two tracks maps to its first clip
    assert.equal(tl.entries[tl.findText('OEBPS/Text/ch1.xhtml', 'ch1-s4')].parId, 'ch1-s4')
    assert.equal(tl.findText('OEBPS/Text/ch1.xhtml', 'nope'), null)
    assert.equal(tl.firstOfSection(2), 7) // the pause before it is a part of the chapter, but nobody wants to jump into it
    assert.equal(tl.firstFromSection(0), 0)
    assert.equal(tl.firstFromSection(3), null)
})

test('timeline: real track duration from the audio element', async () => {
    const tl = await build()
    tl.setTrackDuration(0, 31.2) // file is longer than the last aligned clip
    assert.equal(tl.tracks[1].offset, 31.2)
    assert.equal(tl.duration, 31.2 + 9)
})

test('empty / absent overlays give an empty timeline (plain EPUB reading)', async () => {
    const tl = await buildTimeline({ sections: [{ id: 'a.xhtml', mediaOverlay: null }], loadText: async () => null, parseXML })
    assert.equal(tl.isEmpty, true)
    assert.equal(tl.duration, 0)
    assert.equal(tl.atGlobal(10), null)
})

test('text fragment directives', () => {
    assert.deepEqual(parseTextDirective(":~:text=Real%20isn't,made"), { prefix: null, start: "Real isn't", end: 'made', suffix: null })
    assert.deepEqual(parseTextDirective(':~:text=the-,Skin%20Horse,-said'), { prefix: 'the', start: 'Skin Horse', end: null, suffix: 'said' })
    assert.equal(parseTextDirective('ch1-s1'), null)
})

test('positions are validated and the newest wins', () => {
    assert.equal(normalizePosition({ v: 0 }), null)
    assert.equal(normalizePosition({ v: 1, cfi: 'javascript:alert(1)' }).cfi, undefined)
    const p = normalizePosition({ v: 1, cfi: 'epubcfi(/6/4!/4/2)', fraction: 4, narration: { track: 'OEBPS/Audio/a.mp3', time: 12.5, entry: 'x#y' } })
    assert.equal(p.fraction, 1)
    assert.equal(p.narration.time, 12.5)
    const a = { v: 1, fraction: 0.1, updated: '2026-12-25T10:00:00Z' }
    const b = { v: 1, fraction: 0.2, updated: '2026-12-25T11:00:00Z' }
    assert.equal(newest(a, b, null, 'junk').fraction, 0.2)
})

// ---------------------------------------------------------------- between chapters, and before the first line
const book = async sections => buildTimeline({
    sections: sections.map((_, i) => ({ id: `c${i}.xhtml`, mediaOverlay: { href: `c${i}.smil` } })), parseXML: s => new DOMParser().parseFromString(s, 'application/xml'),
    loadText: async p => `<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops"><body><seq>${sections[+/\d+/.exec(p)[0]].map(([type, id, b, e, track = 'a.mp3']) => `<par id="${id}-${b}" epub:type="${type && `storyteller:${type}`}"><text src="c${/\d+/.exec(p)[0]}.xhtml#${id}"/><audio src="${track}" clipBegin="${b}s" clipEnd="${e}s"/></par>`).join('')}</seq></body></smil>`,
})
test('the pause and "Chapter Two" after the last line belong to the chapter that comes', async () => {
    const tl = await book([[['matched', 's0', 0, 5], ['audio-only', 's0', 5, 12]], [['matched', 's1', 12, 15], ['matched', 's2', 15, 18], ['audio-only', 's2', 18, 20]]])
    assert.deepEqual(tl.entries.map(e => e.section), [0, 1, 1, 1, 1], 'the end of the last chapter stays where it is'); assert.equal(tl.entries[1].lead, true); assert.equal(tl.entries[1].textPath, 'c1.xhtml'); assert.deepEqual(tl.sectionRanges.get(1), [1, 4])
    assert.equal(tl.firstOfSection(1), 2); assert.equal(tl.firstFromSection(1), 2); assert.equal(tl.atTrackTime(0, 7).index, 1)
})
test('sound that is all a page has, or that is in another file, stays with its page', async () => {
    const only = await book([[['matched', 's0', 0, 5]], [['audio-only', 'x', 5, 9]], [['matched', 's1', 9, 12]]]); assert.deepEqual(only.entries.map(e => e.section), [0, 1, 2])
    const files = await book([[['matched', 's0', 0, 5], ['audio-only', 's0', 5, 9]], [['matched', 's1', 0, 3, 'b.mp3']]]); assert.deepEqual(files.entries.map(e => e.section), [0, 0, 1])
})
test('lines before the first one that was recognized are not sure; a book without the aligner\'s states has none', async () => {
    const tl = await book([[['audio-only', 's0', 0, 9], ['unmatched', 's0', 9, 20], ['dropped', 's1', 20, 21], ['matched', 's2', 21, 24], ['unmatched', 's3', 24, 26]], [['interpolated', 't0', 26, 28], ['matched', 't1', 28, 30]]])
    assert.deepEqual(tl.entries.map(e => !!e.unsure), [false, true, true, false, false, true, false]); assert.ok((await book([[['', 's0', 0, 3], ['', 's1', 3, 5]]])).entries.every(e => !e.unsure))
})
test('a tap on the first line finds the line, not the opening before it', async () => {
    const tl = await book([[['audio-only', 's0', 0, 23], ['matched', 's0', 23, 30]]]); assert.equal(tl.findText('c0.xhtml', 's0'), 1)
})

test('a sentence is not looked for in a page that has gone', () => {
    assert.equal(resolveFragment(null, 's12'), null)
    assert.equal(resolveFragment(undefined, ':~:text=once'), null)
})
