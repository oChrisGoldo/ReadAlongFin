// Below every cover of a book: three symbols for what it exists as. EPUB (or PDF), audiobook, and the read-along that is made
// from both (an EPUB 3 with the voice in step): a book, headphones, and a book that wears headphones. What does not
// exist stays faint, so a look at a shelf shows what is still to do. On the page of a book the same three are named, and
// lead from one to the other; the server shows only one card for each book (plugin/Shelf.cs).
//
// Jellyfin's pages are left as they are. A strip is put beside the cover once a card is there, and colours come from the
// theme. Part of the small script in every page, so: nothing is asked or watched for before a book is seen.

export const KINDS = [
    { name: 'EPUB', pdf: 'PDF', none: 'No EPUB or PDF yet', path: '<path d="M11.25 6.35C9.6 5.2 7.4 4.6 5 4.6c-.95 0-1.85.1-2.65.27a.75.75 0 0 0-.6.73v11.9c0 .48.44.83.9.74.74-.14 1.53-.22 2.35-.22 2.3 0 4.5.6 6.25 1.75zM12.75 6.35C14.4 5.2 16.6 4.6 19 4.6c.95 0 1.85.1 2.65.27.35.07.6.38.6.73v11.9c0 .48-.44.83-.9.74a12.6 12.6 0 0 0-2.35-.22c-2.3 0-4.5.6-6.25 1.75z"/>' },
    { name: 'Audiobook', none: 'No audiobook yet', path: '<path d="M12 3a9 9 0 0 0-9 9v5.6a2.9 2.9 0 0 0 2.9 2.9h1.35c.7 0 1.25-.56 1.25-1.25v-5c0-.69-.56-1.25-1.25-1.25H5v-1a7 7 0 0 1 14 0v1h-2.25c-.69 0-1.25.56-1.25 1.25v5c0 .69.56 1.25 1.25 1.25h1.35a2.9 2.9 0 0 0 2.9-2.9V12a9 9 0 0 0-9-9z"/>' },
    { name: 'Read-along', none: 'No read-along yet', path: '<path d="M12 1.6a9.8 9.8 0 0 0-9.8 9.8v1a2.2 2.2 0 0 0-1.3 2v2.6a2.2 2.2 0 0 0 2.2 2.2h.7c.4 0 .7-.3.7-.7v-5.6c0-.4-.3-.7-.7-.7h-.2v-.8a8.4 8.4 0 0 1 16.8 0v.8h-.2c-.4 0-.7.3-.7.7v5.6c0 .4.3.7.7.7h.7a2.2 2.2 0 0 0 2.2-2.2v-2.6a2.2 2.2 0 0 0-1.3-2v-1A9.8 9.8 0 0 0 12 1.6z"/><path d="M11.4 10.7c-1.2-.8-2.7-1.2-4.3-1.2a.6.6 0 0 0-.6.6v9.4c0 .35.28.62.63.6 1.6-.05 3.05.35 4.27 1.2zM12.6 10.7c1.2-.8 2.7-1.2 4.3-1.2.35 0 .6.27.6.6v9.4a.6.6 0 0 1-.63.6c-1.6-.05-3.05.35-4.27 1.2z"/>' },
]
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${KINDS[k].path}</svg>`

const LINE = 'rgba(128,128,128,.35)', INK = 'var(--jf-palette-text-primary,#fff)', BLUE = 'var(--jf-palette-primary-main,#00a4dc)'
const CSS = `
.graFormats{display:flex;height:1.8em;margin-top:.2em;border-radius:var(--gra-round,.2em);overflow:hidden;background:rgba(128,128,128,.17);color:${INK}}
.graFormats>i{flex:1;display:flex;align-items:center;justify-content:center;font-style:normal}
.graFormats>i+i,.graVersions>*+*{border-left:1px solid ${LINE}}
.graFormats svg,.graVersions svg{width:1.3em;height:1.3em;fill:currentColor;flex:none}
.graFormats svg{opacity:.17}.graFormats .on svg{opacity:.92}
.graFormats .on:last-child{color:${BLUE}}.graFormats .on:last-child svg{opacity:1}
.layout-tv .graFormats{height:2.2em}
.graVersions{display:flex;width:max-content;max-width:100%;margin:0 0 1.2em;border:1px solid ${LINE};border-radius:var(--gra-round,.3em);overflow:hidden;color:${INK}}
.graVersions>*{display:flex;align-items:center;gap:.5em;padding:.6em 1em;color:inherit;text-decoration:none;min-width:0;white-space:nowrap}
.graVersions b{font-weight:500}.graVersions>span{opacity:.38}.graVersions>span svg{opacity:.6}
.graVersions>a:hover,.graVersions>a:focus-visible{background:rgba(128,128,128,.25)}
.graVersions>[aria-current]{background:rgba(128,128,128,.25);box-shadow:inset 0 -.17em ${BLUE}}
@media(max-width:31em){.graVersions{width:100%;container-type:inline-size}.graVersions>*{flex:1 0 0;flex-direction:column;gap:.25em;padding:.6em .1em}.graVersions b{font-size:min(.9em,5.3cqi)}.graVersions svg{width:1.6em;height:1.6em}}
.graRating{display:flex;align-items:center;gap:.7em;width:max-content;max-width:100%;margin:-.4em 0 1.2em;color:${INK}}.graRating span{opacity:.7;white-space:nowrap}
.graRating select{font:inherit;color:inherit;appearance:none;-webkit-appearance:none;background:rgba(128,128,128,.17) no-repeat;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:right 1.05em top 55%,right .7em top 55%;background-size:.36em .36em;border:1px solid ${LINE};border-radius:var(--gra-round,.3em);padding:.35em 2em .35em .6em;min-width:0;text-overflow:ellipsis}
[dir=rtl] .graRating select{background-position:left .7em top 55%,left 1.05em top 55%;padding:.35em .6em .35em 2em}
.graRating.none select{border-color:#e0a526}.graRating option{background:Canvas;color:CanvasText}
@media(forced-colors:active){.graFormats,.graVersions{border:1px solid}}`

const OLD = 5 * 60e3   // then ask again when a book is seen
const AGAIN = 15e3     // a book nobody knows: it may have come just now

/** What a strip says, for screen readers and as a tooltip. `pdfs`: the files that are a PDF instead of an EPUB. */
export const inWords = (of, pdfs) => KINDS.map((k, i) => of[i] ? nameOf(i, of[i], pdfs) : k.none).join(' · ')
const nameOf = (i, id, pdfs) => pdfs?.has(id) && KINDS[i].pdf || KINDS[i].name

export function showFormats(win = globalThis) {
    const doc = win.document
    let books = null, pdfs = new Set(), rated = null, ratings = [], whose = '', asked = 0, asking = null, timer = 0, styled = false, round = ''

    const api = () => { const a = win.ApiClient; return a?.getCurrentUserId?.() && a.accessToken?.() ? a : null }
    const ask = a => asking ??= (async () => {
        const user = a.getCurrentUserId()
        try {
            asked = Date.now()
            const r = await win.fetch(a.getUrl(`${win.ReadAlongFinConfig.server}/Formats`), { headers: { Authorization: `MediaBrowser Token="${a.accessToken()}"` } })
            if (r.status === 503) throw new Error('still looking through the books')
            const o = r.ok ? await r.json() : { books: {} }
            books = new Map(Object.entries(o.books))
            pdfs = new Set(o.pdf ?? [])
            rated = o.rated ? new Map(Object.entries(o.rated)) : null // only for administrators
            ratings = o.ratings ?? []
        } catch { // no connection: the pages stay as they are, until the server answers
            if (whose !== user) { books = new Map(); rated = null; ratings = [] }
            win.setTimeout(() => { asked = 0; soon() }, AGAIN)
        }
        whose = user
        asking = null
        look()
    })()

    const el = (tag, cls, html = '') => { const e = doc.createElement(tag); e.className = cls; e.innerHTML = html; return e }
    function strip(of) {
        const s = el('div', 'graFormats', KINDS.map((_, i) => `<i${of[i] ? ' class="on"' : ''}>${svg(i)}</i>`).join(''))
        s.title = inWords(of, pdfs)
        s.setAttribute('role', 'img')
        s.setAttribute('aria-label', inWords(of, pdfs))
        return s
    }
    function versions(id, of, server) {
        const v = el('div', 'graVersions')
        v.setAttribute('role', 'group')
        v.setAttribute('aria-label', 'This book as')
        of.forEach((to, i) => {
            const e = el(to ? 'a' : 'span', '', `${svg(i)}<b>${nameOf(i, to, pdfs)}</b>`)
            if (to) e.href = `#/details?id=${to}${server ? `&serverId=${server}` : ''}`
            else e.title = KINDS[i].none
            if (to === id) e.setAttribute('aria-current', 'true')
            v.append(e)
        })
        return v
    }
    /** For administrators: how old one has to be for this book. Jellyfin keeps it, and hides the book from accounts below. */
    function rating(id, of) {
        const l = el('label', 'graRating', '<span>Age rating</span>'), s = el('select', ''), now = rated.get(id) ?? '', all = ratings.some(r => r[0] === now) || !now ? ratings : [[now, ''], ...ratings]
        for (const [value, means] of [['', 'Not rated'], ...all]) s.append(Object.assign(doc.createElement('option'), { value, textContent: value && means ? `${value} (${means})` : value || means, selected: value === now }))
        l.classList.toggle('none', !now)
        s.addEventListener('change', async () => {
            s.disabled = true
            const a = api(), r = a && await win.fetch(a.getUrl(`${win.ReadAlongFinConfig.server}/Ratings`), { method: 'POST', body: JSON.stringify({ ids: [id], rating: s.value }), headers: { Authorization: `MediaBrowser Token="${a.accessToken()}"`, 'Content-Type': 'application/json' } }).catch(() => null)
            s.disabled = false
            if (!r?.ok) { s.value = now; l.title = 'The server did not accept this'; return }
            for (const x of [id, ...of]) if (x) s.value ? rated.set(x, s.value) : rated.delete(x)
            l.classList.toggle('none', !s.value)
        })
        l.append(s)
        return l
    }
    /** Puts `make()` where it belongs, once; what was there for another book goes. */
    function place(parent, sel, key, make, put) {
        const had = parent.querySelector(sel)
        if (had?.dataset.for === key) return
        had?.remove()
        if (!key) return
        const e = make()
        e.dataset.for = key
        put(e)
    }

    function look() {
        timer = 0
        const cards = doc.querySelectorAll('.card[data-type="Book"],.card[data-type="AudioBook"]'), page = doc.querySelector('.itemDetailPage:not(.hide)')
        const here = page && /[?&]id=([\da-f]{32})/i.exec(win.location.hash)?.[1]?.toLowerCase()
        if (!cards.length && !here) return
        const a = api()
        if (!a) return
        if (!books || whose !== a.getCurrentUserId() || Date.now() - asked > OLD) { if (!books || whose !== a.getCurrentUserId()) { ask(a); return } ask(a) }
        if (books.size && !styled) { styled = true; doc.head.append(el('style', '', CSS)) }
        if (!round && cards[0]) { // corners like those of the covers, whatever the theme makes of them
            round = win.getComputedStyle(cards[0].querySelector('.cardImageContainer') ?? cards[0]).borderBottomLeftRadius
            if (parseFloat(round) > 0) doc.documentElement.style.setProperty('--gra-round', `min(${round.split(' ')[0]}, .6em)`)
        }
        let unknown = false
        for (const c of cards) {
            const id = c.dataset.id, of = books.get(id), box = c.querySelector(':scope>.cardBox'), cover = box?.querySelector(':scope>.cardScalable')
            unknown ||= !of
            if (!cover || c.closest('.detailImageContainer')) continue
            place(box, ':scope>.graFormats', of ? id + of.map(x => x ? 1 : 0).join('') : '', () => strip(of), e => cover.after(e))
        }
        const of = here && books.get(here), to = page?.querySelector('.detailPagePrimaryContent .detailSection')
        if (to) place(to, ':scope>.graVersions', of ? here + of.join() : '', () => versions(here, of, /serverId=(\w+)/.exec(win.location.hash)?.[1]), e => to.prepend(e))
        if (to && rated) place(to, ':scope>.graRating', of ? here : '', () => rating(here, of), e => to.querySelector(':scope>.graVersions').after(e))
        if (unknown && Date.now() - asked > AGAIN) ask(a)
    }
    const soon = () => { timer ||= win.setTimeout(look, 60) }
    const watch = () => {
        new win.MutationObserver(soon).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-id', 'class'] })
        win.addEventListener('hashchange', soon)
        soon()
    }
    if (doc.body) watch(); else doc.addEventListener('DOMContentLoaded', watch, { once: true })
}
