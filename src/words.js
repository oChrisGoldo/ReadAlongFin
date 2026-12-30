// When each word is spoken. The book maker writes these times next to the text, one small file per chapter, and leaves
// everything else in the book as it is: other readers do not notice them, and places and bookmarks stay what they were.
//
//   META-INF/words/<path of the chapter>.json
//   { "v": 1, "s": { "<id of the sentence>": [length of its text, second of its first word x 100,
//        letters before the word, letters of the word, time since the word before x 100, ... and so on, three per word] } }

export const wordsPath = chapter => `META-INF/words/${chapter}.json`

/** @param {Map<string,{length:number, words:{start:number,end:number,at:number}[]}>} sentences */
export function packWords(sentences) {
    const s = {}
    for (const [id, { length, words }] of sentences) {
        if (!words.length) continue
        const first = Math.round(words[0].at * 100), row = [length, first]
        let place = 0, time = first
        for (const w of words) {
            const t = Math.max(time, Math.round(w.at * 100))
            row.push(w.start - place, w.end - w.start, t - time)
            place = w.end
            time = t
        }
        s[id] = row
    }
    return JSON.stringify({ v: 1, s })
}

/** The other way round. A damaged file is the same as none: the sentences are marked all the same. */
export function unpackWords(json) {
    const out = new Map()
    let data
    try { data = JSON.parse(json) } catch { return out }
    if (data?.v !== 1 || !data.s || typeof data.s !== 'object') return out
    for (const [id, row] of Object.entries(data.s)) {
        if (!Array.isArray(row) || row.length < 5 || (row.length - 2) % 3 || !row.every(n => Number.isFinite(n) && n >= 0)) continue
        const words = []
        let place = 0, time = row[1]
        for (let i = 2; i < row.length; i += 3) {
            const start = place + row[i], end = start + row[i + 1]
            time += row[i + 2]
            words.push({ start, end, at: time / 100 })
            place = end
        }
        if (place <= row[0]) out.set(id, { length: row[0], words })
    }
    return out
}

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’.,-][\p{L}\p{M}\p{N}]+)*/gu
/**
 * Where the voice is in a sentence when nobody measured its words: every letter takes the same time, and a comma a
 * little more. Good enough to know on which page the voice is, not to point at a word.
 */
export function guessWords(text, begin, end) {
    const words = [...text.matchAll(WORD)].map(m => ({ start: m.index, end: m.index + m[0].length, at: 0 }))
    let total = 0
    for (const [i, w] of words.entries()) {
        w.at = total
        total += w.end - w.start + 1 + (/[,;:.!?…—–]/.test(text.slice(w.end, words[i + 1]?.start ?? text.length)) ? 4 : 0)
    }
    for (const w of words) w.at = begin + (total ? w.at / total : 0) * Math.max(0, end - begin)
    return words
}

/** The word that is spoken at this time: the last one that has begun, or -1 before the first. */
export function wordAtTime(words, time) {
    let lo = 0, hi = words.length - 1, found = -1
    while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (words[mid].at <= time + 0.005) { found = mid; lo = mid + 1 } else hi = mid - 1
    }
    return found
}

/** The text of a sentence on the page, an element or a range, as pieces that a word can be found in. */
export function piecesOf(target) {
    const range = target.nodeType ? null : target, root = range ? range.commonAncestorContainer : target, pieces = []
    let length = 0
    const add = (node, from, to) => { if (to > from) { pieces.push({ node, from, start: length }); length += to - from } }
    if (root.nodeType === 3) add(root, range.startOffset, range.endOffset)
    else {
        const w = root.ownerDocument.createTreeWalker(root, 4 | 8 /* text and CDATA */)
        for (let n = w.nextNode(); n; n = w.nextNode()) {
            if (range && !range.intersectsNode(n)) continue
            add(n, n === range?.startContainer ? range.startOffset : 0, n === range?.endContainer ? range.endOffset : n.data.length)
        }
    }
    return { pieces, length, text: pieces.map((p, i) => p.node.data.slice(p.from, p.from + (pieces[i + 1]?.start ?? length) - p.start)).join('') }
}

/** From letters of a sentence to a range on the page. */
export function rangeIn({ pieces, length }, start, end) {
    if (!pieces.length || !(end > start) || end > length) return null
    const at = place => pieces.findLast(p => p.start <= place), a = at(start), b = at(end - 1), r = a.node.ownerDocument.createRange()
    r.setStart(a.node, a.from + start - a.start)
    r.setEnd(b.node, b.from + end - b.start)
    return r
}
