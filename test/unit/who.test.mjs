import { test } from 'node:test'
import assert from 'node:assert/strict'
import { called, known, readWho, stands } from '../../src/who.js'
import { addChapter, pieces } from '../../pipeline/who.js'

const file = o => JSON.stringify({ v: 1, chapters: ['a.xhtml', 'gone.xhtml', 'b.xhtml'], people: [{ name: 'Tom Riddle', also: [[2, 'Lord Voldemort']], notes: [[0, 'A quiet boy.'], [2, 'The villain.']] }, { name: 'Ann', also: [], notes: [[1, 'Only in a chapter that is not here.']] }], ...o })
const at = c => ['a.xhtml', 'b.xhtml'].indexOf(c)

test('the file: chapters by their path; what is damaged is left out', () => {
    const p = readWho(file(), at)
    assert.deepEqual(p, [{ name: 'Tom Riddle', also: [[1, 'Lord Voldemort']], notes: [[0, 'A quiet boy.'], [1, 'The villain.']] }])
    for (const bad of ['', '{', 'null', file({ v: 2 }), file({ people: 'x' }), file({ chapters: null }), file({ people: [null, { name: 5 }, { name: 'X', notes: [[0]] }, { name: 'Y', notes: [['0', 'text']] }] })]) assert.deepEqual(readWho(bad, at), [], bad)
})

test('nothing is given away: a note and another name count once their chapter is over', () => {
    const [tom] = readWho(file(), at)
    assert.equal(known(tom, 0, 'Once upon a time'), null, 'not met yet')
    let k = known(tom, 0, 'Then Tom Riddle came in'); assert.deepEqual([k.name, k.also, k.notes, k.here], ['Tom Riddle', [], [], true])
    k = known(tom, 1, 'And Lord Voldemort'); assert.deepEqual([k.also, k.notes, k.here], [[], [[0, 'A quiet boy.']], false])
    k = known(tom, Infinity, ''); assert.deepEqual([k.also, k.notes.length], [['Lord Voldemort'], 2])
})

test('who goes by a word', () => {
    const list = [{ name: 'Mr. Bennet', also: [] }, { name: 'Elizabeth Bennet', also: ['Lizzy'] }, { name: 'Princess Donut the Queen Anne Chonk', also: [] }]
    const who = w => called(list, w).map(p => p.name)
    assert.deepEqual(who('Bennet’s'), ['Mr. Bennet', 'Elizabeth Bennet']); assert.deepEqual(who('“Lizzy,”'), ['Elizabeth Bennet']); assert.deepEqual(who('Donut'), ['Princess Donut the Queen Anne Chonk'])
    for (const nobody of ['bennet', 'the', 'The', 'Queen', 'Ben', 'D', '']) assert.deepEqual(who(nobody), [], nobody)
})

test('what the model says is checked against the chapter', () => {
    const people = [], text = 'Mr. Darcy looked at Elizabeth Bennet. “Lizzy!” cried Mrs. Bennet. The old man slept.'
    const say = (name, note, also = [], k = '') => ({ name, note, also, known: k })
    addChapter(people, [say('Mr. Darcy', 'A proud man.'), say('Elizabeth Bennet', 'A lively young woman.', ['Lizzy', 'Eliza']), say('Mrs. Bennet', 'A nervous mother.'), say('Mr. Wickham', 'Not in this chapter.'), say('The old man', 'Sleeps.'), say('He', 'Nobody.'), say('narrator', 'x')], 3, text)
    assert.deepEqual(people.map(p => [p.name, p.also]), [['Mr. Darcy', []], ['Elizabeth Bennet', [[3, 'Lizzy']]], ['Mrs. Bennet', []]])
    addChapter(people, [say('Lizzy', 'Walks to Netherfield alone.', [], 'Elizabeth Bennet'), say('Fitzwilliam Darcy', 'Admires her eyes.', ['Mr. Darcy'], ''), say('Mr. Bennet', 'A father who hides in his library.')], 4, 'Lizzy walked. Fitzwilliam Darcy, that is Mr. Darcy, saw her. Mr. Bennet read.')
    assert.deepEqual(people.map(p => [p.name, p.notes.length]), [['Mr. Darcy', 2], ['Elizabeth Bennet', 2], ['Mrs. Bennet', 1], ['Mr. Bennet', 1]])
    assert.deepEqual(people[0].also, [[4, 'Fitzwilliam Darcy']])
    addChapter(people, [say('Mr. Darcy', 'Admires her eyes.')], 5, 'Mr. Darcy again'); assert.equal(people[0].notes.length, 2, 'the same words twice')
})

test('long chapters go in pieces between paragraphs; names are whole words', () => {
    const t = Array.from({ length: 50 }, (_, i) => `Line ${i} ${'x'.repeat(90)}`).join('\n'), p = pieces(t, 1000)
    assert.ok(p.length > 4 && p.every(x => x.length <= 1000 && x.startsWith('Line'))); assert.equal(p.join('\n'), t); assert.deepEqual(pieces('short'), ['short'])
    assert.ok(stands('Ann', 'then Ann’s hat') && !stands('Ann', 'then Annie') && stands('Zoë', 'Zoe came') && !stands('Rose', 'a rose') && stands('Rose', 'ROSE WOKE early') && stands("O'Neil", 'Mr. O’Neil'))
})
