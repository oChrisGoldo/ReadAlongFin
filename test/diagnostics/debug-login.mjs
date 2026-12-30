// Diagnostic: how the Jellyfin login page's controls appear over time in a fresh context.
import { chromium } from 'playwright-core'
const base = 'http://127.0.0.1:18096'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
for (let run = 0; run < 3; run++) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } })
    const page = await ctx.newPage()
    await page.goto(`${base}/web/#/login`)
    const seen = []
    for (let i = 0; i < 30; i++) {
        seen.push(await page.evaluate(() => {
            const vis = sel => [...document.querySelectorAll(sel)].map(e => e.checkVisibility() ? 'V' : 'h').join('')
            return `${location.hash.slice(0, 12)} name:${vis('#txtManualName')} btn:${vis('.btnManual')} cards:${vis('.visualLoginForm .card')}`
        }).catch(e => 'err ' + e.message.slice(0, 40)))
        await sleep(250)
    }
    console.log(`run ${run}:`, [...new Set(seen)].join(' | '))
    await ctx.close()
}
await browser.close()
