// Head-injected stub (built to dist/readalongfin-player.js, ~4 KB, inlined into
// index.html). Registers the media-player plugin with jellyfin-web on every page load,
// but downloads the reader bundle only when a book is opened.
//
// Config, set by the same injected snippet:
//   window.ReadAlongFinConfig = { bundleUrl: '<url of readalongfin.js>' }
import './former.js'
import { createPlayerClass } from './jellyfin.js'
import { showFormats } from './formats.js'
import { openWithBooks } from './landing.js'
import { sortByAuthor } from './authors.js'

let pending = null
function loadApi() {
    if (globalThis.ReadAlongFin?.openReader) return Promise.resolve(globalThis.ReadAlongFin)
    return pending ??= new Promise((resolve, reject) => {
        const s = document.createElement('script')
        s.src = globalThis.ReadAlongFinConfig?.bundleUrl ?? 'readalongfin/readalongfin.js'
        s.async = true
        const fail = why => { clearTimeout(timer); pending = null; s.remove(); reject(new Error(why)) }
        const timer = setTimeout(() => fail('the reader took too long to load'), 20000)
        s.onload = () => {
            if (!globalThis.ReadAlongFin?.openReader) return fail('reader bundle loaded but did not initialise')
            clearTimeout(timer)
            resolve(globalThis.ReadAlongFin)
        }
        s.onerror = () => fail(`could not load ${s.src}`)
        document.head.append(s)
    })
}

// Jellyfin Web learns about our player from config.json. A browser that used this server before the plugin was
// installed holds a copy without it, and reuses that copy for days without asking: the server sends the plain
// file without Cache-Control, and Jellyfin Web's fetchLocal() asks with the request header "Cache-Control:
// no-store", which browsers do not act on. Books then silently open in the stock reader. index.html is always
// fresh, so this stub makes that one request bypass the old copy. (test/e2e/returning-browser.mjs)
const xhrOpen = XMLHttpRequest.prototype.open
const freshConfig = `config.json?_=${Date.now()}` // one address per page load: Jellyfin Web asks several times
XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    return xhrOpen.call(this, method, url === 'config.json' ? freshConfig : url, ...rest)
}

globalThis.ReadAlongFinPlayer = async () => createPlayerClass({ loadApi })
openWithBooks()
if (globalThis.ReadAlongFinConfig?.formats === true) showFormats()
if (globalThis.ReadAlongFinConfig?.byAuthor === true) sortByAuthor()
