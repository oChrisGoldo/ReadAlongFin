// The word that is being read: marks it within the marked sentence, and knows where on the page the voice is.
//
// Books made with word times (see words.js) say exactly when each word is spoken. For all others the place is guessed
// from the length of the words. A guess is good enough to turn the page in the middle of a sentence, but it never
// marks a word: a mark that runs ahead or behind is worse than none.

import { guessWords, piecesOf, rangeIn, unpackWords, wordAtTime } from './words.js'

const NAME = 'gra-word'

/**
 * @param {object} o
 * @param {(section:number)=>Promise<string|null>} o.loadWords  the file with the word times of a chapter, if the book has one
 */
export function createSpoken({ loadWords, log = () => { } }) {
    const chapters = new Map() // section -> its sentences; null while they are on the way or when there are none
    let now = null // the sentence: { entry, target, pieces, words, exact, at, range }

    async function want(section) {
        if (chapters.has(section)) return
        chapters.set(section, null)
        for (const old of [...chapters.keys()].slice(0, -4)) chapters.delete(old)
        try {
            const json = await loadWords(section)
            if (!json) return
            chapters.set(section, unpackWords(json))
            if (now?.entry.section === section && !now.exact) enter(now.entry, now.target, now.time)
        } catch (e) { chapters.delete(section); log('word times not loaded', e) } // the next sentence asks again
    }
    const highlights = doc => doc?.defaultView?.CSS?.highlights
    function show() {
        const { words, at, pieces, exact, target } = now, w = words[Math.max(0, at)], doc = target.ownerDocument ?? target.startContainer.ownerDocument
        now.range = w ? rangeIn(pieces, w.start, w.end) : null
        const all = highlights(doc)
        if (!all) return // an old browser: the sentence is marked, the word is not
        if (exact && at >= 0 && now.range) {
            const h = new doc.defaultView.Highlight(now.range)
            h.priority = 1 // above the sentence
            all.set(NAME, h)
        } else all.delete(NAME)
    }
    /** @param {Element|Range} target  the sentence on the page */
    function enter(entry, target, time = entry.begin) {
        want(entry.section)
        const pieces = piecesOf(target), known = chapters.get(entry.section)?.get(entry.fragment)
        const exact = !!known && known.length === pieces.length // otherwise the text is not the one that was measured
        const words = exact ? known.words : guessWords(pieces.text, entry.begin, entry.end)
        now = { entry, target, pieces, words, exact, time, at: wordAtTime(words, time), range: null }
        show()
    }
    return {
        want, enter,
        leave() { if (now) highlights(now.target.ownerDocument ?? now.target.startContainer.ownerDocument)?.delete(NAME); now = null },
        /** @returns {boolean} whether another word has begun */
        tick(time) {
            if (!now) return false
            now.time = time
            const at = wordAtTime(now.words, time)
            if (at === now.at) return false
            now.at = at
            show()
            return true
        },
        /** Where the voice is: the word, or the first one before it is spoken. */
        get range() { return now?.range ?? null },
        /** For tests and support. */
        get word() { const w = now?.words[now.at]; return w ? { text: now.pieces.text.slice(w.start, w.end), at: w.at, exact: now.exact, sentence: now.entry.fragment } : null },
    }
}
