import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readPublishedNotion } from '../src/reader.js'
import { placeholder, renderRecordMap } from '../src/notion.js'
import { makeIsAllowed } from '../src/links.js'
import { countTokens } from '../src/tokens.js'

// Fake Notion pages: id → { title, text, links: [target...] }.
// Each link becomes "<label><placeholder>" in the body, like notion.js does.
const id = (n) => `${String(n).repeat(8)}-0000-0000-0000-000000000000`.slice(0, 36)
const url = (n) => `https://x.notion.site/${id(n).replace(/-/g, '')}`

function fakeNotion(pages) {
  const calls = []
  const fetchNotion = async (pageId) => {
    calls.push(pageId)
    const p = pages[pageId]
    if (p?.delayMs) await new Promise((r) => setTimeout(r, p.delayMs))
    if (!p) throw new Error('Notion page not found')
    const links = p.links.map((target, i) => ({ kind: target.pageId ? '페이지 멘션' : '링크', label: `L${i}`, target }))
    const body = [p.text ?? `${p.title} 본문`, ...links.map((l, i) => `${l.label}${placeholder(i)}`)].join('\n')
    return { title: p.title, body, links, url: `https://www.notion.so/${pageId}` }
  }
  return { fetchNotion, calls }
}

const noWeb = async () => assert.fail('web should not be fetched')
const isAllowed = makeIsAllowed([/^https:\/\/github\.com\//, /^https:\/\/(www\.)?figma\.com\//])
const opts = (extra) => ({ maxTokens: 20000, timeLimitMs: 30_000, isAllowed, fetchWeb: noWeb, ...extra })

test('recursive: false reads only the given page', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }] },
    [id(2)]: { title: 'B', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion }))
  assert.equal(r.documents, 1)
  assert.deepEqual(calls, [id(1)])
  assert.equal(r.text, '# [A](' + url(1) + ')\n\nA 본문\nL0')
  assert.doesNotMatch(r.text, /문서 \d|예상 토큰|notionwebreader|링크·임베드/)
  assert.equal(r.tokens, countTokens(r.text))
})

test('A ↔ B cycle: B\'s link back to A is replaced, not read again', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }] },
    [id(2)]: { title: 'B', links: [{ pageId: id(1) }] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true }))
  assert.deepEqual(calls, [id(1), id(2)])
  assert.match(r.text, /L0 → \[문서 2\]/) // in A
  assert.match(r.text, /# \[문서 2\] \[B\]\(.*\)\n\(문서 1에서 링크됨\)/)
  assert.match(r.text, /L0 \[↩ 문서 1, 이미 읽음\]/) // in B
})

test('depth limit 2: A → B → C is read, C → D is not', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }] },
    [id(2)]: { title: 'B', links: [{ pageId: id(3) }] },
    [id(3)]: { title: 'C', links: [{ pageId: id(4) }] },
    [id(4)]: { title: 'D', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true }))
  assert.deepEqual(calls, [id(1), id(2), id(3)])
  assert.equal(r.documents, 3)
  assert.doesNotMatch(r.text, /# \[문서 4\]/)
})

test('breadth-first: all depth-1 links before depth-2, forward links point ahead', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }, { pageId: id(3) }] },
    [id(2)]: { title: 'B', links: [{ pageId: id(4) }, { pageId: id(3) }] },
    [id(3)]: { title: 'C', links: [] },
    [id(4)]: { title: 'D', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true }))
  assert.deepEqual(calls, [id(1), id(2), id(3), id(4)])
  // In B (doc 2): link to C (doc 3, read after B) is a forward reference
  assert.match(r.text, /\[문서 2\] \[B\][\s\S]*L1 → \[문서 3\]/)
})

test('allowlisted sites are read, others are left alone, failures are marked', async () => {
  const { fetchNotion } = fakeNotion({
    [id(1)]: {
      title: 'A',
      links: [{ url: 'https://github.com/a/b' }, { url: 'https://www.figma.com/design/X' }, { url: 'https://example.com/' }],
    },
  })
  const webCalls = []
  const fetchWeb = async (u) => {
    webCalls.push(u)
    if (u.includes('figma')) return { ok: false, reason: 'HTTP 403' }
    return { ok: true, title: 'README', body: '깃허브 본문', url: u }
  }
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, fetchWeb, recursive: true, readExternalLinks: true }))
  assert.deepEqual(webCalls, ['https://github.com/a/b', 'https://www.figma.com/design/X'])
  assert.match(r.text, /L0 → \[문서 2\]/)
  assert.match(r.text, /\[문서 2\] \[README\]\(.*\) \(웹페이지\)/)
  assert.match(r.text, /L1 \[읽지 못함: HTTP 403\]/)
  assert.match(r.text, /L2\n/) // example.com: no annotation
})

test('read_external_links false (default): allowlisted sites are left as plain links, Notion links still followed', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ url: 'https://github.com/a/b' }, { pageId: id(2) }] },
    [id(2)]: { title: 'B', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true })) // fetchWeb would fail the test
  assert.deepEqual(calls, [id(1), id(2)])
  assert.equal(r.documents, 2)
  assert.match(r.text, /L0\n/) // GitHub link: no annotation
  assert.match(r.text, /L1 → \[문서 2\]/)
})

test('a linked page exceeding the entire budget is skipped while later siblings are read', async () => {
  const big = '내용 '.repeat(3000)
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }, { pageId: id(3) }] },
    [id(2)]: { title: 'B', text: big, links: [] },
    [id(3)]: { title: 'C', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true, maxTokens: 1000 }))
  assert.equal(r.documents, 2)
  assert.deepEqual(calls, [id(1), id(2), id(3)])
  assert.match(r.text, /L0 \[읽지 않음: 토큰 한도\]/)
  assert.match(r.text, /L1 → \[문서 2\]/)
  assert.match(r.text, /C 본문/)
  assert.equal(r.skipped, 1)
  assert.ok(r.tokens <= 1000)
})

test('a cumulative token limit stops reading and marks the remaining links', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', text: 'a '.repeat(600), links: [{ pageId: id(2) }, { pageId: id(3) }] },
    [id(2)]: { title: 'B', text: 'b '.repeat(600), links: [] },
    [id(3)]: { title: 'C', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true, maxTokens: 1000 }))
  assert.equal(r.documents, 1)
  assert.deepEqual(calls, [id(1), id(2)])
  assert.match(r.text, /L0 \[읽지 않음: 토큰 한도\]/)
  assert.match(r.text, /L1 \[읽지 않음: 토큰 한도\]/)
  assert.match(r.text, /토큰 한도 때문에 읽지 않은 링크: 2개/)
  assert.ok(r.tokens <= 1000)
})

test('links that are never followed do not eat the budget estimate', async () => {
  // A has 400 links to a site outside the allowlist, plus one link to B
  const pages = {
    [id(1)]: { title: 'A', links: [...Array.from({ length: 400 }, (_, i) => ({ url: `https://example.com/${i}` })), { pageId: id(2) }] },
    [id(2)]: { title: 'B', links: [] },
  }
  const full = await readPublishedNotion(url(1), opts({ fetchNotion: fakeNotion(pages).fetchNotion, recursive: true }))
  assert.equal(full.documents, 2)
  // A budget just above what both pages really need must still fit B
  const r = await readPublishedNotion(url(1), opts({ fetchNotion: fakeNotion(pages).fetchNotion, recursive: true, maxTokens: full.tokens + 100 }))
  assert.equal(r.documents, 2)
  assert.equal(r.skipped, 0)
})

test('a first page bigger than the budget is cut and marked', async () => {
  const { fetchNotion } = fakeNotion({ [id(1)]: { title: 'A', text: '아주 긴 내용 '.repeat(5000), links: [] } })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, maxTokens: 500 }))
  assert.equal(r.truncated, true)
  assert.match(r.text, /…\(여기서 잘림: 토큰 한도 500\)$/)
  assert.ok(countTokens(r.text) <= 500, `got ${countTokens(r.text)} tokens`)
})

test('time limit: a slow page stops the reading, what was read is returned, the rest are marked', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }, { pageId: id(3) }] },
    [id(2)]: { title: 'B', links: [], delayMs: 500 },
    [id(3)]: { title: 'C', links: [] },
  })
  const started = Date.now()
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true, timeLimitMs: 150 }))
  assert.ok(Date.now() - started < 400, `waited ${Date.now() - started}ms`) // did not wait for B
  assert.deepEqual(calls, [id(1), id(2)]) // C never started
  assert.equal(r.documents, 1)
  assert.equal(r.timedOut, 2)
  assert.match(r.text, /L0 \[읽지 않음: 시간 한도\]/)
  assert.match(r.text, /L1 \[읽지 않음: 시간 한도\]/)
  assert.match(r.text, /시간 한도\(0\.2초\) 때문에 읽지 않은 링크: 2개/)
})

test('time limit on the first page is an error', async () => {
  const { fetchNotion } = fakeNotion({ [id(1)]: { title: 'A', links: [], delayMs: 300 } })
  await assert.rejects(readPublishedNotion(url(1), opts({ fetchNotion, timeLimitMs: 50 })), /제한 시간\(0\.1초\) 안에/)
})

test('caller disconnect (signal) stops the reading', async () => {
  const { fetchNotion, calls } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(2) }, { pageId: id(3) }] },
    [id(2)]: { title: 'B', links: [], delayMs: 300 },
    [id(3)]: { title: 'C', links: [] },
  })
  const ctrl = new AbortController()
  setTimeout(() => ctrl.abort(), 50)
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true, signal: ctrl.signal }))
  assert.deepEqual(calls, [id(1), id(2)])
  assert.equal(r.documents, 1)
})

test('bad input and unreadable root page give clear errors', async () => {
  const { fetchNotion } = fakeNotion({})
  await assert.rejects(readPublishedNotion('https://github.com/a', opts({ fetchNotion })), /노션 페이지 주소가 아니에요/)
  await assert.rejects(readPublishedNotion(url(9), opts({ fetchNotion })), /웹에 게시된 페이지인지/)
})

test('an unreadable linked Notion page is marked, reading continues', async () => {
  const { fetchNotion } = fakeNotion({
    [id(1)]: { title: 'A', links: [{ pageId: id(8) }, { pageId: id(2) }] },
    [id(2)]: { title: 'B', links: [] },
  })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, recursive: true }))
  assert.match(r.text, /L0 \[읽지 못함: Notion page not found\]/)
  assert.match(r.text, /L1 → \[문서 2\]/)
})

test('a public child link is kept in place once and passed to recursive reads', async () => {
  const calls = []
  const fetchNotion = async (pageId, signal, sourceUrl) => {
    calls.push(sourceUrl)
    const page = { id: pageId, type: 'page', properties: { title: [['첫 문서']] }, content: [id(2)] }
    const child = { id: id(2), type: 'page', properties: { title: [['둘째 문서']] } }
    return renderRecordMap({ block: { [id(1)]: page, [id(2)]: child } }, pageId, sourceUrl)
  }
  const page = await readPublishedNotion(url(1), opts({ fetchNotion }))
  assert.equal(page.text, '# [첫 문서](' + url(1) + ')\n\n📄 [둘째 문서](' + url(2) + ')')
  const all = await readPublishedNotion(url(1), opts({ recursive: true, fetchNotion }))
  assert.deepEqual(calls, [url(1), url(1), url(2)])
  assert.ok(all.text.includes('📄 [둘째 문서](' + url(2) + ') → [문서 2]'))
  assert.ok(all.text.includes('# [문서 2] [둘째 문서](' + url(2) + ')'))
  assert.doesNotMatch(all.text, /[]|링크·임베드·이미지 목록|예상 토큰/)
})

test('clipping never returns a partial table record', async () => {
  const table = '| 항목 | 금액 |\n| --- | --- |\n| 정상 | 123 |\n| 미완성 | ' + '23456789'.repeat(300) + ' |'
  const { fetchNotion } = fakeNotion({ [id(1)]: { title: '예산', text: table, links: [] } })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, maxTokens: 125 }))
  assert.ok(r.text.includes('| 정상 | 123 |'))
  assert.doesNotMatch(r.text, /미완성|23456/)
  assert.equal(r.truncated, true)
  assert.equal(r.tokens, countTokens(r.text))
  assert.ok(r.tokens <= 125)
})

test('clipping closes a variable-length code fence before the warning', async () => {
  const code = '````md\n```\n' + 'word '.repeat(200) + '\n````'
  const { fetchNotion } = fakeNotion({ [id(1)]: { title: 'code', text: code, links: [] } })
  const r = await readPublishedNotion(url(1), opts({ fetchNotion, maxTokens: 100 }))
  assert.match(r.text, /\n````\n\n…\(여기서 잘림: 토큰 한도 100\)$/)
  assert.ok(r.tokens <= 100)
})
