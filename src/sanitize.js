// Publication content runs inside iframes on the Jellyfin origin, where the user's
// access token lives. EPUB scripts are therefore never allowed to run, and nothing in a
// book may make the browser contact another host. Applied to every (X)HTML and SVG
// document before it is rendered (defence in depth on top of the injected CSP).

const XHTML_NS = 'http://www.w3.org/1999/xhtml'
const XLINK_NS = 'http://www.w3.org/1999/xlink'

const DROP_ELEMENTS = new Set([
    'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    'base', 'portal', 'noscript', 'template',
])
const URL_ATTRS = new Set(['href', 'src', 'srcset', 'poster', 'action', 'formaction',
    'data', 'background', 'cite', 'longdesc', 'usemap', 'manifest', 'ping', 'xlink:href'])

// blob:/data: are how foliate-js wires internal resources; relative paths are resolved later.
const DATA_URL_OK = /^\s*data:(image\/(png|jpe?g|gif|webp|avif|svg\+xml)|font\/|application\/(font|x-font|vnd\.ms-opentype))/i

export const CONTENT_CSP = [
    "default-src 'none'",
    "img-src blob: data:",
    "media-src blob:",
    "font-src blob: data:",
    "style-src blob: 'unsafe-inline'",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
].join('; ')

function cleanCss(css) {
    // only relative, blob: and inline image/font data: may be loaded; anything else
    // (remote hosts, file:, chrome:, ...) would leak activity or probe the device
    return css
        .replace(/@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?[^;]*;?/gi, (m, _q, target) => isSafeUrl(target, 'src') ? m : '')
        .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, _q, target) => isSafeUrl(target, 'src') ? m : 'url()')
        .replace(/expression\s*\(/gi, 'x(')
        .replace(/-moz-binding\s*:/gi, 'x-binding:')
}

/** True when the value may stay on a URL attribute (allow-list of schemes). */
export function isSafeUrl(value, attr = 'href') {
    if (value == null) return true
    const v = String(value).trim()
    // external links are fine to *click* (opened in a new tab, without opener),
    // but never fine to *load*
    const link = attr === 'href' || attr === 'xlink:href' || attr === 'cite'
    if (v.startsWith('//')) return link
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(v)?.[1]?.toLowerCase()
    if (!scheme) return true // relative reference inside the publication
    if (scheme === 'blob') return true
    if (scheme === 'data') return !link && DATA_URL_OK.test(v)
    if (scheme === 'http' || scheme === 'https') return link
    if (scheme === 'mailto' || scheme === 'tel') return attr === 'href'
    return false // javascript:, vbscript:, file:, chrome:, C:/ paths, anything unknown
}

/**
 * Sanitize a parsed (X)HTML or SVG document in place.
 * @returns {{removed:number}} count of removed nodes/attributes, for diagnostics
 */
export function sanitizeDocument(doc, { injectCsp = true } = {}) {
    let removed = 0
    // querySelectorAll where available (browsers, linkedom); getElementsByTagName for xmldom
    const all = Array.from(doc.querySelectorAll ? doc.querySelectorAll('*') : doc.getElementsByTagName('*'))
    for (const el of all) {
        if (!el.parentNode) continue // already detached with an ancestor
        const name = (el.localName || el.nodeName).toLowerCase()
        if (DROP_ELEMENTS.has(name) || (name === 'meta' && /refresh/i.test(el.getAttribute('http-equiv') || ''))
            || (name === 'link' && /^(import|prefetch|preconnect|dns-prefetch|prerender|preload)$/i.test(el.getAttribute('rel') || ''))) {
            el.parentNode.removeChild(el)
            removed++
            continue
        }
        for (const attr of Array.from(el.attributes)) {
            const an = attr.name.toLowerCase()
            if (an.startsWith('on')) { el.removeAttribute(attr.name); removed++; continue }
            if (an === 'style') {
                const cleaned = cleanCss(attr.value)
                if (cleaned !== attr.value) el.setAttribute(attr.name, cleaned)
                continue
            }
            if (URL_ATTRS.has(an) || attr.namespaceURI === XLINK_NS) {
                if (an === 'srcset') {
                    const ok = attr.value.split(',').every(part => isSafeUrl(part.trim().split(/\s+/)[0], 'src'))
                    if (!ok) { el.removeAttribute(attr.name); removed++ }
                    continue
                }
                const kind = an === 'xlink:href' || attr.namespaceURI === XLINK_NS
                    ? (name === 'a' ? 'xlink:href' : 'src') : (name === 'a' || name === 'area' ? an : (an === 'href' && name !== 'link' ? 'href' : 'src'))
                if (!isSafeUrl(attr.value, kind)) { el.removeAttribute(attr.name); removed++ }
            }
        }
        if (name === 'style' && el.textContent) {
            const cleaned = cleanCss(el.textContent)
            if (cleaned !== el.textContent) el.textContent = cleaned
        }
        // SVG animation can set href to javascript: at runtime
        if ((name === 'set' || name === 'animate') && /href/i.test(el.getAttribute('attributeName') || '')) {
            el.parentNode.removeChild(el); removed++
        }
    }
    if (injectCsp) {
        const root = doc.documentElement
        const isHtml = root && (root.namespaceURI === XHTML_NS || root.localName === 'html')
        if (isHtml) {
            let head = Array.from(doc.getElementsByTagName('head'))[0]
            if (!head) {
                head = doc.createElementNS(XHTML_NS, 'head')
                root.insertBefore(head, root.firstChild)
            }
            const meta = doc.createElementNS(XHTML_NS, 'meta')
            meta.setAttribute('http-equiv', 'Content-Security-Policy')
            meta.setAttribute('content', CONTENT_CSP)
            head.insertBefore(meta, head.firstChild)
        }
    }
    return { removed }
}

/** Sanitize serialized markup; type is the manifest media type. */
export function sanitizeMarkup(str, type, { DOMParser, XMLSerializer }) {
    const mime = /svg/.test(type) ? 'image/svg+xml' : /xhtml|xml/.test(type) ? 'application/xhtml+xml' : 'text/html'
    let doc = null
    try { doc = new DOMParser().parseFromString(str, mime) } catch { doc = null }
    if (mime !== 'text/html' && (!doc || doc.getElementsByTagName('parsererror').length)) {
        // Malformed XHTML: fall back to the forgiving HTML parser rather than refusing the chapter.
        const htmlDoc = new DOMParser().parseFromString(str, 'text/html')
        sanitizeDocument(htmlDoc)
        return { markup: '<!DOCTYPE html>' + htmlDoc.documentElement.outerHTML, type: 'text/html' }
    }
    sanitizeDocument(doc)
    const markup = mime === 'text/html'
        ? '<!DOCTYPE html>' + doc.documentElement.outerHTML
        : new XMLSerializer().serializeToString(doc)
    return { markup, type: mime === 'text/html' ? 'text/html' : type }
}

export const sanitizeCss = cleanCss
