// Turns a published Notion page (via notion-client's recordMap) into text.
// Every link found is recorded in `links`; its spot in the text gets a
// placeholder that reader.js later replaces with "→ [문서 N]" etc.
import { NotionAPI } from 'notion-client'
import { notionUrlForId } from './links.js'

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

// Links to pages in the same workspace are stored as paths like "/2eff…?pvs=21"
const absolute = (href) => (href.startsWith('/') ? `https://www.notion.so${href}` : href)

const MEDIA = new Set([
  'image', 'video', 'audio', 'file', 'pdf',
])
const EMBEDS = new Set([
  'embed', 'bookmark', 'tweet', 'figma', 'gist', 'maps', 'drive', 'codepen', 'miro',
  'typeform', 'excalidraw', 'replit', 'loom',
])
const MEDIA_LABEL = { image: '이미지', video: '동영상', audio: '오디오', file: '파일', pdf: 'PDF' }

export function renderRecordMap(rm, rootId) {
  // A record without a type means no access (e.g. {role: "none"})
  const block = (id) => {
    const v = unwrap(rm.block?.[id])
    return v?.type ? v : undefined
  }
  const titleOf = (id) => {
    const b = block(id)
    return b ? plain(b.properties?.title) || '(제목 없음)' : null
  }

  const links = []
  // Returns the placeholder to put right after the link in the text
  const addLink = (kind, label, target) => {
    links.push({ kind, label, target })
    return placeholder(links.length - 1)
  }

  const rich = (prop) => {
    if (!Array.isArray(prop)) return ''
    return prop
      .map((seg) => {
        let text = seg[0] ?? ''
        for (const [k, v] of seg[1] ?? []) {
          if (k === 'a' && v) {
            const href = absolute(v)
            text = `[${text}](${href})${addLink('링크', text, { url: href })}`
          } else if (k === 'p' && v) {
            const t = titleOf(v) ?? '노션 페이지'
            text = `@[${t}]${addLink('페이지 멘션', t, { pageId: v })}`
          } else if (k === 'lm' && v?.href) {
            const href = absolute(v.href)
            const t = v.title ?? href
            text = `@[${t}](${href})${addLink('링크 멘션', t, { url: href })}`
          } else if (k === 'u') {
            text = `@사용자(${unwrap(rm.notion_user?.[v])?.name ?? v})`
          } else if (k === 'd') {
            text = `@날짜(${v?.start_date ?? ''}${v?.end_date ? ' → ' + v.end_date : ''})`
          } else if (k === 'eoi' && v) {
            text = `@외부객체(${v})`
          }
        }
        return text
      })
      .join('')
  }

  const lines = []

  function renderCollection(b, pad) {
    const cid = b.collection_id ?? b.format?.collection_pointer?.id
    const coll = unwrap(rm.collection?.[cid])
    lines.push(`${pad}🗂 데이터베이스: ${plain(coll?.name) || '(이름 없음)'}`)
    const schema = coll?.schema ?? {}
    ;(b.view_ids ?? []).forEach((vid, i) => {
      const q = rm.collection_query?.[cid]?.[vid]
      const ids = q?.collection_group_results?.blockIds ?? q?.blockIds ?? []
      const view = unwrap(rm.collection_view?.[vid])
      lines.push(`${pad}  보기 "${view?.name || '이름 없음'}" (${view?.type ?? '?'}) 행 ${ids.length}개`)
      if (i > 0) return // other views list the same rows again
      for (const rid of ids) {
        const row = block(rid)
        if (!row) continue
        const cells = Object.entries(schema)
          .map(([k, s]) => [s.name, rich(row.properties?.[k])])
          .filter(([, v]) => v)
          .map(([n, v]) => `${n}=${v}`)
        lines.push(`${pad}    • ${cells.join(' | ')}`)
      }
    })
  }

  function render(id, depth, isRoot = false) {
    const pad = '  '.repeat(depth)
    const push = (s) => lines.push(pad + s)
    const b = block(id)
    if (!b) return push('[받지 못한 블록]')
    if (b.alive === false) return
    const t = b.type
    const p = b.properties ?? {}
    const f = b.format ?? {}
    const title = rich(p.title)
    let recurse = true

    switch (t) {
      case 'page':
        if (!isRoot) {
          push(`📄 하위 페이지: ${title}${addLink('하위 페이지', plain(p.title) || '(제목 없음)', { pageId: id })}`)
          recurse = false
        }
        break
      case 'header': push(`# ${title}`); break
      case 'sub_header': push(`## ${title}`); break
      case 'sub_sub_header': push(`### ${title}`); break
      case 'text': push(title); break
      case 'bulleted_list': push(`- ${title}`); break
      case 'numbered_list': push(`1. ${title}`); break
      case 'to_do': push(`- [${plain(p.checked) === 'Yes' ? 'x' : ' '}] ${title}`); break
      case 'toggle': push(`▸ ${title}`); break
      case 'quote': push(`> ${title}`); break
      case 'callout': push(`> ${f.page_icon && !f.page_icon.startsWith('attachment:') ? f.page_icon : '💡'} ${title}`); break
      case 'divider': push('---'); break
      case 'code': push('```' + plain(p.language) + '\n' + title + '\n```'); break
      case 'equation': push(`$$ ${title} $$`); break
      case 'column_list': case 'column': case 'transclusion_container': break
      case 'button': push('[버튼]'); break
      case 'table': {
        const cols = f.table_block_column_order ?? []
        for (const rid of b.content ?? []) {
          const row = block(rid)
          if (row) push(`| ${cols.map((c) => rich(row.properties?.[c])).join(' | ')} |`)
        }
        recurse = false
        break
      }
      case 'alias': {
        const target = f.alias_pointer?.id
        if (target) {
          const tt = titleOf(target) ?? '노션 페이지'
          push(`🔗 페이지 링크: ${tt}${addLink('페이지 링크', tt, { pageId: target })}`)
        }
        break
      }
      case 'transclusion_reference': {
        const ref = f.transclusion_reference_pointer?.id
        if (ref && block(ref)) for (const c of block(ref).content ?? []) render(c, depth)
        else push('[동기화 블록: 원본을 받지 못함]')
        break
      }
      case 'collection_view': case 'collection_view_page':
        renderCollection(b, pad)
        recurse = false
        break
      case 'external_object_instance': {
        // Link preview made by an integration (Figma, GitHub, ...).
        // The address is in format.uri, or format.original_url on some previews.
        const href = f.uri ?? f.original_url
        if (!href) {
          push(`[링크 미리보기 · ${f.domain ?? ''}] (주소 없음)`)
          break
        }
        const name = f.attributes?.find((a) => a.id === 'title')?.values?.[0]
        push(`[링크 미리보기 · ${f.domain ?? ''}] ${name ? `${name} ` : ''}${href}${addLink('링크 미리보기', name ?? href, { url: href })}`)
        break
      }
      default: {
        // Bookmarks keep their address in properties.link, other embeds in source
        const src = plain(p.source) || plain(p.link) || f.display_source || ''
        const cap = rich(p.caption)
        if (MEDIA.has(t)) {
          // signed_urls: temporary download address for files uploaded to Notion
          const href = rm.signed_urls?.[id] ?? src
          addLink(MEDIA_LABEL[t], plain(p.caption) || href, { media: href })
          push(`[${MEDIA_LABEL[t]}]${cap ? ` 캡션: ${cap}` : ''} 주소: ${href}`)
        } else if (EMBEDS.has(t) || src) {
          const bm =
            t === 'bookmark'
              ? `${plain(p.title) ? ` "${plain(p.title)}"` : ''}${plain(p.description) ? ` ${plain(p.description)}` : ''}`
              : ''
          push(`[${t}] ${src}${bm}${cap ? ` 캡션: ${cap}` : ''}${src ? addLink(t, plain(p.title) || src, { url: src }) : ''}`)
        } else {
          push(`[처리하지 않은 블록 종류: ${t}] ${title}`.trimEnd())
        }
      }
    }
    if (recurse) {
      const flat = isRoot || t === 'column_list' || t === 'column' || t === 'transclusion_container'
      for (const c of b.content ?? []) render(c, flat ? depth : depth + 1)
    }
  }

  const root = block(rootId)
  if (!root) throw new Error('페이지 내용을 받지 못했어요')

  // A page that is a database row shows its properties (dates, links, tags...) at the top
  if (root.parent_table === 'collection') {
    const schema = unwrap(rm.collection?.[root.parent_id])?.schema ?? {}
    const props = Object.entries(schema)
      .filter(([k, s]) => k !== 'title' && s.type !== 'title')
      .map(([k, s]) => [s.name, rich(root.properties?.[k])])
      .filter(([, v]) => v)
    if (props.length) {
      lines.push('속성:', ...props.map(([n, v]) => `- ${n}: ${v}`), '')
    }
  }
  render(rootId, 0, true)

  return {
    title: plain(root.properties?.title) || (root.type?.startsWith('collection_view') ? '(데이터베이스)' : '(제목 없음)'),
    body: lines.join('\n'),
    links,
  }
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
// (the first one of each database block) without grouping.
async function fillGroupedViews(rm, api, signal) {
  for (const b of Object.values(rm.block ?? {}).map(unwrap)) {
    signal?.throwIfAborted()
    if (b?.type !== 'collection_view' && b?.type !== 'collection_view_page') continue
    const cid = b.collection_id ?? b.format?.collection_pointer?.id
    const vid = b.view_ids?.[0]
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

export async function fetchNotionPage(pageId, signal) {
  signal?.throwIfAborted()
  const api = new PublicNotionAPI(signal)
  const rm = await api.getPage(pageId)
  signal?.throwIfAborted()
  await fillGroupedViews(rm, api, signal)
  signal?.throwIfAborted()
  return { ...renderRecordMap(rm, pageId), url: notionUrlForId(pageId) }
}
