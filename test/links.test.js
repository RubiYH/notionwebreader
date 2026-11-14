import { test } from 'node:test'
import assert from 'node:assert/strict'
import { notionPageIdFromUrl, isNotionUrl, makeIsAllowed, classifyTarget } from '../src/links.js'
import { loadConfig } from '../src/config.js'

test('page id is the 32 hex chars at the end, even if the title looks like hex', () => {
  // "7-" title prefix: naive "first 32 hex after removing dashes" would give 7b22b57f…
  assert.equal(
    notionPageIdFromUrl('https://example-team.notion.site/7-0a1b2c3d4e5f60718293a4b5c6d7e8f9?pvs=74'),
    '0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9'
  )
  assert.equal(
    notionPageIdFromUrl('https://example-site.notion.site/11111111222233334444555555555555?pvs=73'),
    '11111111-2222-3333-4444-555555555555'
  )
  assert.equal(
    notionPageIdFromUrl('https://www.notion.so/ws/abc-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  )
})

test('?p= (page opened from a database) wins over the database id', () => {
  assert.equal(
    notionPageIdFromUrl('https://www.notion.so/dbdbdbdb000000000000000000000001?v=ffffffff000000000000000000000002&p=22222222333344445555666666666666'),
    '22222222-3333-4444-5555-666666666666'
  )
})

test('non-Notion or id-less URLs are rejected', () => {
  assert.equal(isNotionUrl('https://github.com/x/y'), false)
  assert.equal(isNotionUrl('https://notion.site.evil.com/11111111222233334444555555555555'), false)
  assert.equal(notionPageIdFromUrl('https://www.notion.so/'), null)
  assert.equal(notionPageIdFromUrl('not a url'), null)
})

test('default config allowlist: github and figma only', () => {
  const isAllowed = makeIsAllowed(loadConfig().allowlist)
  assert.equal(isAllowed('https://github.com/SKTHON-sixthsense/sixthsense-fe'), true)
  assert.equal(isAllowed('https://www.figma.com/design/abc/x'), true)
  assert.equal(isAllowed('https://GITHUB.com/a'), true) // host is lowercased before matching
  assert.equal(isAllowed('https://github.com.evil.com/a'), false)
  assert.equal(isAllowed('https://gist.github.com/a'), false)
  assert.equal(isAllowed('http://169.254.169.254/latest'), false)
  assert.equal(isAllowed('https://example.com'), false)
})

test('user:pass@ addresses are refused even if a loose pattern matches them', () => {
  const loose = makeIsAllowed([/^https:\/\/github\.com/]) // no trailing slash
  assert.equal(loose('https://github.com@169.254.169.254/latest'), false)
  assert.equal(loose('https://user:pw@github.com/a'), false)
  assert.equal(loose('https://github.com/a'), true)
})

test('config rejects limits too small to honor', async () => {
  const { writeFileSync, mkdtempSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const file = join(mkdtempSync(join(tmpdir(), 'nwr-')), 'config.json')
  writeFileSync(file, JSON.stringify({ maxTokens: 20, timeLimitSeconds: 30, allowlist: [] }))
  assert.throws(() => loadConfig(file), /maxTokens must be an integer >= 100/)
  writeFileSync(file, JSON.stringify({ maxTokens: 20000, timeLimitSeconds: 0, allowlist: [] }))
  assert.throws(() => loadConfig(file), /timeLimitSeconds must be a positive number/)
  writeFileSync(file, JSON.stringify({ maxTokens: 20000, timeLimitSeconds: 30, allowlist: ['(unclosed'] }))
  assert.throws(() => loadConfig(file), /invalid allowlist regex/)
})

test('default config: 20000 tokens, 30 seconds', () => {
  const c = loadConfig()
  assert.equal(c.maxTokens, 20000)
  assert.equal(c.timeLimitSeconds, 30)
})

test('classifyTarget: Notion always followable, others only when allowed', () => {
  const isAllowed = makeIsAllowed([/^https:\/\/github\.com\//])
  assert.equal(classifyTarget({ pageId: 'aaaa' }, isAllowed).type, 'notion')
  assert.equal(classifyTarget({ url: 'https://x.notion.site/11111111222233334444555555555555' }, isAllowed).key, 'notion:11111111-2222-3333-4444-555555555555')
  assert.equal(classifyTarget({ url: 'https://github.com/a#readme' }, isAllowed).key, 'web:https://github.com/a')
  assert.equal(classifyTarget({ url: 'https://example.com' }, isAllowed), null)
  assert.equal(classifyTarget({ media: 'https://file.notion.com/x.png' }, isAllowed), null)
})
