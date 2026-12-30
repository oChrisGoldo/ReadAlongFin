// Diagnostic: are the words spoken when the read-along says? Speech recognition listens to places all over the book and
// says on its own when it heard each word.
//   node test/diagnostics/words-check.mjs <read-along.epub> <audiobook root> <python.exe with faster-whisper> [places]
import { spawnSync } from 'node:child_process'
import { openAsBlob } from 'node:fs'
import { join, posix } from 'node:path'
import { BlobReader, TextWriter, ZipReader, configure } from '@zip.js/zip.js'
import { DOMParser } from '@xmldom/xmldom'
import { JELLYFIN } from '../../paths.mjs'
import { unpackWords } from '../../src/words.js'
import { textsOf } from '../../pipeline/words.js'
configure({ useWebWorkers: false })
const [file, root, python, places = '40'] = process.argv.slice(2), LONG = 12
const files = new Map((await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()).map(e => [e.filename, e])), read = p => files.get(p).getData(new TextWriter())
const map = JSON.parse(await read('META-INF/gold-readalong.json')), all = [], flat = s => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '')
for (const name of [...files.keys()].filter(n => n.startsWith('META-INF/words/'))) {
    const s = unpackWords(await read(name)), page = new DOMParser({ onError() { } }).parseFromString(await read(name.slice(15, -5)), 'application/xhtml+xml'), texts = textsOf(page, id => s.has(id))
    for (const [id, { words }] of s) for (const w of words) all.push({ at: w.at, text: flat(texts.get(id).slice(w.start, w.end)) })
}
all.sort((a, b) => a.at - b.at)
const sound = join(root, Object.values(map.audio)[0].file), windows = Array.from({ length: +places }, (_, i) => { const from = all[Math.floor((i + 0.5) / +places * all.length)].at; return { file: sound, from, to: from + LONG } })
const r = spawnSync(python, [join(import.meta.dirname, '../../pipeline/hear.py')], { input: JSON.stringify({ ffmpeg: join(JELLYFIN, 'ffmpeg.exe'), language: 'en', windows }), maxBuffer: 1 << 28, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } })
if (r.status) throw new Error(String(r.stderr).slice(-600))
const off = [], first = []
let heardAll = 0
for (const [i, stretches] of JSON.parse(r.stdout).entries()) {
    const mine = all.filter(w => w.at >= windows[i].from - 1 && w.at <= windows[i].to + 1)
    let from = 0
    for (const s of stretches) for (const [n, [word, at]] of s.words.entries()) {
        const t = flat(word); if (!t) continue
        heardAll++
        // the same word, close by; words such as "the" come again and again
        const near = mine.map((w, k) => ({ w, k })).filter(({ w, k }) => k >= from && w.text === t && Math.abs(w.at - at) < 1.5).sort((a, b) => Math.abs(a.w.at - at) - Math.abs(b.w.at - at))[0]
        if (!near) continue
        from = near.k; off.push(near.w.at - at); if (!n) first.push(near.w.at - at)
    }
}
const by = list => { const a = list.map(Math.abs).sort((x, y) => x - y), m = [...list].sort((x, y) => x - y)[list.length >> 1]; return `half within ${a[a.length >> 1].toFixed(2)} s, nine of ten within ${a[Math.floor(a.length * 0.9)].toFixed(2)} s, on the whole ${m >= 0 ? `${m.toFixed(2)} s late` : `${(-m).toFixed(2)} s early`}` }
console.log(`${posix.basename(file.replaceAll('\\', '/'))}: ${all.length} words with times; ${off.length} of ${heardAll} heard words found again\n  all: ${by(off)}\n  after a pause, where the recognizer is exact (${first.length}): ${by(first)}`)
