// Two more books for the Jellyfin tests, made from a slim read-along the pipeline produced:
//  - twelve-hours.epub: the same text, read near the end of one 12-hour M4B (large-file test)
//  - hostile-map.epub:  an EPUB whose audio map names other files on the server (all must be refused)
//
//   node test/fixtures/make-slim-variants.mjs
import { DEV } from '../../paths.mjs'
import { openAsBlob, statSync, writeFileSync } from 'node:fs'
import { BlobReader, TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, configure } from '@zip.js/zip.js'

configure({ useWebWorkers: false })
const source = `${DEV}/pipeline-test/library/Oscar Wilde/The Happy Prince M4B/The Happy Prince M4B.epub`
const MAP = 'META-INF/gold-readalong.json'
const LOOP = 6718.904626 // length of one pass of the source recording

async function variant(out, title, { smil = s => s, map }) {
    const r = new ZipReader(new BlobReader(await openAsBlob(source)))
    const z = new ZipWriter(new Uint8ArrayWriter())
    await z.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    for (const e of await r.getEntries()) {
        if (e.directory || e.filename === 'mimetype') continue
        if (e.filename === MAP) await z.add(MAP, new TextReader(JSON.stringify({ v: 1, audio: map })))
        else if (/\.smil$/.test(e.filename)) await z.add(e.filename, new TextReader(smil(await e.getData(new TextWriter()))))
        else if (/\.opf$/.test(e.filename)) await z.add(e.filename, new TextReader((await e.getData(new TextWriter())).replace(/(<dc:title[^>]*>)[^<]*/, `$1${title}`)))
        else await z.add(e.filename, new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())))
    }
    writeFileSync(out, await z.close())
    console.log(out)
}
const size = f => statSync(f).size
const shift = t => `${(parseFloat(t) + 5 * LOOP).toFixed(3)}s`

await variant(`${DEV}/books/twelve-hours.epub`, 'Twelve Hours', {
    smil: s => s.replace(/The%20Happy%20Prince\.m4b/g, 'Twelve%20Hours.m4b').replace(/clip(Begin|End)="([\d.]+)s"/g, (_, w, t) => `clip${w}="${shift(t)}"`),
    map: { 'OEBPS/Audio/Twelve Hours.m4b': { file: 'long/Twelve Hours.m4b', bytes: size(`${DEV}/pipeline-test/audiobooks/long/Twelve Hours.m4b`) } },
})
const outside = `${DEV}/fixtures/happy-prince/audio/happyprince_01_wilde_128kb.mp3`
await variant(`${DEV}/books/hostile-map.epub`, 'A Hostile Book', {
    map: {
        'a1.mp3': { file: '../../fixtures/happy-prince/audio/happyprince_01_wilde_128kb.mp3', bytes: size(outside) }, // real audio, right size, outside the allowed folder
        'a2.mp3': { file: outside, bytes: size(outside) },                                                          // the same by full path
        'a3.wav': { file: 'C:/Windows/Media/tada.wav', bytes: size('C:/Windows/Media/tada.wav') },
        'a4.mp3': { file: '\\\\localhost\\C$\\Windows\\Media\\tada.wav', bytes: size('C:/Windows/Media/tada.wav') },
        'a5.mp3': { file: '../../../Windows/win.ini', bytes: size('C:/Windows/win.ini') },                          // not audio
        'a6.m4b': { file: 'Oscar Wilde/The Happy Prince M4B [TEST01]/The Happy Prince.m4b', bytes: 123 },             // allowed folder, wrong file size
        'a7.mp3': { file: 'Oscar Wilde/../../../fixtures/happy-prince/audio/happyprince_01_wilde_128kb.mp3', bytes: size(outside) },
        'a8.mp3': { file: '', bytes: 0 },
    },
})
