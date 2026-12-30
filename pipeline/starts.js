// Where the text really begins, at the start of a book and of every chapter.
//
// Audiobooks say things there that are not in the book: "Audible Studios presents", a dedication, "Chapter Two", with long
// pauses around them. The aligner has to put that time somewhere, and often gives it to the first or the last line.
// So speech recognition listens to these places once more (hear.py), and a line only gets its time when its words were
// heard. Pure functions; readalong.mjs reads and writes the files.

const LONG_PAUSE = 3      // a stretch without text gets an entry of its own from this many seconds on
const LEAD = 0.12         // a line begins this much before the voice, so that no first letter is cut
const BEFORE_CALL = 0.3   // and "Chapter Two" this much
const MOST_LINES = 14, MOST_SECONDS = 150, LONGEST_OPENING = 900

// ---------------------------------------------------------------- words
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const NUMBER = new Map([...ONES.map((w, i) => [w, i]), ...TENS.map((w, i) => [w, (i + 2) * 10])])
/** Words as they can be compared: "What’s two plus two?" and "What's 2 plus 2?" are the same. */
export function wordsOf(text) {
    const out = []
    let tens = false
    for (const w of String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’‘`]/g, '').replace(/(\d),(?=\d{3})/g, '$1').match(/\p{L}+|\p{N}+/gu) ?? []) {
        const n = NUMBER.get(w)
        if (n === undefined) out.push(w === 'ok' ? 'okay' : w)
        else if (tens && n > 0 && n < 10) out.push(String(+out.pop() + n)) // twenty-one
        else out.push(String(n))
        tens = n >= 20
    }
    return out
}
function distance(a, b) {
    let row = [...Array(b.length + 1).keys()]
    for (let i = 1; i <= a.length; i++) {
        const next = [i]
        for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
        row = next
    }
    return row[b.length]
}
/** 2: the same word. 1: close enough, as speech recognition writes names ("Taumoeba", "Taumiba"). */
const alike = (a, b) => a === b ? 2 : a.length > 3 && b.length > 3 && distance(a, b) <= Math.max(a.length, b.length) * 0.35 ? 1 : 0

// ---------------------------------------------------------------- finding the lines in what was heard
/**
 * @typedef {{a:number, b:number, words:[string,number,number][]}} Stretch  speech between two pauses
 * @param {string[]} lines     text, in order
 * @param {Stretch[]} stretches
 * @returns {({begin:number, end:number}|null)[]}  for each line where it was heard, or null
 */
export function locate(lines, stretches) {
    const H = stretches.flatMap((s, part) => s.words.flatMap(([w, a, b]) => wordsOf(w).map(x => ({ w: x, a, b, part })))), T = lines.flatMap((l, line) => wordsOf(l).map((w, nth, all) => ({ w, line, nth, of: all.length })))
    const n = H.length, m = T.length, table = () => Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(-1e9))
    // A: the best that ends with this pair of words; B: the best so far. What is heard but not in the book costs little (an
    // opening can be long), what is in the book but not heard costs more, and words in a row are worth more than scattered ones.
    const A = table(), B = table(), step = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1))
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
        if (!i || !j) { B[i][j] = i ? 0 : -0.3 * j; step[i][j] = i ? 2 : 3; continue }
        const s = alike(H[i - 1].w, T[j - 1].w)
        if (s) A[i][j] = s + Math.max(A[i - 1][j - 1] + 0.6, B[i - 1][j - 1])
        const heard = B[i - 1][j] - 0.02, text = B[i][j - 1] - 0.3
        B[i][j] = Math.max(A[i][j], heard, text)
        step[i][j] = B[i][j] === A[i][j] ? 1 : B[i][j] === heard ? 2 : 3
    }
    const hits = lines.map(() => []), used = new Set()
    let i = n, j = m, row = false
    while (i > 0 && j > 0) {
        if (row || step[i][j] === 1) {
            hits[T[j - 1].line].unshift({ ...H[i - 1], i: i - 1, nth: T[j - 1].nth, of: T[j - 1].of })
            used.add(i - 1)
            row = A[i - 1][j - 1] + 0.6 > B[i - 1][j - 1]
            i--; j--
        } else if (step[i][j] === 2) i--
        else j--
    }
    return hits.map(h => {
        // a word or two far away from the rest belong to something else
        while (h.length > 3 && h[1].a - h[0].b > 4) h.shift()
        while (h.length > 3 && h.at(-1).a - h.at(-2).b > 4) h.pop()
        const of = h[0]?.of ?? 0
        if (!h.length || (of <= 2 ? h.length < of : h.length / of < 0.6)) return null
        // words that were misheard at the beginning or the end still belong to the line, within the same breath
        let from = h[0].i, to = h.at(-1).i
        for (let k = h[0].nth + 1; k > 0 && H[from - 1]?.part === H[from].part && !used.has(from - 1); k--) from--
        for (let k = of - 1 - h.at(-1).nth; k > 0 && H[to + 1]?.part === H[to].part && !used.has(to + 1); k--) to++
        return { begin: H[from].a, end: H[to].b, part: H[from].part }
    })
}

// ---------------------------------------------------------------- the place between two chapters
/**
 * @typedef {{id:string, state:string, text:string, b:number, e:number}} Line  state: matched | unmatched | interpolated | dropped | audio-only
 * What to listen to: from the last sure line of the chapter before to the second sure line of the new one.
 * @param {Line[]} before  the chapter before; empty at the beginning of a recording
 * @param {Line[]} after
 */
export function placeOf(before, after) {
    const sure = l => l.state === 'matched' && wordsOf(l.text).length >= 3, real = l => l.state !== 'audio-only'
    const old = before.filter(real), fresh = after.filter(real).slice(0, MOST_LINES)
    if (!fresh.length) return null
    // a line behind a stretch without text may itself be out of place: begin with one that follows another line
    const steady = l => sure(l) && before[before.indexOf(l) - 1]?.state !== 'audio-only'
    const last = old.findLastIndex(steady), tail = old.slice(Math.max(last, old.length - 6, 0))
    let head = fresh
    for (const count of [2, 1]) {
        const anchors = fresh.map((l, i) => sure(l) ? i : -1).filter(i => i >= 0)
        if (anchors.length >= count) head = fresh.slice(0, anchors[count - 1] + 1)
        if (head.at(-1).e - (tail[0]?.b ?? 0) <= MOST_SECONDS) break
    }
    const from = tail[0]?.b ?? 0, to = head.at(-1).e
    return to - from > (tail.length ? MOST_SECONDS : LONGEST_OPENING) ? null : { tail, head, from, to }
}

/**
 * New times for these lines, without a hole: what is not in the book becomes "audio-only".
 * @param {{tail:Line[], head:Line[], from:number, to:number}} place
 * @param {Stretch[]} stretches
 * @returns {{before:Line[], after:Line[], first:number}|null}  first: when the first line of the new chapter begins. Null: it was not heard, nothing is changed.
 */
export function settle({ tail, head, from, to }, stretches) {
    const lines = [...tail, ...head], heard = locate(lines.map(l => l.text), stretches), split = tail.length
    // a single short word is weak evidence: it must not move a line far away from where the aligner found it
    for (const [i, l] of lines.entries()) if (heard[i] && l.state === 'matched' && wordsOf(l.text).length <= 2 && !(heard[i].end > l.b - 2 && heard[i].begin < l.e + 2)) heard[i] = null
    const sure = heard.findIndex((h, i) => h && i >= split && wordsOf(lines[i].text).length >= 2)
    if (sure < 0) return null
    // "[ 1 ]" is a heading, and "Book One" in the opening is not: nothing else may be said between a heading and its chapter
    const elsewhere = new Set()
    for (let i = sure - 1; i >= split; i--) if (heard[i] && stretches.some((s, k) => k > heard[i].part && k < heard[sure].part && s.words.length && !heard.some(h => h?.part === k))) { heard[i] = null; elsewhere.add(i) }
    const at = lines.map((l, i) => heard[i] && { b: Math.max(from, heard[i].begin - LEAD), e: heard[i].end + 0.1, state: 'matched' })
    if (split && at[0]) at[0].b = from // the line before it ends there

    // "Chapter Two": what is said right before the new chapter and belongs to no line
    const pace = l => 0.25 + 0.33 * wordsOf(l.text).length
    let done = split ? null : from
    if (split) { const k = at.findLastIndex((x, i) => i < split && x); done = k < 0 ? null : at[k].e + tail.slice(k + 1).reduce((s, l) => s + pace(l), 0) }
    const lead = head.slice(0, sure - split).reduce((s, l) => s + pace(l), 0) // lines before the first one that was heard
    if (done === null) done = Math.min(tail.at(-1).e, at[sure].b - lead)
    const next = at.find((x, i) => x && i >= split), mine = new Set(heard.filter(Boolean).map(h => h.part))
    let call = null
    if (split) for (let i = stretches.length - 1; i >= 0; i--) {
        const s = stretches[i]
        if (!s.words.length || s.b > next.b + LEAD) continue
        if (mine.has(i) || s.a < done - 0.3 || call && call.a - s.b > 1.5) break // a line, or a misheard one before the pause
        call = { a: s.a, b: call?.b ?? s.b }
    }
    if (call && done > call.a - BEFORE_CALL) done = call.a - BEFORE_CALL

    // lines that were not heard: where the aligner had them if that is still possible, otherwise spread over the room there is
    const place = (i, j, low, high) => { // lines i..j-1 between low and high
        const all = lines.slice(i, j), sum = all.reduce((s, l) => s + pace(l), 0), fits = all.every((l, k) => l.state === 'matched' && !elsewhere.has(i + k) && l.b >= low - 0.05 && l.e <= high + 0.05 && (!k || l.b >= all[k - 1].b))
        const room = Math.max(0, high - low), scale = Math.min(1, room / sum)
        let t = i < split ? low : high - sum * scale // old lines follow their neighbor, new ones lead to theirs
        for (const [k, l] of all.entries()) { at[i + k] = fits ? { b: l.b, e: l.e, state: l.state } : { b: t, e: t + pace(l) * scale, state: 'unmatched' }; t += pace(l) * scale }
    }
    for (const [begin, end, low0, high0] of [[0, split, from, done], [split, lines.length, call ? call.b : done, to]]) for (let i = begin; i < end; i++) {
        if (at[i]) continue
        let j = i
        while (j < end && !at[j]) j++
        place(i, j, i > begin ? at[i - 1].e : low0, j < end ? at[j].b : high0)
        i = j
    }

    const out = { before: [], after: [], first: next.b }
    const put = (list, l, b, e, state = l.state, id = l.id) => { if (e - b > 0.02) list.push({ ...l, id, state, b: round(b), e: round(e) }) }
    const chapter = (list, i, j, end) => { for (let k = i; k < j; k++) {
        const next = k + 1 < j ? at[k + 1].b : end
        if (next - at[k].e > LONG_PAUSE) { put(list, lines[k], at[k].b, at[k].e, at[k].state); put(list, lines[k], at[k].e, next, 'audio-only', `${lines[k].id}-after0`) } else put(list, lines[k], at[k].b, next, at[k].state)
    } }
    if (split) {
        chapter(out.before, 0, split, Math.max(done, at[split - 1].b + 0.05))
        const start = out.before.at(-1).e, begin = call ? Math.max(start, call.a - BEFORE_CALL) : at[split].b
        put(out.before, lines[split - 1], start, begin, 'audio-only', `${lines[split - 1].id}-after0`)
        if (call) put(out.after, head[0], begin, at[split].b, 'audio-only', `${head[0].id}-before0`)
    } else put(out.after, head[0], from, at[0].b, 'audio-only', `${head[0].id}-before0`)
    chapter(out.after, split, lines.length, to)

    // no holes, nothing backwards, every line still there
    const all = [...out.before, ...out.after]
    const fine = all[0].b === round(from) && all.at(-1).e === round(to) && all.every((l, i) => l.e > l.b && (!i || Math.abs(l.b - all[i - 1].e) < 0.002)) && lines.every(l => all.some(x => x.id === l.id))
    return fine ? out : null
}
const round = x => Math.round(x * 1000) / 1000
