// A browser that used Jellyfin BEFORE the plugin was installed keeps a copy of config.json that does not list
// our player. Jellyfin sends the plain file without Cache-Control and Jellyfin Web asks for it with a request
// header browsers do not act on, so the browser reuses its copy for days without asking the server. Books must
// still open in the read-along reader. ISOLATED test instance, behind a small proxy that plays "before" and "after".
//   node test/e2e/returning-browser.mjs            what a normal visit does
//   node test/e2e/returning-browser.mjs --hard     does a hard refresh (Ctrl+F5) cure it?
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import http from 'node:http'
import { readFileSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const WEB = DEV + '\\jellyfin-test\\web', UP = 18096, PORT = 18101, base = `http://127.0.0.1:${PORT}`
const creds = JSON.parse(readFileSync(DEV + '\\jellyfin-test\\test-credentials.json', 'utf8')).admin
const sleep = ms => new Promise(r => setTimeout(r, ms))
const plain = readFileSync(WEB + '\\config.json'), mtime = statSync(WEB + '\\config.json').mtime.toUTCString()
let before = true, asked = []
const proxy = http.createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (path === '/web/config.json') {
        asked.push(`${before ? 'before' : 'after'} ${req.url}`)
        if (before) { res.writeHead(200, { 'Content-Type': 'application/json', 'Last-Modified': mtime, ETag: '"plain"', 'Accept-Ranges': 'bytes', Vary: 'Accept-Encoding' }); return res.end(plain) }
    }
    const up = http.request({ host: '127.0.0.1', port: UP, path: req.url, method: req.method, headers: req.headers }, r => {
        if (before && (path === '/web/' || path === '/web/index.html')) { // the page as it was, without our stub
            const b = []; r.on('data', d => b.push(d)); r.on('end', () => {
                const t = Buffer.concat(b).toString('utf8').replace(/<script id="gold-readalong-config">.*?<\/script><script id="gold-readalong-player">[\s\S]*?<\/script>/, '')
                res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-cache' }); res.end(t) })
        } else { res.writeHead(r.statusCode, r.headers); r.pipe(res) }
    })
    up.on('error', () => res.destroy()); req.pipe(up)
}).on('upgrade', (q, s) => s.destroy()).listen(PORT, '127.0.0.1')

const dir = mkdtempSync(join(tmpdir(), 'gra-returning-'))
const open = () => chromium.launchPersistentContext(dir, { executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, viewport: { width: 1366, height: 900 }, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
async function signIn(page) {
    await page.goto(base + '/web/#/login')
    for (let i = 0; i < 120 && await page.evaluate(() => location.hash.includes('login')).catch(() => true); i++) {
        try {
            if (await page.locator('#txtManualName:visible').count()) {
                await page.locator('#txtManualName:visible').first().fill(creds.name, { timeout: 2000 }); await page.locator('#txtManualPassword:visible').first().fill(creds.password, { timeout: 2000 })
                const keep = page.locator('.chkRememberLogin').first(); if (await keep.count()) await keep.evaluate(c => { c.checked = true })
                await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 2000 }); await sleep(3000)
            } else if (await page.locator('.btnManual:visible').count()) await page.locator('.btnManual:visible').first().click({ timeout: 2000 })
        } catch { }
        await sleep(300)
    }
}
async function openBook(page) {
    const me = await page.evaluate(async () => { const u = await ApiClient.getCurrentUser(); const v = (await ApiClient.getUserViews({}, u.Id)).Items.find(x => x.Name === 'Read-Along Library'); const b = (await ApiClient.getItems(u.Id, { Recursive: true, IncludeItemTypes: 'Book', ParentId: v?.Id })).Items.find(x => /Pride/.test(x.Name)); return { book: b.Id, server: ApiClient.serverId() } })
    await page.goto(`${base}/web/#/details?id=${me.book}&serverId=${me.server}`); await sleep(3500)
    await page.locator('.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnResume:not(.hide)').first().evaluate(b => b.click())
    for (let i = 0; i < 60; i++) {
        const r = await page.evaluate(() => { const h = document.getElementById('goldReadAlong'); return { ours: h?.shadowRoot?.querySelector('.loading')?.hidden === true && !h.shadowRoot.querySelector('footer')?.hidden, stock: !!document.getElementById('bookPlayer') } })
        if (r.ours) return 'read-along'
        if (r.stock) return 'standard'
        await sleep(300)
    }
    return 'nothing'
}
let ok = true
const check = (name, got, want) => { const y = got === want; ok &&= y; console.log(`${y ? 'ok   -' : 'FAIL -'} ${name}: ${got}`) }
try {
    let ctx = await open(), page = ctx.pages()[0] ?? await ctx.newPage()
    await signIn(page); await sleep(2000)
    check('before the plugin is installed', await openBook(page), 'standard')
    await ctx.close()
    before = false; asked = [] // the plugin gets installed; the same browser comes back
    ctx = await open(); page = ctx.pages()[0] ?? await ctx.newPage()
    await page.goto(base + '/web/#/home'); await sleep(4000)
    if (process.argv.includes('--hard')) { const cdp = await ctx.newCDPSession(page); await cdp.send('Page.reload', { ignoreCache: true }); await sleep(6000) }
    const got = await openBook(page)
    check(`after${process.argv.includes('--hard') ? ' a hard refresh' : ''}, in the same browser`, got, 'read-along')
    console.log(`       (the browser asked for config.json ${asked.length} time(s): ${[...new Set(asked.map(a => a.replace(/=\d+/, '=<time>')))].join(', ') || 'never, it used its old copy'})`)
    await ctx.close()
    ctx = await open(); page = ctx.pages()[0] ?? await ctx.newPage()
    await page.goto(base + '/web/#/home'); await sleep(3000)
    check('and on the next visit', await openBook(page), 'read-along')
    await ctx.close()
} finally { proxy.closeAllConnections(); proxy.close(); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) } catch { } }
console.log(ok ? 'all passed' : 'failed'); process.exit(ok ? 0 : 1)
