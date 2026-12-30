// Who is who: the people of a book, found by a language model that runs on this PC. It reads one chapter after the
// other, like a reader, and notes who is in it and what one learns about them there. So the notes of a chapter hold
// nothing from later ones, and the reader (src/who.js) shows only those of chapters that have been read.
//
//   META-INF/who.json
//   { "v": 1, "model": "...", "chapters": ["<path>", ...],
//     "people": [{ "name": "...", "also": [[<number of the chapter in that list>, "another name"], ...], "notes": [[<number>, "..."], ...] }] }
//
// The model may be wrong. What it says is checked where that is possible: a name has to stand in the chapter.

import { spawn } from 'node:child_process'
import { stands } from '../src/who.js'

const RULES = `You are making a list of characters for readers of a novel. You get one chapter. Say who appears in it or is talked about, and what the chapter tells about each of them.

Rules:
- Only what this chapter says. Never use what you may know about the book, its series or its author, and never guess what will happen.
- Only people, animals and beings that act or talk like people. No places, no groups, no things, no titles of books.
- "name": the fullest name the chapter gives. Somebody without a name is left out. The person telling the story in the first person gets a name only when somebody says it.
- "also": other names, nicknames or titles used for the same person in this chapter. No pronouns, no descriptions like "the old man".
- "known": if this person is on the list of people you already know, the name exactly as on that list. Otherwise "".
- "note": one plain sentence, at most 25 words, with the most useful thing this chapter tells about who they are or what they do. Begin with a word like "A", "The", "Works", "Carries". Do not begin with the name.
- At most 12 people, the most important first. Leave out people who are only mentioned in passing.`

const SHAPE = { type: 'object', required: ['people'], properties: { people: { type: 'array', maxItems: 14, items: { type: 'object', required: ['name', 'also', 'known', 'note'], properties: { name: { type: 'string' }, also: { type: 'array', items: { type: 'string' }, maxItems: 5 }, known: { type: 'string' }, note: { type: 'string' } } } } } }

/**
 * @param {{url:string, model:string, via?:string}} ai  an Ollama server; `via`: a Docker container that can reach it, when this PC cannot
 */
export function askModel(ai) {
    const post = async (path, body) => {
        const text = JSON.stringify(body)
        if (!ai.via) { const r = await fetch(`${ai.url}${path}`, { method: 'POST', body: text, signal: AbortSignal.timeout(15 * 60000) }); if (!r.ok) throw new Error(`the language model answered ${r.status}`); return r.json() }
        return new Promise((ok, no) => {
            const code = 'import sys,urllib.request as u\nsys.stdout.buffer.write(u.urlopen(u.Request(sys.argv[1],sys.stdin.buffer.read(),{"Content-Type":"application/json"}),timeout=900).read())'
            const p = spawn('docker', ['exec', '-i', ai.via, 'python3', '-c', code, `${ai.url}${path}`], { windowsHide: true })
            let out = '', err = ''
            p.stdout.setEncoding('utf8').on('data', d => out += d); p.stderr.setEncoding('utf8').on('data', d => err = (err + d).slice(-500))
            p.on('error', no); p.stdin.on('error', () => { }).end(text)
            p.on('exit', c => { try { c ? no(new Error(`the language model did not answer: ${err.trim().split('\n').at(-1)}`)) : ok(JSON.parse(out)) } catch (e) { no(e) } })
        })
    }
    return {
        async chapter(text, known) {
            const list = known.length ? `People you already know from earlier chapters:\n${known.map(k => `- ${k}`).join('\n')}` : 'You do not know anybody yet.'
            const r = await post('/api/chat', {
                model: ai.model, stream: false, think: false, format: SHAPE, keep_alive: '3m', options: { temperature: 0.1, num_ctx: 16384, num_predict: 2500, repeat_penalty: 1.05 },
                messages: [{ role: 'system', content: RULES }, { role: 'user', content: `${list}\n\nThe chapter:\n"""\n${text}\n"""` }],
            })
            return { people: JSON.parse(r.message.content).people ?? [], seconds: (r.total_duration ?? 0) / 1e9, tokens: [r.prompt_eval_count, r.eval_count] }
        },
        done: () => post('/api/generate', { model: ai.model, keep_alive: 0 }).catch(() => { }),
    }
}

const flat = s => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim()
const TITLES = /^(?:mr|mrs|ms|miss|dr|doctor|prof|professor|sir|lady|lord|king|queen|prince|princess|captain|major|general|colonel|sergeant|the)\.?\s+/i
const NOBODY = /^(?:i|me|he|she|they|you|we|it|him|her|them|unknown|narrator|the narrator|none|n\/a|someone|somebody|everyone|man|woman|boy|girl|mother|father|mom|dad|guard|crawler|protagonist)$/i

/** Puts what one chapter told into the list. Returns how many were new. */
export function addChapter(people, found, chapter, text) {
    let fresh = 0
    for (const f of found) {
        const name = f.name?.replace(/\s+/g, ' ').trim() ?? '', note = f.note?.replace(/\s+/g, ' ').trim() ?? ''
        if (!name || NOBODY.test(name) || name.length > 60 || /^(?:the|a|an|one|another|some)\s+\p{Ll}/iu.test(name) && !/\s\p{Lu}/u.test(name) || !/^\p{Lu}|^["“]?\p{Lu}|\s\p{Lu}/u.test(name)) continue
        const names = [name, ...f.also ?? []].map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s.length > 1 && s.length < 60 && !NOBODY.test(s) && /\p{Lu}/u.test(s))
        const here = names.filter(n => stands(n, text))
        if (!here.length) continue // not in the chapter: the model made it up
        const same = p => namesOf(p).map(flat)
        const all = new Set(here.map(flat))
        const who = people.find(p => f.known && flat(p.name) === flat(f.known) && (namesOf(p).some(n => stands(n, text)) || same(p).some(n => all.has(n)))) ?? people.find(p => same(p).some(n => all.has(n)))
            ?? people.find(p => alike(p, here))
        const p = who ?? { name: here[0], also: [], notes: [] }
        if (!who) { people.push(p); fresh++ }
        for (const n of here) if (!same(p).includes(flat(n)) && p.also.length < 8 && !people.some(o => o !== p && same(o).includes(flat(n)))) p.also.push([chapter, n])
        const clean = note.replace(/^["“]|["”]$/g, '')
        if (clean.length > 8 && clean.length < 260 && !p.notes.some(([, n]) => flat(n) === flat(clean))) p.notes.push([chapter, clean])
        else if (!who) p.notes.push([chapter, ''])
    }
    return fresh
}
export const namesOf = p => [p.name, ...p.also.map(([, n]) => n)]
/** "Mr. Bennet" is not "Mrs. Bennet", but "Mordecai" is "Mordecai the Changeling". */
function alike(p, names) {
    const core = s => flat(s.replace(TITLES, '')), mine = namesOf(p)
    return names.some(n => mine.some(m => {
        if (TITLES.test(n) || TITLES.test(m)) return false
        const a = core(n), b = core(m), [s, l] = a.length < b.length ? [a, b] : [b, a]
        return s.length > 3 && l.startsWith(`${s} `)
    }))
}

/** A chapter that is too long for the model goes in pieces, cut between paragraphs. */
export function pieces(text, most = 38000) {
    if (text.length <= most) return [text]
    const out = []
    for (let rest = text; rest;) {
        if (rest.length <= most) { out.push(rest); break }
        const cut = Math.max(rest.lastIndexOf('\n', most), 0) || most
        out.push(rest.slice(0, cut)); rest = rest.slice(cut).trimStart()
    }
    return out
}
