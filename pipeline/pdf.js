// A PDF instead of an EPUB. A PDF only knows where its letters stand on the paper: no paragraphs, no chapters, page
// numbers in the middle of sentences, words cut in two at the end of a line. This puts a book together again from that,
// as a plain EPUB with the text and its chapters. Pictures, tables and the look of the page are not kept.
//
// What it goes by: the size of the letters, where a line begins and ends, how far apart lines stand, and what stands at
// the same place on many pages. Scanned pages without text in them cannot be used.
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'

// ---------------------------------------------------------------- reading
let lib = null
/** pdf.js of Mozilla, without the part that draws pages. */
async function pdfjs() {
    if (lib) return lib
    const quiet = {}, had = ['DOMMatrix', 'ImageData', 'Path2D'].filter(n => !(n in globalThis))
    for (const n of had) globalThis[n] = class { } // only needed for drawing
    for (const k of ['log', 'warn']) { quiet[k] = console[k]; console[k] = () => { } } // it says so, once for each of them
    try {
        const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
        globalThis.pdfjsWorker = worker // in this process
        lib = await import('pdfjs-dist/legacy/build/pdf.mjs')
    } finally { Object.assign(console, quiet) }
    return lib
}
/** @returns an open document, or { locked: true } when it asks for a password */
async function open(bytes) {
    const { getDocument } = await pdfjs()
    // the bytes are handed over for good: a copy, so that the caller keeps its own
    const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, disableFontFace: true, useSystemFonts: false, isEvalSupported: false, stopAtErrors: false })
    try { return { doc: await task.promise, task } } catch (e) {
        if (e?.name === 'PasswordException') return { locked: true }
        throw new Error(/InvalidPDF|Missing/.test(e?.name) ? 'not a readable PDF' : `not a readable PDF: ${e?.message ?? e}`)
    }
}
const LIGATURES = { '\ufb00': 'ff', '\ufb01': 'fi', '\ufb02': 'fl', '\ufb03': 'ffi', '\ufb04': 'ffl', '\ufb05': 'st', '\ufb06': 'st' }
const tidy = s => s.replace(/[\ufb00-\ufb06]/g, c => LIGATURES[c]).replace(/[\u0000-\u0008\u000b-\u001f\ufffe\uffff\u200b\ufeff]/g, '').replace(/[\u00a0\t\n\r]/g, ' ')

/** The lines of a page, in the order of the text: { text, x0, x1, y, size }, y from the top. */
async function linesOf(page) {
    const view = page.getViewport({ scale: 1 }), [a, b, c, d, e, f] = view.transform
    const { items } = await page.getTextContent({ includeMarkedContent: false })
    const lines = []
    let l = null
    for (const i of items) {
        const t = i.transform
        const m = [a * t[0] + c * t[1], b * t[0] + d * t[1], a * t[2] + c * t[3], b * t[2] + d * t[3], a * t[4] + c * t[5] + e, b * t[4] + d * t[5] + f]
        const size = Math.hypot(m[2], m[3]), x = m[4], y = m[5]
        if (!i.str || !size || Math.abs(m[1]) > 0.3 * Math.abs(m[0])) continue // nothing, or written up the side of the page
        const str = tidy(i.str), blank = !str.trim(), wide = i.width
        if (l) {
            const near = Math.abs(y - l.y), gap = x - l.x1, initial = !blank && l.size > size * 1.6 && /^["'“‘]?\p{L}$/u.test(l.text) // a big first letter: a line of its own
            const raised = !blank && !initial && size < l.size * 0.8 && near < l.size * 0.6 && gap > -0.3 * l.size && gap < l.size
            if (raised && /^[\d*†‡,\s]+$/.test(str)) { l.x1 = Math.max(l.x1, x + wide); continue } // the number of a footnote: nobody reads it aloud
            if (!initial && (near < 0.35 * Math.max(size, l.size) || raised) && gap > -1.2 * l.size) {
                if (blank) { if (gap < 3 * l.size) l.space = true; continue }
                if (gap > 6 * l.size && l.text) { lines.push(l); l = null } // another column at the same height
                else {
                    if ((l.space || gap > 0.17 * size) && !/\s$/.test(l.text) && !/^\s/.test(str)) l.text += ' '
                    l.text += str; l.x1 = Math.max(l.x1, x + wide); l.space = false
                    l.sizes.set(size, (l.sizes.get(size) ?? 0) + str.trim().length)
                    continue
                }
            } else { lines.push(l); l = null }
        }
        if (!blank && !l) l = { text: str, x0: x, x1: x + wide, y, size, space: false, sizes: new Map([[size, str.trim().length]]) }
    }
    if (l) lines.push(l)
    page.cleanup()
    return lines.map(({ text, x0, x1, y, sizes }) => ({ text: text.replace(/\s+/g, ' ').trim(), x0, x1, y, size: [...sizes].sort((p, q) => q[1] - p[1])[0][0] })).filter(l => l.text)
}

// ---------------------------------------------------------------- small helpers
const most = (list, weight = () => 1) => { const n = new Map(); for (const [k, w] of list.map(x => [x.k, weight(x)])) n.set(k, (n.get(k) ?? 0) + w); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] }
const median = list => list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : 0
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }
const roman = s => /^[ivxlcdm]+$/i.test(s) ? [...s.toLowerCase()].reduce((n, c, i, all) => n + (ROMAN[all[i + 1]] > ROMAN[c] ? -ROMAN[c] : ROMAN[c]), 0) : NaN
const numberOf = s => { const t = s.replace(/^[\s\-–—|•·[\](){}]*(?:page\s+)?|[\s\-–—|•·[\](){}]*$/gi, '').replace(/\s+of\s+\d+$/i, ''); return /^\d{1,4}$/.test(t) ? +t : roman(t) }
const ENDS = /[.!?…:;]["'”’»)\]]*$/, NUMBERS = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred'
const NAMED = new RegExp(`^(?:(?:chapter|part|book|volume|act|section|interlude|letter|canto|stave|kapitel|teil|chapitre|partie|cap[ií]tulo|parte|capitolo)\\s+(?:the\\s+)?(?:\\d{1,3}|[ivxlc]{1,7}|(?:${NUMBERS}|first|second|third|last)(?:[- ](?:${NUMBERS}))*)\\b.{0,80}|(?:prologue|epilogue|prolog|epilog|introduction|foreword|preface|afterword|interlude|dedication|acknowledge?ments|about the author|author['’]s note|a note from the author|appendix)\\b.{0,40})$`, 'i')
const same = s => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '')
const LANGUAGES = { en: 'the and of to that was with had for', de: 'der die und das nicht ein ist zu sich', fr: 'le les des et que dans une pas est', es: 'el los que una por con para del las', it: 'il che non una per del con gli era', nl: 'het een van niet dat zijn voor met ik', pt: 'o que não uma para com os do ao' }
function guessLanguage(text) {
    const n = new Map()
    for (const w of text.toLowerCase().match(/\p{L}+/gu) ?? []) n.set(w, (n.get(w) ?? 0) + 1)
    const score = Object.entries(LANGUAGES).map(([k, v]) => [k, v.split(' ').reduce((s, w) => s + (n.get(w) ?? 0), 0)]).sort((a, b) => b[1] - a[1])
    return score[0][1] > 20 ? score[0][0] : 'en'
}

// ---------------------------------------------------------------- what does not belong to the text
/** Page numbers and the lines above and below the text that come again on many pages. */
export function dropFurniture(pages) {
    // the first two lines of a page and the last two; on a page with very few lines they can be the same, and then the place decides
    const edges = pages.flatMap((p, n) => { const s = [...p.lines].sort((a, b) => a.y - b.y); return s.filter((_, i) => i < 2 || i >= s.length - 2).map(l => ({ l, n, edge: s.indexOf(l) < 2 && (s.length > 3 || l.y < p.height / 2) ? 'top' : 'end' })) })
    const gone = new Set(), count = (list, key) => { const m = new Map(); for (const x of list) { const k = key(x); if (k != null) (m.get(k) ?? m.set(k, []).get(k)).push(x) } return m }
    // "CHAPTER 1", "CHAPTER 2" at the top of their pages are not the same words, and neither are "I" and "II"
    const repeated = x => { const t = NAMED.test(x.l.text) ? x.l.text : same(x.l.text.replace(/\d+|\b[ivxl]+\b/gi, ' ')); return t ? `${x.edge} ${Math.round(x.l.size * 2)} ${t}` : null }
    // numbers that grow with the pages
    for (const [, list] of count(edges, x => { const v = numberOf(x.l.text); return v > 0 ? `${x.edge} ${/\d/.test(x.l.text)} ${v - x.n}` : null })) if (list.length >= 3) for (const x of list) gone.add(x.l)
    // the same words again and again; numbers in them may differ. A chapter's title above every page of the chapter counts, too.
    for (const [, list] of count(edges, x => x.l.text.length < 120 ? repeated(x) : null)) if (new Set(list.map(x => x.n)).size >= 3 && new Set(list.map(x => Math.round(x.l.y / 3))).size <= Math.max(2, list.length / 8)) for (const x of list) gone.add(x.l)
    // and what else stands exactly there, in the same letters
    const spots = count(edges.filter(x => gone.has(x.l)), x => `${x.edge} ${Math.round(x.l.y)} ${Math.round(x.l.size * 2)}`)
    for (const x of edges) for (const dy of [-1, 0, 1]) {
        const at = spots.get(`${x.edge} ${Math.round(x.l.y) + dy} ${Math.round(x.l.size * 2)}`)
        if (at && at.length >= Math.max(5, pages.length * 0.2) && x.l.text.length < 120) gone.add(x.l)
    }
    for (const p of pages) p.lines = p.lines.filter(l => !gone.has(l))
    return gone.size
}
/** A table of contents printed in the book: the EPUB gets one of its own, and nobody reads page numbers aloud. */
const isContents = lines => {
    const rows = lines.filter(l => /(?:\s?\.){3,}\s*[\divxl]+$/i.test(l.text) || /\S\s+\d{1,4}$/.test(l.text) && l.text.length < 90 && !ENDS.test(l.text)).length, named = lines.filter(l => NAMED.test(l.text)).length
    const numbers = lines.filter(l => /^(?:\d{1,4}|[ivxl]+)$/i.test(l.text)).length // far out at the right, they are lines of their own
    return lines.length > 3 && (numbers >= 4 && numbers > (lines.length - numbers) * 0.45 || rows >= 4 && rows > lines.length * 0.5 || named >= 4 && named + rows > lines.length * 0.6)
}

// ---------------------------------------------------------------- lines to paragraphs
/**
 * @param {{ lines: { text, x0, x1, y, size }[], width: number, height: number }[]} pages
 * @returns {{ kind: 'p'|'h'|'break', text: string, page: number }[]}
 */
export function paragraphs(pages) {
    const all = pages.flatMap(p => p.lines)
    const body = most(all.map(l => ({ k: Math.round(l.size * 4) / 4, n: l.text.length })), x => x.n) || 10, plain = l => Math.abs(l.size - body) < body * 0.09
    const steps = []
    for (const p of pages) for (let i = 1; i < p.lines.length; i++) { const dy = p.lines[i].y - p.lines[i - 1].y; if (dy > 0.5 * body && dy < 4 * body && plain(p.lines[i]) && plain(p.lines[i - 1])) steps.push(dy) }
    const step = most(steps.map(s => ({ k: Math.round(s * 2) / 2 }))) || body * 1.3
    // the edges of the text: for left and right pages of their own, and for each column
    const columns = pages.map((p, n) => {
        const own = p.lines.filter(plain); if (own.length < 6) return null
        const starts = new Map(); for (const l of own) { const k = Math.round(l.x0 / 4); starts.set(k, (starts.get(k) ?? 0) + 1) }
        const lefts = []
        for (const [k, c] of [...starts].sort((a, b) => b[1] - a[1])) if (c >= own.length * 0.15 && lefts.every(x => Math.abs(x - k * 4) > p.width * 0.25)) lefts.push(k * 4)
        return lefts.sort((a, b) => a - b).map(near => { const mine = own.filter(l => Math.abs(l.x0 - near) < p.width * 0.2), k = most(mine.map(l => ({ k: Math.round(l.x0) }))); const edge = mine.filter(l => Math.abs(l.x0 - k) < 1.5); return { left: median(edge.map(l => l.x0)), right: [...mine.map(l => l.x1)].sort((a, b) => a - b)[Math.floor(mine.length * 0.9)], odd: n % 2 } })
    })
    const typical = [0, 1].map(odd => columns.filter(c => c?.length === 1 && c[0].odd === odd).map(c => c[0])).map(c => c.length ? { left: median(c.map(x => x.left)), right: median(c.map(x => x.right)) } : null)
    const columnOf = (l, n) => {
        const c = columns[n], mine = c?.length ? c.reduce((a, b) => l.x0 >= b.left - 2 * body ? b : a) : null, usual = typical[n % 2] ?? typical[1 - n % 2]
        if (!mine) return usual ?? { left: Math.min(...pages[n].lines.map(x => x.x0)), right: Math.max(...pages[n].lines.map(x => x.x1)) }
        // a page full of short talk looks narrower than it is, and one where every line is moved in looks shifted
        return c.length === 1 && usual && Math.abs(usual.right - mine.right) < pages[n].width * 0.3 ? { left: Math.abs(mine.left - usual.left) < 3 * body ? Math.min(mine.left, usual.left + 0.5) : mine.left, right: Math.max(mine.right, usual.right) } : mine
    }
    const known = new Map() // the words of the book, to see whether a hyphen belongs to a word
    all.forEach((l, i) => { // the halves of a word that was cut are no words
        const s = l.text.replace(/[\p{L}'’]+[-\u00ad\u2010]$/u, ''), t = i && /\p{L}[-\u00ad\u2010]$/u.test(all[i - 1].text) ? s.replace(/^[\p{L}'’]+/u, '') : s
        for (const w of t.toLowerCase().match(/\p{L}[\p{L}'’-]*\p{L}|\p{L}/gu) ?? []) { known.set(w, (known.get(w) ?? 0) + 1); if (w.includes('-')) for (const x of w.split('-')) known.set(x, (known.get(x) ?? 0) + 1) }
    })
    // some books never cut a word: then every hyphen belongs where it is
    const cuts = all.filter(l => /\p{L}[-\u00ad\u2010]$/u.test(l.text)).length > all.length * 0.015

    const out = []
    let now = null, prev = null
    const close = () => { if (now) out.push(now); now = null }
    /** One line after the other, with or without what stands between them. */
    const join = (a, b) => {
        const cut = /(\p{L}[\p{L}'’-]*)[-\u00ad\u2010]$/u.exec(a), go = /^(\p{L}[\p{L}'’]*)/u.exec(b)
        if (/\u00ad$/.test(a)) return a.slice(0, -1) + b
        if (cut && go && (/^\p{Ll}/u.test(b) || /^\p{Lu}{2}/u.test(b) && /\p{Lu}{2}[-\u2010]$/u.test(a))) {
            const head = cut[1].toLowerCase(), tail = go[1].toLowerCase(), whole = head + tail, two = `${head}-${tail}`
            const keep = !cuts || (known.get(two) ?? 0) > (known.get(whole) ?? 0) || !known.has(whole) && !known.has(two) && head.length > 2 && tail.length > 2 && known.has(head) && known.has(tail)
            return (keep ? a : a.slice(0, -1)) + b
        }
        if (/[\p{L}\p{N}][-\u2010]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b) || /[—–]$/.test(a) || /^[—–]/.test(b)) return a + b
        return `${a} ${b}`
    }
    pages.forEach((p, n) => {
        if (isContents(p.lines)) return
        // small letters below the text are footnotes: after the chapter, not in the middle of a sentence
        let notes = p.lines.length
        while (notes > 0 && p.lines[notes - 1].size < body * 0.9 && p.lines[notes - 1].y > p.height * 0.5) notes--
        const own = notes > 2 && p.lines.slice(notes).some(l => /^[\d*†‡]/.test(l.text)) ? p.lines.slice(0, notes) : p.lines
        const bare = own.length <= 12 // a page with little on it: a title, a dedication, the end of a chapter
        own.forEach((l, i) => {
            const before = i ? own[i - 1] : null, after = own[i + 1], col = columnOf(l, n), wide = col.right - col.left
            const gap = before && l.y > before.y ? l.y - before.y : 0, short = l.x1 - l.x0 < wide * 0.75
            const middle = Math.abs((l.x0 + l.x1) / 2 - (col.left + col.right) / 2) < wide * 0.06 && l.x0 - col.left > 1.5 * body
            if (/^(?:[*•·⁂~#=\-–—_◊❖✦★]\s*){1,9}$/.test(l.text)) { close(); if (out.length && out.at(-1).kind === 'p') out.push({ kind: 'break', text: '* * *', page: n }); prev = null; return }
            // a big first letter that reaches down beside the first lines
            if (l.size > body * 1.6 && /^["'“‘]?\p{L}$/u.test(l.text) && after && plain(after)) { close(); own[i + 1] = after; after.text = startsWord(l.text, after.text, known) + after.text; after.first = true; after.x0 = col.left; if (own[i + 2] && plain(own[i + 2]) && own[i + 2].x0 > col.left + body) own[i + 2].beside = true; return }
            const big = l.size > body * 1.16, number = /^(?:[ivxlc]{1,7}|\d{1,3})\.?$/i.test(l.text), loud = /\p{Lu}{2}/u.test(l.text) && !/\p{Ll}/u.test(l.text)
            const apart = !before || gap > step * 1.45 || before.head || before.size !== l.size && !plain(before)
            const head = l.text.length < 120 && (short || big) && !/[,;]$/.test(l.text) && (big || apart && NAMED.test(l.text) && (!/\p{Ll}[.!?]$/u.test(l.text) || /^(chapter|part|book)\s+\S+\.$/i.test(l.text)) || number && middle && apart && (!before || gap > step * 1.9) || loud && middle && apart && l.text.length < 70 && (!after || after.y - l.y > step * 1.3))
            if (head) {
                l.head = true
                const last = out.at(-1)
                // "CHAPTER I" and its title, on two lines, belong together
                if (!now && last?.kind === 'h' && last.page === n && before?.head && gap < Math.max(5 * body, 3 * l.size)) { if (Math.abs(last.size - l.size) < 0.5 && !NAMED.test(last.text) && !/^[\divxlc]+\.?$/i.test(last.text)) last.text = join(last.text, l.text); else { last.more = last.more ? join(last.more, l.text) : l.text } }
                else { close(); out.push({ kind: 'h', text: l.text, page: n, size: l.size, top: l.y < p.height * 0.55 && i < 3, bare }) }
                prev = null
                return
            }
            const inward = l.x0 - col.left > 0.7 * body && !l.beside, tail = prev && prev.col.right - prev.l.x1 > Math.max(1.5 * body, (prev.col.right - prev.col.left) * 0.06)
            const fresh = !now || !prev || l.first
                || Math.abs(l.size - prev.l.size) > body * 0.09
                || gap > step * 1.45 && prev.n === n
                || inward && (!prev.inward || Math.abs(l.x0 - prev.col.left - (prev.l.x0 - prev.col.left) - (col.left - prev.col.left)) > 0.5 * body || prev.start && (tail || ENDS.test(prev.l.text)) || !prev.start && tail)
                || !inward && prev.inward && !prev.start && !l.beside && tail
                || tail && ENDS.test(prev.l.text) && /^[\p{Lu}\p{N}"'“‘«—–¿¡(]/u.test(l.text)
            if (fresh) { close(); now = { kind: 'p', text: l.text, page: n } } else now.text = join(now.text, l.text)
            prev = { l, n, col, inward, start: fresh }
        })
        for (const l of p.lines.slice(own.length)) { // the notes of this page
            const list = (out.notes ??= []), last = list.at(-1)
            if (last && last.page === n && !/^[\d*†‡]/.test(l.text)) last.text = join(last.text, l.text); else list.push({ page: n, text: l.text })
        }
    })
    close()
    return Object.assign(out.map(x => ({ ...x, text: x.text.replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim() })).filter(x => x.text), { notes: out.notes ?? [], body })
}
/** "O" and "nce upon a time"; but "A" and "long time ago". */
function startsWord(letter, rest, known) {
    const next = /^\p{L}[\p{L}'’]*/u.exec(rest)?.[0]?.toLowerCase(), c = letter.slice(-1)
    return next && /^[AIO]$/.test(c) && (known.get(next) ?? 0) > 1 && !((known.get(c.toLowerCase() + next) ?? 0) > 0) ? `${letter} ` : letter
}

// ---------------------------------------------------------------- paragraphs to chapters
/** @param {{ title: string, page: number }[]} marks  the bookmarks of the PDF */
export function chapters(parts, marks = []) {
    const list = [], start = (title, from) => list.push({ title, from })
    const heads = parts.map((x, i) => ({ x, i })).filter(h => h.x.kind === 'h')
    const name = h => h.more && !same(h.text).includes(same(h.more)) ? `${h.text.replace(/[.:]$/, '')}: ${h.more}` : h.text
    const used = marks.filter((m, i) => m.page != null && m.title && marks.findIndex(x => x.page === m.page) === i)
    if (used.length >= 3) {
        for (const m of used) {
            const here = heads.filter(h => h.x.page === m.page), hit = here.find(h => same(name(h.x)).includes(same(m.title)) || same(m.title).includes(same(h.x.text))) ?? here.find(h => h.x.top)
            const at = hit?.i ?? parts.findIndex(x => x.page >= m.page)
            if (at >= 0 && !list.some(c => c.from === at)) start(m.title, at)
        }
        list.sort((a, b) => a.from - b.from)
    } else {
        const named = heads.filter(h => NAMED.test(h.x.text) || h.x.top && /^(?:[ivxlc]{1,7}|\d{1,3})\.?$/i.test(h.x.text))
        // without "Chapter 1": the headings that begin a page, in the size that most of them have
        const tops = heads.filter(h => h.x.top && !h.x.bare), size = most(tops.map(h => ({ k: Math.round(h.x.size) })))
        for (const h of named.length >= 2 ? heads.filter(h => named.includes(h) || h.x.top && h.x.size >= Math.min(...named.map(n => n.x.size)) - 0.5) : tops.length >= 2 ? tops.filter(h => Math.round(h.x.size) >= size - 1) : heads.filter(h => h.x.size >= Math.max(...heads.map(g => g.x.size)) - 0.5)) start(name(h.x), h.i)
    }
    if (!list.length || list[0].from > 0) list.unshift({ title: '', from: 0 })
    const found = list.map((c, i) => ({ title: c.title, parts: parts.slice(c.from, list[i + 1]?.from) })).filter(c => c.parts.length)
    // a book without any chapters, or a very long one: pieces of a size that opens quickly
    const size = c => c.parts.reduce((n, x) => n + x.text.length, 0), out = []
    for (const c of found) {
        if (size(c) < 150000) { out.push(c); continue }
        let piece = [], n = 0, k = 1
        for (const x of c.parts) { piece.push(x); n += x.text.length; if (n > 60000) { out.push({ title: `${c.title || 'Part'} ${c.title ? `(${k})` : k}`, parts: piece }); piece = []; n = 0; k++ } }
        if (piece.length) out.push({ title: `${c.title || 'Part'} ${c.title ? `(${k})` : k}`, parts: piece })
    }
    for (const n of parts.notes ?? []) { const c = out.findLast(c => c.parts[0].page <= n.page) ?? out[0]; (c.notes ??= []).push(n.text) }
    return out
}

// ---------------------------------------------------------------- the whole way
async function bookmarks(doc) {
    const out = []
    try {
        for (const m of await doc.getOutline() ?? []) {
            const dest = typeof m.dest === 'string' ? await doc.getDestination(m.dest) : m.dest
            const page = dest?.[0] == null ? null : typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]).catch(() => null)
            out.push({ title: tidy(m.title ?? '').replace(/\s+/g, ' ').trim(), page })
        }
    } catch { } // broken bookmarks: as if there were none
    return out
}
const NOTHING = /^(?:untitled|unknown|anonymous|title|author|document\d*|microsoft word.*|.*\.(?:docx?|indd|rtf|txt|pdf|tex|qxd|odt|html?))$/i
const worth = s => { const t = tidy(String(s ?? '')).replace(/\s+/g, ' ').trim(); return t && !NOTHING.test(t) ? t : '' }
/** What the file says about itself. Quick: it does not look at the pages. */
export async function describePdf(bytes) {
    const { doc, task, locked } = await open(bytes)
    if (locked) return { locked: true, title: '', authors: [], pages: 0 }
    try {
        const { info } = await doc.getMetadata().catch(() => ({ info: {} }))
        return { locked: false, title: worth(info?.Title), authors: [worth(info?.Author)].filter(Boolean), pages: doc.numPages }
    } finally { await task.destroy() }
}
/** @returns {{ title, authors, language, pages, words, chapters, dropped }} or { locked } */
export async function readPdf(bytes) {
    const { doc, task, locked } = await open(bytes)
    if (locked) return { locked: true, pages: 0, words: 0 }
    try {
        const { info } = await doc.getMetadata().catch(() => ({ info: {} })), pages = []
        for (let n = 1; n <= doc.numPages; n++) {
            const p = await doc.getPage(n).catch(() => null), v = p?.getViewport({ scale: 1 })
            pages.push({ lines: p ? await linesOf(p).catch(() => []) : [], width: v?.width ?? 600, height: v?.height ?? 800 })
        }
        const marks = await bookmarks(doc), dropped = dropFurniture(pages), text = pages.flatMap(p => p.lines.map(l => l.text)).join(' ')
        const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length
        const list = words ? chapters(paragraphs(pages), marks) : []
        return { locked: false, title: worth(info?.Title), authors: [worth(info?.Author)].filter(Boolean), language: (typeof info?.Language === 'string' && /^[a-z]{2}(-|$)/i.test(info.Language) ? info.Language.slice(0, 2).toLowerCase() : '') || guessLanguage(text), pages: doc.numPages, words, chapters: list, dropped }
    } finally { await task.destroy() }
}
/** Fewer words than this on a page, on average, and the pages are pictures. */
export const isScan = b => !b.locked && b.pages > 0 && b.words / b.pages < 15

const esc = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').toWellFormed().replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
/** @param book  from readPdf @param {{ title?, author?, cover?: Uint8Array, id? }} [o] */
export async function toEpub(book, o = {}) {
    const title = o.title || book.title || 'Untitled', author = o.author || book.authors?.[0] || '', lang = book.language || 'en', id = o.id ?? `readalongfin-pdf-${Date.now()}`
    const page = (name, body) => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}"><head><title>${esc(name)}</title><link rel="stylesheet" type="text/css" href="book.css"/></head><body>\n${body}\n</body></html>`
    const files = new Map(), png = o.cover?.[0] === 0x89, image = o.cover && `cover.${png ? 'png' : 'jpg'}`
    const sections = book.chapters.map((c, i) => {
        const first = c.parts[0], name = c.title || (first?.kind === 'h' ? first.text : i ? `Part ${i + 1}` : title)
        const body = c.parts.map((x, k) => x.kind === 'h' ? `${k ? `<h2>${esc(x.text)}</h2>` : `<h1>${esc(x.text)}</h1>`}${x.more ? `<h2>${esc(x.more)}</h2>` : ''}` : x.kind === 'break' ? '<p class="break">* * *</p>' : `<p>${esc(x.text)}</p>`)
        if (c.notes?.length) body.push('<hr/>', ...c.notes.map(n => `<p class="note">${esc(n)}</p>`))
        const href = `chapter-${String(i + 1).padStart(3, '0')}.xhtml`
        files.set(`OEBPS/${href}`, page(name, body.join('\n')))
        return { name, href, id: `c${i + 1}` }
    })
    files.set('OEBPS/book.css', 'body{margin:0 5%}h1,h2{text-align:center;line-height:1.25;margin:2em 0 1em}h2{font-size:1.15em;margin:1em 0}p{margin:0;text-indent:1.4em}h1+p,h2+p,.break+p{text-indent:0}.break{text-align:center;text-indent:0;margin:1em 0}.note{font-size:.85em;text-indent:0;margin:.5em 0}img{max-width:100%}')
    files.set('OEBPS/nav.xhtml', page(title, `<nav epub:type="toc" id="toc"><h1>${esc(title)}</h1><ol>${sections.map(s => `<li><a href="${s.href}">${esc(s.name)}</a></li>`).join('')}</ol></nav>`))
    files.set('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    files.set('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${esc(id)}</dc:identifier><dc:title>${esc(title)}</dc:title>${author ? `<dc:creator>${esc(author)}</dc:creator>` : ''}<dc:language>${esc(lang)}</dc:language><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z/, 'Z')}</meta>${image ? '<meta name="cover" content="cover"/>' : ''}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="book.css" media-type="text/css"/>${image ? `<item id="cover" href="${image}" media-type="image/${png ? 'png' : 'jpeg'}" properties="cover-image"/>` : ''}${sections.map(s => `<item id="${s.id}" href="${s.href}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${sections.map(s => `<itemref idref="${s.id}"/>`).join('')}</spine></package>`)
    const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false })
    await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    for (const [name, text] of files) await zip.add(name, new TextReader(text))
    if (image) await zip.add(`OEBPS/${image}`, new Uint8ArrayReader(o.cover))
    return zip.close()
}
