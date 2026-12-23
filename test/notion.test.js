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
  assert.match(page.body, /^## 11월 9일$/m)
  assert.match(page.body, /- \[x\] 엄마한테 전화하기/)
  assert.match(page.body, /\*\*wfwefw\*\*/)
  assert.ok(page.body.includes('| 이름 | 선택 |\n| --- | --- |\n| test123 | b |'))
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
  assert.ok(body.replace(PLACEHOLDER_RE, '').includes('[이미지](https://file.notion.com/signed/x.png)  \n_배너_'))
  assert.ok(body.includes('📄 [하위](https://www.notion.so/sub)'))
})

test('link preview with format.original_url (GitHub) keeps its address', () => {
  const rm = {
    block: {
      [ROOT]: rec({ id: ROOT, type: 'page', properties: { title: [['p']] }, content: ['e'] }),
      e: rec({ id: 'e', type: 'external_object_instance', format: { domain: 'github.com', original_url: 'https://github.com/a/b' } }),
    },
  }
  const { body, links } = renderRecordMap(rm, ROOT)
  assert.ok(body.includes('[github.com](https://github.com/a/b)'))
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
  assert.match(body, /^- GitHub: <https:\/\/github\.com\/a\/b>0$/m)
  assert.match(body, /^- 상태: 완료$/m)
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
  assert.ok(body.includes('[bookmark](https://github.com/a/b)'))
  assert.deepEqual(links[0].target, { url: 'https://github.com/a/b' })
})

test('a root the reader has no access to is an error', () => {
  const rm = { block: { [ROOT]: { spaceId: 's', value: { role: 'none' } } } }
  assert.throws(() => renderRecordMap(rm, ROOT), /받지 못했어요/)
})

function pageWith(children, blocks) {
  return { block: {
    [ROOT]: rec({ type: 'page', properties: { title: [['테스트']] }, content: children }),
    ...Object.fromEntries(Object.entries(blocks).map(([key, b]) => [key, rec(b)])),
  } }
}

const textBlock = (text, type = 'text', content) => ({ type, properties: { title: [[text]] }, content })

test('ordinary table honors column order, header, missing cells, line breaks and pipes', () => {
  const rm = pageWith(['before', 't', 'after'], {
    before: textBlock('앞'),
    t: { type: 'table', format: { table_block_column_order: ['a', 'b', 'c'], table_block_column_header: true }, content: ['h', 'r'] },
    h: { type: 'table_row', properties: { b: [['날짜']], a: [['작업']], c: [['비고']] } },
    r: { type: 'table_row', properties: { c: [['A|B\nC']], a: [['읽기']] } },
    after: textBlock('뒤'),
  })
  const { body } = renderRecordMap(rm, ROOT)
  assert.equal(body, '앞\n\n| 작업 | 날짜 | 비고 |\n| --- | --- | --- |\n| 읽기 |  | A\\|B<br>C |\n\n뒤')
})

test('headerless tables keep every data row below empty column names and preserve row headings', () => {
  const rm = pageWith(['t'], {
    t: { type: 'table', format: { table_block_column_order: ['x', 'y'], table_block_row_header: true }, content: ['r'] },
    r: { type: 'table_row', properties: { x: [['기본']], y: [['a|b', [['c']]]] } },
  })
  assert.equal(renderRecordMap(rm, ROOT).body, '|  |  |\n| --- | --- |\n| **기본** | `a\\|b` |')
})

function databaseFixture() {
  const rm = pageWith(['db'], {
    db: { type: 'collection_view_page', collection_id: 'c', view_ids: ['v', OTHER] },
    a: { type: 'page', properties: { title: [['작업 A']], n: [['0']], url: [['https://github.com/a/b']], extra: [['숨긴 값']] } },
    b: { type: 'page', properties: { title: [['작업 B']], n: [['2']], notes: [['메모 2']] } },
  })
  rm.collection = { c: rec({ name: [['할 일']], description: [['이번 주 작업']], schema: {
    notes: { name: '메모', type: 'text' },
    n: { name: '점수', type: 'number' },
    title: { name: '이름', type: 'title' },
    url: { name: '링크', type: 'url' },
    extra: { name: '기타', type: 'text' },
  } }) }
  rm.collection_view = {
    v: rec({ type: 'table', name: '기본', format: {} }),
    [OTHER]: rec({ type: 'table', name: '다른 보기', format: { table_properties: [
      { property: 'n', visible: true }, { property: 'title', visible: true }, { property: 'notes', visible: true },
      { property: 'url', visible: false }, { property: 'extra', visible: false },
    ] } }),
  }
  rm.collection_query = { c: {
    v: { collection_group_results: { blockIds: ['a'] } },
    [OTHER]: { collection_group_results: { blockIds: ['b', 'a'] } },
  } }
  return rm
}

test('a separate database page appears once in the parent, as a public link', () => {
  const { body, links } = renderRecordMap(databaseFixture(), ROOT, 'https://demo.notion.site/test')
  assert.equal(body.replace(PLACEHOLDER_RE, ''), '🗂 [할 일](https://demo.notion.site/db)')
  assert.equal(links.length, 1)
  assert.equal(links[0].target.pageId, 'db')
})

test('database root uses its real name and description, default title-first order and URL values', () => {
  const { title, body, links } = renderRecordMap(databaseFixture(), 'db')
  assert.equal(title, '할 일')
  assert.ok(body.startsWith('이번 주 작업\n\n**기본**\n\n| 이름 | 기타 | 링크 | 메모 | 점수 |'))
  assert.ok(body.replace(PLACEHOLDER_RE, '').includes('| 작업 A | 숨긴 값 | <https://github.com/a/b> |  | 0 |'))
  assert.equal(links[0].target.url, 'https://github.com/a/b')
  assert.doesNotMatch(body, /할 일|다른 보기/)
})

test('selected database view determines query order and column visibility, including hidden links', () => {
  const source = 'https://test.notion.site/db?v=' + OTHER.replaceAll('-', '')
  const { body, links } = renderRecordMap(databaseFixture(), 'db', source)
  assert.equal(body, [
    '이번 주 작업', '', '**다른 보기**', '', '| 점수 | 이름 | 메모 |', '| --- | --- | --- |',
    '| 2 | 작업 B | 메모 2 |', '| 0 | 작업 A |  |',
  ].join('\n'))
  assert.equal(links.length, 0)
})

test('incomplete database responses are distinguishable from a real empty result', () => {
  const rm = databaseFixture()
  const view = rm.collection_query.c.v
  view.collection_group_results = { blockIds: [], hasMore: false }
  assert.doesNotMatch(renderRecordMap(rm, 'db').body, /받지 못함|일부만/)
  view.collection_group_results = { blockIds: ['denied', 'a'], hasMore: true }
  const { body } = renderRecordMap(rm, 'db')
  assert.match(body, /읽지 못한 행/)
  assert.match(body, /행 일부만/)
  delete view.collection_group_results
  assert.match(renderRecordMap(rm, 'db').body, /데이터베이스 내용을 받지 못함/)
})

test('inline style whitespace, literal syntax, dates, equations and code survive Markdown', () => {
  const rm = pageWith(['blank', 't', 'd', 'c'], {
    blank: textBlock(''),
    t: { type: 'text', properties: { title: [
      ['한글'], ['텍스트 ', [['b']]], ['본문입니다.'], [' 기울임 ', [['i']]], ['취소', [['s']]], [' &amp; | <x> '],
      ['‣', [['e', 'x^2']]], [' x`y', [['c']]],
    ] } },
    d: { type: 'text', properties: { title: [['‣', [['d', { start_date: '2027-01-01', start_time: '14:30', end_time: '16:00' }]]]] } },
    c: { type: 'code', properties: { language: [['js']], title: [['const x = "```";\n  x * 2']] } },
  })
  const { body } = renderRecordMap(rm, ROOT)
  assert.ok(body.startsWith('한글**텍스트** 본문입니다. *기울임* ~~취소~~ \\&amp; \\| \\<x\\> $x^2$``  x`y ``'))
  assert.ok(body.includes('2027-01-01 14:30 → 16:00'))
  assert.ok(body.endsWith('````js\nconst x = "```";\n  x * 2\n````'))
})

test('columns, nested lists, callouts and synced copies preserve block order', () => {
  const rm = pageWith(['cols', 'call', 'sync', 'ref', 'end'], {
    cols: { type: 'column_list', content: ['left', 'right'] },
    left: { type: 'column', content: ['one', 'two'] },
    right: { type: 'column', content: ['quote'] },
    one: textBlock('처음', 'numbered_list', ['child']),
    child: textBlock('중첩', 'bulleted_list'),
    two: textBlock('둘째', 'numbered_list'),
    quote: textBlock('인용\n둘째 줄', 'quote'),
    call: { type: 'callout', format: { page_icon: '📌' }, content: ['point'] },
    point: textBlock('안내'),
    sync: { type: 'transclusion_container', content: ['copy'] },
    copy: textBlock('동기화'),
    ref: { type: 'transclusion_reference', format: { transclusion_reference_pointer: { id: 'sync' } } },
    end: textBlock('끝'),
  })
  assert.equal(renderRecordMap(rm, ROOT).body, [
    '[열 1]', '', '1. 처음', '', '   - 중첩', '2. 둘째', '', '[열 2]', '', '> 인용', '> 둘째 줄',
    '', '> 📌 안내', '', '동기화', '', '동기화', '', '끝',
  ].join('\n'))
})

test('a synced block cycle stops without dropping later siblings', () => {
  const rm = pageWith(['ref', 'after'], {
    ref: { type: 'transclusion_reference', format: { transclusion_reference_pointer: { id: 'ref' } } },
    after: textBlock('정상'),
  })
  assert.equal(renderRecordMap(rm, ROOT).body, '[순환 블록]\n\n정상')
})
