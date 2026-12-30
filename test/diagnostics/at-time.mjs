// Diagnostic: which timings surround a moment in a read-along.
//   node test/diagnostics/at-time.mjs <epub> <seconds> [count]
import { openAsBlob } from 'node:fs'
import { BlobReader, TextWriter, ZipReader, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const [file, at, n = 5] = process.argv.slice(2)
const entries = await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()
const clips = []
for (const e of entries) if (/\.smil$/.test(e.filename)) for (const m of (await e.getData(new TextWriter())).matchAll(/<par id="([^"]+)" epub:type="([^"]+)">[\s\S]*?clipBegin="([\d.]+)s" clipEnd="([\d.]+)s"/g)) clips.push({ id: m[1], type: m[2], b: +m[3], e: +m[4] })
const i = clips.findIndex(c => c.b <= +at && +at < c.e)
console.log(`clip ${i} of ${clips.length}`)
for (const c of clips.slice(Math.max(0, i - n), i + +n + 1)) console.log(c === clips[i] ? '>' : ' ', c.b.toFixed(2), c.e.toFixed(2), c.type, c.id)
