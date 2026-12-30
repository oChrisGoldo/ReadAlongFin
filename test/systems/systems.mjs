// The systems people run Jellyfin on, one after the other, each in a container of its own (Docker). On each one the plugin
// is installed the way people do it: both repositories are added, both plugins come from the catalog, Jellyfin restarts.
//   node test/systems/systems.mjs                         all of them
//   node test/systems/systems.mjs --only docker-12.4,arm  some of them
//   node test/systems/systems.mjs --only docker-12.4 --keep      leaves it running, for test/systems/clients.mjs
//   node test/systems/systems.mjs --clean                 removes what was left
// Build first. Books are mounted read-only. Containers, volumes and the network are called raf-…; nothing else is touched.
import { DEV } from '../../paths.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checks, checksAlone } from './checks.mjs'

const arg = n => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] ?? '' : null }, flag = n => process.argv.includes(`--${n}`)
const root = resolve(fileURLToPath(new URL('../..', import.meta.url))), here = resolve(fileURLToPath(new URL('.', import.meta.url))), logs = join(DEV, 'logs', 'systems'); mkdirSync(logs, { recursive: true })
const NET = 'raf-net', REPO = 'raf-repo', FT = 'File Transformation', FT_REPO = 'https://www.iamparadox.dev/jellyfin/plugins/manifest.json'
const official = v => ({ image: `jellyfin/jellyfin:${v}`, config: '/config', what: `the official image, Jellyfin ${v}` })
const SYSTEMS = {
    'docker-12.4': official('12.4'),
    'docker-12.3': official('12.3'),
    'docker-12.2': official('12.2'),
    'docker-12.1': official('12.1'),
    'docker-12.0': official('12.0'),
    linuxserver: { image: 'lscr.io/linuxserver/jellyfin:latest', config: '/config', args: ['-e', 'PUID=1000', '-e', 'PGID=1000', '-e', 'TZ=America/Chicago'], what: 'the LinuxServer.io image (Unraid and many NAS)' },
    arm: { image: 'jellyfin/jellyfin:12.4-arm64.20261026-211555', platform: 'linux/arm64', config: '/config', slow: 6, what: 'ARM 64 (Raspberry Pi, ARM NAS, Apple silicon in Docker), emulated' },
    debian: { build: 'debian', from: 'debian:trixie-slim', config: '/var/lib/jellyfin', what: 'the package for Debian 13, as its own user' },
    ubuntu: { build: 'debian', from: 'ubuntu:24.04', config: '/var/lib/jellyfin', what: 'the package for Ubuntu 24.04, as its own user' },
    locked: { ...official('12.4'), args: ['--read-only', '--tmpfs', '/tmp', '--tmpfs', '/cache:mode=1777', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'], user: '1000:1000', what: 'locked down: no root, nothing writable but /config' },
    small: { ...official('12.4'), args: ['--memory', '1g', '--memory-swap', '1g', '--cpus', '1'], small: true, slow: 3, what: 'a small box: one core, 1 GB of memory' },
    proxy: { ...official('12.4'), base: '/media/jellyfin', proxy: true, what: 'behind nginx with HTTPS, under a path of its own' },
    alone: { ...official('12.4'), alone: true, what: 'without File Transformation: it says so, and nothing is broken' },
}
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 }).trim(), quiet = (...a) => spawnSync('docker', a, { encoding: 'utf8', maxBuffer: 1 << 26 })
const sleep = ms => new Promise(r => setTimeout(r, ms))
function clean(name) { quiet('rm', '-f', '-v', `raf-${name}`, `raf-${name}-front`); quiet('volume', 'rm', `raf-${name}`) }
if (flag('clean')) { for (const s of Object.keys(SYSTEMS)) clean(s); quiet('rm', '-f', REPO); quiet('network', 'rm', NET); console.log('removed'); process.exit(0) }

const wanted = arg('only') ? arg('only').split(',') : Object.keys(SYSTEMS)
for (const w of wanted) if (!SYSTEMS[w]) throw new Error(`there is no system named ${w}`)

// the plugin's own repository, as it will be on GitHub
execFileSync(process.execPath, [join(root, 'tools/release.mjs'), '--try', `http://${REPO}`], { stdio: 'inherit' })
quiet('network', 'create', NET); quiet('rm', '-f', REPO)
docker('run', '-d', '--name', REPO, '--network', NET, '-v', `${join(root, 'dist/try')}:/usr/share/nginx/html:ro`, 'nginx:stable-alpine')

const results = []
for (const key of wanted) {
    const s = SYSTEMS[key], name = `raf-${key}`, port = 18120 + Object.keys(SYSTEMS).indexOf(key), t0 = Date.now(), slow = s.slow ?? 1
    const base = s.proxy ? `https://127.0.0.1:${port + 40}${s.base}` : `http://127.0.0.1:${port}`
    if (s.proxy) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0' // its certificate is made here
    console.log(`\n${key}: ${s.what}`)
    clean(key)
    const row = { key, what: s.what, passed: 0, failed: [] }
    results.push(row)
    try {
        const image = s.build ? `raf-image-${key}` : s.image
        if (s.build) docker('build', '-q', '-t', image, '--build-arg', `FROM=${s.from}`, join(here, s.build))
        // a fresh volume belongs to root; somebody who runs Jellyfin as another user changes that
        if (s.user) docker('run', '--rm', '--user', '0', '--entrypoint', 'chown', '-v', `${name}:/config`, image, '-R', s.user, '/config')
        if (s.base) docker('run', '--rm', '--user', '0', '--entrypoint', 'sh', '-v', `${name}:/config`, image, '-c', `mkdir -p /config/config && printf '<?xml version="1.0" encoding="utf-8"?><NetworkConfiguration><BaseUrl>${s.base}</BaseUrl></NetworkConfiguration>' > /config/config/network.xml`)
        docker('run', '-d', '--name', name, '--network', NET, ...s.platform ? ['--platform', s.platform] : [], ...s.user ? ['--user', s.user] : [], '-p', `127.0.0.1:${port}:8096`, '-v', `${name}:${s.config}`,
            '-v', `${join(DEV, 'books')}:/books:ro`, '-v', `${join(DEV, 'pipeline-test', 'listen')}:/listen:ro`, ...s.small ? [] : ['--memory', '4g', '--cpus', '6'], ...s.args ?? [], image)
        if (s.proxy) docker('run', '-d', '--name', `${name}-front`, '--network', NET, '-p', `127.0.0.1:${port + 40}:443`, '--entrypoint', 'sh', '-v', `${join(here, 'nginx.conf')}:/nginx.conf.in:ro`, 'nginx:stable-alpine', '-c',
            `apk add -q --no-cache openssl; openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1 -keyout /key.pem -out /cert.pem 2>/dev/null; sed 's|SERVER|${name}|;s|BASE|${s.base}|g' /nginx.conf.in > /etc/nginx/conf.d/default.conf; exec nginx -g 'daemon off;'`)
        let T = null
        const headers = () => ({ Authorization: `MediaBrowser Client="ReadAlongFinTest", Device="systems", DeviceId="raf-systems", Version="1"${T ? `, Token="${T}"` : ''}`, 'Content-Type': 'application/json' })
        const call = async (m, p, body) => { const r = await fetch(base + p, { method: m, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) }), t = await r.text(); if (!r.ok) throw new Error(`${m} ${p} -> ${r.status} ${t.slice(0, 200)}`); try { return t ? JSON.parse(t) : null } catch { return t } }
        const up = async () => { let ok = 0; for (let i = 0; i < 180 * slow && ok < 3; i++) { ok = await fetch(`${base}/System/Info/Public`, { signal: AbortSignal.timeout(5000) }).then(async r => r.ok && (await r.json()).Version ? ok + 1 : 0, () => 0); await sleep(1000) } if (ok < 3) throw new Error('Jellyfin does not answer') }
        const patient = async f => { for (let i = 0; ; i++) try { return await f() } catch (e) { if (i > 20) throw e; await sleep(1500 * Math.min(slow, 3)) } }
        await up()
        // first-time setup
        const creds = { name: 'admin', password: randomBytes(9).toString('base64url') }
        await patient(() => call('POST', '/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' }))
        await call('GET', '/Startup/User'); await call('POST', '/Startup/User', { Name: creds.name, Password: creds.password })
        await call('POST', '/Startup/RemoteAccess', { EnableRemoteAccess: true, EnableAutomaticPortMapping: false }); await call('POST', '/Startup/Complete')
        const enter = () => patient(async () => { T = null; const r = await call('POST', '/Users/AuthenticateByName', { Username: creds.name, Pw: creds.password }); T = r.AccessToken; return r.User.Id })
        await enter()
        // the catalog
        const both = s.alone ? ['ReadAlongFin'] : [FT, 'ReadAlongFin']
        await call('POST', '/Repositories', [{ Name: FT, Url: FT_REPO, Enabled: true }, { Name: 'ReadAlongFin', Url: `http://${REPO}/manifest.json`, Enabled: true }])
        await patient(async () => { const p = await call('GET', '/Packages'); for (const n of ['ReadAlongFin', FT]) if (!p.find(x => x.name === n)?.versions.length) throw new Error(`the catalog does not offer ${n} for this Jellyfin`) })
        for (const n of both) await call('POST', `/Packages/Installed/${encodeURIComponent(n)}`)
        await patient(async () => { const p = await call('GET', '/Plugins'); for (const n of both) if (!p.some(x => x.Name === n)) throw new Error(`${n} was not installed`) })
        await call('POST', '/System/Restart').catch(() => {})
        await sleep(6000 * slow)
        if (docker('inspect', '-f', '{{.State.Running}}', name) !== 'true') docker('start', name) // some images end instead of starting again
        await up(); const user = await enter()
        const plugin = (await call('GET', '/Plugins')).find(p => p.Name === 'ReadAlongFin'); if (plugin?.Status !== 'Active') throw new Error(`the plugin is ${plugin?.Status}`)
        row.version = (await call('GET', '/System/Info')).Version
        console.log(`  Jellyfin ${row.version}, ${docker('exec', name, 'sh', '-c', '. /etc/os-release; echo $PRETTY_NAME; uname -m').replace('\n', ', ')}; installed from the catalog: ReadAlongFin ${plugin.Version}, ${plugin.Status}`)
        for (const [n, path] of [['Books', '/books'], ['Audiobooks', '/listen']]) await call('POST', `/Library/VirtualFolders?${new URLSearchParams({ name: n, collectionType: 'books', refreshLibrary: 'true' })}`, { LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: path }] } })
        writeFileSync(join(DEV, 'jellyfin-test', `system-${key}.json`), JSON.stringify({ base, ...creds, user }))
        for (const [what, how] of await (s.alone ? checksAlone : checks)({ base, call, user, creds, slow, shots: join(logs, key), headers })) {
            try { const x = await how(); row.passed++; console.log(`  ok   - ${what}${x ? `  (${x})` : ''}`) } catch (e) { row.failed.push(what); console.log(`  FAIL - ${what}\n         ${String(e?.message ?? e).split('\n')[0].slice(0, 500)}`) }
        }
        const said = quiet('logs', name), log = `${said.stdout}\n${said.stderr}`.split('\n').filter(l => /ReadAlongFin/.test(l) && /\[(ERR|WRN|FTL)\]/.test(l))
        if (log.length && !s.alone) { row.failed.push('the log of the server'); console.log(`  FAIL - the log of the server\n         ${log.slice(0, 4).join('\n         ').slice(0, 900)}`) }
    } catch (e) {
        row.failed.push('setting it up'); console.log(`  FAIL - setting it up\n         ${String(e?.stderr || e?.message || e).trim().split('\n').slice(0, 4).join(' | ').slice(0, 700)}`)
    }
    writeFileSync(join(logs, `${key}.log`), quiet('logs', name).stdout ?? '')
    row.seconds = Math.round((Date.now() - t0) / 1000)
    if (!flag('keep')) clean(key)
}
if (!flag('keep')) { quiet('rm', '-f', REPO); quiet('network', 'rm', NET) }
console.log('\n' + results.map(r => `${r.failed.length ? 'FAIL' : 'ok  '} ${r.key.padEnd(12)} Jellyfin ${r.version ?? '?'}, ${r.passed} passed${r.failed.length ? `, not: ${r.failed.join('; ')}` : ''}, ${r.seconds} s  (${r.what})`).join('\n'))
writeFileSync(join(logs, 'summary.json'), JSON.stringify(results, null, 1))
process.exit(results.some(r => r.failed.length) ? 1 : 0)
