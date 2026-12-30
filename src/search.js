// Search in the whole book. Chapters are read one after the other and results appear as they are found.
// A result is remembered as "the third hit in chapter 12": it is looked up again on the page once that is shown.

import { readText, textOf, findAll, around, rangeOf, boxesOf } from './text.js'
import { Overlayer } from '../vendor/foliate-js/overlayer.js'

const MOST = 300 // results on the screen
const SHOWN = 'gra-found'

/**
 * @param {object} o
 * @param {object} o.ui  from buildChrome
 * @param {object} o.book
 * @param {{label:string, section:number, fragment:string}[]} o.contents  the table of contents
 * @param {(index:number)=>string} o.labelOf  chapter name of a section
 * @param {(index:number, place:(doc:Document)=>{start:number,end:number}|null)=>Promise<{doc:Document,index:number,start:number,end:number}|null>} o.goToText
 *        shows that place and takes the narration there
 * @param {()=>void} o.close  puts the panel away
 */
export function createSearch({ ui, book, renderer, contents, labelOf, goToText, close }) {
    const texts = new Map() // section -> promise of its text
    let run = 0, timer = 0, shown = null, last = ''

    const sectionText = index => {
        if (!texts.has(index)) texts.set(index, Promise.resolve(book.sections[index].createDocument?.()).then(doc => {
            if (!doc) return null
            const { raw, flat, at, nodes } = readText(doc)
            // several chapters can share a file: remember where each begins
            const heads = contents.filter(c => c.section === index && c.label && c.fragment).map(c => {
                const el = doc.getElementById(c.fragment) ?? doc.getElementsByName?.(c.fragment)[0]
                const first = el && nodes.find(n => el.contains(n.node) || el.compareDocumentPosition(n.node) & Node.DOCUMENT_POSITION_FOLLOWING)
                return { at: first ? first.start : Infinity, label: c.label }
            }).filter(h => h.at < Infinity)
            return { raw, flat, at, heads }
        }).catch(() => { texts.delete(index); return null }))
        return texts.get(index)
    }
    /** First section, from this one outwards, that contains these words. */
    async function locate(words, near = 0) {
        const order = book.sections.map((_, i) => i).sort((a, b) => Math.abs(a - near) - Math.abs(b - near))
        for (const i of order) { const t = await sectionText(i); if (t && findAll(t, words, 1).length) return i }
        return -1
    }

    async function search(query) {
        const id = ++run
        last = query
        ui.results.replaceChildren()
        clearShown()
        if (!query.trim()) { ui.found.textContent = ''; return }
        ui.found.textContent = 'Searching…'
        let count = 0, more = 0, unread = 0
        for (let index = 0; index < book.sections.length; index++) {
            const t = await sectionText(index)
            if (id !== run) return
            if (!t) { unread++; continue }
            const hits = findAll(t, query)
            if (!hits.length) continue
            const room = Math.max(0, MOST - count)
            count += hits.length
            more += Math.max(0, hits.length - room)
            if (!room) continue
            let under = null
            const rows = hits.slice(0, room).flatMap((hit, n) => {
                const label = t.heads.findLast(h => h.at <= hit.start)?.label ?? (t.heads.length ? labelOf(index - 1) : labelOf(index)) ?? ''
                const h = label === under ? [] : [Object.assign(document.createElement('h3'), { textContent: label || `Section ${index + 1}` })]
                under = label
                const b = document.createElement('button'), m = document.createElement('mark'), { before, hit: words, after } = around(t.raw, hit)
                m.textContent = words
                b.append(before, m, after)
                b.dataset.at = `${index}/${n}`
                return [...h, b]
            })
            ui.results.append(...rows)
            ui.found.textContent = `${count} found so far…`
        }
        ui.found.textContent = (count ? `${count} ${count === 1 ? 'place' : 'places'}` : 'Not found in this book')
            + (more ? `. The first ${MOST} are shown.` : '') + (unread ? ` ${unread} ${unread === 1 ? 'chapter' : 'chapters'} could not be read.` : '')
    }

    function clearShown() {
        shown?.overlayer.remove(SHOWN)
        shown = null
    }
    async function show(index, n) {
        clearShown()
        const at = await goToText(index, doc => { const all = findAll(textOf(doc), last); return all[Math.min(n, all.length - 1)] ?? null })
        const now = renderer.getContents()[0]
        if (!at || now?.doc !== at.doc || !now.overlayer) return
        const range = rangeOf(at.doc, at.start, at.end)
        now.overlayer.add(SHOWN, { getClientRects: () => boxesOf(range) }, Overlayer.outline, { color: '#dab765', width: 3 })
        const mine = shown = now
        setTimeout(() => { if (shown === mine) clearShown() }, 8000)
    }

    ui.searchForm.addEventListener('submit', e => { e.preventDefault(); clearTimeout(timer); search(field.value); field.blur() }) // the keyboard makes room for the results
    const field = ui.searchForm.querySelector('input')
    field.addEventListener('input', () => {
        clearTimeout(timer)
        const q = field.value
        if (q.trim().length > 2 || !q) timer = setTimeout(() => search(q), 400)
    })
    ui.results.addEventListener('click', e => {
        const at = e.target.closest('button')?.dataset.at
        if (!at) return
        close()
        const [index, n] = at.split('/').map(Number)
        show(index, n)
    })
    return { sectionText, locate, focus: () => { field.focus(); field.select() }, destroy: () => { run++; clearTimeout(timer) } }
}
