import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchNotionPage, renderRecordMap, PLACEHOLDER_RE } from '../src/notion.js'

const ROOT = '11111111-2222-3333-4444-555555555555'
const OTHER = '22222222-3333-4444-5555-666666666666'
// Mix both record shapes Notion returns: {value} and {value:{value}}
const rec = (v, nested = true) => (nested ? { spaceId: 's', value: { value: v, role: 'reader' } } : { role: 'reader', value: v })

const recordMap = {
  block: {
    [ROOT]: rec({ id: ROOT, type: 'page', properties: { title: [['주간 할 일 목록']] }, content: ['h', 'todo', 'mention', 'gh', 'figma', 'img', 'sub', 'alias', 'denied', 'db'] }),
    h: rec({ id: 'h', type: 'header', properties: { title: [['11월 9일']] } }, false),
    todo: rec({ id: 'todo', type: 'to_do', properties: { title: [['엄마한테 전화하기']], checked: [['Yes']] } }),
    mention: rec({ id: 'mention', type: 'text', properties: { title: [['‣', [['p', OTHER]]]] } }),
    gh: rec({ id: 'gh', type: 'text', properties: { title: [['저장소', [['a', 'https://github.com/a/b']]]] } }),
    figma: rec({ id: 'figma', type: 'external_object_instance', format: { uri: 'https://www.figma.com/design/X/dalmoon', domain: 'www.figma.com', attributes: [{ id: 'title', values: ['11기 dalmoon'] }] } }),
    img: rec({ id: 'img', type: 'image', properties: { source: [['attachment:abc:x.png']], caption: [['배너']] } }),
    sub: rec({ id: 'sub', type: 'page', properties: { title: [['하위']] }, content: ['never'] }),
    alias: rec({ id: 'alias', type: 'alias', format: { alias_pointer: { id: OTHER } } }),
    denied: { spaceId: 's', value: { role: 'none' } },
    db: rec({ id: 'db', type: 'collection_view', collection_id: 'c1', view_ids: ['v1'] }),
    row1: rec({ id: 'row1', type: 'page', properties: { title: [['test123']], s: [['b']] } }),
    [OTHER]: rec({ id: OTHER, type: 'page', properties: { title: [['다시잡']] } }),
  },
  collection: { c1: rec({ name: [['wfwefw']], schema: { title: { name: '이름' }, s: { name: '선택' } } }) },
  collection_view: { v1: rec({ id: 'v1', type: 'table', name: '' }) },
  collection_query: { c1: { v1: { collection_group_results: { blockIds: ['row1'] } } } },
  signed_urls: { img: 'https://file.notion.com/signed/x.png' },
}

test('optional collection and signed-file failures do not leak SDK diagnostics', async (t) => {
  const logs = []
  for (const level of ['warn', 'error', 'log']) t.mock.method(console, level, (...args) => logs.push(args))
  const endpoints = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const endpoint = new URL(url).pathname.split('/').pop()
    endpoints.push(endpoint)
    assert.equal(options.retry, false)
    if (endpoint === 'loadPageChunk') return Response.json({ recordMap })
    return Response.json({ message: 'sensitive-marker' }, { status: 403 })
  })
  assert.equal((await fetchNotionPage(ROOT)).title, '주간 할 일 목록')
  assert.ok(endpoints.includes('queryCollection'))
  assert.ok(endpoints.includes('getSignedFileUrls'))
  assert.deepEqual(logs, [])
})

test('cancelling a collection query prevents follow-up HTTP calls, even after SDK error handling', async (t) => {
  const ctrl = new AbortController()
  const calls = []
  let sentSignal
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    const endpoint = new URL(url).pathname.split('/').pop()
    calls.push(endpoint)
    if (endpoint === 'loadPageChunk') return Response.json({ recordMap })
    sentSignal = signal
    ctrl.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(fetchNotionPage(ROOT, ctrl.signal), { name: 'AbortError' })
  assert.equal(sentSignal.aborted, true)
  assert.deepEqual(calls, ['loadPageChunk', 'queryCollection'])
})

test('a transient Notion failure cannot schedule retries past the response', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({}, { status: 503, headers: { 'retry-after': '0' } }))
  await assert.rejects(fetchNotionPage(ROOT))
  assert.equal(upstream.mock.callCount(), 1)
})

test('renders text blocks, to-dos, database rows', () => {
  const page = renderRecordMap(recordMap, ROOT)
  assert.equal(page.title, '주간 할 일 목록')
  assert.match(page.body, /^# 11월 9일$/m)
  assert.match(page.body, /- \[x\] 엄마한테 전화하기/)
  assert.match(page.body, /🗂 데이터베이스: wfwefw/)
  assert.match(page.body, /• 이름=test123 \| 선택=b/)
  assert.match(page.body, /\[받지 못한 블록\]/) // role: none
  assert.doesNotMatch(page.body, /undefined/)
})

test('records every link kind with its target', () => {
  const { links } = renderRecordMap(recordMap, ROOT)
  const byKind = Object.fromEntries(links.map((l) => [l.kind, l]))
  assert.deepEqual(byKind['페이지 멘션'].target, { pageId: OTHER })
  assert.equal(byKind['페이지 멘션'].label, '다시잡')
  assert.deepEqual(byKind['링크'].target, { url: 'https://github.com/a/b' })
  assert.deepEqual(byKind['링크 미리보기'].target, { url: 'https://www.figma.com/design/X/dalmoon' })
  assert.deepEqual(byKind['하위 페이지'].target, { pageId: 'sub' })
  assert.deepEqual(byKind['페이지 링크'].target, { pageId: OTHER })
  assert.deepEqual(byKind['이미지'].target, { media: 'https://file.notion.com/signed/x.png' })
})

test('every placeholder in the body points at a recorded link', () => {
  const { body, links } = renderRecordMap(recordMap, ROOT)
  const used = [...body.matchAll(PLACEHOLDER_RE)].map((m) => Number(m[1]))
  assert.ok(used.length >= 5)
  for (const i of used) assert.ok(links[i], `placeholder ${i} has a link`)
})

test('image shows the signed download address, sub-page is not expanded', () => {
  const { body } = renderRecordMap(recordMap, ROOT)
  assert.match(body, /\[이미지\] 캡션: 배너 주소: https:\/\/file\.notion\.com\/signed\/x\.png/)
  assert.match(body, /📄 하위 페이지: 하위/)
})

test('link preview with format.original_url (GitHub) keeps its address', () => {
  const rm = {
    block: {
      [ROOT]: rec({ id: ROOT, type: 'page', properties: { title: [['p']] }, content: ['e'] }),
      e: rec({ id: 'e', type: 'external_object_instance', format: { domain: 'github.com', original_url: 'https://github.com/a/b' } }),
    },
  }
  const { body, links } = renderRecordMap(rm, ROOT)
  assert.match(body, /\[링크 미리보기 · github\.com\] https:\/\/github\.com\/a\/b/)
  assert.doesNotMatch(body, /undefined/)
  assert.deepEqual(links[0].target, { url: 'https://github.com/a/b' })
})

test('a database-row page shows its properties, and links in them are recorded', () => {
  const rm = {
    block: {
      [OTHER]: rec({
        id: OTHER, type: 'page', parent_table: 'collection', parent_id: 'c9', content: [],
        properties: {
          title: [['다시잡']],
          gh: [['https://github.com/a/b', [['a', 'https://github.com/a/b']]]],
          st: [['완료']],
          empty: [],
        },
      }),
    },
    collection: {
      c9: rec({ schema: { title: { name: '이름', type: 'title' }, gh: { name: 'GitHub', type: 'url' }, st: { name: '상태', type: 'status' }, empty: { name: '비어있음', type: 'text' } } }),
    },
  }
  const { body, links } = renderRecordMap(rm, OTHER)
  assert.match(body, /^속성:\n- GitHub: \[https:\/\/github\.com\/a\/b\]\(https:\/\/github\.com\/a\/b\)0\n- 상태: 완료\n/)
  assert.doesNotMatch(body, /비어있음|이름:/)
  assert.deepEqual(links[0].target, { url: 'https://github.com/a/b' })
})

test('relative links to Notion pages ("/<id>?pvs=21") become full addresses', () => {
  const rm = {
    block: {
      [ROOT]: rec({ id: ROOT, type: 'page', properties: { title: [['p']] }, content: ['t'] }),
      t: rec({ id: 't', type: 'text', properties: { title: [['다시잡', [['a', '/22222222333344445555666666666666?pvs=21']]]] } }),
    },
  }
  const { links } = renderRecordMap(rm, ROOT)
  assert.deepEqual(links[0].target, { url: 'https://www.notion.so/22222222333344445555666666666666?pvs=21' })
})

test('an image caption containing a link does not leak placeholder characters into the label', () => {
  const rm = {
    block: {
      [ROOT]: rec({ id: ROOT, type: 'page', properties: { title: [['p']] }, content: ['i'] }),
      i: rec({ id: 'i', type: 'image', properties: { source: [['https://x/y.png']], caption: [['출처', [['a', 'https://github.com/a']]]] } }),
    },
  }
  const { links } = renderRecordMap(rm, ROOT)
  const image = links.find((l) => l.kind === '이미지')
  assert.equal(image.label, '출처')
  assert.doesNotMatch(image.label, /[]/)
})

test('a bookmark keeps its address (stored in properties.link)', () => {
  const rm = {
    block: {
      [ROOT]: rec({ id: ROOT, type: 'page', properties: { title: [['p']] }, content: ['b'] }),
      b: rec({ id: 'b', type: 'bookmark', properties: { link: [['https://github.com/a/b']], caption: [['GitHub 북마크']] } }),
    },
  }
  const { body, links } = renderRecordMap(rm, ROOT)
  assert.match(body, /\[bookmark\] https:\/\/github\.com\/a\/b/)
  assert.deepEqual(links[0].target, { url: 'https://github.com/a/b' })
})

test('a root the reader has no access to is an error', () => {
  const rm = { block: { [ROOT]: { spaceId: 's', value: { role: 'none' } } } }
  assert.throws(() => renderRecordMap(rm, ROOT), /받지 못했어요/)
})
