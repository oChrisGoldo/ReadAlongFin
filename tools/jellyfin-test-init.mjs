// Completes the startup wizard of the ISOLATED test instance (127.0.0.1:18096), creates
// two test users and a Books library pointing at the dev books folder. Never talks to
// production. Credentials are random and stored only in the test instance folder.
//
//   node tools/jellyfin-test-init.mjs [--base http://127.0.0.1:18096] [--books <folder>]
import { DEV } from '../paths.mjs'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const base = arg('base', 'http://127.0.0.1:18096')
const books = arg('books', `${DEV}\\books`)
const credFile = arg('creds', `${DEV}\\jellyfin-test\\test-credentials.json`)
if (!/^http:\/\/127\.0\.0\.1:18\d\d\d$/.test(base)) throw new Error(`refusing to touch ${base}: only the local test instance is allowed`)

const auth = token => `MediaBrowser Client="GoldReadAlongTest", Device="init", DeviceId="gra-test-init", Version="0.1.0"${token ? `, Token="${token}"` : ''}`
async function call(method, path, { token, body } = {}) {
    const res = await fetch(base + path, { method, headers: { Authorization: auth(token), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`)
    const text = await res.text()
    return text ? JSON.parse(text) : null
}

const creds = existsSync(credFile) ? JSON.parse(readFileSync(credFile, 'utf8')) : {
    admin: { name: 'gra-admin', password: randomBytes(12).toString('base64url') },
    reader2: { name: 'gra-reader2', password: randomBytes(12).toString('base64url') },
}
writeFileSync(credFile, JSON.stringify(creds, null, 1))

const info = await call('GET', '/System/Info/Public')
if (!info.StartupWizardCompleted) {
    await call('POST', '/Startup/Configuration', { body: { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' } })
    await call('GET', '/Startup/User')
    await call('POST', '/Startup/User', { body: { Name: creds.admin.name, Password: creds.admin.password } })
    await call('POST', '/Startup/RemoteAccess', { body: { EnableRemoteAccess: false, EnableAutomaticPortMapping: false } })
    await call('POST', '/Startup/Complete')
    console.log('startup wizard completed')
}
const login = await call('POST', '/Users/AuthenticateByName', { body: { Username: creds.admin.name, Pw: creds.admin.password } })
const token = login.AccessToken
const users = await call('GET', '/Users', { token })
if (!users.some(u => u.Name === creds.reader2.name)) {
    const u = await call('POST', '/Users/New', { token, body: { Name: creds.reader2.name, Password: creds.reader2.password } })
    console.log(`created user ${u.Name}`)
}
const folders = await call('GET', '/Library/VirtualFolders', { token })
if (!folders.some(f => f.Name === 'Read-Along Test Books')) {
    await call('POST', `/Library/VirtualFolders?name=${encodeURIComponent('Read-Along Test Books')}&collectionType=books&refreshLibrary=true`,
        { token, body: { LibraryOptions: { PathInfos: [{ Path: books }], EnableRealtimeMonitor: false } } })
    console.log(`created books library -> ${books}`)
}
// wait for the scan to index the EPUBs
let items = []
for (let i = 0; i < 60; i++) {
    items = (await call('GET', `/Items?recursive=true&includeItemTypes=Book&fields=Path,MediaSources&userId=${login.User.Id}`, { token })).Items
    if (items.length) break
    await new Promise(r => setTimeout(r, 2000))
}
console.log(`indexed books: ${items.map(b => b.Name).join(' | ') || 'none yet'}`)
