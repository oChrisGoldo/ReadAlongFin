import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOMParser } from '@xmldom/xmldom'
import { guessWords, packWords, unpackWords, wordAtTime, wordsPath } from '../../src/words.js'
import { chapterWords, heardWords, placeWords } from '../../pipeline/words.js'

const page = s => new DOMParser({ onError() { } }).parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${s}</body></html>`, 'application/xhtml+xml')

test('word times survive being written and read', () => {
    const s = new Map([['a-s1', { length: 20, words: [{ start: 1, end: 6, at: 12.34 }, { start: 7, end: 12, at: 12.9 }, { start: 14, end: 19, at: 13 }] }], ['a-s2', { length: 3, words: [] }]])
    const back = unpackWords(packWords(s))
    assert.deepEqual([...back.keys()], ['a-s1'])
    assert.deepEqual(back.get('a-s1'), s.get('a-s1'))
    assert.equal(wordsPath('OEBPS/Text/ch 1.xhtml'), 'META-INF/words/OEBPS/Text/ch 1.xhtml.json')
})

test('damaged word files are the same as none', () => {
    for (const bad of ['', '{', '[]', 'null', '{"v":2,"s":{}}', '{"v":1}', '{"v":1,"s":{"a":[5,1,0,9,0]}}', '{"v":1,"s":{"a":[5,1,0]}}', '{"v":1,"s":{"a":"x"}}', '{"v":1,"s":{"a":[5,1,0,-1,0]}}', '{"v":1,"s":{"a":[5,null,0,1,0]}}'])
        assert.equal(unpackWords(bad).size, 0, bad)
})

test('the word at a time', () => {
    const w = [{ at: 1 }, { at: 2 }, { at: 2 }, { at: 5 }]
    assert.deepEqual([0, 1, 1.9, 2, 4.99, 5, 90].map(t => wordAtTime(w, t)), [-1, 0, 0, 2, 2, 3, 3])
    assert.equal(wordAtTime([], 3), -1)
})

test('without measured words the place is guessed by letters, and stays within the sentence', () => {
    const text = 'I am, however, extraordinarily well.', w = guessWords(text, 10, 20)
    assert.deepEqual(w.map(x => text.slice(x.start, x.end)), ['I', 'am', 'however', 'extraordinarily', 'well'])
    assert.equal(w[0].at, 10)
    assert.ok(w.every((x, i) => x.at < 20 && (!i || x.at > w[i - 1].at)))
    assert.deepEqual(guessWords('…', 1, 2), [])
})

test('words get their letters; those that were not heard share the time between their neighbours', () => {
    const text = 'He said: “the old, old man.”'
    const words = [['He', 1, 1.2], ['said', 1.2, 1.6], ['the', null, null], ['old', null, null], ['old', 2.6, 2.9], ['man', 2.9, 3.4]].map(([text, b, e]) => ({ text, b, e }))
    const r = placeWords({ text, words, begin: 1, end: 3.5 })
    assert.deepEqual(r.words.map(w => text.slice(w.start, w.end)), ['He', 'said', 'the', 'old', 'old', 'man'])
    assert.equal(r.length, text.length)
    assert.ok(r.words[2].at >= 1.6 && r.words[3].at > r.words[2].at && r.words[3].at < 2.6, JSON.stringify(r.words))
    // no gap was left for them
    const tight = placeWords({ text, begin: 1, end: 3.5, words: words.map((w, i) => i === 1 ? { ...w, e: 2.6 } : w) })
    assert.ok(tight.words.every((w, i) => !i || w.at > tight.words[i - 1].at), JSON.stringify(tight.words))
})

test('better no words than wrong ones', () => {
    const text = 'One two three four five.', at = (list, begin = 0, end = 5) => placeWords({ text, begin, end, words: ['One', 'two', 'three', 'four', 'five'].map((t, i) => ({ text: t, b: list[i], e: list[i] === null ? null : list[i] + 0.5 })) })
    assert.ok(at([0, 1, 2, 3, 4]))
    assert.equal(at([0, null, null, null, 4]), null, 'too few were heard')
    assert.equal(at([0, 3, 2, 3, 4]), null, 'backwards')
    assert.equal(at([10, 11, 12, 13, 14]), null, 'from another place')
    assert.equal(placeWords({ text: 'Something else.', begin: 0, end: 5, words: [{ text: 'One', b: 0, e: 1 }] }), null, 'another text')
    // the beginning of a chapter was corrected: the first word begins with its sentence
    assert.equal(at([1.8, 2.4, 3, 3.5, 4], 2).words[0].at, 2)
})

test('a chapter: the second pass of the aligner is laid over the book', () => {
    const marked = page('<p><span id="c-s0"><span id="c-s0-w0">Once</span> <span id="c-s0-w1"><em>upon</em></span> a <span id="c-s0-w2">time</span>.</span> <span id="c-s1"><span id="c-s1-w0">Never</span> <span id="c-s1-w1">heard</span>.</span></p>')
    const book = page('<p><span id="c-s0">Once <em>upon</em> a time.</span> <span id="c-s1">Never heard.</span></p>')
    const par = (id, b, e) => `<par id="${id}" epub:type="storyteller:matched"><text src="../c.xhtml#${id}"/><audio src="../Audio/A%20&amp;%20B's.m4b" clipBegin="${b}s" clipEnd="${e}s"/></par>`
    const smil = `<smil><body><seq><seq epub:type="text-range-small" epub:textref="../c.xhtml#c-s0">${par('c-s0-w0', '1.000', '1.200')}${par('c-s0-w1', '1.200', '1.500')}${par('c-s0-w2', '1.700', '2.000')}</seq>${par('c-s1', '2.000', '3.000')}</seq></body></smil>`
    assert.deepEqual([...heardWords(smil).keys()], ['c-s0'])
    const sentences = [{ id: 'c-s0', begin: 1, end: 2, audio: "../Audio/A%20&%20B's.m4b" }, { id: 'c-s1', begin: 2, end: 3, audio: "../Audio/A%20&%20B's.m4b" }]
    const r = chapterWords({ marked, markedSmil: smil, page: book, sentences })
    assert.deepEqual([...r.sentences.keys()], ['c-s0'])
    assert.deepEqual(r.sentences.get('c-s0'), { length: 17, words: [{ start: 0, end: 4, at: 1 }, { start: 5, end: 9, at: 1.2 }, { start: 12, end: 16, at: 1.7 }] })
    // the same words from another recording mean nothing here
    assert.equal(chapterWords({ marked, markedSmil: smil, page: book, sentences: sentences.map(s => ({ ...s, audio: '../Audio/other.m4b' })) }).sentences.size, 0)
})
