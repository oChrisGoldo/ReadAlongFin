// Resolve a Media Overlay text reference inside a loaded section document.
//   "s12"                         -> element with id
//   ":~:text=prefix-,start,end,-suffix"  -> Range (URL text fragment directive),
//      which Storyteller emits with --text-ref text-fragment instead of adding ids.

export function parseTextDirective(fragment) {
    const m = /^:~:text=(.+)$/.exec(fragment ?? '')
    if (!m) return null
    const parts = m[1].split('&')[0].split(',').map(p => {
        try { return decodeURIComponent(p) } catch { return p }
    })
    let prefix = null, suffix = null
    if (parts[0]?.endsWith('-')) prefix = parts.shift().slice(0, -1)
    if (parts.at(-1)?.startsWith('-')) suffix = parts.pop().slice(1)
    const [start, end = null] = parts
    return start ? { prefix, start, end, suffix } : null
}

const norm = s => s.replace(/\s+/g, ' ')

/** Find the Range for a text directive (first match after optional prefix). */
export function findTextRange(doc, directive) {
    const root = doc.body ?? doc.documentElement
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
    const nodes = []
    let text = ''
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        nodes.push({ node: n, start: text.length })
        text += n.data
    }
    const flat = norm(text)
    // map normalized offsets back to raw offsets
    const map = []
    for (let i = 0, j = 0, prevSpace = false; i < text.length; i++) {
        const isSpace = /\s/.test(text[i])
        if (isSpace && prevSpace) continue
        map[j++] = i
        prevSpace = isSpace
    }
    const find = (needle, from) => flat.indexOf(norm(needle), from)
    let from = 0
    if (directive.prefix) {
        const p = find(directive.prefix, 0)
        if (p >= 0) from = p + norm(directive.prefix).length
    }
    const s = find(directive.start, from)
    if (s < 0) return null
    let e = s + norm(directive.start).length
    if (directive.end) {
        const ee = find(directive.end, e)
        if (ee >= 0) e = ee + norm(directive.end).length
    }
    const toPoint = flatOffset => {
        const raw = map[Math.min(flatOffset, map.length - 1)] ?? text.length
        let lo = 0
        for (let k = 0; k < nodes.length; k++) if (nodes[k].start <= raw) lo = k; else break
        const { node, start } = nodes[lo]
        return [node, Math.min(raw - start, node.data.length)]
    }
    const range = doc.createRange()
    const [sn, so] = toPoint(s)
    const [en, eo] = toPoint(e - 1)
    range.setStart(sn, so)
    range.setEnd(en, Math.min(eo + 1, en.data.length))
    return range
}

/** Element or Range for an entry, or null. No document: its page has just gone. */
export function resolveFragment(doc, fragment) {
    if (!fragment || !doc) return null
    const directive = parseTextDirective(fragment)
    if (directive) return findTextRange(doc, directive)
    return doc.getElementById(fragment)
        ?? doc.querySelector(`[name="${CSS.escape?.(fragment) ?? fragment}"]`)
}
