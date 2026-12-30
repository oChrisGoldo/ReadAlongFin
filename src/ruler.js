// The reading ruler: everything but the current lines fades. With narration it follows the voice; without, it
// goes where a finger taps, line by line with the arrow keys, and to the top of every new page.

import { placesOf, rangeOf, boxesOf } from './text.js'

const BAND = 3 // lines, where no voice says which

/**
 * Text boxes, in reading order, as whole lines. A new column begins where the text jumps up again.
 * @param {{left:number,top:number,right:number,bottom:number}[]} boxes
 * @returns {{left:number,top:number,right:number,bottom:number,column:number}[]}  as wide as their column
 */
export function linesOf(boxes) {
    const lines = []
    let column = 0
    for (const b of boxes) {
        const l = lines.at(-1), high = b.bottom - b.top
        if (high < 2 || b.right - b.left < 1) continue
        // the same line: at least half as high as the smaller of the two is shared (small raised figures, large initials)
        if (l && l.column === column && Math.min(l.bottom, b.bottom) - Math.max(l.top, b.top) > Math.min(high, l.bottom - l.top) / 2 && b.right > l.left) {
            l.left = Math.min(l.left, b.left); l.right = Math.max(l.right, b.right); l.top = Math.min(l.top, b.top); l.bottom = Math.max(l.bottom, b.bottom)
            continue
        }
        if (l && b.top < l.top - 4) column++
        lines.push({ left: b.left, top: b.top, right: b.right, bottom: b.bottom, column })
    }
    for (let c = 0; c <= column; c++) {
        const own = lines.filter(l => l.column === c), left = Math.min(...own.map(l => l.left)), right = Math.max(...own.map(l => l.right))
        for (const l of own) { l.left = left; l.right = right }
    }
    return lines
}

/** Which lines these boxes stand on. */
export const linesUnder = (lines, boxes) => lines.flatMap((l, i) => boxes.some(b => b.right > l.left && b.left < l.right && Math.min(l.bottom, b.bottom) - Math.max(l.top, b.top) > (l.bottom - l.top) / 3) ? [i] : [])

/** The clear windows for these lines: one per column, reaching half way to the lines around it. */
export function windowsFor(lines, picked) {
    const out = []
    for (const i of picked) {
        const l = lines[i], before = lines[i - 1], after = lines[i + 1], w = out.at(-1)
        const gap = (a, b) => a && b && a.column === b.column ? Math.max(0, Math.min(16, (b.top - a.bottom) / 2)) : 6
        const bottom = l.bottom + gap(l, after)
        if (w && w.column === l.column) w.bottom = bottom
        else out.push({ column: l.column, left: l.left - 10, right: l.right + 10, top: l.top - gap(before, l), bottom })
    }
    return out
}

/**
 * @param {object} o
 * @param {()=>boolean} o.on  switched on, and the text is on the screen
 * @param {()=>{element:Element|Range|null, range:Range|null}} o.here  the spoken sentence if it is on this page; the page
 * @param {(direction:number)=>void} o.turn  to the next page or the one before
 */
export function createRuler({ ui, renderer, on, here, turn }) {
    let shown = {} // which page the lines are from
    let lines = [], at = null, last = 0, frame = 0, alive = true // at: the middle line chosen by hand; null: the voice decides
    const page = () => {
        const now = renderer.getContents()[0], { range } = here()
        if (!now?.doc?.body || !range || range.startContainer.ownerDocument !== now.doc) return []
        const p = placesOf(now.doc, range), stage = ui.stage.getBoundingClientRect()
        shown = { doc: now.doc, start: p?.start }
        return p ? linesOf(inStage(now.doc, rangeOf(now.doc, p.start, p.end), stage)) : []
    }
    const inStage = (doc, range, stage = ui.stage.getBoundingClientRect()) => {
        const f = doc.defaultView.frameElement.getBoundingClientRect(), x = f.left - stage.left, y = f.top - stage.top
        return boxesOf(range).map(b => ({ left: b.left + x, right: b.right + x, top: b.top + y, bottom: b.bottom + y }))
            .filter(b => b.right > 2 && b.left < stage.width - 2 && b.bottom > 2 && b.top < stage.height - 2)
    }
    const band = i => { const l = lines[i], from = i - (BAND >> 1); return [...Array(BAND)].map((_, k) => from + k).filter(k => lines[k]?.column === l?.column) }
    function draw() {
        frame = 0
        if (!alive) return
        if (!on() || !lines.length) { ui.ruler.hidden = true; return }
        const voice = here().element
        let picked = []
        if (at === null && voice) {
            const doc = (voice.startContainer ?? voice).ownerDocument, r = voice.nodeType ? doc.createRange() : voice
            if (voice.nodeType) r.selectNodeContents(voice)
            picked = linesUnder(lines, inStage(doc, r))
        }
        if (!picked.length) {
            at = Math.max(0, Math.min(at ?? (Date.now() - last < 1500 ? lines.length - 1 : 0), lines.length - 1))
            picked = band(at)
        }
        const { width, height } = ui.stage.getBoundingClientRect(), n = v => Math.round(v * 10) / 10
        const holes = windowsFor(lines, picked).map(w => `M${n(w.left)} ${n(w.top)}H${n(w.right)}V${n(w.bottom)}H${n(w.left)}Z`).join('')
        ui.ruler.style.clipPath = `path(evenodd, "M0 0H${n(width)}V${n(height)}H0Z${holes}")`
        ui.ruler.dataset.lines = picked.join()
        ui.ruler.hidden = false
    }
    const soon = () => { frame ||= requestAnimationFrame(draw) }
    /** Everything has moved: another page, another size, another font. */
    function moved() {
        if (!on()) { ui.ruler.hidden = true; return }
        lines = page()
        soon()
    }
    const onScroll = () => { ui.ruler.hidden = true } // until it comes to rest
    renderer.addEventListener('scroll', onScroll)
    return {
        moved,
        /** Perhaps a new page: a finger that only taps also ends in a "turn", to the page it is on. */
        turned() {
            const { doc, start } = shown
            moved()
            if (shown.doc !== doc || shown.start !== start) at = null
        },
        /** Another sentence is spoken. */
        voice() { at = null; if (on()) { if (ui.ruler.hidden) lines = page(); soon() } },
        /** A tap that did nothing else. */
        tap(doc, x, y) {
            if (!on()) return
            const f = doc.defaultView.frameElement.getBoundingClientRect(), s = ui.stage.getBoundingClientRect(), px = x + f.left - s.left, py = y + f.top - s.top
            const near = lines.map((l, i) => ({ i, d: Math.max(l.left - px, 0, px - l.right) * 3 + Math.max(l.top - py, 0, py - l.bottom) })).sort((a, b) => a.d - b.d)[0]
            if (near) { at = near.i; soon() }
        },
        /** @returns {boolean} whether the key was used */
        step(by) {
            if (!on() || !lines.length) return false
            const from = at ?? (ui.ruler.dataset.lines ?? '0').split(',').map(Number).at(by > 0 ? -1 : 0), to = from + by
            if (to < 0 || to >= lines.length) { last = by < 0 ? Date.now() : 0; turn(by) } // back means to the end of the page before
            else { at = to; soon() }
            return true
        },
        destroy() { alive = false; cancelAnimationFrame(frame); renderer.removeEventListener('scroll', onScroll) },
    }
}
