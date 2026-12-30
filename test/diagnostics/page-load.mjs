// How long Jellyfin's sign-in page takes to finish loading, and what it waits for: with the reader on and off.
//   node test/diagnostics/page-load.mjs [rounds]
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10', rounds = +(process.argv[2] ?? 8)
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="load", DeviceId="gra-load", Version="0.1.0"${t ? `, Token="${t}"` : ''}`, 'Content-Type': 'application/json' })
const me = await (await fetch(`${base}/Users/AuthenticateByName`, { method: 'POST', headers: auth(), body: JSON.stringify({ Username: creds.admin.name, Pw: creds.admin.password }) })).json()
const cfg = await (await fetch(`${base}/Plugins/${PLUGIN}/Configuration`, { headers: auth(me.AccessToken) })).json()
const enable = on => fetch(`${base}/Plugins/${PLUGIN}/Configuration`, { method: 'POST', headers: auth(me.AccessToken), body: JSON.stringify({ ...cfg, Enabled: on }) })
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
for (const on of [true, false]) {
    await enable(on)
    const times = []
    for (let i = 0; i < rounds; i++) {
        const ctx = await browser.newContext(), page = await ctx.newPage(), open = new Map(), slow = []
        page.on('request', r => open.set(r, Date.now()))
        const done = r => { const t = Date.now() - (open.get(r) ?? Date.now()); open.delete(r); if (t > 2000) slow.push(`${(t / 1000).toFixed(1)} s ${r.url().split('?')[0]}`) }
        page.on('requestfinished', done); page.on('requestfailed', done)
        const t0 = Date.now()
        const ok = await page.goto(`${base}/web/#/login`, { timeout: 40000 }).then(() => true, () => false)
        times.push(((Date.now() - t0) / 1000).toFixed(1) + (ok ? '' : '!'))
        if (slow.length || !ok) console.log(`   round ${i + 1}: slow: ${slow.slice(0, 5).join(' | ')} ${ok ? '' : `STILL OPEN: ${[...open.keys()].map(r => r.url().split('?')[0]).slice(0, 6).join(' | ')}`}`)
        await ctx.close()
    }
    console.log(`reader ${on ? 'on ' : 'off'}: ${times.join(' ')} s`)
}
await enable(true)
await browser.close()
