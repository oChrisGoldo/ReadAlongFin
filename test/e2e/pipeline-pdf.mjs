// A PDF instead of an EPUB, through the whole book maker, and then everything that can be decided about a book that is held.
// A public-domain book with its recording, in a folder of its own. Needs the graphics card; about five minutes.
//
//   node test/e2e/pipeline-pdf.mjs
import { DEV } from '../../paths.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js'
import { chromium } from 'playwright-core'
import { EDGE } from '../systems/checks.mjs'

const maker = fileURLToPath(new URL('../../pipeline/readalong.mjs', import.meta.url)), T = join(DEV, 'pipeline-test', 'pdf'), from = join(DEV, 'pipeline-test', 'audiobooks', 'Oscar Wilde', 'The Happy Prince M4B [TEST01]')
rmSync(T, { recursive: true, force: true })
const dir = join(T, 'audiobooks', 'Oscar Wilde', 'The Happy Prince'), ebooks = join(T, 'ebooks'), work = join(T, 'work')
for (const d of [dir, ebooks, work]) mkdirSync(d, { recursive: true })
linkSync(join(from, 'The Happy Prince.m4b'), join(dir, 'The Happy Prince.m4b'))
const cfg = { ...JSON.parse(readFileSync(new URL('../../pipeline/config.test.json', import.meta.url))), audiobooks: [join(T, 'audiobooks')], ebooks: [ebooks], library: join(T, 'library'), work, settleSeconds: 0, freeCardMB: 100, waitForStreams: false }
writeFileSync(join(T, 'config.json'), JSON.stringify(cfg))

// ---- the PDFs: pages of a paperback with a running title and page numbers, made from the EPUB
const zip = new ZipReader(new BlobReader(new Blob([readFileSync(join(from, 'The Happy Prince and Other Tales.epub'))]))), files = (await zip.getEntries()).filter(e => /\.x?html$/.test(e.filename) && !/nav|toc/.test(e.filename))
let html = ''
for (const f of files) html += ((await f.getData(new TextWriter())).match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] ?? '').replace(/<img[^>]*>/g, '').replace(/<(section|div)[^>]*id="pg-(header|footer)"[\s\S]*?<\/\1>/g, '')
const browser = await chromium.launch(EDGE), page = await browser.newPage()
const print = async (body, css, path, more = {}) => { await page.setContent(`<html lang="en"><style>${css}</style><body>${body}</body></html>`); await page.pdf({ path, width: '130mm', height: '200mm', margin: { top: '20mm', bottom: '18mm', left: '16mm', right: '16mm' }, ...more }) }
await print(html, 'body{font:10.5pt/1.35 Georgia,serif;text-align:justify;hyphens:auto}p{margin:0;text-indent:1.4em}h1,h2,h3,h4{text-align:center;text-indent:0;break-before:page}', join(T, 'book.pdf'), { displayHeaderFooter: true, headerTemplate: '<div style="font-size:7pt;width:100%;text-align:center">THE HAPPY PRINCE</div>', footerTemplate: '<div style="font-size:7pt;width:100%;text-align:center"><span class="pageNumber"></span></div>' })
await print('<h1>The Happy Prince</h1><p>A map of the city and the river, and a list of the people.</p>', '', join(dir, 'The Happy Prince.pdf')) // what shops put beside a recording
await print('<div style="background:#ddd;height:150mm;break-after:page"></div>'.repeat(5), '', join(T, 'scan.pdf'))
await browser.close()

let bad = 0
const count = s => s.split('THE HAPPY PRINCE').length - 1
const ok = (what, good, more = '') => { if (!good) bad++; console.log(`${good ? 'ok  ' : 'FAIL'} - ${what}${more ? `  (${more})` : ''}`) }
const run = (...a) => execFileSync(process.execPath, [maker, ...a, '--config', join(T, 'config.json')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const now = () => JSON.parse(readFileSync(join(work, 'status.json'), 'utf8')).books[0]
const press = (id, action) => { mkdirSync(join(work, 'decisions'), { recursive: true }); writeFileSync(join(work, 'decisions', `${id}.json`), JSON.stringify({ action })) } // what the plugin writes
const published = join(T, 'library', 'Oscar Wilde', 'The Happy Prince', 'The Happy Prince.epub'), report = join(work, 'reports', 'Oscar Wilde - The Happy Prince.json'), slim = join(work, 'Oscar Wilde - The Happy Prince', 'slim.epub')

run('scan'); ok('a PDF with a map beside the recording is not taken for the book', now().state === 'needs ebook', now().state)
copyFileSync(join(T, 'scan.pdf'), join(ebooks, 'Oscar Wilde - The Happy Prince.pdf')); run('scan'); ok('a scan says what it is', /scanned PDF/.test(now().state), now().state)
rmSync(join(ebooks, 'Oscar Wilde - The Happy Prince.pdf')); copyFileSync(join(T, 'book.pdf'), join(ebooks, 'Oscar Wilde - The Happy Prince.pdf')); run('scan'); ok('the PDF of the book is found by its name', now().state === 'ready', now().state)
console.log(run('auto').trim().replace(/^/gm, '       '))
ok('a read-along is made from it', now().state === 'done' && now().pdf && now().matched > 0.9 && existsSync(published), `${now().state}, ${now().matched}`)
{
    const z = new ZipReader(new BlobReader(new Blob([readFileSync(published)]))), list = await z.getEntries(), text = async re => (await Promise.all(list.filter(e => re.test(e.filename)).map(e => e.getData(new TextWriter())))).join('\n')
    const words = (await text(/chapter.*html$/)).replace(/<head>[\s\S]*?<\/head>/g, '').replace(/<[^>]+>/g, ''), map = JSON.parse(await text(/readalongfin\.json$/))
    ok('its text has no page numbers and no running titles in it', !/THE HAPPY PRINCE\s+\d+|\n\s*\d{1,3}\s*\n/.test(words) && count(words) < 10, `the title is there ${count(words)} times, as headings; it stood above every one of 59 pages`)
    ok('every word has its time, and the audio stays where it is', map.made.words?.sentences > 800 && map.made.ebook.endsWith('.pdf') && list.every(e => !/\.m4b$/.test(e.filename)), `${map.made.words?.words} words`)
}
run('auto'); ok('nothing new: nothing is made', now().state === 'done')

// ---- as if the check had held it
const hold = () => { const r = JSON.parse(readFileSync(report)); delete r.approved; mkdirSync(join(slim, '..'), { recursive: true }); if (existsSync(published)) renameSync(published, slim); writeFileSync(report, JSON.stringify({ ...r, verdict: 'review', problems: ['58 sentences in a row are not narrated, at 9% of the text: "one" … "two"'] })); run('scan') }
hold(); const { id } = now()
ok('held: approve, reprocess and reject are offered, with the reason', now().can?.join() === 'approve,again,reject' && now().why?.[0].startsWith('58') && /^[\da-f]{12}$/.test(id), JSON.stringify(now().can))
press(id, 'reject'); run('auto'); ok('reject: left out, and not made again', now().state === 'rejected' && now().can?.join() === 'back' && !existsSync(published))
run('auto'); ok('and it stays so', now().state === 'rejected')
press(id, 'back'); run('auto'); ok('undo: waits for a decision again', now().state.startsWith('held') && now().can?.includes('approve'))
press(id, 'approve'); run('auto'); ok('approve: in the library', now().state === 'done' && now().approved && existsSync(published) && !existsSync(slim), now().can?.join())
press(id, 'back'); run('auto'); ok('undo: out of the library, and waiting', now().state.startsWith('held') && !existsSync(published) && existsSync(slim))
press(id, 'nonsense'); press('0123456789ab', 'approve'); writeFileSync(join(work, 'decisions', 'aaaaaaaaaaaa.json'), '{"act'); run('auto')
ok('nonsense, a book that is gone, half a file: nothing happens, and they are cleared away', now().state.startsWith('held') && !readdirSync(join(work, 'decisions')).length)
press(id, 'again'); run('auto'); ok('reprocess: made once more, good this time', now().state === 'done' && !now().approved && existsSync(published), `${now().matched}`)
hold(); console.log(`       ${run('accept', '--only', 'happy').trim()}`); ok('the command line can do the same', now().state === 'done' && existsSync(published))
hold(); { const r = JSON.parse(readFileSync(report)); writeFileSync(report, JSON.stringify({ ...r, problems: ['12 timings run backwards'] })); run('scan') } ok('broken timings cannot be approved', now().can?.join() === 'again,reject')
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)
