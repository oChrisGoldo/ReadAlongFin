// Bookmarks, highlights and notes as the reader sees them: the menu for a held sentence, the colors on the
// page, the list in the side panel. What they are and how they reach the server is in marks.js.

import { textOf, placesOf, rangeOf, sentencesOf, sentenceAt, wordAt, boxesOf, findQuote, findAll, fold, plain } from './text.js'
import { watchHolding } from './holding.js'
import { findPlace } from './restore.js'
import { icon } from './ui.js'
import { MARKERS, COLORS, NOTE_LIMIT, QUOTE_LIMIT } from './marks.js'
import { Overlayer } from '../vendor/foliate-js/overlayer.js'

const PICKED = 'gra-picked', WORD = 'gra-word'
const SVG = 'http://www.w3.org/2000/svg'

/** A highlight; with a note it gets a dot at its end. */
const drawMark = (rects, { color, note }) => {
    const g = Overlayer.highlight(rects, { color })
    const last = [...rects].at(-1)
    if (!note || !last) return g
    const all = document.createElementNS(SVG, 'g'), dot = document.createElementNS(SVG, 'circle')
    for (const [k, v] of Object.entries({ cx: last.right + 1, cy: last.top + 3, r: 4.5, fill: color })) dot.setAttribute(k, v)
    all.append(g, dot)
    return all
}

/**
 * @param {object} o
 * @param {import('./marks.js').MarkBook} o.marks
 * @param {((word:string)=>Promise<object[]>)|null} o.define
 * @param {((word:string)=>Promise<Element[]>)|null} o.who  the people who go by this word
 * @param {(()=>string|null)|null} o.exportUrl
 * @param {boolean} o.textless  an audiobook: places are times
 * @param {object} o.reader  what notes need from the reader: goToText, goToTime, playEntry, offer, say, closePanels, here, label
 */
export function createNotes({ ui, view, book, renderer, timeline, engine, marks, search, prefs, savePrefs, define, who = null, exportUrl, textless, reader }) {
    /** The page on the screen; nothing while the next chapter is still arriving. */
    const shown = () => { const now = renderer.getContents()[0]; return now?.overlayer ? now : null }

    // ---------- places ----------
    const idSets = new Map()
    const narratedIds = index => {
        if (!idSets.has(index)) {
            const [a, b] = timeline.sectionRanges.get(index) ?? [0, -1], ids = new Set()
            for (let i = a; i <= b; i++) { const e = timeline.entries[i]; if (e.fragment && !e.audioOnly && !e.fragment.startsWith(':~:')) ids.add(e.fragment) }
            idSets.set(index, ids)
        }
        return idSets.get(index)
    }
    const sentences = (doc, index) => sentencesOf(doc, narratedIds(index))
    /** The spoken sentence at this place of a page, or the next one. */
    function entryAt(index, doc, place) {
        const list = sentences(doc, index), range = timeline.sectionRanges.get(index)
        if (range && narratedIds(index).size) {
            for (let i = sentenceAt(list, place); i < list.length; i++) {
                const e = list[i].id && timeline.findText(book.sections[index].id, list[i].id)
                if (e != null && e !== '') return e
            }
        } else if (range) for (let i = range[0]; i <= range[1]; i++) {
            const p = !timeline.entries[i].audioOnly && placesOf(doc, reader.resolveFragment(doc, timeline.entries[i].fragment))
            if (p && p.end > place) return i
        }
        return timeline.firstFromSection(index + 1)
    }
    const sizes = book.sections.map(s => s.linear !== 'no' && s.size > 0 ? s.size : 0), total = sizes.reduce((a, b) => a + b, 0) || 1
    const fractionAt = (index, inside) => (sizes.slice(0, index).reduce((a, b) => a + b, 0) + sizes[index] * inside) / total
    const spoken = i => { const e = timeline.entries[i]; return e && { seconds: timeline.toGlobal(e.track, e.begin), narration: { track: timeline.tracks[e.track].path, time: e.begin, entry: `${e.textPath}#${e.fragment}` } } }

    /** Everything a mark remembers about these words. */
    function describe({ index, doc, start, end }) {
        const t = textOf(doc), range = rangeOf(doc, start, end), i = engine ? entryAt(index, doc, start) : null
        return {
            text: plain(t.raw.slice(start, end)).slice(0, QUOTE_LIMIT), chapter: reader.label(index, range),
            spot: { fraction: fractionAt(index, start / Math.max(1, t.raw.length)), cfi: view.getCFI(index, range), ...i != null && timeline.entries[i].section === index ? spoken(i) : {} },
        }
    }
    const sectionOf = m => { try { return m.spot.cfi ? view.resolveNavigation(m.spot.cfi)?.index ?? -1 : -1 } catch { return -1 } }
    const says = (t, p, words) => { const a = fold(t.raw.slice(p.start, p.end)).flat.trim(), b = fold(words).flat.trim(); return a === b || words.length >= QUOTE_LIMIT - 1 && a.startsWith(b) }
    /** Where a mark is on this page. The words decide: a new edition of the book moves everything else. */
    function placeOf(m, doc) {
        const t = textOf(doc)
        let p = null
        try { p = placesOf(doc, view.resolveNavigation(m.spot.cfi).anchor(doc)) } catch { }
        if (p && (!m.text || says(t, p, m.text))) return p
        return m.text ? findQuote(t, m.text, p?.start ?? 0) : p
    }

    // ---------- on the page ----------
    const placed = new Map() // mark -> { doc, start, end }
    let drawn = []
    function paint() {
        const now = shown()
        if (textless || !now) return
        for (const [o, id] of drawn) o.remove(id)
        drawn = []
        for (const m of marks.list) {
            if (m.kind !== 'highlight' || sectionOf(m) !== now.index && placed.get(m.id)?.index !== now.index) continue
            const p = placeOf(m, now.doc)
            if (!p) continue
            placed.set(m.id, { doc: now.doc, index: now.index, ...p })
            const range = rangeOf(now.doc, p.start, p.end)
            now.overlayer.add(m.id, { getClientRects: () => boxesOf(range) }, drawMark, { color: MARKERS[m.color], note: !!m.note })
            drawn.push([now.overlayer, m.id])
        }
        showPicked() // on top
    }
    const markAt = (doc, place) => marks.list.findLast(m => { const p = placed.get(m.id); return m.kind === 'highlight' && p?.doc === doc && p.start <= place && place < p.end })

    // ---------- the menu for held words ----------
    let picked = null // { index, doc, overlayer, start, end, word, mark }
    const isOpen = () => !ui.sheet.hidden
    function showPicked() {
        if (!picked || shown()?.doc !== picked.doc) return
        const { overlayer, doc } = picked, range = rangeOf(doc, picked.start, picked.end)
        overlayer.remove(PICKED); overlayer.remove(WORD)
        if (range && !picked.mark) overlayer.add(PICKED, { getClientRects: () => boxesOf(range) }, Overlayer.highlight, { color: '#9a8f78' })
        const word = picked.word && rangeOf(doc, picked.word.start, picked.word.end)
        if (word) overlayer.add(WORD, word, Overlayer.underline, { color: '#dab765', width: 3 })
    }
    function closeSheet() {
        if (!isOpen()) return
        ui.sheet.hidden = true
        picked?.overlayer.remove(PICKED); picked?.overlayer.remove(WORD)
        picked?.doc.getSelection?.()?.removeAllRanges()
        picked = null
    }
    const act = name => ui.sheet.querySelector(`[data-do=${name}]`)
    function fillSheet() {
        const { doc, start, end, mark, index } = picked, list = sentences(doc, index)
        ui.sheet.querySelector('.quote p').textContent = plain(textOf(doc).raw.slice(start, end))
        for (const b of ui.sheet.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(mark?.color === b.dataset.color))
        act('remove').hidden = !mark
        const note = ui.sheet.querySelector('.own-note')
        note.hidden = !mark?.note
        note.textContent = mark?.note ?? ''
        act('note').querySelector('span').textContent = mark?.note ? 'Edit note' : 'Note'
        act('less').disabled = !list.some(s => s.end < end && s.end > start)
        act('more').disabled = !list.some(s => s.end > end)
    }
    function open(pick) {
        const now = shown()
        if (now?.doc !== pick.doc) return
        closeSheet()
        reader.closePanels()
        picked = { ...pick, overlayer: now.overlayer }
        if (picked.mark) Object.assign(picked, { start: placed.get(picked.mark.id).start, end: placed.get(picked.mark.id).end })
        ui.sheet.hidden = false
        fillSheet()
        showPicked()
        explain(picked.word?.word)
        position()
    }
    /** Beside the words on a big screen, at the edge of a phone; never on top of them. */
    function position() {
        const frame = picked.doc.defaultView.frameElement.getBoundingClientRect(), root = ui.root.getBoundingClientRect()
        const boxes = boxesOf(rangeOf(picked.doc, picked.start, picked.end)).filter(b => b.left + frame.left < root.right && b.right + frame.left > root.left)
        const top = Math.min(...boxes.map(b => b.top)) + frame.top - root.top, bottom = Math.max(...boxes.map(b => b.bottom)) + frame.top - root.top
        const s = ui.sheet.getBoundingClientRect(), x = (boxes[0]?.left ?? 0) + frame.left - root.left
        ui.sheet.dataset.at = bottom > root.height - s.height - 8 && top > s.height ? 'top' : 'bottom'
        ui.sheet.style.left = `${Math.max(8, Math.min(x, root.width - s.width - 8))}px`
        ui.sheet.style.top = `${bottom + 10 + s.height < root.height ? bottom + 10 : top - 10 - s.height > 0 ? top - 10 - s.height : 8}px`
    }
    const meanings = new Map()
    async function explain(word) {
        const box = ui.sheet.querySelector('.meaning')
        box.hidden = !define && !who || !word
        if (box.hidden) return
        const mine = picked, people = who ? who(word).catch(() => []) : []
        box.textContent = '…'
        if (define && !meanings.has(word)) meanings.set(word, await define(word).catch(() => null))
        const found = define ? meanings.get(word) : [], cards = await people
        if (found === null) meanings.delete(word)
        if (picked !== mine) return
        if (cards.length && !found?.length) { box.replaceChildren(...cards); return position() } // a name need not be in the dictionary
        if (!define) { box.hidden = true; return position() }
        if (!found?.length) box.textContent = found ? `“${word}” is not in the dictionary.` : 'The dictionary does not answer.'
        else box.replaceChildren(...cards, ...found.flatMap(f => [Object.assign(document.createElement('b'), { textContent: f.word }), ...f.senses.map(s => {
            const d = document.createElement('div'), kind = document.createElement('i'), ol = document.createElement('ol')
            kind.textContent = s.kind
            ol.append(...s.meanings.map(m => Object.assign(document.createElement('li'), { textContent: m })))
            d.append(kind, ol)
            return d
        })]))
        position()
    }
    function hold(doc, index, x, y) {
        const word = wordAt(doc, x, y)
        if (!word) return
        const list = sentences(doc, index), s = list[sentenceAt(list, word.start)]
        const mark = markAt(doc, word.start)
        open({ doc, index, word, mark, start: Math.min(s.start, word.start), end: Math.max(s.end, word.end) })
    }
    function selected(doc, index, range) {
        const p = placesOf(doc, range)
        if (!p) return
        const words = plain(textOf(doc).raw.slice(p.start, p.end))
        open({ doc, index, ...p, word: /^[^\s]+$/.test(words) ? { ...p, word: words } : null })
    }
    function resize(by) {
        const list = sentences(picked.doc, picked.index)
        const to = by > 0 ? list.find(s => s.end > picked.end) : list.findLast(s => s.end < picked.end && s.end > picked.start)
        if (!to) return
        picked.end = to.end
        if (picked.mark) { marks.edit(picked.mark.id, describe(picked)); picked.mark = marks.get(picked.mark.id) }
        fillSheet()
        showPicked()
        position()
    }
    function highlight(color, pick = picked) {
        prefs.marker = color
        savePrefs()
        if (pick.mark) marks.edit(pick.mark.id, { color })
        else marks.add({ kind: 'highlight', color, note: '', ...describe(pick) })
    }
    ui.sheet.addEventListener('click', e => {
        const b = e.target.closest('button')
        if (!b || !picked) return
        e.stopPropagation()
        const p = picked
        if (b.dataset.color) { highlight(b.dataset.color); closeSheet(); return }
        switch (b.dataset.do) {
            case 'more': return resize(1)
            case 'less': return resize(-1)
            case 'remove': closeSheet(); return remove(p.mark.id)
            case 'play': { const i = entryAt(p.index, p.doc, p.start); closeSheet(); if (i != null) reader.playEntry(i); return }
            case 'bookmark': { const d = describe(p); closeSheet(); marks.add({ kind: 'bookmark', note: '', ...d }); return reader.say('Bookmark added') }
            case 'copy': { const text = plain(textOf(p.doc).raw.slice(p.start, p.end)); closeSheet(); return copy(text) }
            case 'note': {
                const d = p.mark ? null : describe(p)
                closeSheet()
                return write(p.mark?.note ?? '', (d ?? p.mark).text, note => p.mark ? marks.edit(p.mark.id, { note }) : marks.add({ kind: 'highlight', color: prefs.marker, note, ...d }))
            }
        }
    })
    async function copy(text) {
        try { await navigator.clipboard.writeText(text) } catch {
            // plain http pages have no clipboard: the old way
            const t = document.createElement('textarea')
            t.value = text
            t.style.cssText = 'position:fixed;top:0;opacity:0'
            ui.root.append(t)
            t.select()
            const ok = document.execCommand('copy')
            t.remove()
            if (!ok) return reader.say('This browser does not allow copying')
        }
        reader.say('Copied')
    }

    // ---------- writing a note ----------
    const area = ui.noteEditor.querySelector('textarea')
    area.maxLength = NOTE_LIMIT
    let save = null
    function write(note, quote, done) {
        ui.noteEditor.querySelector('.quote').textContent = quote
        area.value = note
        save = done
        ui.noteEditor.hidden = false
        area.focus()
    }
    const closeEditor = () => { ui.noteEditor.hidden = true; save = null; area.blur() }
    ui.noteEditor.addEventListener('submit', e => { e.preventDefault(); const s = save, v = area.value.trim(); closeEditor(); s?.(v) })
    ui.noteEditor.querySelector('[data-do=cancel]').addEventListener('click', closeEditor)
    area.addEventListener('keydown', e => {
        e.stopPropagation()
        if (e.key === 'Escape') { e.preventDefault(); closeEditor() }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ui.noteEditor.requestSubmit()
    })

    // ---------- the bookmark button ----------
    /** The bookmark of the page that is shown, or of the last seconds. */
    function bookmarkHere() {
        const here = reader.here()
        if (here.listening) return marks.list.find(m => m.kind === 'bookmark' && m.spot.seconds != null && Math.abs(m.spot.seconds - here.seconds) < 5)
        const now = shown(), page = now && placesOf(now.doc, here.range)
        return now && marks.list.find(m => {
            if (m.kind !== 'bookmark' || sectionOf(m) !== now.index) return false
            if (!m.text) return m.spot.cfi === here.cfi // a page with nothing but a picture
            const p = placeOf(m, now.doc)
            return p && page && p.start >= page.start && p.start < page.end
        })
    }
    function refresh() {
        const on = !!bookmarkHere()
        for (const b of ui.all('[data-act=bookmark]')) b.setAttribute('aria-pressed', String(on))
        ui.ribbon.hidden = !on
    }
    function bookmark() {
        const had = bookmarkHere()
        if (had) return remove(had.id)
        const here = reader.here(), now = shown()
        let d
        if (textless) d = { text: '', chapter: here.chapter, spot: { fraction: here.seconds / (timeline.duration || 1), ...here.spot } }
        else {
            // the sentence that is being read, or the first one of the page
            const list = now ? sentences(now.doc, now.index) : [], page = now && placesOf(now.doc, here.range), current = here.element && placesOf(now.doc, here.element)
            const at = current ?? (page && list.find(s => s.start >= page.start && s.start < page.end)) ?? page
            if (at) d = { ...describe({ ...now, ...at }) }
            else if (!here.listening && here.cfi) d = { text: '', chapter: now ? reader.label(now.index, here.range) : '', spot: { fraction: here.fraction, cfi: here.cfi } }
            else if (here.spot) d = { text: '', chapter: here.chapter, spot: { fraction: fractionAt(here.section, 0), ...here.spot } }
            else return
            if (here.listening && here.spot) Object.assign(d.spot, here.spot) // to the second
        }
        const id = marks.add({ kind: 'bookmark', note: '', ...d })
        reader.offer('Bookmark added · Add a note', () => write('', d.text || `${d.chapter} · ${reader.clock(d.spot.seconds ?? 0)}`, note => marks.edit(id, { note })), 6)
    }
    function remove(id) {
        const m = marks.remove(id)
        if (m) reader.offer(`${m.kind === 'bookmark' ? 'Bookmark' : 'Highlight'} removed · Undo`, () => marks.restore(m), 8)
    }

    // ---------- the list ----------
    function list() {
        const all = marks.list
        ui.marksList.replaceChildren(...all.map(m => {
            const li = document.createElement('li'), go = document.createElement('button'), tools = document.createElement('div')
            go.className = 'go'
            go.dataset.mark = m.id
            if (m.kind === 'highlight') go.style.setProperty('--c', MARKERS[m.color])
            const line = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; e.textContent = text; go.append(e) }
            if (m.text) line('span', 'words', m.text)
            if (m.note) line('span', 'note', m.note)
            line('small', '', [m.kind === 'bookmark' ? 'Bookmark' : '', m.chapter, m.spot.seconds != null ? reader.clock(m.spot.seconds) : `${Math.round(m.spot.fraction * 100)}%`].filter(Boolean).join(' · '))
            tools.className = 'tools'
            for (const [what, label, i] of [['edit', m.note ? 'Edit the note' : 'Add a note', 'note'], ['delete', 'Delete', 'trash']]) {
                const b = document.createElement('button')
                b.dataset[what] = m.id
                b.title = label
                b.setAttribute('aria-label', label)
                b.innerHTML = icon(i)
                tools.append(b)
            }
            li.append(go, tools)
            return li
        }))
        const how = textless ? 'The ribbon marks the second you hear.' : 'Hold a finger on a sentence to highlight it or write a note. With a mouse, select the words. The ribbon at the top marks the page.'
        ui.marksHint.textContent = !all.length ? how : marks.waiting ? `${marks.waiting} ${marks.waiting === 1 ? 'change has' : 'changes have'} not reached the server yet. They are kept on this device.` : ''
        ui.marksHint.hidden = !ui.marksHint.textContent
        ui.exportBtn.hidden = !all.length || !exportUrl
    }
    ui.marksList.addEventListener('click', e => {
        const b = e.target.closest('button')
        if (!b) return
        const id = b.dataset.mark ?? b.dataset.edit ?? b.dataset.delete, m = marks.get(id)
        if (!m) return
        if (b.dataset.delete) remove(id)
        else if (b.dataset.edit) { reader.closePanels(); write(m.note, m.text || `${m.chapter} · ${reader.clock(m.spot.seconds ?? 0)}`, note => marks.edit(id, { note })) }
        else { reader.closePanels(); goTo(m) }
    })
    async function goTo(m) {
        const heard = engine && m.spot.narration && findPlace(timeline, m.spot.narration)
        if (textless || !m.spot.cfi) {
            if (heard) return reader.goToTime(heard)
            return view.goToFraction(m.spot.fraction)
        }
        let index = sectionOf(m)
        if (!m.text) return view.goTo(m.spot.cfi)
        {
            const t = index >= 0 && await search.sectionText(index)
            if (!t || !findAll(t, m.text, 1).length) {
                const other = await search.locate(m.text, Math.max(0, index))
                if (other >= 0) index = other
                else { reader.say('These words are no longer in the book. This is about where they were.'); return view.goToFraction(m.spot.fraction) }
            }
        }
        // a bookmark set while listening knows the second; a highlight means its words
        const at = await reader.goToText(index, doc => placeOf(m, doc), m.kind === 'bookmark' ? heard : null)
        if (at && m.kind === 'highlight') { placed.set(m.id, at); paint() }
    }
    async function save_() {
        await marks.sync()
        if (marks.waiting) return reader.say('Not everything has reached the server yet. Try again later.')
        const url = exportUrl(), name = `${plain(ui.title.textContent).replace(/[\\/:*?"<>|]/g, '')} - notes.txt`
        if (globalThis.NativeShell?.downloadFile) return NativeShell.downloadFile({ url, title: name, filename: name })
        const a = Object.assign(document.createElement('a'), { href: url, download: name })
        ui.root.append(a)
        a.click()
        a.remove()
    }

    const onChange = () => { list(); paint(); refresh() }
    marks.addEventListener('change', onChange)
    view.addEventListener('create-overlay', () => setTimeout(paint)) // the page is not in place yet
    list()

    return {
        attach(doc, index) {
            if (textless) return
            watchHolding(doc, { onHold: (x, y) => hold(doc, index, x, y), onSelect: r => selected(doc, index, r), isOpen, onOutside: closeSheet })
        },
        bookmark, refresh, paint, list, export: save_, entryAt,
        /** For the keyboard: marks the sentence that is being read. */
        highlightCurrent() {
            const now = shown(), el = reader.here().element, p = el && placesOf(now.doc, el)
            if (!p) return
            const had = markAt(now.doc, p.start)
            if (had) remove(had.id); else highlight(COLORS.includes(prefs.marker) ? prefs.marker : COLORS[0], { ...now, ...p })
        },
        /** Something of ours is open: put it away. */
        dismiss() {
            if (!ui.noteEditor.hidden) { closeEditor(); return true }
            if (isOpen()) { closeSheet(); return true }
            return false
        },
        moved() { if (picked && shown()?.doc !== picked.doc) closeSheet(); refresh() },
        closeSheet,
        destroy() { marks.removeEventListener('change', onChange) },
    }
}
