// docs/images/logo.svg -> logo.png, the picture in Jellyfin's plugin catalog.   node tools/logo.mjs
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const file = n => fileURLToPath(new URL(`../docs/images/${n}`, import.meta.url))
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw}</style>${readFileSync(file('logo.svg'), 'utf8')}`)
await page.screenshot({ path: file('logo.png') })
await browser.close()
