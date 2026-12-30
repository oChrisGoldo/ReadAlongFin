// Everything a new user can get wrong: steps left out or in the wrong order, the wrong kind of library, broken books,
// settings with typos. Nothing may break Jellyfin, nothing may hang, and what cannot work has to be said.
//   node test/systems/careless.mjs [--only books]      (Docker; build first)
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { EDGE, signIn } from './checks.mjs'
import { FT, RAF, PLUGIN, DEVFOLDER as DEV, assert, docker, fresh, quiet, reporter, root, sleep } from './fresh.mjs'
import { makeMess } from './mess.mjs'

const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '', want = w => !only || only.split(',').includes(w)
const { test, end } = reporter(), shots = join(DEV, 'logs', 'careless'), MESS = join(DEV, 'work', 'mess'), B = join(DEV, 'books'), L = join(DEV, 'pipeline-test', 'listen'); mkdirSync(shots, { recursive: true })
const inPages = async s => { const h = await (await fetch(`${s.base}/web/index.html`)).text(), c = await (await fetch(`${s.base}/web/config.json`)).json(); return /id="readalongfin-player"/.test(h) && c.plugins.includes('ReadAlongFinPlayer') }
const reader = p => p.waitForFunction(() => document.getElementById('readAlongFin')?.shadowRoot.querySelector('.loading')?.hidden, null, { timeout: 45000 })

// ------------------------------------------------------------------ an old Jellyfin
if (want('old')) {
    const s = await fresh({ name: 'raf-old', port: 18150, image: 'jellyfin/jellyfin:10.11' })
    try {
        await s.wizard(); await s.repositories()
        await test('Jellyfin 10.11: the catalog does not offer it', async () => { const p = await s.patient(async () => { const x = await s.call('GET', '/Packages'); if (!x.length) throw new Error('no catalog'); return x }); assert(!p.find(x => x.name === RAF)?.versions.length, 'it is offered') })
        await test('Jellyfin 10.11: copied in by hand all the same: it is refused, and Jellyfin starts', async () => {
            docker('exec', s.name, 'mkdir', '-p', '/config/plugins/ReadAlongFin'); docker('cp', join(root, 'dist/plugin/ReadAlongFin.dll'), `${s.name}:/config/plugins/ReadAlongFin/`); await s.restart()
            const p = await s.plugin(); return `the plugin is ${p[0]?.Status ?? 'not listed'}`
        })
    } finally { s.clean() }
}

// ------------------------------------------------------------------ steps left out, or in the wrong order
if (want('steps')) {
    const s = await fresh({ name: 'raf-steps', port: 18151, mounts: [[B, '/books:ro'], [L, '/listen:ro']] })
    try {
        await s.wizard(); await s.repositories(); await s.library('Books', 'books', '/books')
        await test('installed, but not restarted: Jellyfin is as it was', async () => { await s.install(RAF); assert(!await inPages(s)); assert((await s.raw('GET', '/ReadAlongFin/Setup')).status === 404 && (await fetch(`${s.base}/web/`)).ok); return (await s.plugin())[0].Status })
        await test('restarted without File Transformation: said on the plugin\'s page', async () => { await s.restart(); const x = await s.call('GET', '/ReadAlongFin/Setup'); assert(!x.fileTransformation && !x.inPages, x) })
        await test('File Transformation installed afterwards: works after the next restart', async () => { await s.install(FT); await s.restart(); await s.patient(async () => { if (!await inPages(s)) throw new Error('the reader is not in the pages') }) })
        await test('installed from the catalog and by hand as well: one of them runs', async () => {
            docker('exec', s.name, 'mkdir', '-p', '/config/plugins/ReadAlongFin'); docker('cp', join(root, 'dist/plugin/ReadAlongFin.dll'), `${s.name}:/config/plugins/ReadAlongFin/`); await s.restart()
            await s.patient(async () => { if (!await inPages(s)) throw new Error('the reader is not in the pages') }); assert((await s.raw('GET', '/ReadAlongFin/Setup')).status === 200, `the addresses answer ${(await s.raw('GET', '/ReadAlongFin/Setup')).status}`)
            const p = await s.plugin() // Jellyfin itself throws the second copy away
            for (const x of p) await s.call('DELETE', `/Plugins/${x.Id}/${x.Version}`); await s.restart(); docker('exec', s.name, 'rm', '-rf', '/config/plugins/ReadAlongFin'); await s.install(RAF); await s.restart(); return `${p.length} listed, ${p[0].Status}`
        })
        await test('switched off and on under Plugins', async () => {
            const p = (await s.plugin())[0]; await s.call('POST', `/Plugins/${p.Id}/${p.Version}/Disable`); await s.restart(); assert(!await inPages(s)); await s.call('POST', `/Plugins/${p.Id}/${p.Version}/Enable`); await s.restart(); await s.patient(async () => { if (!await inPages(s)) throw new Error('it did not come back') })
        })
        await test('File Transformation removed again: books open in the standard reader, and it is said', async () => {
            const p = (await s.plugin(FT))[0]; await s.call('DELETE', `/Plugins/${p.Id}/${p.Version}`); await s.restart(); assert(!await inPages(s)); const x = await s.call('GET', '/ReadAlongFin/Setup'); assert(!x.fileTransformation, x); await s.install(FT); await s.restart()
        })
        await test('the settings file is damaged: Jellyfin starts, the plugin runs with its defaults', async () => {
            docker('exec', s.name, 'sh', '-c', 'echo "<PluginConfiguration><Enabled>maybe</Enabled><Audio" > /config/plugins/configurations/ReadAlongFin.xml'); await s.restart(); const c = await s.call('GET', `/Plugins/${PLUGIN}/Configuration`); assert(c.Enabled === true && Array.isArray(c.AudioRoots), c); await s.patient(async () => { if (!await inPages(s)) throw new Error('the reader is not in the pages') })
        })
        await test('settings with typos: nothing breaks, wrong folders are named', async () => {
            const url = `/Plugins/${PLUGIN}/Configuration`, c = await s.call('GET', url), roots = ['  /listen  ', '"/listen"', 'listen', '/listen/', '\\\\server\\share', 'C:\\Books', '/listen/Test Author/An MP3 Book/An MP3 Book.mp3', '', '/', '/not there', '../..', 'x'.repeat(5000), '/nul\u0001l']
            await s.call('POST', url, { ...c, AudioRoots: roots, WorkflowStatus: '/etc/passwd' }); const x = await s.call('GET', '/ReadAlongFin/Setup'); assert((await s.raw('GET', '/ReadAlongFin/Status')).status === 404)
            for (const b of (await s.items('Book')).slice(0, 3)) await s.call('GET', `/ReadAlongFin/Items/${b.Id}/Info`); await s.call('GET', '/ReadAlongFin/Formats'); await s.call('GET', '/ReadAlongFin/Ratings')
            await s.call('POST', url, { ...c, AudioRoots: null }).catch(() => {}); await s.call('GET', '/ReadAlongFin/Setup'); await s.call('GET', '/ReadAlongFin/Formats'); await s.call('POST', url, c); return `${x.missing.length} folders named`
        })
        await test('notes cannot be written (wrong owner of the folder): said as an error, reading goes on', async () => {
            let b = null; for (let i = 0; i < 60 && !b; i++) { b = (await s.items('Book')).find(x => /readaloud/.test(x.Path)); if (!b) { if (i % 15 === 0) await s.call('POST', '/Library/Refresh'); await sleep(2000) } } // all these restarts may have cut off the scan
            const at = new Date().toISOString(); docker('exec', s.name, 'sh', '-c', 'rm -rf /config/plugins/configurations/ReadAlongFin; echo x > /config/plugins/configurations/ReadAlongFin')
            const r = await s.raw('PUT', `/ReadAlongFin/Items/${b.Id}/Marks/11111111-2222-3333-4444-555555555555`, { kind: 'bookmark', created: at, updated: at, spot: { fraction: 0.1 } }); const l = await s.raw('GET', `/ReadAlongFin/Items/${b.Id}/Marks`), h = await s.raw('GET', '/ReadAlongFin/History')
            docker('exec', s.name, 'rm', '-f', '/config/plugins/configurations/ReadAlongFin'); assert(r.status >= 500 && l.ok && h.ok, [r.status, l.status, h.status]); return `saving answers ${r.status}, reading works`
        })
        await test('removed, everything cleaned up, installed again', async () => {
            await s.call('DELETE', '/ReadAlongFin/Saved'); const p = (await s.plugin())[0]; await s.call('DELETE', `/Plugins/${p.Id}/${p.Version}`); await s.restart(); assert(!await inPages(s) && (await s.raw('GET', '/ReadAlongFin/Setup')).status === 404)
            const left = docker('exec', s.name, 'sh', '-c', 'find /config /cache -iname "*readalong*" -not -path "*/log/*" 2>/dev/null || true'); await s.install(RAF); await s.restart(); await s.patient(async () => { if (!await inPages(s)) throw new Error('the reader is not in the pages') }); assert(!left, `left behind: ${left.replace(/\n/g, ' ')}`)
        })
    } finally { s.clean() }
}

// ------------------------------------------------------------------ the wrong kind of library, and broken books
if (want('books')) {
    const mess = await makeMess(MESS, { rabbit: join(B, 'The Velveteen Rabbit (readaloud).epub'), plain: join(B, 'The Velveteen Rabbit (plain gutenberg).epub'), m4b: join(L, 'Test Author/Old Favourites/Old First/Old First.m4b'), mp3: join(L, 'Test Author/An MP3 Book/An MP3 Book.mp3') })
    const s = await fresh({ name: 'raf-books', port: 18152, mounts: [[MESS, '/mess:ro'], [B, '/books:ro'], [L, '/listen:ro']] }), browser = await chromium.launch(EDGE)
    try {
        await s.wizard(); await s.repositories(); await s.install(FT, RAF); await s.restart()
        await s.library('Mess', 'books', '/mess'); await s.patient(async () => { if ((await s.items()).filter(i => /^\/mess/.test(i.Path)).length < 25) throw new Error('still looking for books') }, 60); await sleep(6000)
        const items = await s.items(); console.log(`       Jellyfin lists ${items.length} of ${mess.filter(m => m.does !== 'skip').length} things`)
        const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } }), page = await ctx.newPage(), errors = []; page.on('pageerror', e => { if (/readalongfin/i.test(`${e.stack}`)) errors.push(e.message) }); await signIn(page, s.base, s.creds)
        await page.addInitScript(() => { const seen = window.__said = []; new MutationObserver(l => { for (const m of l) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches?.('.toast,.dialogContainer,.MuiSnackbar-root') || n.querySelector?.('.toast,.formDialogHeaderTitle'))) seen.push(n.innerText.replace(/\s+/g, ' ').slice(0, 200)) }).observe(document, { childList: true, subtree: true }) })
        for (const m of mess.filter(m => m.does !== 'skip')) {
            const item = items.find(i => i.Path === `/mess/${m.file}`)
            await test(`${m.why}: ${m.file.split('/').pop().slice(0, 60)}`, async () => {
                if (!item) { assert(m.does === 'say', 'Jellyfin does not list it'); return 'Jellyfin does not list it' }
                await page.goto(`${s.base}/web/#/home`); await page.reload(); await page.goto(`${s.base}/web/#/details?id=${item.Id}`)
                const b = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible, .mainDetailButtons .btnResume:not(.hide):visible').first(); await b.waitFor({ timeout: 25000 }); await sleep(400); await b.click()
                const t0 = Date.now(); let end = null
                while (!end && Date.now() - t0 < 60000) {
                    await sleep(250)
                    end = await page.evaluate(() => { const h = document.getElementById('readAlongFin'), s = h?.shadowRoot; if (h && s.querySelector('.loading')?.hidden) return 'ours'; if (!h && document.querySelector('#bookPlayer')) return 'standard'; if (!h && [...document.querySelectorAll('audio')].some(a => a.currentTime > 0.05)) return 'jellyfin plays it'; return null })
                    if (!end && Date.now() - t0 > 4000 && !await page.locator('#readAlongFin').count() && (await page.evaluate(() => window.__said.length))) end = 'said'
                    if (!end && Date.now() - t0 > 20000 && !await page.locator('#readAlongFin').count()) end = 'nothing'
                }
                const said = await page.evaluate(() => window.__said.filter(Boolean)), took = ((Date.now() - t0) / 1000).toFixed(1)
                if (end === 'ours') {
                    await sleep(600); const v = await page.evaluate(() => { const s = document.getElementById('readAlongFin').shadowRoot, b = s.querySelector('foliate-view')?.renderer?.getContents?.()[0]?.doc?.body, c = b?.innerText?.trim() ?? ''; return { letters: c.length, pictures: b?.querySelectorAll('img, svg').length ?? 0, status: s.querySelector('.status')?.textContent ?? '', hacked: window.hacked } }); assert(!v.hacked, 'the script in the book ran')
                    if (/\.epub$/.test(m.file) && !/^Listen/.test(m.file)) assert(v.letters > 0 || v.pictures, ['an empty page', v])
                    const play = page.locator('#readAlongFin [data-act=play]:visible').first(); if (await play.count() && await play.isEnabled()) { await play.click({ timeout: 3000 }).catch(() => {}); await sleep(2500); v.status = await page.evaluate(() => document.getElementById('readAlongFin')?.shadowRoot.querySelector('.status')?.textContent ?? '') || v.status }
                    if (/damaged/.test(m.why) || m.does === 'say') assert(v.status, 'nothing is said when play is pressed')
                    await page.locator('#readAlongFin [data-act=close]').first().click(); await page.waitForFunction(() => !document.getElementById('readAlongFin'), null, { timeout: 15000 })
                    if (v.status) said.push(v.status)
                }
                assert(end && end !== 'nothing', `nothing happens and nothing is said after ${took} s`); assert(!errors.length, `error in the page: ${errors.splice(0).join('; ')}`)
                if (m.does === 'read') assert(end !== 'said', `it does not open: ${said.join(' / ')}`)
                else if (/\.epub$/.test(m.file)) assert(end === 'said' && /damaged|not an EPUB|no pages|DRM/.test(said.join()), `${end}: ${said.join(' / ')}`)
                return `${end}, ${took} s${said.length ? `: ${said.join(' / ').slice(0, 160)}` : ''}`
            })
        }
        await test('nothing of it filled the log with errors', async () => { const e = s.errors(); assert(e.length < 5, `${e.length} errors, such as ${e[0]}`); return `${e.length}` })
        // the same folders in libraries of the wrong kind
        for (const [n, type] of [['Mixed', ''], ['Music', 'music'], ['Films', 'movies']]) await test(`a library of the type ${n}`, async () => {
            await s.library(n, type, '/books'); await s.library(`${n} 2`, type, '/listen'); await sleep(12000); const v = await s.call('GET', '/ReadAlongFin/Formats'); assert((await s.raw('GET', '/ReadAlongFin/Ratings')).ok && (await fetch(`${s.base}/web/`)).ok)
            const all = await s.items(), x = all.find(i => i.Type === 'Book' && /^\/books\/.*readaloud/.test(i.Path)); let r = 'its books are not listed by Jellyfin'
            if (x) { await page.goto(`${s.base}/web/#/home`); await page.goto(`${s.base}/web/#/details?id=${x.Id}`); const b = page.locator('.mainDetailButtons .btnPlay:not(.hide):visible, .mainDetailButtons .btnResume:not(.hide):visible').first(); await b.waitFor(); await sleep(500); await b.click(); await reader(page); await page.locator('#readAlongFin [data-act=close]').first().click(); await page.waitForFunction(() => !document.getElementById('readAlongFin')); r = 'a read-along opens' }
            r += `; recordings are ${[...new Set(all.filter(i => /^\/listen/.test(i.Path)).map(i => i.Type))].join(', ') || 'not listed'}`; for (const l of [n, `${n} 2`]) await s.call('DELETE', `/Library/VirtualFolders?name=${encodeURIComponent(l)}&refreshLibrary=true`); await sleep(3000); return r
        })
        await page.screenshot({ path: join(shots, 'last.png') })
    } finally { await browser.close(); if (!process.argv.includes('--keep')) s.clean() }
}
end()
