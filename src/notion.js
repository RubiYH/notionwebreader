// Turns a published Notion page (via notion-client's recordMap) into text.
// Every link found is recorded in `links`; its spot in the text gets a
// placeholder that reader.js later replaces with "→ [문서 N]" etc.
import { NotionAPI } from 'notion-client'
import { notionUrlForId, toUuid } from './links.js'

export const placeholder = (i) => `${i}`
export const PLACEHOLDER_RE = /(\d+)/g

// Records come as {value:{...}} or, in newer responses, {value:{value:{...}}}
const unwrap = (rec) => {
  if (!rec) return undefined
  let v = rec.value ?? rec
  if (v && v.value && !v.id) v = v.value
  return v
}

const plain = (prop) => (Array.isArray(prop) ? prop.map((s) => s[0] ?? '').join('') : '')

const MEDIA = new Set([
  'image', 'video', 'audio', 'file', 'pdf',
])
const EMBEDS = new Set([
  'embed', 'bookmark', 'tweet', 'figma', 'gist', 'maps', 'drive', 'codepen', 'miro',
  'typeform', 'excalidraw', 'replit', 'loom',
])
const MEDIA_LABEL = { image: '이미지', video: '동영상', audio: '오디오', file: '파일', pdf: 'PDF' }

// Escape syntax from the user's text before applying the formatting recorded by Notion.
const literal = (text) => String(text ?? '')
  .replace(/[\\`*[\]<>~|]|&(?=#\d+;|#x[\da-f]+;|[a-z][a-z\d]+;)/gi, '\\$&')
  .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
  .replace(/^([ \t]*)(#{1,6}|[-+]|\d{1,9}[.)])(?=\s|$)/gm, (_, pad, mark) => pad + mark.slice(0, -1) + '\\' + mark.at(-1))
  .replace(/^([-=:]{3,})$/gm, '\\$1')

const backticks = (text, min = 1) => {
  let n = min
  for (const run of text.matchAll(/`+/g)) n = Math.max(n, run[0].length + 1)
  return '`'.repeat(n)
}

function codeSpan(text) {
  const fence = backticks(text)
  const pad = /^[` ]|[` ]$/.test(text) ? ' ' : ''
  return fence + pad + text + pad + fence
}

export function markdownLink(label, href) {
  const text = literal(label || href).replace(/\r?\n/g, ' ')
  if (!href) return text
  // Keep unsupported URL schemes as text. Don't let the destination close a link.
  if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(href)) return label && label !== href ? `${text} (${codeSpan(href)})` : codeSpan(href)
  const url = href.replace(/[\s()<>|\\]/g, c => c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c))
  if (label === href && url === href && /^https?:/.test(url)) return `<${url}>`
  return `[${text}](${url})`
}

function dateText(value) {
  const start = [value.start_date, value.start_time].filter(Boolean).join(' ')
  const end = [value.end_date, value.end_time].filter(Boolean).join(' ')
  return [start, end].filter(Boolean).join(' → ') + (value.time_zone ? ` (${value.time_zone})` : '')
}

function table(header, rows) {
  // A literal pipe is already escaped. Pipes in code spans and equations need
  // an escape too, or a Markdown reader would shift every later cell.
  const cell = s => s.replace(/\\+\|?|\|/g, match =>
    match.endsWith('|') && match.length % 2 ? '\\' + match : match
  ).replace(/\r?\n/g, '<br>')
  const line = (cells) => '| ' + cells.map(cell).join(' | ') + ' |'
  return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n')
}

// View properties, when present, control order and visibility. Object key order in
// the schema is unrelated to display order. Without a view layout, lead with title.
function propertyOrder(schema, layout) {
  const keys = Object.keys(schema)
  const title = keys.find(k => k === 'title' || schema[k].type === 'title')
  const entries = Array.isArray(layout) ? layout.filter(item => Object.hasOwn(schema, item.property)) : []
  const ordered = entries.length
    ? entries.filter(item => item.visible !== false && item.visibility !== 'hide').map(item => item.property)
    : keys.filter(k => k !== title).sort((a, b) => (schema[a].name ?? '').localeCompare(schema[b].name ?? '', 'ko'))
  if (title && !entries.some(item => item.property === title)) ordered.unshift(title)
  return ordered
}

const prefix = (text, mark) => text.split('\n').map(line => line ? mark + line : mark.trimEnd()).join('\n')
const headings = { header: '##', sub_header: '###', sub_sub_header: '####', header_4: '#####' }

function activeView(block, requested) {
  const views = block.view_ids ?? []
  return views.find(id => id === requested || (requested && toUuid(id) === requested)) ?? views[0]
}

function sourceInfo(sourceUrl) {
  const url = URL.parse(sourceUrl)
  const requested = url?.searchParams.get('v')
  return {
    origin: url?.protocol === 'https:' && /\.notion\.site$/i.test(url.hostname) ? url.origin : 'https://www.notion.so',
    viewId: toUuid(requested) ?? requested,
  }
}

export function renderRecordMap(rm, rootId, sourceUrl) {
  const { origin, viewId } = sourceInfo(sourceUrl)
  const absolute = href => href.startsWith('/') ? origin + href : href

  const block = (id) => {
    const v = unwrap(rm.block?.[id])
    return v?.type ? v : undefined
  }
  const root = block(rootId)
  if (!root) throw new Error('페이지 내용을 받지 못했어요')
  const collectionId = b => b?.collection_id ?? b?.format?.collection_pointer?.id
  const nameOf = b => plain(b?.properties?.title) || plain(unwrap(rm.collection?.[collectionId(b)])?.name)

  const links = []
  function link(kind, label, target, text = label) {
    const url = target.pageId ? origin + '/' + target.pageId.replaceAll('-', '') : target.url ?? target.media
    links.push({ kind, label, target, href: url })
    return markdownLink(text, url) + placeholder(links.length - 1)
  }

  function rich(prop) {
    if (!Array.isArray(prop)) return ''
    return prop.map(([source, attrs = []]) => {
      const styles = new Map(attrs)
      let text = literal(source)
      const page = styles.get('p')
      const mention = styles.get('lm')
      const href = styles.get('a')
      if (page) {
        text = '@' + link('페이지 멘션', nameOf(block(page)) || '노션 페이지', { pageId: page })
      } else if (mention?.href) {
        const url = absolute(mention.href)
        text = '@' + link('링크 멘션', mention.title || url, { url })
      } else if (styles.get('u')) {
        const id = styles.get('u')
        const user = unwrap(rm.notion_user?.[id])
        text = '@' + literal(user?.name || [user?.given_name, user?.family_name].filter(Boolean).join(' ') || id)
      } else if (styles.get('d')) {
        text = dateText(styles.get('d'))
      } else if (styles.get('e')) {
        text = '$' + styles.get('e') + '$'
      } else if (styles.get('eoi')) {
        const f = block(styles.get('eoi'))?.format
        const url = f?.uri || f?.original_url
        text = url ? link('링크 미리보기', f.domain || url, { url }) : '[외부 객체]'
      } else if (href) {
        text = link('링크', source || href, { url: absolute(href) })
      } else if (styles.has('c')) {
        text = codeSpan(source)
      }
      // Whitespace inside emphasis delimiters turns the markers into literal text.
      let inner = text.trim()
      if (!inner) return text
      const start = text.indexOf(inner)
      const end = start + inner.length
      if (styles.has('b')) inner = '**' + inner + '**'
      if (styles.has('i')) inner = '*' + inner + '*'
      if (styles.has('s')) inner = '~~' + inner + '~~'
      if (styles.has('_')) inner = '<u>' + inner + '</u>'
      return text.slice(0, start) + inner + text.slice(end)
    }).join('')
  }

  function simpleTable(b) {
    const format = b.format ?? {}
    const items = (b.content ?? []).map(block).filter(r => r?.alive !== false)
    const columns = format.table_block_column_order?.length ? format.table_block_column_order
      : [...new Set(items.flatMap(row => Object.keys(row?.properties ?? {})))]
    if (!columns.length) return items.length ? '[표의 열을 받지 못함]' : ''
    const rows = items.map(row => columns.map((key, i) => {
      if (!row) return i === 0 ? '[읽지 못한 행]' : ''
      const value = rich(row.properties?.[key])
      return i === 0 && format.table_block_row_header && value ? '**' + value + '**' : value
    }))
    // GFM requires a header. Never promote the first data row if Notion had none.
    const header = format.table_block_column_header && rows.length ? rows.shift() : columns.map(() => '')
    return table(header, rows)
  }

  function propertyValue(row, key, schema) {
    const prop = row.properties?.[key]
    const raw = plain(prop)
    if (schema.type === 'url' && /^https?:\/\//i.test(raw) && !prop.some(s => s[1]?.some(([k]) => k === 'a'))) {
      return link('링크', raw, { url: raw })
    }
    if (schema.type === 'checkbox') return raw === 'Yes' ? '[x]' : '[ ]'
    if (schema.type === 'number' && schema.number_format === 'percent' && raw && Number.isFinite(Number(raw))) {
      return (Number(raw) * 100).toLocaleString('en-US', { maximumFractionDigits: 12, useGrouping: false }) + '%'
    }
    return rich(prop)
  }

  function renderCollection(b, isRoot) {
    const cid = collectionId(b)
    const coll = unwrap(rm.collection?.[cid])
    const vid = activeView(b, viewId)
    const view = unwrap(rm.collection_view?.[vid])
    const result = rm.collection_query?.[cid]?.[vid]
    const query = result?.collection_group_results ?? result
    const parts = []
    if (!isRoot && !b.format?.hide_inline_collection_name && !coll?.format?.hide_linked_collection_name) {
      parts.push('**' + literal(nameOf(b) || '데이터베이스') + '**')
    }
    if (coll?.description && !b.format?.hide_collection_description) parts.push(rich(coll.description))
    if (view?.name) parts.push('**' + literal(view.name) + '**')
    const schema = coll?.schema ?? {}
    const columns = propertyOrder(schema, view?.format?.[view.type + '_properties'])
    if (!columns.length || !Array.isArray(query?.blockIds)) {
      parts.push('[데이터베이스 내용을 받지 못함]')
    } else {
      const rows = []
      for (const id of query.blockIds) {
        const row = block(id)
        if (row?.alive === false) continue
        rows.push(row ? columns.map(key => propertyValue(row, key, schema[key]))
          : columns.map((_, i) => i === 0 ? '[읽지 못한 행]' : ''))
      }
      parts.push(table(columns.map(key => literal(schema[key].name)), rows))
      if (query.hasMore || query.total > query.blockIds.length) parts.push('[데이터베이스 행 일부만 가져옴]')
    }
    return parts.filter(Boolean).join('\n\n')
  }

  // A synced block can legitimately occur multiple times. Only block cycles
  // on the current path, without deduplicating repeated content elsewhere.
  const path = new Set()
  function children(b) {
    const parts = []
    let previous, number = 0
    for (const id of b.content ?? []) {
      const child = block(id)
      if (child?.alive === false) continue
      const type = child?.type
      number = type === 'numbered_list' ? (child.format?.list_start_index ?? number + 1) : 0
      const sameList = type === previous && ['numbered_list', 'bulleted_list', 'to_do'].includes(type)
      const content = render(id, number)
      if (content.trim()) {
        if (parts.length) parts.push(sameList ? '\n' : '\n\n')
        parts.push(content)
      }
      previous = type
    }
    return parts.join('')
  }

  function render(id, number, isRoot = false) {
    const b = block(id)
    if (!b) return '[받지 못한 블록]'
    if (path.has(id)) return '[순환 블록]'
    path.add(id)
    const output = renderBlock(id, b, number, isRoot)
    path.delete(id)
    return output
  }

  function renderBlock(id, b, number, isRoot) {
    const t = b.type
    const p = b.properties ?? {}
    const f = b.format ?? {}
    if (t === 'page' || (t === 'collection_view_page' && !isRoot)) {
      if (isRoot) return children(b)
      const database = t === 'collection_view_page'
      const label = nameOf(b) || '(제목 없음)'
      return (database ? '🗂 ' : '📄 ') + link(database ? '데이터베이스' : '하위 페이지', label, { pageId: id })
    }
    if (t === 'collection_view' || t === 'collection_view_page') return renderCollection(b, isRoot)
    if (t === 'table') return simpleTable(b)
    if (t === 'code') {
      const content = plain(p.title)
      const fence = backticks(content, 3)
      const language = plain(p.language).replace(/[`\r\n]/g, '')
      const code = fence + language + '\n' + content + '\n' + fence
      return withCaption(code, p.caption)
    }
    if (t === 'equation') return '$$\n' + plain(p.title) + '\n$$'
    if (t === 'divider') return '---'
    if (t === 'column_list') {
      return (b.content ?? []).filter(key => block(key)?.alive !== false)
        .map((key, i) => `[열 ${i + 1}]\n\n${render(key)}`).join('\n\n')
    }
    if (t === 'column' || t === 'transclusion_container') return children(b)
    if (t === 'transclusion_reference') {
      const ref = f.transclusion_reference_pointer?.id
      return ref && block(ref) ? render(ref) : '[동기화 블록: 원본을 받지 못함]'
    }
    if (t === 'alias') {
      const target = f.alias_pointer?.id
      return target ? '🔗 ' + link('페이지 링크', nameOf(block(target)) || '노션 페이지', { pageId: target }) : '[페이지 링크 대상 없음]'
    }
    if (t === 'external_object_instance') {
      const href = f.uri ?? f.original_url
      const name = f.attributes?.find(a => a.id === 'title')?.values?.[0]
      return href ? link('링크 미리보기', name || f.domain || href, { url: href }) : '[링크 미리보기 주소 없음]'
    }

    const src = plain(p.source) || plain(p.link) || f.display_source || ''
    let body
    if (MEDIA.has(t)) {
      const href = rm.signed_urls?.[id] ?? src
      const label = plain(p.alt_text) || plain(p.title) || MEDIA_LABEL[t]
      const media = href ? link(MEDIA_LABEL[t], plain(p.caption) || label, { media: href }, label) : '[' + label + ']'
      body = withCaption(media, p.caption)
    } else if (EMBEDS.has(t) || src) {
      const title = plain(p.title)
      const media = src ? link(t, title || t, { url: src }) : title || '[' + t + ']'
      body = withCaption([media, rich(p.description)].filter(Boolean).join('  \n'), p.caption)
    } else {
      const title = rich(p.title)
      const nested = children(b)
      if (t === 'quote' || t === 'callout') {
        const icon = t === 'callout' && typeof f.page_icon === 'string' && !/^(https?:|attachment:)/.test(f.page_icon) ? f.page_icon + ' ' : ''
        return prefix(icon + [title, nested].filter(Boolean).join('\n\n'), '> ')
      }
      if (['bulleted_list', 'numbered_list', 'to_do', 'toggle'].includes(t)) {
        const mark = t === 'numbered_list' ? number + '. ' : '- '
        const state = t === 'to_do' ? (plain(p.checked) === 'Yes' ? '[x] ' : '[ ] ') : t === 'toggle' ? '▸ ' : ''
        const indent = ' '.repeat(mark.length)
        const item = mark + state + title.replace(/\n/g, '  \n' + indent)
        return nested ? item + '\n\n' + prefix(nested, indent) : item
      }
      if (Object.hasOwn(headings, t)) body = headings[t] + ' ' + title.replace(/\n/g, '<br>')
      else if (t === 'text') body = title.replace(/\n/g, '  \n')
      else if (t === 'button') body = '[버튼] ' + title
      else if (t === 'table_of_contents') body = '[목차]'
      else body = `[처리하지 않은 블록 종류: ${t}] ${title}`.trimEnd()
      return [body, nested].filter(Boolean).join('\n\n')
    }
    return [body, children(b)].filter(Boolean).join('\n\n')
  }

  function withCaption(content, prop) {
    const caption = rich(prop)
    return caption ? content + '  \n_' + caption + '_' : content
  }

  const parts = []
  if (root.parent_table === 'collection') {
    const coll = unwrap(rm.collection?.[root.parent_id])
    const schema = coll?.schema ?? {}
    const layout = coll?.format?.collection_page_properties ?? coll?.format?.property_visibility
    const props = propertyOrder(schema, layout)
      .filter(k => k !== 'title' && schema[k].type !== 'title')
      .map(k => [literal(schema[k].name), propertyValue(root, k, schema[k])])
      .filter(([, v]) => v)
      .map(([n, v]) => `- ${n}: ${v}`)
    if (props.length) parts.push(props.join('\n'))
  }
  parts.push(render(rootId, 0, true))
  return { title: nameOf(root) || '(제목 없음)', body: parts.filter(Boolean).join('\n\n'), links }
}

// notion-client logs the page and collection IDs and the whole upstream
// exception when optional enrichment fails. Return empty enrichment here
// before its catch blocks run. Root page failures still propagate normally.
class PublicNotionAPI extends NotionAPI {
  constructor(signal) {
    super({
      ofetchOptions: {
        // The library's retry sleeps (up to 120 s) are not abortable.
        retry: false,
        onRequest({ options }) {
          signal?.throwIfAborted()
          // ofetch ignores its timeout option when given an external signal.
          const timeout = AbortSignal.timeout(15_000)
          options.signal = signal ? AbortSignal.any([signal, timeout]) : timeout
        },
      },
    })
  }

  async getCollectionData(...args) {
    try {
      const data = await super.getCollectionData(...args)
      if (data?.recordMap && data.result) return data
    } catch {}
    return { recordMap: {}, result: {} }
  }

  async getSignedFileUrls(...args) {
    try {
      const data = await super.getSignedFileUrls(...args)
      if (Array.isArray(data?.signedUrls)) return data
    } catch {}
    return { signedUrls: [] }
  }
}

// For a grouped view ("group by category"), notion-client only asks for the
// group names saved in the view settings, which can be stale (e.g. template
// names), so rows in other groups come back missing. Re-ask the view we show
// (the requested view, or the first one) without grouping.
async function fillGroupedViews(rm, api, signal, viewId) {
  for (const b of Object.values(rm.block ?? {}).map(unwrap)) {
    signal?.throwIfAborted()
    if (b?.type !== 'collection_view' && b?.type !== 'collection_view_page') continue
    const cid = b.collection_id ?? b.format?.collection_pointer?.id
    const vid = activeView(b, viewId)
    if (!cid || !vid || rm.collection_query?.[cid]?.[vid]?.collection_group_results) continue
    const view = unwrap(rm.collection_view?.[vid])
    if (!view) continue
    const flatView = {
      ...view,
      format: { ...view.format, collection_group_by: undefined, board_columns_by: undefined },
    }
    const data = await api.getCollectionData(cid, vid, flatView, { spaceId: b.space_id })
    if (!data.result.reducerResults) continue
    Object.assign(rm.block, data.recordMap.block)
    rm.notion_user = { ...rm.notion_user, ...data.recordMap.notion_user }
    rm.collection_query[cid] = { ...rm.collection_query[cid], [vid]: data.result.reducerResults }
  }
}

export async function fetchNotionPage(pageId, signal, sourceUrl) {
  signal?.throwIfAborted()
  const api = new PublicNotionAPI(signal)
  const rm = await api.getPage(pageId)
  signal?.throwIfAborted()
  await fillGroupedViews(rm, api, signal, sourceInfo(sourceUrl).viewId)
  signal?.throwIfAborted()
  return { ...renderRecordMap(rm, pageId, sourceUrl), url: sourceUrl ?? notionUrlForId(pageId) }
}
