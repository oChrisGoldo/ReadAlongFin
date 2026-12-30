import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DOMParser as XmlDOMParser, XMLSerializer } from '@xmldom/xmldom'
import { DOMParser as HtmlDOMParser } from 'linkedom'
import { sanitizeMarkup, isSafeUrl, sanitizeCss, CONTENT_CSP } from '../../src/sanitize.js'

// xmldom for XHTML/SVG (what EPUB 3 uses), linkedom for the HTML fallback path.
class DOMParser {
    parseFromString(s, type) {
        return type === 'text/html' ? new HtmlDOMParser().parseFromString(s, type) : new XmlDOMParser().parseFromString(s, type)
    }
}
const env = { DOMParser, XMLSerializer }

const XHTML = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title>
<link rel="stylesheet" href="../Styles/a.css"/><link rel="prefetch" href="https://tracker.example/x"/>
<meta http-equiv="refresh" content="0;url=https://evil.example"/><base href="https://evil.example/"/>
<script>parent.localStorage.clear()</script></head>
<body onload="steal()"><p id="ch1-s0" epub:type="storyteller:sentence-span" onclick="x()">Once <a href="javascript:alert(1)">upon</a> a <a href="https://www.gutenberg.org">time</a>.</p>
<img src="blob:https://jf/abc" alt="ok"/><img src="https://tracker.example/pixel.gif" alt="remote"/>
<img src="data:image/png;base64,AAAA" alt="inline"/><img src="data:text/html,&lt;script&gt;" alt="bad"/>
<iframe src="https://evil.example"></iframe><object data="x.swf"></object>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><text>x</text></a><set attributeName="href" to="javascript:alert(1)"/><image xlink:href="https://tracker.example/i.png"/></svg>
<div style="background:url(https://tracker.example/bg.png)">styled</div>
<style>@import url("https://fonts.example/x.css"); p { color: red }</style>
</body></html>`

test('XHTML: scripts, handlers, dangerous and remote URLs removed; content kept', () => {
    const { markup, type } = sanitizeMarkup(XHTML, 'application/xhtml+xml', env)
    assert.equal(type, 'application/xhtml+xml')
    for (const bad of ['<script', 'onload=', 'onclick=', 'javascript:', 'tracker.example', '<iframe', '<object', 'http-equiv="refresh"', '<base', 'evil.example', 'fonts.example', 'data:text/html', '<set'])
        assert.ok(!markup.includes(bad), `should not contain ${bad}`)
    for (const good of ['id="ch1-s0"', 'epub:type="storyteller:sentence-span"', 'blob:https://jf/abc', 'data:image/png;base64,AAAA', 'href="https://www.gutenberg.org"', 'p { color: red }', '../Styles/a.css'])
        assert.ok(markup.includes(good), `should keep ${good}`)
    assert.ok(markup.includes('Content-Security-Policy'))
    assert.ok(markup.includes("script-src 'none'"))
})

test('malformed XHTML falls back to the HTML parser instead of failing the chapter', () => {
    const { markup, type } = sanitizeMarkup('<html><body><p>unclosed <b>bold<script>x()</script></body></html>', 'application/xhtml+xml', env)
    assert.equal(type, 'text/html')
    assert.ok(markup.includes('unclosed'))
    assert.ok(!markup.includes('<script'))
})

test('URL policy (allow-list)', () => {
    assert.equal(isSafeUrl('file:///public/vhost/g/gutenberg/x.png', 'src'), false)
    assert.equal(isSafeUrl('C:/Users/x.png', 'src'), false)
    assert.equal(isSafeUrl('chrome://settings', 'href'), false)
    assert.equal(isSafeUrl('mailto:a@b.c', 'href'), true)
    assert.equal(isSafeUrl('#note-3', 'href'), true)
    assert.equal(isSafeUrl('javascript:alert(1)'), false)
    assert.equal(isSafeUrl('  JaVaScRiPt:alert(1)'), false)
    assert.equal(isSafeUrl('file:///etc/passwd', 'src'), false)
    assert.equal(isSafeUrl('https://x.example', 'href'), true)
    assert.equal(isSafeUrl('https://x.example', 'src'), false)
    assert.equal(isSafeUrl('//x.example/a.png', 'src'), false)
    assert.equal(isSafeUrl('data:image/svg+xml,<svg/>', 'src'), true)
    assert.equal(isSafeUrl('data:image/png;base64,AA', 'href'), false)
    assert.equal(isSafeUrl('../Images/a.jpg', 'src'), true)
    assert.equal(isSafeUrl('blob:https://jf/1', 'src'), true)
})

test('CSS: file: urls in style attributes (seen in Project Gutenberg EPUBs) neutralised', () => {
    const css = sanitizeCss('background-image: url(file:///public/vhost/g/gutenberg/html/files/30120/30120-h/images/a.png); b: url("blob:https://jf/1"); c: url(data:image/png;base64,AA); d: url( ../Images/a.jpg )')
    assert.ok(!css.includes('file:'))
    assert.ok(css.includes('blob:https://jf/1') && css.includes('data:image/png') && css.includes('../Images/a.jpg'))
})

test('CSS: remote imports and urls neutralised', () => {
    const css = sanitizeCss('@import "https://x.example/a.css"; @import url(//x.example/b.css); a{background:url( "https://x.example/c.png")} b{background:url(img/ok.png)} c{width:expression(alert(1))}')
    assert.ok(!/x\.example/.test(css))
    assert.ok(css.includes('url(img/ok.png)'))
    assert.ok(!/expression\(/.test(css))
})

test('content CSP forbids scripts, frames, network', () => {
    for (const d of ["script-src 'none'", "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "default-src 'none'"]) assert.ok(CONTENT_CSP.includes(d))
})
