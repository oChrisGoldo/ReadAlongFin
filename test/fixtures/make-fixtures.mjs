// Generates small synthetic EPUB fixtures that follow the structure Storyteller
// (@storyteller-platform/align 0.2.16) writes, checked against a real readaloud made on
// the test PC, so awkward cases can be tested. Real Storyteller output is tested separately
// (test/e2e/run.mjs --books <dir>).
//
//   node test/fixtures/make-fixtures.mjs [outdir]
//
// Needs ffmpeg (synthesised tones stand in for narration): PATH, or Jellyfin's own copy.
import { ZipWriter, BlobWriter, TextReader, Uint8ArrayReader } from '@zip.js/zip.js'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const out = process.argv[2] ?? 'test/fixtures/out'
const FFMPEG = ['C:/Program Files/Jellyfin/Server/ffmpeg.exe'].find(existsSync) ?? 'ffmpeg'
mkdirSync(out, { recursive: true })
const tmp = join(tmpdir(), `gra-fx-${process.pid}`)
mkdirSync(tmp, { recursive: true })

// Each sentence gets its own tone so a listener (or a spectrogram) can tell them apart.
function makeTrack(name, sentences) {
    const parts = sentences.map(([, dur], i) => `sine=frequency=${300 + 40 * (i % 12)}:duration=${dur}`)
    const filter = parts.map((p, i) => `${p}[a${i}]`).join(';') + ';' + parts.map((_, i) => `[a${i}]`).join('') + `concat=n=${parts.length}:v=0:a=1[out]`
    const file = join(tmp, name)
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-filter_complex', filter, '-map', '[out]', '-ac', '1', '-ar', '22050', '-b:a', '48k', file])
    return new Uint8Array(readFileSync(file))
}

const words = ['The', 'velvet', 'rabbit', 'sat', 'quietly', 'by', 'the', 'nursery', 'fire', 'and', 'listened', 'to', 'the', 'old', 'skin', 'horse', 'talk', 'about', 'being', 'real']
const sentence = (n, k) => Array.from({ length: k }, (_, i) => words[(n * 7 + i * 3) % words.length]).join(' ').replace(/^./, c => c.toUpperCase()) + '.'
const PNG_1x1 = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6X9ZQ0AAAAASUVORK5CYII=', 'base64'))

function xhtml(id, title, body, extraHead = '') {
    return `<?xml version='1.0' encoding='utf-8'?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" epub:prefix="storyteller: https://storyteller-platform.dev/docs/vocabulary" xml:lang="en"><head><meta charset="utf-8"/><title>${title}</title>
<link rel="stylesheet" href="../Styles/book.css" type="text/css"/><link rel="stylesheet" href="../Styles/storyteller-readaloud.css" type="text/css"/>${extraHead}</head>
<body><section id="${id}" epub:type="chapter"><h1 id="${id}-heading">${title}</h1>${body}</section></body></html>`
}

/**
 * chapters: [{ id, title, paragraphs: [[sentenceSeconds, ...]], track?: name, narrated }]
 * chapter.opening: what is said before the first line has an entry; chapter.pause: seconds after the last line, with an entry
 * options: leadIn, tail, omitAudio: [track names to leave out], encryption: xml
 */
async function makeEpub(file, { title, chapters, options = {} }) {
    const zip = new ZipWriter(new BlobWriter('application/epub+zip'), { extendedTimestamp: false })
    await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0, dataDescriptor: false })
    await zip.add('META-INF/container.xml', new TextReader('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'))
    if (options.encryption) await zip.add('META-INF/encryption.xml', new TextReader(options.encryption))
    await zip.add('OEBPS/Styles/book.css', new TextReader('body{font-family:serif;margin:0 4%} h1{text-align:center;margin:2em 0 1em} p{text-indent:1.4em;margin:0 0 .4em} figure{text-align:center}'))
    await zip.add('OEBPS/Styles/storyteller-readaloud.css', new TextReader('\n.-epub-media-overlay-active {\n  background-color: #ffb;\n}\n      '))
    await zip.add('OEBPS/Images/plate.png', new Uint8ArrayReader(PNG_1x1), { level: 0 })
    const manifest = [], spine = [], durations = [], navItems = []
    const trackClips = new Map() // track -> [{ sid, dur, ... }]
    let totalDuration = 0
    for (const ch of chapters) {
        let sIndex = 0, body = ''
        const clips = []
        for (const [pi, para] of ch.paragraphs.entries()) {
            const spans = []
            for (const dur of para) {
                const sid = `${ch.id}-s${sIndex++}`
                spans.push(`<span id="${sid}" epub:type="storyteller:sentence-span">${sentence(sIndex + pi, 9 + (sIndex % 5))} </span>`)
                clips.push({ sid, dur, state: ch.states?.[sIndex - 1] ?? 'storyteller:matched' })
            }
            body += `<p>${spans.join('')}</p>`
            if (pi === 0 && ch.figure) body += '<figure><img src="../Images/plate.png" alt="A plate" width="160" height="120" style="background:#ccc"/></figure>'
        }
        body += ch.extra ?? ''
        const href = `Text/${ch.id}.xhtml`
        await zip.add(`OEBPS/${href}`, new TextReader(xhtml(ch.id, ch.title, body, ch.extraHead ?? '')))
        manifest.push(`<item id="${ch.id}" href="${href}" media-type="application/xhtml+xml"${ch.narrated !== false ? ` media-overlay="${ch.id}_overlay"` : ''}/>`)
        spine.push(`<itemref idref="${ch.id}"/>`)
        navItems.push(`<li><a href="${href}">${ch.title}</a></li>`)
        if (ch.narrated === false) continue
        // a chapter may continue onto the next track (Storyteller splits at --max-length)
        const plan = ch.tracks ?? [[ch.track, clips.length]]
        let ci = 0
        for (const [track, count] of plan) {
            const list = trackClips.get(track) ?? []
            trackClips.set(track, list)
            for (let k = 0; k < count && ci < clips.length; k++, ci++) list.push({ ...clips[ci], chapter: ch.id, href })
        }
        ch._smil = { href }
    }
    // build audio and compute clip times per track, in order
    const timing = new Map() // sid -> { track, begin, end, state }
    for (const [track, list] of trackClips) {
        let t = options.leadIn ?? 0.6
        const sentences = []
        if (t > 0) sentences.push(['lead', t])
        for (const c of list) {
            timing.set(c.sid, { track, begin: t, end: t + c.dur, state: c.state, chapter: c.chapter, href: c.href })
            sentences.push([c.sid, c.dur])
            t += c.dur
            const ch = chapters.find(x => x.id === c.chapter)
            if (ch.pause && c === list.findLast(x => x.chapter === c.chapter)) { sentences.push(['pause', ch.pause]); t += ch.pause }
        }
        const tail = options.tail ?? 1.2
        if (tail) sentences.push(['tail', tail])
        if (!options.omitAudio?.includes(track)) await zip.add(`OEBPS/Audio/${track}`, new Uint8ArrayReader(makeTrack(track, sentences)), { level: 0 })
        manifest.push(`<item id="audio-${track.replace(/\W/g, '')}" href="Audio/${track}" media-type="audio/mpeg"/>`)
        totalDuration += t + tail
    }
    for (const ch of chapters) {
        if (ch.narrated === false) continue
        const pars = [...timing.entries()].filter(([, v]) => v.chapter === ch.id).map(([sid, v], i, arr) => {
            let p = `<par id="${sid}" epub:type="${v.state}"><text src="../${v.href}#${sid}"/><audio src="../Audio/${encodeURIComponent(v.track)}" clipBegin="${v.begin.toFixed(3)}s" clipEnd="${v.end.toFixed(3)}s"/></par>`
            const sound = (name, b, e) => `<par id="${sid}-${name}" epub:type="storyteller:audio-only"><text src="../${v.href}#${sid}"/><audio src="../Audio/${encodeURIComponent(v.track)}" clipBegin="${b.toFixed(3)}s" clipEnd="${e.toFixed(3)}s"/></par>`
            if (i === 0 && ch.opening) p = sound('before0', 0, v.begin) + p
            if (i === arr.length - 1 && ch.pause) p += sound('after0', v.end, v.end + ch.pause)
            if (i === arr.length - 1 && ch.audioOnlyTail) p += `<par id="${sid}-after0" epub:type="storyteller:audio-only"><text src="../${v.href}#${sid}"/><audio src="../Audio/${encodeURIComponent(v.track)}" clipBegin="${v.end.toFixed(3)}s" clipEnd="${(v.end + 0.8).toFixed(3)}s"/></par>`
            return p
        }).join('')
        const smil = ch.brokenSmil ? '<smil xmlns="http://www.w3.org/ns/SMIL"><body><seq><par>' :
            `<?xml version="1.0" encoding="UTF-8"?><smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0" epub:prefix="storyteller: https://storyteller-platform.gitlab.io/storyteller/docs/vocabulary"><body><seq id="${ch.id}_overlay" epub:textref="../${ch._smil.href}" epub:type="chapter">${pars}</seq></body></smil>`
        await zip.add(`OEBPS/MediaOverlays/${ch.id}.smil`, new TextReader(smil))
        manifest.push(`<item id="${ch.id}_overlay" href="MediaOverlays/${ch.id}.smil" media-type="application/smil+xml"/>`)
        const d = [...timing.values()].filter(v => v.chapter === ch.id).reduce((a, v) => a + v.end - v.begin, 0)
        durations.push(`<meta property="media:duration" refines="#${ch.id}_overlay">${d.toFixed(3)}s</meta>`)
    }
    await zip.add('OEBPS/nav.xhtml', new TextReader(`<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc" id="toc"><ol>${navItems.join('')}</ol></nav></body></html>`))
    const hasOverlays = chapters.some(c => c.narrated !== false)
    await zip.add('OEBPS/content.opf', new TextReader(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" xml:lang="en"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:goldenarchives:fixture:${title.replace(/\W+/g, '-').toLowerCase()}</dc:identifier><dc:title>${title}</dc:title><dc:creator>GOLDENARCHIVES Test Fixtures</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-25T00:00:00Z</meta>
${hasOverlays ? `${durations.join('')}<meta property="media:duration">${totalDuration.toFixed(3)}s</meta><meta property="media:active-class">-epub-media-overlay-active</meta>` : ''}</metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="Styles/book.css" media-type="text/css"/><item id="storyteller_readaloud_styles" href="Styles/storyteller-readaloud.css" media-type="text/css"/><item id="plate" href="Images/plate.png" media-type="image/png"/>${manifest.join('')}</manifest>
<spine>${spine.join('')}</spine></package>`))
    const blob = await zip.close()
    writeFileSync(join(out, file), Buffer.from(await blob.arrayBuffer()))
    writeFileSync(join(out, file.replace(/\.epub$/, '.timing.json')), JSON.stringify(Object.fromEntries([...timing.entries()]
        .map(([k, v]) => [k, { track: `OEBPS/Audio/${v.track}`, begin: +v.begin.toFixed(3), end: +v.end.toFixed(3), section: v.href }])), null, 1))
}

const para = (n, d = 1.6) => Array.from({ length: n }, (_, i) => d + (i % 3) * 0.35)

// 1. Read-along: three narrated chapters over two tracks (chapter 2 straddles them), an
//    illustration, a non-narrated afterword with hostile markup, an audio-only tail.
await makeEpub('readalong-fixture.epub', {
    title: 'The Listening Fixture',
    chapters: [
        { id: 'ch1', title: 'Chapter One', track: '00001-00001.mp3', figure: true,
          paragraphs: [para(4), para(6), para(5), para(7), para(6), para(8)],
          states: { 2: 'storyteller:interpolated', 5: 'storyteller:unmatched' } },
        { id: 'ch2', title: 'Chapter Two', tracks: [['00001-00001.mp3', 10], ['00002-00001.mp3', 99]],
          paragraphs: [para(6), para(7), para(8), para(6)], audioOnlyTail: true },
        { id: 'ch3', title: 'Chapter Three', track: '00002-00001.mp3', paragraphs: [para(9), para(9), para(10), para(9)] },
        { id: 'after', title: 'Afterword', narrated: false, paragraphs: [[1, 1, 1], [1, 1]],
          extraHead: '<script>parent.__pwned = "head-script"</script>',
          extra: `<p><img src="x" onerror="parent.__pwned='onerror'" alt="x"/><a href="javascript:parent.__pwned='js-link'">click</a></p><iframe src="https://example.invalid/"></iframe><img src="https://tracker.invalid/p.gif" alt="t"/>` },
    ],
})

// 2. Plain EPUB, no overlays: must open as an ordinary reader. Its second chapter has the
//    layout habits of print-minded books: pictures pulled into the margin, a 500 px block.
await makeEpub('plain-fixture.epub', {
    title: 'A Plain Book',
    chapters: [
        { id: 'p1', title: 'One', narrated: false, paragraphs: [[1, 1, 1, 1], [1, 1, 1], [1, 1, 1, 1, 1]] },
        { id: 'p2', title: 'Two', narrated: false, paragraphs: [[1, 1, 1], [1, 1, 1, 1]],
          extra: '<div id="wide" style="width:500px">A block made for a fixed page width, which has to wrap on a phone instead of running off it.</div>'
              + '<p id="outdent" style="float:left;margin-left:-60px"><img src="../Images/plate.png" alt="" width="50" height="80" style="background:#999"/></p>'
              + '<p id="outdent-r" style="float:right;margin-right:-40px"><img src="../Images/plate.png" alt="" width="50" height="80" style="background:#999"/></p>' },
    ],
})

// 3. Damaged overlays: chapter 2's SMIL is unparseable; chapters 1 and 3 must still sync.
await makeEpub('damaged-fixture.epub', {
    title: 'A Damaged Book',
    chapters: [
        { id: 'd1', title: 'Fine', track: 'a.mp3', paragraphs: [para(5)] },
        { id: 'd2', title: 'Broken', track: 'a.mp3', paragraphs: [para(5)], brokenSmil: true },
        { id: 'd3', title: 'Fine again', track: 'b.mp3', paragraphs: [para(5)] },
    ],
})

// 4. One audio file is not there at all.
await makeEpub('missing-audio-fixture.epub', {
    title: 'A Half Silent Book',
    chapters: [
        { id: 'm1', title: 'Silent', track: 'gone.mp3', paragraphs: [para(5)] },
        { id: 'm2', title: 'Spoken', track: 'here.mp3', paragraphs: [para(5)] },
    ],
    options: { omitAudio: ['gone.mp3'] },
})

// 5. A recording with an opening that is not in the book, a first line the aligner did not recognize, and announcements
//    between the chapters.
await makeEpub('announced-fixture.epub', {
    title: 'An Announced Book',
    chapters: [
        { id: 'n1', title: 'Chapter One', track: 'n.mp3', opening: true, pause: 5, paragraphs: [para(8)], states: { 0: 'storyteller:unmatched' } },
        { id: 'n2', title: 'Chapter Two', track: 'n.mp3', pause: 5, paragraphs: [para(9)] },
        { id: 'n3', title: 'Chapter Three', track: 'n.mp3', paragraphs: [para(9)] },
    ],
    options: { leadIn: 6 },
})

// 6. DRM: encryption.xml with something other than font obfuscation.
await makeEpub('protected-fixture.epub', {
    title: 'A Locked Book',
    chapters: [{ id: 'x1', title: 'Locked', narrated: false, paragraphs: [[1, 1]] }],
    options: { encryption: '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/Text/x1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>' },
})

rmSync(tmp, { recursive: true, force: true })
console.log(`fixtures written to ${out}`)

// A synchronized book as any other tool, or a publisher, would make it: plain EPUB 3 Media Overlays without
// one trace of Storyteller (no vocabulary, no sentence spans, clock values written differently).
{
    const { ZipReader, BlobReader, TextWriter, Uint8ArrayWriter } = await import('@zip.js/zip.js')
    const from = await new ZipReader(new BlobReader(new Blob([readFileSync(join(out, 'readalong-fixture.epub'))]))).getEntries()
    const zip = new ZipWriter(new BlobWriter('application/epub+zip'), { extendedTimestamp: false })
    const clock = s => { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return `${h}:${String(m).padStart(2, '0')}:${(s % 60).toFixed(3).padStart(6, '0')}` }
    for (const e of from) {
        const name = e.filename.replace('storyteller-readaloud', 'other')
        if (!/\.(xhtml|smil|opf|css|xml)$/.test(e.filename)) { await zip.add(name, new Uint8ArrayReader(await e.getData(new Uint8ArrayWriter())), { level: 0 }); continue }
        let s = await e.getData(new TextWriter())
        s = s.replace(/ epub:prefix="[^"]*"/g, '').replace(/ epub:type="storyteller:[^"]*"/g, '').replace(/<par id="[^"]*-after0">.*?<\/par>/g, '')
            .replace(/<span id="([^"]+)">/g, '<i id="$1" style="font-style:normal">').replace(/<\/span>/g, '</i>')
            .replace(/clip(Begin|End)="([\d.]+)s"/g, (_, w, v) => `clip${w}="${clock(+v)}"`)
            .replace(/storyteller-readaloud/g, 'other').replace(/storyteller_readaloud/g, 'other').replace(/The Listening Fixture/g, 'The Standard Fixture')
        if (/storyteller/i.test(s)) throw new Error(`still mentions Storyteller: ${e.filename}`)
        await zip.add(name, new TextReader(s))
    }
    writeFileSync(join(out, 'standard-fixture.epub'), Buffer.from(await (await zip.close()).arrayBuffer()))
    writeFileSync(join(out, 'standard-fixture.timing.json'), readFileSync(join(out, 'readalong-fixture.timing.json')))
    console.log('standard-fixture.epub: no Storyteller in it')
}
