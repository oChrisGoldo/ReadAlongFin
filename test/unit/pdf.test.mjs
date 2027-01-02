import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chapters, describePdf, dropFurniture, isScan, paragraphs, readPdf, toEpub } from '../../pipeline/pdf.js'
import { clean, pdfScore } from '../../pipeline/match.js'

/** A page as it is printed: text from 50 to 350, a new line every 14; "> " moves a line in, "^ " makes it big, "| " puts it in the middle. */
const W = 5, page = (lines, head, foot) => {
    const out = [], put = (text, x0, y, size = 10) => out.push({ text, x0, x1: x0 + text.length * W * size / 10, y, size })
    if (head) put(head, 150, 30)
    lines.forEach((t, i) => { const y = 60 + i * 14, big = t.startsWith('^ '), mid = t.startsWith('| '), s = t.replace(/^[>^|] /, ''); if (s) put(s, big || mid ? 200 - s.length * W * (big ? 1.6 : 1) / 2 : t.startsWith('> ') ? 64 : 50, y, big ? 16 : 10) })
    if (foot) put(foot, 195, 560)
    return { lines: out, width: 400, height: 600 }
}
const full = s => s.padEnd(60, '~').slice(0, 60).replace(/~+/, m => ` ${'so and so on '.repeat(6)}`.slice(0, m.length)).replace(/ $/, 'n') // a line that reaches the right edge
const texts = pages => paragraphs(pages).map(p => `${p.kind}:${p.text}`)

test('a first line that is moved in begins a paragraph, also on the next page', () => {
    const t = texts([page([full('The first line of the book'), full('goes on here'), 'and ends.', `> ${full('Another one').slice(0, 57)}`, full('that runs over')]), page([full('the end of the page'), 'until here.', '> Short talk.', '> And an answer.', `> ${full('The last').slice(0, 57)}`, 'one.'])])
    assert.equal(t.length, 5)
    assert.match(t[1], /^p:Another one.*that runs over.*the end of the page.*until here\.$/)
    assert.deepEqual(t.slice(2, 4), ['p:Short talk.', 'p:And an answer.'])
})

test('words that were cut are whole again; words with a hyphen keep it', () => {
    const t = texts([page([full('A wonderful day, and a well-known man').replace(/.{6}$/, 'wonder-'), full('ful things and then a').replace(/.{5}$/, 'well-'), full('known story').replace(/.{5}$/, 'some-'), 'thing.'])]).join()
    assert.match(t, /wonderful things/); assert.match(t, /well-known story/); assert.match(t, /something\.$/)
})

test('page numbers and the title above every page go; chapter numbers stay', () => {
    const pages = ['red', 'green', 'blue', 'black', 'white', 'brown'].map((w, i) => [w, i + 1]).map(([w, n]) => page(n % 2 ? [`| CHAPTER ${(n + 1) / 2}`, '', '', full(`The ${w} one begins`), full(`with ${w}`), `this ${w}.`] : [full(`It goes ${w}`), full(`on ${w}`), `and ${w}.`], n % 2 ? '' : 'THE LONG TITLE', String(n + 10)))
    assert.equal(dropFurniture(pages), 9)
    const c = chapters(paragraphs(pages))
    assert.deepEqual(c.map(x => x.title), ['CHAPTER 1', 'CHAPTER 2', 'CHAPTER 3'])
    assert.ok(!JSON.stringify(c).includes('LONG TITLE'))
    // also on a page with hardly anything on it
    const few = ['one', 'two', 'three', 'four', 'five'].map((w, i) => page(i === 3 ? [`The ${w}.`] : [full(`The ${w} begins`), full(`with ${w}`), full(`and ${w}`), `this ${w}.`], '', String(i + 7)))
    assert.equal(dropFurniture(few), 5)
})

test('a number and its title are one heading; roman numbers alone are headings, too', () => {
    const one = chapters(paragraphs([page(['^ Chapter One', '', '^ The Storm', '', '', full('It was'), 'dark.']), page(['^ Chapter Two', '', '^ The Calm', '', '', full('It was'), 'bright.'])]))
    assert.deepEqual(one.map(x => x.title), ['Chapter One: The Storm', 'Chapter Two: The Calm'])
    const two = chapters(paragraphs([page(['| I', '', '', full('It was'), 'dark.']), page(['| II', '', '', full('It was'), 'bright.'])]))
    assert.deepEqual(two.map(x => x.title), ['I', 'II'])
})

test('the bookmarks of the PDF say where chapters begin', () => {
    const parts = paragraphs([1, 2, 3, 4].map(n => page([full(`Page ${n}`), 'ends.'])))
    assert.deepEqual(chapters(parts, [{ title: 'A', page: 0 }, { title: 'B', page: 1 }, { title: 'C', page: 3 }]).map(c => [c.title, c.parts.length]), [['A', 1], ['B', 2], ['C', 1]])
})

test('a printed table of contents is left out', () => {
    assert.deepEqual(texts([page(['| CONTENTS', '', 'The Storm .......... 5', 'The Calm .......... 17', 'The Sea .......... 30', 'The Land .......... 44']), page([full('It was'), 'dark.'])]).length, 1)
})

// ---- a real file, as small as it gets
function pdf(pages, info = '') {
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< ${info} >>`]
    for (const lines of pages) { const s = lines.map(([text, x, y, size = 10]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n'); objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`) }
    let out = '%PDF-1.4\n'; const at = objects.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
    const x = out.length
    return new TextEncoder().encode(`${out}xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${at.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${x}\n%%EOF`)
}
test('from the file to an EPUB', async () => {
    const line = 'the quick brown fox and the lazy dog went to see that', file = pdf([1, 2].map(n => [[`Chapter ${n}`, 150, 540, 18], [line, 50, 500], [line, 50, 486], ['of it.', 50, 472]]), '/Title (A Small Book) /Author (Ann Author)')
    assert.deepEqual(await describePdf(file), { locked: false, title: 'A Small Book', authors: ['Ann Author'], pages: 2 })
    const b = await readPdf(file)
    assert.deepEqual([b.title, b.language, b.pages, b.chapters.map(c => c.title)], ['A Small Book', 'en', 2, ['Chapter 1', 'Chapter 2']])
    assert.equal(b.chapters[0].parts[1].text, `${line} ${line} of it.`)
    const epub = Buffer.from(await toEpub(b, { title: 'Tom & "Jerry" <3' }))
    assert.equal(epub.toString('latin1', 30, 58), 'mimetypeapplication/epub+zip')
})
test('a scan is recognized, and what is no PDF is an error', async () => {
    assert.equal(isScan(await readPdf(pdf([[], [['7', 200, 30]], []]))), true)
    await assert.rejects(readPdf(new TextEncoder().encode('hello')), /not a readable PDF/)
})

test('a PDF is found by its name when it does not say what it is', () => {
    const emma = { titles: [clean('Emma')], author: 'Jane Austen' }
    for (const f of ['C:\\b\\Jane Austen - Emma.pdf', 'C:\\b\\Emma - Jane Austen.pdf', '/b/Jane Austen/Emma.pdf', '/b/Emma.pdf']) assert.ok(pdfScore(emma, {}, f) >= 0.75, `${f}: ${pdfScore(emma, {}, f)}`)
    for (const f of ['C:\\b\\Emma - Alexander McCall Smith.pdf', '/b/Jane Austen - Persuasion.pdf', '/b/Jane Austen/Persuasion.pdf', '/b/Invoice 12.pdf']) assert.ok(pdfScore(emma, {}, f) < 0.75, `${f}: ${pdfScore(emma, {}, f)}`)
    assert.ok(pdfScore(emma, { title: 'Emma', authors: ['Jane Austen'] }, '/b/scan0012.pdf') > 0.95)
    assert.ok(pdfScore(emma, { title: 'Emma', authors: ['Alexander McCall Smith'] }, '/b/Emma.pdf') < 0.75)
})
