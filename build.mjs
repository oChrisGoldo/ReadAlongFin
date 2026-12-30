// Builds dist/gold-readalong.js (one self-contained IIFE, no runtime requests for code).
// foliate-js is vendored unmodified; formats we do not ship (PDF, MOBI, FB2, CBZ, TTS,
// search) are replaced by stubs so the bundle stays small.
import { build } from 'esbuild'
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const foliate = join(root, 'vendor/foliate-js')

const stubUnshippedFoliateModules = {
    name: 'stub-foliate',
    setup(b) {
        b.onResolve({ filter: /^\.\/.*\.js$/ }, args => {
            if (!args.importer.startsWith(foliate)) return
            const target = resolve(dirname(args.importer), args.path)
            if (existsSync(target)) return
            return { path: args.path, namespace: 'foliate-stub' }
        })
        b.onLoad({ filter: /.*/, namespace: 'foliate-stub' }, args => ({
            contents: `throw new Error('ReadAlongFin: ${args.path} is not included in this build')`,
            loader: 'js',
        }))
    },
}

// Jellyfin Web loads the webcomponents.js 0.7 (Custom Elements v0) polyfill, which
// replaces document.createElement with a version that does NOT upgrade v1 custom
// elements. foliate-js creates <foliate-view>/<foliate-paginator> that way, so at build
// time (vendor files stay untouched) its calls are routed to the native implementation.
const nativeCreateElementInFoliate = {
    name: 'native-create-element',
    setup(b) {
        b.onLoad({ filter: /vendor[\\/]foliate-js[\\/].*\.js$/ }, async args => {
            const src = readFileSync(args.path, 'utf8')
            if (!src.includes('document.createElement(')) return
            return {
                contents: 'const __graNativeCreateElement = (...a) => Document.prototype.createElement.apply(document, a);\n'
                    + src.replace(/\bdocument\.createElement\(/g, '__graNativeCreateElement('),
                loader: 'js',
            }
        })
    },
}

mkdirSync(join(root, 'dist'), { recursive: true })
const result = await build({
    entryPoints: [join(root, 'src/index.js')],
    bundle: true,
    format: 'iife',
    target: ['chrome105', 'safari16', 'firefox115', 'edge105'],
    minify: process.argv.includes('--minify') || !process.argv.includes('--dev'),
    sourcemap: process.argv.includes('--dev') ? 'inline' : false,
    legalComments: 'eof',
    outfile: join(root, 'dist/gold-readalong.js'),
    plugins: [stubUnshippedFoliateModules, nativeCreateElementInFoliate],
    metafile: true,
    logLevel: 'info',
    banner: { js: `/* ReadAlongFin ${JSON.parse(readFileSync(join(root, 'package.json'))).version} — GPL-3.0. Bundles foliate-js (MIT) and zip.js (BSD-3-Clause). */` },
})
// the small player stub that is inlined into index.html
await build({
    entryPoints: [join(root, 'src/player-entry.js')],
    bundle: true, format: 'iife', target: ['chrome105', 'safari16', 'firefox115', 'edge105'],
    minify: !process.argv.includes('--dev'), legalComments: 'none',
    outfile: join(root, 'dist/gold-readalong-player.js'), logLevel: 'warning',
})
const out = readFileSync(join(root, 'dist/gold-readalong.js'))
const sha = createHash('sha256').update(out).digest('hex')
writeFileSync(join(root, 'dist/gold-readalong.js.sha256'), `${sha}  gold-readalong.js\n`)
console.log(`dist/gold-readalong.js ${(out.length / 1024).toFixed(1)} KiB sha256=${sha.slice(0, 16)}…`)
console.log(`dist/gold-readalong-player.js ${(readFileSync(join(root, 'dist/gold-readalong-player.js')).length / 1024).toFixed(1)} KiB`)
const inputs = Object.entries(result.metafile.inputs).map(([k, v]) => [k, v.bytes]).sort((a, b) => b[1] - a[1]).slice(0, 8)
for (const [k, v] of inputs) console.log(`  ${(v / 1024).toFixed(1).padStart(7)} KiB  ${k}`)
