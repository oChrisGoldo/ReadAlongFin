// Diagnostic: the People tab with real books, at a few places in each: how many are shown, and whether the page is sound.
//   node test/diagnostics/who-look.mjs <folder with read-alongs> [folder for pictures]
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const [folder, shots] = process.argv.slice(2), root = resolve(fileURLToPath(new URL('../..', import.meta.url))), port = 18300 + Math.floor(Math.random() * 90)
if (shots) mkdirSync(shots, { recursive: true })
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', folder, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', ok))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--mute-audio'] })
try {
    const names = await (async () => { const p = await browser.newPage(); await p.goto(`http://127.0.0.1:${port}/dev/harness.html?user=x`); await p.waitForFunction(() => window.__ready); const n = await p.evaluate(() => window.__books.map(b => b.Name)); await p.close(); return n })()
    for (const name of names) {
        const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }), page = await ctx.newPage(), errors = []
        page.on('pageerror', e => errors.push(e.message))
        await page.goto(`http://127.0.0.1:${port}/dev/harness.html?user=u${Math.random()}&server=1`)
        await page.waitForFunction(() => window.__ready)
        await page.evaluate(b => window.openBook(window.__books.find(x => x.Name === b).Id), name)
        await page.waitForFunction(() => window.reader()?.view?.lastLocation && document.getElementById('goldReadAlong').shadowRoot.querySelector('.loading').hidden)
        const said = []
        for (const part of [0.05, 0.5, 0.8]) {
            await page.evaluate(f => window.reader().view.goToFraction(f), part)
            await page.waitForTimeout(900)
            await page.locator('#goldReadAlong header [data-act=toc]').click(); await page.locator('#goldReadAlong [data-tab=who]').click()
            await page.waitForTimeout(500)
            said.push(await page.evaluate(() => { const s = document.getElementById('goldReadAlong').shadowRoot, l = s.querySelector('.who-list'); return `${l.querySelectorAll('.person').length} people, first ${l.querySelector('.person b')?.textContent}, wider than the screen: ${[...l.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).length}` }))
            if (shots) await page.screenshot({ path: join(shots, `${name.replace(/[^\w ]/g, '')} ${part * 100}.png`) })
            await page.keyboard.press('Escape'); await page.waitForTimeout(400)
        }
        console.log(`${name}: ${said.join(' | ')}${errors.length ? ` | ERRORS ${errors.join('; ')}` : ''}`)
        await ctx.close()
    }
} finally { await browser.close(); server.kill() }
