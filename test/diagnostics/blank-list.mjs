// Diagnostic: an author's list sometimes comes up empty after a few visits in one session. Whose doing is it?
// Same walk (home > library > author, by address) with (a) the page as it is, (b) without our stub, (c) plain Jellyfin. Test instance.
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096', ROUNDS = +(process.argv[2] ?? 8), CLICK = process.argv.includes('--click'), ONLY = process.argv.find(a => a.startsWith('--only='))?.slice(7)
const c = JSON.parse(readFileSync(DEV + '\\jellyfin-test\\test-credentials.json', 'utf8')).admin
const sleep = ms => new Promise(r => setTimeout(r, ms))
const b = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--mute-audio'] })
async function walk(name, edit) {
    if (ONLY && !name.startsWith(ONLY)) return
    const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } }), p = await ctx.newPage()
    if (edit) {
        await p.route(/\/web\/(index\.html)?(\?.*)?$/, async r => { const x = await r.fetch(); await r.fulfill({ response: x, body: edit(await x.text()) }) })
        if (name.startsWith('plain')) { await p.route(/\/web\/config\.json/, async r => { const x = await r.fetch(); await r.fulfill({ response: x, body: (await x.text()).replace('"GoldReadAlongPlayer",', '') }) }); await p.route(/Branding\/Css|Branding\/Configuration/, r => r.fulfill({ contentType: /Css/.test(r.request().url()) ? 'text/css' : 'application/json', body: /Css/.test(r.request().url()) ? '' : '{}' })) }
    }
    await p.goto(base + '/web/#/login')
    for (let i = 0; i < 100 && await p.evaluate(() => location.hash.includes('login')).catch(() => true); i++) {
        try { if (await p.locator('#txtManualName:visible').count()) { await p.locator('#txtManualName:visible').first().fill(c.name, { timeout: 2000 }); await p.locator('#txtManualPassword:visible').first().fill(c.password, { timeout: 2000 }); await p.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 2000 }); await sleep(3000) } else if (await p.locator('.btnManual:visible').count()) await p.locator('.btnManual:visible').first().click({ timeout: 2000 }) } catch { }
        await sleep(300)
    }
    const me = await p.evaluate(async () => { const u = await ApiClient.getCurrentUser(); const v = (await ApiClient.getUserViews({}, u.Id)).Items.find(x => x.Name === 'Read-Along Library'); const bk = (await ApiClient.getItems(u.Id, { Recursive: true, IncludeItemTypes: 'Book', ParentId: v.Id })).Items.find(x => /Pride/.test(x.Name)); return { view: v.Id, parent: (await ApiClient.getItem(u.Id, bk.Id)).ParentId, server: ApiClient.serverId() } })
    let out = '', reqs = [], errs = []
    p.on('requestfinished', async r => { if (/Items/.test(r.url())) reqs.push(`${(await r.response())?.status()} ${r.url().replace(base, '')}`) }); p.on('requestfailed', r => reqs.push('FAILED ' + r.url().replace(base, ''))); p.on('pageerror', e => errs.push(String(e.stack || e.message || JSON.stringify(e)).slice(0, 300)))
    const go = async (h, ms) => { await p.evaluate(x => { location.hash = x }, h); await sleep(ms) }
    for (let n = 0; n < ROUNDS; n++) {
        reqs = []; errs = []
        if (n % 2 === 0) await go('#/home', 2000)
        await go(`#/books?topParentId=${me.view}&collectionType=books`, 2000)
        if (CLICK) { await p.locator('.card:visible', { hasText: 'Jane Austen' }).first().locator('.cardText a, a').first().click({ timeout: 8000 }).catch(e => { out += '?' }); await sleep(3500) }
        else await go(`#/list?parentId=${me.parent}&serverId=${me.server}`, 3500)
        const shown = () => p.evaluate(() => [...document.querySelectorAll('.card')].some(x => x.offsetParent))
        if (await shown()) out += 'o'
        else { // empty: does it still come, and did the page ask the server for the books at all?
            const asked = reqs.filter(r => r.includes(me.parent)).map(r => r.replace(/\?.*?(ParentId=\w{6}).*/i, '?$1...'))
            await sleep(10000); out += await shown() ? 's' : 'X'
            console.log(`   round ${n + 1} empty; requests with this author: ${asked.join(' ; ') || 'none'}; errors: ${errs.join(' ; ') || 'none'}`)
        }
    }
    console.log(`${name.padEnd(28)} ${out}   (o = books shown, s = after more than 3.5 s, X = empty), scripts ${await p.evaluate(() => document.scripts.length)}`)
    await ctx.close()
}
const noStub = t => t.replace(/<script id="gold-readalong-config">.*?<\/script><script id="gold-readalong-player">[\s\S]*?<\/script>/, '')
const noGold = t => t.replace(/<script id="goldtv-core[^>]*>[\s\S]*?<\/script>/g, '')
const plain = t => noGold(noStub(t)).replace(/<script[^>]*src="[^"]*(Moonfin|MediaBar|JavaScriptInjector|PluginPages|HomeScreen)[^"]*"[^>]*><\/script>/g, '')
await walk('as it is', null)
await walk('without our reader stub', noStub)
await walk('without Gold TV sidebar', noGold)
await walk('plain Jellyfin', plain)
await b.close()
