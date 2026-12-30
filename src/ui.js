// Reader chrome (shadow DOM, so Jellyfin and theme CSS cannot leak in or out).
// The colors: gold #dab765, ivory #f5f3ec, deep green-black #101210.

import { MARKERS } from './marks.js'
import { FONTS, SPOKEN, fontCss, spokenCss, wordCss } from './comfort.js'
import { BOOSTS } from './boost.js'

export const THEMES = {
    paper: { bg: '#fbf8f1', fg: '#24211b', link: '#7a5a14', hl: 'rgba(218,183,101,.42)', chrome: 'light' },
    sepia: { bg: '#f1e4c8', fg: '#3b2f1e', link: '#6b4a12', hl: 'rgba(181,128,38,.32)', chrome: 'light' },
    night: { bg: '#101210', fg: '#e9e5da', link: '#dab765', hl: 'rgba(218,183,101,.30)', chrome: 'dark' },
    black: { bg: '#000000', fg: '#d8d4c8', link: '#dab765', hl: 'rgba(218,183,101,.28)', chrome: 'dark' },
}

export const SPEEDS = [0.5, 0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6, 1.75, 1.9, 2, 2.25, 2.5, 3, 3.5]
export const SKIPS = [5, 10, 15, 20, 30, 45, 60]

const ICONS = {
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    toc: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor"/>',
    pause: '<path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none"/>',
    moon: '<path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7z"/>',
    prevSentence: '<path d="M14 7l-5 5 5 5"/><path d="M19 7v10"/>',
    nextSentence: '<path d="M10 7l5 5-5 5"/><path d="M5 7v10"/>',
    prevCh: '<path d="M6 5v14M18 6l-9 6 9 6z" fill="currentColor"/>',
    nextCh: '<path d="M18 5v14M6 6l9 6-9 6z" fill="currentColor"/>',
    follow: '<path d="M12 4v4M12 16v4M4 12h4M16 12h4"/><circle cx="12" cy="12" r="3"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    ribbon: '<path class="fill" d="M7 4h10v16l-5-4-5 4z"/>',
    listen: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4.5" height="6" rx="1.5"/><rect x="16.5" y="14" width="4.5" height="6" rx="1.5"/>',
    text: '<path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.500-.5 6.500 0 8.500 1.500 2-1.500 5-2 8.500-1.500V5C17 4.500 14 5 12 6.500zM12 6.500v13"/>',
    note: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
    copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 16V6a2 2 0 0 1 2-2h8"/>',
    trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
    plus: '<path d="M12 6v12M6 12h12"/>',
    minus: '<path d="M6 12h12"/>',
    chart: '<path d="M5 20v-7M12 20V5M19 20v-10"/>',
    down: '<path d="M7 10l5 5 5-5"/>',
}
export const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`
/** The round arrow with the number of seconds in it. */
export const skipIcon = seconds => {
    const back = seconds < 0
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${back ? '<path d="M11 5L6 8.5 11 12"/><path d="M6.5 8.5H14a5 5 0 1 1 0 10H9"/>' : '<path d="M13 5l5 3.5L13 12"/><path d="M17.5 8.5H10a5 5 0 1 0 0 10h5"/>'}<text x="${back ? 13.6 : 10.4}" y="16.6" font-size="6.5" text-anchor="middle" fill="currentColor" stroke="none" font-family="sans-serif">${Math.abs(seconds)}</text></svg>`
}

export const CHROME_CSS = `
:host { all: initial; position: fixed; inset: 0; z-index: 2147483000; display: block;
  font: 15px/1.4 Montserrat, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
.root { position: absolute; inset: 0; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; grid-template-columns: minmax(0, 1fr);
  background: var(--bg); color: var(--fg); transition: background .2s, color .2s; }
.root[data-chrome=light] { --overlayer-highlight-opacity: .45; --overlayer-highlight-blend-mode: multiply; }
.root[data-chrome=dark] { --overlayer-highlight-opacity: .5; --overlayer-highlight-blend-mode: screen; }
.root[data-chrome=dark] { --solid: #171a17; --panel: rgba(16,18,16,.96); --line: #2a3a2f; --muted: #a9a594; --accent: #dab765; --btn: rgba(255,255,255,.06); }
.root[data-chrome=light] { --solid: #fffdf7; --panel: rgba(255,253,247,.97); --line: #e2dccb; --muted: #6d6656; --accent: #8a6514; --btn: rgba(0,0,0,.05); }
header, footer { background: var(--panel); border-color: var(--line); z-index: 2; }
footer { position: relative; }
header { display: flex; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--line);
  padding-top: max(6px, env(safe-area-inset-top)); }
header .titles { flex: 1; min-width: 0; padding: 0 8px; }
header .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
header .chapter { font-size: 12.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
button { font: inherit; color: inherit; background: transparent; border: 0; border-radius: 8px; cursor: pointer;
  min-width: 40px; height: 40px; display: inline-grid; place-items: center; padding: 0 8px; }
button:hover { background: var(--btn); }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button[aria-pressed=true] { color: var(--accent); }
button[aria-pressed=true] .fill { fill: currentColor; }
button:disabled { opacity: .35; cursor: default; }
[hidden] { display: none !important; }
button svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.stage { position: relative; min-height: 0; }
foliate-view { position: absolute; inset: 0; display: block; }
.ruler { position: absolute; inset: 0; z-index: 1; pointer-events: none; background: var(--bg); opacity: .8; }
.dim { position: absolute; inset: 0; z-index: 9; pointer-events: none; background: #000; }
.awake { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; opacity: 0; pointer-events: none; }
.turn { position: absolute; top: 0; bottom: 0; width: 44px; z-index: 1; opacity: 0; transition: opacity .15s; }
.turn:hover, .turn:focus-visible { opacity: .8; }
.turn.prev { left: 0; } .turn.next { right: 0; }
.resume { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 3;
  background: var(--accent); color: #101210; font-weight: 600; border-radius: 999px; min-height: 40px; height: auto; padding: 6px 18px;
  width: max-content; max-width: calc(100vw - 24px);
  box-shadow: 0 6px 20px rgba(0,0,0,.25); }
.resume.up { bottom: 60px; }
.root[data-view=listen] .resume { z-index: 5; }
.end-card { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 5; width: min(420px, calc(100vw - 20px)); padding: 12px 14px 14px; border-radius: 14px; background: var(--solid);
  border: 1px solid var(--accent); box-shadow: 0 10px 40px rgba(0,0,0,.35); }
.end-card strong { display: block; padding-right: 40px; font-size: 16px; } .end-card p { margin: 4px 0 0; color: var(--muted); font-size: 14px; } .end-card p:empty { display: none; }
.end-card div { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; } .end-card div:not(:has(button:not([hidden]))) { display: none; }
.end-card div button { border: 1px solid var(--line); padding: 8px 14px; height: auto; min-height: 42px; overflow-wrap: anywhere; } .end-card .go { background: var(--accent); color: #101210; font-weight: 600; border-color: transparent; flex: 1 1 auto; }
.end-card .x { position: absolute; top: 6px; right: 6px; }
.resume.top { bottom: auto; top: 14px; background: var(--panel); color: var(--fg); border: 1px solid var(--accent); }
footer { border-top: 1px solid var(--line); padding: 6px 10px; padding-bottom: max(6px, env(safe-area-inset-bottom)); }
.scrub { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.scrub input { flex: 1; accent-color: var(--accent); }
.controls { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; column-gap: 8px; }
.controls > div { display: flex; align-items: center; gap: 4px; }
.controls .end { justify-content: flex-end; }
.sleep { grid-auto-flow: column; gap: 6px; font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sleep span:empty { display: none; }
.controls .play { width: 52px; height: 52px; border-radius: 50%; background: var(--accent); color: #101210; }
.controls .play svg { width: 26px; height: 26px; }
/* with an arrow of our own: Safari paints its own white field otherwise, under the light letters of a dark theme */
select { font: inherit; color: inherit; appearance: none; -webkit-appearance: none; background: var(--btn) no-repeat; background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: right 14px top 55%, right 9px top 55%; background-size: 5px 5px; border: 1px solid var(--line); border-radius: 8px; height: 34px; padding: 0 24px 0 9px; text-overflow: ellipsis; }
.status, .time-left { font-size: 12px; color: var(--muted); min-height: 17px; text-align: center; font-variant-numeric: tabular-nums; }
.status:empty { display: none; }
.menu { position: absolute; bottom: calc(100% + 8px); left: 10px; z-index: 6; display: grid; min-width: 190px; padding: 6px; border-radius: 12px;
  background: var(--solid); border: 1px solid var(--line); box-shadow: 0 10px 40px rgba(0,0,0,.3); }
.menu h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 6px 10px; }
.menu button { justify-content: start; place-items: center start; padding: 0 10px; }
.panel { position: absolute; grid-area: 2 / 1 / 3 / -1; top: 0; bottom: 0; width: min(400px, 92vw); background: var(--solid); border: 1px solid var(--line);
  z-index: 5; overflow: auto; overscroll-behavior: contain; padding: 12px 14px; box-shadow: 0 10px 40px rgba(0,0,0,.3); }
.panel.left { left: 0; border-left: 0; } .panel.right { right: 0; border-right: 0; }
.panel h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 6px 0 10px; }
.panel.toc { padding: 0; display: grid; grid-template-rows: auto minmax(0, 1fr); overflow: hidden; }
.tabs { display: flex; border-bottom: 1px solid var(--line); padding: 4px 8px 0; }
.tabs button { flex: 1; border-radius: 8px 8px 0 0; border-bottom: 2px solid transparent; height: 44px; font-weight: 600; font-size: 14px; color: var(--muted); }
.tabs button[aria-selected=true] { color: var(--accent); border-bottom-color: var(--accent); }
.tab { overflow: auto; overscroll-behavior: contain; padding: 10px 12px max(12px, env(safe-area-inset-bottom)); }
.tab .hint { color: var(--muted); font-size: 13.5px; margin: 10px 4px; }
.marks-list { list-style: none; margin: 0; padding: 0; }
.marks-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; border-bottom: 1px solid var(--line); padding: 4px 0; }
.marks-list .go { display: grid; justify-items: start; text-align: start; gap: 3px; height: auto; padding: 8px 8px 8px 12px; border-left: 4px solid var(--c, transparent); border-radius: 4px 8px 8px 4px; }
.marks-list .words { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; font-size: 14px; }
.marks-list .note { font-size: 14px; font-style: italic; white-space: pre-wrap; overflow-wrap: anywhere; }
.marks-list small, .results small, .toc small { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.marks-list .tools { display: grid; }
.marks-list .tools svg { width: 18px; height: 18px; }
.wide { width: 100%; border: 1px solid var(--line); margin: 14px 0 4px; }
.search-form { display: flex; gap: 6px; }
input[type=search], textarea { font: inherit; color: inherit; background: var(--btn); border: 1px solid var(--line); border-radius: 8px; padding: 9px 10px; width: 100%; min-width: 0; }
input[type=search] { font-size: 16px; } textarea { font-size: 16px; resize: vertical; min-height: 96px; display: block; } /* below 16px iPhones zoom in */
.results h3 { font-size: 12.5px; color: var(--muted); margin: 14px 4px 2px; }
.results button { display: block; width: 100%; height: auto; text-align: start; padding: 8px; font-size: 14px; border-bottom: 1px solid var(--line); border-radius: 0; }
.results mark { background: #dab765; color: #101210; border-radius: 3px; padding: 0 2px; }
.toc a small { float: right; margin-left: 8px; }
.who-find { margin-bottom: 6px; } .who-list h3 { font-size: 12.5px; color: var(--muted); margin: 14px 4px 2px; }
.person { padding: 10px 4px; font-size: 14px; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; } .person:last-child { border-bottom: 0; }
.person b { font-size: 16px; } .person small { color: var(--muted); font-size: 12.5px; } .person p { margin: 4px 0 0; }
.person details { margin-top: 6px; } .person summary { cursor: pointer; color: var(--accent); padding: 6px 0; } .person ul { margin: 0; padding-left: 18px; } .person li { margin: 5px 0; }
.meaning .person { padding: 0 0 8px; margin-bottom: 8px; }
.ribbon { position: absolute; top: 0; right: 18px; z-index: 1; width: 18px; height: 30px; pointer-events: none; background: var(--accent); clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 76%, 0 100%); }
.sheet, .note-editor { position: absolute; z-index: 7; background: var(--solid); border: 1px solid var(--line); box-shadow: 0 10px 40px rgba(0,0,0,.35); border-radius: 14px; width: min(400px, calc(100vw - 16px)); }
.sheet { padding: 10px 12px; display: grid; gap: 8px; max-height: min(60vh, 460px); overflow: auto; overscroll-behavior: contain; }
.sheet .quote { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.sheet .quote p { margin: 0; font-size: 13.5px; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sheet .quote div { display: flex; }
.sheet .colors { display: flex; align-items: center; gap: 8px; }
.sheet .colors button[data-color] { width: 44px; height: 44px; padding: 0; }
.sheet .colors button[data-color]::before { content: ""; width: 30px; height: 30px; border-radius: 50%; background: var(--c); }
.sheet .colors button[aria-pressed=true]::before { outline: 3px solid var(--fg); outline-offset: 2px; }
.sheet .colors .end { margin-left: auto; }
.sheet .acts { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 4px; }
.sheet .acts button { height: 58px; font-size: 12px; gap: 2px; align-content: center; padding: 0 2px; background: var(--btn); line-height: 1.15; }
.sheet .own-note { margin: 0; font-style: italic; font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.meaning { border-top: 1px solid var(--line); padding-top: 8px; font-size: 14px; }
.meaning b { font-size: 16px; } .meaning i { color: var(--muted); } .meaning ol { margin: 2px 0 6px; padding-left: 20px; }
.note-editor { padding: 12px; display: grid; gap: 8px; top: 10px; left: 50%; transform: translateX(-50%); grid-row: 2 / 3; grid-column: 1 / -1; }
.note-editor .quote { margin: 0; font-size: 13.5px; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.note-editor .row2 { display: flex; justify-content: flex-end; gap: 8px; }
.note-editor .row2 button { padding: 0 16px; border: 1px solid var(--line); }
.note-editor .row2 [type=submit] { background: var(--accent); color: #101210; font-weight: 600; border-color: transparent; }
@media (max-width: 620px) {
  .sheet { left: 0 !important; right: 0; width: auto; top: auto !important; bottom: 0; border-radius: 16px 16px 0 0; border-width: 1px 0 0; padding-bottom: max(12px, env(safe-area-inset-bottom)); }
  .sheet[data-at=top] { bottom: auto; top: 0 !important; border-radius: 0 0 16px 16px; border-width: 0 0 1px; padding-top: max(10px, env(safe-area-inset-top)); }
}
/* the listening screen: the same controls, large, with the cover in place of the page */
.listen { position: absolute; inset: 0; z-index: 4; background: var(--bg); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 12px 20px; text-align: center; overflow: hidden; }
.listen .cover { position: relative; flex: 1 1 0; min-height: 0; width: 100%; max-height: 460px; }
.listen .cover > * { position: absolute; inset: 0; margin: auto; }
.listen .cover img { max-width: min(100%, 420px); max-height: min(100%, 420px); border-radius: 10px; box-shadow: 0 8px 26px rgba(0,0,0,.35); }
.listen .cover .no-image { height: min(100%, 60vw, 300px); aspect-ratio: 1; border-radius: 10px; display: grid; place-items: center; padding: 16px; background: #1a201b; color: #dab765; border: 1px solid #dab765; font-size: 20px; font-weight: 600; overflow: hidden; }
.listen .about { width: 100%; max-width: 560px; }
.listen .name { font-size: 20px; font-weight: 700; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.listen .by { color: var(--muted); font-size: 14px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.listen .which { max-width: 100%; margin-top: 10px; height: 48px; padding: 0 18px; border: 1px solid var(--line); border-radius: 999px; font-size: 16px; font-weight: 600; grid-auto-flow: column; gap: 6px; }
.listen .which span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.root:not([data-view=listen]) .listen-only { display: none; }
.root[data-view=listen] foliate-view { visibility: hidden; }
.root[data-view=listen] :is(.turn, .ruler, .ribbon, .sentence, .follow-btn, [data-act=resume]) { display: none; }
.root[data-view=listen] .panel { grid-row-end: -1; }
.root[data-view=listen] header .titles { visibility: hidden; }
.root[data-view=listen] footer { background: var(--bg); border-color: transparent; padding: 6px 14px max(18px, env(safe-area-inset-bottom)); display: grid; justify-items: center; align-content: center; gap: 8px; }
.root[data-view=listen] footer > :not(.menu) { width: 100%; max-width: 560px; }
.root[data-view=listen] .scrub { font-size: 14px; } .root[data-view=listen] .scrub input { height: 34px; }
.root[data-view=listen] .controls { grid-template-columns: 1fr 1fr; row-gap: 14px; }
.root[data-view=listen] .controls .main { grid-column: 1 / -1; grid-row: 1; justify-content: center; gap: min(8px, 1.2vw); }
.root[data-view=listen] .main button { width: min(68px, 16vw); height: min(68px, 16vw); border-radius: 50%; }
.root[data-view=listen] .main button svg { width: 38px; height: 38px; }
.root[data-view=listen] .main .play { width: min(96px, 23vw); height: min(96px, 23vw); }
.root[data-view=listen] .main .play svg { width: 50px; height: 50px; }
.root[data-view=listen] :is(.sleep, .big, .controls select) { height: 52px; min-width: 64px; font-size: 16px; background-color: var(--btn); border: 1px solid var(--line); border-radius: 12px; }
.root[data-view=listen] .time-left { font-size: 13.5px; }
@media (orientation: landscape) and (max-height: 560px) {
  .root[data-view=listen] { grid-template: auto minmax(0, 1fr) / minmax(0, 1fr) minmax(0, 1.25fr); }
  .root[data-view=listen] header { grid-column: 1 / -1; padding-top: 2px; padding-bottom: 2px; }
  .root[data-view=listen] .listen { padding: 6px 14px; gap: 8px; }
  .root[data-view=listen] .listen .cover .no-image { font-size: 14px; }
  .root[data-view=listen] .listen .name { font-size: 16px; -webkit-line-clamp: 1; } .listen .by { font-size: 12.5px; }
  .root[data-view=listen] .listen .which { margin-top: 6px; height: 44px; }
  .root[data-view=listen] .main button { width: min(68px, 9vw); height: min(68px, 9vw); }
  .root[data-view=listen] .main .play { width: min(92px, 12vw); height: min(92px, 12vw); }
  .root[data-view=listen] footer { padding-bottom: 8px; gap: 4px; } .root[data-view=listen] .controls { row-gap: 8px; }
}
.toc ol { list-style: none; margin: 0; padding: 0; } .toc ol ol { padding-left: 14px; }
.toc a { display: block; padding: 8px 6px; border-radius: 6px; color: inherit; text-decoration: none; }
.toc a:hover, .toc a[aria-current=true] { background: var(--btn); color: var(--accent); }
.toc .narr::after { content: " ♪"; color: var(--accent); }
.row { display: grid; grid-template-columns: 110px minmax(0, 1fr); align-items: center; gap: 8px; margin: 10px 0; }
.row input[type=range], .row input[type=checkbox] { accent-color: var(--accent); }
.row input[type=checkbox] { justify-self: start; width: 20px; height: 20px; margin: 4px 0; }
.note-line { margin: -6px 0 10px 118px; font-size: 13px; color: var(--muted); }
.settings .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.settings .top button { grid-auto-flow: column; gap: 6px; height: 36px; font-size: 13.5px; font-weight: 600; border: 1px solid var(--line); } .settings .top svg { width: 18px; height: 18px; }
.row input[type=time], .row input[type=number] { font: inherit; color: inherit; background: var(--btn); border: 1px solid var(--line); border-radius: 8px; height: 34px; padding: 0 6px; }
.root[data-chrome=dark] :is(.panel, footer, .note-editor) { color-scheme: dark; }
.row .times { display: flex; align-items: center; gap: 6px; } .row input[type=time] { min-width: 0; } .row input[type=time]::-webkit-calendar-picker-indicator { display: none; }
.row select { min-width: 0; max-width: 100%; }
.swatches { display: flex; flex-wrap: wrap; gap: 6px; }
.swatches button { width: 40px; padding: 0; }
.swatches button::before { content: ""; width: 26px; height: 26px; border-radius: 50%; background: var(--c); }
.swatches button[aria-pressed=true]::before { outline: 3px solid var(--fg); outline-offset: 2px; }
.history .head { display: flex; align-items: center; gap: 6px; margin: -4px -6px 8px; }
.history p { margin: 0 0 6px; } .history .hint { color: var(--muted); font-size: 13.5px; } .history h2 { margin-top: 22px; }
.history .hero { font-size: 30px; font-weight: 700; line-height: 1.15; }
.columns { display: flex; align-items: stretch; gap: 2px; height: 132px; border-bottom: 1px solid var(--line); margin: 12px 0 26px; }
.column { flex: 1; min-width: 0; height: 100%; padding: 0; border-radius: 4px; position: relative; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; }
.column b { font-size: 11.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
.column i { width: min(22px, 70%); height: calc(var(--h) * 104px); min-height: 3px; background: var(--accent); opacity: .55; border-radius: 4px 4px 0 0; }
.column.now i, .column:is(:hover, :focus-visible) i { opacity: 1; } .column i.none { min-height: 0; height: 0; }
.column span { position: absolute; top: calc(100% + 4px); font-size: 11.5px; color: var(--muted); white-space: nowrap; } .column.now span { color: var(--fg); font-weight: 600; }
.column:disabled { opacity: .5; }
.history .says { font-size: 13.5px; color: var(--muted); min-height: 19px; }
.history .year { display: flex; align-items: center; justify-content: space-between; margin-top: 22px; } .history .year h2 { margin: 0; }
.history .goal { display: flex; align-items: baseline; gap: 10px; }
.history .goal input { font: inherit; font-weight: 600; color: inherit; background: var(--btn); border: 1px solid var(--line); border-radius: 8px; height: 38px; width: 74px; padding: 0 8px; font-size: 16px; }
.goal-bar { height: 8px; border-radius: 4px; background: var(--btn); overflow: hidden; margin: 8px 0; } .goal-bar i { display: block; height: 100%; width: calc(var(--w) * 100%); background: var(--accent); border-radius: 4px; }
.finished { list-style: none; margin: 8px 0; padding: 0; } .finished li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
.finished span { display: block; overflow-wrap: anywhere; } .finished small { color: var(--muted); font-size: 12.5px; } .finished svg { width: 18px; height: 18px; }
.themes { display: flex; flex-wrap: wrap; gap: 8px; }
.themes button { width: 44px; height: 44px; border: 2px solid var(--line); border-radius: 50%; }
.themes button[aria-pressed=true] { border-color: var(--accent); }
.loading { position: absolute; inset: 0; display: grid; place-items: center; z-index: 6; background: var(--bg); color: var(--muted); }
.loading > div { display: grid; justify-items: center; gap: 14px; }
.loading button { border: 1px solid var(--line); padding: 0 16px; }
.error { color: #c0392b; }
@media (max-width: 620px) {
  .controls { grid-template-columns: 1fr 1fr; row-gap: 2px; }
  .controls .main { grid-column: 1 / -1; grid-row: 1; justify-content: center; gap: 10px; }
  .controls .play { width: 48px; height: 48px; }
}
@media (prefers-reduced-motion: reduce) { .root { transition: none; } }
`

/** @param {(file:string)=>string|undefined} [fontUrl]  see fontCss() */
export function contentCss({ theme, fontScale, lineHeight, justify, font, spokenColor, spokenStyle, words, wordColor }, fontUrl) {
    const t = THEMES[theme] ?? THEMES.paper
    return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html { color-scheme: ${t.chrome}; }
    html, body { background: ${t.bg} !important; color: ${t.fg} !important; }
    body { font-size: ${Math.round(fontScale * 100)}% !important; }
    p, li, blockquote, dd, div, span { line-height: ${lineHeight} !important; }
    p { text-align: ${justify ? 'justify' : 'start'}; hyphens: auto; }
    a:any-link { color: ${t.link} !important; }
    img, svg, video { max-width: 100%; height: auto; }
    /* fixed-width blocks from print-minded books must not run off a phone page */
    div, section, article, figure, blockquote, p, pre, table, ul, ol, dl, h1, h2, h3, h4, h5, h6 { max-width: 100% !important; }
    pre { white-space: pre-wrap; }
    ${fontCss(font, fontUrl)}
    ${spokenCss({ spokenColor, spokenStyle }, t)}
    ${wordCss({ words, wordColor }, t)}
    [data-gra-seekable] { cursor: pointer; }
    `
}

export function buildChrome(shadow, { title }) {
    shadow.innerHTML = `
    <style>${CHROME_CSS}</style>
    <div class="root" part="root" data-chrome="light">
      <header>
        <button data-act="close" title="Close (Esc)" aria-label="Close reader">${icon('close')}</button>
        <button data-act="toc" title="Contents, notes and search" aria-label="Contents, notes and search" aria-pressed="false">${icon('toc')}</button>
        <div class="titles"><div class="title"></div><div class="chapter" aria-live="polite"></div></div>
        <button data-act="bookmark" title="Bookmark (B)" aria-label="Bookmark" aria-pressed="false">${icon('ribbon')}</button>
        <button class="narr-only text-only" data-act="view" title="Listening screen (T)" aria-label="Listening screen">${icon('listen')}</button>
        <button data-act="settings" title="Display" aria-label="Display settings" aria-pressed="false">${icon('settings')}</button>
      </header>
      <div class="stage">
        <div class="ribbon" hidden></div>
        <div class="listen" hidden>
          <div class="cover"></div>
          <div class="about"><div class="name"></div><div class="by"></div>
            <button class="which" data-act="toc" title="Chapters" aria-label="Chapters"><span></span>${icon('down')}</button></div>
        </div>
        <div class="ruler" hidden></div>
        <button class="turn prev" data-act="prevPage" aria-label="Previous page">${icon('left')}</button>
        <button class="turn next" data-act="nextPage" aria-label="Next page">${icon('right')}</button>
        <button class="resume" data-act="resume" hidden>Return to narration</button>
        <button class="resume top" data-act="undo" hidden></button>
        <button class="resume up" data-act="keepPlaying" hidden></button>
        <div class="end-card" role="region" aria-label="End of the book" hidden><button class="x" data-act="endClose" title="Close" aria-label="Close">${icon('close')}</button><strong></strong><p></p>
          <div><button class="go" data-act="openNext"></button><button data-act="notFinished">Not finished</button></div></div>
        <div class="loading" role="status"><div><span>Opening book…</span><button data-act="standard" hidden>Use the standard reader</button></div></div>
      </div>
      <nav class="panel left toc" hidden aria-label="Contents, notes and search">
        <div class="tabs" role="tablist"><button role="tab" data-tab="contents" aria-selected="true">Contents</button><button role="tab" data-tab="marks" aria-selected="false">Notes</button><button class="text-only" role="tab" data-tab="search" aria-selected="false">Search</button><button class="who-tab" role="tab" data-tab="who" aria-selected="false" hidden>People</button></div>
        <div class="tab toc-list" data-for="contents"></div>
        <div class="tab" data-for="marks" hidden><ul class="marks-list"></ul><p class="hint marks-hint"></p><button class="wide" data-act="export" hidden>Save as a text file</button></div>
        <div class="tab" data-for="search" hidden><form class="search-form" role="search"><input type="search" enterkeyhint="search" autocomplete="off" placeholder="Words in this book" aria-label="Search in this book"></form><p class="hint found" role="status"></p><div class="results"></div></div>
        <div class="tab" data-for="who" hidden><input type="search" class="who-find" autocomplete="off" placeholder="A name" aria-label="Find somebody" hidden><div class="who-list"></div><button class="wide who-all" type="button"></button><p class="hint">Up to your place in the book, so nothing is given away. Written by a language model that read the book at home; it can be wrong. Hold a finger on a name in the text to see who it is.</p></div>
      </nav>
      <section class="panel right settings" hidden aria-label="Display settings">
          <div class="top"><h2>Display</h2><button class="history-only" data-act="history" hidden>${icon('chart')}Reading history</button></div>
          <div class="row"><span class="theme-label">Theme</span><div class="themes"></div></div>
          <label class="row"><span>Night theme</span><select name="night"><option value="off">Never</option><option value="clock">By the clock</option><option value="device">When this device is dark</option></select></label>
          <div class="row night-clock"><span>Night is from</span><div class="times"><input type="time" name="nightFrom" aria-label="Night begins at" required>to<input type="time" name="nightTo" aria-label="Night ends at" required></div></div>
          <label class="row"><span>Brightness</span><input type="range" name="brightness" min="0.3" max="1" step="0.05"></label>
          <label class="row text-only"><span>Font</span><select name="font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}">${f.name}</option>`).join('')}</select></label>
          <label class="row text-only"><span>Text size</span><input type="range" name="fontScale" min="0.8" max="2" step="0.05"></label>
          <label class="row text-only"><span>Line spacing</span><input type="range" name="lineHeight" min="1.2" max="2.2" step="0.05"></label>
          <label class="row text-only"><span>Margins</span><input type="range" name="margin" min="0" max="12" step="1"></label>
          <label class="row text-only"><span>Layout</span><select name="flow"><option value="paginated">Pages</option><option value="scrolled">Scroll</option></select></label>
          <label class="row text-only"><span>Columns</span><select name="columns"><option value="1">One</option><option value="2">Two (wide screens)</option></select></label>
          <label class="row text-only"><span>Justify text</span><input type="checkbox" name="justify"></label>
          <label class="row text-only"><span>Reading ruler</span><input type="checkbox" name="ruler" title="Everything but the current lines fades"></label>
          <h2 class="narr-only text-only">Spoken sentence</h2>
          <div class="row narr-only text-only"><span>Color</span><div class="swatches" role="group" aria-label="Color of the spoken sentence">${Object.entries(SPOKEN).map(([n, c]) => `<button type="button" data-spoken="${n}" style="--c:${c ?? '#dab765'}" title="${n[0].toUpperCase() + n.slice(1)}" aria-label="${n}" aria-pressed="false"></button>`).join('')}</div></div>
          <label class="row narr-only text-only"><span>Style</span><select name="spokenStyle"><option value="fill">Background</option><option value="line">Underline</option></select></label>
          <label class="row narr-only text-only words-only"><span>Mark each word</span><input type="checkbox" name="words"></label>
          <div class="words-only text-only"><div class="row word-row"><span>Word color</span><div class="swatches" role="group" aria-label="Color of the spoken word">${Object.entries(SPOKEN).map(([n, c]) => `<button type="button" data-word="${n}" style="--c:${c ?? '#e3a92f'}" title="${n[0].toUpperCase() + n.slice(1)}" aria-label="${n}" aria-pressed="false"></button>`).join('')}</div></div></div>
          <h2 class="narr-only">Listening</h2>
          <label class="row narr-only"><span>Skip back</span><select name="skipBack"></select></label>
          <label class="row narr-only"><span>Skip forward</span><select name="skipFwd"></select></label>
          <label class="row narr-only boost-row"><span>Volume of this book</span><select name="boost">${BOOSTS.map((b, i) => `<option value="${b}">${['As recorded', 'Louder', 'Much louder', 'Loudest'][i]}</option>`).join('')}</select></label>
          <label class="row narr-only silence-row"><span>Shorten long pauses</span><input type="checkbox" name="skipSilence"></label>
          <p class="note-line silence-note" role="status" hidden></p>
          <label class="row narr-only"><span>Go back a little after a pause</span><input type="checkbox" name="rewind"></label>
          <label class="row narr-only"><span>Keep the screen on while it plays</span><input type="checkbox" name="awake"></label>
          <label class="row narr-only text-only"><span>Follow narration</span><input type="checkbox" name="follow"></label>
          <label class="row narr-only text-only"><span>Mark sentences</span><select name="highlight"><option value="all">All aligned text</option><option value="confident">Confident matches only</option></select></label>
      </section>
      <section class="panel right history" hidden aria-label="Reading history"></section>
      <div class="sheet" role="dialog" aria-label="Selected text" hidden>
        <div class="quote"><p></p><div><button data-do="less" title="One sentence less" aria-label="One sentence less">${icon('minus')}</button><button data-do="more" title="One sentence more" aria-label="One sentence more">${icon('plus')}</button></div></div>
        <div class="colors" role="group" aria-label="Highlight">${Object.entries(MARKERS).map(([n, c]) => `<button data-color="${n}" style="--c:${c}" title="Highlight in ${n}" aria-label="Highlight in ${n}" aria-pressed="false"></button>`).join('')}<button class="end" data-do="remove" title="Remove the highlight" aria-label="Remove the highlight">${icon('trash')}</button></div>
        <p class="own-note"></p>
        <div class="acts"><button class="narr-only" data-do="play">${icon('play')}Play from here</button><button data-do="note">${icon('note')}<span>Note</span></button><button data-do="bookmark">${icon('ribbon')}Bookmark</button><button data-do="copy">${icon('copy')}Copy</button></div>
        <div class="meaning" aria-live="polite"></div>
      </div>
      <form class="note-editor" aria-label="Note" hidden><p class="quote"></p><textarea placeholder="Your note" aria-label="Your note"></textarea><div class="row2"><button type="button" data-do="cancel">Cancel</button><button type="submit">Save</button></div></form>
      <div class="dim" aria-hidden="true" hidden></div>
      <footer hidden>
        <div class="scrub"><span class="elapsed">0:00</span>
          <input type="range" min="0" max="1000" value="0" step="1" aria-label="Narration position">
          <span class="remaining">-0:00</span></div>
        <div class="controls">
          <div>
            <select name="speed" aria-label="Playback speed for this book" title="Playback speed for this book"></select>
            <button class="sleep" data-act="sleep" title="Sleep timer" aria-label="Sleep timer" aria-haspopup="true" aria-expanded="false" aria-pressed="false">${icon('moon')}<span></span></button>
          </div>
          <div class="main">
            <button data-act="prevChapter" title="Previous chapter" aria-label="Previous chapter">${icon('prevCh')}</button>
            <button data-act="back"></button>
            <button class="play" data-act="play" title="Play (Space)" aria-label="Play">${icon('play')}</button>
            <button data-act="fwd"></button>
            <button data-act="nextChapter" title="Next chapter" aria-label="Next chapter">${icon('nextCh')}</button>
          </div>
          <div class="end">
            <button class="listen-only big" data-act="bookmark" title="Bookmark (B)" aria-label="Bookmark" aria-pressed="false">${icon('ribbon')}</button>
            <button class="sentence" data-act="prevSentence" title="Previous sentence (,)" aria-label="Previous sentence">${icon('prevSentence')}</button>
            <button class="sentence" data-act="nextSentence" title="Next sentence (.)" aria-label="Next sentence">${icon('nextSentence')}</button>
            <button class="follow-btn" data-act="follow" title="Follow narration" aria-label="Follow narration" aria-pressed="true">${icon('follow')}</button>
          </div>
        </div>
        <div class="time-left"></div>
        <div class="status" role="status" aria-live="polite"></div>
        <div class="menu" role="menu" aria-label="Sleep timer" hidden></div>
      </footer>
    </div>`
    const $ = sel => shadow.querySelector(sel)
    $('.title').textContent = title ?? ''
    const themes = $('.themes')
    for (const [name, t] of Object.entries(THEMES)) {
        const b = document.createElement('button')
        b.dataset.theme = name
        b.title = name[0].toUpperCase() + name.slice(1)
        b.setAttribute('aria-label', `${b.title} theme`)
        b.style.background = t.bg
        themes.append(b)
    }
    const speed = $('select[name=speed]')
    for (const s of SPEEDS) speed.add(new Option(`${s}×`, String(s)))
    for (const name of ['skipBack', 'skipFwd']) for (const s of SKIPS) $(`.settings [name=${name}]`).add(new Option(`${s} seconds`, String(s)))
    const status = $('.status'), timeLeft = $('.time-left')
    return {
        /** A message takes the place of the times until it is cleared. */
        say(text) { status.textContent = text; timeLeft.hidden = !!text },
        timeLeft, menu: $('.menu'), sleep: $('[data-act=sleep]'), undo: $('[data-act=undo]'), keepPlaying: $('[data-act=keepPlaying]'),
        root: $('.root'), stage: $('.stage'), title: $('.title'), chapter: $('.chapter'),
        footer: $('footer'), scrub: $('.scrub input'), elapsed: $('.elapsed'), remaining: $('.remaining'),
        play: $('[data-act=play]'), follow: $('[data-act=follow]'), resume: $('[data-act=resume]'),
        status, loading: $('.loading'), standard: $('[data-act=standard]'), toc: $('.toc'), tocList: $('.toc-list'),
        settings: $('.settings'), speed, themes,
        tabs: $('.tabs'), marksList: $('.marks-list'), marksHint: $('.marks-hint'), exportBtn: $('[data-act=export]'),
        searchForm: $('.search-form'), found: $('.found'), results: $('.results'), ribbon: $('.ribbon'),
        listen: $('.listen'), cover: $('.listen .cover'), listenName: $('.listen .name'), listenBy: $('.listen .by'), which: $('.which span'),
        whoTab: $('.who-tab'), whoList: $('.who-list'), whoFind: $('.who-find'), whoAll: $('.who-all'),
        sheet: $('.sheet'), noteEditor: $('.note-editor'), ruler: $('.ruler'), dim: $('.dim'), history: $('.history'), silenceNote: $('.silence-note'), endCard: $('.end-card'), swatches: $('.swatches'), wordSwatches: $('.word-row .swatches'), wordRow: $('.word-row'), themeLabel: $('.theme-label'), nightClock: $('.night-clock'),
        all: sel => [...shadow.querySelectorAll(sel)], btn: act => $(`[data-act=${act}]`), field: name => $(`.settings [name=${name}]`),
    }
}
