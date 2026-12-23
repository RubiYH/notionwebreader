import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { hostHeaderValidation, localhostHostValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js'
import express from 'express'
import * as z from 'zod'
import { makeIsAllowed } from './links.js'
import { fetchNotionPage } from './notion.js'
import { fetchWebPage } from './web.js'
import { readPublishedNotion, ReaderError, MAX_DEPTH } from './reader.js'

function buildServer(config, isAllowed, connectionSignal) {
  const server = new McpServer({ name: 'notionwebreader', version: '0.1.0' })

  server.registerTool(
    'read_notion_page',
    {
      title: '웹게시된 노션 페이지 읽기',
      description:
        '웹에 게시된(공개) 노션 페이지의 본문을 블록 순서대로 Markdown으로 돌려줍니다. 링크는 본문에, 표는 행과 열로 표시합니다. ' +
        '전체 페이지 데이터베이스는 부모 페이지에서 링크로 표시됩니다. 해당 링크를 직접 읽거나 재귀 탐색하면 표를 확인할 수 있습니다. ' +
        `recursive가 true면 페이지 안의 다른 노션 페이지 링크를 깊이 ${MAX_DEPTH}까지 따라가 함께 읽습니다. ` +
        'read_external_links도 true면 허용된 노션 외 웹사이트(예: GitHub)도 열어서 읽고, false면 그 링크는 그대로 남겨 둡니다. ' +
        '재귀 탐색 결과는 [문서 N] 단위로 나뉘며, 이미 읽은 페이지로 가는 링크는 "[↩ 문서 N, 이미 읽음]"으로 표시됩니다. ' +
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
          signal: extra?.signal ? AbortSignal.any([connectionSignal, extra.signal]) : connectionSignal,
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
        // Upstream errors can include page IDs, signed URLs and headers.
        const code = connectionSignal.aborted ? 'disconnected' : e instanceof ReaderError ? e.code : 'internal'
        console.log(`read_notion_page error: ${code} ${Date.now() - started}ms`)
        const text = e instanceof ReaderError ? e.message : '페이지를 처리하지 못했어요.'
        return { isError: true, content: [{ type: 'text', text }] }
      }
    }
  )
  return server
}

/**
 * Builds the Express app that serves MCP over Streamable HTTP at `mcpPath`.
 *
 * Host header checks come from the SDK: with `allowedHosts` only those hostnames pass;
 * without it, a localhost `host` allows only localhost, and 0.0.0.0 allows any.
 */
export function createApp({ config, host = '127.0.0.1', mcpPath, allowedHosts, allowedOrigins = [], healthEnabled = true }) {
  const isAllowed = makeIsAllowed(config.allowlist)
  // Keep the SDK's Host checks but reject untrusted requests before parsing JSON.
  const app = express()
  app.disable('x-powered-by')
  if (allowedHosts) app.use(hostHeaderValidation(allowedHosts))
  else if (['127.0.0.1', 'localhost', '::1'].includes(host)) app.use(localhostHostValidation())
  app.use((req, res, next) => {
    const origin = req.headers.origin
    if (origin !== undefined && !allowedOrigins.includes(origin)) {
      return res.status(403).json(rpcError(-32000, 'Forbidden'))
    }
    if (req.path === mcpPath) return next()
    // Render and external monitors only need HTTP liveness. Skip body parsing and MCP.
    if (healthEnabled && req.path === '/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return res.set('Allow', 'GET, HEAD').status(405).end()
      }
      return res.set('Cache-Control', 'no-store').type('text/plain').end('ok')
    }
    return res.status(404).json(rpcError(-32000, 'Not found'))
  })
  app.use(express.json({ limit: '100kb', inflate: false }))

  // Stateless: a fresh MCP server + transport per request.
  // JSON responses (not SSE) so buffering proxies like Lambda return them whole.
  app.post(mcpPath, async (req, res) => {
    const connection = new AbortController()
    const server = buildServer(config, isAllowed, connection.signal)
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.once('close', () => {
        if (!res.writableFinished) connection.abort()
        server.close().catch(() => {})
      })
      if (res.destroyed) return
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch {
      console.error('Error handling MCP request')
      if (!res.headersSent) {
        res.status(500).json(rpcError(-32603, 'Internal server error'))
      }
    }
  })

  app.options(mcpPath, (req, res) => res.set('Allow', 'POST, OPTIONS').sendStatus(200))
  app.use((req, res) => res.set('Allow', 'POST, OPTIONS').status(405).json(rpcError(-32000, 'Method not allowed.')))

  // Replaces Express's default error page, which shows a stack trace and logs the raw body.
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.destroy()
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500
    console.log(`request error: ${status}`)
    const body =
      err.type === 'entity.parse.failed'
        ? rpcError(-32700, 'Parse error')
        : status < 500
          ? rpcError(-32600, 'Invalid request')
          : rpcError(-32603, 'Internal server error')
    res.status(status).json(body)
  })

  return app
}

const rpcError = (code, message) => ({ jsonrpc: '2.0', error: { code, message }, id: null })
