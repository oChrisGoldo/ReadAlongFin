// Diagnostic: how every chapter of a read-along begins: when the last line of the one before ends, and what follows.
//   node test/diagnostics/chapter-starts.mjs <epub> [lines per chapter] [only this many chapters]
import { openAsBlob } from 'node:fs'
import { posix } from 'node:path'
import { BlobReader, TextWriter, ZipReader, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const [file, n = 4, most = 99] = process.argv.slice(2)
const files = new Map((await new ZipReader(new BlobReader(await openAsBlob(file))).getEntries()).filter(e => !e.directory).map(e => [e.filename, e]))
const read = p => files.get(p).getData(new TextWriter())
const opfPath = /full-path="([^"]+)"/.exec(await read('META-INF/container.xml'))[1], opf = await read(opfPath), at = h => posix.join(posix.dirname(opfPath), decodeURIComponent(h))
const items = new Map([...opf.matchAll(/<item\b[^>]*>/g)].map(([t]) => { const a = k => new RegExp(`\\b${k}="([^"]*)"`).exec(t)?.[1]; return [a('id'), { href: a('href'), overlay: a('media-overlay') }] }))
const plain = s => s.replace(/<[^>]+>/g, '').replace(/&#?\w+;/g, ' ').replace(/\s+/g, ' ').trim()
let last = null, shown = 0
for (const [, id] of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)) {
    const it = items.get(id)
    if (!it) continue
    const html = await read(at(it.href)), heading = plain(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/.exec(html)?.[1] ?? ''), words = plain(html.replace(/<head[\s\S]*?<\/head>/, '')).split(' ').length
    if (!it.overlay) { console.log(`== ${it.href}  no narration, ${words} words, "${plain(html.replace(/<head[\s\S]*?<\/head>/, '')).slice(0, 60)}"`); continue }
    const smil = await read(at(items.get(it.overlay).href)), text = new Map([...html.matchAll(/<span\b[^>]*\sid="([^"]+)"[^>]*>/g)].map(m => [m[1], plain(html.slice(m.index + m[0].length, m.index + m[0].length + 500).split('</span>')[0])]))
    const clips = [...smil.matchAll(/<par\b([^>]*)>([\s\S]*?)<\/par>/g)].map(([, a, b]) => ({ type: /epub:type="(?:storyteller:)?([^"]*)"/.exec(a)?.[1] ?? '', id: /src="[^"#]*#([^"]+)"/.exec(b)?.[1], b: +/clipBegin="([\d.]+)/.exec(b)?.[1], e: +/clipEnd="([\d.]+)/.exec(b)?.[1] }))
    if (shown++ >= +most) break
    const first = plain(html.replace(/<head[\s\S]*?<\/head>/, '')).slice(0, 70)
    console.log(`== ${it.href}  ${clips.length} lines, heading "${heading}", begins "${first}"${last ? `; the one before ends at ${last.e.toFixed(2)}` : ''}`)
    if (last?.tail) for (const c of last.tail) console.log(`   < ${c.b.toFixed(2)}-${c.e.toFixed(2)} (${(c.e - c.b).toFixed(1)} s) ${c.type.padEnd(16)} ${c.id} | ${(c.words ?? '-').slice(0, 90)}`)
    for (const c of clips.slice(0, +n)) console.log(`   ${c.b.toFixed(2)}-${c.e.toFixed(2)} (${(c.e - c.b).toFixed(1)} s) ${c.type.padEnd(18)} ${c.id} | ${(text.get(c.id) ?? '-').slice(0, 90)}`)
    if (clips.length) last = { ...clips.at(-1), tail: clips.slice(-2).map(c => ({ ...c, words: text.get(c.id) })) }
}
process.exit(0)
