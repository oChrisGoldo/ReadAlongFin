// The times of the single words, from a second pass of the aligner (--granularity word). That pass puts a <span> around
// every word, which makes the pages ten times as large. So only the times are taken from it: which letters of which
// sentence, and when. They are put next to the unchanged book (see src/words.js).

import { guessWords } from '../src/words.js'

const attr = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`).exec(tag)?.[2]
const plain = s => s?.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
const fragment = src => { const s = plain(src)?.split('#')[1]; try { return s && decodeURIComponent(s) } catch { return s } }
const seconds = clip => { const m = /^([\d.]+)s?$/.exec(clip ?? ''); return m ? +m[1] : NaN }

/** What the aligner heard: sentence id -> [{id, b, e}] for every word it could place. */
export function heardWords(smil) {
    const out = new Map()
    for (const m of smil.matchAll(/<par\b[^>]*>([\s\S]*?)<\/par>/g)) {
        const id = fragment(attr(m[1].match(/<text\b[^>]*>/)?.[0] ?? '', 'src')), sound = m[1].match(/<audio\b[^>]*>/)?.[0] ?? ''
        const of = /^(.*)-w\d+$/.exec(id ?? '')?.[1]
        const b = seconds(attr(sound, 'clipBegin')), e = seconds(attr(sound, 'clipEnd'))
        if (!of || !(e >= b)) continue
        if (!out.has(of)) out.set(of, [])
        out.get(of).push({ id, b, e, audio: plain(attr(sound, 'src')) })
    }
    return out
}

/** The letters of every element whose id is asked for. */
export function textsOf(doc, wanted) {
    const out = new Map()
    const walk = node => {
        for (let n = node.firstChild; n; n = n.nextSibling) if (n.nodeType === 1) {
            const id = n.getAttribute('id')
            if (id && wanted(id)) out.set(id, n.textContent)
            walk(n)
        }
    }
    walk(doc.documentElement)
    return out
}

/**
 * @param {object} o
 * @param {string} o.text  the sentence as it stands in the book
 * @param {{text:string, b:number|null, e:number|null}[]} o.words  its words in order; without a time where none was heard
 * @param {number} o.begin  when the sentence is spoken, by the book
 * @param {number} o.end
 * @returns {{length:number, words:{start:number,end:number,at:number}[]}|null}  null: better no words than wrong ones
 */
export function placeWords({ text, words, begin, end }) {
    const placed = []
    let from = 0
    for (const w of words) {
        const t = w.text.trim(), start = t ? text.indexOf(t, from) : -1
        if (!t) continue
        if (start < 0 || start - from > 60) return null
        // a time outside of the sentence belongs to another place: the beginnings of chapters were corrected afterwards
        const known = w.b !== null && w.b >= begin - 0.35 && w.b <= end + 0.05
        placed.push({ start, end: start + t.length, at: known ? Math.min(end, Math.max(begin, w.b)) : null, until: known ? Math.min(end, Math.max(begin, w.e)) : null })
        from = start + t.length
    }
    const known = placed.filter(w => w.at !== null)
    if (!known.length || known.length < placed.length * 0.6) return null
    for (let i = 1; i < known.length; i++) if (known[i].at < known[i - 1].at) return null
    // words that were not heard for sure stand between two that were: share the time by their letters
    for (let i = 0; i < placed.length; i++) {
        if (placed[i].at !== null) continue
        let k = i
        while (placed[k + 1] && placed[k + 1].at === null) k++
        const next = placed[k + 1]?.at ?? end, before = placed[i - 1], letters = placed.slice(i, k + 1).reduce((n, w) => n + w.end - w.start + 1, 0)
        let a = before ? before.until : begin
        // no gap was left for them: then they were counted to the word before
        if (before && next - a < 0.06 * (k - i + 1)) a = before.at + (next - before.at) * (before.end - before.start + 1) / (before.end - before.start + 1 + letters)
        let done = 0
        for (let n = i; n <= k; n++) { placed[n].at = placed[n].until = a + Math.max(0, next - a) * done / letters; done += placed[n].end - placed[n].start + 1 }
        i = k
    }
    return { length: text.length, words: placed.map(({ start, end, at }) => ({ start, end, at })) }
}

/**
 * All of a chapter.
 * @param {object} o
 * @param {Document} o.marked  the chapter from the second pass
 * @param {string} o.markedSmil
 * @param {Document} o.page  the chapter in the book
 * @param {{id:string, begin:number, end:number, audio:string}[]} o.sentences  what the book says about it; once per sentence
 */
export function chapterWords({ marked, markedSmil, page, sentences }) {
    const heard = heardWords(markedSmil), ids = new Set(sentences.map(s => s.id))
    const texts = textsOf(page, id => ids.has(id)), words = textsOf(marked, id => /-w\d+$/.test(id)), order = new Map()
    for (const id of words.keys()) { const s = id.replace(/-w\d+$/, ''); if (!order.has(s)) order.set(s, []); order.get(s).push(id) }
    const out = new Map()
    let apart = 0, count = 0
    for (const s of sentences) {
        const times = new Map((heard.get(s.id) ?? []).filter(w => w.audio?.split('/').at(-1) === s.audio.split('/').at(-1)).map(w => [w.id, w])), text = texts.get(s.id)
        if (!times.size || !text || !order.has(s.id)) continue
        const placed = placeWords({ text, begin: s.begin, end: s.end, words: order.get(s.id).map(id => ({ text: words.get(id), b: times.get(id)?.b ?? null, e: times.get(id)?.e ?? null })) })
        if (!placed) continue
        out.set(s.id, placed)
        // how far a mere guess would be off: a number for the report, and a hint when something is badly wrong
        const guess = guessWords(text, s.begin, s.end)
        if (guess.length === placed.words.length) for (const [i, w] of placed.words.entries()) { apart += Math.abs(w.at - guess[i].at); count++ }
    }
    return { sentences: out, apart: count ? apart / count : 0 }
}
