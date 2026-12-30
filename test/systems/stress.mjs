// Rough treatment: somebody who presses everything, a server that goes away in the middle of a sentence, requests full of
// garbage, forty people at once, a library of thousands of books.
//   node test/systems/stress.mjs [--only monkey,faults,garbage,load,big] [--minutes 2] [--seed 1]      (Docker; build first)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join((await import('../../paths.mjs')).DEV, 'tools', 'browsers')
const { chromium, webkit, devices } = await import('playwright-core')
const { EDGE, signIn, openBook, findBooks } = await import('./checks.mjs')
const { FT, RAF, PLUGIN, DEVFOLDER: DEV, assert, docker, fresh, reporter, sleep } = await import('./fresh.mjs')

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }, want = w => !arg('only') || arg('only').split(',').includes(w)
const { test, end } = reporter(), MINUTES = +arg('minutes', 2), SEED = +arg('seed', 1), shots = join(DEV, 'logs', 'stress'); mkdirSync(shots, { recursive: true })
const random = seed => { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const memory = s => docker('stats', '--no-stream', '--format', '{{.MemUsage}}', s.name).split('/')[0].trim(), at = () => new Date().toISOString()

const copy = join(DEV, 'work', 'stress-books'); rmSync(copy, { recursive: true, force: true }); mkdirSync(copy, { recursive: true })
const s = await fresh({ name: 'raf-stress', port: 18155, mounts: [[join(DEV, 'books'), '/books:ro'], [join(DEV, 'pipeline-test', 'listen'), '/listen:ro'], [copy, '/big:ro']] })
const running = []
try {
    await s.wizard(); await s.repositories(); await s.install(FT, RAF); await s.restart(); await s.library('Books', 'books', '/books'); await s.library('Audiobooks', 'books', '/listen')
    s.books = (await s.call('GET', '/Library/VirtualFolders')).find(l => l.Name === 'Books').ItemId
    const { RABBIT, LOST, PLAIN, FIRST } = await findBooks(s.call, s.user), g = (id, w) => `/ReadAlongFin/Items/${id}/${w}`
    const edge = await chromium.launch(EDGE); running.push(edge)
    const watch = page => { const e = []; page.on('pageerror', x => { if (/readalongfin/i.test(`${x.stack}`)) e.push(`${x.message} ${/at (.*)/.exec(x.stack)?.[1]?.slice(0, 60) ?? ''}`) }); page.on('dialog', d => d.dismiss().catch(() => {})); return e }
    const audio = page => page.evaluate(() => { const a = document.getElementById('readAlongFin')?.shadowRoot.querySelector('audio') ?? null; return a && { t: a.currentTime, paused: a.paused } }), app = (page, f, ms = 40000) => page.waitForFunction(f, null, { timeout: ms })
    const shut = async page => { await page.locator('#readAlongFin [data-act=close]').first().click({ force: true }); await app(page, () => !document.getElementById('readAlongFin'), 15000) }

    // -------------------------------------------------------------- somebody who presses everything
    if (want('monkey')) for (const [n, engine, device] of [['a phone', edge, { ...devices['Pixel 7'] }], ['a desk', edge, { viewport: { width: 1280, height: 820 } }], ['an iPad', null, { ...devices['iPad Pro 11'] }]].filter(d => !arg('device') || d[0].includes(arg('device')))) await test(`everything pressed at random for ${MINUTES} minutes: ${n}`, async () => {
        const browser = engine ?? await webkit.launch(), ctx = await browser.newContext(device), page = await ctx.newPage(), errors = watch(page), told = [], said = [], r = random(SEED + n.length), pick = a => a[Math.floor(r() * a.length)], did = [], until = Date.now() + MINUTES * 60000
        await page.addInitScript(() => { // what happened last, for when a book does not open
            const t = window.__trace = [], put = (...a) => { t.push(`${Math.round(performance.now())} ${a.join(' ')}`); if (t.length > 14) t.shift() }, back = history.back; history.back = () => { put('back()', new Error().stack.split('\n').slice(1, 7).map(l => l.replace(/@?\(?https?:\S*/, '').trim()).join('<')); back.call(history) }
            addEventListener('popstate', e => put('popstate', e.state?.readAlongFin?.slice(0, 4) ?? '-', location.hash.slice(-6))); addEventListener('click', e => { if (e.target.closest?.('.btnPlay,.btnResume')) put('play pressed'); if (e.composedPath()[0]?.closest?.('[data-act=close]')) put('close pressed') }, true); addEventListener('keydown', e => { if (e.key === 'Escape') put('Escape') }, true)
            let was = false; new MutationObserver(() => { const is = !!document.getElementById('readAlongFin'); if (is !== was) put(is ? 'reader comes' : 'reader goes'); was = is }).observe(document, { childList: true, subtree: true })
        })
        page.on('console', m => { if (/ReadAlongFin\]/.test(m.text())) said.push(m.text().slice(15, 160)); if (m.type() === 'error') told.push(m.text().slice(0, 200)) }); page.setDefaultTimeout(8000); if (!engine) running.push(browser)
        try {
            await signIn(page, s.base, s.creds); await openBook(page, s.base, RABBIT.Id); let opened = 1, offline = 0, reloads = 0
            while (Date.now() < until) {
                const open = await page.evaluate(() => !!document.getElementById('readAlongFin')).catch(() => false)
                if (!open) {
                    const id = pick([RABBIT, LOST, PLAIN, FIRST]).Id; await ctx.setOffline(false); offline = 0
                    // a page of Jellyfin that was asked for without a connection stays empty until it is loaded again
                    try { await openBook(page, s.base, id, 20000) } catch (e) {
                        // or the test browser does not press at all: then no click has come since the page changed
                        const t = await page.evaluate(() => window.__trace ?? []).catch(() => []), pressed = t.slice(t.findLastIndex(x => /popstate/.test(x)) + 1).some(x => /play pressed/.test(x))
                        if (!did.slice(-60).includes('offline') && pressed) throw e
                        reloads++; await page.goto(`${s.base}/web/#/home`); await page.reload(); await openBook(page, s.base, id)
                    }
                    opened++; did.push('open'); continue
                }
                const x = r(); let what = ''
                try {
                    if (x < 0.55) { // a button, a field or a line that can be seen
                        what = await page.evaluate(q => {
                            const s = document.getElementById('readAlongFin')?.shadowRoot; if (!s) return ''; const all = [...s.querySelectorAll('button,select,input,a,summary')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.height && b.top < innerHeight && b.left < innerWidth && e.checkVisibility() && !e.disabled }), e = all[Math.floor(q[0] * all.length)]; if (!e) return ''
                            const n = `${e.tagName.toLowerCase()} ${e.dataset.act ?? e.name ?? e.className}`; if (e.dataset.act === 'export') return n
                            if (e.tagName === 'SELECT') { e.selectedIndex = Math.floor(q[1] * e.options.length); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })) }
                            else if (e.tagName === 'INPUT' && e.type !== 'checkbox') { e.value = e.type === 'range' ? +e.min + q[1] * (e.max - e.min) : e.type === 'time' ? `${String(Math.floor(q[1] * 24)).padStart(2, '0')}:30` : ['', '7', 'the', '-3', '😀', 'x'.repeat(3000)][Math.floor(q[1] * 6)]; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })) }
                            else e.click(); return n
                        }, [r(), r()])
                    } else if (x < 0.72) { const v = page.viewportSize(), a = [r() * v.width, r() * v.height]; what = 'tap'; device.hasTouch ? await page.touchscreen.tap(...a) : await page.mouse.click(...a, { clickCount: r() < 0.2 ? 2 : 1, button: r() < 0.1 ? 'right' : 'left' }) }
                    else if (x < 0.88) { const k = pick(['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Space', 'Escape', 'h', 'b', 't', '/', 'PageDown', 'PageUp', 'Home', 'End', 'Enter', 'Tab', 'm', '1']); what = `key ${k}`; await page.keyboard.press(k) }
                    else if (x < 0.92) { what = 'turned'; const v = page.viewportSize(); await page.setViewportSize(r() < 0.5 ? { width: v.height, height: v.width } : { width: 320 + Math.floor(r() * 1100), height: 320 + Math.floor(r() * 700) }) }
                    else if (x < 0.96) { what = offline ? 'online' : 'offline'; offline = !offline; await ctx.setOffline(!!offline) }
                    else if (x < 0.975) { what = 'back'; await page.goBack({ timeout: 4000 }).catch(() => {}) }
                    else { what = 'a rest'; await sleep(1500) }
                } catch (e) { if (!/Timeout|closed|detached|navigation|Target/i.test(e.message)) throw e }
                did.push(what); await sleep(r() * 90)
                const alive = await Promise.race([page.evaluate(() => 1), sleep(9000).then(() => 0)]); assert(alive, `the page hangs after: ${did.slice(-8).join(', ')}`); assert(!errors.length, `${errors[0]} after: ${did.slice(-8).join(', ')}`)
            }
            // and then it still has to work
            await ctx.setOffline(false); if (device.viewport) await page.setViewportSize(device.viewport); await page.goto(`${s.base}/web/#/home`); await page.reload(); await openBook(page, s.base, RABBIT.Id); const p = page.locator('#readAlongFin [data-act=play]:visible').first()
            if ((await audio(page))?.paused !== false) await p.click(); await app(page, () => { const a = document.getElementById('readAlongFin').shadowRoot.querySelector('audio'); return a && !a.paused && a.currentTime > 0 }); await shut(page); assert(!errors.length, errors)
            return `${did.length} actions, ${opened} books opened${reloads ? `, Jellyfin's page loaded again ${reloads} times` : ''}; works afterwards`
        } catch (e) {
            await page.screenshot({ path: join(shots, `${n}.png`) }).catch(() => {})
            const where = await page.evaluate(() => ({ at: location.hash, reader: document.getElementById('readAlongFin')?.shadowRoot.querySelector('.root')?.dataset.stage ?? null, dialogs: document.querySelectorAll('.dialogContainer').length, trace: window.__trace })).catch(() => 'the page does not answer')
            writeFileSync(join(shots, `${n}.json`), JSON.stringify({ message: e.message, did: did.slice(-60), where, said: said.slice(-40), told: told.slice(-20) }, null, 1))
            throw new Error(`${e.message.split('\n')[0]} -- after ${did.length} actions: ${did.slice(-14).join(', ')} -- ${JSON.stringify(where)} -- ${told.slice(-6).join(' | ')}`)
        } finally { await ctx.close().catch(() => {}) }
    })

    // -------------------------------------------------------------- things that happen while somebody reads
    if (want('faults')) {
        const session = async f => { const ctx = await edge.newContext({ viewport: { width: 1200, height: 800 } }), page = await ctx.newPage(), errors = watch(page); try { await signIn(page, s.base, s.creds); await openBook(page, s.base, RABBIT.Id); await page.locator('#readAlongFin [data-act=play]:visible').first().click(); await app(page, () => document.getElementById('readAlongFin').shadowRoot.querySelector('audio')?.currentTime > 0.5); const x = await f(page, ctx); assert(!errors.length, errors); return x } catch (e) { await page.screenshot({ path: join(shots, 'fault.png') }).catch(() => {}); throw e } finally { await ctx.close() } }
        const said = page => page.evaluate(() => document.getElementById('readAlongFin')?.shadowRoot.querySelector('.status')?.textContent ?? 'the reader is closed')
        await test('the server stops for half a minute while it plays, and comes back', () => session(async page => {
            docker('stop', '-t', '5', s.name); await page.locator('#readAlongFin [data-act=fwd]:visible').first().click(); await sleep(6000); const a = await said(page); docker('start', s.name); await s.up(); await s.enter(); await sleep(3000)
            if ((await audio(page))?.paused) await page.locator('#readAlongFin [data-act=play]:visible').first().click(); await sleep(2500); const t = (await audio(page)).t; await sleep(3000); assert((await audio(page)).t > t, `it does not go on: ${await said(page)}`); await shut(page); await sleep(2500)
            const p = JSON.parse((await s.call('GET', `/DisplayPreferences/readalongfin-${RABBIT.Id}?userId=${s.user}&client=ReadAlongFin`)).CustomPrefs.position); assert(Date.now() - Date.parse(p.updated) < 60000, ['the place was not saved', p.updated]); return `meanwhile: "${a}"`
        }))
        await test('signed out on the server while it plays: it can be closed, and the sign-in page comes', () => session(async page => {
            const tok = await page.evaluate(() => ApiClient.accessToken()); await s.raw('POST', '/Sessions/Logout', undefined, tok); for (let i = 0; i < 4; i++) { await page.locator('#readAlongFin [data-act=fwd]:visible').first().click().catch(() => {}); await sleep(900) }
            const a = await said(page); await shut(page).catch(() => {}); assert(!await page.locator('#readAlongFin').count(), 'the reader cannot be closed'); return `"${a}"`
        }))
        await test('switched off by an administrator while somebody reads', () => session(async page => {
            const url = `/Plugins/${PLUGIN}/Configuration`, c = await s.call('GET', url); await s.call('POST', url, { ...c, Enabled: false }); await page.locator('#readAlongFin [data-act=fwd]:visible').first().click(); await sleep(3000); const a = await said(page); await s.call('POST', url, c); await shut(page); return `"${a}"`
        }))
        await test('the same book in two windows at once: both go on, the later place stays', () => session(async (page, ctx) => {
            const two = await ctx.newPage(); await openBook(two, s.base, RABBIT.Id); for (let i = 0; i < 12; i++) await two.locator('#readAlongFin [data-act=fwd]:visible').first().click(); await sleep(1500); const far = await two.evaluate(() => document.getElementById('readAlongFin').shadowRoot.querySelector('.elapsed').textContent)
            await shut(page); await sleep(1500); await shut(two); await sleep(2000); const p = JSON.parse((await s.call('GET', `/DisplayPreferences/readalongfin-${RABBIT.Id}?userId=${s.user}&client=ReadAlongFin`)).CustomPrefs.position); assert(p.narration.time > 100, [far, p.narration]); return `${far}, saved ${Math.round(p.narration.time)} s`
        }))
        await test('a browser that keeps nothing and lacks the newer features', async () => {
            const ctx = await edge.newContext({ viewport: { width: 1200, height: 800 } }), page = await ctx.newPage(), errors = watch(page)
            await page.addInitScript(() => { const real = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (/^readalongfin/.test(k)) throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v) }; delete CSS.highlights; delete window.Highlight; delete Navigator.prototype.wakeLock; delete Navigator.prototype.mediaSession; Object.defineProperty(window, 'AudioContext', { value: undefined }) })
            try { await signIn(page, s.base, s.creds); await openBook(page, s.base, RABBIT.Id); await page.locator('#readAlongFin [data-act=play]:visible').first().click(); await app(page, () => document.getElementById('readAlongFin').shadowRoot.querySelector('audio')?.currentTime > 0.5); await shut(page); await openBook(page, s.base, LOST.Id); await shut(page); assert(!errors.length, errors) } finally { await ctx.close() }
        })
    }

    // -------------------------------------------------------------- garbage
    if (want('garbage')) await test('3,000 requests full of garbage: never a crash, never an error of the server', async () => {
        const r = random(SEED), pick = a => a[Math.floor(r() * a.length)], junk = () => pick(['', '0', '-1', '99999999999999999999', 'NaN', 'null', '../../etc/passwd', '..%2f..%2fetc%2fpasswd', '%00', '😀', "' OR 1=1 --", '<script>', 'x'.repeat(4000), '1e309', '0,1,2,-5,abc', '[]', '{}', randomUUID(), 'OEBPS/Audio/23980-01.mp3', '%', '+', '\\\\server\\x', 'true', '2026-13-45']), q = () => encodeURIComponent(junk())
        const id = () => pick([RABBIT.Id, LOST.Id, PLAIN.Id, RABBIT.Id, randomUUID(), '00000000000000000000000000000000', 'abc', q()]), deep = '['.repeat(3000) + ']'.repeat(3000)
        const body = () => pick(['', 'x', '{', '[]', 'null', '1', '""', '{}', deep, `{"a":${deep}}`, JSON.stringify({ kind: junk(), updated: junk(), spot: junk() }), '{"kind":1,"updated":2}', '{"kind":"bookmark","updated":5,"deleted":[1],"spot":{"fraction":"x"}}', '{"kind":"bookmark","kind":"bookmark"}', JSON.stringify({ device: junk(), days: { [junk()]: [junk(), -1], '2026-12-30': [1e308, 5] } }), '{"device":"abcdefgh1","days":{"2026-12-30":[1,2,3]}}', JSON.stringify({ goals: { 2027: junk(), [junk()]: 5 }, off: junk() }), '{"goals":{"2027":1.5}}', JSON.stringify({ on: junk(), auto: junk() }), JSON.stringify({ ids: [junk()], rating: junk() }), JSON.stringify({ ids: [LOST.Id], rating: { a: 1 } }), '{"ids":null,"rating":null}', 'x'.repeat(40000)])
        const kinds = [() => ['GET', g(id(), 'Info')], () => ['GET', g(id(), `Parts?path=${q()}&cuts=${q()}&free=${q()}`)], () => ['GET', g(id(), `Audio?path=${q()}&a=${q()}&b=${q()}&v=${q()}`)], () => ['GET', g(LOST.Id, `Audio?path=${encodeURIComponent('Nicholas Sansbury Smith - Extinction Lost.m4b')}&a=${pick([-1, 0, 5, 1e9])}&b=${pick([-1, 0, 3, 1e9])}`)], () => ['GET', g(id(), `Silences?path=${q()}`)], () => ['GET', g(id(), 'Marks')], () => ['PUT', g(id(), `Marks/${pick([randomUUID(), q(), 'short'])}`), body()], () => ['DELETE', g(id(), `Marks/${q()}?at=${q()}`)], () => ['GET', g(id(), 'Marks/Export')], () => ['PUT', g(id(), 'Time'), body()], () => ['PUT', g(id(), 'Finished'), body()], () => ['PUT', '/ReadAlongFin/History', body()], () => ['DELETE', `/ReadAlongFin/History/Finished/${q()}`], () => ['GET', `/ReadAlongFin/Define?word=${q()}`], () => ['GET', `/ReadAlongFin/Client/fonts/${q()}.woff2`], () => ['GET', `/ReadAlongFin/Client/readalongfin.js?v=${q()}`], () => ['GET', g(id(), 'Next')], () => ['POST', '/ReadAlongFin/Ratings', body()], () => ['GET', '/ReadAlongFin/History'], () => ['GET', `/ReadAlongFin/Libraries/${r() < 0.5 ? s.books : id()}/${pick(['Authors', `Books?author=${q()}`, 'Books', q()])}`], () => [pick(['PATCH', 'POST', 'DELETE', 'PUT']), `/ReadAlongFin/${q()}`, body()]]
        const count = {}, bad = new Map(); let n = 0
        await Promise.all(Array.from({ length: 12 }, async () => { while (n < 3000) { n++; const [m, p, b] = pick(kinds)(); const x = await fetch(s.base + p, { method: m, body: b || undefined, headers: { ...s.headers(), ...r() < 0.1 ? { Range: pick(['bytes=5-1', 'bytes=-', 'bytes=0-0,5-9,20-', 'lines=1', 'bytes=999999999999-']) } : {}, ...r() < 0.1 ? { 'Content-Type': 'text/plain' } : {} } }).catch(e => ({ status: `no answer (${e.cause?.code ?? e.message})`, body: null })); await x.body?.cancel?.(); count[x.status] = (count[x.status] ?? 0) + 1; if (typeof x.status !== 'number' || x.status >= 500) bad.set(`${m} ${p.replace(/[0-9a-f]{32}/g, '…').slice(0, 90)} ${(b ?? '').slice(0, 90)} -> ${x.status}`, 1) } }))
        assert(!bad.size, `${bad.size} of ${n}: ${[...bad.keys()].slice(0, 5).join(' || ')}`); const h = await s.call('GET', '/ReadAlongFin/History'); assert(h.days, h); await s.call('GET', g(RABBIT.Id, 'Marks')); return JSON.stringify(count)
    })

    // -------------------------------------------------------------- forty people
    if (want('load')) await test('40 people at once for a minute: opening, streaming, taking notes', async () => {
        const users = []; for (let i = 0; i < 40; i++) { const n = `reader${i}`, p = randomBytes(6).toString('hex'); await s.call('POST', '/Users/New', { Name: n, Password: p }); users.push(await s.enter({ name: n, password: p })) }
        const before = memory(s), times = [], bad = new Map(), until = Date.now() + 60000, day = at().slice(0, 10); let bytes = 0, most = 0
        const ask = async (u, m, p, b, more = {}) => { const t = performance.now(), r = await fetch(s.base + p, { method: m, headers: { ...s.headers(u.token), ...more }, body: b && JSON.stringify(b) }).catch(e => ({ ok: false, status: e.cause?.code ?? e.message, arrayBuffer: async () => new ArrayBuffer(0) })), d = await r.arrayBuffer(); bytes += d.byteLength; times.push(performance.now() - t); if (!r.ok) bad.set(`${m} ${p.split('?')[0].slice(-20)} -> ${r.status}`, (bad.get(`${m} ${p.split('?')[0].slice(-20)} -> ${r.status}`) ?? 0) + 1); return d }
        await Promise.all(users.map(async (u, k) => { const book = k % 2 ? RABBIT : LOST; while (Date.now() < until) {
            const info = JSON.parse(new TextDecoder().decode(await ask(u, 'GET', g(book.Id, 'Info')))), name = encodeURIComponent(Object.keys(info.tracks)[0]), size = Object.values(info.tracks)[0].bytes
            await ask(u, 'GET', g(book.Id, `Parts?path=${name}&cuts=0,600,1200`)); await ask(u, 'GET', '/ReadAlongFin/Formats')
            for (let i = 0; i < 4; i++) { const from = Math.floor(Math.random() * (size - 600000)); await ask(u, 'GET', g(book.Id, `Audio?path=${name}`), null, { Range: `bytes=${from}-${from + 500000}` }) }
            const id = randomUUID(); await ask(u, 'PUT', g(book.Id, `Marks/${id}`), { kind: 'bookmark', created: at(), updated: at(), note: 'n', spot: { fraction: 0.5 } }); await ask(u, 'PUT', g(book.Id, 'Time'), { device: `device${k}aaaa`, days: { [day]: [times.length, 1] } }); await ask(u, 'GET', g(book.Id, 'Marks')); most = Math.max(most, times.length)
        } }))
        const t = times.sort((a, b) => a - b), p = q => Math.round(t[Math.floor(t.length * q)]); assert(!bad.size, [...bad].map(x => x.join(': ')).join(', ')); assert(p(0.95) < 2000, `slow: 95% within ${p(0.95)} ms`)
        const other = await s.call('GET', g(RABBIT.Id, 'Marks'), undefined, users[1].token), mine = await s.call('GET', g(RABBIT.Id, 'Marks')); assert(other.marks.length > 0 && !mine.marks.some(m => other.marks.some(o => o.id === m.id)), 'notes were mixed up')
        return `${t.length} answers, half within ${p(0.5)} ms, 95% within ${p(0.95)} ms, ${Math.round(bytes / 1e6)} MB; memory ${before} -> ${memory(s)}`
    })

    // -------------------------------------------------------------- a very large library
    if (want('big')) await test('a library of 4,000 more books', async () => {
        const { makeSmall } = await import('./many.mjs'), n = await makeSmall(copy, 4000); await s.library('Big', 'books', '/big'); let c = 0; const t0 = Date.now()
        for (let i = 0; i < 240; i++) { c = (await s.call('GET', `/Items?recursive=true&includeItemTypes=Book,AudioBook&limit=0&userId=${s.user}`)).TotalRecordCount; if (c >= n) break; if (i % 60 === 59) await s.call('POST', '/Library/Refresh'); await sleep(2500) }
        assert(c >= n, `Jellyfin lists only ${c}`); const scan = Math.round((Date.now() - t0) / 1000); await sleep(5000)
        for (let i = 0; i < 120 && (await s.call('GET', '/ScheduledTasks')).some(t => t.Key === 'RefreshLibrary' && t.State !== 'Idle'); i++) await sleep(2500) // the names of the authors come with the rest of the scan
        const time = async f => { const t = performance.now(); await f(); return Math.round(performance.now() - t) }, page100 = () => fetch(`${s.base}/Items?recursive=true&includeItemTypes=Book,AudioBook&limit=100&userId=${s.user}`, { headers: { ...s.headers(), 'User-Agent': 'Mozilla/5.0' } }).then(r => r.json())
        for (let i = (await s.call('GET', '/Users')).length; i < 30; i++) await s.call('POST', '/Users/New', { Name: `big${i}`, Password: randomBytes(6).toString('hex') }) // the ratings page says for every account what it sees
        // nobody has looked into these files yet: a list of books must not wait for that, neither now nor after a restart
        const cold = await time(page100), all = async () => { for (let i = 0; i < 6; i++) { const r = await s.raw('GET', '/ReadAlongFin/Formats'); if (r.ok) return; assert(r.status === 503, r.status) } throw new Error('the symbols never came') }, first = await time(all)
        await s.restart(); const restarted = await time(page100), warm = await time(all), again = await time(() => s.call('GET', '/ReadAlongFin/Formats')), rate = await time(() => s.call('GET', '/ReadAlongFin/Ratings')), list = await time(page100)
        const big = (await s.call('GET', '/Library/VirtualFolders')).find(l => l.Name === 'Big').ItemId, by = () => s.call('GET', `/ReadAlongFin/Libraries/${big}/Authors`), byFirst = await time(by), byAgain = await time(by), writers = (await by()).authors.length; assert(byFirst < 30000 && byAgain < 3000, { byFirst, byAgain })
        const ctx = await edge.newContext({ viewport: { width: 1300, height: 900 } }), page = await ctx.newPage(), errors = watch(page); let shown, sorted
        try { await signIn(page, s.base, s.creds); const lib = (await s.call('GET', `/UserViews?userId=${s.user}`)).Items.find(l => l.Name === 'Big'); shown = await time(async () => { await page.goto(`${s.base}/web/#/books?topParentId=${lib.Id}&collectionType=books`); await page.locator('.graFormats').first().waitFor({ timeout: 60000 }) })
            await page.locator('button:has([data-testid=SortByAlphaIcon]):visible').first().click(); await page.locator('#sort-popover .graSort').waitFor(); sorted = await time(async () => { await page.locator('#sort-popover .graSort').click(); await page.locator('.graAuthor').first().waitFor({ timeout: 60000 }) }); assert(await page.locator('.graAuthor').count() === writers); await page.goto(`${s.base}/web/#/configurationpage?name=ReadAlongFin`); await page.locator('.graRateList select').first().waitFor({ timeout: 60000 }); assert(!errors.length, errors) } finally { await ctx.close() }
        assert(cold < 6000 && restarted < 6000 && first < 120000 && again < 1500 && list < 3000, { cold, restarted, first, warm, again, list }); assert(rate < 30000, `the ratings take ${rate} ms`); return `scanned in ${scan} s; the first list after ${cold} ms, after a restart ${restarted} ms; symbols worked out in ${first} ms (after a restart ${warm} ms), then ${again} ms; ratings with ${(await s.call('GET', '/Users')).length} accounts ${rate} ms; a list of 100 ${list} ms; the library is there after ${shown} ms; ${writers} authors in ${byFirst} ms, then ${byAgain} ms, on the screen after ${sorted} ms; memory ${memory(s)}`
    })
    await test('the log of the server after all that', async () => { const e = s.errors(), kinds = {}; for (const l of e) { const k = l.replace(/^.*?\[(?:ERR|FTL)\] \[\d+\] /, '').replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, '…').slice(0, 220); kinds[k] = (kinds[k] ?? 0) + 1 }; assert(e.length < 10, `${e.length} errors: ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${n} x ${k}`).join(' || ')}`); return `${e.length} errors` })
} finally { for (const b of running) await b.close().catch(() => {}); if (!process.argv.includes('--keep')) s.clean(); rmSync(copy, { recursive: true, force: true }) }
end()
