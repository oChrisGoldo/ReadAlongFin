// Packs the plugin the way Jellyfin installs it, and writes it into manifest.json, the file that people add in Jellyfin
// under Dashboard > Plugins > Repositories. Build first (tools/build-plugin.ps1).
//   node tools/release.mjs                      dist/release/readalongfin_<version>.zip, and its entry in manifest.json
//   node tools/release.mjs --try <address>      the same for a try-out: everything goes to dist/try, for a web server of your own
// Publishing is a step of its own: gh release create v<version> dist/release/readalongfin_<version>.zip
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter, configure } from '@zip.js/zip.js'
configure({ useWebWorkers: false })

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), i = process.argv.indexOf('--try'), own = i > 0 ? process.argv[i + 1].replace(/\/$/, '') : null
const REPO = 'oChrisGoldo/ReadAlongFin', meta = JSON.parse(readFileSync(join(root, 'plugin/meta.json'), 'utf8')), v = meta.version, tag = `v${v.replace(/\.0$/, '')}`
const out = join(root, own ? 'dist/try' : 'dist/release'), name = `readalongfin_${v}.zip`, dll = join(root, 'dist/plugin/ReadAlongFin.dll')
for (const [f, what] of [['package.json', JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version], ['src/index.js', /VERSION = '([\d.]+)'/.exec(readFileSync(join(root, 'src/index.js'), 'utf8'))?.[1]], ['plugin/ReadAlongFin.csproj', /<Version>([\d.]+)</.exec(readFileSync(join(root, 'plugin/ReadAlongFin.csproj'), 'utf8'))?.[1].replace(/\.0$/, '')]])
    if (what !== tag.slice(1)) throw new Error(`${f} says ${what}, plugin/meta.json says ${tag.slice(1)}`)
if (!existsSync(dll)) throw new Error('build the plugin first')
mkdirSync(out, { recursive: true })

const zip = new ZipWriter(new Uint8ArrayWriter(), { extendedTimestamp: false, lastModDate: new Date(meta.timestamp) })
for (const [as, file] of [['ReadAlongFin.dll', dll], ['LICENSE.txt', join(root, 'LICENSE')], ...['reader', 'dictionary', 'fonts'].map(n => [`${n}.NOTICE.txt`, join(root, `plugin/${n}.NOTICE.txt`)])]) await zip.add(as, new Uint8ArrayReader(readFileSync(file)))
const bytes = await zip.close()
writeFileSync(join(out, name), bytes)

const file = own ? join(out, 'manifest.json') : join(root, 'manifest.json'), raw = `https://raw.githubusercontent.com/${REPO}/main`
const before = !own && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))[0].versions : []
const entry = { version: v, changelog: meta.changelog, targetAbi: meta.targetAbi, sourceUrl: own ? `${own}/${name}` : `https://github.com/${REPO}/releases/download/${tag}/${name}`, checksum: createHash('md5').update(bytes).digest('hex'), timestamp: meta.timestamp.replace(/\.\d+Z$/, 'Z') }
writeFileSync(file, JSON.stringify([{ guid: meta.guid, name: meta.name, description: meta.description, overview: meta.overview, owner: meta.owner, category: meta.category, imageUrl: own ? `${own}/logo.png` : `${raw}/docs/images/logo.png`, versions: [entry, ...before.filter(b => b.version !== v)] }], null, 2) + '\n')
const logo = join(root, 'docs/images/logo.png')
if (own && existsSync(logo)) copyFileSync(logo, join(out, 'logo.png'))
console.log(`${join(out, name)}  ${(bytes.length / 1e6).toFixed(1)} MB  md5 ${entry.checksum}\n${file}`)
