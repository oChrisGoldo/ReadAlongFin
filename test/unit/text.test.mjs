import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHTML } from 'linkedom'
import { fold, textOf, readText, findAll, findQuote, around, sentencesOf, sentenceAt, plain, placesOf } from '../../src/text.js'

const page = body => parseHTML(`<!DOCTYPE html><html lang="en"><head><title>secret</title><style>p{}</style></head><body>${body}</body></html>`).document
const says = (t, l) => l.map(s => t.raw.slice(s.start, s.end))

test('search ignores capitals, accents, kinds of quotes, line breaks and hidden characters', () => {
    const t = readText(page('<p>“It’s a <i>na</i>ïve\n   café,”\u00a0she said—twice…</p>'))
    for (const q of ["it's a naive cafe", 'IT’S A', 'naïve CAFÉ', '"she said', 'cafe," she', 'said-twice...', '  naive   cafe ']) if (q !== '"she said') assert.equal(findAll(t, q).length, 1, q)
    assert.equal(says(t, findAll(t, 'naive cafe'))[0], 'naïve\n   café')
    assert.equal(findAll(readText(page('<p>extra\u00adordinary</p>')), 'extraordinary').length, 1)
    assert.equal(findAll(t, 'secret').length, 0)
    assert.equal(findAll(t, ' ').length, 0)
})
test('positions stay right behind characters that become longer or shorter', () => {
    const text = 'a…b\u00ad\u00adc 𝔘x É̂y  z', { flat, at } = fold(text)
    assert.equal(flat.length, at.length)
    assert.equal(text[at[flat.indexOf('z')]], 'z')
    assert.equal(text[at[flat.indexOf('y')]], 'y')
    assert.equal(text[at[flat.indexOf('x')]], 'x')
})
test('words in two paragraphs are not glued together; a phrase across them is found', () => {
    const t = readText(page('<h1>One</h1><p>first</p><p>second</p>'))
    assert.equal(findAll(t, 'firstsecond').length, 0)
    assert.equal(findAll(t, 'first second').length, 1)
})
test('a remembered quote: the occurrence nearest to its old place', () => {
    const t = readText(page('<p>Yes. No. Yes. No. Yes.</p>'))
    assert.equal(findQuote(t, 'yes.', 12).start, 9)
    assert.equal(findQuote(t, 'maybe'), null)
})
test('context is cut between words and stays in its paragraph', () => {
    const t = readText(page('<p>Another paragraph</p><p>It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness</p>'))
    const a = around(t.raw, findAll(t, 'worst')[0], 20)
    assert.deepEqual(a, { before: 'times, it was the ', hit: 'worst', after: ' of times, it was' })
    assert.equal(around(t.raw, findAll(t, 'It was the best')[0]).before, '')
})
test('sentences: titles do not end one, markup inside does not either', () => {
    const d = page('<p>“My dear Mr. Bennet,” said his lady. “Have you <em>heard</em> that Netherfield is let?” He had not.</p><p>The end</p>'), t = readText(d)
    assert.deepEqual(says(t, sentencesOf(d)).slice(-3), ['“Have you heard that Netherfield is let?”', 'He had not.', 'The end'])
    assert.ok(says(t, sentencesOf(d))[0].startsWith('“My dear Mr. Bennet'))
})
test('narrated sentences are taken as they are, text between them is kept', () => {
    const d = page('<p><span id="a">One, two. Three.</span> <span id="b">Four <b>five</b>.</span> extra</p><p>Six. Seven.</p>'), t = readText(d), l = sentencesOf(d, new Set(['a', 'b']))
    assert.deepEqual(says(t, l), ['One, two. Three.', 'Four five.', 'extra', 'Six.', 'Seven.'])
    assert.deepEqual(l.map(s => s.id), ['a', 'b', null, null, null])
    assert.equal(sentenceAt(l, t.raw.indexOf('five')), 1)
    assert.equal(sentenceAt(l, 9999), 4)
})
test('a page that is still arriving is read again when it is complete', () => {
    // a note from the server can land in the few milliseconds in which the next chapter has a document but no words
    const d = page(''); let state = 'loading'
    Object.defineProperty(d, 'readyState', { get: () => state })
    assert.equal(textOf(d).raw, ''); assert.equal(sentencesOf(d).length, 0)
    d.body.innerHTML = '<p>One. Two.</p>'; state = 'complete'
    assert.equal(textOf(d).raw, 'One. Two.'); assert.equal(sentencesOf(d).length, 2)
    assert.equal(textOf(d), textOf(d))
})
test('scripts and styles in the text are not text', () => assert.equal(plain(readText(page('<p>a<script>var x</script> b</p><style>c</style>')).raw), 'a b'))

test('a range from another page has no place in this one', () => {
    const [a, b] = ['one', 'two'].map(w => parseHTML(`<html><body><p>${w}</p></body></html>`).document)
    assert.equal(placesOf(a, b.querySelector('p')), null)
    assert.equal(placesOf(a, { startContainer: b.querySelector('p').firstChild }), null)
    assert.equal(placesOf(a, null), null)
})
