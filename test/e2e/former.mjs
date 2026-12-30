// What was saved under the plugin's former name (up to 0.10) is still there under the new one: settings, notes, history,
// places, and what a browser keeps. And "delete what everybody saved". Test server only; it is left as it was found.
//   node test/e2e/former.mjs
import { DEV } from '../../paths.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { takeOver } from '../../src/former.js'

const ROOT = join(DEV, 'jellyfin-test'), CONF = join(ROOT, 'data', 'plugins', 'configurations'), base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10'
const creds = JSON.parse(readFileSync(join(ROOT, 'test-credentials.json'), 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="ReadAlongFinTest", Device="former", DeviceId="gra-former", Version="0.11.0"${t ? `, Token="${t}"` : ''}`, 'Content-Type': 'application/json' })
const sleep = ms => new Promise(r => setTimeout(r, ms)), assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
const call = async (method, path, token, body) => { for (let i = 0; ; i++) { const r = await fetch(base + path, { method, headers: { ...auth(token), Connection: 'close' }, body: body ? JSON.stringify(body) : undefined }).catch(() => null); if (r && r.status !== 503) return r; if (i > 60) throw new Error(`no answer: ${path}`); await sleep(500) } }
const json = async (...a) => { const r = await call(...a); if (!r.ok) throw new Error(`${a[0]} ${a[1]} -> ${r.status}`); const t = await r.text(); return t ? JSON.parse(t) : null }
const tool = action => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(DEV, 'poc', 'tools', 'jellyfin-test.ps1'), action], { encoding: 'utf8', timeout: 180000 })
let bad = 0, n = 0
const test = async (name, fn) => { n++; try { const x = await fn(); console.log(`ok   - ${name}${x ? `  (${x})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${name}\n       ${String(e?.message ?? e).split('\n')[0].slice(0, 400)}`) } }
const signIn = () => json('POST', '/Users/AuthenticateByName', null, { Username: creds.admin.name, Pw: creds.admin.password }).then(r => r.AccessToken)

let T = await signIn()
const name = `gra-former-${randomUUID().slice(0, 6)}`, them = await json('POST', '/Users/New', T, { Name: name, Password: 'pw-for-a-test' }), U = them.Id.replaceAll('-', '')
const books = (await json('GET', `/Items?recursive=true&includeItemTypes=Book&limit=4&userId=${U}`, T)).Items, [A, B, C] = books.map(b => b.Id)
const prefs = (id, client, position) => json('POST', `/DisplayPreferences/${id}?userId=${U}&client=${client}`, T, { Id: id, Client: client, CustomPrefs: { position: JSON.stringify(position) }, SortBy: 'SortName', SortOrder: 'Ascending', RememberIndexing: false, RememberSorting: false, PrimaryImageHeight: 0, PrimaryImageWidth: 0, ScrollDirection: 'Horizontal', ShowBackdrop: false, ShowSidebar: false })
const place = async id => { const p = (await json('GET', `/DisplayPreferences/readalongfin-${id}?userId=${U}&client=ReadAlongFin`, T)).CustomPrefs?.position; return p ? JSON.parse(p) : null }
const xml = join(CONF, 'ReadAlongFin.xml'), kept = `${xml}.kept`, today = new Date().toISOString().slice(0, 10)
const put = (path, o) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof o === 'string' ? o : JSON.stringify(o)) }
const marks = (id, note) => ({ v: 1, book: { title: 'x', author: 'y', key: 'x|y' }, marks: { [id]: { id, kind: 'bookmark', updated: '2026-12-01T00:00:00.000Z', note } } })
try {
    await prefs(`goldreadalong-${A}`, 'GoldReadAlong', { v: 1, fraction: 0.31, updated: '2026-12-20T10:00:00.000Z' })
    await prefs(`goldreadalong-${B}`, 'GoldReadAlong', { v: 1, fraction: 0.1, updated: '2026-12-01T10:00:00.000Z' })
    await prefs(`readalongfin-${B}`, 'ReadAlongFin', { v: 1, fraction: 0.9, updated: '2026-12-30T10:00:00.000Z' })
    tool('stop')
    if (existsSync(xml)) renameSync(xml, kept)
    put(join(CONF, 'GoldTV.ReadAlong.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<PluginConfiguration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n  <Enabled>true</Enabled>\n  <AudioRoots>\n    <string>E:\\from-before</string>\n  </AudioRoots>\n  <OneCard>false</OneCard>\n</PluginConfiguration>')
    const old = join(CONF, 'GoldTV.ReadAlong'), now = join(CONF, 'ReadAlongFin'), M = randomUUID(), N = randomUUID()
    put(join(old, 'marks', U, `${A}.json`), marks(M, 'from before – “ok”'))
    put(join(old, 'marks', U, `${C}.json`), marks(M, 'older'))
    put(join(now, 'marks', U, `${C}.json`), marks(N, 'newer'))
    put(join(old, 'history', `${U}.json`), { v: 1, time: { [A]: { book: { title: 'x', author: 'y', key: 'x|y' }, days: { [today]: { deviceone1: [600, 30] } } } }, goals: { 2027: 20 } })
    tool('start'); T = await signIn()
    const me = (await json('POST', '/Users/AuthenticateByName', null, { Username: name, Pw: 'pw-for-a-test' })).AccessToken

    await test('settings', async () => { const c = await json('GET', `/Plugins/${PLUGIN}/Configuration`, T); assert(c.AudioRoots[0] === 'E:\\from-before' && c.OneCard === false && c.Formats === true, c); assert(!existsSync(join(CONF, 'GoldTV.ReadAlong.xml')), 'the old file is still there') })
    await test('notes and history', async () => {
        const a = (await json('GET', `/ReadAlongFin/Items/${A}/Marks`, me)).marks; assert(a.length === 1 && a[0].note === 'from before – “ok”', a)
        const h = await json('GET', '/ReadAlongFin/History', me); assert(h.days[today]?.join() === '600,30' && h.goals['2027'] === 20, h)
    })
    await test('never over something newer', async () => {
        const c = (await json('GET', `/ReadAlongFin/Items/${C}/Marks`, me)).marks; assert(c.length === 1 && c[0].note === 'newer', c)
        assert(readdirSync(join(old, 'marks', U)).join() === `${C}.json`, 'the older file should still lie where it was')
        rmSync(old, { recursive: true })
    })
    await test('places: moved, the newer of two stays, nothing left under the old name', async () => {
        for (let i = 0; i < 40 && !await place(A); i++) await sleep(500)
        assert((await place(A))?.fraction === 0.31 && (await place(B))?.fraction === 0.9, [await place(A), await place(B)])
        await sleep(500); const o = await json('GET', `/DisplayPreferences/goldreadalong-${A}?userId=${U}&client=GoldReadAlong`, T); assert(!o.CustomPrefs?.position, o.CustomPrefs)
    })
    await test('what a browser keeps', async () => {
        const m = new Map([['gold-readalong:prefs', '{"theme":"dark"}'], ['gold-readalong:pos:a', 'old'], ['readalongfin:pos:a', 'new'], ['other', '1']])
        const s = new Proxy({ getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }, { ownKeys: () => [...m.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) })
        takeOver(s); assert(m.get('readalongfin:prefs') === '{"theme":"dark"}' && m.get('readalongfin:pos:a') === 'new' && m.get('other') === '1' && m.size === 3, [...m])
    })
    await test('delete what everybody saved: administrators only, and then it is gone', async () => {
        assert((await call('GET', '/ReadAlongFin/Saved', me)).status === 403 && (await call('DELETE', '/ReadAlongFin/Saved', me)).status === 403 && (await call('DELETE', '/ReadAlongFin/Saved')).status === 401)
        const s = await json('GET', '/ReadAlongFin/Saved', T); assert(s.places >= 2 && s.notes >= 2 && s.histories >= 1, s)
        assert((await call('DELETE', '/ReadAlongFin/Saved', T)).status === 204); const e = await json('GET', '/ReadAlongFin/Saved', T); assert(e.places === 0 && e.notes === 0, e)
        assert(await place(A) === null && !(await json('GET', `/ReadAlongFin/Items/${A}/Marks`, me)).marks.length); const h = await json('GET', '/ReadAlongFin/History', me); assert(!Object.keys(h.days).length && !Object.keys(h.goals).length, h)
        assert((await json('PUT', `/ReadAlongFin/Items/${A}/Time`, me, { device: 'deviceone1', days: { [today]: [600, 30] } })).forget === true, 'a device brings it back')
        return `${s.places} places, ${s.notes} with notes, ${s.histories} histories`
    })
    await test('what keeps the reader from working is said', async () => { const s = await json('GET', '/ReadAlongFin/Setup', T); assert(s.fileTransformation && s.inPages && s.missing[0] === 'E:\\from-before', s); assert((await call('GET', '/ReadAlongFin/Setup', me)).status === 403) })
} finally {
    await call('DELETE', `/Users/${U}`, T)
    tool('stop'); rmSync(join(CONF, 'GoldTV.ReadAlong'), { recursive: true, force: true }); if (existsSync(kept)) { rmSync(xml, { force: true }); renameSync(kept, xml) }
    tool('start')
}
console.log(`${n - bad}/${n} passed`)
process.exit(bad ? 1 : 0)
