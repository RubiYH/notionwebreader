// Reads a published Notion page, optionally following its links breadth-first
// up to MAX_DEPTH, and builds the final text within the token budget.
import { classifyTarget, isNotionUrl, notionPageIdFromUrl, notionUrlForId } from './links.js'
import { PLACEHOLDER_RE } from './notion.js'
import { countTokens, truncateToTokens, TOKENIZER } from './tokens.js'

export const MAX_DEPTH = 2
const SEPARATOR = '\n\n' + '='.repeat(40) + '\n\n'
// Longest annotation; used while reading so the estimate never comes out low
const ESTIMATE_ANNOTATION = ' [↩ 문서 99, 이미 읽음]'

// Only these locally written messages are safe to send to MCP clients.
export class ReaderError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function shortReason(error) {
  if (error?.message?.startsWith('Notion page not found')) return 'Notion page not found'
  if (error?.status === 429) return '노션 요청 한도 초과'
  if (error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError') return '노션 응답 시간 초과'
  return '노션 조회 실패'
}

function linkAddress(link) {
  const t = link.target
  return t.url ?? (t.pageId ? notionUrlForId(t.pageId) : t.media) ?? ''
}

function renderDoc(doc, n, annotate) {
  const head = [`[문서 ${n}] ${doc.title}${doc.web ? ' (웹페이지)' : ''}`, `주소: ${doc.url}`]
  if (doc.from) head.push(`(문서 ${doc.from}에서 링크됨)`)
  const body = doc.body.replace(PLACEHOLDER_RE, (_, i) => annotate(doc.links[Number(i)], n))
  const parts = [head.join('\n'), body]
  if (doc.links.length) {
    const seen = new Set()
    const items = []
    for (const link of doc.links) {
      const addr = linkAddress(link)
      const id = `${link.kind}|${addr}`
      if (seen.has(id)) continue
      seen.add(id)
      const label = link.label && link.label !== addr ? `${link.label} (${addr})` : addr
      items.push(`- [${link.kind}] ${label}${annotate(link, n)}`)
    }
    parts.push('링크·임베드·이미지 목록:\n' + items.join('\n'))
  }
  return parts.join('\n\n')
}

const header = ({ docCount, tokens, maxTokens, recursive, skippedCount, timedOutCount, timeLimitSec }) =>
  [
    `notionwebreader · 문서 ${docCount}개 · 예상 토큰 약 ${tokens} / 한도 ${maxTokens} (${TOKENIZER} 기준)` +
      (recursive ? ` · 재귀 깊이 ${MAX_DEPTH}` : ''),
    skippedCount ? `토큰 한도 때문에 읽지 않은 링크: ${skippedCount}개` : null,
    timedOutCount ? `시간 한도(${timeLimitSec}초) 때문에 읽지 않은 링크: ${timedOutCount}개` : null,
  ]
    .filter(Boolean)
    .join('\n')

class TimeUp extends Error {}

// Cancel the actual network operation. The race also bounds the wait for
// dependencies that swallow an abort or don't implement cancellation.
async function untilDeadline(start, deadline, signal) {
  const remaining = deadline - Date.now()
  if (remaining <= 0 || signal?.aborted) throw new TimeUp()
  const controller = new AbortController()
  let timer
  let onAbort
  const stop = new Promise((_, reject) => {
    onAbort = () => {
      reject(new TimeUp())
      controller.abort()
    }
    timer = setTimeout(onAbort, remaining)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const result = await Promise.race([start(controller.signal), stop])
    if (Date.now() >= deadline || signal?.aborted) throw new TimeUp()
    return result
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}

/**
 * @param {string} inputUrl published Notion page URL
 * @param {object} opts
 * @param {boolean} opts.recursive follow links to other Notion pages
 * @param {boolean} opts.readExternalLinks with recursive, also read allowlisted non-Notion sites;
 *   when false those links are left as plain links
 * @param {number} opts.maxTokens budget for the whole returned text
 * @param {number} opts.timeLimitMs time budget for the whole call
 * @param {AbortSignal} [opts.signal] aborted when the caller disconnects
 * @param {(url: string) => boolean} opts.isAllowed allowlist check for non-Notion URLs
 * @param {(pageId: string, signal: AbortSignal) => Promise<{title, body, links, url}>} opts.fetchNotion
 * @param {(url: string, isAllowed, signal: AbortSignal) => Promise<{ok, title?, body?, url?, reason?}>} opts.fetchWeb
 */
export async function readPublishedNotion(
  inputUrl,
  { recursive = false, readExternalLinks = false, maxTokens, timeLimitMs, signal, isAllowed, fetchNotion, fetchWeb }
) {
  // The target a link would be followed to, or null if it never is
  const followTarget = (link) => {
    const t = link && classifyTarget(link.target, isAllowed)
    return t && (t.type === 'notion' || readExternalLinks) ? t : null
  }
  const rootId = isNotionUrl(inputUrl) ? notionPageIdFromUrl(inputUrl) : null
  if (!rootId) {
    throw new ReaderError('invalid_url', '웹게시된 노션 페이지 주소가 아니에요. 예: https://<이름>.notion.site/<제목>-<32자리 ID>')
  }
  const deadline = Date.now() + timeLimitMs
  const timeLimitSec = Math.round(timeLimitMs / 100) / 10
  const timeoutError = () => new ReaderError('timeout', `제한 시간(${timeLimitSec}초) 안에 페이지를 읽지 못했어요.`)

  const docs = [] // index + 1 = document number (read order)
  const docNumber = new Map() // key → document number
  const failed = new Map() // key → reason it could not be read
  const skipped = new Set() // keys not read because the token budget ran out
  const timedOut = new Set() // keys not read because the time limit ran out
  const rootKey = `notion:${rootId}`
  const seen = new Set([rootKey])
  const queue = [{ key: rootKey, target: { type: 'notion', pageId: rootId }, depth: 0, from: null }]

  // Reserve room for the header line(s) at the top
  const worstHeader = { docCount: 999, tokens: maxTokens, maxTokens, recursive, skippedCount: 999, timedOutCount: 999, timeLimitSec }
  let used = countTokens(header(worstHeader)) + 2
  let stopped = false // token budget ran out
  let outOfTime = false

  while (queue.length) {
    const item = queue.shift()
    if (outOfTime || Date.now() >= deadline || signal?.aborted) {
      if (item.depth === 0) throw timeoutError()
      outOfTime = true
      timedOut.add(item.key)
      continue
    }
    if (stopped || (docs.length > 0 && used >= maxTokens)) {
      stopped = true
      skipped.add(item.key)
      continue
    }

    let page
    try {
      if (item.target.type === 'notion') {
        try {
          page = await untilDeadline((s) => fetchNotion(item.target.pageId, s), deadline, signal)
        } catch (e) {
          if (e instanceof TimeUp) throw e
          if (item.depth === 0) {
            throw new ReaderError('notion', `노션 페이지를 읽지 못했어요. 웹에 게시된 페이지인지 확인해 주세요. (원인: ${shortReason(e)})`)
          }
          failed.set(item.key, shortReason(e))
          continue
        }
      } else {
        const r = await untilDeadline((s) => fetchWeb(item.target.url, isAllowed, s), deadline, signal)
        if (!r.ok) {
          failed.set(item.key, r.reason)
          continue
        }
        page = { title: r.title, body: r.body, links: [], url: r.url }
      }
    } catch (e) {
      if (!(e instanceof TimeUp)) throw e
      if (item.depth === 0) throw timeoutError()
      outOfTime = true
      timedOut.add(item.key)
      continue
    }

    const doc = {
      title: page.title,
      body: page.body,
      links: page.links ?? [],
      url: item.depth === 0 ? inputUrl : page.url ?? item.target.url,
      web: item.target.type === 'web',
      from: item.from,
    }
    // Only links the reader could follow ever get an annotation
    const estimateAnnotate = (link) => (followTarget(link) ? ESTIMATE_ANNOTATION : '')
    const estimate = countTokens(renderDoc(doc, docs.length + 1, estimateAnnotate)) + 10
    // The first page is always kept (cut at the end if it alone is too big);
    // after that, a page that doesn't fit stops the reading.
    if (docs.length > 0 && used + estimate > maxTokens) {
      stopped = true
      skipped.add(item.key)
      continue
    }
    docs.push(doc)
    docNumber.set(item.key, docs.length)
    used += estimate

    if (recursive && item.depth < MAX_DEPTH) {
      for (const link of doc.links) {
        const t = followTarget(link)
        if (!t || seen.has(t.key)) continue
        seen.add(t.key)
        queue.push({ key: t.key, target: t, depth: item.depth + 1, from: docs.length })
      }
    }
  }

  // Replace link placeholders now that we know which pages were read
  const annotate = (link, n) => {
    const t = followTarget(link)
    if (!t) return ''
    if (docNumber.has(t.key)) {
      const m = docNumber.get(t.key)
      return m <= n ? ` [↩ 문서 ${m}, 이미 읽음]` : ` → [문서 ${m}]`
    }
    if (failed.has(t.key)) return ` [읽지 못함: ${failed.get(t.key)}]`
    if (skipped.has(t.key)) return ' [읽지 않음: 토큰 한도]'
    if (timedOut.has(t.key)) return ' [읽지 않음: 시간 한도]'
    return ''
  }
  let body = docs.map((d, i) => renderDoc(d, i + 1, annotate)).join(SEPARATOR)

  const headerInfo = {
    docCount: docs.length, tokens: maxTokens, maxTokens, recursive,
    skippedCount: skipped.size, timedOutCount: timedOut.size, timeLimitSec,
  }
  const headerTokens = countTokens(header(headerInfo)) + 2
  let truncated = false
  if (headerTokens + countTokens(body) > maxTokens) {
    const marker = `\n\n…(여기서 잘림: 토큰 한도 ${maxTokens})`
    body = truncateToTokens(body, maxTokens - headerTokens - countTokens(marker)) + marker
    truncated = true
  }
  const total = headerTokens + countTokens(body)
  const text = header({ ...headerInfo, tokens: total }) + '\n\n' + body

  return {
    text,
    documents: docs.length,
    tokens: countTokens(text),
    truncated,
    skipped: skipped.size,
    timedOut: timedOut.size,
    failed: failed.size,
  }
}
