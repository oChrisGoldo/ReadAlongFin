// The plugin's page, with books that are held: the buttons, what they say, and what arrives for the book maker.
// ISOLATED test instance only. Pictures in logs/decide.
//
//   node test/e2e/decide.mjs
import { DEV } from '../../paths.mjs'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, devices } from 'playwright-core'
import { EDGE, signIn } from '../systems/checks.mjs'

const base = 'http://127.0.0.1:18096', PLUGIN = 'b0a7c9d2-6d2e-4b52-9a51-3f7d2f5e6a10', creds = JSON.parse(readFileSync(join(DEV, 'jellyfin-test', 'test-credentials.json'), 'utf8')).admin
let T = null
const call = async (m, p, body) => { const r = await fetch(base + p, { method: m, headers: { Authorization: `MediaBrowser Client="ReadAlongFinTest", Device="decide", DeviceId="gra-decide", Version="1"${T ? `, Token="${T}"` : ''}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), t = await r.text(); if (!r.ok) throw new Error(`${p} ${r.status}`); return t ? JSON.parse(t) : null }
T = (await call('POST', '/Users/AuthenticateByName', { Username: creds.name, Pw: creds.password })).AccessToken
const dir = join(DEV, 'jellyfin-test', 'decide-page'), box = join(dir, 'decisions'), shots = join(DEV, 'logs', 'decide'), cfg = await call('GET', `/Plugins/${PLUGIN}/Configuration`)
rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); mkdirSync(shots, { recursive: true })
const held = ['approve', 'again', 'reject'], A = '0123456789aa', B = '0123456789bb', C = '0123456789cc', D = '0123456789dd', books = [
    { id: A, can: held, why: ['58 sentences in a row are not narrated, at 9% of the text: "10. First <b>Name</b>" … "“Which one is it?”"'], title: 'The Long List', author: 'Ann Author', hours: 9.7, state: 'held (review): 58 sentences', matched: 0.9814 },
    { id: B, can: held, why: [], title: 'The Other Edition', author: 'Bob Writer', series: 'A Saga', part: '1', hours: 19.5, state: 'held (review): 82% matched', matched: 0.8249 },
    { id: C, can: ['again', 'reject'], title: 'The Omnibus', author: 'Bob Writer', hours: 4, state: 'check: ebook is too long for this audio (310 words/min): abridged recording, or an omnibus?' },
    { id: D, can: ['back'], title: 'Let In', author: 'Ann Author', hours: 3, state: 'done', matched: 0.88, approved: '2027-01-01T00:00:00Z', pdf: true },
    { title: 'All Well', author: 'Ann Author', hours: 3, state: 'done', matched: 0.97 }, { title: 'No Text', author: 'Cy Scribe', hours: 3, state: 'needs ebook' }]
const write = list => writeFileSync(join(dir, 'status.json'), JSON.stringify({ at: new Date().toISOString(), making: null, waiting: null, books: list })); write(books)
let bad = 0
const test = async (what, f) => { try { const m = await f(); console.log(`ok   - ${what}${m ? `  (${m})` : ''}`) } catch (e) { bad++; console.log(`FAIL - ${what}\n       ${String(e?.message ?? e).split('\n').slice(0, 3).join('\n       ')}`) } }, assert = (c, m) => { if (!c) throw new Error(typeof m === 'string' ? m : JSON.stringify(m)) }
const browser = await chromium.launch(EDGE)
try {
    await call('POST', `/Plugins/${PLUGIN}/Configuration`, { ...cfg, WorkflowStatus: join(dir, 'status.json') })
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } }), page = await ctx.newPage(), errors = []; page.on('pageerror', e => { if (/readalongfin|configurationpage/i.test(`${e.stack}`)) errors.push(e.message) }); page.setDefaultTimeout(20000)
    await signIn(page, base, creds); await page.goto(`${base}/web/#/configurationpage?name=ReadAlongFin`); await page.locator('.graBooks:visible').waitFor()
    const row = id => page.locator(`.graChoices[data-book="${id}"]`), press = (id, name) => row(id).getByRole('button', { name: new RegExp(`^${name}`) }).click(), box1 = id => existsSync(join(box, `${id}.json`)) ? JSON.parse(readFileSync(join(box, `${id}.json`))).action : null
    await test('held books come first, with the reason and the three buttons', async () => {
        const t = await page.locator('.graGroups').innerText(); await page.screenshot({ path: join(shots, '1 held.png') })
        assert(/^Needs your decision: 2/.test(t.trim()) && t.includes('98% of sentences matched') && t.includes('10. First <b>Name</b>') && t.includes('Fewer than 90% matched'), t)
        assert((await row(A).getByRole('button').allInnerTexts()).join().toLowerCase() === 'approve,reprocess,reject', await row(A).innerText())
        assert((await row(C).getByRole('button').allInnerTexts()).join().toLowerCase() === 'make it anyway,reject' && t.includes('made from a PDF · approved by hand') && t.includes('Needs an EPUB or a PDF: 1'), t)
    })
    await test('the buttons can be read, whatever the theme', async () => {
        const c = await page.evaluate(() => [...document.querySelectorAll('.graChoices button')].map(b => { // as it is painted: every layer over the one below
            const rgba = s => (s.match(/[\d.]+/g) ?? [0, 0, 0, 0]).map(Number), over = ([r, g, b, a = 1], under) => [r, g, b].map((v, i) => v * a + under[i] * (1 - a)), light = c => c.map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0)
            const chain = []; for (let e = b; e; e = e.parentElement) chain.unshift(rgba(getComputedStyle(e).backgroundColor)); let back = [16, 16, 16]; for (const x of chain) back = over(x, back)
            const [x, y] = [light(over(rgba(getComputedStyle(b).color), back)), light(back)].sort((p, q) => q - p); return (x + .05) / (y + .05) }))
        assert(Math.min(...c) >= 4.5, c); return `contrast at least ${Math.min(...c).toFixed(1)}`
    })
    await test('approve: it says so, and the book maker gets it', async () => { await press(A, 'Approve'); await row(A).getByText('Approved.').waitFor(); assert(box1(A) === 'approve', readdirSync(box)); await page.screenshot({ path: join(shots, '2 approved.png') }) })
    await test('cancel: decided again', async () => { await press(A, 'Cancel'); await row(A).getByRole('button', { name: /^Approve/ }).waitFor(); assert(!box1(A), 'still there') })
    await test('reject, reprocess, make it anyway, undo', async () => { await press(A, 'Reject'); await row(A).getByText('Rejected.').waitFor(); await press(B, 'Reprocess'); await row(B).getByText('Will be made again.').waitFor(); await press(C, 'Make it anyway'); await row(C).getByText('Will be made again.').waitFor(); await press(D, 'Undo'); await row(D).getByText('Will be undone.').waitFor(); assert([A, B, C, D].map(box1).join() === 'reject,again,again,back', [A, B, C, D].map(box1)) })
    await test('when the book maker is done the page shows it by itself', async () => {
        rmSync(box, { recursive: true }); write([{ ...books[0], can: ['back'], state: 'rejected', why: undefined }, { ...books[1], can: undefined, id: undefined, state: 'ready' }, ...books.slice(4)])
        await page.getByText('Rejected: 1').waitFor({ timeout: 25000 }); const t = await page.locator('.graGroups').innerText(); assert(!/Needs your decision/.test(t) && /In line: 1/.test(t), t); await page.getByText('Rejected: 1').click(); await row(A).getByRole('button', { name: /^Undo/ }).waitFor()
    })
    await test('a book that changed meanwhile, and a folder that cannot be written: it is said', async () => {
        write(books); await page.reload(); await page.locator('.graBooks:visible').waitFor(); write(books.slice(1)); await press(A, 'Approve'); await page.getByText('has changed meanwhile').waitFor(); await page.keyboard.press('Escape'); await page.getByText('has changed meanwhile').waitFor({ state: 'detached' }).catch(() => {})
        rmSync(box, { recursive: true, force: true }); writeFileSync(box, 'in the way'); await page.reload(); await page.locator('.graBooks:visible').waitFor(); await press(B, 'Approve'); await page.getByText('may not write').waitFor(); rmSync(box)
    })
    await test('on a phone everything fits', async () => {
        write(books); const c = await browser.newContext({ ...devices['Pixel 7'] }), p = await c.newPage(); await signIn(p, base, creds); await p.goto(`${base}/web/#/configurationpage?name=ReadAlongFin`); await p.locator('.graBooks:visible').waitFor(); await p.screenshot({ path: join(shots, '3 phone.png') })
        const out = await p.evaluate(() => [...document.querySelectorAll('.graBooks *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!out, `${out} things stick out`); await c.close()
    })
    await test('no errors in the page', async () => assert(!errors.length, errors))
} finally { await browser.close(); await call('POST', `/Plugins/${PLUGIN}/Configuration`, cfg); rmSync(dir, { recursive: true, force: true }) }
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)
