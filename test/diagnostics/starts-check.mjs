// Diagnostic: is the first line of every chapter spoken where the read-along says? Speech recognition listens to the
// first seconds of it and compares the words.
//   node test/diagnostics/starts-check.mjs <read-along.epub> <audiobook root> <python.exe with faster-whisper>
import { spawnSync } from 'node:child_process'
import { openAsBlob } from 'node:fs'
import { join, posix } from 'node:path'
import { BlobReader, TextWriter, ZipReader, configure } from '@zip.js/zip.js'
import { JELLYFIN } from '../../paths.mjs'
import { wordsOf } from '../../pipeline/starts.js'
configure({ useWebWorkers: false })
const [file, root, python] = process.argv.slice(2)
const files = new Map((await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()).map(e => [e.filename, e])), read = p => files.get(p).getData(new TextWriter())
const map = JSON.parse(await read('META-INF/gold-readalong.json')), checks = []
for (const name of [...files.keys()].filter(f => f.endsWith('.smil')).sort()) {
    const smil = await read(name), pars = [...smil.matchAll(/<par\b[^>]*epub:type="storyteller:([^"]*)">\s*<text src="([^"#]*)#([^"]*)"\/>\s*<audio src="([^"]*)" clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)].map(([, state, page, id, audio, b, e]) => ({ state, page, id, audio, b: +b, e: +e }))
    if (!pars.length) continue
    const html = await read(posix.join(posix.dirname(name), decodeURIComponent(pars[0].page))), words = id => { const m = new RegExp(`<span\\b[^>]*\\sid="${id.replace(/[.]/g, '\\.')}"[^>]*>`).exec(html); return m ? wordsOf(html.slice(m.index + m[0].length, m.index + m[0].length + 1500).replace(/(<\/p>|<\/h\d>)[\s\S]*/, '').replace(/<[^>]+>/g, ' ').replace(/&#?\w+;/g, ' ')) : [] }
    const first = pars.find(p => p.state !== 'audio-only' && words(p.id).length >= 3)
    if (first) checks.push({ name, first, want: words(first.id).slice(0, 4), file: join(root, Object.values(map.audio)[0].file) })
}
const r = spawnSync(python, [join(import.meta.dirname, '../../pipeline/hear.py')], { input: JSON.stringify({ ffmpeg: join(JELLYFIN, 'ffmpeg.exe'), language: 'en', windows: checks.map(c => ({ file: c.file, from: c.first.b, to: c.first.b + 4 })) }), maxBuffer: 1 << 28, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } })
if (r.status) throw new Error(String(r.stderr).slice(-600))
let good = 0
for (const [i, heard] of JSON.parse(r.stdout).entries()) {
    const c = checks[i], got = heard.flatMap(s => s.words.flatMap(([w]) => wordsOf(w))), late = heard[0] ? heard[0].a - c.first.b : 9
    const ok = c.want.filter(w => got.slice(0, 9).includes(w)).length >= Math.min(2, c.want.length) && late < 0.7
    if (ok) good++; else console.log(`  ?? ${posix.basename(c.name)} at ${c.first.b.toFixed(1)} s: "${c.want.join(' ')}" - heard "${got.slice(0, 9).join(' ')}" after ${late.toFixed(1)} s`)
}
console.log(`${posix.basename(file.replaceAll('\\', '/'))}: ${good} of ${checks.length} chapters begin where it says`)
