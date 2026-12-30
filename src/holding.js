// Holding a finger on the text, selecting with the mouse, and the right mouse button: three ways to say
// "this sentence". A short tap keeps its meaning and is never delayed.

const HOLD = 450   // ms. Phones begin their own text selection at 500.
const STILL = 10   // px a finger may tremble

/**
 * @param {Document} doc  a page of the book
 * @param {{onHold:(x:number, y:number)=>void, onSelect:(range:Range)=>void, isOpen:()=>boolean, onOutside:()=>void}} o
 *        x and y in the page's own coordinates; onOutside: a tap while the menu is open
 */
export function watchHolding(doc, { onHold, onSelect, isOpen, onOutside }) {
    let timer = 0, from = null, held = false, eatClick = 0
    const stop = () => { clearTimeout(timer); timer = 0 }
    const capture = { capture: true, passive: false }
    const root = doc.documentElement
    const selectable = yes => { for (const p of ['user-select', '-webkit-user-select', '-webkit-touch-callout']) root.style.setProperty(p, yes ? '' : 'none') }
    const chosen = () => { const s = doc.getSelection?.(); return s && s.rangeCount && !s.isCollapsed && s.toString().trim() ? s.getRangeAt(0).cloneRange() : null }

    doc.addEventListener('touchstart', e => {
        stop()
        held = false
        if (e.touches.length > 1) { from = null; return }
        const t = e.changedTouches[0]
        from = { x: t.screenX, y: t.screenY }
        selectable(false) // the menu takes the place of the phone's own selection
        if (isOpen()) return
        timer = setTimeout(() => {
            timer = 0
            held = true
            doc.getSelection?.()?.removeAllRanges()
            onHold(t.clientX, t.clientY)
        }, HOLD)
    }, capture)
    doc.addEventListener('touchmove', e => {
        const t = e.changedTouches[0]
        if (held) { e.preventDefault(); e.stopImmediatePropagation(); return } // the page must not turn under the menu
        if (!from) return
        if (Math.hypot(t.screenX - from.x, t.screenY - from.y) <= STILL) e.stopImmediatePropagation()
        else { stop(); from = null }
    }, capture)
    doc.addEventListener('touchend', e => {
        stop()
        if (!held) return
        held = false
        eatClick = Date.now() + 600
        e.preventDefault()
    }, capture)
    doc.addEventListener('touchcancel', stop, capture)

    let mouse = false
    doc.addEventListener('pointerdown', e => {
        mouse = e.pointerType === 'mouse'
        if (mouse) selectable(true)
        if (isOpen()) { eatClick = Date.now() + 600; onOutside() }
    }, true)
    doc.addEventListener('mouseup', e => {
        if (mouse && e.button === 0) setTimeout(() => { const r = chosen(); if (r) onSelect(r) })
    })
    doc.addEventListener('contextmenu', e => {
        e.preventDefault()
        if (!mouse) return // the phone's own long press: already answered
        const r = chosen()
        if (r) onSelect(r); else onHold(e.clientX, e.clientY)
    })
    doc.addEventListener('click', e => {
        if (Date.now() > eatClick) return
        eatClick = 0
        e.preventDefault()
        e.stopImmediatePropagation()
    }, true)
}
