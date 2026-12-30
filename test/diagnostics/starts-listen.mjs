// Diagnostic: what is said around the first line of a chapter, next to the lines the read-along puts there.
//   node test/diagnostics/starts-listen.mjs <read-along.epub> <audiobook root> <python.exe with faster-whisper> <part of a smil name>...
import { spawnSync } from 'node:child_process'
import { openAsBlob } from 'node:fs'
import { join, posix } from 'node:path'
import { BlobReader, TextWriter, ZipReader, configure } from '@zip.js/zip.js'
import { JELLYFIN } from '../../paths.mjs'
configure({ useWebWorkers: false })
const [file, root, python, ...names] = process.argv.slice(2), BEFORE = 6, AFTER = 9
const files = new Map((await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()).map(e => [e.filename, e])), read = p => files.get(p).getData(new TextWriter())
const map = JSON.parse(await read('META-INF/gold-readalong.json')), places = []
for (const name of [...files.keys()].filter(f => f.endsWith('.smil') && names.some(n => f.includes(n)))) {
    const smil = await read(name), pars = [...smil.matchAll(/<par\b[^>]*epub:type="storyteller:([^"]*)">\s*<text src="([^"#]*)#([^"]*)"\/>\s*<audio src="([^"]*)" clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)].map(([, state, page, id, , b, e]) => ({ state, page, id, b: +b, e: +e })), first = pars.find(p => p.state !== 'audio-only')
    const html = await read(posix.join(posix.dirname(name), decodeURIComponent(first.page))), text = id => { const m = new RegExp(`<span\\b[^>]*\\sid="${id.replace(/[.]/g, '\\.')}"[^>]*>([\\s\\S]*?)</span>`).exec(html); return m ? m[1].replace(/<[^>]+>/g, '').trim() : '' }
    places.push({ name, first, lines: pars.filter(p => p.b < first.b + AFTER && p.state !== 'audio-only').map(p => `${p.b.toFixed(1)} ${p.state} "${text(p.id).slice(0, 90)}"`) })
}
const r = spawnSync(python, [join(import.meta.dirname, '../../pipeline/hear.py')], { input: JSON.stringify({ ffmpeg: join(JELLYFIN, 'ffmpeg.exe'), language: 'en', windows: places.map(p => ({ file: join(root, Object.values(map.audio)[0].file), from: Math.max(0, p.first.b - BEFORE), to: p.first.b + AFTER })) }), maxBuffer: 1 << 28, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } })
if (r.status) throw new Error(String(r.stderr).slice(-600))
for (const [i, heard] of JSON.parse(r.stdout).entries()) {
    console.log(`\n${posix.basename(places[i].name)}\n  book:  ${places[i].lines.join('\n         ')}`)
    console.log(`  voice: ${heard.map(s => `${s.a.toFixed(1)} "${s.words.map(w => w[0]).join('').trim()}"`).join('\n         ')}`)
}
