import { test } from 'node:test'
import assert from 'node:assert/strict'
import { best, clean, rateLength, similarity } from '../../pipeline/match.js'

const book = (title, author) => ({ titles: [clean(title)], author })

test('titles: ASIN, edition notes and subtitles do not matter', () => {
    assert.equal(clean('Pride and Prejudice [B00ABC1234]'), 'Pride and Prejudice')
    assert.equal(clean('Emma: A Novel (Unabridged)'), 'Emma')
    for (const [a, b] of [['The Happy Prince [X1]', 'The Happy Prince'], ['Frankenstein', 'Frankenstein; or, the Modern Prometheus'], ['Moby-Dick', 'Moby Dick: Or, the Whale'], ['Les Misérables', 'Les Miserables'], ['Alice’s Adventures in Wonderland', "Alice's Adventures in Wonderland"]])
        assert.ok(similarity(a, b) >= 0.5, `${a} / ${b}: ${similarity(a, b)}`)
})

test('titles: neighbours in a series are told apart', () => {
    assert.ok(similarity('The Return of Tarzan', 'Tarzan of the Apes') < 0.75)
    assert.ok(similarity('Little Women Book 2', 'Little Women Book 3') < 0.5)
    assert.ok(similarity('Henry IV Part One', 'Henry IV Part Two') < 0.5)
    assert.ok(similarity('Volume II', 'Volume 2') > 0.9)
})

test('same title, different author is not a match', () => {
    assert.ok(best(book('Emma', 'Jane Austen'), { title: 'Emma', authors: ['Jane Austen'] }) > 0.95)
    assert.ok(best(book('Emma', 'Jane Austen'), { title: 'Emma', authors: ['Alexander McCall Smith'] }) < 0.6)
    assert.ok(best(book('Emma', 'Jane Austen'), { title: 'Emma', authors: ['Austen, Jane'] }) > 0.95)
})

test('length: abridged recordings and samples are held back', () => {
    assert.equal(rateLength(122000, 11.6 * 3600).ok, true)
    assert.match(rateLength(122000, 3 * 3600).why, /abridged/)
    assert.match(rateLength(8000, 11 * 3600).why, /too short/)
    assert.equal(rateLength(0, 100).ok, false)
})

test('notes in brackets describe the file, not the work; book numbers still count', () => {
    const book = { titles: ["Carl's Doomsday Scenario"], author: 'Matt Dinniman' }
    assert.ok(best(book, { title: "Carl's Doomsday Scenario (Vellum3.0.4_2022-06-23-28_Improved)", authors: ['Matt Dinniman'] }) >= 0.95)
    assert.ok(best({ titles: ['Dungeon Crawler Carl, Book 1'], author: 'Matt Dinniman' }, { title: 'Dungeon Crawler Carl, Book 2 (Improved)', authors: ['Matt Dinniman'] }) < 0.5)
    assert.ok(best(book, { title: 'The Gate of the Feral Gods (Improved)', authors: ['Matt Dinniman'] }) < 0.5)
})
