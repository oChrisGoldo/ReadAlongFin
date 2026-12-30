// Diagnostic: opens the plugin's page in the test instance's dashboard, switches the reader off and on
// with the mouse the way an administrator would, and takes a screenshot.
import { DEV } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096'
const { admin } = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
const sleep = ms => new Promise(r => setTimeout(r, ms))
await page.goto(`${base}/web/#/login`)
for (let i = 0; i < 100 && await page.evaluate(() => location.hash.includes('login')).catch(() => true); i++) {
    try {
        if (await page.locator('#txtManualName:visible').count()) {
            await page.locator('#txtManualName:visible').first().fill(admin.name, { timeout: 2000 }); await page.locator('#txtManualPassword:visible').first().fill(admin.password, { timeout: 2000 })
            await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 2000 }); await sleep(3000)
        } else if (await page.locator('.btnManual:visible').count()) await page.locator('.btnManual:visible').first().click({ timeout: 2000 })
    } catch { }
    await sleep(300)
}
const listed = async () => (await (await fetch(`${base}/web/config.json`)).json()).plugins.includes('GoldReadAlongPlayer')
const open = async () => { await page.goto(`${base}/web/#/dashboard`); await sleep(1500); await page.goto(`${base}/web/#/configurationpage?name=Gold%20Read-Along`); await page.locator('.graForm button[type=submit]').waitFor({ timeout: 20000 }); await sleep(1500) }
const toggle = async () => { await page.locator('.graForm label:has(.graEnabled)').click(); await page.locator('.graForm button[type=submit]').click(); await sleep(2000) }
await open()
console.log('folders shown:', JSON.stringify(await page.locator('#graRoots').inputValue()), '| enabled:', await page.locator('.graEnabled').isChecked(), '| offered:', await listed())
await page.screenshot({ path: `${DEV}\\logs\\shots-jellyfin\\settings-page.png` })
await toggle(); console.log('after switching off, offered:', await listed())
await open(); console.log('page reopened, enabled:', await page.locator('.graEnabled').isChecked())
await toggle(); console.log('after switching on, offered:', await listed())
await browser.close()
