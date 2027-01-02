// Deciding whether an ebook and an audiobook are the same work. Pure functions, unit-tested.

/** "Project Hail Mary [B08G9PRS1K]", "Dune (Unabridged)", "Emma: A Novel" -> the bare title. */
export function clean(title) {
    return String(title ?? '')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\((?:[^)]*\b(?:unabridged|abridged|audiobook|book|volume|vol|edition|illustrated|narrat\w*|read by)\b[^)]*)\)/gi, ' ')
        .replace(/[,:]?\s*\b(?:unabridged|audiobook|a novel|a memoir)\b\.?/gi, ' ')
        .replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
}

const STOP = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'to', 'by'])
const words = s => clean(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? []
const NUMERALS = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9' }
const tokens = s => { const w = words(s).map(x => NUMERALS[x] ?? x), t = w.filter(x => !STOP.has(x)); return new Set(t.length ? t : w) }
const numbers = set => [...set].filter(t => /^\d+$/.test(t)).sort().join()

/** 0..1. The main title (before a colon) may match on its own; a different number never does. */
export function similarity(a, b) {
    const pair = (x, y) => {
        const p = tokens(x), q = tokens(y)
        if (!p.size || !q.size) return 0
        const shared = [...p].filter(t => q.has(t)).length
        const s = 2 * shared / (p.size + q.size)
        return numbers(p) !== numbers(q) ? s * 0.4 : s // Book 2 is not Book 3
    }
    const main = s => clean(s).split(/\s*[:;–—]\s+|\s+-\s+/)[0]
    return Math.max(pair(a, b), 0.95 * pair(main(a), main(b)))
}

/** Best title match, held down when the authors have nothing in common. */
export function best(book, ebook) {
    const bare = String(ebook.title ?? '').replace(/\([^)]*\)/g, ' ').trim()
    const title = Math.max(...book.titles.map(t => Math.max(similarity(t, ebook.title), bare ? 0.97 * similarity(t, bare) : 0)), 0)
    const mine = tokens(book.author), theirs = tokens((ebook.authors ?? []).join(' '))
    if (!mine.size || !theirs.size) return title * 0.9
    return [...mine].some(t => t.length > 2 && theirs.has(t)) ? title : title * 0.5
}

/**
 * The same for a PDF. What it says about itself is often missing or wrong, so the name of the file counts, too:
 * "Jane Austen - Emma.pdf", "Emma - Jane Austen.pdf", "Jane Austen\Emma.pdf".
 * @param {boolean} near  it lies in the folder of the recording: then a name without an author will do
 */
export function pdfScore(book, pdf, file, near = false) {
    const [stem, folder = ''] = file.replace(/\.pdf$/i, '').split(/[\\/]/).reverse(), parts = clean(stem).split(/\s+-\s+/).filter(Boolean)
    const names = parts.map((title, i) => ({ title, authors: parts.filter((_, k) => k !== i) }))
    return Math.max(0, ...[
        ...pdf.title ? [{ title: pdf.title, authors: pdf.authors?.length ? pdf.authors : [stem, folder] }] : [],
        ...names.length > 1 ? names : [], { title: stem, authors: [...pdf.authors ?? [], folder] }, { title: parts.at(-1) ?? stem, authors: [...pdf.authors ?? [], folder] },
        ...near || names.length === 1 && !pdf.authors?.length ? [{ title: stem, authors: [] }] : [],
    ].map(e => best(book, e)))
}

/** Narrators read about 130 to 180 words a minute; far outside that is another edition. */
export function rateLength(words, seconds) {
    if (!words || !seconds) return { ok: false, wpm: 0, why: 'length unknown' }
    const wpm = Math.round(words / (seconds / 60))
    return wpm < 95 ? { ok: false, wpm, why: `ebook is too short for this audio (${wpm} words/min): sample, or several books in one recording?` }
        : wpm > 260 ? { ok: false, wpm, why: `ebook is too long for this audio (${wpm} words/min): abridged recording, or an omnibus?` }
        : { ok: true, wpm }
}
