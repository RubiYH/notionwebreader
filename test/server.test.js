import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { loadServerEnv } from '../src/config.js'
import { createApp } from '../src/app.js'

// ---- loadServerEnv ----

test('loadServerEnv: defaults match the local setup', () => {
  assert.deepEqual(loadServerEnv({}), {
    host: '127.0.0.1', port: 3000, mcpPath: '/mcp', allowedHosts: undefined, allowedOrigins: [], healthEnabled: true,
  })
})

test('loadServerEnv: reads HOST, PORT, MCP_PATH, ALLOWED_HOSTS', () => {
  const r = loadServerEnv({
    HOST: '0.0.0.0',
    PORT: '8080',
    MCP_PATH: '/mcp/0f3a9c',
    ALLOWED_HOSTS: ' Abc.Lambda-URL.us-west-2.on.aws , localhost,',
    ALLOWED_ORIGINS: ' https://example.org, http://localhost:6274 ',
  })
  assert.deepEqual(r, {
    host: '0.0.0.0',
    port: 8080,
    mcpPath: '/mcp/0f3a9c',
    allowedHosts: ['abc.lambda-url.us-west-2.on.aws', 'localhost'],
    allowedOrigins: ['https://example.org', 'http://localhost:6274'],
    healthEnabled: true,
  })
})

test('loadServerEnv: empty values fall back to defaults', () => {
  const r = loadServerEnv({ HOST: '', PORT: '', MCP_PATH: '', ALLOWED_HOSTS: ' , ' })
  assert.deepEqual(r, loadServerEnv({}))
})

const renderEnv = { RENDER: 'true', RENDER_EXTERNAL_HOSTNAME: 'reader.onrender.com', MCP_PATH: '/mcp/' + 'ab'.repeat(24) }

test('Lambda and Render require a long final segment without disclosing its value', () => {
  for (const env of [{ AWS_LAMBDA_FUNCTION_NAME: 'f' }, { AWS_LAMBDA_RUNTIME_API: 'runtime' },
    { AWS_EXECUTION_ENV: 'AWS_Lambda_nodejs24.x' }, { MCP_LAMBDA: '1' }, renderEnv]) {
    for (const MCP_PATH of [undefined, '', '/mcp', '/mcp/secret', '/' + 'x'.repeat(48) + '/short', '/' + 'a'.repeat(31)]) {
      assert.throws(() => loadServerEnv({ ...env, MCP_PATH }), (e) => /MCP_PATH/.test(e.message) && !e.message.includes('secret'))
    }
    const path = '/mcp/' + 'ab'.repeat(24)
    assert.equal(loadServerEnv({ ...env, MCP_PATH: path }).mcpPath, path)
  }
})

test('Render binds the public port and restricts Host to its assigned hostname unless overridden', () => {
  const settings = loadServerEnv({ ...renderEnv, ALLOWED_HOSTS: ' , ' })
  assert.equal(settings.host, '0.0.0.0')
  assert.equal(settings.port, 10000)
  assert.deepEqual(settings.allowedHosts, ['reader.onrender.com'])
  const custom = loadServerEnv({ ...renderEnv, PORT: '8080', ALLOWED_HOSTS: 'reader.example.org' })
  assert.equal(custom.port, 8080)
  assert.deepEqual(custom.allowedHosts, ['reader.example.org'])
  for (const RENDER_EXTERNAL_HOSTNAME of [undefined, ' ', '*.onrender.com', 'https://reader.onrender.com']) {
    assert.throws(() => loadServerEnv({ ...renderEnv, RENDER_EXTERNAL_HOSTNAME }), /ALLOWED_HOSTS/)
  }
})

test('ALLOWED_ORIGINS accepts serialized origins only', () => {
  for (const ALLOWED_ORIGINS of ['null', '*', 'https://*.example', 'file:///tmp/x', 'https://user@host', 'https://site/path', 'example.org']) {
    assert.throws(() => loadServerEnv({ ALLOWED_ORIGINS }), /ALLOWED_ORIGINS/)
  }
})

test('loadServerEnv: PORT must be a plain whole number', () => {
  for (const PORT of ['abc', '3000.5', '-1', '70000', '0x1F90', '1e3', '+80', '80 80']) {
    assert.throws(() => loadServerEnv({ PORT }), /PORT/, PORT)
  }
  assert.equal(loadServerEnv({ PORT: ' 8080 ' }).port, 8080)
  assert.equal(loadServerEnv({ PORT: ' ' }).port, 3000)
  assert.equal(loadServerEnv({ PORT: '0' }).port, 0) // any free port
})

test('loadServerEnv: HOST is trimmed and lowercased so the localhost check still applies', () => {
  assert.equal(loadServerEnv({ HOST: ' LOCALHOST ' }).host, 'localhost')
})

test('loadServerEnv: MCP_PATH must be a plain path', () => {
  const bad = ['mcp', '/', '//', '/mcp/', '/mcp//abc', '/mcp/.', '/mcp/..', '/mcp/../x', '/mcp/:id', '/mcp/*', '/mcp?x=1', '/mcp/a b', '/mcp/(x)']
  for (const MCP_PATH of bad) {
    assert.throws(() => loadServerEnv({ MCP_PATH }), /MCP_PATH/, MCP_PATH)
  }
  for (const MCP_PATH of ['/mcp/a.b', '/mcp/a~b_c-d', '/a/b/c', '/mcp/..a']) {
    assert.equal(loadServerEnv({ MCP_PATH }).mcpPath, MCP_PATH)
  }
})

test('loadServerEnv: the MCP_PATH error does not echo the (possibly secret) value', () => {
  assert.throws(
    () => loadServerEnv({ MCP_PATH: '/mcp/s3cret/' }),
    (e) => !e.message.includes('s3cret')
  )
})

test('loadServerEnv: ALLOWED_HOSTS takes plain hostnames only', () => {
  for (const ALLOWED_HOSTS of ['example.com:443', '[::1]:8080', '::1', 'abc.on.aws/', 'abc.on.aws.', 'a b.com', '*.example.com']) {
    assert.throws(() => loadServerEnv({ ALLOWED_HOSTS }), /ALLOWED_HOSTS/, ALLOWED_HOSTS)
  }
  assert.deepEqual(loadServerEnv({ ALLOWED_HOSTS: '[::1],127.0.0.1' }).allowedHosts, ['[::1]', '127.0.0.1'])
})

// ---- HTTP ----

const config = { maxTokens: 20000, timeLimitSeconds: 30, allowlist: [] }

async function withApp(opts, fn) {
  const app = createApp({ config, host: '127.0.0.1', mcpPath: '/mcp', ...opts })
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  try {
    await fn(server.address().port)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

// node:http instead of fetch so the Host header can be set freely
function request(port, { method = 'POST', path = '/mcp', host, body, raw, origin, signal } = {}) {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body))
  const headers = { accept: 'application/json, text/event-stream' }
  if (payload) headers['content-type'] = 'application/json'
  if (host) headers.host = host
  if (origin !== undefined) headers.origin = origin
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path, headers, signal }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, type: res.headers['content-type'] ?? '', text }))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
}
const toolsList = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
const pageId = 'ab123456'.repeat(4)
const toolsCall = {
  jsonrpc: '2.0', id: 3, method: 'tools/call',
  params: { name: 'read_notion_page', arguments: { url: 'https://test.notion.site/' + pageId } },
}

test('Render health checks bypass MCP and upstream calls while retaining Host and Origin validation', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  const host = renderEnv.RENDER_EXTERNAL_HOSTNAME
  const health = { host, path: '/health', method: 'GET' }
  await withApp(loadServerEnv(renderEnv), async (port) => {
    for (const method of ['GET', 'HEAD']) {
      const r = await request(port, { ...health, method })
      assert.equal(r.status, 200)
      assert.equal(r.headers['cache-control'], 'no-store')
      assert.match(r.type, /^text\/plain/)
      assert.equal(r.text, method === 'GET' ? 'ok' : '')
    }
    for (const method of ['POST', 'DELETE', 'OPTIONS']) {
      const r = await request(port, { ...health, method, raw: method === 'POST' ? '{' : undefined })
      assert.equal(r.status, 405)
      assert.equal(r.headers.allow, 'GET, HEAD')
    }
    for (const path of ['/HEALTH', '/health/', '/health/extra']) {
      assert.equal((await request(port, { ...health, path })).status, 404)
    }
    assert.equal((await request(port, { ...health, host: 'evil.example' })).status, 403)
    assert.equal((await request(port, { ...health, origin: 'https://evil.example' })).status, 403)
    assert.equal((await request(port, { host, body: initialize })).status, 404)
    assert.equal((await request(port, { host, path: renderEnv.MCP_PATH, body: initialize })).status, 200)
    assert.equal(upstream.mock.callCount(), 0)
  })
})

test('local health checks preserve an existing MCP route at /health, and Lambda keeps the route private', async () => {
  const check = { path: '/health', method: 'GET' }
  await withApp(loadServerEnv({}), async (port) => {
    assert.equal((await request(port, check)).status, 200)
  })
  await withApp(loadServerEnv({ MCP_PATH: '/health' }), async (port) => {
    assert.equal((await request(port, check)).status, 405)
    assert.equal((await request(port, { path: '/health', body: initialize })).status, 200)
  })
  await withApp(loadServerEnv({ MCP_LAMBDA: '1', MCP_PATH: renderEnv.MCP_PATH }), async (port) => {
    assert.equal((await request(port, check)).status, 404)
  })
})

test('Origin is checked before path matching and body parsing for all methods', async () => {
  await withApp({}, async (port) => {
    assert.equal((await request(port, { body: toolsList })).status, 200)
    assert.equal((await request(port, { body: toolsList, origin: 'https://example.org' })).status, 403)
  })
  await withApp({ allowedOrigins: ['https://example.org'] }, async (port) => {
    assert.equal((await request(port, { body: toolsList, origin: 'https://example.org' })).status, 200)
    for (const method of ['POST', 'GET', 'OPTIONS', 'DELETE']) {
      for (const origin of ['null', '', 'https://example.org.evil.test', 'https://example.org:8001', 'http://example.org']) {
        const r = await request(port, { method, origin, raw: method === 'POST' ? '{' : undefined })
        assert.equal(r.status, 403)
        assert.doesNotMatch(r.text, /example.org/)
      }
    }
  })
})

test('upstream page IDs do not leak to the logs or the MCP error', async (t) => {
  const logs = []
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args))
  t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  await withApp({}, async (port) => {
    const r = await request(port, { body: toolsCall })
    assert.equal(JSON.parse(r.text).result.isError, true)
    assert.match(JSON.stringify(logs), /read_notion_page error: notion/)
    assert.doesNotMatch((r.text + JSON.stringify(logs)).replaceAll('-', ''), new RegExp(pageId))
  })
})

test('disconnect and deadline abort the underlying Notion HTTP request', { timeout: 5000 }, async (t) => {
  for (const disconnect of [true, false]) {
    const started = Promise.withResolvers()
    const upstream = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
      started.resolve(signal)
      await once(signal, 'abort')
      signal.throwIfAborted()
    })
    await withApp({ config: { ...config, timeLimitSeconds: disconnect ? 30 : 0.1 } }, async (port) => {
      const ctrl = new AbortController()
      const pending = request(port, { body: toolsCall, signal: ctrl.signal })
      const signal = await started.promise
      const aborted = once(signal, 'abort')
      if (disconnect) {
        ctrl.abort()
        await assert.rejects(pending, { name: 'AbortError' })
      } else {
        assert.match((await pending).text, /제한 시간/)
      }
      await aborted
      assert.equal(upstream.mock.callCount(), 1)
    })
    upstream.mock.restore()
  }
})

test('POST /mcp answers with plain JSON, not an SSE stream', async () => {
  await withApp({}, async (port) => {
    const r = await request(port, { body: initialize })
    assert.equal(r.status, 200)
    assert.match(r.type, /^application\/json/)
    assert.equal(JSON.parse(r.text).result.serverInfo.name, 'notionwebreader')

    const t = await request(port, { body: toolsList })
    assert.equal(t.status, 200)
    assert.deepEqual(
      JSON.parse(t.text).result.tools.map((x) => x.name),
      ['read_notion_page']
    )
  })
})

test('GET and DELETE on the MCP path are 405', async () => {
  await withApp({}, async (port) => {
    assert.equal((await request(port, { method: 'GET' })).status, 405)
    assert.equal((await request(port, { method: 'DELETE' })).status, 405)
  })
})

test('a secret MCP_PATH is the only path that answers, matched exactly', async () => {
  await withApp({ mcpPath: '/mcp/0f3a9c' }, async (port) => {
    assert.equal((await request(port, { path: '/mcp/0f3a9c', body: initialize })).status, 200)
    for (const path of ['/mcp', '/mcp/other', '/MCP/0F3A9C', '/mcp/0F3A9C', '/mcp/0f3a9c/']) {
      assert.equal((await request(port, { path, body: initialize })).status, 404, path)
    }
    assert.equal((await request(port, { method: 'GET', path: '/mcp/0f3a9c' })).status, 405)
    assert.equal((await request(port, { method: 'GET', path: '/MCP/0F3A9C' })).status, 404)
    // Express answers OPTIONS on its own; it must not reveal near-miss paths either
    assert.equal((await request(port, { method: 'OPTIONS', path: '/mcp/0f3a9c' })).status, 200)
    for (const path of ['/MCP/0F3A9C', '/mcp/0f3a9c/', '/mcp']) {
      const r = await request(port, { method: 'OPTIONS', path })
      assert.equal(r.status, 404, `OPTIONS ${path}`)
      assert.match(r.type, /^application\/json/)
    }
  })
})

test('bad request bodies get a JSON-RPC error, never a stack trace or the body in the logs', async () => {
  const logs = []
  const { log, error } = console
  console.log = console.error = (...a) => logs.push(a.join(' '))
  try {
    await withApp({ mcpPath: '/mcp/0f3a9c' }, async (port) => {
      const raw = '{bad-json-MARKER'
      assert.equal((await request(port, { path: '/anything', raw })).status, 404)
      const r = await request(port, { path: '/mcp/0f3a9c', raw })
      assert.equal(r.status, 400)
      assert.match(r.type, /^application\/json/)
      assert.equal(JSON.parse(r.text).error.code, -32700)
      assert.doesNotMatch(r.text, /node_modules|MARKER|at /)
      const big = await request(port, { path: '/mcp/0f3a9c', raw: JSON.stringify({ x: 'MARKER'.repeat(30000) }) })
      assert.equal(big.status, 413)
      assert.equal(JSON.parse(big.text).error.code, -32600)
    })
  } finally {
    console.log = log
    console.error = error
  }
  assert.equal(logs.length, 2)
  assert.ok(logs.every((l) => !l.includes('MARKER') && !l.includes('0f3a9c') && !l.includes('anything')), logs.join('\n'))
})

test('default localhost host rejects other Host headers', async () => {
  await withApp({}, async (port) => {
    assert.equal((await request(port, { body: initialize, host: 'evil.example' })).status, 403)
    assert.equal((await request(port, { body: initialize, host: `localhost:${port}` })).status, 200)
  })
})

test('ALLOWED_HOSTS replaces the localhost check', async () => {
  await withApp({ allowedHosts: ['abc.lambda-url.us-west-2.on.aws'] }, async (port) => {
    assert.equal((await request(port, { body: initialize, host: 'abc.lambda-url.us-west-2.on.aws' })).status, 200)
    assert.equal((await request(port, { body: initialize, host: `127.0.0.1:${port}` })).status, 403)
  })
})

test('host 0.0.0.0 without ALLOWED_HOSTS accepts any Host header', async () => {
  await withApp({ host: '0.0.0.0' }, async (port) => {
    assert.equal((await request(port, { body: initialize, host: 'abc.lambda-url.us-west-2.on.aws' })).status, 200)
  })
})

test('server.js keeps a secret MCP_PATH out of its startup log', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.js', import.meta.url))], {
    // Minimal env so the developer's own HOST, ALLOWED_HOSTS, etc. don't leak in
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', MCP_PATH: '/mcp/s3cretvalue' },
  })
  let out = ''
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 10_000)
      const onData = (d) => {
        out += d
        if (/maxTokens=/.test(out)) {
          clearTimeout(timer)
          resolve()
        }
      }
      child.stdout.on('data', onData)
      child.stderr.on('data', onData)
      child.on('exit', (code) => reject(new Error(`server exited (${code}):\n${out}`)))
    })
  } finally {
    child.kill()
  }
  assert.match(out, /MCP server: http:\/\/127\.0\.0\.1:\d+\/\(MCP_PATH hidden\)/)
  assert.ok(!out.includes('s3cret'), out)
})
