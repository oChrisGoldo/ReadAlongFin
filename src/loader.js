// Publication loaders. Each returns the interface foliate-js's EPUB class expects
// ({ loadText, loadBlob, getSize }) plus audioUrl()/release() for narration tracks.
//
// RemoteZipLoader reads the EPUB *in place* over HTTP Range requests, so opening a
// 500 MB readaloud fetches only the zip directory and the chapter being shown — it
// works against Jellyfin's existing authenticated /Items/{id}/Download endpoint.

import {
    configure, ZipReader, BlobReader, HttpReader, TextWriter, BlobWriter, ERR_BAD_FORMAT, ERR_EOCDR_NOT_FOUND,
} from '@zip.js/zip.js'

configure({ useWebWorkers: false })

const AUDIO_TYPES = {
    mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
    ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus', webm: 'audio/webm',
    flac: 'audio/flac', wav: 'audio/wav',
}
export const audioTypeOf = path => AUDIO_TYPES[path.split('.').pop()?.toLowerCase()] ?? 'audio/mpeg'

class ZipLoader {
    #reader
    #map
    #audioUrls = new Map()
    #stream = null
    #ahead = new Map() // chapters fetched before they are needed
    constructor(reader, entries, info = {}) {
        this.#reader = reader
        this.#map = new Map(entries.filter(e => !e.directory).map(e => [e.filename, e]))
        this.info = info
    }
    get paths() { return [...this.#map.keys()] }
    has(path) { return this.#map.has(path) }
    loadText = async path => {
        const e = this.#map.get(path), kept = this.#ahead.get(path)
        if (kept) try { return await kept } catch { /* ask again */ }
        return e ? e.getData(new TextWriter()) : null
    }
    /** Fetch a chapter before the voice gets there: its page can then turn in time, with or without a connection. */
    async prefetch(path) {
        if (!this.#map.has(path)) return false
        if (!this.#ahead.has(path)) this.#ahead.set(path, this.#map.get(path).getData(new TextWriter()))
        for (const old of [...this.#ahead.keys()].slice(0, -5)) this.#ahead.delete(old)
        try { await this.#ahead.get(path); return true } catch { this.#ahead.delete(path); return false }
    }
    /** Was the file on the server replaced since the book was opened? What is still to be read from it would be garbage. */
    changed = async () => false
    loadBlob = async (path, type) => {
        const e = this.#map.get(path)
        return e ? e.getData(new BlobWriter(type)) : null
    }
    getSize = path => this.#map.get(path)?.uncompressedSize ?? 0
    entryInfo(path) {
        const e = this.#map.get(path)
        return e ? { size: e.uncompressedSize, compressed: e.compressedSize, stored: e.compressionMethod === 0 } : null
    }
    /**
     * Tell the loader about a server that can stream narration by HTTP range.
     * @param {{tracks:Record<string,{available:boolean}>, urlFor:(path:string)=>string,
     *          partsFor?:(path:string, cuts:number[])=>Promise<object[]|null>}} s
     */
    attachStreaming(s) { this.#stream = s; this.info.audio = 'stream' }
    /** Where this track can come from: 'stream', 'embedded', or null when it is nowhere. */
    audioSource(path) {
        if (this.#stream?.tracks?.[path]?.available) return 'stream'
        return this.#map.has(path) ? 'embedded' : null
    }
    /**
     * URL for one narration track: a server address the browser reads in pieces, or, without
     * the server plugin (or when streaming just failed), a blob of the whole track.
     */
    async audioUrl(path, { embedded = false } = {}) {
        const from = this.audioSource(path)
        if (from === 'stream' && !(embedded && this.#map.has(path))) return this.#stream.urlFor(path)
        if (this.#audioUrls.has(path)) return this.#audioUrls.get(path)
        const blob = from && await this.loadBlob(path, audioTypeOf(path))
        if (!blob) throw Object.assign(new Error(`Narration audio is missing: ${path}`), { missing: true })
        const url = URL.createObjectURL(blob)
        this.#audioUrls.set(path, url)
        return url
    }
    /** A streamed track in parts with a small index each; null when it can only be had whole. */
    async audioParts(path, cuts) {
        return this.audioSource(path) === 'stream' && this.#stream.partsFor ? this.#stream.partsFor(path, cuts) : null
    }
    releaseAudio(keep = []) {
        for (const [path, url] of this.#audioUrls) if (!keep.includes(path)) {
            URL.revokeObjectURL(url)
            this.#audioUrls.delete(path)
        }
    }
    async close() {
        this.releaseAudio()
        await this.#reader.close?.()
    }
}

/** No reader can open this: it is no use to hand it on to another one. */
export const unreadable = why => Object.assign(new Error(why), { unreadable: true })

export async function openBlob(blob) {
    const reader = new ZipReader(new BlobReader(blob))
    const entries = await reader.getEntries().catch(e => {
        throw [ERR_BAD_FORMAT, ERR_EOCDR_NOT_FOUND].includes(e?.message) ? unreadable('the file is damaged, or it is not an EPUB') : e
    })
    return new ZipLoader(reader, entries, { mode: 'blob', size: blob.size })
}

/**
 * Open a remote EPUB without downloading it, if the server honours Range requests.
 * Falls back to one full download when it does not.
 */
export async function openRemote(url, { headers = {}, onFallback } = {}) {
    try {
        const http = new HttpReader(url, {
            useRangeHeader: true, combineSizeEocd: true, headers: Object.entries(headers),
        })
        const reader = new ZipReader(http)
        const entries = await reader.getEntries()
        const loader = new ZipLoader(reader, entries, { mode: 'range', size: http.size })
        loader.changed = async () => {
            try { return +((await fetch(url, { headers: { ...headers, Range: 'bytes=0-0' }, cache: 'no-store' })).headers.get('content-range')?.split('/')[1] || http.size) !== http.size } catch { return false }
        }
        return loader
    } catch (e) {
        onFallback?.(e)
        const res = await fetch(url, { headers })
        if (!res.ok) throw new Error(`Could not download publication (${res.status})`)
        const loader = await openBlob(await res.blob())
        loader.info.mode = 'download'
        loader.info.fallbackReason = String(e?.message ?? e)
        return loader
    }
}
