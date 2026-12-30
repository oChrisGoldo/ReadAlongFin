// SMIL 3.0 clock values, as used by EPUB 3 Media Overlays (clipBegin / clipEnd).
// https://www.w3.org/TR/SMIL3/smil-timing.html#q22
//
//   Full clock:    hh:mm:ss[.fraction]     e.g. 5:34:31.396
//   Partial clock: mm:ss[.fraction]        e.g. 03:11.7
//   Timecount:     n[.fraction][metric]    metric = h | min | s | ms, default s
//
// Returns seconds as a finite number, or null when the value is missing or malformed.

const FULL = /^(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/
const PARTIAL = /^([0-5]?\d):([0-5]\d(?:\.\d+)?)$/
const TIMECOUNT = /^(\d+(?:\.\d+)?|\.\d+)(h|min|s|ms)?$/

const METRIC = { h: 3600, min: 60, s: 1, ms: 0.001 }

export function parseClock(value) {
    if (value == null) return null
    const str = String(value).trim()
    if (!str) return null
    let m = FULL.exec(str)
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3]
    m = PARTIAL.exec(str)
    if (m) return +m[1] * 60 + +m[2]
    m = TIMECOUNT.exec(str)
    if (m) return +m[1] * METRIC[m[2] ?? 's']
    return null
}

export function formatClock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 0
    const s = Math.floor(seconds)
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const ss = String(s % 60).padStart(2, '0')
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
