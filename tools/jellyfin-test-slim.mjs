// Prepares the ISOLATED test instance for slim read-alongs: tells the plugin which audiobook
// folder it may stream from, adds a watched library over the pipeline's output folder, rescans.
//
//   node tools/jellyfin-test-slim.mjs
import { DEV } from '../paths.mjs'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="slim", DeviceId="gra-slim", Version="0.2.0"${t ? `, Token="${t}"` : ''}`
const call = async (method, path, token, body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: auth(token), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${(await r.text()).slice(0, 200)}`)
    const t = await r.text(); return t ? JSON.parse(t) : null
}
const me = await call('POST', '/Users/AuthenticateByName', null, { Username: creds.admin.name, Pw: creds.admin.password }), T = me.AccessToken
const cfg = await call('GET', `/Plugins/${PLUGIN}/Configuration`, T)
await call('POST', `/Plugins/${PLUGIN}/Configuration`, T, { ...cfg, Enabled: true, AudioRoots: [`${DEV}\\pipeline-test\\audiobooks`] })
const name = 'Read-Along Library'
if (!(await call('GET', '/Library/VirtualFolders', T)).some(f => f.Name === name))
    await call('POST', `/Library/VirtualFolders?name=${encodeURIComponent(name)}&collectionType=books&refreshLibrary=true`, T, { LibraryOptions: { PathInfos: [{ Path: `${DEV}\\pipeline-test\\library` }], EnableRealtimeMonitor: true } })
else await call('POST', '/Library/Refresh', T)
for (let i = 0; i < 45; i++) {
    const items = (await call('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${me.User.Id}`, T)).Items
    const want = ['twelve-hours.epub', 'hostile-map.epub', 'The Happy Prince M4B.epub']
    if (want.every(w => items.some(b => b.Path.endsWith(w)))) { console.log('indexed:', items.map(b => b.Path.split('\\').pop()).join(' | ')); process.exit(0) }
    await new Promise(r => setTimeout(r, 2000))
}
console.log('not everything was indexed in time'); process.exit(1)
