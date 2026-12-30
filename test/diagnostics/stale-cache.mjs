// Diagnostic: would a browser that visited before the plugin was installed (or before it was switched on)
// be told that its old copies of index.html and config.json are still good? ISOLATED test instance.
import { DEV } from '../../paths.mjs'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const { admin } = JSON.parse(readFileSync(DEV + '\\jellyfin-test\\test-credentials.json', 'utf8'))
const H = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="stale", DeviceId="gra-stale", Version="0.3.0"${t ? `, Token="${t}"` : ''}`, 'Content-Type': 'application/json' })
const T = (await (await fetch(base + '/Users/AuthenticateByName', { method: 'POST', headers: H(), body: JSON.stringify({ Username: admin.name, Pw: admin.password }) })).json()).AccessToken
const cfg = await (await fetch(`${base}/Plugins/${PLUGIN}/Configuration`, { headers: H(T) })).json()
const set = on => fetch(`${base}/Plugins/${PLUGIN}/Configuration`, { method: 'POST', headers: H(T), body: JSON.stringify({ ...cfg, Enabled: on }) })
const has = { 'index.html': 'gold-readalong-player', 'config.json': 'GoldReadAlongPlayer' }
let bad = 0
try {
    for (const f of Object.keys(has)) {
        await set(false)
        const old = await fetch(`${base}/web/${f}`, { cache: 'no-store' }), oldText = await old.text()
        const cond = { 'If-None-Match': old.headers.get('etag') ?? '', 'If-Modified-Since': old.headers.get('last-modified') ?? '' }
        await set(true)
        const now = await fetch(`${base}/web/${f}`, { cache: 'no-store' }), again = await fetch(`${base}/web/${f}`, { headers: cond, cache: 'no-store' })
        const nowText = await now.text(), stale = again.status === 304; bad += stale
        console.log(f, { hadReader: oldText.includes(has[f]), hasReaderNow: nowText.includes(has[f]), etagBefore: old.headers.get('etag'), etagNow: now.headers.get('etag'), lastModified: now.headers.get('last-modified'), cacheControl: now.headers.get('cache-control'), browserAsksAgain: again.status }, stale ? '<-- told to keep the OLD copy' : 'gets the new one')
    }
} finally { await fetch(`${base}/Plugins/${PLUGIN}/Configuration`, { method: 'POST', headers: H(T), body: JSON.stringify(cfg) }) }
process.exit(bad ? 1 : 0)
