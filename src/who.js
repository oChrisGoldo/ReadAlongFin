// Who is who: the people of a book, with what the chapters so far have told about them. The lists are made with the
// read-along by a language model at home (pipeline/who.js), chapter by chapter, and lie in the book.
//
// Nothing from later chapters is shown: a note counts once its chapter is over, and so do other names, which are often
// the secret themselves. Of the chapter that is being read only that somebody has appeared.

export const WHO = 'META-INF/who.json'

const even = s => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
const flat = s => even(s).toLowerCase()
let last = '', lastEven = '' // many names are looked for in the same text
/** Does this name stand in the text, as a word of its own and as a name? "Rose" is not "a rose"; "ROSE" at the beginning of a chapter is. */
export function stands(name, text) {
    if (text !== last) { last = text; lastEven = even(text) }
    const n = even(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return n.length > 1 && new RegExp(`(?<![\\p{L}\\p{N}])(?:${n}|${n.toUpperCase()})(?![\\p{L}\\p{N}])`, 'u').test(lastEven)
}
const isText = v => typeof v === 'string' && v.length > 0 && v.length < 400
const pairs = v => Array.isArray(v) ? v.filter(p => Array.isArray(p) && Number.isInteger(p[0]) && p[0] >= 0 && typeof p[1] === 'string' && p[1].length < 400) : []

/**
 * @param {string} json  the file in the book
 * @param {(chapter:string)=>number} indexOf  the chapter's place in this reader, -1 when it is not there
 * @returns {{name:string, also:[number,string][], notes:[number,string][]}[]}  empty when the file is damaged or from another version
 */
export function readWho(json, indexOf) {
    let d
    try { d = JSON.parse(json) } catch { return [] }
    if (d?.v !== 1 || !Array.isArray(d.chapters) || !Array.isArray(d.people)) return []
    const at = d.chapters.map(c => typeof c === 'string' ? indexOf(c) : -1), here = list => pairs(list).map(([c, t]) => [at[c] ?? -1, t]).filter(([c]) => c >= 0)
    return d.people.filter(p => isText(p?.name)).map(p => ({ name: p.name, also: here(p.also), notes: here(p.notes) })).filter(p => p.notes.length)
}

/**
 * What may be said about somebody at this place.
 * @param {number} chapter  the chapter that is being read
 * @param {string} before  its text up to the place
 * @returns {{name:string, also:string[], notes:[number,string][], here:boolean, first:number}|null}  null: not met yet
 */
export function known(p, chapter, before) {
    const also = p.also.filter(([c]) => c < chapter).map(([, n]) => n), notes = p.notes.filter(([c, t]) => c < chapter && t), met = p.notes.some(([c]) => c < chapter)
    const here = [p.name, ...also].some(n => stands(n, before))
    return met || here && p.notes.some(([c]) => c === chapter) ? { name: p.name, also, notes, here, first: p.notes[0][0] } : null
}

/** Whoever goes by this word: "Bennet" is several people, "Darcy's" is one. */
export function called(list, held) {
    const w = flat(held).replace(/^['"“]+|['"”.,;:!?]+$/g, '').replace(/'s$/, '')
    if (w.length < 2 || !/^\p{Lu}/u.test(held.replace(/^['"“‘]+/, ''))) return []
    return list.filter(p => [p.name, ...p.also].some(n => flat(n).split(/[\s-]+/).some(part => part.replace(/[."“”']+$/g, '') === w) && !/^(?:the|mr|mrs|miss|dr|sir|lady|lord|king|queen|of|and|von|van|de)$/.test(w)))
}

/**
 * @param {object} o
 * @param {()=>Promise<string|null>} o.load
 * @param {(chapter:string)=>number} o.indexOf
 * @param {(chapter:number)=>string} o.labelOf
 * @param {()=>{chapter:number, before:string}} o.here
 */
export function createWho({ ui, load, indexOf, labelOf, here }) {
    let people = null, asking = null, everything = false
    const ready = () => asking ??= load().then(json => { people = json ? readWho(json, indexOf) : [] }, () => { people = null; asking = null })
    const now = () => { const { chapter, before } = everything ? { chapter: Infinity, before: '' } : here(); return (people ?? []).map(p => known(p, chapter, before)).filter(Boolean) }
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e }

    /** One person: who they are, what was said last, and the rest on request. */
    function card(p, { open = false } = {}) {
        const box = el('div', 'person'), name = el('b', '', p.name)
        box.append(name)
        if (p.also.length) box.append(el('small', '', ` also ${p.also.join(', ')}`))
        if (!p.notes.length) { box.append(el('p', '', 'Has just appeared in this chapter.')); return box }
        box.append(el('p', '', p.notes[0][1]))
        const rest = p.notes.slice(1), last = rest.pop()
        if (last) { const l = el('p', 'last'); l.append(el('small', '', `${labelOf(last[0]) || 'Later'}: `), last[1]); box.append(l) }
        if (rest.length) {
            const d = el('details'), ol = el('ul')
            d.open = open
            d.append(el('summary', '', `${rest.length} more in between`))
            ol.append(...rest.map(([c, t]) => { const li = el('li'); li.append(el('small', '', `${labelOf(c)}: `), t); return li }))
            d.append(ol)
            last ? box.insertBefore(d, box.lastChild) : box.append(d)
        }
        return box
    }
    async function show() {
        await ready()
        const all = now(), order = (a, b) => b.notes.length - a.notes.length || a.name.localeCompare(b.name), find = flat(ui.whoFind.value)
        const list = find ? all.filter(p => flat([p.name, ...p.also].join(' ')).includes(find)) : all
        const groups = everything || find ? [['', list.sort(order)]] : [['In this chapter', list.filter(p => p.here).sort(order)], ['Before', list.filter(p => !p.here).sort(order)]]
        ui.whoList.replaceChildren(...groups.filter(([, l]) => l.length).flatMap(([title, l]) => [...title ? [el('h3', '', title)] : [], ...l.map(p => card(p))]))
        if (!list.length) ui.whoList.append(el('p', 'hint', people === null ? 'The list could not be loaded.' : find ? 'Nobody by this name so far.' : 'Nobody has been introduced yet.'))
        ui.whoFind.hidden = all.length < 8 && !find
        ui.whoAll.textContent = everything ? 'Only up to my place' : 'Show the whole book (gives away the story)'
        ui.whoAll.hidden = !people?.length
    }
    ui.whoAll.addEventListener('click', e => { e.stopPropagation(); everything = !everything; show(); ui.whoList.parentElement.scrollTop = 0 })
    ui.whoFind.addEventListener('input', show)
    return {
        show, ready,
        /** For the menu of a held word. */
        async of(held) { await ready(); return called((people ?? []).map(p => { const h = here(); return known(p, h.chapter, h.before) }).filter(Boolean), held).slice(0, 3).map(p => card(p)) },
    }
}
