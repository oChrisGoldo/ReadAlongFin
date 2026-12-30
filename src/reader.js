// ReadAlongFin reader: foliate-js rendering + Media Overlay narration.

import '../vendor/foliate-js/view.js'
import { EPUB } from '../vendor/foliate-js/epub.js'
import { buildTimeline } from './timeline.js'
import { NarrationEngine } from './narration.js'
import { resolveFragment } from './fragments.js'
import { sanitizeMarkup, sanitizeCss } from './sanitize.js'
import { formatClock } from './clock.js'
import { buildChrome, contentCss, icon, skipIcon, THEMES } from './ui.js'
import { NarrationSource } from './parts.js'
import { buildChapters, exactChapters, sharedSections, idPlaces, chapterAt, chapterSpan, flattenToc, inWords, SleepTimer, SLEEP_MINUTES } from './listening.js'
import { normalizePosition, POSITION_VERSION } from './store.js'
import { unreadable } from './loader.js'
import { findPlace } from './restore.js'
import { MarkBook, COLORS } from './marks.js'
import { createNotes } from './notes.js'
import { createSearch } from './search.js'
import { placesOf, rangeOf, textOf } from './text.js'
import { wordsPath } from './words.js'
import { WHO, createWho } from './who.js'
import { FONTS, SPOKEN, isTime, isNight } from './comfort.js'
import { Boost, canBoost } from './boost.js'
import { Awake } from './awake.js'
import { createRuler } from './ruler.js'
import { SilenceSkipper } from './silence.js'
import { TimeKeeper } from './history.js'
import { createHistoryView } from './historyview.js'
import { createSpoken } from './spoken.js'

const PREFS_KEY = 'readalongfin:prefs'
const DEFAULT_PREFS = {
    theme: 'paper', fontScale: 1, lineHeight: 1.5, margin: 6, flow: 'paginated', columns: 1,
    justify: false, follow: true, highlight: 'all', speed: 1, skipBack: 15, skipFwd: 15, rewind: true,
    view: 'text', marker: COLORS[0],
    font: 'book', spokenColor: 'gold', spokenStyle: 'fill', words: true, wordColor: 'gold', ruler: false, brightness: 1,
    skipSilence: false, awake: true,
    night: 'off', nightTheme: 'night', nightFrom: '21:00', nightTo: '07:00',
}
// Storyteller marks each sentence's alignment state (storyteller:matched | interpolated |
// unmatched | dropped). "dropped" text was not found in the audio at all.
const UNCERTAIN = /storyteller:(interpolated|unmatched)/
const DROPPED = /storyteller:dropped/

const between = (min, max) => v => typeof v === 'number' && v >= min && v <= max
const oneOf = (...all) => v => all.includes(v)
const flag = v => typeof v === 'boolean'
const VALID_PREFS = {
    theme: v => typeof v === 'string' && Object.hasOwn(THEMES, v), fontScale: between(0.5, 3), lineHeight: between(1, 3), margin: between(0, 12),
    flow: oneOf('paginated', 'scrolled'), columns: oneOf(1, 2), justify: flag, follow: flag, highlight: oneOf('all', 'confident'),
    speed: between(0.5, 4), skipBack: between(1, 600), skipFwd: between(1, 600), rewind: flag,
    view: oneOf('text', 'listen'), marker: oneOf(...COLORS),
    font: v => typeof v === 'string' && Object.hasOwn(FONTS, v), spokenColor: v => typeof v === 'string' && Object.hasOwn(SPOKEN, v), spokenStyle: oneOf('fill', 'line'), words: flag, wordColor: v => typeof v === 'string' && Object.hasOwn(SPOKEN, v), ruler: flag, brightness: between(0.3, 1), skipSilence: flag, awake: flag,
    night: oneOf('off', 'clock', 'device'), nightTheme: v => typeof v === 'string' && Object.hasOwn(THEMES, v), nightFrom: isTime, nightTo: isTime,
}
/** Settings from another version, or damaged ones: each bad value gives way to the default; unknown ones are kept. */
export function checkPrefs(raw) {
    const p = { ...DEFAULT_PREFS, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) }
    for (const [k, ok] of Object.entries(VALID_PREFS)) if (!ok(p[k])) p[k] = DEFAULT_PREFS[k]
    return p
}
const loadPrefs = () => {
    try { return checkPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')) }
    catch { return checkPrefs() }
}
const savePrefs = p => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)) } catch { } }

const isMarkup = type => /(x?html|svg)/.test(type ?? '')

// Fonts may legally be scrambled with these two; anything else in encryption.xml is DRM.
const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']
export async function isProtected(loadText) {
    const xml = await loadText('META-INF/encryption.xml').catch(() => null)
    if (!xml) return false
    return [...xml.matchAll(/<(?:\w+:)?EncryptedData[\s>][\s\S]*?<\/(?:\w+:)?EncryptedData>/g)]
        .some(([d]) => !FONT_OBFUSCATION.includes(/EncryptionMethod[^>]*Algorithm\s*=\s*["']([^"']+)/.exec(d)?.[1]))
}

/**
 * Some books pull pictures and headings out into the margin with negative margins. On a paged
 * screen that margin belongs to the neighbouring page, so they show up there, cut in half.
 */
export function keepInsidePage(doc) {
    const win = doc.defaultView
    if (!win || !doc.body) return 0
    const out = []
    for (const el of doc.body.querySelectorAll('div,p,section,article,aside,figure,blockquote,table,img,svg,ul,ol,dl,pre,h1,h2,h3,h4,h5,h6')) {
        const cs = win.getComputedStyle(el)
        for (const side of ['margin-left', 'margin-right']) if (parseFloat(cs.getPropertyValue(side)) < -8) out.push([el, side])
    }
    for (const [el, side] of out) el.style.setProperty(side, '0', 'important')
    return out.length
}

/**
 * Open the reader in `host` (an element; the reader fills it via a shadow root).
 * @param {object} o
 * @param {HTMLElement} o.host
 * @param {object|Promise<object>} o.loader  from loader.js (loadText, loadBlob, getSize, audioUrl, close)
 * @param {string} [o.title]
 * @param {{load():Promise<object>, save(p):Promise<void>}} [o.store]
 * @param {number} [o.startFraction]  coarse fallback (Jellyfin's stored percentage)
 * @param {(fraction:number)=>void} [o.onProgress]
 * @param {()=>void} [o.onClose]
 * @param {(now:object|null)=>void} [o.onNowPlaying]  what the lock screen should show; null when the book closes
 * @param {(id:string)=>Promise<void>} [o.onOpenNext]  the reader wants the next book of the series
 * @param {(how:'closed'|'standard')=>void} [o.onLeave]  the user gave up while the book was opening
 * @param {boolean} [o.textless]  an audiobook: only the listening screen, and places are times
 * @param {boolean} [o.autoplay]  start as soon as it is open
 * @param {string} [o.cover]  address of a picture; the book's own cover otherwise
 * @param {string|Promise<string>} [o.byline]  author and narrator for the listening screen
 * @param {HTMLAudioElement} [o.audio]  one that has played before keeps the browser's permission to do so
 * @param {{owner:string, item:string, remoteFor?:(item:string)=>object, define?:Function, exportUrl?:Function, history?:object, next?:Function, silences?:Function, fontUrl?:(file:string)=>string}} [o.notes]
 *        what the server plugin offers; without it there are no history and no fonts but the device's own
 * @param {(msg:string, e?:any)=>void} [o.log]
 */
export async function openReader(o) {
    const log = o.log ?? ((...a) => console.debug('[ReadAlongFin]', ...a))
    const prefs = loadPrefs()
    const shadow = o.host.shadowRoot ?? o.host.attachShadow({ mode: 'open' })
    const ui = buildChrome(shadow, { title: o.title })
    // stage marker: lets tests and support diagnose where opening stopped
    const stage = name => { ui.root.dataset.stage = name; log(`stage: ${name}`) }
    const state = { closed: false, fraction: 0, away: false, handled: 0, tocHrefs: [], activeEl: null, activeRange: null,
        location: null, saving: null, dirty: false, touched: false, ready: false }
    // Only what the reader does is worth saving. Opening alone is not: it would give an old place a new date.
    const touch = () => { state.touched = true }
    const { textless = false } = o
    const listening = () => ui.root.dataset.view === 'listen'

    // ---------- a way out while opening ----------
    const slow = setTimeout(() => { ui.standard.hidden = !o.onLeave }, 10000)
    const leaving = e => {
        if (!o.host.isConnected) return opened() // it never opened
        const act = e.type === 'keydown' ? (e.key === 'Escape' ? 'close' : null) : e.target.closest?.('[data-act]')?.dataset.act
        if (act === 'standard') o.onLeave?.('standard')
        else if (act === 'close') o.onLeave?.('closed')
    }
    shadow.addEventListener('click', leaving)
    document.addEventListener('keydown', leaving)
    const opened = () => {
        clearTimeout(slow)
        shadow.removeEventListener('click', leaving)
        document.removeEventListener('keydown', leaving)
    }

    // ---------- publication ----------
    stage('download')
    try { o = { ...o, loader: await o.loader } } catch (e) { opened(); throw e }
    stage('epub')
    if (await isProtected(o.loader.loadText)) {
        opened()
        throw unreadable('it is protected by DRM')
    }
    const container = await o.loader.loadText('META-INF/container.xml')
    if (!container) { opened(); throw unreadable('the file is not an EPUB') }
    const book = await new EPUB({ loadText: o.loader.loadText, loadBlob: o.loader.loadBlob, getSize: o.loader.getSize }).init().catch(async e => {
        opened()
        const opf = await o.loader.loadText(/full-path\s*=\s*["']([^"']+)/.exec(container)?.[1])
        throw opf && !/<(?:[\w-]+:)?itemref[\s/>]/.test(opf) ? unreadable('there are no pages in it') : e
    })
    if (!book.sections.length) { opened(); throw unreadable('there are no pages in it') }
    if (!o.title) ui.title.textContent = typeof book.metadata?.title === 'string' ? book.metadata.title : (book.metadata?.title?.[0]?.value ?? '')
    // never execute publication scripts; sanitize every document before it renders
    book.transformTarget.addEventListener('load', e => { if (e.detail.isScript) e.detail.allow = false })
    book.transformTarget.addEventListener('data', e => {
        const { type } = e.detail
        if (isMarkup(type)) {
            // malformed XHTML is re-parsed as HTML, so the media type can change too
            const clean = Promise.resolve(e.detail.data).then(str =>
                typeof str === 'string' ? sanitizeMarkup(str, type, { DOMParser, XMLSerializer }) : { markup: str, type })
            e.detail.data = clean.then(r => r.markup)
            e.detail.type = clean.then(r => r.type, () => type) // no connection: the data says so
        }
        else if (/css/.test(type)) e.detail.data = Promise.resolve(e.detail.data).then(str =>
            typeof str === 'string' ? sanitizeCss(str) : str)
    })

    stage('timeline')
    const timeline = await buildTimeline({
        sections: book.sections.map(s => ({ id: s.id, mediaOverlay: s.mediaOverlay })),
        loadText: o.loader.loadText,
        parseXML: s => new DOMParser().parseFromString(s, 'application/xml'),
    })
    if (timeline.warnings.length) log(`media overlay warnings (${timeline.warnings.length})`, timeline.warnings.slice(0, 20))
    const narrated = !timeline.isEmpty
    const activeClass = book.media?.activeClass || '-epub-media-overlay-active'

    // ---------- view ----------
    // native createElement: Jellyfin's Custom Elements v0 polyfill would return an un-upgraded element
    const view = Document.prototype.createElement.call(document, 'foliate-view')
    ui.stage.prepend(view)
    stage('view-open')
    await view.open(book)
    const renderer = view.renderer
    // ---------- day and night ----------
    const darkDevice = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
    const atNight = () => isNight(prefs, { dark: !!darkDevice?.matches })
    const themeNow = () => { const t = atNight() ? prefs.nightTheme : prefs.theme; return Object.hasOwn(THEMES, t) ? t : 'paper' }
    let applied = ''
    // A page of a book may load nothing from any address (see sanitize.js). So the reader fetches its fonts itself
    // and hands them over as files in memory.
    const fontFiles = new Map(), fontAsked = new Set()
    async function fetchFont(name) {
        const files = FONTS[name]?.files, from = o.notes?.fontUrl
        if (!files || !from || fontAsked.has(name)) return
        fontAsked.add(name)
        try {
            await Promise.all(files.map(async ({ file }) => {
                const r = await fetch(from(file))
                if (!r.ok) throw new Error(`${file}: ${r.status}`)
                fontFiles.set(file, URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'font/woff2' })))
            }))
        } catch (e) { fontAsked.delete(name); return log('font not loaded', e) } // the next change of a setting asks again
        if (state.closed) for (const u of fontFiles.values()) URL.revokeObjectURL(u)
        else if (prefs.font === name) applyLayout()
    }
    const checkNight = () => { if (themeNow() !== applied) { applyLayout(); syncSettingsUi() } }
    const nightTimer = setInterval(checkNight, 20000)
    darkDevice?.addEventListener?.('change', checkNight)

    const applyLayout = () => {
        const theme = applied = themeNow()
        renderer.setAttribute('flow', prefs.flow)
        renderer.setAttribute('gap', `${prefs.margin}%`)
        renderer.setAttribute('max-inline-size', `${Math.round(640 + 80 * (12 - prefs.margin))}px`)
        renderer.setAttribute('max-column-count', String(prefs.columns))
        renderer.setStyles?.(contentCss({ ...prefs, theme }, file => fontFiles.get(file)))
        fetchFont(prefs.font)
        ui.root.dataset.chrome = THEMES[theme].chrome
        ui.root.dataset.theme = theme
        ui.root.style.setProperty('--bg', THEMES[theme].bg)
        ui.root.style.setProperty('--fg', THEMES[theme].fg)
        ui.dim.style.opacity = String(1 - prefs.brightness)
        ui.dim.hidden = prefs.brightness >= 1
    }
    applyLayout()

    // ---------- narration ----------
    const source = new NarrationSource({ loader: o.loader, timeline, free: textless, log })
    const engine = narrated ? new NarrationEngine(timeline, (path, attempt, time) => source.resolve(path, attempt, time), { prepare: (path, time) => source.prepare(path, time), ...o.audio ? { audio: o.audio } : {} }) : null
    const boost = engine && new Boost(engine.audio, { onSilent: () => { engine.pause(); ui.say('This device has stopped the louder sound. Tap play to go on.') } })
    const skipper = engine && o.notes?.silences ? new SilenceSkipper({ ask: o.notes.silences, onChange: () => showSkipper() }) : null
    const awake = engine && new Awake(ui.root)
    if (skipper) engine.endOfPause = (track, time) => skipper.next(track, time)
    const contents = flattenToc(book.toc, href => { try { return book.resolveHref(href)?.index ?? -1 } catch { return -1 } })
    const chapters = buildChapters(timeline, contents)
    // Times are shown as long as they take: at double speed an hour of sound is half an hour, and a second on the
    // screen is a second on the wall. Kept and jumped to is always the second of the recording.
    const real = seconds => seconds / (engine?.rate ?? 1)
    const clock = seconds => formatClock(real(seconds))
    const missing = timeline.tracks.filter(t => o.loader.audioSource && !o.loader.audioSource(t.path))
    if (engine) {
        ui.footer.hidden = false
        engine.setRate(prefs.speed)
        engine.autoRewind = prefs.rewind
        engine.audio.setAttribute('aria-hidden', 'true')
        shadow.append(engine.audio) // keeps it alive and inspectable by tests
        engine.addEventListener('trackchange', e => o.loader.releaseAudio?.([e.detail.track])) // one track in memory at most
        if (missing.length) {
            log('narration audio missing', missing.map(t => t.path))
            ui.say(missing.length === timeline.tracks.length
                ? 'The narration audio for this book was not found. The text is complete.'
                : `Narration is missing for ${missing.length} of ${timeline.tracks.length} parts. The text is complete.`)
            if (missing.length === timeline.tracks.length) ui.play.disabled = true
        }
    } else ui.all('.narr-only').forEach(el => el.hidden = true)
    if (textless) ui.all('.text-only').forEach(el => el.hidden = true)
    if (!o.loader.paths?.some(p => p.startsWith(wordsPath('').slice(0, -5)))) ui.all('.words-only').forEach(el => el.hidden = true)
    if (!skipper) ui.all('.silence-row').forEach(el => el.hidden = true)
    if (!canBoost()) ui.all('.boost-row').forEach(el => el.hidden = true)
    if (!o.notes?.fontUrl) for (const [k, f] of Object.entries(FONTS)) if (f.files) ui.field('font').querySelector(`[value=${k}]`).remove()

    const sectionIndexOf = path => book.sections.findIndex(s => s.id === path)
    const isVisible = target => {
        const range = state.location?.range
        if (!range || !target) return false
        try {
            if (target instanceof Range) return range.compareBoundaryPoints(Range.START_TO_END, target) > 0
                && range.compareBoundaryPoints(Range.END_TO_START, target) < 0
            return range.intersectsNode(target)
        } catch { return false }
    }
    /** Is any of these words on the screen? By where they stand: a sentence can begin on one page and end on the next. */
    const onScreen = range => {
        const frame = range?.startContainer.ownerDocument.defaultView?.frameElement
        if (!frame) return false
        const f = frame.getBoundingClientRect(), s = ui.stage.getBoundingClientRect()
        return [...range.getClientRects()].some(b => { const x = (b.left + b.right) / 2 + f.left, y = (b.top + b.bottom) / 2 + f.top; return b.width > 0 && x > s.left && x < s.right && y > s.top && y < s.bottom })
    }
    const spoken = createSpoken({ loadWords: async section => { const p = wordsPath(book.sections[section].id); return o.loader.has?.(p) ? o.loader.loadText(p) : null }, log })
    /** The word that is being read, or the sentence while nothing is known about its words. */
    const spot = () => spoken.range ?? state.activeEl ?? state.activeRange?.range ?? null
    const spotShown = (at = spot()) => at?.nodeType === 1 ? isVisible(at) : onScreen(at)
    const clearHighlight = () => {
        state.activeEl?.classList.remove(activeClass, 'gra-active', 'gra-uncertain')
        state.activeEl = null
        if (state.activeRange && globalThis.CSS?.highlights) state.activeRange.doc.defaultView?.CSS?.highlights?.delete('gra-active')
        state.activeRange = null
        spoken.leave()
    }
    const highlightIn = (doc, entry) => {
        clearHighlight()
        if (!entry || entry.audioOnly || entry.unsure) return null
        if (DROPPED.test(entry.type)) return null
        if (prefs.highlight === 'confident' && UNCERTAIN.test(entry.type)) return null
        const target = resolveFragment(doc, entry.fragment)
        if (!target) return null
        if (target instanceof Range) {
            const H = doc.defaultView?.Highlight
            if (H && doc.defaultView.CSS?.highlights) {
                doc.defaultView.CSS.highlights.set('gra-active', new H(target))
                state.activeRange = { doc, range: target }
            }
        } else {
            target.classList.add(activeClass, 'gra-active')
            if (UNCERTAIN.test(entry.type)) target.classList.add('gra-uncertain')
            state.activeEl = target
        }
        spoken.enter(entry, target, entry === engine?.entry ? engine.position?.time : entry.begin)
        return target
    }
    // Whoever turns the page while it plays wants to look at something: the page stays there. The voice turns pages again
    // once it has arrived on the page that is shown, or when somebody asks for it (the button, play, a tap on a line).
    // And it never turns one under a finger, or while a word is looked up or a note is written.
    const inHand = () => Date.now() - state.handled < 900 || !ui.sheet.hidden || !ui.noteEditor.hidden
    const followAllowed = () => listening() || prefs.follow && !state.away && !inHand()
    const showResume = () => { ui.resume.hidden = !engine?.playing || !spot() && !state.away || spotShown() && !state.away }
    /** Another word is spoken: it is marked, and the page turns when it stands on the next one. */
    let turning = null, turnedAt = 0, own = 0
    const turnTo = (index, at) => { turnedAt = Date.now(); own++; return Promise.resolve(renderer.goTo({ index, anchor: () => at })).finally(() => { turnedAt = Date.now(); own-- }) }
    // dragging the scroll bar tells nobody until it comes to rest
    renderer.addEventListener('scroll', () => { if (prefs.flow === 'scrolled' && Date.now() - turnedAt > 400) state.handled = Date.now() })
    function follow() {
        const at = spot(), now = renderer.getContents()[0]
        if (!at || nav || turning || !now || state.closed || document.visibilityState !== 'visible' || listening()) return
        const shown = spotShown(at)
        if (shown) state.away = false
        else if (engine.playing && followAllowed() && now.index === engine.entry?.section)
            turning = turnTo(now.index, at).finally(() => { turning = null })
        showResume()
    }
    let showingEntry = -1
    // One chapter load at a time. The spoken sentence can change many times while a big chapter
    // is still arriving; each change only moves the landing point, it must not start over.
    let nav = null
    const bring = entry => {
        const job = nav = { section: entry.section, entry }
        job.done = Promise.resolve(renderer.goTo({ index: job.section, anchor: doc => resolveFragment(doc, job.entry.fragment) ?? 0 }))
            .finally(() => { if (nav === job) nav = null })
        return job.done
    }
    const highlightShown = (section, index) => {
        const now = renderer.getContents()[0]
        if (now?.index === section && showingEntry === index) highlightIn(now.doc, timeline.entries[index])
    }
    async function showEntry(index, { force = false } = {}) {
        const entry = timeline.entries[index]
        if (!entry) return
        if (force) state.away = false
        showingEntry = index
        const section = entry.section
        if (nav?.section === section) {
            nav.entry = entry
            await nav.done
            return highlightShown(section, index)
        }
        const current = renderer.getContents()[0]
        if (current?.index === section) {
            const target = highlightIn(current.doc, entry)
            const at = target && (index === engine?.index ? spot() : target)
            if (at && (force || followAllowed()) && !spotShown(at))
                await turnTo(section, at)
            else if (at && spotShown(at)) state.away = false
            showResume()
        } else if (force || followAllowed()) {
            clearHighlight()
            await bring(entry)
            highlightShown(section, index)
        } else {
            clearHighlight()
            showResume()
        }
    }
    if (engine) engine.onMoment = time => { if (spoken.tick(time)) follow() }

    // Chapters come from the server one by one. The next one is fetched while this one is read, because a phone may have no
    // connection at the very moment when the voice gets there.
    let aheadOf = -1, chapterMissing = false
    async function fetchAhead() {
        const here = engine.entry?.section
        if (here === undefined || here === aheadOf || !o.loader.prefetch) return
        aheadOf = here
        const next = Math.min(...[...timeline.sectionRanges.keys()].filter(s => s > here))
        await new Promise(ok => setTimeout(ok, 1500)) // this chapter first
        if (Number.isFinite(next) && !state.closed && !await o.loader.prefetch(book.sections[next].id) && aheadOf === here) aheadOf = -1 // with the next sentence
        if (Number.isFinite(next) && !state.closed) spoken.want(next)
    }
    renderer.addEventListener('load-failed', async ({ detail: { index } }) => {
        const replaced = await o.loader.changed?.()
        if (state.closed) return
        chapterMissing = true
        ui.say(replaced ? 'This book was replaced on the server. Close it and open it again; your place is kept.' : 'This chapter could not be loaded. Trying again…')
        if (!replaced && engine?.entry?.section === index) setTimeout(() => { if (!state.closed && chapterMissing && engine.entry?.section === index) showEntry(engine.index, { force: !state.away }) }, 3000)
    })

    // ---------- events from the book ----------
    view.addEventListener('load', ({ detail: { doc, index } }) => {
        const section = book.sections[index]
        if (chapterMissing) { chapterMissing = false; ui.say('') }
        keepInsidePage(doc)
        // re-apply the current highlight when its section is (re)rendered
        const cur = engine?.entry
        if (cur && cur.section === index) highlightIn(doc, cur)
        // text → audio: tap a sentence to hear it
        if (engine) {
            const ids = new Set()
            for (const e of timeline.entries) if (e.section === index && e.fragment && !e.audioOnly) ids.add(e.fragment)
            for (const id of ids) doc.getElementById(id)?.setAttribute('data-gra-seekable', '')
            doc.addEventListener('click', ev => {
                if (ev.defaultPrevented || ev.button !== 0) return
                if (ev.target.closest?.('a[href]')) return
                if (doc.getSelection?.()?.toString()) return // user is selecting text
                for (let el = ev.target; el && el.nodeType === 1; el = el.parentElement) {
                    if (!el.id) continue
                    const i = timeline.findText(section.id, el.id)
                    if (i == null) continue
                    ev.preventDefault()
                    playFrom(i)
                    return
                }
            })
        }
        doc.addEventListener('click', ev => { if (!ev.defaultPrevented && !doc.getSelection?.()?.toString()) ruler.tap(doc, ev.clientX, ev.clientY) })
        for (const type of ['pointerdown', 'keydown', 'wheel', 'touchmove']) doc.addEventListener(type, stir, { passive: true })
        for (const type of ['wheel', 'touchmove']) doc.addEventListener(type, handle, { passive: true })
        doc.addEventListener('keydown', onKey)
        notes.attach(doc, index)
    })
    view.addEventListener('relocate', ({ detail }) => {
        state.location = detail
        if (!textless) state.fraction = detail.fraction ?? state.fraction
        const label = detail.tocItem?.label
        ui.chapter.textContent = label ? label.trim() : ''
        markToc(detail.tocItem?.href)
        if (engine) showResume()
        o.onProgress?.(state.fraction)
        scheduleSave()
        notes.moved()
    })
    // another page, by hand, by a link in the text or by the contents list; 'anchor' is only the same place laid out anew
    renderer.addEventListener('relocate', e => {
        const same = e.detail.reason === 'anchor'
        // turned, swiped or scrolled by hand, or by a link in the text: everything that the voice did not do itself
        const byHand = !same && e.detail.reason !== 'selection' && !(e.detail.reason === 'navigation' && (nav || own)) && document.visibilityState === 'visible'
        // whoever leafs about while the next chapter is on its way is still waiting for it
        if (engine && byHand && !chapterMissing) { state.away = !spotShown(); handle() }
        else if (state.away && spotShown()) state.away = false
        if (same) ruler.moved(); else ruler.turned()
        if (state.ready && !same) { touch(); stir() }
        lookForTheEnd() // the first page that is turned can be the last one
    })
    view.addEventListener('external-link', e => {
        // never navigate the Jellyfin tab away; open external links separately, without opener
        e.preventDefault()
        const href = e.detail.a?.href
        if (href && /^https?:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
    })

    // ---------- navigation helpers ----------
    const handle = () => { state.handled = Date.now() }
    const userNav = () => { state.away = true; handle(); touch() }
    const chapterNow = () => chapterAt(chapters, engine?.index ?? -1)
    function gotoChapter(dir) {
        touch()
        if (!engine) return dir < 0 ? renderer.prevSection?.() : renderer.nextSection?.()
        const cur = chapterNow()
        // back means the beginning of this chapter first, and only then the one before
        const into = cur >= 0 ? (engine.position?.global ?? 0) - chapterSpan(timeline, chapters, cur).begin : 0
        const target = dir > 0 ? chapters[cur + 1] : into > 6 ? chapters[cur] : chapters[cur - 1]
        if (!target) return
        state.away = false
        const first = timeline.afterPause(target.first)
        jump(() => engine.seekEntry(first))
        showEntry(first, { force: true }) // at once: on a phone the sound can take a while to arrive
    }
    // A long jump can be a slip of the finger, and in a book of 16 hours the old place is hard to find again.
    let undoTimer = 0, undo = null
    const hideUndo = () => { clearTimeout(undoTimer); ui.undo.hidden = true }
    function offerJump(text, go, seconds) {
        hideUndo()
        ui.undo.textContent = text
        undo = go
        ui.undo.hidden = false
        undoTimer = setTimeout(hideUndo, seconds * 1000)
    }
    /** A short word that needs no answer. The line below the controls is not there in a book without narration. */
    const toast = text => offerJump(text, null, 4)
    function jump(go) {
        touch()
        const from = engine.position?.global
        const done = go()
        const to = engine.position?.global
        if (from > 5 && to != null && Math.abs(to - from) > 60) offerJump(`Back to ${clock(from)}`, () => seekTo(from, { offerUndo: false }), 15)
        tellSystem()
        return Promise.resolve(done)
    }
    async function seekTo(seconds, { offerUndo = true } = {}) {
        state.away = false
        touch()
        await (offerUndo ? jump(() => engine.seekGlobal(seconds)) : engine.seekGlobal(seconds))
        if (engine.index >= 0) showEntry(engine.index, { force: true })
    }
    function playFrom(i) {
        state.away = false
        boost?.wake()
        // mark the line at once: on a phone the sound can take a while to arrive
        jump(() => engine.playEntry(i))
        showEntry(i, { force: true })
    }
    /** Show words that were searched or marked, and take the narration there: play goes on from them. */
    async function goToText(index, place, heard = null) {
        touch()
        state.away = true // the voice must not pull the page away before it has followed
        handle()
        let at = null
        await renderer.goTo({ index, anchor: doc => (at = place(doc)) ? rangeOf(doc, at.start, at.end) : 0 })
        const doc = renderer.getContents()[0]?.doc
        if (!at || !doc) return null
        if (engine) {
            const i = notes.entryAt(index, doc, at.start)
            if (heard) await jump(() => engine.seekGlobal(timeline.toGlobal(timeline.tracks.findIndex(t => t.path === heard.track), heard.time)))
            else if (i != null && timeline.entries[i].section === index) await jump(() => engine.seekEntry(i))
        }
        return { ...at, doc, index }
    }
    /** Where several chapters share a file, find out where each begins. The book is open by then: nobody waits for it. */
    async function refineChapters() {
        const shared = sharedSections(timeline, contents)
        if (!shared.length || textless) return
        const places = new Map()
        for (const s of shared) places.set(s, idPlaces(await o.loader.loadText(book.sections[s].id) ?? ''))
        const exact = exactChapters(timeline, contents, places)
        if (!exact || state.closed) return
        chapters.splice(0, chapters.length, ...exact)
        renderToc()
        markToc(state.location?.tocItem?.href)
        updateTime(engine.position)
        tellSystem()
    }
    /** What the narrator says before the first line is not in the book. Say so, instead of marking a line that is not being read. */
    const firstLine = engine ? timeline.entries.findIndex(e => !e.audioOnly && !e.unsure) : -1
    let inOpening = false
    function tellOpening(at) {
        const e = firstLine > 0 && !textless && engine.playing && !engine.audio.paused ? timeline.entries[firstLine] : null
        const left = e ? real(timeline.toGlobal(e.track, e.begin) - (at?.global ?? Infinity)) : 0
        if (left > 1) { inOpening = true; ui.say(`Opening. The text begins in ${formatClock(Math.ceil(left))}.`) } else if (inOpening) { inOpening = false; ui.say('') }
    }
    const labelOf = index => contents.findLast(c => c.section >= 0 && c.section <= index && c.label)?.label ?? ''

    // ---------- search, bookmarks, highlights, notes ----------
    const marks = new MarkBook({ key: `${o.notes?.owner ?? 'local'}:${o.notes?.item ?? book.metadata?.identifier ?? o.title}`, remote: o.notes?.remoteFor?.(o.notes.item) ?? null })
    const closePanels = () => togglePanel(ui.toc, false)
    /** How far one has come: the word that is read aloud, or else the end of the page. */
    function comeTo() {
        const now = renderer.getContents()[0], voice = engine?.entry && !state.away && (engine.playing || listening()), chapter = voice ? engine.entry.section : now?.index ?? 0
        const at = now?.index === chapter && placesOf(now.doc, voice && spoken.range || state.location?.range)
        return { chapter, before: at ? textOf(now.doc).raw.slice(0, at.end) : '' }
    }
    const who = !textless && o.loader.has?.(WHO) ? createWho({ ui, load: () => o.loader.loadText(WHO), indexOf: sectionIndexOf, labelOf, here: comeTo }) : null
    ui.whoTab.hidden = !who
    const search = createSearch({ ui, book, renderer, contents, labelOf, goToText, close: closePanels })
    const notes = createNotes({
        ui, view, book, renderer, timeline, engine, marks, search, prefs, savePrefs: () => savePrefs(prefs), textless,
        define: o.notes?.define ?? null, who: who && (held => who.of(held)), exportUrl: o.notes?.exportUrl ?? null,
        reader: {
            resolveFragment, clock, goToText, playEntry: playFrom, offer: offerJump, say: toast, closePanels,
            goToTime: ({ track, time }) => seekTo(timeline.toGlobal(timeline.tracks.findIndex(t => t.path === track), time)),
            label: (index, range) => view.getProgressOf(index, range).tocItem?.label?.trim() ?? labelOf(index),
            here() {
                const n = engine?.position, active = state.activeEl ?? state.activeRange?.range
                return {
                    listening: listening(), seconds: n?.global ?? 0, range: state.location?.range, cfi: state.location?.cfi, fraction: state.fraction, element: active && (listening() || isVisible(active)) ? active : null,
                    spot: n ? { seconds: n.global, narration: { track: n.track, time: Math.round(n.time * 1000) / 1000, entry: n.entry } } : null,
                    section: engine?.entry?.section ?? 0, chapter: chapters[chapterNow()]?.title ?? '',
                }
            },
        },
    })
    const onOnline = () => marks.sync()
    window.addEventListener('online', onOnline)

    // ---------- the reading ruler ----------
    const ruler = createRuler({
        ui, renderer, on: () => prefs.ruler && !textless && !listening(),
        here: () => { const a = state.activeEl ?? state.activeRange?.range; return { element: a && isVisible(a) ? a : null, range: state.location?.range } },
        turn: by => by > 0 ? view.next() : view.prev(),
    })

    // ---------- history ----------
    const keeper = o.notes?.history ? new TimeKeeper({ owner: o.notes.owner, item: o.notes.item, remote: o.notes.history }) : null
    let lastStir = Date.now(), lastBeat = Date.now(), wasPlaying = false, lastFlush = Date.now(), ending = 0
    function stir() { lastStir = Date.now() }
    /**
     * Counts the time since the last beat as what it was: listening while sound played, reading while the page was on
     * the screen and somebody turned, scrolled or tapped in the last three minutes. Every start and stop is a beat too.
     */
    function beat() {
        const now = Date.now(), since = now - lastBeat
        lastBeat = now
        if (wasPlaying) keeper.add('listen', Math.min(since, 65e3) / 1000) // with the screen off, events may come once a minute
        else if (document.visibilityState === 'visible' && !listening() && now - lastStir < 180e3) keeper.add('read', Math.min(since, 10e3) / 1000)
        wasPlaying = !!engine?.playing && !engine.audio.paused
        if (now - lastFlush > 60e3 && keeper.pending >= 1) { lastFlush = now; keeper.flush() }
    }
    const beatTimer = keeper && setInterval(beat, 5000)
    const historyView = keeper && createHistoryView({
        panel: ui.history, remote: o.notes.history, keeper, item: o.notes.item, back: () => togglePanel(ui.settings, true), onFinished: () => { state.finished = true; ended(false) }, onOff: off => { state.noHistory = off },
    })
    if (keeper) ui.all('.history-only').forEach(el => el.hidden = false)
    /** The book is over: it goes into the history, and the next one of its series is offered. */
    let end = null, endKnown = Promise.resolve()
    const ended = automatic => endKnown = (async () => {
        const [entry, after] = await Promise.all([automatic && keeper ? keeper.finish(true) : null, o.onOpenNext && o.notes?.next ? o.notes.next().catch(() => null) : null])
        if (state.closed) return
        end = { entry: entry?.isNew ? entry : null, next: after?.next ?? null, series: after?.series }
        if (!end.entry && !end.next) return
        if (!automatic && end.next) closePanels()
        // the last lines are still being read: the card waits until they are, and does not cover them
        end.waits = automatic && !!engine?.playing && !listening()
        const card = ui.endCard, n = end.next
        card.querySelector('strong').textContent = 'You have finished this book.'
        card.querySelector('p').textContent = n ? `Next in ${end.series}${n.number != null ? `, book ${n.number}` : ''}:` : 'It is in your reading history.'
        card.querySelector('.go').hidden = !n
        card.querySelector('.go').textContent = n ? n.title : ''
        card.querySelector('[data-act=notFinished]').hidden = !end.entry
        card.hidden = end.waits
    })()
    const showEnd = () => { if (end?.waits && (!engine.playing || listening())) { end.waits = false; ui.endCard.hidden = false } }
    function finished() {
        if (state.finished || !keeper && !o.notes?.next) return
        state.finished = true
        ended(true)
    }
    /**
     * The end: the last minute of the narration has come, or the last page has been open for a while. Whoever only
     * looks at the last page has not finished the book, and publishers often put other things after the story.
     */
    function lookForTheEnd() {
        if (state.finished || !state.ready || !state.touched) return
        const left = engine?.position ? timeline.duration - engine.position.global : Infinity
        if (engine?.playing && !engine.audio.paused) { if (left <= 60 && timeline.duration > 300) finished(); return }
        clearTimeout(ending)
        if (!textless && !listening() && state.fraction >= 0.985) ending = setTimeout(() => { if (state.fraction >= 0.985 && !state.closed && document.visibilityState === 'visible') finished() }, 20000)
    }

    // ---------- TOC ----------
    function renderToc() {
        const narratedSections = new Set(timeline.sectionRanges.keys())
        const lengths = new Map(chapters.map((c, i) => { const s = chapterSpan(timeline, chapters, i); return [c.item ?? contents.findIndex(t => t.section === c.section && t.label === c.title), s.end - s.begin] }))
        let nth = 0 // in the order of flattenToc()
        const build = items => {
            const ol = document.createElement('ol')
            for (const item of items ?? []) {
                const li = document.createElement('li')
                const a = document.createElement('a')
                a.href = '#'
                a.textContent = (item.label ?? '').trim() || 'Untitled'
                a.dataset.href = item.href ?? ''
                const idx = item.href ? book.resolveHref(item.href)?.index : -1
                if (narratedSections.has(idx) && !textless) a.classList.add('narr')
                if (lengths.has(nth)) a.append(Object.assign(document.createElement('small'), { seconds: lengths.get(nth) }))
                nth++
                a.addEventListener('click', ev => {
                    ev.preventDefault()
                    togglePanel(ui.toc, false)
                    navigateToHref(item.href)
                })
                li.append(a)
                if (item.subitems?.length) li.append(build(item.subitems))
                ol.append(li)
            }
            return ol
        }
        ui.tocList.replaceChildren(build(book.toc))
        showLengths()
    }
    const showLengths = () => { for (const s of ui.tocList.querySelectorAll('small')) s.textContent = inWords(real(s.seconds)) }
    /** Another speed, other times. */
    function speedChanged() {
        showSpeed()
        showLengths()
        notes.list()
        updateTime(engine.position)
        tellSystem()
    }
    function markToc(href) {
        for (const a of ui.tocList.querySelectorAll('a')) a.setAttribute('aria-current', String(!!href && a.dataset.href === href))
    }
    async function navigateToHref(href) {
        if (!href) return
        const resolved = book.resolveHref(href)
        if (engine && resolved) {
            // jump narration too: first narrated sentence at or after the target
            const doc = await book.sections[resolved.index].createDocument().catch(() => null)
            let i = null
            const anchorEl = doc ? resolved.anchor(doc) : null
            if (anchorEl && anchorEl.nodeType === 1) {
                const section = book.sections[resolved.index]
                const ids = [anchorEl, ...anchorEl.querySelectorAll('[id]')].map(el => el.id).filter(Boolean)
                for (const id of ids) { i = timeline.findText(section.id, id); if (i != null) break }
            }
            i ??= timeline.firstFromSection(resolved.index)
            // the page does not wait for the sound, and does not come back later, when somebody has turned on already
            userNav()
            if (i != null && timeline.entries[i].section === resolved.index) jump(() => engine.seekEntry(i))
            await view.goTo(href)
            // the voice begins in this chapter too, perhaps on the page after its title: it is followed, unless somebody has gone on already
            if (i != null && timeline.entries[i].section === resolved.index && renderer.getContents()[0]?.index === resolved.index) state.away = false
            return
        }
        userNav()
        await view.goTo(href)
    }

    // ---------- panels ----------
    function togglePanel(panel, show = panel.hidden) {
        for (const p of [ui.toc, ui.settings, ui.history]) if (p !== panel) { p.hidden = true }
        panel.hidden = !show
        ui.btn('toc').setAttribute('aria-pressed', String(!ui.toc.hidden))
        ui.btn('settings').setAttribute('aria-pressed', String(!ui.settings.hidden))
        if (show) notes.closeSheet()
    }
    function openTab(name) {
        for (const b of ui.tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === name))
        for (const t of ui.all('.tab')) t.hidden = t.dataset.for !== name
        if (name === 'search') search.focus()
        if (name === 'who') who?.show()
        if (name === 'contents') ui.tocList.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'center' })
    }
    ui.tabs.addEventListener('click', e => { const t = e.target.closest('button')?.dataset.tab; if (t) openTab(t) })

    // ---------- text or listening screen ----------
    function setView(name) {
        ui.root.dataset.view = name
        ui.listen.hidden = name !== 'listen'
        const b = ui.btn('view'), other = name === 'listen' ? 'Show the text' : 'Listening screen'
        b.innerHTML = icon(name === 'listen' ? 'text' : 'listen')
        b.title = `${other} (T)`
        b.setAttribute('aria-label', other)
        if (engine) updateTime(engine.position)
        notes.refresh()
        ruler.moved()
    }
    function toggleView() {
        if (!engine || textless) return
        if (keeper) beat()
        closePanels()
        notes.closeSheet()
        prefs.view = listening() ? 'text' : 'listen'
        savePrefs(prefs)
        setView(prefs.view)
        showEnd()
        if (!listening() && engine.index >= 0) showEntry(engine.index, { force: true })
    }
    async function showCover() {
        const plate = () => ui.cover.replaceChildren(Object.assign(document.createElement('div'), { className: 'no-image', textContent: ui.title.textContent }))
        const own = async () => { const b = await Promise.resolve(book.getCover?.()).catch(() => null); return b && (state.coverUrl = URL.createObjectURL(b)) }
        const load = src => new Promise((ok, no) => { const i = new Image(); i.alt = ''; i.onload = () => { ui.cover.replaceChildren(i); ok() }; i.onerror = no; i.src = src })
        plate()
        for (const from of [async () => o.cover, own]) try { const src = await from(); if (src && !state.closed) return await load(src) } catch { }
    }
    function syncSettingsUi() {
        for (const b of ui.themes.children) b.setAttribute('aria-pressed', String(b.dataset.theme === themeNow()))
        ui.themeLabel.textContent = atNight() ? 'Theme at night' : 'Theme'
        ui.nightClock.hidden = prefs.night !== 'clock'
        for (const b of ui.swatches.children) b.setAttribute('aria-pressed', String(b.dataset.spoken === prefs.spokenColor))
        for (const b of ui.wordSwatches.children) b.setAttribute('aria-pressed', String(b.dataset.word === prefs.wordColor))
        ui.wordRow.hidden = !prefs.words
        ui.field('words').checked = prefs.words
        for (const k of ['night', 'nightFrom', 'nightTo', 'brightness', 'font', 'spokenStyle']) ui.field(k).value = String(prefs[k])
        ui.field('ruler').checked = prefs.ruler
        ui.field('skipSilence').checked = prefs.skipSilence
        if (skipper) showSkipper()
        ui.field('boost').value = String(boost?.level ?? 1)
        ui.field('fontScale').value = prefs.fontScale
        ui.field('lineHeight').value = prefs.lineHeight
        ui.field('margin').value = prefs.margin
        ui.field('flow').value = prefs.flow
        ui.field('columns').value = String(prefs.columns)
        ui.field('justify').checked = prefs.justify
        ui.field('follow').checked = prefs.follow
        ui.field('highlight').value = prefs.highlight
        ui.field('skipBack').value = String(prefs.skipBack)
        ui.field('skipFwd').value = String(prefs.skipFwd)
        ui.field('rewind').checked = prefs.rewind
        ui.field('awake').checked = prefs.awake
        ui.follow.setAttribute('aria-pressed', String(prefs.follow))
        for (const [act, word, key, seconds] of [['back', 'Back', 'J', -prefs.skipBack], ['fwd', 'Forward', 'L', prefs.skipFwd]]) {
            const b = ui.btn(act)
            b.innerHTML = skipIcon(seconds)
            b.title = `${word} ${Math.abs(seconds)} seconds (${key})`
            b.setAttribute('aria-label', `${word} ${Math.abs(seconds)} seconds`)
        }
        showSpeed()
    }
    /** What became of "shorten long pauses" in this book. */
    function showSkipper() {
        const { state: is, saved, progress } = skipper, min = Math.round(saved / 60)
        const text = is === 'searching' ? `Listening for the pauses of this book${progress ? `: ${Math.round(progress * 100)}%.` : '.'} It takes about a minute, once.`
            : is === 'none' ? 'It does not work with this recording.' : is === 'ready' && min ? `${min} min saved since you opened this book.` : ''
        if (ui.silenceNote.textContent !== text) ui.silenceNote.textContent = text
        ui.silenceNote.hidden = !text
    }
    const wantPauses = () => { if (skipper?.on && engine.started) skipper.want(engine.position?.track) }
    function showSpeed() {
        const rate = String(engine?.rate ?? prefs.speed)
        if (![...ui.speed.options].some(o => o.value === rate)) ui.speed.add(new Option(`${rate}×`, rate))
        ui.speed.value = rate
    }
    const setPref = (k, v) => {
        prefs[k] = v
        savePrefs(prefs)
        applyLayout()
        syncSettingsUi()
        if (k === 'ruler') ruler.turned(); else ruler.moved()
        if (k === 'skipSilence' && skipper) { skipper.on = v; if (v) skipper.want(engine.position?.track) }
        if (k === 'highlight' && engine?.entry) showEntry(engine.index)
        if (k === 'rewind' && engine) engine.autoRewind = v
        if (k === 'awake') awake?.set(v && engine.playing)
    }
    // the one that is seen is the one that changes
    ui.themes.addEventListener('click', e => { const t = e.target.closest('button')?.dataset.theme; if (t) setPref(atNight() ? 'nightTheme' : 'theme', t) })
    ui.swatches.addEventListener('click', e => { const c = e.target.closest('button')?.dataset.spoken; if (c) setPref('spokenColor', c) })
    ui.wordSwatches.addEventListener('click', e => { const c = e.target.closest('button')?.dataset.word; if (c) setPref('wordColor', c) })
    ui.settings.addEventListener('input', e => {
        const { name, type, value, checked } = e.target
        if (!name) return
        if (name === 'boost') { // of this book, like its speed: other recordings are loud enough
            boost.set(Number(value))
            touch(); state.dirty = true; saveNow()
            return
        }
        const v = type === 'checkbox' ? checked : typeof DEFAULT_PREFS[name] === 'number' ? Number(value) : value
        if (VALID_PREFS[name]?.(v)) setPref(name, v) // a half-typed time is not a time yet
    })

    // ---------- transport ----------
    const updatePlayButton = () => {
        const playing = engine?.playing
        ui.play.innerHTML = icon(playing ? 'pause' : 'play')
        ui.play.setAttribute('aria-label', playing ? 'Pause' : 'Play')
        ui.play.title = playing ? 'Pause (Space)' : 'Play (Space)'
    }
    let scrubbing = null
    /** What the bar stands for: the book, or on the listening screen the chapter, where a finger can aim. */
    const scrubSpan = () => listening() && chapterSpan(timeline, chapters, chapterNow()) || { begin: 0, end: timeline.duration }
    const scrubbed = () => { const s = scrubbing ?? scrubSpan(); return s.begin + (s.end - s.begin) * (+ui.scrub.value / 1000) }
    const updateTime = pos => {
        const total = timeline.duration
        const g = pos?.global ?? 0
        if (textless && total) state.fraction = Math.min(1, g / total)
        const span = chapterSpan(timeline, chapters, chapterNow())
        if (!scrubbing) {
            const bar = scrubSpan(), length = bar.end - bar.begin
            ui.elapsed.textContent = clock(g - bar.begin)
            ui.remaining.textContent = `-${clock(Math.max(0, bar.end - g))}`
            ui.scrub.value = length > 0 ? String(Math.round((g - bar.begin) / length * 1000)) : '0'
        }
        const name = chapters[chapterNow()]?.title || 'Chapters'
        if (ui.which.textContent !== name) ui.which.textContent = name
        const text = span && total ? `${inWords(real(span.end - g))} left in chapter · ${inWords(real(total - g))} in book` : ''
        if (ui.timeLeft.textContent !== text) ui.timeLeft.textContent = text
    }

    // ---------- what the lock screen shows ----------
    const bookTitle = () => ui.title.textContent
    // one author or several, a plain name or one per language
    const nameOf = a => typeof a === 'string' ? a : typeof a?.name === 'string' ? a.name : Object.values(a?.name ?? {})[0]
    const author = [].concat(book.metadata?.author ?? []).map(nameOf).filter(a => typeof a === 'string').join(', ')
    let told = { chapter: -1, at: 0 }
    function tellSystem() {
        if (!engine?.started || state.closed || !o.onNowPlaying) return
        const i = chapterNow(), span = chapterSpan(timeline, chapters, i), at = engine.position?.global ?? 0
        told = { chapter: i, at: Date.now() }
        o.onNowPlaying({
            title: chapters[i]?.title || bookTitle(), book: bookTitle(), author, chapter: i,
            position: real(span ? at - span.begin : at), duration: real(span ? span.end - span.begin : timeline.duration),
            paused: !engine.playing,
        })
    }

    // ---------- sleep timer ----------
    const sleep = engine && new SleepTimer({
        onFade: level => engine.fade(level),
        onEnd: () => {
            // whoever fell asleep has missed the last minutes: let play go back as after a long pause
            engine.pause({ since: Date.now() - 3600e3 })
            ui.say('The sleep timer has ended. Play goes back a little.')
        },
        onChange: () => {
            const { active, label, closing } = sleep
            ui.sleep.lastElementChild.textContent = label
            ui.sleep.setAttribute('aria-pressed', String(active))
            ui.sleep.setAttribute('aria-label', active ? `Sleep timer, ${label} left` : 'Sleep timer')
            ui.keepPlaying.hidden = !closing
            if (closing) ui.keepPlaying.textContent = `Stopping in ${label} · Keep playing`
        },
    })
    const chapterLeft = () => { const s = chapterSpan(timeline, chapters, chapterNow()); return s ? real(s.end - (engine.position?.global ?? 0)) : Infinity }
    const tickSleep = () => sleep.tick({ now: performance.now() / 1000, playing: engine.playing && !engine.audio.paused, chapterLeft: chapterLeft() })
    function toggleSleepMenu(show = ui.menu.hidden) {
        if (show) {
            const row = (value, text) => { const b = document.createElement('button'); b.dataset.sleep = value; b.textContent = text; b.setAttribute('role', 'menuitem'); return b }
            const h = document.createElement('h2')
            h.textContent = 'Stop playing'
            ui.menu.replaceChildren(h, ...sleep.active ? [row('off', `Turn off (${sleep.label} left)`)] : [],
                row('chapter', 'At the end of the chapter'), ...SLEEP_MINUTES.map(m => row(m, `In ${m} minutes`)))
        }
        ui.menu.hidden = !show
        ui.sleep.setAttribute('aria-expanded', String(show))
    }
    if (engine) ui.menu.addEventListener('click', e => {
        const v = e.target.closest('button')?.dataset.sleep
        if (!v) return
        if (v === 'off') sleep.off()
        else if (v === 'chapter') sleep.chapterEnd(chapterLeft())
        else sleep.minutes(+v)
        toggleSleepMenu(false)
        ui.sleep.focus()
    })
    if (engine) {
        engine.addEventListener('entry', e => { fetchAhead(); showEntry(e.detail.index).then(() => ruler.voice()); scheduleSave(); if (chapterNow() !== told.chapter) tellSystem() })
        let playing = false
        engine.addEventListener('state', e => {
            awake.set(prefs.awake && e.detail.playing && !state.closed)
            updatePlayButton()
            if (e.detail.buffering) ui.say('Loading narration…')
            else if (chapterMissing) { /* that is more important */ }
            else if (e.detail.playing || ui.status.textContent === 'Loading narration…') ui.say('')
            showResume()
            if (!e.detail.playing) tellOpening() // it is not being read now
            if (!e.detail.playing) saveNow()
            showEnd()
            wantPauses()
            if (keeper) { beat(); if (!e.detail.playing && keeper.pending >= 5) { lastFlush = Date.now(); keeper.flush() } }
            tickSleep()
            if (e.detail.playing) touch()
            if (playing !== e.detail.playing) { playing = e.detail.playing; tellSystem() }
        })
        engine.addEventListener('time', e => {
            updateTime(e.detail)
            // the voice is in another chapter already: the page had to wait for a finger to be done
            if (engine.playing && !nav && engine.entry && renderer.getContents()[0]?.index !== engine.entry.section && followAllowed() && !listening()) showEntry(engine.index)
            tellOpening(e.detail)
            tickSleep()
            if (keeper && Date.now() - lastBeat > 5000) beat()
            if (engine.playing) lookForTheEnd()
            // the system counts on by itself: set it right now and then, more often where pauses are shortened
            if (engine.playing && Date.now() - told.at > (prefs.skipSilence ? 15e3 : 60e3)) tellSystem()
        })
        engine.addEventListener('durationchange', () => updateTime(engine.position))
        engine.addEventListener('trackchange', wantPauses)
        if (skipper) skipper.on = prefs.skipSilence
        engine.addEventListener('error', e => { ui.say(e.detail.message); ui.status.classList.toggle('error', !e.detail.recoverable) })
        engine.addEventListener('ended', () => { ui.say('End of narration'); saveNow(); if (timeline.duration > 300) finished() })
        ui.scrub.addEventListener('input', () => {
            scrubbing ??= scrubSpan() // the next chapter may begin while the finger is down
            const g = scrubbed()
            ui.elapsed.textContent = clock(g - scrubbing.begin)
            ui.remaining.textContent = `-${clock(scrubbing.end - g)}`
        })
        ui.scrub.addEventListener('change', async () => {
            const g = scrubbed()
            scrubbing = null
            await seekTo(g)
        })
        // this book keeps its speed; books not yet started begin with the one used last
        ui.speed.addEventListener('change', () => { engine.setRate(+ui.speed.value); prefs.speed = engine.rate; savePrefs(prefs); speedChanged(); touch(); state.dirty = true; saveNow() })
    }

    const actions = {
        close: () => close(),
        toc: () => togglePanel(ui.toc),
        settings: () => { if (skipper) showSkipper(); togglePanel(ui.settings, ui.settings.hidden && ui.history.hidden) },
        history: () => { togglePanel(ui.history, true); historyView.open() },
        prevPage: () => { userNav(); view.goLeft() },
        nextPage: () => { userNav(); view.goRight() },
        play: () => { if (!engine?.playing) { state.away = false; boost?.wake() } engine?.toggle() },
        back: () => { touch(); engine?.skip(-prefs.skipBack); tellSystem() },
        fwd: () => { touch(); engine?.skip(prefs.skipFwd); tellSystem() },
        prevSentence: () => { touch(); engine?.step(-1) },
        nextSentence: () => { touch(); engine?.step(1) },
        sleep: () => toggleSleepMenu(),
        keepPlaying: () => sleep.extend(15),
        undo: () => { hideUndo(); Promise.resolve(undo?.()).then(tellSystem) },
        prevChapter: () => gotoChapter(-1),
        nextChapter: () => gotoChapter(1),
        follow: () => { setPref('follow', !prefs.follow); if (prefs.follow && engine?.index >= 0) showEntry(engine.index, { force: true }) },
        resume: () => { if (engine?.index >= 0) showEntry(engine.index, { force: true }) },
        bookmark: () => notes.bookmark(),
        view: () => toggleView(),
        endClose: () => { ui.endCard.hidden = true },
        notFinished: () => { ui.endCard.hidden = true; o.notes.history.unfinish(end.entry.id).then(() => toast('Taken off the list'), () => toast('The server does not answer')) },
        openNext: () => { ui.endCard.hidden = true; Promise.resolve(o.onOpenNext(end.next.id)).catch(e => { log('next book', e); if (!state.closed) toast('This book could not be opened') }) },
        export: () => notes.export(),
    }
    shadow.addEventListener('click', e => {
        if (!state.ready) return // still opening: leaving() has the way out
        const act = e.target.closest?.('[data-act]')?.dataset.act
        if (act !== 'sleep' && !ui.menu.hidden && !e.target.closest?.('.menu')) toggleSleepMenu(false)
        if (!e.target.closest?.('.sheet')) notes.closeSheet()
        if (act && actions[act]) { e.preventDefault(); actions[act]() }
    })
    // Jellyfin listens for keys too, and cannot see that somebody is writing in here
    shadow.addEventListener('keydown', e => { if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range' && e.key !== 'Escape') e.stopPropagation() })
    function onKey(e) {
        if (!state.ready || state.closed) return
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
        const tag = e.composedPath?.()[0]?.tagName
        if (tag === 'INPUT' && e.key === 'Escape') { e.preventDefault(); return closePanels() }
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
        switch (e.key) {
            case 'b': case 'B': e.preventDefault(); actions.bookmark(); break
            case 't': case 'T': e.preventDefault(); actions.view(); break
            case 'h': case 'H': if (!textless) { e.preventDefault(); notes.highlightCurrent() } break
            case '/': if (!textless) { e.preventDefault(); togglePanel(ui.toc, true); openTab('search') } break
            case ' ': if (engine) { e.preventDefault(); actions.play() } break
            case 'ArrowLeft': e.preventDefault(); listening() ? actions.back() : actions.prevPage(); break
            case 'ArrowRight': e.preventDefault(); listening() ? actions.fwd() : actions.nextPage(); break
            case 'j': case 'J': if (engine) { e.preventDefault(); actions.back() } break
            case 'l': case 'L': if (engine) { e.preventDefault(); actions.fwd() } break
            case ',': if (engine && !textless) { e.preventDefault(); actions.prevSentence() } break
            case '.': if (engine && !textless) { e.preventDefault(); actions.nextSentence() } break
            case 'ArrowUp': case 'ArrowDown': if (prefs.flow === 'paginated' && !(engine?.playing) && ruler.step(e.key === 'ArrowDown' ? 1 : -1)) e.preventDefault(); break
            case 'Escape':
                e.preventDefault()
                if (notes.dismiss()) break
                if (!ui.menu.hidden) toggleSleepMenu(false)
                else if (!ui.toc.hidden || !ui.settings.hidden || !ui.history.hidden) closePanels()
                else close()
                break
        }
    }
    document.addEventListener('keydown', onKey)
    for (const type of ['pointerdown', 'keydown']) shadow.addEventListener(type, stir, { passive: true })
    const onResize = () => ruler.moved()
    window.addEventListener('resize', onResize)

    // ---------- persistence ----------
    const position = () => {
        const p = { v: POSITION_VERSION, updated: new Date().toISOString(), fraction: state.fraction }
        if (state.location?.cfi) p.cfi = state.location.cfi
        const n = engine?.position
        if (engine) p.speed = engine.rate
        if (boost && boost.level !== 1) p.boost = boost.level
        if (n) p.narration = { track: n.track, time: Math.round(n.time * 1000) / 1000, entry: n.entry }
        return p
    }
    let saveTimer = 0
    function scheduleSave() {
        state.dirty = true
        if (saveTimer) return
        saveTimer = setTimeout(() => { saveTimer = 0; saveNow() }, 4000)
    }
    async function saveNow(options) {
        if (!o.store || !state.dirty || !state.location || !state.touched) return
        state.dirty = false
        const p = position()
        try { await o.store.save(p, options) } catch (e) { state.dirty = true; log('saving position failed', e) }
    }
    let darkSince = 0
    const onHidden = () => {
        if (document.visibilityState !== 'hidden') { // the time away was no reading
            if (!wasPlaying) lastBeat = Date.now()
            if (engine?.playing && darkSince && Date.now() - darkSince > 30e3) state.away = false // listened with the screen off: the page that was looked up before is long forgotten
            darkSince = 0
            if (engine?.playing) showEntry(engine.index) // the screen was off: a device may not have turned the page meanwhile
            return checkNight()
        }
        darkSince = Date.now()
        if (keeper) { beat(); keeper.flush() }
        saveNow()
    }
    document.addEventListener('visibilitychange', onHidden)
    const onLeavePage = () => { if (keeper) { beat(); keeper.flush() } state.dirty = true; saveNow({ leaving: true }) }
    window.addEventListener('pagehide', onLeavePage)

    // ---------- restore ----------
    function firstOnPage() {
        const shown = renderer.getContents()[0], start = state.location?.range?.startContainer
        const [from, to] = timeline.sectionRanges.get(shown?.index) ?? [0, -1]
        for (let i = from; i <= to; i++) {
            const e = timeline.entries[i]
            const at = e.section === shown.index && !e.audioOnly && resolveFragment(shown.doc, e.fragment)
            const node = at?.startContainer ?? at
            if (at && (isVisible(at) || node && start && start.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return i
        }
        return timeline.firstFromSection((shown?.index ?? 0) + (to >= from ? 1 : 0)) ?? timeline.firstFromSection(0) ?? 0
    }
    stage('store-load')
    const saved = normalizePosition(await o.store?.load?.().catch(() => null))
    let restored = false
    if (engine && saved?.speed) { engine.setRate(saved.speed); notes.list() }
    if (saved?.boost) boost?.set(saved.boost)
    stage('restore')
    const left = engine && findPlace(timeline, saved?.narration)
    if (left && engine.cue(left.track, left.time, { since: Date.parse(saved.updated ?? '') || 0 }) && engine.index >= 0) {
        stage('restore-narration')
        await showEntry(engine.index, { force: true })
        restored = true
    }
    const narrationFound = restored
    if (!restored && saved?.cfi) {
        stage('restore-cfi')
        // a chapter that is no longer there would leave the page empty
        if (book.sections[view.resolveNavigation(saved.cfi)?.index]) await view.goTo(saved.cfi)
        restored = !!view.lastLocation
    }
    if (!restored && (saved?.fraction ?? o.startFraction) > 0) {
        stage('restore-fraction')
        await view.goToFraction(Math.min(saved?.fraction ?? o.startFraction, 0.9999))
        restored = !!view.lastLocation
    }
    if (!restored) { stage('text-start'); await view.goToTextStart() }
    // Only the text was found: this book had no narration when it was last read, or another one.
    // Play has to begin on the page that is shown.
    if (engine && !narrationFound) engine.cueEntry(firstOnPage())
    ui.listenName.textContent = ui.title.textContent
    Promise.resolve(o.byline).then(by => { ui.listenBy.textContent = by || author }, () => { ui.listenBy.textContent = author })
    setView(engine && (textless || prefs.view === 'listen') ? 'listen' : 'text')
    if (engine) showCover()
    stage('chrome')
    renderToc()
    syncSettingsUi()
    updatePlayButton()
    ui.loading.hidden = true
    state.away = false
    opened()
    stage('ready')
    state.ready = true
    // Opened without an answer from the server: it may hold a newer place, from another device. Keep asking,
    // and leave the choice to the reader.
    let asking = 0
    function askAgain(wait = 2000) {
        asking = setTimeout(async () => {
            let p
            try { p = await o.store.recheck() } catch { return askAgain(Math.min(wait * 2, 60000)) }
            if (state.closed) return
            const to = engine && findPlace(timeline, p?.narration)
            const seconds = to && timeline.toGlobal(timeline.tracks.findIndex(t => t.path === to.track), to.time)
            if (to) offerJump(`Go to ${clock(seconds)}, read on another device`, () => seekTo(seconds), 60)
            else if (p?.cfi || p?.fraction) offerJump('Go to the place from another device', () => { userNav(); return p.cfi ? view.goTo(p.cfi) : view.goToFraction(p.fraction) }, 60)
            else saveNow()
        }, wait)
    }
    if (o.store?.unsure) askAgain()
    // have the beginning of this chapter at hand, so that play starts at once
    if (engine?.position && !missing.length) source.prepare(engine.position.track, engine.position.time)
    ruler.turned()
    lastStir = lastBeat = Date.now()
    keeper?.wake() // what waited since the last time
    if (o.autoplay) { boost?.wake(); engine?.play() }
    if (engine) refineChapters().catch(e => log('chapters stay as files', e))
    marks.sync()
    const leftovers = o.notes?.remoteFor && setTimeout(() => MarkBook.sendLeftovers(o.notes.owner, o.notes.item, o.notes.remoteFor).catch(() => { }), 5000)

    // ---------- close ----------
    async function close() {
        if (state.closed) return
        if (keeper) try { beat(); keeper.flush() } catch (e) { log('closing', e) }
        state.closed = true
        state.dirty = true
        // the local copy is written at once; do not keep the user waiting for a slow server
        await Promise.race([saveNow(), new Promise(r => setTimeout(r, 1500))])
        clearTimeout(saveTimer)
        document.removeEventListener('keydown', onKey)
        document.removeEventListener('visibilitychange', onHidden)
        window.removeEventListener('pagehide', onLeavePage)
        window.removeEventListener('online', onOnline)
        clearTimeout(undoTimer)
        clearTimeout(asking)
        clearTimeout(leftovers)
        clearTimeout(ending)
        clearInterval(beatTimer)
        clearInterval(nightTimer)
        // whatever goes wrong with one of them, the reader has to go
        for (const end of [() => skipper?.close(), () => awake?.destroy(), () => darkDevice?.removeEventListener?.('change', checkNight), () => window.removeEventListener('resize', onResize),
            () => ruler.destroy(), () => spoken.leave(), () => search.destroy(), () => notes.destroy(), () => marks.close(),
            () => { if (state.coverUrl) URL.revokeObjectURL(state.coverUrl) }, () => { for (const u of fontFiles.values()) URL.revokeObjectURL(u) },
            () => engine?.destroy(), () => boost?.destroy({ keep: !!o.audio }), () => o.onNowPlaying?.(null), () => view.close()]) try { end() } catch (e) { log('closing', e) }
        await Promise.resolve(o.loader.close?.()).catch(e => log('closing', e))
        shadow.replaceChildren()
        o.onClose?.(state.fraction)
    }

    return {
        close, view, book, engine, timeline, chapters, sleep, spoken, marks, seekTo, boost, keeper, skipper, awake,
        /** At the end: is there a next book on offer? */
        offersNext: async () => { await Promise.race([endKnown, new Promise(r => setTimeout(r, 4000))]); return !state.closed && !!end?.next },
        /** For the lock screen, headphones and Jellyfin's remote control. */
        controls: engine && {
            play: () => { if (!engine.playing) { state.away = false; boost.wake(); return engine.play() } }, pause: () => engine.pause(), playPause: () => { if (!engine.playing) { state.away = false; boost.wake() } return engine.toggle() },
            back: () => actions.back(), forward: () => actions.fwd(),
            previousChapter: () => gotoChapter(-1), nextChapter: () => gotoChapter(1),
            /** @param {number} seconds  of the chapter as it was told: at this speed */
            seekChapter: seconds => { const s = chapterSpan(timeline, chapters, chapterNow()); return seekTo((s?.begin ?? 0) + seconds * engine.rate) },
        },
        get fraction() { return state.fraction },
        /** Somebody has turned to another page while it plays. */
        get away() { return state.away },
        get position() { return position() },
        get prefs() { return { ...prefs } },
        setPref,
        showEntry,
        info: { narrated, tracks: timeline.tracks.length, entries: timeline.entries.length, warnings: timeline.warnings, loader: o.loader.info },
    }
}
