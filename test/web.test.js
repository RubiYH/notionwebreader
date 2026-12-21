import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { htmlToArticle, fetchWebPage } from '../src/web.js'

test('cancelling a redirected web fetch closes a pending HTTP body', { timeout: 5000 }, async (t) => {
  const streaming = Promise.withResolvers()
  const server = createServer((req, res) => {
    if (req.url === '/') return res.writeHead(302, { location: '/body' }).end()
    res.writeHead(200, { 'content-type': 'text/html' })
    res.write('<article>')
    streaming.resolve({ closed: once(res, 'close') })
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const ctrl = new AbortController()
  const pending = fetchWebPage(`http://127.0.0.1:${server.address().port}/`, () => true, ctrl.signal)
  const { closed } = await streaming.promise
  ctrl.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await closed
})

const README_PAGE = `<!doctype html><html><head><title>GitHub - a/b</title></head><body>
<header><nav><a href="/">Home</a> <a href="/pricing">Pricing</a></nav></header>
<main>
  <div class="file-list">src/ package.json</div>
  <article class="markdown-body">
    <h1>SixthSense Frontend</h1>
    <h2>기술 스택</h2>
    <ul><li>Framework : Next.js 15</li><li>Language : TypeScript</li></ul>
    <p>폴더 구조는 아래와 같아요.</p>
    <pre><code>src/
├── app/</code></pre>
  </article>
</main>
<footer>© GitHub</footer><script>var x = 1</script>
</body></html>`

test('uses <article> when present: README prose is kept, page chrome is not', () => {
  const { title, text } = htmlToArticle(README_PAGE, 'https://github.com/a/b')
  assert.equal(title, 'GitHub - a/b')
  assert.match(text, /^# SixthSense Frontend$/m)
  assert.match(text, /^## 기술 스택$/m)
  assert.match(text, /^- Framework : Next\.js 15$/m)
  assert.match(text, /폴더 구조는 아래와 같아요\./)
  assert.match(text, /```\nsrc\/\n├── app\/\n```/)
  assert.doesNotMatch(text, /Pricing|© GitHub|var x|file-list|package\.json/)
})

test('without <article>, falls back to the page text', () => {
  const html = '<html><head><title>T</title></head><body><div><p>첫 문단입니다.</p><p>둘째 문단입니다.</p></div></body></html>'
  const { title, text } = htmlToArticle(html, 'https://example.com/')
  assert.equal(title, 'T')
  assert.match(text, /첫 문단입니다\.\n+둘째 문단입니다\./)
})

test('a very busy page (many tiny elements, no <article>) skips Readability and stays fast', () => {
  const unit = '<div><span>ab</span><a href="/x">c</a></div>'
  const html = `<html><head><title>busy</title></head><body>${unit.repeat(5000)}<p>끝 문단</p></body></html>` // ~15K elements
  const t = Date.now()
  const { title, text } = htmlToArticle(html, 'https://github.com/x')
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t}ms`)
  assert.equal(title, 'busy')
  assert.match(text, /끝 문단/)
})

test('fetchWebPage: a redirect to a non-allowed address is not followed', async () => {
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (u) => {
    calls.push(u)
    return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } })
  }
  try {
    const r = await fetchWebPage('https://github.com/a', (u) => u.startsWith('https://github.com/'))
    assert.equal(r.ok, false)
    assert.match(r.reason, /허용 목록 밖 주소로 이동함/)
    assert.deepEqual(calls, ['https://github.com/a'])
  } finally {
    globalThis.fetch = realFetch
  }
})

test('fetchWebPage: a page with no text (JavaScript-only shell like Figma) is "내용 없음"', async () => {
  const realFetch = globalThis.fetch
  try {
    const shell = '<html><head><title>Figma</title><script>boot()</script></head><body><div id="root"></div></body></html>'
    globalThis.fetch = async () => new Response(shell, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    assert.deepEqual(await fetchWebPage('https://www.figma.com/design/x', () => true), { ok: false, reason: '내용 없음' })
  } finally {
    globalThis.fetch = realFetch
  }
})

test('fetchWebPage: HTTP errors and non-text types are reported, not thrown', async () => {
  const realFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('blocked', { status: 403 })
    assert.deepEqual(await fetchWebPage('https://www.figma.com/x', () => true), { ok: false, reason: 'HTTP 403' })
    globalThis.fetch = async () => new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } })
    assert.deepEqual(await fetchWebPage('https://github.com/x.pdf', () => true), { ok: false, reason: '지원하지 않는 형식 (application/pdf)' })
  } finally {
    globalThis.fetch = realFetch
  }
})
