import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOMParser } from '@xmldom/xmldom'
import { chaptersOf, tidyNames, makeFiles, startPlace, bookName } from '../../src/audiobook.js'
import { buildTimeline } from '../../src/timeline.js'
import { planCuts } from '../../src/parts.js'

const item = (minutes, chapters = [], more = {}) => ({ Id: 'x', Name: 'A Book [B0ABC]', RunTimeTicks: minutes * 6e8, Chapters: chapters.map(([Name, m]) => ({ Name, StartPositionTicks: m * 6e8 })), ...more })
const names = i => chaptersOf(i).map(c => c.title)
async function open(i, track) {
    const { files } = makeFiles(i, track), n = chaptersOf(i).length, parseXML = s => new DOMParser().parseFromString(s, 'application/xml')
    for (const [, f] of files) parseXML(f)
    return buildTimeline({ sections: Array.from({ length: n }, (_, k) => ({ id: `c${k}.xhtml`, mediaOverlay: { href: `c${k}.smil` } })), loadText: async p => files.get(p), parseXML })
}

test('chapters: names, numbers, none, and rubbish', () => {
    assert.deepEqual(names(item(60, [['Prologue', 0], ['The Dog', 10]])), ['Prologue', 'The Dog'])
    assert.deepEqual(names(item(60, [['001', 0], ['002', 10], ['003', 20]])), ['Part 1', 'Part 2', 'Part 3'])
    assert.deepEqual(names(item(60, [['Intro', 0], ['', 10], ['2', 20]])), ['Intro', 'Chapter 2', 'Part 2'])
    assert.deepEqual(names(item(30)), ['A Book'])
    assert.deepEqual(names(item(200)).length, 7)
    assert.deepEqual(names(item(60, [['1984', 0], ['Two', 10], ['Three', 20]])), ['1984', 'Two', 'Three'])
    assert.deepEqual(names(item(60, [['B', 30], ['A', 10], ['A2', 10.001], ['Late', 61]])), ['Opening', 'A2', 'B'])
})
test('chapter names as they are found in a real collection', () => {
    const three = (f, n = [1, 2, 3]) => n.map(f), two = n => String(n).padStart(2, '0'), P = ['Part 1', 'Part 2', 'Part 3']
    for (const f of [n => `Interview with the Vampire-Part${two(n)}`, n => `Prince Lestat part ${n} of 3`, n => `00 - The Vampire Lestat-Part${two(n)}`, n => `Arthur C Clarke - Cradle - ${two(n)} of 11`, n => `Earthlight (Unabridged) - 00${n}`,
        n => `Clarke, Arthur C. - Richter 10 - ${two(n)} - 03`, n => `Arthur C Clarke - SO2 2010 Odyssey Two ${n}of6`, n => `The Ghost from the Grand Banks ${n}`, n => `The Last Theorem - Unb-00${n}`, n => `Alvin Journeyman 1-00${n}`, n => `Orson Scott Card - Shadows In Flight ${two(n)}-12`,
        n => `Card - The Worthing Saga - 00${n} of 106`, n => `Hidden Empire (${n} of 8)`, n => `Orson Scott Card - Earth Unaware -${two(n)}`, n => `The Lost Gate Part ${n} Mithermages Book 1`, n => `TheGateThiefUnabridgedPart${n}`, n => `Stephen King - The Stand; Complete & Uncut  pt.${n}`,
        n => `DW27 - The Last Hero - ${two(n)} (enhanced)`, n => `Ruins_ Pathfinder, Book 2 part ${n}`, () => 'The Colour of Magic: Discworld, Book 1', n => two(n)]) assert.deepEqual(tidyNames(three(f)), P, f(1))
    assert.deepEqual(tidyNames(three(n => `Fires of Heaven ${two(n)}`, [0, 1, 2])), ['Opening', 'Part 1', 'Part 2'])
    assert.deepEqual(tidyNames(three(n => `RP1 Enhanced - Chapter ${two(n)}`, [32, 33, 34])), ['Chapter 32', 'Chapter 33', 'Chapter 34'])
    assert.deepEqual(tidyNames(['Chapter 001 - 00:00:19', 'Chapter 002 - 01:14:18', 'Chapter 003 - 01:03:30']), ['Chapter 1', 'Chapter 2', 'Chapter 3'])
    assert.deepEqual(tidyNames(['Opening Credits - 00:01:38', 'Epigrah (I) - 00:00:52', 'Prologue - 00:27:03']), ['Opening Credits', 'Epigrah (I)', 'Prologue'])
    assert.deepEqual(tidyNames(['Chapter 001 Thank You for Volunteering  - 03:06:21', 'Chapter 002 Ayúdame  - 01:36:50']), ['Chapter 1 Thank You for Volunteering', 'Chapter 2 Ayúdame'])
    assert.deepEqual(tidyNames(['Heartfire 1-001', 'Heartfire 1-002', 'Heartfire 2-001']), P)
    assert.deepEqual(tidyNames(['ChildrenoftheMind_part1_001', 'ChildrenoftheMind_part1_002', 'ChildrenoftheMind_part2_001']), P)
    assert.deepEqual(tidyNames(['TheGateThiefUnabridgedPart1', 'TheGateThiefUnabridgedPart2', 'TheGateThiefUnabridgedPart2']), P)
    assert.deepEqual(tidyNames(['01 - Opening Credits', '02 - Dedication', '03 - 1', '04 - 2']), ['Opening Credits', 'Dedication', 'Part 1', 'Part 2'])
    assert.deepEqual(tidyNames(['01 His Dark Materials_ The Golden Compass (Book 1)_ Intro', '02  Epigraph', '03  Chapter One_ The Decanter', '04  Chapter Two', '05  Three', '06  Credits']), ['01 His Dark Materials: The Golden Compass (Book 1): Intro', 'Epigraph', 'Chapter One: The Decanter', 'Chapter Two', 'Three', 'Credits'])
    assert.deepEqual(tidyNames(['01 - Credits', '02 - Enchantment', '03 - Enchantment', '04 - Enchantment']), ['Credits', 'Part 2', 'Part 3', 'Part 4'])
    assert.deepEqual(tidyNames(['Dracula [Audible] - 01 - Opening Credits', 'Dracula [Audible] - 02 - Prefatory Note', 'Dracula [Audible] - 03 - Chapter I']), ['Opening Credits', 'Prefatory Note', 'Chapter I'])
    // these are fine and stay as they are
    for (const l of [['Prologue', 'Escape', 'Chapter 1', 'Chapter 2', 'Epilogue'], ['Chapter 1', 'Chapter 2', 'Chapter 10'], ['The Boy', 'The Dog', 'The Cat'], ['Dragon Hunt', 'Dragon Fire', 'Dragon Death'], ['Part One - Chapter 1', 'Chapter 2', 'Part Two - Chapter 1'], ['1984', '2010', '2061'], ['', 'A', 'B'], ['Book One', 'Book Two'], ['1. Visit of Pallas', '2. Departure', '3. Pylos']])
        assert.deepEqual(tidyNames(l), l)
})
test('the parts fit together without gaps and end with the file', async () => {
    for (const i of [item(61.7, [['a', 0], ['b', 0.5], ['c', 40]]), item(613.37), item(2)]) {
        const t = await open(i, 'A & B – 100%.m4b')
        assert.deepEqual(t.warnings, [])
        assert.equal(t.tracks.length, 1); assert.equal(t.tracks[0].path, 'A & B – 100%.m4b')
        assert.ok(Math.abs(t.duration - i.RunTimeTicks / 1e7) < 0.01)
        t.entries.forEach((e, k) => { if (k) assert.ok(Math.abs(e.begin - t.entries[k - 1].end) < 0.002) })
    }
})
test('a long chapter can be cut for a slow line', async () => {
    const t = await open(item(180, [['a', 0], ['b', 170]]), 'a.m4b'), cuts = planCuts(t, 0)
    assert.ok(cuts.length >= 4 && cuts.length <= 6, String(cuts))
})
test('names with markup and odd characters do no harm', async () => {
    const t = await open(item(20, [['<b>"A" & B</b>\u0001', 0], ['x', 10]]), "it's <x>.m4b")
    assert.equal(t.tracks[0].path, "it's <x>.m4b")
    assert.equal(bookName('[B01] Dune [Unabridged] Part 1 [B02]'), 'Dune Part 1')
})
test('where to begin', () => {
    const at = (ticks, known, saved, duration = 36000) => startPlace({ ticks: ticks * 1e7, known, duration, saved: saved == null ? null : { updated: '2026-12-01T00:00:00Z', narration: { track: 'a', time: saved } } }).time
    assert.equal(at(5000, true, 5012.5), 5012.5) // the same place: ours is exact
    assert.equal(at(5000, true, 9000), 5000)     // another app went on, or he chose it: Jellyfin's
    assert.equal(at(5000, true, null), 5000)
    assert.equal(at(0, true, 5000), 0)           // "from the beginning"
    assert.equal(at(0, false, 200), 200)         // too early for Jellyfin to remember
    assert.equal(at(0, false, 35990), 0)         // finished: starts again
    assert.equal(at(0, false, 5000), 0)          // marked as unplayed
    assert.equal(at(99999, true, null), 35999)
})
