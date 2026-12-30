// The reader's side of the plugin's addresses: bookmarks and notes, the dictionary, the history, the fonts.

/**
 * @param {object} api   Jellyfin's ApiClient
 * @param {string} [root] where the plugin answers; without it notes stay on this device
 * @returns what openReader() takes as `notes`
 */
export function notesOf(api, root, item) {
    const owner = `${api.serverId?.() ?? 'server'}:${api.getCurrentUserId()}`
    if (!root) return { owner, item }
    const ask = async (method, path, { query, body } = {}) => {
        const r = await fetch(api.getUrl(`${root}/${path}`, query), {
            method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000),
            keepalive: method !== 'GET', // the last note still leaves when the page is closed
            headers: { Authorization: `MediaBrowser Token="${api.accessToken()}"`, ...body ? { 'Content-Type': 'application/json' } : {} },
        })
        if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status}`), { status: r.status })
        return r.status === 204 ? null : r.json()
    }
    return {
        owner, item,
        define: async word => (await ask('GET', 'Define', { query: { word } })).found,
        // a download cannot send headers, so the token goes in the address, as in Jellyfin's own downloads
        exportUrl: () => api.getUrl(`${root}/Items/${item}/Marks/Export`, { ApiKey: api.accessToken() }),
        remoteFor: id => ({
            list: async () => (await ask('GET', `Items/${id}/Marks`)).marks,
            put: (mark, body) => ask('PUT', `Items/${id}/Marks/${mark}`, { body }),
            remove: (mark, at) => ask('DELETE', `Items/${id}/Marks/${mark}`, { query: { at } }),
        }),
        history: {
            load: () => ask('GET', 'History'), set: body => ask('PUT', 'History', { body }), clear: () => ask('DELETE', 'History'),
            unfinish: id => ask('DELETE', `History/Finished/${id}`),
            time: (id, body) => ask('PUT', `Items/${id}/Time`, { body }), finish: (id, body) => ask('PUT', `Items/${id}/Finished`, { body }),
        },
        /** The pauses in a narration file: { ready, progress, silences }. */
        silences: track => ask('GET', `Items/${item}/Silences`, { query: { path: track } }),
        /** The book after this one in its series. */
        next: () => ask('GET', `Items/${item}/Next`),
        // the version keeps a font that was replaced from being taken out of the browser's cache
        fontUrl: file => api.getUrl(`${root}/Client/fonts/${file}.woff2`, { v: '1' }),
    }
}
