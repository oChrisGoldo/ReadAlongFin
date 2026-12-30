// The plugin's life on a real Jellyfin: Dashboard > Restart (which keeps the process), an update while running,
// a shared record on the server, and uninstalling. Test server only; it is left as it was found.
//   node test/e2e/lifecycle.mjs
import { DEV } from '../../paths.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { JellyfinStore } from '../../src/store.js'

const ROOT = join(DEV, 'jellyfin-test'), POC = join(DEV, 'poc')
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const PLUGINS = join(ROOT, 'data', 'plugins'), XML = join(PLUGINS, 'configurations', 'GoldTV.ReadAlong.xml')
const creds = JSON.parse(readFileSync(join(ROOT, 'test-credentials.json'), 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="life", DeviceId="gra-life", Version="0.4.1"${t ? `, Token="${t}"` : ''}`, 'Content-Type': 'application/json' })
// a restart cuts connections, also the one that asked for it: ask once more
const again = async f => { try { return await f() } catch { await new Promise(r => setTimeout(r, 1500)); return f() } }
// 503: Jellyfin's start-up server answers, the real one is not there yet
const call = async (method, path, token, body) => {
    for (let i = 0; ; i++) {
        const r = await again(() => fetch(base + path, { method, headers: { ...auth(token), Connection: 'close' }, body: body ? JSON.stringify(body) : undefined }))
        if (r.status !== 503 || i > 60) return r
        await sleep(500)
    }
}
const askRestart = () => fetch(`${base}/System/Restart`, { method: 'POST', headers: auth(T) }).catch(() => {})
const json = async (...a) => { const r = await call(...a); if (!r.ok) throw new Error(`${a[0]} ${a[1]} -> ${r.status}`); const t = await r.text(); return t ? JSON.parse(t) : null }
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(m) }
let bad = 0, n = 0
const test = async (name, fn) => { n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0]}`) } }
const tool = action => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(POC, 'tools', 'jellyfin-test.ps1'), action], { encoding: 'utf8', timeout: 180000 })

const me = await json('POST', '/Users/AuthenticateByName', null, { Username: creds.admin.name, Pw: creds.admin.password }), T = me.AccessToken
const version = JSON.parse(readFileSync(join(POC, 'plugin', 'meta.json'), 'utf8')).version, folder = join(PLUGINS, `Gold Read-Along_${version}`)
const books = (await json('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${me.User.Id}`, T)).Items

async function restart() { // what the dashboard's button sends
    const pid = readFileSync(join(ROOT, 'jellyfin-test.pid'), 'utf8').trim()
    await askRestart()
    let down = false
    for (let i = 0; i < 240; i++) {
        await sleep(250)
        const up = await fetch(`${base}/System/Info/Public`, { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false)
        if (!up) down = true
        else if (down) break
    }
    process.kill(+pid, 0) // throws if this is no longer the same process
    for (let i = 0; i < 40 && !await inPage(); i++) await sleep(500)
}
const inPage = async () => (await again(async () => (await fetch(`${base}/web/index.html`)).text())).includes('id="gold-readalong-player"')
const inConfig = async () => (await again(async () => (await fetch(`${base}/web/config.json?_=${Date.now()}`)).text())).includes('GoldReadAlongPlayer')
const free = f => { try { renameSync(f, `${f}.x`); renameSync(`${f}.x`, f); closeSync(openSync(f, 'r+')); return true } catch { return false } }

await test('the record on a real server: other data stays, no home page settings are made of it', async () => {
    const user = me.User.Id, item = books[0].Id, id = `goldreadalong-${item}`, url = `/DisplayPreferences/${id}?userId=${user}&client=GoldReadAlong`
    const old = await json('GET', url, T)
    const api = { serverId: () => 's', accessToken: () => T, getCurrentUserId: () => user, getUrl: p => `${base}/${p}`,
        getDisplayPreferences: (i, u, c) => json('GET', `/DisplayPreferences/${i}?userId=${u}&client=${c}`, T), updateDisplayPreferences: (i, dto, u, c) => json('POST', `/DisplayPreferences/${i}?userId=${u}&client=${c}`, T, dto) }
    await json('POST', url, T, { ...old, CustomPrefs: { position: JSON.stringify({ v: 1, fraction: 0.1, updated: '2026-01-01T00:00:00Z' }), bookmarks: '[1]' } })
    const store = new JellyfinStore(api, item)
    assert((await store.load())?.fraction === 0.1, 'not read back')
    await store.save({ v: 1, fraction: 0.2, updated: new Date().toISOString() })
    const now = (await json('GET', url, T)).CustomPrefs
    assert(now.bookmarks === '[1]' && JSON.parse(now.position).fraction === 0.2, JSON.stringify(now))
    const rows = execFileSync('python', ['-c', `import sqlite3,sys;c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True);print(c.execute("select count(*) from HomeSection h join DisplayPreferences d on d.Id=h.DisplayPreferencesId where d.Client='GoldReadAlong'").fetchone()[0])`, join(ROOT, 'data', 'data', 'jellyfin.db').replaceAll('\\', '/')], { encoding: 'utf8' }).trim()
    await json('POST', url, T, { ...old, CustomPrefs: old.CustomPrefs?.position ? { position: old.CustomPrefs.position } : {} })
    assert(rows === '0', `${rows} home page rows were stored for our client`)
})
await test('restarted from the dashboard three times: the reader is offered every time', async () => {
    for (let i = 1; i <= 3; i++) { await restart(); assert(await inPage() && await inConfig(), `gone after restart ${i}`) }
})
await test('updated while Jellyfin runs, then restarted from the dashboard: the reader is back', async () => {
    const aside = join(DEV, 'work', 'life'); mkdirSync(aside, { recursive: true })
    const old = join(aside, `old-${Date.now()}.dll`), dll = join(folder, 'GoldTV.ReadAlong.dll')
    renameSync(dll, old); copyFileSync(join(POC, 'dist', 'plugin', 'GoldTV.ReadAlong.dll'), dll)
    await restart()
    assert(await inPage(), 'the reader is gone')
    const info = await json('GET', `/GoldReadAlong/Items/${books[0].Id}/Info`, T)
    assert(info.version === version, info.version)
    // The old file stays in use until Jellyfin is really closed. That is not our doing: after Dashboard > Restart
    // Jellyfin keeps its whole former self in memory (SetupServer._setupServer, shared JSON type caches), with all plugins.
    return free(old) ? 'the old file is free' : 'the old file stays in use until Jellyfin is closed, as for every plugin'
})
await test('uninstalled: no settings, no player, no address left; places in books stay', async () => {
    const keep = readFileSync(XML)
    try {
        const r = await call('DELETE', `/Plugins/${PLUGIN}/${version}`, T)
        assert(r.ok, `uninstall -> ${r.status}`)
        assert(!existsSync(XML), 'the settings file is still there')
        const pid = readFileSync(join(ROOT, 'jellyfin-test.pid'), 'utf8').trim()
        await askRestart(); await sleep(3000)
        for (let i = 0; i < 100 && !await fetch(`${base}/System/Info/Public`).then(r => r.ok, () => false); i++) await sleep(300)
        process.kill(+pid, 0); await sleep(3000)
        assert(!await inPage() && !await inConfig(), 'the player is still in the page')
        assert((await call('GET', `/GoldReadAlong/Items/${books[0].Id}/Info`, T)).status === 404, 'the address still answers')
        assert(!existsSync(XML), 'the settings file came back')
        return `plugin folder ${existsSync(folder) ? 'marked for removal' : 'removed'}`
    } finally {
        tool('stop'); rmSync(folder, { recursive: true, force: true }); tool('update'); writeFileSync(XML, keep); tool('start')
    }
})
await test('installed again after that: works as before', async () => {
    for (let i = 0; i < 40 && !await inPage(); i++) await sleep(500)
    const t = (await json('POST', '/Users/AuthenticateByName', null, { Username: creds.admin.name, Pw: creds.admin.password })).AccessToken
    const info = await json('GET', `/GoldReadAlong/Items/${books[0].Id}/Info`, t)
    assert(await inPage() && info.version === version, 'not back')
})
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
