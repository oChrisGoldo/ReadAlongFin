// Thousands of very small books: Author\Title.epub, a third of them with a recording in Listen\Author\Title.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TextReader, Uint8ArrayWriter, ZipWriter, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })
const A = ['Ada', 'Ben', 'Cleo', 'Dov', 'Eve', 'Finn', 'Gus', 'Hana', 'Ivo', 'Jun'], T = ['River', 'Stone', 'Winter', 'Garden', 'Ship', 'Letter', 'Fox', 'Tower', 'Night', 'Road']
export async function makeSmall(folder, count) {
    let files = 0
    for (let i = 0; files < count; i++) {
        const author = `${A[i % 10]} ${A[Math.floor(i / 10) % 10]}son ${i % 97}`, title = `The ${T[i % 10]} of the ${T[Math.floor(i / 10) % 10]} ${i}`, w = new ZipWriter(new Uint8ArrayWriter()), put = (n, d, o) => w.add(n, new TextReader(d), o)
        await put('mimetype', 'application/epub+zip', { level: 0 }); await put('META-INF/container.xml', '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="b.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        await put('b.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">many:${i}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`); await put('c.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>Short.</p></body></html>')
        mkdirSync(join(folder, 'Read', author), { recursive: true }); writeFileSync(join(folder, 'Read', author, `${title}.epub`), await w.close()); files++
        if (i % 3 === 0) { mkdirSync(join(folder, 'Listen', author, title), { recursive: true }); writeFileSync(join(folder, 'Listen', author, title, `${title}.mp3`), Buffer.alloc(2000, 1)); files++ }
    }
    return files
}
