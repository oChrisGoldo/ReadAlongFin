// Diagnostic: the text, state and time of a run of sentences in a read-along.
//   node test/diagnostics/sentences.mjs <epub> <id prefix, e.g. item18-s> <from> <to>
import { openAsBlob } from 'node:fs'
import { BlobReader, TextWriter, ZipReader, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const [file, prefix, from, to] = process.argv.slice(2)
const clips = new Map(), text = new Map()
for (const e of await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()) {
    if (e.directory || !/\.(smil|x?html?)$/.test(e.filename)) continue
    const s = await e.getData(new TextWriter())
    if (/\.smil$/.test(e.filename)) for (const m of s.matchAll(/<par id="([^"]+)" epub:type="storyteller:([^"]+)">[\s\S]*?clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)) clips.set(m[1], [m[2], +m[3], +m[4]])
    else for (const m of s.matchAll(/<span\b[^>]*\sid="([^"]+)"[^>]*>/g)) if (m[1].startsWith(prefix)) text.set(m[1], s.slice(m.index + m[0].length, m.index + m[0].length + 400).split('</span>')[0].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
}
for (let i = +from; i <= +to; i++) { const id = prefix + i, c = clips.get(id); console.log(id, c ? `${c[1].toFixed(1)}-${c[2].toFixed(1)} ${c[0]}` : 'no clip', '|', (text.get(id) ?? '?').slice(0, 95)) }
