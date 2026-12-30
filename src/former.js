// Until 0.10 the reader had another name, and so had what it keeps in a browser: how the page looks, places, notes that
// were not sent yet. A later version gives them the new name, once. No released version ever used the old one, so this
// can go after 1.0, together with FormerName in plugin/Saved.cs.
const WAS = 'gold-readalong:', IS = 'readalongfin:'

export function takeOver(s) {
    for (const k of Object.keys(s).filter(k => k.startsWith(WAS))) {
        const to = IS + k.slice(WAS.length), v = s.getItem(k)
        s.removeItem(k) // first: the storage may be full
        if (s.getItem(to) !== null) continue // never over something newer
        try { s.setItem(to, v) } catch (e) { s.setItem(k, v); throw e }
    }
}
try { takeOver(globalThis.localStorage) } catch { /* a browser that keeps nothing */ }
