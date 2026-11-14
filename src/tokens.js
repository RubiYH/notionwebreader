import { getEncoding } from 'js-tiktoken'

// o200k_base is the tokenizer ChatGPT models use. Other AIs count slightly
// differently, so treat every number from here as an estimate.
export const TOKENIZER = 'o200k_base'
const enc = getEncoding(TOKENIZER)

// js-tiktoken gets quadratically slow on long runs without spaces (Chinese
// text, long IDs): 3K Chinese chars took 5 s. So text is encoded in chunks and
// the counts are added up (cutting can only add a token, never remove one):
// - normal text is cut just before a space once a chunk is MIN_CHUNK long
//   (the tokenizer splits words there anyway, so the count stays exact);
// - a run with no spaces is cut every MAX_RUN chars.
// Each cut depends only on text before it, so a prefix of the text is cut the
// same way — truncateToTokens relies on that.
const MIN_CHUNK = 200
const MAX_RUN = 64

function* chunks(text) {
  let start = 0
  let run = 0 // chars since the last space
  for (let i = 0; i < text.length; i++) {
    const isSpace = /\s/.test(text[i])
    const code = text.charCodeAt(i)
    const lowSurrogate = code >= 0xdc00 && code <= 0xdfff // never split an emoji in half
    if (i > start && !lowSurrogate && ((isSpace && i - start >= MIN_CHUNK) || run >= MAX_RUN)) {
      yield text.slice(start, i)
      start = i
      run = 0
    }
    run = isSpace ? 0 : run + 1
  }
  if (start < text.length) yield text.slice(start)
}

export function countTokens(text) {
  let n = 0
  for (const c of chunks(text)) n += enc.encode(c).length
  return n
}

export function truncateToTokens(text, maxTokens) {
  let out = ''
  let used = 0
  for (const c of chunks(text)) {
    const tokens = enc.encode(c)
    if (used + tokens.length <= maxTokens) {
      out += c
      used += tokens.length
      continue
    }
    // Cut inside this chunk; drop a half character, and re-check the count
    let keep = Math.max(0, maxTokens - used)
    let part = ''
    while (keep > 0) {
      part = enc.decode(tokens.slice(0, keep)).replace(/�+$/, '')
      if (enc.encode(part).length <= maxTokens - used) break
      keep--
      part = ''
    }
    return out + part
  }
  return out
}
