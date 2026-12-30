// The book maker meets what an earlier run, or an earlier version, left behind. Makes nothing: needs no Storyteller.
//   node test/e2e/pipeline-leftovers.mjs [path of another readalong.mjs]
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'

const maker = resolve(process.argv[2] ?? fileURLToPath(new URL('../../pipeline/readalong.mjs', import.meta.url)))
const FF = 'C:/Program Files/Jellyfin/Server/ffmpeg.exe', root = mkdtempSync(join(tmpdir(), 'gra-maker-'))
const at = (...p) => join(root, ...p), assert = (c, m) => { if (!c) throw new Error(m) }
let bad = 0, n = 0
const test = async (name, fn) => { n++; try { await fn(); console.log(`ok   - ${name}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${e.message.split('\n')[0]}`) } }
try {
    mkdirSync(at('audiobooks'), { recursive: true }); mkdirSync(at('work', 'reports'), { recursive: true }); mkdirSync(at('library'))
    execFileSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', '60', '-c:a', 'aac', '-b:a', '16k', at('silence.m4b')])
    const words = Array.from({ length: 155 }, (_, i) => `word${i}`).join(' ')
    // two authors, one title
    for (const author of ['Ann Author', 'Ben Writer']) {
        const dir = at('audiobooks', author, 'Home'); mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'Home.m4b'), readFileSync(at('silence.m4b')))
        const zip = new ZipWriter(new Uint8ArrayWriter())
        await zip.add('mimetype', new TextReader('application/epub+zip'), { level: 0 })
        await zip.add('META-INF/container.xml', new TextReader('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="b.opf"/></rootfiles></container>'))
        await zip.add('b.opf', new TextReader(`<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Home</dc:title><dc:creator>${author}</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`))
        await zip.add('a.xhtml', new TextReader(`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${words}</p></body></html>`))
        writeFileSync(join(dir, 'Home.epub'), await zip.close())
    }
    writeFileSync(at('config.json'), JSON.stringify({ audiobooks: [at('audiobooks')], ebooks: [], library: at('library'), work: at('work'), ffprobe: 'C:/Program Files/Jellyfin/Server/ffprobe.exe', stalign: at('no-such-tool.js'), waitForStreams: false, freeCardMB: 0, settleSeconds: 0 }))
    const run = command => { const r = spawnSync(process.execPath, [maker, command, '--config', at('config.json')], { encoding: 'utf8', timeout: 60000 }); return { code: r.status, out: r.stdout + r.stderr } }
    const status = () => JSON.parse(readFileSync(at('work', 'status.json'), 'utf8')).books.map(b => `${b.author}: ${b.state}`)
    const stamp = author => ['Home.epub', 'Home.m4b'].map(f => { const s = statSync(at('audiobooks', author, 'Home', f)); return `${s.size}.${Math.round(s.mtimeMs)}` }).join(',')
    const held = (author, why) => ({ title: 'Home', author, verdict: 'review', coverage: 0.85, problems: [why], stamp: stamp(author) })

    await test('both books are found and ready', async () => {
        const r = run('scan')
        assert(r.code === 0 && status().every(s => s.endsWith('ready')), r.out)
    })
    await test('a book that failed stays set aside, also when another author has the same title', async () => {
        const r = run('auto') // both fail: there is no Storyteller
        assert(r.code === 0, r.out)
        const s = run('scan') && status()
        assert(s.length === 2 && s.every(x => x.includes('held (error)')), `would be tried again and again: ${s.join(' | ')}`)
    })
    await test('a failed book leaves no big or temporary files', async () => {
        const left = readdirSync(at('work'), { recursive: true }).filter(f => /temp|emissions|full\.epub|prepared/.test(f))
        assert(!left.length, left.join(', '))
    })
    await test('a review report of an earlier version is found again, with its folder', async () => {
        rmSync(at('work', 'reports'), { recursive: true }); mkdirSync(at('work', 'reports'))
        for (const f of readdirSync(at('work'))) if (/Home/.test(f)) rmSync(at('work', f), { recursive: true })
        writeFileSync(at('work', 'reports', 'Home.json'), JSON.stringify(held('Ben Writer', 'old report')))
        mkdirSync(at('work', 'Home')); writeFileSync(at('work', 'Home', 'slim.epub'), 'x')
        run('scan')
        const s = status()
        assert(s.includes('Ben Writer: held (review): old report') && s.includes('Ann Author: ready'), s.join(' | '))
        assert(readdirSync(at('work')).some(f => f !== 'Home' && /Ben Writer/.test(f) && existsSync(at('work', f, 'slim.epub'))) , 'the folder waiting for review was not taken over')
    })
    await test('a lock left by a crash does not block for ever, even if its number belongs to another program now', async () => {
        writeFileSync(at('work', 'running.lock'), String(process.pid)) // this test is alive, but is not the maker
        const old = new Date(Date.now() - 3600e3); utimesSync(at('work', 'running.lock'), old, old)
        rmSync(at('work', 'status.json'), { force: true })
        run('auto')
        assert(existsSync(at('work', 'status.json')), 'nothing happened: the run thinks another one is busy')
    })
    await test('a lock of a run that is really going on is respected', async () => {
        writeFileSync(at('work', 'running.lock'), String(process.pid)); rmSync(at('work', 'status.json'), { force: true })
        run('auto')
        assert(!existsSync(at('work', 'status.json')), 'two runs at once')
        rmSync(at('work', 'running.lock'))
    })
    await test('files cut off by a power failure cost a rescan, not every later run', async () => {
        const cache = readdirSync(at('work')).find(f => /^scan-cache/.test(f))
        writeFileSync(at('work', cache), readFileSync(at('work', cache), 'utf8').slice(0, 40))
        for (const f of readdirSync(at('work', 'reports'))) writeFileSync(at('work', 'reports', f), '{"title":"Ho')
        const r = run('scan')
        assert(r.code === 0 && status().length === 2, r.out)
    })
    await test('caches of earlier versions are removed', async () => {
        writeFileSync(at('work', 'scan-cache-2.json'), '{}'); run('scan')
        assert(!existsSync(at('work', 'scan-cache-2.json')), 'scan-cache-2.json is still there')
    })
} finally { rmSync(root, { recursive: true, force: true }) }
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
