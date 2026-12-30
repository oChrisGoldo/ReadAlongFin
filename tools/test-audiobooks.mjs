// Gives the ISOLATED test server a library of audiobooks, as Gold TV would get it, and shows what Jellyfin knows about them.
//   node tools/test-audiobooks.mjs setup   small copies of two real audiobooks, one in three parts, one MP3
//   node tools/test-audiobooks.mjs show
import { DEV, BOOKS } from '../paths.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
const base = 'http://127.0.0.1:18096', LIB = join(DEV, 'pipeline-test', 'listen')
const FF = 'C:/Program Files/Jellyfin/Server/ffmpeg.exe'
const { admin } = JSON.parse(readFileSync(join(DEV, 'jellyfin-test', 'test-credentials.json'), 'utf8'))
const auth = t => ({ Authorization: `MediaBrowser Client="GoldReadAlongTest", Device="tools", DeviceId="gra-tools", Version="0.5.0"${t ? `, Token="${t}"` : ''}`, 'Content-Type': 'application/json' })
const call = async (m, p, t, b) => { const r = await fetch(base + p, { method: m, headers: auth(t), body: b === undefined ? undefined : JSON.stringify(b) }); if (!r.ok) throw new Error(`${m} ${p} ${r.status} ${await r.text()}`); const s = await r.text(); return s ? JSON.parse(s) : null }
const me = await call('POST', '/Users/AuthenticateByName', null, { Username: admin.name, Pw: admin.password }), T = me.AccessToken
const cmd = process.argv[2]
if (cmd === 'setup') {
    // two real ones, the smallest with chapters
    const all = []
    const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.m4b$/i.test(e.name)) all.push([statSync(p).size, p]) } }
    walk(`${BOOKS}\\Audiobooks`)
    all.sort((a, b) => a[0] - b[0])
    for (const [, p] of all.slice(0, 2)) { const to = join(LIB, basename(dirname(dirname(p))) || 'x', basename(dirname(p)), basename(p)); mkdirSync(dirname(to), { recursive: true }); if (!existsSync(to)) copyFileSync(p, to); console.log('copied', to) }
    const src = all[0][1], parts = join(LIB, 'Test Author', 'Book in Parts'); mkdirSync(parts, { recursive: true })
    for (let i = 0; i < 3; i++) { const f = join(parts, `Book in Parts - Part 0${i + 1}.m4b`); if (!existsSync(f)) execFileSync(FF, ['-v', 'error', '-ss', String(i * 300), '-t', '300', '-i', src, '-map', '0:a', '-c', 'copy', '-map_chapters', '-1', '-metadata', 'title=Book in Parts', '-metadata', 'artist=Test Author', f]) }
    const mp3 = join(LIB, 'Test Author', 'An MP3 Book', 'An MP3 Book.mp3'); mkdirSync(dirname(mp3), { recursive: true })
    if (!existsSync(mp3)) execFileSync(FF, ['-v', 'error', '-t', '900', '-i', src, '-map', '0:a', '-b:a', '48k', '-map_chapters', '-1', '-metadata', 'title=An MP3 Book', '-metadata', 'artist=Test Author', mp3])
    // two books of a series
    for (const [i, name] of ['Old First', 'Old Second'].entries()) {
        const f = join(LIB, 'Test Author', 'Old Favourites', name, `${name}.m4b`); mkdirSync(dirname(f), { recursive: true })
        if (!existsSync(f)) execFileSync(FF, ['-v', 'error', '-ss', String(i * 400), '-t', '320', '-i', src, '-map', '0:a', '-c', 'copy', '-map_chapters', '-1', '-metadata', `title=${name}`, '-metadata', 'artist=Test Author', '-metadata', `grouping=Old Favourites, Book #${i + 1}`, f])
    }
    const have = await call('GET', '/Library/VirtualFolders', T)
    if (!have.some(v => v.Name === 'Audiobooks')) await call('POST', '/Library/VirtualFolders?' + new URLSearchParams({ name: 'Audiobooks', collectionType: 'books', paths: LIB, refreshLibrary: 'true' }), T, { LibraryOptions: { EnableRealtimeMonitor: false, SaveLocalMetadata: false, TypeOptions: ['Book', 'AudioBook'].map(Type => ({ Type, MetadataFetchers: [], MetadataFetcherOrder: [], ImageFetchers: [], ImageFetcherOrder: [] })), PathInfos: [{ Path: LIB }] } })
    else await call('POST', '/Library/Refresh', T)
    for (let i = 0; i < 90; i++) { await new Promise(r => setTimeout(r, 1000)); const t = (await call('GET', '/ScheduledTasks', T)).find(t => t.Key === 'RefreshLibrary'); if (i > 3 && t.State === 'Idle') break }
}
const items = (await call('GET', `/Items?recursive=true&includeItemTypes=AudioBook&fields=Path,Chapters,MediaSources,People,Overview,ParentId,Genres,ProviderIds&userId=${me.User.Id}`, T)).Items
for (const i of items) {
    console.log(`\n${i.Type} "${i.Name}" ${i.MediaType} ${(i.RunTimeTicks / 6e8).toFixed(1)} min  ${i.Path}`)
    console.log('  chapters:', i.Chapters?.length, JSON.stringify(i.Chapters?.slice(0, 3)))
    console.log('  artists:', i.Artists, i.AlbumArtists?.map(a => a.Name), 'album:', i.Album, 'people:', i.People?.map(p => `${p.Name}/${p.Type}`), 'image:', i.ImageTags, 'parent:', i.ParentId, 'index', i.IndexNumber, i.ParentIndexNumber)
    console.log('  source:', i.MediaSources?.map(m => [m.Container, m.Bitrate, m.MediaStreams?.map(s => `${s.Type}:${s.Codec}`).join(',')].join(' ')), 'overview', (i.Overview ?? '').slice(0, 80))
}
