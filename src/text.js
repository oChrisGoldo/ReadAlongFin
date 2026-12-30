// The text of a chapter as one string, and the way back from a place in that string to the page.
// Search, highlights and the hold menu all work with such places: they survive a new layout, another font
// size and another screen, and they do not depend on where a publisher put his <span>s.

const SKIP = 'script,style,template,noscript,head,rt,rp'
const BLOCK = 'p,div,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,dd,dt,figcaption,pre,section,article,aside,header,footer,caption,body'

const SAME = { '‘': "'", '’': "'", '‚': "'", '‛': "'", '′': "'", '“': '"', '”': '"', '„': '"', '‟': '"', '″': '"', '«': '"', '»': '"',
    '–': '-', '—': '-', '‐': '-', '‑': '-', '−': '-', '…': '...', '\u00ad': '', '\u200b': '', '\u200c': '', '\u200d': '', '\u2060': '', '\ufeff': '' }

/** Text as people mean it when they search: no accents, no capitals, plain quotes, single spaces. */
export function fold(text) {
    let flat = ''
    const at = [] // position in `flat` -> position in `text`
    let space = true
    for (let i = 0; i < text.length;) {
        const code = text.charCodeAt(i)
        const c = code < 0xd800 || code > 0xdfff ? text[i] : String.fromCodePoint(text.codePointAt(i))
        let out
        if (code > 32 && code < 127) out = c.toLowerCase()
        else if (/\s/.test(c)) out = space ? '' : ' '
        else out = SAME[c] ?? c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
        for (let k = 0; k < out.length; k++) at.push(i)
        flat += out
        if (out) space = out === ' '
        i += c.length
    }
    return { flat, at }
}

/** @returns {{raw:string, nodes:{node:Text,start:number}[], blocks:{start:number,end:number,first:number,last:number}[], flat:string, at:number[]}} */
export function readText(doc) {
    const body = doc.body ?? doc.documentElement
    const walker = doc.createTreeWalker(body, 4 /* SHOW_TEXT */)
    const nodes = [], blocks = []
    let raw = '', block = null
    const known = new Map() // parent -> its block, or null for text nobody reads
    const blockOf = el => {
        if (!known.has(el)) known.set(el, !el || el.closest(SKIP) ? null : el.closest(BLOCK) ?? body)
        return known.get(el)
    }
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const b = blockOf(n.parentElement)
        if (!b || !n.data) continue
        if (b !== block) {
            if (blocks.length) { blocks.at(-1).end = raw.length; raw += '\n' }
            block = b
            blocks.push({ start: raw.length, end: 0, first: nodes.length, last: 0 })
        }
        blocks.at(-1).last = nodes.length
        nodes.push({ node: n, start: raw.length })
        raw += n.data
    }
    if (blocks.length) blocks.at(-1).end = raw.length
    return { raw, nodes, blocks, ...fold(raw) }
}
const read = new WeakMap()
/** The same, remembered for as long as the page is shown. A page that is still arriving is not remembered. */
export function textOf(doc) {
    if (read.has(doc)) return read.get(doc)
    const t = readText(doc)
    if (doc.readyState !== 'loading') read.set(doc, t)
    return t
}

const nodeAt = (t, raw) => {
    let lo = 0, hi = t.nodes.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (t.nodes[mid].start <= raw) lo = mid; else hi = mid - 1 }
    return t.nodes[lo]
}
/** From places in the text to a range on the page. */
export function rangeOf(doc, start, end) {
    const t = textOf(doc)
    if (!t.nodes.length || !(end > start)) return null
    const a = nodeAt(t, start), b = nodeAt(t, end - 1), r = doc.createRange()
    r.setStart(a.node, Math.min(start - a.start, a.node.data.length))
    r.setEnd(b.node, Math.min(end - b.start, b.node.data.length))
    return r
}
/** From a range (or an element) on the page to places in the text; null when it is from a page that has just been turned. */
export function placesOf(doc, range) {
    const from = range?.nodeType ? range : range?.startContainer
    if (!from || (from.ownerDocument ?? from) !== doc) return null
    const t = textOf(doc)
    if (range.nodeType) { const r = doc.createRange(); r.selectNodeContents(range); range = r }
    let start = -1, end = -1
    for (const { node, start: s } of t.nodes) {
        // where this text begins and ends within the range
        const begins = range.comparePoint(node, 0), ends = range.comparePoint(node, node.data.length)
        if (ends < 0 || ends === 0 && range.startContainer === node && range.startOffset === node.data.length) continue
        if (begins > 0 || begins === 0 && range.endContainer === node && range.endOffset === 0) break
        const a = range.startContainer === node ? range.startOffset : 0
        const b = range.endContainer === node ? range.endOffset : node.data.length
        if (start < 0) start = s + a
        end = s + b
    }
    if (start < 0) return null
    while (start < end && /\s/.test(t.raw[start])) start++
    while (end > start && /\s/.test(t.raw[end - 1])) end--
    return end > start ? { start, end } : null
}
export const plain = s => s.replace(/[\u00ad\u200b]/g, '').replace(/\s+/g, ' ').trim()

// ---------------------------------------------------------------- sentences
const ABBREVIATION = /(?:^|[\s("“‘])(?:Mr|Mrs|Ms|Dr|St|Prof|Rev|Hon|Capt|Col|Gen|Lt|Sgt|Sr|Jr|vs|No|Vol|pp?|[A-Z])\.\s*$/
function* sentencesIn(text, lang) {
    const parts = []
    if (globalThis.Intl?.Segmenter) {
        let s
        try { s = new Intl.Segmenter(lang || undefined, { granularity: 'sentence' }) } catch { s = new Intl.Segmenter(undefined, { granularity: 'sentence' }) }
        for (const { index, segment } of s.segment(text)) parts.push([index, index + segment.length])
    } else for (const m of text.matchAll(/[^.!?…]*[.!?…]+["'”’)\]]*\s*|[^.!?…]+$/g)) parts.push([m.index, m.index + m[0].length])
    let open = null
    for (const [a, b] of parts) {
        open = open ? [open[0], b] : [a, b]
        if (ABBREVIATION.test(text.slice(open[0], open[1]))) continue // "Mr. Bennet" is not two sentences
        yield open
        open = null
    }
    if (open) yield open
}
const divided = new WeakMap()
/**
 * The sentences of a page, in order. Where the narration has its own, those count: they are what lights up.
 * @param {Set<string>} [ids]  ids of the narrated sentences
 * @returns {{start:number, end:number, id:string|null}[]}
 */
export function sentencesOf(doc, ids = new Set()) {
    if (divided.has(doc)) return divided.get(doc)
    const t = textOf(doc), out = []
    const owners = new Map()
    const ownerOf = el => {
        if (!owners.has(el)) {
            let e = el
            while (e && !ids.has(e.id)) e = e.parentElement
            owners.set(el, e?.id ?? null)
        }
        return owners.get(el)
    }
    const push = (start, end, id) => {
        while (start < end && /\s/.test(t.raw[start])) start++
        while (end > start && /\s/.test(t.raw[end - 1])) end--
        if (end > start) out.push({ start, end, id })
    }
    const lang = doc.documentElement?.lang
    for (const b of t.blocks) {
        const nodes = t.nodes.slice(b.first, b.last + 1)
        const whose = ids.size ? nodes.map(n => ownerOf(n.node.parentElement)) : []
        if (!whose.some(Boolean)) {
            for (const [a, z] of sentencesIn(t.raw.slice(b.start, b.end), lang)) push(b.start + a, b.start + z, null)
            continue
        }
        for (let i = 0; i < nodes.length;) {
            let k = i + 1
            while (k < nodes.length && whose[k] === whose[i]) k++
            push(nodes[i].start, k < nodes.length ? nodes[k].start : b.end, whose[i])
            i = k
        }
    }
    if (doc.readyState !== 'loading') divided.set(doc, out)
    return out
}
/** Index of the sentence at this place, or of the next one. */
export const sentenceAt = (list, place) => { const i = list.findIndex(s => s.end > place); return i < 0 ? list.length - 1 : i }

// ---------------------------------------------------------------- what is under a finger
/** Boxes of the text alone: a range over whole paragraphs would also report the paragraphs' own boxes. */
export function boxesOf(range) {
    const doc = range.startContainer.ownerDocument
    if (range.startContainer === range.endContainer) return [...range.getClientRects()]
    const out = [], root = range.commonAncestorContainer
    const w = doc.createTreeWalker(root, 4)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (!range.intersectsNode(n) || !n.data.trim()) continue
        const r = doc.createRange()
        r.setStart(n, n === range.startContainer ? range.startOffset : 0)
        r.setEnd(n, n === range.endContainer ? range.endOffset : n.data.length)
        out.push(...r.getClientRects())
    }
    return out
}
const distance = (r, x, y) => Math.max(r.left - x, 0, x - r.right) + 2 * Math.max(r.top - y, 0, y - r.bottom)
/**
 * The word nearest to a point, by measuring: caretRangeFromPoint() answers differently in every browser once
 * text cannot be selected.
 * @returns {{start:number, end:number, word:string}|null}
 */
export function wordAt(doc, x, y, reach = 30) {
    const t = textOf(doc)
    const near = doc.elementFromPoint(x, y) ?? doc.body
    let best = null
    const look = root => {
        for (const { node, start } of t.nodes) {
            if (!root.contains(node) || !node.data.trim()) continue
            const r = doc.createRange()
            r.selectNodeContents(node)
            for (const box of r.getClientRects()) {
                const d = distance(box, x, y)
                if (d <= reach && (!best || d < best.d)) best = { d, node, start }
            }
        }
    }
    look(near)
    if (!best && near !== doc.body && near.parentElement) look(near.parentElement)
    if (!best) return null
    let word = null
    for (const m of best.node.data.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu)) {
        const r = doc.createRange()
        r.setStart(best.node, m.index)
        r.setEnd(best.node, m.index + m[0].length)
        for (const box of r.getClientRects()) {
            const d = distance(box, x, y)
            if (!word || d < word.d) word = { d, start: best.start + m.index, end: best.start + m.index + m[0].length, word: m[0] }
        }
    }
    return word && { start: word.start, end: word.end, word: word.word }
}

// ---------------------------------------------------------------- finding
/** Every place where the words stand. `t` is what readText() returned (its nodes are not needed). */
export function findAll(t, query, most = Infinity) {
    const q = fold(query.trim()).flat.trim(), out = []
    if (!q) return out
    for (let i = t.flat.indexOf(q); i >= 0 && out.length < most; i = t.flat.indexOf(q, i + q.length))
        out.push({ start: t.at[i], end: t.at[i + q.length - 1] + 1 })
    return out
}
/** A remembered quote: the occurrence nearest to where it stood. */
export function findQuote(t, quote, near = 0) {
    const all = findAll(t, quote)
    return all.length ? all.reduce((a, b) => Math.abs(b.start - near) < Math.abs(a.start - near) ? b : a) : null
}
/** The words around a hit, cut between words. */
export function around(raw, { start, end }, room = 48) {
    let a = Math.max(0, start - room), b = Math.min(raw.length, end + room)
    const line = raw.lastIndexOf('\n', start - 1), stop = raw.indexOf('\n', end)
    if (line >= a) a = line + 1
    else if (a > 0) a = Math.min(start, raw.slice(a, start).search(/\s/) + a + 1)
    if (stop >= 0 && stop < b) b = stop
    else if (b < raw.length) { const cut = raw.slice(end, b).search(/\s\S*$/); b = cut < 0 ? b : end + cut }
    const tidy = s => s.replace(/[\u00ad\u200b]/g, '').replace(/\s+/g, ' ')
    return { before: tidy(raw.slice(a, start)).trimStart(), hit: tidy(raw.slice(start, end)), after: tidy(raw.slice(end, b)).trimEnd() }
}
