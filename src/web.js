// Reads an allowlisted (non-Notion) web page and returns its main text.
// Links inside these pages are not followed.
import { JSDOM, VirtualConsole } from 'jsdom'
import { Readability } from '@mozilla/readability'

const TIMEOUT_MS = 15_000
// Parsing 2 MB of HTML takes ~0.5 s and ~250 MB; bigger pages are refused
const MAX_BYTES = 2_000_000
// Readability takes 9 s and 1.2 GB on 1 MB of tiny elements (a real GitHub
// repo page has ~1,800 elements), so very busy pages skip it
const READABILITY_MAX_ELEMENTS = 10_000
const MAX_REDIRECTS = 5
const USER_AGENT = 'notionwebreader/0.1'

class ReadError extends Error {}

async function readBodyLimited(res) {
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel()
      throw new ReadError(`페이지가 너무 큼 (${MAX_BYTES / 1_000_000}MB 초과)`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'UL', 'OL', 'TABLE', 'TR', 'BLOCKQUOTE', 'PRE',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BR', 'HR', 'FIGURE', 'DL', 'DT', 'DD',
])

// Text with line breaks between blocks (Readability's textContent glues them together)
function domToText(root) {
  const out = []
  const walk = (node) => {
    if (node.nodeType === 3) return out.push(node.textContent.replace(/\s+/g, ' '))
    if (node.nodeType !== 1) return
    const tag = node.tagName
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return
    if (tag === 'PRE') return out.push('\n```\n' + node.textContent.replace(/\n+$/, '') + '\n```\n')
    const block = BLOCK_TAGS.has(tag)
    if (block) out.push('\n')
    if (/^H[1-6]$/.test(tag)) out.push('#'.repeat(Number(tag[1])) + ' ')
    if (tag === 'LI') out.push('- ')
    if (tag === 'TD' || tag === 'TH') out.push(' | ')
    for (const c of node.childNodes) walk(c)
    if (block) out.push('\n')
  }
  walk(root)
  return out
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^(- .*)\n\n(?=- )/gm, '$1\n') // no blank line between list items
    .trim()
}

export function htmlToArticle(html, url) {
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() })
  const doc = dom.window.document
  const fallbackTitle = doc.title?.trim()

  // An <article> element is the page's own "this is the main content" marker
  // (GitHub puts the README there). Readability's guess is the fallback: on
  // GitHub it keeps only the code blocks and drops the README text.
  const articles = [...doc.querySelectorAll('article')]
  if (articles.length) {
    const biggest = articles.reduce((a, b) => (b.textContent.length > a.textContent.length ? b : a))
    const text = domToText(biggest)
    if (text) return { title: fallbackTitle || url, text }
  }

  if (doc.getElementsByTagName('*').length <= READABILITY_MAX_ELEMENTS) {
    // Readability edits the document it reads, so give it a copy
    const article = new Readability(doc.cloneNode(true)).parse()
    if (article?.content) {
      const inner = new JSDOM(article.content, { virtualConsole: new VirtualConsole() })
      return { title: article.title?.trim() || fallbackTitle || url, text: domToText(inner.window.document.body) }
    }
  }
  // No main content found (or page too busy): use the whole page body
  return { title: fallbackTitle || url, text: doc.body ? domToText(doc.body) : '' }
}

// isAllowed is checked on every redirect hop, so an allowed URL can't
// bounce the server to an address outside the allowlist.
export async function fetchWebPage(url, isAllowed, signal) {
  let current = url
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      requestSignal.throwIfAborted()
      if (!isAllowed(current)) throw new ReadError('허용 목록 밖 주소로 이동함')
      const res = await fetch(current, {
        redirect: 'manual',
        signal: requestSignal,
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9' },
      })
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel()
        current = new URL(location, current).href
        continue
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new ReadError(`HTTP ${res.status}`)
      }
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim()
      if (!/^(text\/html|application\/xhtml\+xml|text\/plain)$/.test(type)) {
        await res.body?.cancel()
        throw new ReadError(`지원하지 않는 형식 (${type || '알 수 없음'})`)
      }
      const body = await readBodyLimited(res)
      requestSignal.throwIfAborted()
      const { title, text } = type === 'text/plain' ? { title: current, text: body.trim() } : htmlToArticle(body, current)
      // e.g. Figma: an empty shell that only JavaScript fills in
      if (!text.trim()) throw new ReadError('내용 없음')
      return { ok: true, title, body: text, url: current }
    }
    throw new ReadError('리다이렉트가 너무 많음')
  } catch (e) {
    signal?.throwIfAborted()
    if (e instanceof ReadError) return { ok: false, reason: e.message }
    if (e.name === 'TimeoutError') return { ok: false, reason: `응답 없음 (${TIMEOUT_MS / 1000}초)` }
    return { ok: false, reason: '연결 실패' }
  }
}
