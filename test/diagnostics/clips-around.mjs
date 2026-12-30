// What a read-along book has to say about some seconds of its narration.
//   node test/diagnostics/clips-around.mjs <book.epub> <seconds> [span]
import { openAsBlob } from 'node:fs'
import { configure, ZipReader, BlobReader, TextWriter } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const [, , file, at, span = 8] = process.argv, all = [], pages = new Map()
for (const e of await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()) {
    if (/\.x?html$/.test(e.filename)) pages.set(e.filename.split('/').pop(), await e.getData(new TextWriter()))
    if (!/\.smil$/.test(e.filename)) continue
    for (const m of (await e.getData(new TextWriter())).matchAll(/<par\b([^>]*)>([\s\S]*?)<\/par>/g)) {
        const src = /<text\b[^>]*src="([^"]+)"/.exec(m[2])?.[1], b = +/clipBegin="([\d.]+)s/.exec(m[2])?.[1], x = +/clipEnd="([\d.]+)s/.exec(m[2])?.[1]
        all.push({ b, x, src, type: /type="([^"]+)"/.exec(m[1])?.[1] ?? '' })
    }
}
for (const c of all.filter(c => c.x >= +at - span && c.b <= +at + +span).sort((p, q) => p.b - q.b)) {
    const [page, id] = (c.src ?? '').split('#'), html = pages.get(page?.split('/').pop()) ?? '', i = html.indexOf(`id="${id}"`)
    console.log(c.b.toFixed(2), c.x.toFixed(2), c.type, c.src?.split('/').pop(), '|', i < 0 ? '(not in the page)' : html.slice(html.indexOf('>', i) + 1, i + 400).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').slice(0, 70))
}
