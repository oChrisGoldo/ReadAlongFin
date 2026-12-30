// Diagnostic: the plugin's dashboard page on the test instance with a given status.json, on phone and desktop.
//   node test/diagnostics/status-page.mjs <status.json>
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { copyFileSync, readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const { admin } = JSON.parse(readFileSync(DEV + '\\jellyfin-test\\test-credentials.json', 'utf8'))
const file = DEV + '\\jellyfin-test\\status.json'
copyFileSync(process.argv[2], file)
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
for (const [name, w, h] of [['phone', 390, 844], ['desktop', 1280, 900]]) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, isMobile: w < 500, hasTouch: w < 500 })).newPage()
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => { errors.push('dialog!'); d.dismiss() })
    await page.goto(base + '/web/#/login')
    for (let i = 0; i < 100 && await page.evaluate(() => location.hash.includes('login')).catch(() => true); i++) {
        try {
            if (await page.locator('#txtManualName:visible').count()) {
                await page.locator('#txtManualName:visible').first().fill(admin.name, { timeout: 2000 }); await page.locator('#txtManualPassword:visible').first().fill(admin.password, { timeout: 2000 })
                await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 2000 }); await sleep(3000)
            } else if (await page.locator('.btnManual:visible').count()) await page.locator('.btnManual:visible').first().click({ timeout: 2000 })
        } catch { }
        await sleep(300)
    }
    await page.evaluate(async ([id, f]) => { const c = await ApiClient.getPluginConfiguration(id); c.WorkflowStatus = f; await ApiClient.updatePluginConfiguration(id, c) }, [PLUGIN, file])
    await page.goto(base + '/web/#/dashboard'); await sleep(1500)
    await page.goto(base + '/web/#/configurationpage?name=Gold%20Read-Along')
    await page.locator('.graGroups details').first().waitFor({ timeout: 20000 }); await sleep(800)
    const text = await page.evaluate(() => ({ now: document.querySelector('.graNow').textContent, groups: [...document.querySelectorAll('.graGroups summary')].map(s => s.textContent), first: document.querySelector('.graGroups li')?.innerText, wide: document.documentElement.scrollWidth > innerWidth + 1 }))
    await page.screenshot({ path: DEV + '\\logs\\shots-jellyfin\\status-' + name + '.png' })
    const need = page.locator('.graGroups details:has(summary:text("Needs an EPUB"))')
    if (await need.count()) { await need.locator('summary').click(); await need.locator('input').fill('ready player'); await sleep(300); text.search = await need.locator('li:visible').allInnerTexts() }
    console.log(name, JSON.stringify(text), 'errors:', errors.filter(e => /gra|dialog/i.test(e)).join() || 'none')
}
await browser.close()
