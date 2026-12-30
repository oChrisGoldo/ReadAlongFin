import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FONTS, fontCss, isNight, isTime, spokenCss } from '../../src/comfort.js'
import { linesOf, linesUnder, windowsFor } from '../../src/ruler.js'

const at = (h, m = 0) => new Date(2026, 11, 29, h, m)
test('night by the clock: over midnight, within a day, never, and always the device', () => {
    const p = { night: 'clock', nightFrom: '21:00', nightTo: '07:00' }
    assert.deepEqual([20.99, 21, 23.5, 0, 6.98, 7, 12].map(h => isNight(p, { now: at(Math.floor(h), Math.round(h % 1 * 60)) })), [false, true, true, true, true, false, false])
    const noon = { night: 'clock', nightFrom: '12:00', nightTo: '14:00' }
    assert.deepEqual([11, 12, 13, 14].map(h => isNight(noon, { now: at(h) })), [false, true, true, false])
    assert.equal(isNight({ ...p, nightTo: '21:00' }, { now: at(21) }), false)
    assert.equal(isNight({ ...p, night: 'off' }, { now: at(23), dark: true }), false)
    assert.equal(isNight({ ...p, night: 'device' }, { now: at(12), dark: true }), true)
    assert.deepEqual(['07:00', '23:59', '24:00', '7:00', '', null].map(isTime), [true, true, false, false, false, false])
})
test('fonts: the book keeps its own; ours are only named when the plugin serves them', () => {
    assert.equal(fontCss('book', f => f), ''); assert.equal(fontCss('nonsense', f => f), '')
    const css = fontCss('dyslexic', f => `/x/${f}.woff2`)
    assert.equal(css.match(/@font-face/g).length, 4); assert.match(css, /url\("\/x\/dyslexic-700i\.woff2"\)/); assert.match(css, /font-family: "GRA OpenDyslexic", Verdana/)
    assert.doesNotMatch(fontCss('dyslexic'), /@font-face|GRA/)
    for (const [k, f] of Object.entries(FONTS)) assert.ok(f.name, k)
})
test('the spoken sentence: uncertain ones are weaker in every style', () => {
    const paper = { chrome: 'light', hl: 'rgba(1,2,3,.4)' }
    assert.match(spokenCss({ spokenColor: 'gold', spokenStyle: 'fill' }, paper), /background-color: rgba\(1,2,3,\.4\)/)
    const line = spokenCss({ spokenColor: 'blue', spokenStyle: 'line' }, paper)
    assert.match(line, /underline solid 3px #4596e6/); assert.match(line, /uncertain \{ text-decoration: underline dotted/)
})

const box = (left, top, width, height = 20) => ({ left, top, right: left + width, bottom: top + height })
test('ruler: words become lines, lines columns', () => {
    const lines = linesOf([box(10, 100, 50), box(60, 98, 80, 24), box(140, 94, 8, 10), box(10, 130, 120), box(10, 160, 40), box(410, 100, 90), box(410, 130, 70)])
    assert.deepEqual(lines.map(l => [l.top, l.column, l.left, l.right]), [[94, 0, 10, 148], [130, 0, 10, 148], [160, 0, 10, 148], [100, 1, 410, 500], [130, 1, 410, 500]])
    assert.deepEqual(linesUnder(lines, [box(60, 130, 40), box(10, 160, 20)]), [1, 2])
    assert.deepEqual(linesUnder(lines, [box(420, 131, 10)]), [4])
    assert.deepEqual(linesOf([]), [])
})
test('ruler: one window per column, ending half way to the next line', () => {
    const lines = linesOf([box(10, 100, 100), box(10, 130, 100), box(10, 160, 100), box(410, 100, 90), box(410, 130, 90)])
    const [a, b] = windowsFor(lines, [2, 3])
    assert.deepEqual([a.top, a.bottom, a.left, a.right], [155, 186, 0, 120]); assert.deepEqual([b.top, b.bottom], [94, 125])
    assert.equal(windowsFor(lines, [0, 1]).length, 1)
})
