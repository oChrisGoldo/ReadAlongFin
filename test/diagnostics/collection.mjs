// What the listening screen would make of a whole folder of audiobooks. Only reads (ffprobe).
//   node test/diagnostics/collection.mjs <folder with audiobooks>
import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { chaptersOf, makeFiles } from '../../src/audiobook.js'
import { buildTimeline } from '../../src/timeline.js'
import { planCuts } from '../../src/parts.js'
const FF = 'C:/Program Files/Jellyfin/Server/ffprobe.exe', files = []
const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(m4b|m4a|mp3)$/i.test(e.name)) files.push(p) } }
walk(process.argv[2])
const probe = f => new Promise((ok, no) => execFile(FF, ['-v', 'error', '-show_chapters', '-show_entries', 'format=duration', '-of', 'json', f], { maxBuffer: 64e6 }, (e, out) => e ? no(e) : ok(JSON.parse(out))))
const parseXML = s => new DOMParser().parseFromString(s, 'application/xml'), rows = [], errors = []
async function look(f) {
    const j = await probe(f), item = { Id: 'x', Name: basename(f), RunTimeTicks: Math.round(j.format.duration * 1e7), Chapters: j.chapters.map(c => ({ Name: c.tags?.title ?? '', StartPositionTicks: Math.round(c.start_time * 1e7) })) }
    const ch = chaptersOf(item), { files: made } = makeFiles(item, basename(f))
    const t = await buildTimeline({ sections: ch.map((_, i) => ({ id: `c${i}.xhtml`, mediaOverlay: { href: `c${i}.smil` } })), loadText: async p => made.get(p), parseXML })
    const gaps = t.entries.filter((e, i) => i && Math.abs(e.begin - t.entries[i - 1].end) > 0.002).length
    if (t.warnings.length || gaps || Math.abs(t.duration - j.format.duration) > 0.05 || t.tracks.length !== 1 || t.tracks[0].path !== basename(f)) errors.push([basename(f), t.warnings.slice(0, 2), gaps, t.duration, j.format.duration])
    const cuts = planCuts(t, 0), starts = new Set(ch.map(c => c.begin.toFixed(2)))
    rows.push({ f: basename(f), hours: j.format.duration / 3600, had: j.chapters.length, n: ch.length, names: ch.slice(0, 4).map(c => c.title), longest: Math.max(...ch.map(c => c.end - c.begin)) / 60, cuts: cuts.length, inside: cuts.filter(c => !starts.has(c.toFixed(2))).length })
}
for (let i = 0; i < files.length; i += 6) await Promise.all(files.slice(i, i + 6).map(f => look(f).catch(e => errors.push([basename(f), String(e).slice(0, 200)]))))
const sum = f => rows.reduce((a, r) => a + f(r), 0)
console.log(`${files.length} files, ${sum(r => r.hours).toFixed(0)} hours; problems: ${errors.length}`); for (const e of errors) console.log('  ', JSON.stringify(e))
console.log(`no chapters in the file: ${rows.filter(r => r.had < 2).length}; numbers only: ${rows.filter(r => r.had > 1 && r.names[0] === 'Part 1' && r.names[1] === 'Part 2').length}; more than 150 chapters: ${rows.filter(r => r.n > 150).length} (most: ${Math.max(...rows.map(r => r.n))})`)
console.log(`cut inside a chapter: ${sum(r => r.inside)} places in ${rows.filter(r => r.inside).length} files; longest chapter ${Math.max(...rows.map(r => r.longest)).toFixed(0)} min`)
for (const r of rows.filter((_, i) => i % 40 === 0)) console.log(`  ${r.hours.toFixed(1)} h, ${r.had} -> ${r.n}: ${r.f.slice(0, 50)}: ${r.names.join(' | ').slice(0, 90)}`)
