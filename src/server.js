import { loadConfig, loadServerEnv } from './config.js'

// Reject a missing deployment secret before loading jsdom and the tokenizer.
const settings = loadServerEnv()
const config = loadConfig()
const { createApp } = await import('./app.js')
const { host, port, mcpPath } = settings
const app = createApp({ config, ...settings })

// MCP_PATH may be a secret, so keep it out of the logs
const shownPath = mcpPath === '/mcp' ? mcpPath : '/(MCP_PATH hidden)'

const server = app.listen(port, host, (error) => {
  if (error) {
    console.error('Failed to start server')
    process.exit(1)
  }
  // Actual port, so PORT=0 (any free port) shows where it ended up
  console.log(`notionwebreader MCP server: http://${host}:${server.address().port}${shownPath}`)
  console.log(
    `maxTokens=${config.maxTokens}, timeLimitSeconds=${config.timeLimitSeconds}, ` +
      `allowedSites=${config.allowlist.length}, allowedOrigins=${settings.allowedOrigins.length}`
  )
})
