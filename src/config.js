import { readFileSync } from 'node:fs'

const CONFIG_PATH = new URL('../config.json', import.meta.url)

// Reads config.json once at startup. Edit the file, then restart the server.
export function loadConfig(path = CONFIG_PATH) {
  const raw = JSON.parse(readFileSync(path, 'utf8'))

  // The summary header alone takes ~45 tokens, so tiny limits can't be honored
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
