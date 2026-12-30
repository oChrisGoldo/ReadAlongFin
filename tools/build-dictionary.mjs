// Packs WordNet 3.1 (Princeton University, free to use and pass on with its notice) for plugin/Dictionary.cs.
//   node tools/build-dictionary.mjs      writes plugin/dictionary.bin and plugin/dictionary.NOTICE.txt
// Source: Princeton's files as they are, from the npm packages wordnet-db (words) and wndb-with-exceptions (irregular forms).
// Install both with --ignore-scripts: the second one's unpacking step is outdated and not needed.
// WordNet has no small words such as "of"; those are in tools/small-words.txt.
// The two word lists are only needed for this, so they are not among the packages of the project:
//   npm install --no-save --ignore-scripts wordnet-db@3.1.14 wndb-with-exceptions@3.0.2
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url)), out = join(here, '..', 'plugin')
const dict = join(from('wordnet-db'), 'dict'), exceptions = join(from('wndb-with-exceptions'), 'data')
function from(name) { return dirname(createRequire(import.meta.url).resolve(`${name}/package.json`)) }
const KINDS = { noun: 'noun', verb: 'verb', adj: 'adjective', adv: 'adverb' }, MOST = 6
const words = new Map(), irregular = new Map()
let notice = ''
for (const [file, kind] of Object.entries(KINDS)) {
    const data = readFileSync(join(dict, `data.${file}`)) // offsets in the index count bytes
    notice ||= data.toString('latin1').split('\n').filter(l => l.startsWith('  ')).map(l => l.replace(/^ {2}\d+ /, '').trimEnd()).join('\n')
    const glossAt = offset => { const line = data.toString('utf8', offset, data.indexOf(10, offset)); return line.slice(line.indexOf(' | ') + 3).trim() }
    for (const line of readFileSync(join(dict, `index.${file}`), 'utf8').split('\n')) {
        if (!line || line.startsWith('  ')) continue
        const p = line.trim().split(' '), pointers = +p[3], common = +p[5 + pointers], offsets = p.slice(6 + pointers)
        // "a definition; another remark; "an example""  ->  the definition, with its first example
        const meanings = offsets.slice(0, MOST).map(o => glossAt(+o)).map(g => {
            const parts = g.split(/;\s*(?=")/), example = parts[1]?.replace(/^"|"[^"]*$/g, '')
            return parts[0].trim() + (example && example.length < 110 ? ` (â€œ${example}â€)` : '')
        })
        words.get(p[0])?.push([kind, meanings, common]) ?? words.set(p[0], [[kind, meanings, common]])
    }
    for (const line of readFileSync(join(exceptions, `${file}.exc`), 'utf8').split('\n')) {
        const [form, ...bases] = line.trim().split(' ')
        if (form && bases.length) irregular.set(form, [...new Set([...irregular.get(form) ?? [], ...bases])])
    }
}
// ---------- the small words: what they mean in a sentence comes before the chemical signs and units that share their letters
const small = new Map()
for (const line of readFileSync(join(here, 'small-words.txt'), 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue
    const [names, kind, ...meanings] = line.split('|').map(s => s.trim())
    if (!kind || !meanings.length || meanings.some(m => !m)) throw new Error(`small-words.txt: ${line}`)
    for (const w of names.split(',').map(s => s.trim())) small.get(w)?.push([kind, meanings]) ?? small.set(w, [[kind, meanings]])
}
const SHORT = { "n't": ' not', "'m": ' am', "'re": ' are', "'ve": ' have', "'ll": ' will', "'d": ' would; had' }
const say = (w, long) => { if (!small.has(w)) small.set(w, [['short form', [long]]]) }
for (const w of ['is', 'are', 'was', 'were', 'have', 'has', 'had', 'do', 'does', 'did', 'would', 'could', 'should', 'must', 'might', 'need', 'dare', 'ought']) say(`${w}n't`, `${w} not`)
for (const [w, long] of [["can't", 'cannot; can not'], ["won't", 'will not'], ["shan't", 'shall not'], ["i'm", 'I am'], ["let's", 'let us'], ['cannot', 'can not']]) say(w, long)
for (const w of ['i', 'you', 'he', 'she', 'it', 'we', 'they', 'that', 'there', 'who', 'what', 'this', 'these', 'those', 'how', 'where'])
    for (const [end, long] of Object.entries(SHORT)) if (end !== "n't" && end !== "'m") say(w + end, `${w === 'i' ? 'I' : w}${long.replace('; had', `; ${w === 'i' ? 'I' : w} had`)}`)
for (const w of ['it', 'he', 'she', 'that', 'there', 'here', 'who', 'what', 'where', 'when', 'how', 'why', 'one', 'everybody', 'everyone', 'somebody', 'someone', 'something', 'nobody', 'nothing', 'everything']) say(`${w}'s`, `${w} is; ${w} has`)
for (const w of ['would', 'could', 'should', 'might', 'must']) say(`${w}'ve`, `${w} have`)
for (const [w, senses] of small) {
    // the same kind twice would be the same meaning in other words
    const known = (words.get(w) ?? []).filter(([kind]) => !senses.some(s => s[0] === kind || s[0] === 'auxiliary verb' && kind === 'verb' && ['will', 'can', 'may', 'must', 'would', 'should', 'shall', 'could', 'might'].includes(w)))
    words.set(w, [...senses.map(([kind, meanings]) => [kind, meanings, 1e9]), ...known])
}

const blockOf = w => [...w.padEnd(2, '_').slice(0, 2)].map(c => /[a-z]/.test(c) ? c : '_').join('') // the same rule as in Dictionary.cs
const blocks = new Map([['!', [...irregular].map(([f, b]) => JSON.stringify([f, b]))]])
for (const [w, senses] of [...words].sort((a, b) => a[0] < b[0] ? -1 : 1)) {
    senses.sort((a, b) => b[2] - a[2]) // what the word means most often comes first
    const k = blockOf(w)
    blocks.get(k)?.push(JSON.stringify([w, senses.map(s => s.slice(0, 2))])) ?? blocks.set(k, [JSON.stringify([w, senses.map(s => s.slice(0, 2))])])
}
const index = {}, bodies = []
let at = 0
for (const [k, lines] of blocks) { const b = deflateRawSync(Buffer.from(lines.join('\n')), { level: 9 }); index[k] = [at, b.length]; at += b.length; bodies.push(b) }
const head = Buffer.from(JSON.stringify(index)), size = Buffer.alloc(4)
size.writeInt32LE(head.length)
writeFileSync(join(out, 'dictionary.bin'), Buffer.concat([size, head, ...bodies]))
writeFileSync(join(out, 'dictionary.NOTICE.txt'), notice)
console.log(`${words.size} words (${small.size} small ones),  ${irregular.size} irregular forms, ${blocks.size} blocks, ${((4 + head.length + at) / 1e6).toFixed(1)} MB`)
