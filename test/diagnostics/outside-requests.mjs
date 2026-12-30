// Which addresses outside this PC Jellyfin's sign-in page asks for, and whether one that hangs holds the page up.
//   node test/diagnostics/outside-requests.mjs
import { chromium } from 'playwright-core'
const base = 'http://127.0.0.1:18096'
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
for (const hang of [false, true]) {
    const ctx = await browser.newContext(), page = await ctx.newPage(), outside = new Set()
    await ctx.route(u => !['127.0.0.1', 'localhost'].includes(u.hostname) && /^https?:$/.test(u.protocol), r => { outside.add(r.request().url().split('?')[0]); if (!hang) r.continue().catch(() => {}) })
    const t0 = Date.now()
    const ok = await page.goto(`${base}/web/#/login`, { timeout: 15000 }).then(() => true, () => false)
    console.log(`outside addresses ${hang ? 'never answer' : 'answer normally'}: page ${ok ? `loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s` : 'NOT loaded after 15 s'}`)
    console.log([...outside].map(u => '   ' + u).join('\n') || '   none')
    await Promise.race([ctx.close(), new Promise(r => setTimeout(r, 3000))])
}
process.exit(0)
