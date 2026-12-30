// A folder as people really have them: broken downloads, protected books, wrong endings, strange names, odd recordings.
// Every file says what has to happen when somebody opens it:
//   read     it opens, in this reader or, where that gives up, in Jellyfin's own
//   say      it cannot be opened, and that is said; Jellyfin works on
import { mkdirSync, openAsBlob, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BlobReader, TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
async function epub({ title = 'A Book', author = 'Somebody', lang = 'en', chapters = 3, body, extra = {}, spine = '', meta = '', dir = '', opf: own, drop = [], packed = false }) {
    const w = new ZipWriter(new Uint8ArrayWriter()), put = (n, d, o = {}) => w.add(n, typeof d === 'string' ? new TextReader(d) : new Uint8ArrayReader(d), o), n = [...Array(chapters).keys()]
    await put('mimetype', 'application/epub+zip', { level: 0 })
    await put('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    await put('OEBPS/book.opf', own ?? `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:mess:${encodeURIComponent(title).slice(0, 60)}</dc:identifier><dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator><dc:language>${lang}</dc:language>${meta}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${n.map(i => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine${dir}>${n.map(i => `<itemref idref="c${i}"/>`).join('')}${spine}</spine></package>`)
    await put('OEBPS/nav.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>c</title></head><body><nav epub:type="toc"><ol>${n.slice(0, 400).map(i => `<li><a href="c${i}.xhtml">Chapter ${i + 1}</a></li>`).join('')}</ol></nav></body></html>`)
    for (const i of n) if (!drop.includes(i)) await put(`OEBPS/c${i}.xhtml`, `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}"><head><title>${i}</title></head><body><h1>Chapter ${i + 1}</h1>${body?.(i) ?? '<p>It was a dark night. Nobody was there, and nothing happened. Then something did.</p>'.repeat(12)}</body></html>`)
    for (const [k, d] of Object.entries(extra)) await put(k, d, packed ? {} : { level: 0 })
    return w.close()
}
/** An EPUB with some of its files changed or left out. */
async function changed(file, change) {
    const z = new ZipReader(new BlobReader(await openAsBlob(file))), w = new ZipWriter(new Uint8ArrayWriter())
    for (const e of await z.getEntries()) { if (e.directory) continue; let d = await e.getData(new Uint8ArrayWriter()); const r = change(e.filename, d); if (r === null) continue; if (r) d = typeof r === 'string' ? new TextEncoder().encode(r) : r; await w.add(e.filename, new Uint8ArrayReader(d), /\.(?:mp3|m4a|m4b|mp4)$|^mimetype$/i.test(e.filename) && r !== 'packed' ? { level: 0 } : {}) }
    await z.close(); return w.close()
}
const text = d => new TextDecoder().decode(d)

/** @returns {{file:string, does:'read'|'say', why:string}[]} */
export async function makeMess(folder, { rabbit, plain, m4b, mp3 }) {
    rmSync(folder, { recursive: true, force: true })
    const all = [], put = (file, does, why, data) => { const p = join(folder, file); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data); all.push({ file: file.replaceAll('\\', '/'), does, why }) }
    const good = readFileSync(plain), voice = readFileSync(m4b), song = readFileSync(mp3), B = 'Books/'
    // downloads that went wrong
    put(`${B}empty.epub`, 'say', 'an empty file', '')
    put(`${B}web page.epub`, 'say', 'an error page saved as a book', '<!DOCTYPE html><html><body>404 Not Found</body></html>')
    put(`${B}half.epub`, 'say', 'a download that broke off', good.subarray(0, good.length >> 1))
    put(`${B}only a zip.epub`, 'say', 'a zip with other things in it', await (async () => { const w = new ZipWriter(new Uint8ArrayWriter()); await w.add('notes.txt', new TextReader('hello')); return w.close() })())
    put(`${B}really a pdf.epub`, 'say', 'a PDF with the wrong ending', '%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer<<>>\n%%EOF')
    // copy protection
    const lock = '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">' + [0, 1, 2].map(i => `<enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/c${i}.xhtml"/></enc:CipherData></enc:EncryptedData>`).join('') + '</encryption>'
    put(`${B}protected.epub`, 'say', 'a book from a shop, with DRM', await epub({ title: 'Protected', extra: { 'META-INF/encryption.xml': lock, 'META-INF/rights.xml': '<rights/>' } }))
    // books that are not quite right
    put(`${B}chapter missing.epub`, 'read', 'the second chapter is not in the file', await epub({ title: 'Chapter Missing', drop: [1] }))
    put(`${B}bad markup.epub`, 'read', 'pages that are not valid XHTML', await epub({ title: 'Bad Markup', body: () => '<p>One <b>two <i>three</b> four</i> & five <br> six<p>seven' }))
    put(`${B}no pages.epub`, 'say', 'nothing to read in it', await epub({ title: 'No Pages', chapters: 0 }))
    put(`${B}no title.epub`, 'read', 'no title and no author', await epub({ title: '', author: '' }))
    put(`${B}hostile.epub`, 'read', 'a book that tries to run a script', await epub({ title: 'Hostile', body: () => '<p onclick="top.hacked=1">Hello</p><script>top.hacked=1</script><img src="x" onerror="top.hacked=1"/><iframe src="javascript:top.hacked=1"></iframe><a href="javascript:top.hacked=1">link</a><p>More text to read here.</p>' }))
    put(`${B}one endless chapter.epub`, 'read', '3 MB of text in one chapter', await epub({ title: 'Endless', chapters: 1, body: () => '<p>The road went on and on, and so did the story, without any end in sight, for whoever had the patience to go on.</p>'.repeat(26000) }))
    put(`${B}two thousand chapters.epub`, 'read', '2,000 chapters', await epub({ title: 'Two Thousand', chapters: 2000, body: i => `<p>This is part ${i}.</p>` }))
    put(`${B}arabic.epub`, 'read', 'right to left', await epub({ title: 'كتاب', author: 'كاتب', lang: 'ar', dir: ' page-progression-direction="rtl"', body: () => '<p dir="rtl">كانت ليلة مظلمة ولم يكن هناك أحد. ثم حدث شيء ما.</p>'.repeat(20) }))
    put(`${B}japanese.epub`, 'read', 'vertical writing', await epub({ title: '吾輩は猫である', author: '夏目漱石', lang: 'ja', dir: ' page-progression-direction="rtl"', body: () => '<div style="writing-mode:vertical-rl;-epub-writing-mode:vertical-rl">' + '<p>吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。</p>'.repeat(20) + '</div>' }))
    put(`${B}Ünï & 'quotes' #1 100% + (what) 日本 😀.epub`, 'read', 'a name with everything in it', await epub({ title: 'Names' }))
    put(`${B}${'A Very Long Name '.repeat(11).trim()}.epub`, 'read', 'a name of nearly 200 letters', await epub({ title: 'Long '.repeat(80).trim() }))
    // read-alongs whose voice is gone or wrong
    const map = f => JSON.stringify({ v: 1, audio: { [f]: { file: 'Nobody/Nothing/not there.m4b', bytes: 123456 } } })
    put(`${B}voice left out.epub`, 'read', 'a read-along without its recording', await changed(rabbit, n => /\.(?:mp3|mp4|m4a)$/i.test(n) ? null : undefined))
    put(`${B}voice moved.epub`, 'read', 'a read-along whose audiobook was moved', await changed(rabbit, (n, d) => /\.(?:mp3|mp4|m4a)$/i.test(n) ? null : n === 'META-INF/container.xml' ? undefined : undefined).then(async b => { const w = new ZipWriter(new Uint8ArrayWriter()), z = new ZipReader(new BlobReader(new Blob([b]))); for (const e of await z.getEntries()) await w.add(e.filename, new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())), e.filename === 'mimetype' ? { level: 0 } : {}); await w.add('META-INF/readalongfin.json', new TextReader(map('OEBPS/Audio/23980-01.mp3'))); await z.close(); return w.close() }))
    put(`${B}voice broken.epub`, 'read', 'a read-along whose recording is damaged', await changed(rabbit, (n, d) => /\.(?:mp3|mp4|m4a)$/i.test(n) ? new Uint8Array(50000).fill(7) : undefined))
    put(`${B}nonsense times.epub`, 'read', 'a read-along with impossible times', await changed(rabbit, (n, d) => /\.smil$/i.test(n) ? text(d).replace(/clipBegin="[^"]*"/g, (m, i) => i % 3 ? 'clipBegin="99999s"' : 'clipBegin="-5"').replace(/clipEnd="[^"]*"/g, (m, i) => i % 2 ? 'clipEnd="NaN"' : 'clipEnd="0:00:01.000"') : undefined))
    // recordings
    put('Listen/Empty/empty.m4b', 'say', 'an empty recording', '')
    put('Listen/Text/text.mp3', 'say', 'a text file called .mp3', 'this is not a recording')
    put('Listen/Half/half.m4b', 'say', 'a recording that broke off', voice.subarray(0, voice.length >> 1))
    put('Listen/Wrong Ending/wrong ending.m4b', 'read', 'an mp3 called .m4b', song)
    put('Listen/Second/one second.mp3', 'read', 'a recording of one second', song.subarray(0, 20000))
    put('Listen/Shop/from the shop.aax', 'say', 'a protected recording from a shop', new Uint8Array(4000).fill(1))
    for (let i = 1; i <= 12; i++) put(`Listen/Many Files/Track ${i}.mp3`, i > 1 ? 'skip' : 'read', 'a book in many numbered files', song.subarray(0, 160000))
    put('Listen/Ünï & \'quotes\' #1 100% + 日本 😀/Ünï #1 100%.mp3', 'read', 'a recording with everything in its name', song.subarray(0, 400000))
    // what a computer leaves lying around
    put(`${B}._half.epub`, 'skip', 'a leftover of a Mac', 'x'); put(`${B}.DS_Store`, 'skip', '', 'x'); put(`${B}Thumbs.db`, 'skip', '', 'x'); put(`${B}book.epub.part`, 'skip', '', 'x')
    return all
}
