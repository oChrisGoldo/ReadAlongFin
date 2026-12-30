// Diagnostic: what Jellyfin itself stored for each test user and book (UserData), test instance only.
import { DEV } from '../../paths.mjs'
import { readFileSync } from 'node:fs'
const base = 'http://127.0.0.1:18096'
const creds = JSON.parse(readFileSync(`${DEV}\\jellyfin-test\\test-credentials.json`, 'utf8'))
const auth = t => `MediaBrowser Client="GoldReadAlongTest", Device="dbg", DeviceId="gra-dbg", Version="0.1.0"${t ? `, Token="${t}"` : ''}`
for (const who of Object.keys(creds)) {
    const login = await (await fetch(`${base}/Users/AuthenticateByName`, { method: 'POST', headers: { Authorization: auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: creds[who].name, Pw: creds[who].password }) })).json()
    const items = (await (await fetch(`${base}/Items?recursive=true&includeItemTypes=Book&fields=Path&userId=${login.User.Id}`, { headers: { Authorization: auth(login.AccessToken) } })).json()).Items
    for (const i of items) console.log(who, i.Path.split('\\').pop(), JSON.stringify({ Played: i.UserData?.Played, PlaybackPositionTicks: i.UserData?.PlaybackPositionTicks, PlayCount: i.UserData?.PlayCount, RunTimeTicks: i.RunTimeTicks ?? null }))
}
