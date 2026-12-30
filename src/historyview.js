// The panel "Reading history": time per day and per week, the goal of a year, and the finished books.

import { overview, pace, firstDayOf, dayOf, dateOf, addDays } from './history.js'
import { inWords } from './listening.js'
import { icon } from './ui.js'

const h = (tag, props = {}, ...children) => {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) if (k === 'data') Object.assign(e.dataset, v); else if (k.startsWith('aria-') || k === 'role' || k === 'for') e.setAttribute(k, v); else e[k] = v
    e.append(...children.filter(c => c != null && c !== false))
    return e
}
const time = s => s < 30 ? '0 min' : s < 90 ? '1 min' : inWords(s)
const short = s => s < 30 ? '' : s < 3570 ? `${Math.max(1, Math.round(s / 60))}m` : `${(s / 3600).toFixed(s < 36000 ? 1 : 0).replace(/\.0$/, '')}h`

/**
 * Columns with one measure. The largest and the current one carry their number; every other shows it when it is
 * touched, focused or pointed at.
 * @param {{name:string, long:string, seconds:number, now?:boolean, future?:boolean, more?:string}[]} rows
 */
function columns(rows, label) {
    const most = Math.max(...rows.map(r => r.seconds)), top = rows.findIndex(r => r.seconds === most && most >= 30)
    const line = h('p', { className: 'says' }), usual = rows.find(r => r.now) ?? rows.at(-1)
    const say = r => { line.textContent = `${r.long}: ${time(r.seconds)}${r.more ? ` (${r.more})` : ''}` }
    const chart = h('div', { className: 'columns', role: 'group', 'aria-label': label }, ...rows.map((r, i) => {
        const b = h('button', { type: 'button', className: `column${r.now ? ' now' : ''}`, disabled: !!r.future, 'aria-label': `${r.long}: ${time(r.seconds)}` },
            h('b', { textContent: i === top || r.now ? short(r.seconds) : '' }), h('i', { className: r.seconds >= 30 ? '' : 'none' }), h('span', { textContent: r.name }))
        b.style.setProperty('--h', most ? r.seconds / most : 0)
        for (const on of ['pointerenter', 'focus', 'click']) b.addEventListener(on, () => say(r))
        for (const on of ['pointerleave', 'blur']) b.addEventListener(on, () => say(usual))
        return b
    }))
    say(usual)
    return [chart, line]
}

/**
 * @param {object} o
 * @param {HTMLElement} o.panel
 * @param {{load():Promise<object>, unfinish(id:string):Promise<void>, set(body:object):Promise<object>, clear():Promise<void>}} o.remote
 * @param {import('./history.js').TimeKeeper} o.keeper
 * @param {string} o.item  the open book
 * @param {()=>void} o.back  to the settings
 * @param {()=>void} o.onFinished  the button was pressed
 * @param {(off:boolean)=>void} o.onOff
 */
export function createHistoryView({ panel, remote, keeper, item, back, onFinished, onOff }) {
    const lang = navigator.language, first = firstDayOf(lang), id = item.replaceAll('-', '')
    const written = (day, o) => dateOf(day).toLocaleDateString(lang, o)
    let data = null, year = null, busy = false

    /** One change at a time; what the server says afterwards is what is shown. */
    async function change(run) {
        if (busy) return
        busy = true
        try { await run(); data = await remote.load() } catch { say('The server does not answer. Nothing was changed.') } finally { busy = false }
        if (data) draw()
    }
    const say = text => { const p = panel.querySelector('.problem'); if (p) { p.textContent = text; p.hidden = !text } }

    function draw() {
        const today = dayOf(), thisYear = +today.slice(0, 4), top = panel.scrollTop
        year ??= thisYear
        const { week, weeks } = overview(data.days, today, { first })
        const day = r => ({ name: written(r.day, { weekday: 'narrow' }), long: written(r.day, { weekday: 'long' }), seconds: r.seconds, now: r.day === today, future: r.future, more: r.listen >= 30 && r.read >= 30 ? `${time(r.listen)} listening, ${time(r.read)} reading` : '' })
        const done = data.finished.filter(f => f.on?.startsWith(`${year}-`)), goal = data.goals?.[year] ?? null, how = pace(goal, done.length, year, today)
        const sum = weeks.at(-1).seconds, before = weeks.at(-2).seconds
        const mine = data.finished.find(f => f.item === id && f.on > addDays(today, -90)) // as the server sees it: later it is another reading
        const goalBox = h('input', { type: 'number', min: 1, max: 9999, inputMode: 'numeric', value: goal ?? '', placeholder: '–', name: 'goal', 'aria-label': `Books you want to finish in ${year}` })
        goalBox.addEventListener('change', () => {
            const n = goalBox.value.trim() === '' ? null : Math.round(+goalBox.value)
            if (n !== null && !(n >= 1 && n <= 9999)) { goalBox.value = goal ?? ''; return }
            change(() => remote.set({ goals: { [year]: n } }))
        })
        const go = (by, name, sign) => { const b = h('button', { type: 'button', 'aria-label': name, title: name, innerHTML: icon(sign), disabled: year + by > thisYear + 1 || year + by < 2000 }); b.addEventListener('click', () => { year += by; draw() }); return b }
        const bar = h('div', { className: 'goal-bar', hidden: !goal }, h('i'))
        bar.style.setProperty('--w', goal ? Math.min(1, done.length / goal) : 0)
        const next = today.slice(5, 7) === '12' && year === thisYear && !data.goals?.[thisYear + 1] ? h('button', { type: 'button', className: 'wide', textContent: `Set a goal for ${thisYear + 1}` }) : null
        next?.addEventListener('click', () => { year = thisYear + 1; draw(); panel.querySelector('[name=goal]').focus() })
        const finishBtn = data.off || mine || year !== thisYear ? null : h('button', { type: 'button', className: 'wide', data: { do: 'finish' }, textContent: 'I have finished this book' })
        finishBtn?.addEventListener('click', () => change(async () => { if (!await keeper.finish(false)) throw new Error('not saved'); onFinished() }))
        const rows = done.map(f => {
            const x = h('button', { type: 'button', title: 'Take it off the list', 'aria-label': `Take ${f.title || 'this book'} off the list`, innerHTML: icon('trash') })
            x.addEventListener('click', () => change(() => remote.unfinish(f.id)))
            return h('li', {}, h('div', {}, h('span', { textContent: f.title || 'A book' }), h('small', { textContent: [f.author, written(f.on, { month: 'long', day: 'numeric' })].filter(Boolean).join(' · ') })), x)
        })
        const recent = data.books.filter(b => b.listen + b.read >= 60).slice(0, 8)
        const keep = h('input', { type: 'checkbox', checked: !data.off, name: 'keepHistory' })
        keep.addEventListener('change', () => { const off = !keep.checked; change(async () => { await remote.set({ off }); keeper.off = off; onOff(off) }) })
        const wipe = h('button', { type: 'button', className: 'wide', textContent: 'Delete my history', hidden: !Object.keys(data.days).length && !data.finished.length })
        wipe.addEventListener('click', () => {
            if (!wipe.dataset.sure) { wipe.dataset.sure = '1'; wipe.textContent = 'Really delete all times and finished books?'; setTimeout(() => { delete wipe.dataset.sure; wipe.textContent = 'Delete my history' }, 6000); return }
            change(async () => { keeper.forget(); await remote.clear() })
        })
        panel.replaceChildren(...[head(), h('p', { className: 'problem error', hidden: true }),
            data.off && h('p', { className: 'hint', textContent: 'The history is switched off. Nothing is recorded.' }),
            h('h2', { textContent: 'This week' }),
            h('p', { className: 'hero', textContent: time(sum) }),
            h('p', { className: 'hint', textContent: `Last week: ${time(before)}` }),
            ...columns(week.map(day), 'Time per day this week'),
            h('h2', { textContent: 'Hours per week' }),
            ...columns(weeks.map((w, i) => ({ name: i % 4 === 3 ? written(w.day, { month: 'numeric', day: 'numeric' }) : '', long: `Week of ${written(w.day, { month: 'long', day: 'numeric' })}`, seconds: w.seconds, now: i === weeks.length - 1 })), 'Time per week, the last 12 weeks'),
            h('div', { className: 'year' }, go(-1, 'The year before', 'left'), h('h2', { textContent: `Books in ${year}` }), go(1, 'The next year', 'right')),
            h('div', { className: 'goal' }, h('p', { className: 'hero', textContent: String(done.length) }), h('label', {}, 'of a goal of ', goalBox)),
            bar, how && h('p', { className: 'hint', textContent: how.text }), next,
            rows.length ? h('ul', { className: 'finished' }, ...rows) : h('p', { className: 'hint', textContent: year > thisYear ? '' : 'No finished books yet. A book is added by itself when it ends.' }), finishBtn,
            recent.length && h('h2', { textContent: 'Time per book' }),
            recent.length && h('ul', { className: 'finished' }, ...recent.map(b => h('li', {}, h('div', {}, h('span', { textContent: b.title || 'A book' }), h('small', { textContent: b.author })), h('small', { textContent: time(b.listen + b.read) })))),
            h('h2', { textContent: 'Privacy' }),
            h('p', { className: 'hint', textContent: 'Only you can see this in Jellyfin. It is stored on your own server.' }),
            h('label', { className: 'row' }, h('span', { textContent: 'Keep a history' }), keep), wipe].filter(Boolean))
        panel.scrollTop = top
    }
    function head() {
        const b = h('button', { type: 'button', title: 'Back to the settings', 'aria-label': 'Back to the settings', innerHTML: icon('left') })
        b.addEventListener('click', back)
        return h('div', { className: 'head' }, b, h('strong', { textContent: 'Reading history' }))
    }
    return {
        async open() {
            if (!data) panel.replaceChildren(head(), h('p', { className: 'hint', textContent: 'Loading…' }))
            await keeper.flush()
            try { data = await remote.load() } catch { if (!data) panel.replaceChildren(head(), h('p', { className: 'hint', textContent: 'The server does not answer. Your times are kept on this device until it does.' })); return }
            if (data.off !== keeper.off) { keeper.off = data.off; onOff(data.off) }
            draw()
        },
    }
}
