// Reads every link in test-links.json with the real Notion / web fetchers and
// prints one summary line per link. Usage: npm run test:live
import { existsSync, readFileSync } from 'node:fs'
import { loadConfig } from '../src/config.js'
import { makeIsAllowed } from '../src/links.js'
import { fetchNotionPage } from '../src/notion.js'
import { fetchWebPage } from '../src/web.js'
import { readPublishedNotion } from '../src/reader.js'

const FILE = new URL('../test-links.json', import.meta.url)
if (!existsSync(FILE)) {
  console.error('test-links.json이 없어요. test-links.example.json을 복사해 만들고 링크를 넣어 주세요.')
  process.exit(1)
}

const links = JSON.parse(readFileSync(FILE, 'utf8'))
const config = loadConfig()
const isAllowed = makeIsAllowed(config.allowlist)
// Distinct "already read" targets (each also appears again in the link list)
const backRefs = (text) => new Set(text.match(/\[↩ 문서 \d+, 이미 읽음\]/g)).size

for (const { name, url, recursive = false, read_external_links = false } of links) {
  if (!url) {
    console.log(`- ${name} | 링크 없음, 건너뜀`)
    continue
  }
  const started = Date.now()
  try {
    const r = await readPublishedNotion(url, {
      recursive,
      readExternalLinks: read_external_links,
      maxTokens: config.maxTokens,
      timeLimitMs: config.timeLimitSeconds * 1000,
      isAllowed,
      fetchNotion: fetchNotionPage,
      fetchWeb: fetchWebPage,
    })
    console.log(
      `✔ ${name} | 문서 ${r.documents} | 토큰 ${r.tokens}/${config.maxTokens} | 이미 읽음 ${backRefs(r.text)} | ` +
        `읽지 못함 ${r.failed} | 읽지 않음(토큰) ${r.skipped} | 읽지 않음(시간) ${r.timedOut}` +
        `${r.truncated ? ' | 잘림' : ''} | ${Date.now() - started}ms`
    )
  } catch (e) {
    console.log(`✖ ${name} | 에러: ${e.message} | ${Date.now() - started}ms`)
  }
}
