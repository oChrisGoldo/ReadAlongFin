// The other media types with Gold Read-Along installed: a film and an audiobook file have to play,
// keep their watch history and resume exactly as without it. ISOLATED test instance only.
//
//   node test/e2e/neighbours.mjs
import { DEV, JELLYFIN } from '../../paths.mjs'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'

const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="neighbours", DeviceId="gra-nb", Version="0.2.0"${t ? `, Token="${t}"` : ''}`
const call = async (method, path, token, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: auth(token), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${(await r.text()).slice(0, 200)}`)
    const t = await r.text(); return t ? JSON.parse(t) : null
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
let failed = 0
const test = async (name, fn) => { try { console.log(`ok   - ${name}  (${await fn()})`) } catch (e) { failed++; console.log(`FAIL - ${name}\n       ${String(e.message ?? e).split('\n').slice(0, 4).join('\n       ')}`) } }
const assert = (c, m) => { if (!c) throw new Error(m) }

// a synthetic film: colour bars and a tone, ten minutes long so that Jellyfin keeps a resume point
const film = `${DEV}\\jellyfin-test\\media\\Films\\Quiet Test (2020)\\Quiet Test (2020).mp4`
if (!existsSync(film)) {
    mkdirSync(film.slice(0, film.lastIndexOf('\\')), { recursive: true })
    execFileSync(`${JELLYFIN}\\ffmpeg.exe`, ['-v', 'error', '-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '600',
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-ac', '2', '-movflags', '+faststart', film])
}
const me = await call('POST', '/Users/AuthenticateByName', null, { Username: creds.admin.name, Pw: creds.admin.password }), T = me.AccessToken
if (!(await call('GET', '/Library/VirtualFolders', T)).some(f => f.Name === 'Test Films'))
    await call('POST', '/Library/VirtualFolders?name=Test%20Films&collectionType=movies&refreshLibrary=true', T, { LibraryOptions: {
        PathInfos: [{ Path: `${DEV}\\jellyfin-test\\media\\Films` }], EnableRealtimeMonitor: false, SaveLocalMetadata: false,
        TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: [] }] } }) // nothing is looked up on the internet
let movie
for (let i = 0; i < 45 && !movie; i++) { movie = (await call('GET', `/Items?recursive=true&includeItemTypes=Movie&fields=Path&userId=${me.User.Id}`, T)).Items[0]; if (!movie) await sleep(2000) }
assert(movie, 'the test film was not indexed')

const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
async function login() {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } }), page = await ctx.newPage()
    await page.goto(`${base}/web/#/login`)
    for (const end = Date.now() + 60000; !(await page.evaluate(() => !location.hash.includes('login')).catch(() => false));) {
        if (Date.now() > end) throw new Error('web login did not complete')
        try {
            const manual = page.locator('#txtManualName:visible')
            if (await manual.count()) {
                await manual.first().fill(creds.admin.name, { timeout: 3000 }); await page.locator('#txtManualPassword:visible').first().fill(creds.admin.password, { timeout: 3000 })
                await page.locator('.manualLoginForm button[type=submit]:visible').first().click({ timeout: 3000 })
                await page.waitForFunction(() => !location.hash.includes('login'), null, { timeout: 10000 }).catch(() => { })
            } else if (await page.locator('.btnManual:visible').count()) await page.locator('.btnManual:visible').first().click({ timeout: 3000 })
        } catch { }
        await sleep(300)
    }
    return { ctx, page }
}
async function watch(page, from) {
    await page.goto(`${base}/web/#/details?id=${movie.Id}`)
    const sel = from ? '.mainDetailButtons .btnPlay:not(.hide)[data-action=resume], .mainDetailButtons .btnResume:not(.hide), .mainDetailButtons .btnPlay:not(.hide)' : '.mainDetailButtons .btnPlay:not(.hide), .mainDetailButtons .btnReplay:not(.hide)'
    const btn = page.locator(sel).first()
    await btn.waitFor({ timeout: 30000 }); await btn.click()
    await page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused && v.currentTime > 1 }, null, { timeout: 40000 })
    return page.evaluate(() => ({ t: document.querySelector('video').currentTime, ours: !!document.getElementById('goldReadAlong'), bundle: !!window.GoldReadAlong?.openReader }))
}
const data = () => call('GET', `/UserItems/${movie.Id}/UserData?userId=${me.User.Id}`, T)

async function filmRound(label) {
    await call('DELETE', `/UserPlayedItems/${movie.Id}?userId=${me.User.Id}`, T)
    const { ctx, page } = await login()
    const a = await watch(page, false)
    await page.evaluate(() => { document.querySelector('video').currentTime = 200 }); await sleep(3000)
    await page.goBack(); await sleep(2500)
    const d = await data()
    const b = await watch(page, true)
    await page.goBack(); await sleep(1500)
    await ctx.close()
    assert(!a.ours && !a.bundle && !b.ours, `the reader got involved: ${JSON.stringify([a, b])}`)
    const at = d.PlaybackPositionTicks / 1e7
    assert(at > 195 && at < 215, `resume point ${at}`)
    assert(Math.abs(b.t - at) < 15, `resumed at ${b.t}, expected about ${at}`)
    return { at: Math.round(at), resumed: Math.round(b.t), label }
}
const setEnabled = async on => call('POST', `/Plugins/${PLUGIN}/Configuration`, T, { ...await call('GET', `/Plugins/${PLUGIN}/Configuration`, T), Enabled: on })
let withIt
await test('a film plays, stores its place and resumes with the reader installed; the reader is not even loaded', async () => { withIt = await filmRound('on'); return `stored ${withIt.at} s, resumed at ${withIt.resumed} s` })
await test('the same with the reader switched off: no difference', async () => {
    await setEnabled(false)
    try { const off = await filmRound('off'); assert(withIt && Math.abs(off.at - withIt.at) <= 5, JSON.stringify([withIt, off])); return `stored ${off.at} s, resumed at ${off.resumed} s` } finally { await setEnabled(true) }
})
await test('marking a film watched still works', async () => {
    await call('POST', `/UserPlayedItems/${movie.Id}?userId=${me.User.Id}`, T)
    const d = await data(); assert(d.Played && d.PlayCount >= 1, JSON.stringify(d)); return `played ${d.Played}, count ${d.PlayCount}`
})
await browser.close()
console.log(`\n${3 - failed}/3 passed`)
process.exit(failed ? 1 : 0)
