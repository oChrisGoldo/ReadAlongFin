// Where chapters begin in the recording. The times are real ones: a long opening, "Chapter Two" between pauses, a last
// line that swallowed it. The sentences are made up, but have the length and the mishearings of the real ones.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wordsOf, locate, placeOf, settle } from '../../pipeline/starts.js'

/** "17.8-18.4 Chapter 1" -> a stretch of speech whose words are spread evenly over it. */
const say = (...lines) => lines.map(l => { const [, a, b, t] = /^([\d.]+)-([\d.]+) ?(.*)$/.exec(l), w = t.split(' ').filter(Boolean), d = (+b - +a) / (w.length || 1); return { a: +a, b: +b, words: w.map((x, i) => [x, +a + i * d, +a + (i + 1) * d]) } })
const line = (id, state, b, e, text) => ({ id, state, b, e, text })
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.2, `${m ?? ''} ${a} is not near ${b}`)
const show = list => list.map(l => `${l.id}:${l.state}`).join(' ')

test('words: numbers, apostrophes and accents compare as they are spoken', () => {
    assert.deepEqual(wordsOf('What’s two plus twenty-one?'), ['whats', '2', 'plus', '21']); assert.deepEqual(wordsOf('OK, 1,200 cafés'), ['okay', '1200', 'cafes']); assert.deepEqual(wordsOf('[ — ]'), [])
    assert.deepEqual(wordsOf('twenty two'), ['22']); assert.deepEqual(wordsOf('ten two'), ['10', '2'])
})
const OPENING = say('0.56-2.54 Someone Studios presents', '2.94-4.56 The Long Way Home', '5.14-6.64 written by Some Author', '7.28-7.9 performed', '8.22-9.1 by A Narrator', '11.88-12.44 for John', '12.9-13.3 Paul', '17.8-18.46 Chapter 1', '21.02-22.54 Once five plus five', '23.92-25.98 Nothing about the answer surprises me', '27.28-28.06 Im hungry', '29.1-30.22 I go back to bed')
test('an opening that is not in the book: the first line begins when it is spoken', () => {
    const after = [line('s0', 'unmatched', 0, 9.32, 'What’s five plus five?'), line('s1', 'unmatched', 9.32, 26.74, 'Nothing about the answer surprises me.'), line('s2', 'matched', 26.74, 28.6, 'I’m hungry.'), line('s3', 'matched', 28.6, 30.64, 'I go back to bed.'), line('s4', 'matched', 30.64, 33, 'Some time goes by.'), line('s5', 'matched', 33, 34, 'There it is again.')]
    const p = placeOf([], after); assert.equal(p.from, 0); assert.equal(p.head.at(-1).id, 's4')
    const r = settle(p, OPENING); near(r.first, 20.9); assert.equal(show(r.after), 's0-before0:audio-only s0:matched s1:matched s2:matched s3:matched s4:matched'); near(r.after[2].b, 23.8, 's1'); near(r.after[0].e, 20.9); assert.equal(r.after.at(-1).e, 33)
})
const SECOND = say('2213.72-2215.44 It could only mean one single thing', '2216.42-2217.3 This is not my house', '2221.58-2222.26 Chapter 2', '2225-2225.5 Okay', '2226.54-2227.16 take a seat', '2227.7-2229.44 Lets not begin to invent new stories', '2230.22-2231 Yes')
test('"Chapter Two" between two pauses: the old chapter ends with its last line, the new one begins with the announcement', () => {
    const before = [line('a7', 'matched', 2212.4, 2215.94, 'It could only mean one single thing.'), line('a8', 'matched', 2215.94, 2217.3, 'This is not my house.'), line('a8-after0', 'audio-only', 2217.3, 2224.46, '')], after = [line('b0', 'matched', 2224.46, 2227.14, 'Okay, take a seat.'), line('b1', 'matched', 2227.14, 2229.7, 'Let’s not begin to invent new stories.')]
    const r = settle(placeOf(before, after), SECOND); assert.equal(show(r.before), 'a8:matched a8-after0:audio-only'); near(r.before[0].e, 2217.4); near(r.before[1].e, 2221.28)
    assert.equal(show(r.after), 'b0-before0:audio-only b0:matched b1:matched'); near(r.after[0].b, 2221.28); near(r.first, 2224.88)
})
test('a last line that swallowed the pause and the announcement gets its own time back', () => {
    const before = [line('a1', 'matched', 6171.62, 6173.98, 'This lamp I’m looking at, it’s not the moon.'), line('a2', 'unmatched', 6173.98, 6187.24, 'I’m in a different solar system.')], after = [line('b0', 'matched', 6187.24, 6188.5, 'Okay.'), line('b1', 'matched', 6188.5, 6194.18, 'I think it’s time I took a long look at these buttons!'), line('b2', 'matched', 6194.18, 6197, 'How did I get into this place?')]
    const r = settle(placeOf(before, after), say('6172.18-6173.34 This lamp Im looking at', '6174.68-6175.26 its not', '6175.58-6176.26 the moon', '6177.9-6180.08 Im in a different solar system', '6184.28-6185.04 Chapter 4', '6187.74-6188.26 Okay', '6189-6194 I think its time I took a long look at these buttons', '6194.7-6195.94 How did I get'))
    assert.equal(show(r.before), 'a1:matched a2:matched a2-after0:audio-only'); near(r.before[1].b, 6177.78); near(r.before[1].e, 6180.18); near(r.after[0].b, 6183.98); near(r.after[1].b, 6187.62, 'one short word, close to where it was')
})
test('a last line that the aligner put behind the announcement comes back to where it was said', () => {
    const before = [line('a0', 'matched', 18470, 18475.02, 'The bridge is just wide enough for one car.'), line('a0-after0', 'audio-only', 18475.02, 18484.48, ''), line('a1', 'matched', 18484.48, 18486.46, 'They want to talk.')], after = [line('b0', 'dropped', 18486.46, 18486.78, 'I let the paper boat drift in the pond.'), line('b1', 'matched', 18486.78, 18492.72, 'It is nearly unsinkable, so I do not worry.'), line('b2', 'matched', 18492.72, 18494.7, 'Is that a wise idea?')]
    const r = settle(placeOf(before, after), say('18470.2-18474.8 The bridge is just wide enough for one car', '18476-18477 They want to talk', '18481-18481.8 Chapter 9', '18484.8-18486.7 I let the paper boat drift in the pond', '18487.3-18491.8 It is nearly unsinkable so I do not worry', '18493-18494.2 Is that a wise idea'))
    assert.equal(show(r.before), 'a0:matched a1:matched a1-after0:audio-only'); near(r.before[1].b, 18475.88); near(r.after[0].b, 18480.7); near(r.first, 18484.68); assert.equal(show(r.after), 'b0-before0:audio-only b0:matched b1:matched b2:matched')
})
test('a heading in the text is what "Chapter Three" says: it is marked while it is spoken', () => {
    const before = [line('a9', 'matched', 2657, 2661.38, 'They screamed in anger as I shut the gate.')], after = [line('b0', 'unmatched', 2661.38, 2668.24, '[ 3 ]'), line('b1', 'matched', 2668.24, 2672.48, 'The second the gate shut, a message came up.'), line('b2', 'matched', 2672.48, 2674.6, 'Welcome to the main hall')]
    const r = settle(placeOf(before, after), say('2657.5-2660.8 They screamed in anger as I shut the gate', '2664.9-2665.7 Chapter 3', '2668.3-2671 The second the gate shut a message came up', '2672.6-2674 Welcome to the main hall'))
    assert.equal(show(r.after), 'b0:matched b1:matched b2:matched'); near(r.first, 2664.78); near(r.after[1].b, 2668.18)
})
test('a number in the opening is not the heading of the first chapter', () => {
    const after = [line('s0', 'matched', 8.5, 10, '[ 1 ]'), line('s1', 'matched', 18.9, 25.8, 'The change came at about three in the morning.'), line('s2', 'matched', 25.8, 31, 'Everybody who was asleep did not notice it.')]
    const r = settle(placeOf([], after), say('1-3 Some Theater presents', '4-6 The Long Way Home', '8.6-9.6 book 1', '11-14 read by A Narrator', '18.4-21 The change came at about three in the morning', '25.9-29 Everybody who was asleep did not notice it')); near(r.first, 18.28)
    assert.equal(r.after[0].state, 'audio-only'); assert.ok(r.after[0].e > 17, JSON.stringify(r.after[0])); assert.equal(r.after.find(l => l.id === 's0').state, 'unmatched')
})
test('a last line that was misheard is not taken for the announcement', () => {
    const before = [line('a1', 'matched', 5250.58, 5253.3, 'You are both in a lot of trouble.'), line('a2', 'matched', 5253.3, 5255, 'Yep, I said.')], after = [line('b0', 'unmatched', 5255, 5263, '5'), line('b1', 'matched', 5263, 5267.2, 'The dog had grown to twice its size.'), line('b2', 'matched', 5267.2, 5270, 'He was hungry all the time now.')]
    const r = settle(placeOf(before, after), say('5250.8-5253 You are both in a lot of trouble', '5253.5-5254.4 Yes sir', '5259-5259.5 Chapter', '5263.1-5266 The dog had grown to twice its size', '5267.4-5269.6 He was hungry all the time now'))
    assert.equal(r.before.at(-1).state, 'audio-only'); near(r.after[0].b, 5258.7)
})
test('nothing of the new chapter was heard: everything stays as it was', () => {
    const before = [line('a1', 'matched', 10, 14, 'One two three four five six.')], after = [line('b0', 'unmatched', 14, 20, 'Completely different words stand here.'), line('b1', 'matched', 20, 24, 'And here as well, of course.')]
    assert.equal(settle(placeOf(before, after), say('10-14 one two three four five six', '16-23 background music playing loudly')), null); assert.equal(settle(placeOf(before, after), []), null)
})
test('no announcement: only the pause lies between the chapters', () => {
    const before = [line('a1', 'matched', 10, 13, 'The door closed behind them.')], after = [line('b0', 'matched', 13, 20, 'Morning came with heavy rain.'), line('b1', 'matched', 20, 23, 'Nobody wanted to get up.')]
    const r = settle(placeOf(before, after), say('10-12 The door closed behind them', '17-19 Morning came with heavy rain', '20.2-22 Nobody wanted to get up')); assert.equal(show(r.before), 'a1:matched a1-after0:audio-only'); assert.equal(show(r.after), 'b0:matched b1:matched'); near(r.first, 16.88)
})
test('a word of the opening that is in the first line as well does not pull the line forward', () => {
    const [a] = locate(['The house was empty that night.'], say('1-2 The', '3-5 a story by the house of books', '20-23 The house was empty that night')); near(a.begin, 20)
})
