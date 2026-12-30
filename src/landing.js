// Jellyfin opens a library of books with its folders. Here it opens with the books: covers, one for each book. The
// folders stay one tap away, and whoever chose another first page in Jellyfin's display settings keeps it.
// Jellyfin's pages take that choice from this device, so it has to be put there, for whoever is signed in.

const MINE = 'gold-readalong:books-first' // what was put there, so that it can be taken away again

/** GoldReadAlongConfig.booksFirst: the ids of the libraries, or false when it is switched off. */
export function openWithBooks(win = globalThis) {
    const libraries = win.GoldReadAlongConfig?.booksFirst
    if (libraries === undefined) return
    const run = () => {
        try {
            const s = win.localStorage, mine = new Set(JSON.parse(s.getItem(MINE) ?? '[]'))
            if (!libraries) {
                for (const k of mine) if (s.getItem(k) === 'books') s.removeItem(k)
                if (mine.size) s.removeItem(MINE)
                return
            }
            const users = new Set([win.ApiClient?.getCurrentUserId?.(), ...(JSON.parse(s.getItem('jellyfin_credentials') ?? '{}').Servers ?? []).map(x => x.UserId)])
            const before = mine.size
            for (const u of users) for (const l of libraries) {
                const key = `${u}-landing-${l}`
                if (u && s.getItem(key) === null) { s.setItem(key, 'books'); mine.add(key) }
            }
            if (mine.size > before) s.setItem(MINE, JSON.stringify([...mine]))
        } catch { /* a browser that keeps nothing: the folders, as before */ }
    }
    run()
    win.addEventListener('hashchange', run) // somebody has signed in
}
