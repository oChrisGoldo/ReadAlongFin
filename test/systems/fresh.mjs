// A fresh Jellyfin in a container, set up step by step, so that a test can leave a step out or do it wrong.
import { DEV } from '../../paths.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FT = 'File Transformation', RAF = 'ReadAlongFin', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10', root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 }).trim(), quiet = (...a) => spawnSync('docker', a, { encoding: 'utf8', maxBuffer: 1 << 26 })
export const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }

export async function fresh({ name, port, image = 'jellyfin/jellyfin:12.4', mounts = [], args = [] }) {
    const net = `${name}-net`, repo = `${name}-repo`
    const clean = () => { quiet('rm', '-f', '-v', name, repo); quiet('volume', 'rm', name); quiet('network', 'rm', net) }
    clean()
    execFileSync(process.execPath, [join(root, 'tools/release.mjs'), '--try', `http://${repo}`], { stdio: 'ignore' })
    docker('network', 'create', net)
    docker('run', '-d', '--name', repo, '--network', net, '-v', `${join(root, 'dist/try')}:/usr/share/nginx/html:ro`, 'nginx:stable-alpine')
    docker('run', '-d', '--name', name, '--network', net, '-p', `127.0.0.1:${port}:8096`, '-v', `${name}:/config`, ...mounts.flatMap(([a, b]) => ['-v', `${a}:${b}`]), '--memory', '4g', ...args, image)
    const s = { name, base: `http://127.0.0.1:${port}`, token: null, user: null, creds: { name: 'admin', password: randomBytes(9).toString('base64url') }, clean }
    s.headers = (token = s.token) => ({ Authorization: `MediaBrowser Client="ReadAlongFinTest", Device="${name}", DeviceId="${name}", Version="1"${token ? `, Token="${token}"` : ''}`, 'Content-Type': 'application/json' })
    s.raw = (m, p, body, token) => fetch(s.base + p, { method: m, headers: s.headers(token), body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    s.call = async (m, p, body, token) => { const r = await s.raw(m, p, body, token), t = await r.text(); if (!r.ok) throw Object.assign(new Error(`${m} ${p} -> ${r.status} ${t.slice(0, 200)}`), { status: r.status }); try { return t ? JSON.parse(t) : null } catch { return t } }
    s.patient = async (f, n = 24) => { for (let i = 0; ; i++) try { return await f() } catch (e) { if (i > n) throw e; await sleep(1500) } }
    s.up = async () => { let ok = 0; for (let i = 0; i < 200 && ok < 3; i++) { ok = await fetch(`${s.base}/System/Info/Public`, { signal: AbortSignal.timeout(5000) }).then(async r => r.ok && (await r.json()).Version ? ok + 1 : 0, () => 0); await sleep(700) } if (ok < 3) throw new Error('Jellyfin does not answer') }
    s.enter = (who = s.creds) => s.patient(async () => { const r = await s.call('POST', '/Users/AuthenticateByName', { Username: who.name, Pw: who.password }, ''); if (who === s.creds) { s.token = r.AccessToken; s.user = r.User.Id } return { token: r.AccessToken, id: r.User.Id } })
    s.restart = async () => { docker('restart', '-t', '20', name); await s.up(); await s.enter() }
    s.wizard = async () => {
        await s.up(); await s.patient(() => s.call('POST', '/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' }))
        await s.call('GET', '/Startup/User'); await s.call('POST', '/Startup/User', { Name: s.creds.name, Password: s.creds.password }); await s.call('POST', '/Startup/RemoteAccess', { EnableRemoteAccess: true, EnableAutomaticPortMapping: false }); await s.call('POST', '/Startup/Complete'); await s.enter()
    }
    s.repositories = () => s.call('POST', '/Repositories', [{ Name: FT, Url: 'https://www.iamparadox.dev/jellyfin/plugins/manifest.json', Enabled: true }, { Name: RAF, Url: `http://${repo}/manifest.json`, Enabled: true }])
    s.install = async (...names) => { for (const n of names) { await s.patient(async () => { if (!(await s.call('GET', '/Packages')).find(x => x.name === n)?.versions.length) throw new Error(`the catalog does not offer ${n}`) }); await s.call('POST', `/Packages/Installed/${encodeURIComponent(n)}`); await s.patient(async () => { if (!(await s.call('GET', '/Plugins')).some(x => x.Name === n)) throw new Error(`${n} was not installed`) }) } }
    s.library = (n, type, path) => s.call('POST', `/Library/VirtualFolders?${new URLSearchParams({ name: n, ...type ? { collectionType: type } : {}, refreshLibrary: 'true' })}`, { LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: path }] } })
    s.plugin = async n => (await s.call('GET', '/Plugins')).filter(p => p.Name === (n ?? RAF))
    s.errors = () => { const o = quiet('logs', name); return `${o.stdout}\n${o.stderr}`.split('\n').filter(l => /ReadAlongFin/.test(l) && /\[(ERR|FTL)\]/.test(l)) }
    s.items = async (types = 'Book,AudioBook,Audio') => (await s.call('GET', `/Items?recursive=true&includeItemTypes=${types}&fields=Path&userId=${s.user}`)).Items
    return s
}
export const DEVFOLDER = DEV
/** One line for each check; the number of failed ones at the end. */
export function reporter() {
    const r = { n: 0, bad: 0 }
    r.test = async (name, fn) => { r.n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { r.bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0].slice(0, 600)}`) } }
    r.end = () => { console.log(`${r.n - r.bad}/${r.n} passed`); process.exitCode = r.bad ? 1 : 0 }
    return r
}
