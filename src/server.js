import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js'
import * as z from 'zod'
import { loadConfig } from './config.js'
import { makeIsAllowed } from './links.js'
import { fetchNotionPage } from './notion.js'
import { fetchWebPage } from './web.js'
import { readPublishedNotion, MAX_DEPTH } from './reader.js'

const HOST = process.env.HOST ?? '127.0.0.1'
const PORT = Number(process.env.PORT ?? 3000)

const config = loadConfig()
const isAllowed = makeIsAllowed(config.allowlist)

function buildServer() {
  const server = new McpServer({ name: 'notionwebreader', version: '0.1.0' })

  server.registerTool(
    'read_notion_page',
    {
      title: '웹게시된 노션 페이지 읽기',
      description:
        '웹에 게시된(공개) 노션 페이지 주소를 받아 본문을 텍스트로 돌려줍니다. ' +
        `recursive가 true면 페이지 안의 다른 노션 페이지 링크를 깊이 ${MAX_DEPTH}까지 따라가 함께 읽습니다. ` +
        'read_external_links도 true면 허용된 노션 외 웹사이트(예: GitHub)도 열어서 읽고, false면 그 링크는 그대로 남겨 둡니다. ' +
        '결과는 [문서 N] 단위로 나뉘며, 이미 읽은 페이지로 가는 링크는 "[↩ 문서 N, 이미 읽음]"으로 표시됩니다. ' +
        `전체 결과는 약 ${config.maxTokens}토큰을 넘지 않고, 최대 ${config.timeLimitSeconds}초 안에 돌려줍니다.`,
      inputSchema: {
        url: z.string().describe('웹게시된 노션 페이지 주소 (예: https://<이름>.notion.site/<제목>-<페이지ID>)'),
        recursive: z
          .boolean()
          .default(false)
          .describe(`true면 링크된 다른 노션 페이지도 깊이 ${MAX_DEPTH}까지 읽음`),
        read_external_links: z
          .boolean()
          .default(false)
          .describe('recursive가 true일 때만 적용. true면 허용된 노션 외 웹사이트 링크도 열어서 읽음. false면 링크만 남김'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, recursive, read_external_links }, extra) => {
      const started = Date.now()
      try {
        const result = await readPublishedNotion(url, {
          recursive,
          readExternalLinks: read_external_links,
          maxTokens: config.maxTokens,
          timeLimitMs: config.timeLimitSeconds * 1000,
          signal: extra?.signal, // aborted when the client disconnects
          isAllowed,
          fetchNotion: fetchNotionPage,
          fetchWeb: fetchWebPage,
        })
        console.log(
          `read_notion_page ok: docs=${result.documents} tokens=${result.tokens} skipped=${result.skipped} ` +
            `timedOut=${result.timedOut} failed=${result.failed} truncated=${result.truncated} ${Date.now() - started}ms`
        )
        return { content: [{ type: 'text', text: result.text }] }
      } catch (e) {
        console.log(`read_notion_page error: ${e.message}`)
        return { isError: true, content: [{ type: 'text', text: e.message }] }
      }
    }
  )
  return server
}

const app = createMcpExpressApp({ host: HOST })

// Stateless: a fresh MCP server + transport per request
app.post('/mcp', async (req, res) => {
  const server = buildServer()
  try {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => {
      transport.close()
      server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (error) {
    console.error('Error handling MCP request:', error)
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null })
    }
  }
})

const methodNotAllowed = (req, res) => {
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null })
}
app.get('/mcp', methodNotAllowed)
app.delete('/mcp', methodNotAllowed)

app.listen(PORT, HOST, (error) => {
  if (error) {
    console.error('Failed to start server:', error)
    process.exit(1)
  }
  console.log(`notionwebreader MCP server: http://${HOST}:${PORT}/mcp`)
  console.log(
    `maxTokens=${config.maxTokens}, timeLimitSeconds=${config.timeLimitSeconds}, ` +
      `allowlist=${config.allowlist.map(String).join(' ')}`
  )
})
