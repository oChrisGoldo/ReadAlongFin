// Diagnostic (test instance only): does a File Transformation config posted through the Jellyfin
// plugin-configuration API take effect without a restart? Changes the cache-busting version of our
// index.html transformation, checks /web/index.html, then posts the original configuration back.
import { DEV } from '../../paths.mjs'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096'
if (!/^http:\/\/127\.0\.0\.1:18\d{3}$/.test(base)) throw new Error('test instance only')
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="ft-hot-apply", DeviceId="gra-ft", Version="0.1.0"${t ? `, Token="${t}"` : ''}`
const login = await (await fetch(`${base}/Users/AuthenticateByName`, { method: 'POST', headers: { Authorization: auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: creds.admin.name, Pw: creds.admin.password }) })).json()
const H = { Authorization: auth(login.AccessToken), 'Content-Type': 'application/json' }
const plugins = await (await fetch(`${base}/Plugins`, { headers: H })).json()
const ft = plugins.find(p => /File Transformation/i.test(p.Name))
console.log('plugin', JSON.stringify({ name: ft?.Name, version: ft?.Version, status: ft?.Status }))
const cfgUrl = `${base}/Plugins/${ft.Id}/Configuration`
const original = await (await fetch(cfgUrl, { headers: H })).json()
const list = original.Transformations ?? original.transformations ?? Object.values(original).find(Array.isArray)
console.log('config keys', Object.keys(original).join(','), '| entries', list?.length, '| entry keys', list?.[0] && Object.keys(list[0]).join(','))
const html = async () => (await fetch(`${base}/web/index.html`, { cache: 'no-store' })).text()
const version = s => s.match(/gold-readalong\.js\?v=([\w-]+)/)?.[1]
console.log('served before', version(await html()))
const changed = JSON.parse(JSON.stringify(original))
const changedList = changed.Transformations ?? changed.transformations ?? Object.values(changed).find(Array.isArray)
let hit = 0
for (const t of changedList) for (const k of Object.keys(t)) if (typeof t[k] === 'string' && /gold-readalong\.js\?v=/.test(t[k])) { t[k] = t[k].replace(/(gold-readalong\.js\?v=)[\w-]+/, '$1hotapplytest'); hit++ }
console.log('fields changed', hit)
const post = async body => (await fetch(cfgUrl, { method: 'POST', headers: H, body: JSON.stringify(body) })).status
console.log('post changed', await post(changed))
let applied = null
for (let i = 0; i < 10 && applied !== 'hotapplytest'; i++) { applied = version(await html()); if (applied !== 'hotapplytest') await new Promise(r => setTimeout(r, 1000)) }
console.log('served after post', applied)
console.log('post original', await post(original))
let restored = null
for (let i = 0; i < 10 && restored === 'hotapplytest'; i++) { restored = version(await html()); if (restored === 'hotapplytest') await new Promise(r => setTimeout(r, 1000)) }
console.log('served after restore', restored ?? version(await html()))
