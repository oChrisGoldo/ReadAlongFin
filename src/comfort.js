// What makes a page easier on the eyes, as plain rules that can be tested without a browser: fonts, when it is
// night, and how the spoken sentence looks.

import { MARKERS } from './marks.js'

// ---------------------------------------------------------------- fonts
// Characters outside of Western European ones are in a second file, which is only fetched when a book has them.
const EXTENDED = 'U+100-130, U+132-151, U+154-24F, U+1E00-1EFF'
const four = (name, ext) => [400, 700].flatMap(weight => ['normal', 'italic'].flatMap(style => {
    const file = `${name}-${weight}${style === 'italic' ? 'i' : ''}`
    return [{ file, weight, style }, ...ext ? [{ file: `${file}-ext`, weight, style, range: EXTENDED }] : []]
}))
/** `files`: what the server plugin holds; a font without files is one that every device has. */
export const FONTS = {
    book: { name: 'The book’s own' },
    literata: { name: 'Literata (made for reading)', family: 'GRA Literata', like: 'Georgia, serif',
        files: ['normal', 'italic'].flatMap(style => { const f = `literata${style === 'italic' ? '-i' : ''}`; return [{ file: f, weight: '200 900', style }, { file: `${f}-ext`, weight: '200 900', style, range: EXTENDED }] }) },
    atkinson: { name: 'Atkinson Hyperlegible (clear letters)', family: 'GRA Atkinson', like: 'Verdana, sans-serif', files: four('atkinson', true) },
    dyslexic: { name: 'OpenDyslexic (dyslexia-friendly)', family: 'GRA OpenDyslexic', like: 'Verdana, sans-serif', files: four('dyslexic', false) },
    sans: { name: 'Plain sans-serif', like: 'system-ui, "Segoe UI", Roboto, sans-serif' },
}

/** @param {(file:string)=>string|undefined} [urlFor]  where a file is by now; until it is there the device's own font stands in */
export function fontCss(font, urlFor = () => undefined) {
    const f = Object.hasOwn(FONTS, font) ? FONTS[font] : null
    if (!f?.like) return ''
    const faces = f.files ? f.files.filter(x => urlFor(x.file)).map(x => `@font-face { font-family: "${f.family}"; font-style: ${x.style}; font-weight: ${x.weight}; font-display: swap; src: url("${urlFor(x.file)}") format("woff2");${x.range ? ` unicode-range: ${x.range};` : ''} }`).join('\n') : ''
    // code keeps its even letters, formulas and drawings their signs
    return `${faces}
    html body, body :not(pre, pre *, code, code *, kbd, samp, tt, math, math *, svg *) { font-family: ${faces ? `"${f.family}", ` : ''}${f.like} !important; }`
}

// ---------------------------------------------------------------- night
export const isTime = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const minutes = v => +v.slice(0, 2) * 60 + +v.slice(3)

/** Is it night, by the clock ("from" may be later than "to": it then runs over midnight) or by the device's own dark mode? */
export function isNight({ night, nightFrom, nightTo }, { now = new Date(), dark = false } = {}) {
    if (night === 'device') return dark
    if (night !== 'clock') return false
    const m = now.getHours() * 60 + now.getMinutes(), a = minutes(nightFrom), b = minutes(nightTo)
    return a <= b ? m >= a && m < b : m >= a || m < b
}

// ---------------------------------------------------------------- the spoken sentence
export const SPOKEN = { gold: null, ...MARKERS } // gold: made for each theme
/** The word within it: always filled, and with dark letters, so that it stands out from the sentence in every theme. */
export function wordCss({ words, wordColor }, theme) {
    if (!words) return ''
    return `::highlight(gra-word) { background-color: ${SPOKEN[wordColor] ?? (theme.chrome === 'dark' ? '#e9c46a' : '#e3a92f')}; color: #101210; }
    @media (forced-colors: active) { ::highlight(gra-word) { background-color: HighlightText; color: Highlight; } }`
}
/** The look of the spoken sentence. Uncertain matches stay weaker than certain ones in every style. */
export function spokenCss({ spokenColor, spokenStyle }, theme) {
    const strong = SPOKEN[spokenColor] ?? (theme.chrome === 'dark' ? '#dab765' : '#a9791c')
    const soft = SPOKEN[spokenColor] ? `${SPOKEN[spokenColor]}${theme.chrome === 'dark' ? '59' : '66'}` : theme.hl
    const line = style => `text-decoration: underline ${style} 3px ${strong} !important; text-decoration-skip-ink: none; text-underline-offset: .2em;`
    return spokenStyle === 'line' ? `
    .-epub-media-overlay-active, .gra-active { background-color: transparent !important; color: inherit !important; ${line('solid')} }
    .gra-active.gra-uncertain { ${line('dotted')} }
    ::highlight(gra-active) { ${line('solid')} }` : `
    .-epub-media-overlay-active, .gra-active { background-color: ${soft} !important; color: inherit !important; border-radius: .18em;
      box-decoration-break: clone; -webkit-box-decoration-break: clone; }
    .gra-active.gra-uncertain { background-color: transparent !important; text-decoration: underline 2px ${soft}; text-underline-offset: .18em; }
    ::highlight(gra-active) { background-color: ${soft}; }
    @media (forced-colors: active) { /* high contrast: the system takes every background away, and gives two colors for this */
      .-epub-media-overlay-active, .gra-active { forced-color-adjust: none; background-color: Highlight !important; color: HighlightText !important; }
      .gra-active.gra-uncertain { background-color: Canvas !important; color: CanvasText !important; text-decoration-color: Highlight; }
      ::highlight(gra-active) { background-color: Highlight; color: HighlightText; }
    }`
}
