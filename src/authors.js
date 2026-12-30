// "Author" in the sort menu of a library of books. Whoever chooses it sees only the authors, and with a tap on one of
// them the books of that author, series by series. Jellyfin's own list stays where it is, out of sight, until another
// order is chosen. Works with the menu and the page of Jellyfin 12; where they look different, nothing is changed.

const KEPT = 'readalongfin:by-author' // { "<user>:<library>": "asc" or "desc" }, as Jellyfin keeps its own orders on this device
const FRESH = 60e3

const CSS = `
#booksPage.graByAuthor .itemsContainer:not(.graIn),#booksPage.graByAuthor .noItemsMessage{display:none!important}
[data-gra-off]{visibility:hidden!important}[data-gra-alone]{border-color:transparent!important}
.graAuthor .cardContent{background:rgba(128,128,128,.15)}
.graAuthors{padding-top:2.2em}@media(max-width:50em){.graAuthors{padding-top:.8em}}
.graAuthor .cardText-first{white-space:normal;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-height:1.25}
.graAuthors .graTop{display:flex;align-items:center;gap:.4em;margin:0 0 .6em;font-size:1.25em;font-weight:500}
.graAuthors .graTop small{opacity:.65;font-size:.75em;font-weight:400;margin-inline-start:.7em;display:inline-block;white-space:nowrap}
.graAuthors .graTop button{all:unset;box-sizing:border-box;width:2.2em;height:2.2em;display:grid;place-items:center;border-radius:50%;cursor:pointer}
.graAuthors .graTop button:hover,.graAuthors .graTop button:focus-visible{background:rgba(128,128,128,.25)}
.graAuthors .graTop svg{width:1.3em;height:1.3em;fill:currentColor}[dir=rtl] .graAuthors .graTop svg{transform:scaleX(-1)}
.graAuthors h3{margin:1em .5em .2em;font-weight:500;font-size:1.05em;opacity:.85}
.graAuthors .graTell{padding:2em .5em;opacity:.8}.graAuthors .graTell button{all:unset;cursor:pointer;text-decoration:underline;margin-inline-start:.5em}
.graFan{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden;border-radius:inherit}
.graAuthor .cardOverlayContainer button{all:unset;position:absolute;inset:0;cursor:pointer}.graAuthor .cardOverlayContainer:focus-within{opacity:1}.graAuthor .cardOverlayContainer button:focus-visible{outline:.2em solid currentColor;outline-offset:-.2em}
.graAuthor{cursor:pointer}
.graFan img{position:absolute;height:56%;max-width:60%;object-fit:cover;border-radius:.25em;box-shadow:0 .15em .8em rgba(0,0,0,.55)}
.graFan img:nth-of-type(1){z-index:2;height:70%}
.graFan img:nth-of-type(2){transform:translateX(-46%) rotate(-7deg)}.graFan img:nth-of-type(3){transform:translateX(46%) rotate(7deg)}
.graFan b{font-size:2.6em;font-weight:500;opacity:.7}
.graCover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit}
.graDone{position:absolute;top:.4em;right:.4em;width:1.7em;height:1.7em;border-radius:50%;background:var(--jf-palette-primary-main,#00a4dc);color:#fff;display:grid;place-items:center}
.graDone svg{width:1.1em;height:1.1em;fill:currentColor}
.graFar{position:absolute;left:0;right:0;bottom:0;height:.3em;background:rgba(0,0,0,.55)}.graFar i{display:block;height:100%;background:var(--jf-palette-primary-main,#00a4dc)}`

const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`
const BACK = icon('M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20z'), DONE = icon('M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z')
const UP = 'm4 12 1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8z', DOWN = 'm20 12-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8z'
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`
/** The letter somebody would look for: the first one of what is shown, without its accent; # for everything else. */
export const letterOf = name => { const c = name.normalize('NFD').replace(/^[^\p{L}\p{N}]+/u, '')[0]?.toUpperCase() ?? '#'; return /[A-Z]/.test(c) ? c : '#' }

export function sortByAuthor(win = globalThis) {
    const doc = win.document, lists = new Map(), places = new Map()
    let timer = 0, styled = false

    const api = () => { const a = win.ApiClient; return a?.getCurrentUserId?.() && a.accessToken?.() ? a : null }
    const el = (tag, cls = '', text = '') => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e }
    const kept = () => { try { return JSON.parse(win.localStorage.getItem(KEPT) ?? '{}') ?? {} } catch { return {} } }
    const keep = (key, way) => { try { const k = kept(); if (way) k[key] = way; else delete k[key]; win.localStorage.setItem(KEPT, JSON.stringify(k)) } catch { memory = way ? { [key]: way } : {} } }
    let memory = {} // a browser that keeps nothing

    /** The library of books that is on the screen with its covers (its folders have the same menu, and are left alone). */
    function here() {
        const page = doc.querySelector('#booksPage:not(.hide)'), [path, query] = win.location.hash.split('?'), a = page && api()
        if (!a || path !== '#/books') return null
        const q = new URLSearchParams(query), lib = q.get('topParentId'), user = a.getCurrentUserId()
        let tab = q.get('tab')
        if (tab === null) try { tab = win.localStorage.getItem(`${user}-landing-${lib}`) === 'books' ? '1' : '0' } catch { tab = '0' }
        return lib && tab === '1' ? { a, page, lib, key: `${user}:${lib}` } : null
    }
    const wayOf = h => ({ ...memory, ...kept() })[h.key]
    const authorOf = h => { const s = win.history.state?.graAuthor; return s?.key === h.key ? s.name : null }
    const without = () => { const { graAuthor, ...s } = win.history.state ?? {}; if (graAuthor) win.history.replaceState(s, '') }

    // ---------- the menu ----------
    function menu(h) {
        const list = doc.querySelector('#sort-popover ul[role=menu]'), first = list?.firstElementChild, way = wayOf(h)
        if (!first || list.querySelector('.graSort')) return
        const mine = first.cloneNode(true), text = mine.querySelector('.MuiListItemText-primary'), arrow = mine.querySelector('.MuiListItemIcon-root')
        if (!text || !arrow) return
        mine.classList.add('graSort')
        mine.classList.remove('Mui-focusVisible', 'Mui-selected')
        mine.tabIndex = -1
        text.textContent = 'Author'
        arrow.innerHTML = way ? `<svg class="MuiSvgIcon-root" style="width:1em;height:1em;font-size:1.25rem;fill:currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="${way === 'asc' ? UP : DOWN}"/></svg>` : ''
        if (way) for (const s of list.querySelectorAll('.MuiListItemIcon-root svg')) s.style.visibility = 'hidden' // the order that waits behind it
        first.after(mine)
        const close = () => doc.querySelector('#sort-popover .MuiBackdrop-root')?.click()
        mine.addEventListener('click', () => {
            keep(h.key, way === 'asc' ? 'desc' : 'asc')
            without()
            close()
            look()
            win.scrollTo(0, 0)
        })
        mine.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); mine.click() } })
        if (way) list.addEventListener('click', e => {
            const li = e.target.closest('li')
            if (!li || li === mine) return
            // back to the order that was there before: without this, Jellyfin would turn it around
            if (li.querySelector('.MuiListItemIcon-root svg')) { e.stopPropagation(); close() }
            keep(h.key, null)
            without()
            look()
        }, true)
    }

    // ---------- the page ----------
    const ask = async (h, path) => {
        const r = await win.fetch(h.a.getUrl(`${win.ReadAlongFinConfig.server}/Libraries/${h.lib}/${path}`), { headers: { Authorization: `MediaBrowser Token="${h.a.accessToken()}"` } })
        if (!r.ok) throw Object.assign(new Error(`${r.status}`), { status: r.status })
        return r.json()
    }
    /** What was seen a moment ago is there at once, and then looked at again. */
    async function get(key, load, show) {
        const had = lists.get(key)
        if (had) show(had.what)
        if (had && Date.now() - had.at < FRESH) return
        const what = await load(), same = had && JSON.stringify(had.what) === JSON.stringify(what)
        lists.set(key, { at: Date.now(), what })
        if (!same) show(what)
    }

    function authorCard(h, a) {
        const c = el('div', 'card squareCard card-hoverable graAuthor'), box = el('div', 'cardBox cardBox-bottompadded'), up = el('div', 'cardScalable'), name = a.name || 'Unknown author'
        const face = el('div', 'cardContent'), inside = el('div', 'cardImageContainer coveredImage'), b = el('div', 'graFan'), over = el('div', 'cardOverlayContainer itemAction'), press = el('button')
        inside.append(b); face.append(inside); over.append(press)
        press.type = 'button'
        press.setAttribute('aria-label', `${name}, ${count(a.books, 'book')}`)
        const initials = () => { if (!b.querySelector('img,b')) b.append(el('b', '', (a.name || '?').split(/\s+/).map(w => w[0]).filter(x => /[\p{L}\p{N}?]/u.test(x)).slice(0, 3).join(''))) }
        for (const { id, tag } of a.covers) {
            const i = el('img')
            i.alt = ''; i.loading = 'lazy'; i.decoding = 'async'
            i.addEventListener('error', () => { i.remove(); initials() })
            i.src = h.a.getUrl(`Items/${id}/Images/Primary`, { maxHeight: 320, quality: 90, ...tag ? { tag } : {} })
            b.append(i)
        }
        initials()
        up.append(el('div', 'cardPadder cardPadder-square'), face, over)
        const first = el('div', 'cardText cardTextCentered cardText-first'), t = el('bdi', '', name)
        first.append(t); first.title = name
        box.append(up, first, el('div', 'cardText cardTextCentered cardText-secondary', count(a.books, 'book')))
        c.append(box)
        c.dataset.letter = letterOf(name)
        c.addEventListener('click', () => {
            places.set(placeKey(h), win.scrollY)
            win.history.pushState({ ...win.history.state ?? {}, graAuthor: { key: h.key, name: a.name } }, '')
            places.delete(placeKey(h))
            look()
            win.scrollTo(0, 0)
        })
        return c
    }
    function bookCard(h, i, second, square) {
        const shape = square ? 'square' : 'portrait', c = el('div', `card ${shape}Card card-hoverable card-withuserdata`), box = el('div', 'cardBox cardBox-bottompadded'), up = el('div', 'cardScalable'), face = el('div', 'cardContent defaultCardBackground defaultCardBackground1'), inside = el('div', 'cardImageContainer coveredImage')
        face.append(inside)
        const href = `#/details?id=${i.Id}&serverId=${i.ServerId}`, tag = i.ImageTags?.Primary, u = i.UserData ?? {}
        Object.assign(c.dataset, { id: i.Id, type: i.Type, serverid: i.ServerId })
        const plain = () => inside.append(el('div', 'cardText cardDefaultText', i.Name))
        if (tag) {
            const img = el('img', 'graCover')
            img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'
            img.addEventListener('error', () => { img.remove(); plain() })
            img.src = h.a.getUrl(`Items/${i.Id}/Images/Primary`, { maxHeight: 500, quality: 90, tag })
            inside.append(img)
        } else plain()
        if (u.Played) { const d = el('div', 'graDone'); d.innerHTML = DONE; d.title = 'Played'; inside.append(d) }
        else if (u.PlayedPercentage > 0) { const f = el('div', 'graFar'), g = el('i'); g.style.width = `${Math.min(100, u.PlayedPercentage)}%`; f.append(g); inside.append(f) }
        const over = el('div', 'cardOverlayContainer itemAction'), a = el('a', 'cardImageContainer')
        a.href = href; a.setAttribute('aria-label', i.Name); over.append(a)
        up.append(el('div', `cardPadder cardPadder-${shape}`), face, over)
        const first = el('div', 'cardText cardTextCentered cardText-first'), t = el('a', 'itemAction textActionButton', i.Name)
        t.href = href; t.title = i.Name; first.append(t)
        box.append(up, first, el('div', 'cardText cardTextCentered cardText-secondary', second || '\u00a0'))
        c.append(box)
        c.addEventListener('click', e => {
            places.set(placeKey(h), win.scrollY) // to be here again when somebody comes back
            if (!e.target.closest('a')) win.location.hash = href // on a phone the link over the cover cannot be touched
        })
        return c
    }
    const placeKey = h => `${h.key}:${authorOf(h) ?? '\n'}`

    function put(h, box, key, ...what) {
        if (box.dataset.for !== key || !box.isConnected) return // somebody has gone elsewhere
        box.replaceChildren(...what)
        const y = places.get(placeKey(h))
        if (y) win.requestAnimationFrame(() => win.scrollTo(0, y))
        places.delete(placeKey(h))
    }
    const wrap = cards => { const w = el('div', 'itemsContainer vertical-wrap graIn'); w.append(...cards); return w }

    async function draw(h, box, key, way, author) {
        const top = (name, n, one) => { const t = el('div', 'graTop'); if (author !== null) { const b = el('button'); b.type = 'button'; b.title = 'All authors'; b.setAttribute('aria-label', 'All authors'); b.innerHTML = BACK; b.addEventListener('click', () => win.history.back()); t.append(b) } const s = el('span'); s.append(...name ? [el('bdi', '', name)] : [], el('small', '', count(n, one))); t.append(s); return t }
        try {
            if (author === null) await get(h.key, () => ask(h, 'Authors'), ({ authors }) => {
                const named = authors.filter(a => a.name), rest = authors.filter(a => !a.name)
                put(h, box, key, top('', named.length, 'author'), wrap([...way === 'desc' ? named.reverse() : named, ...rest].map(a => authorCard(h, a))))
            })
            else await get(`${h.key}:${author}`, async () => {
                const { name, series } = await ask(h, `Books?author=${encodeURIComponent(author)}`), ids = series.flatMap(s => s.books.map(b => b.id)), items = {}
                for (let i = 0; i < ids.length; i += 100) for (const x of (await h.a.getItems(h.a.getCurrentUserId(), { ids: ids.slice(i, i + 100).join(','), fields: 'PrimaryImageAspectRatio', enableUserData: true })).Items) items[x.Id] = x
                return { name, series, items }
            }, ({ name, series, items }) => {
                const all = Object.values(items), square = all.filter(i => !(i.PrimaryImageAspectRatio < 0.85)).length >= all.length / 2, alone = series.length < 2 && !series[0]?.name
                put(h, box, key, top(name || 'Unknown author', all.length, 'book'), ...series.flatMap(s => {
                    const cards = s.books.filter(b => items[b.id]).map(b => bookCard(h, items[b.id], b.number != null ? `Book ${b.number}` : `${items[b.id].ProductionYear ?? ''}`, square))
                    return [...alone ? [] : [el('h3', '', s.name || 'Other books')], wrap(cards)]
                }))
            })
        } catch (e) {
            if (author !== null && e?.status === 404) { without(); return look() } // no book of theirs is left
            if (box.childElementCount && lists.has(author === null ? h.key : `${h.key}:${author}`)) return // what is there is better than nothing
            const t = el('div', 'graTell', 'The authors could not be loaded.'), b = el('button', '', 'Try again')
            b.type = 'button'; b.addEventListener('click', () => { box.dataset.for = ''; look() }); t.append(b)
            put(h, box, key, t)
        }
    }

    function off(page) {
        for (const e of doc.querySelectorAll('[data-gra-off],[data-gra-alone]')) { e.removeAttribute('data-gra-off'); e.removeAttribute('data-gra-alone') }
        for (const p of page ? [page] : doc.querySelectorAll('#booksPage.graByAuthor')) { p.classList.remove('graByAuthor'); p.querySelector('.graAuthors')?.remove() }
    }
    function look() {
        timer = 0
        const h = here()
        if (!h) { if (styled) off(); return }
        if (!styled) { styled = true; const s = el('style'); s.textContent = CSS; doc.head.append(s) }
        menu(h)
        const way = wayOf(h)
        if (!way) { if (h.page.classList.contains('graByAuthor')) off(h.page); return }
        const inside = h.page.querySelector('.padded-bottom-page') ?? h.page, author = authorOf(h), key = `${h.key}:${way}:${author === null ? '' : `=${author}`}`
        h.page.classList.add('graByAuthor')
        // what would only change the list that is out of sight: the filter, the look, the pages, their number
        const bar = doc.querySelector('[aria-controls="library-view-menu"]')?.parentElement
        for (const e of bar?.querySelectorAll('[role=group] button') ?? []) e.setAttribute(e.querySelector('[data-testid=SortByAlphaIcon]') ? 'data-gra-alone' : 'data-gra-off', '')
        const number = doc.querySelector('[aria-controls="library-view-menu"]')?.nextElementSibling
        if (number && !number.querySelector('button')) number.setAttribute('data-gra-off', '')
        const letters = h.page.querySelector('.alphaPicker-fixed-right')
        if (letters) author === null ? letters.removeAttribute('data-gra-off') : letters.setAttribute('data-gra-off', '')
        let box = h.page.querySelector('.graAuthors')
        if (!box) inside.append(box = el('div', 'graAuthors graIn padded-left padded-right'))
        if (box.dataset.for !== key) { box.dataset.for = key; box.replaceChildren(); draw(h, box, key, way, author) }
    }

    /** The letters at the edge lead to an author instead of filtering the list that is out of sight. */
    function letter(e) {
        const b = e.target.closest?.('#booksPage.graByAuthor .alphaPicker-fixed-right button'), h = b && here()
        if (!h) return
        e.preventDefault(); e.stopPropagation()
        const l = b.textContent.trim(), all = [...h.page.querySelectorAll('.graAuthor')], down = wayOf(h) === 'desc', rank = x => x === '#' ? 0 : x.charCodeAt(0)
        const to = all.find(c => down ? rank(c.dataset.letter) <= rank(l) : rank(c.dataset.letter) >= rank(l)) ?? all.at(-1)
        // below the bar with the sort button, wherever a theme has put the rest of the header
        const bar = doc.querySelector('[aria-controls="library-view-menu"]')?.parentElement.getBoundingClientRect().bottom ?? 0
        if (to) win.scrollTo(0, to.getBoundingClientRect().top + win.scrollY - Math.min(bar, win.innerHeight / 3) - 12)
    }

    const soon = () => { timer ||= win.setTimeout(look, 40) }
    const watch = () => {
        new win.MutationObserver(soon).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
        win.addEventListener('hashchange', soon)
        win.addEventListener('popstate', soon)
        doc.addEventListener('click', letter, true)
        soon()
    }
    if (doc.body) watch(); else doc.addEventListener('DOMContentLoaded', watch, { once: true })
}
