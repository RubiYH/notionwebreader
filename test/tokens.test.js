import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getEncoding } from 'js-tiktoken'
import { countTokens, truncateToTokens } from '../src/tokens.js'

test('long text without spaces is counted fast (was 5 s for 3K Chinese chars)', () => {
  const chinese = '今天天气很好我们去公园散步'.repeat(800) // 10K chars
  const noSpaces = 'a'.repeat(40_000)
  const t = Date.now()
  assert.ok(countTokens(chinese) > 0)
  assert.ok(countTokens(noSpaces) > 0)
  assert.ok(Date.now() - t < 2000, `took ${Date.now() - t}ms`)
})

test('chunked count stays close to the exact count for normal text', () => {
  const text = '오늘은 날씨가 좋아서 산책을 했다. The quick brown fox jumps over the lazy dog. '.repeat(200)
  const exact = getEncoding('o200k_base').encode(text).length
  const chunked = countTokens(text)
  assert.ok(chunked >= exact && chunked <= exact * 1.02, `exact ${exact}, chunked ${chunked}`)
})

test('truncated text never counts above the limit', () => {
  const samples = [
    '가나다라마바사 아자차카 타파하 '.repeat(300),
    '今天天气很好'.repeat(500),
    'x'.repeat(5000),
    '😀 emoji 🎉 mixed 텍스트 '.repeat(200),
  ]
  for (const s of samples) {
    for (const n of [1, 7, 50, 333, 1000]) {
      const cut = truncateToTokens(s, n)
      assert.ok(countTokens(cut) <= n, `limit ${n}: got ${countTokens(cut)}`)
      assert.ok(s.startsWith(cut))
      assert.ok(!cut.includes('�'))
    }
  }
  assert.equal(truncateToTokens('short', 100), 'short')
})
