// Classifies URLs: Notion pages (always followable), allowlisted websites, or neither.

const NOTION_HOST = /(^|\.)notion\.(site|so|com)$/i
const UUID_AT_END = /([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})$/i

function parseUrl(u) {
  try {
    const url = new URL(u)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

export function toUuid(s) {
  const m = String(s).trim().match(UUID_AT_END)
  return m ? m.slice(1, 6).join('-').toLowerCase() : null
}

export function isNotionUrl(u) {
  const url = parseUrl(u)
  return !!url && NOTION_HOST.test(url.hostname)
}

// "https://x.notion.site/7-b22b...e70" → id is the 32 hex chars at the END of
// the last path segment (the title prefix may itself contain hex-looking chars).
// "?p=<id>" (a page opened from a database) takes precedence.
export function notionPageIdFromUrl(u) {
  const url = parseUrl(u)
  if (!url || !NOTION_HOST.test(url.hostname)) return null
  const p = url.searchParams.get('p')
  if (p && toUuid(p)) return toUuid(p)
  const lastSegment = url.pathname.split('/').filter(Boolean).pop() ?? ''
  return toUuid(lastSegment)
}

export function notionUrlForId(id) {
  return `https://www.notion.so/${id.replace(/-/g, '')}`
}

export function normalizeWebUrl(u) {
  const url = parseUrl(u)
  if (!url) return null
  url.hash = ''
  return url.href
}

export function makeIsAllowed(allowlist) {
  return (u) => {
    const href = normalizeWebUrl(u)
    if (!href) return false
    // "https://github.com@169.254.169.254/" goes to 169.254.169.254, but a
    // pattern without a trailing "/" would match it — refuse user:pass@ URLs
    const url = new URL(href)
    if (url.username || url.password) return false
    return allowlist.some((re) => re.test(href))
  }
}

// What the reader would do with a link target, and the key used to detect
// "already read". Returns null when the link is never followed.
export function classifyTarget({ pageId, url }, isAllowed) {
  if (pageId) return { type: 'notion', key: `notion:${pageId}`, pageId, url: notionUrlForId(pageId) }
  if (!url) return null
  if (isNotionUrl(url)) {
    const id = notionPageIdFromUrl(url)
    return id ? { type: 'notion', key: `notion:${id}`, pageId: id, url } : null
  }
  if (isAllowed(url)) {
    const href = normalizeWebUrl(url)
    return { type: 'web', key: `web:${href}`, url: href }
  }
  return null
}
