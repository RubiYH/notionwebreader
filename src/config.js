import { readFileSync } from 'node:fs'

const CONFIG_PATH = new URL('../config.json', import.meta.url)

// Reads config.json once at startup. Edit the file, then restart the server.
export function loadConfig(path = CONFIG_PATH) {
  const raw = JSON.parse(readFileSync(path, 'utf8'))

  // Leave enough room for a title and a warning when a document is incomplete.
  const MIN_TOKENS = 100
  const maxTokens = raw.maxTokens
  if (!Number.isInteger(maxTokens) || maxTokens < MIN_TOKENS) {
    throw new Error(`config.json: maxTokens must be an integer >= ${MIN_TOKENS} (got ${JSON.stringify(maxTokens)})`)
  }

  const timeLimitSeconds = raw.timeLimitSeconds
  if (typeof timeLimitSeconds !== 'number' || !(timeLimitSeconds > 0)) {
    throw new Error(`config.json: timeLimitSeconds must be a positive number (got ${JSON.stringify(timeLimitSeconds)})`)
  }

  if (!Array.isArray(raw.allowlist)) {
    throw new Error('config.json: allowlist must be an array of regex strings')
  }
  const allowlist = raw.allowlist.map((pattern) => {
    try {
      return new RegExp(pattern)
    } catch (e) {
      throw new Error(`config.json: invalid allowlist regex ${JSON.stringify(pattern)}: ${e.message}`)
    }
  })

  return { maxTokens, timeLimitSeconds, allowlist }
}

// "/"-separated segments of letters, digits and - . _ ~ (no empty, "." or ".." segments),
// so Express never reads the path as a route pattern and clients never rewrite it
const MCP_PATH_RE = /^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._~-]+)+$/

function parseOrigins(value) {
  const origins = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  for (const origin of origins) {
    const url = URL.parse(origin)
    // Match the browser's serialized origin exactly. Never accept credentials,
    // paths, wildcards, opaque origins ("null") or multiple origins in one header.
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.origin !== origin || origin.includes('*')) {
      throw new Error('ALLOWED_ORIGINS must contain exact HTTP(S) origins without paths or wildcards')
    }
  }
  return origins
}

/**
 * Reads server settings from environment variables.
 * - HOST and PORT default to 127.0.0.1:3000 locally, 0.0.0.0:10000 on Render
 * - MCP_PATH (default /mcp): set a hard-to-guess path when the server is public
 * - ALLOWED_HOSTS: comma-separated hostnames (no port) accepted in the Host header
 * - ALLOWED_ORIGINS: comma-separated origins. No Origin header is required for server clients.
 */
export function loadServerEnv(env = process.env) {
  const render = env.RENDER === 'true'
  // Lowercase so the SDK's localhost check (exact match) also applies to e.g. "LOCALHOST"
  const host = (env.HOST?.trim() || (render ? '0.0.0.0' : '127.0.0.1')).toLowerCase()

  const rawPort = env.PORT?.trim()
  const port = rawPort ? Number(rawPort) : (render ? 10000 : 3000)
  if (rawPort && (!/^\d{1,5}$/.test(rawPort) || port > 65535)) {
    throw new Error(`PORT must be a whole number from 0 to 65535 (got ${JSON.stringify(env.PORT)})`)
  }

  const lambda =
    env.AWS_LAMBDA_FUNCTION_NAME ||
    env.AWS_LAMBDA_RUNTIME_API ||
    env.AWS_EXECUTION_ENV?.startsWith('AWS_Lambda_') ||
    env.MCP_LAMBDA === '1'
  const mcpPath = env.MCP_PATH || '/mcp'
  if ((lambda || render) && mcpPath.split('/').at(-1).length < 32) {
    throw new Error(`${render ? 'Render' : 'Lambda'} requires MCP_PATH with a random final segment of at least 32 characters`)
  }
  if (!MCP_PATH_RE.test(mcpPath)) {
    // The value is not echoed: it may be a secret
    throw new Error(
      'MCP_PATH must look like /a/b: segments of letters, digits, - . _ ~ with no empty, "." or ".." segment and no trailing "/"'
    )
  }

  const hosts = (env.ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
  if (render && !hosts.length) {
    const hostname = env.RENDER_EXTERNAL_HOSTNAME?.trim().toLowerCase()
    if (!hostname) throw new Error('Render requires RENDER_EXTERNAL_HOSTNAME or ALLOWED_HOSTS')
    hosts.push(hostname)
  }
  for (const h of hosts) {
    // The SDK compares against the URL hostname of the Host header, so anything else never matches
    let hostname
    try {
      hostname = new URL(`http://${h}`).hostname
    } catch {}
    // The SDK compares names exactly, so a wildcard would never match either
    if (hostname !== h || h.endsWith('.') || h.includes('*')) {
      throw new Error(
        'ALLOWED_HOSTS takes plain hostnames: no port, path, wildcard, or trailing dot, IPv6 in brackets like [::1]'
      )
    }
  }
  // An empty list would make the SDK reject every request, so treat it as unset
  const allowedHosts = hosts.length ? hosts : undefined

  return { host, port, mcpPath, allowedHosts, allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS), healthEnabled: !lambda }
}
