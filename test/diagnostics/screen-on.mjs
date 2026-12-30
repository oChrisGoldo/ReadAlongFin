// Does Windows itself keep the screen on while a book plays? Asks the system (ES_DISPLAY_REQUIRED), not the browser.
// Once over 127.0.0.1, where the wake lock exists, and once over a plain http name, where the video has to do it.
//   node test/diagnostics/screen-on.mjs [--python python.exe]        (nothing else may hold the screen on, a film for example)
import { chromium } from 'playwright-core'
import { spawn, execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), port = 18900 + Math.floor(Math.random() * 90)
const server = spawn(process.execPath, [join(root, 'dev/server.mjs'), '--books', join(root, 'test/fixtures/out'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise(ok => server.stdout.on('data', ok))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const held = () => execFileSync(arg('python', 'python'), ['-c', 'import ctypes;s=ctypes.c_ulong();ctypes.windll.powrprof.CallNtPowerInformation(16,None,0,ctypes.byref(s),4);print(1 if s.value&2 else 0)'], { encoding: 'utf8' }).trim() === '1'
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--host-resolver-rules=MAP readalong.test 127.0.0.1'] })
console.log('before:', held() ? 'SOMETHING ELSE HOLDS THE SCREEN, this says nothing' : 'free')
let bad = 0
for (const host of ['127.0.0.1', 'readalong.test']) {
    const page = await browser.newPage(), say = async (what, want) => { await sleep(1500); const is = held(); if (is !== want) bad++; console.log(`${is === want ? 'ok  ' : 'FAIL'} ${host}, ${what}: ${is ? 'on' : 'free'}  (${await page.evaluate(() => window.reader()?.awake?.how ?? '-')})`) }
    await page.goto(`http://${host}:${port}/dev/harness.html?user=u${Math.random()}&server=1`)
    await page.waitForFunction(() => window.__ready)
    await page.evaluate(() => window.openBook(window.__books.find(x => x.Name === 'announced-fixture').Id))
    await page.waitForFunction(() => window.reader()?.view?.lastLocation && document.getElementById('goldReadAlong').shadowRoot.querySelector('.loading').hidden)
    await say('book open', false)
    await page.evaluate(() => window.reader().engine.play()); await say('playing', true)
    await page.evaluate(() => window.reader().engine.pause()); await say('paused', false)
    await page.evaluate(() => window.reader().engine.play()); await say('playing again', true)
    await page.evaluate(() => window.reader().setPref('awake', false)); await say('playing, switched off in the settings', false)
    await page.evaluate(() => window.reader().setPref('awake', true)); await say('switched on again', true)
    await page.evaluate(() => window.reader().close()); await say('book closed', false)
    await page.close()
}
await browser.close(); server.kill()
process.exit(bad ? 1 : 0)
