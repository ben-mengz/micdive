/**
 * The model behind the agent. The agent talks to a small endpoint on 127.0.0.1; this passes the request on with the
 * key, in the dialect of the service. So the key stays here, and services that refuse a parameter still work.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

const BODY_LIMIT = 64 * 1024 * 1024
const MAX_CORRECTIONS = 4

export const PRESETS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  hu: 'https://llm3-compute.cms.hu-berlin.de/v1', // inside the network of Humboldt-Universität only
  ollama: 'http://127.0.0.1:11434/v1',
  lmstudio: 'http://127.0.0.1:1234/v1',
  custom: '',
}

/** Ways to say "answer without thinking first"; a click must not wait for it. Which one a service knows is found by trying. */
export const THINKING = {
  none: {},
  template: { chat_template_kwargs: { enable_thinking: false } }, // vLLM, SGLang
  switch: { enable_thinking: false }, // Alibaba Cloud
  type: { thinking: { type: 'disabled' } }, // DeepSeek, Zhipu, Moonshot, Volcengine
  effortNone: { reasoning_effort: 'none' }, // OpenAI, Gemini, Ollama
  effortMinimal: { reasoning_effort: 'minimal' },
  effortLow: { reasoning_effort: 'low' },
}

export function baseUrl(model) {
  const url = (model.baseUrl || PRESETS[model.preset] || '').trim().replace(/\/+$/, '')
  return url.replace(/\/chat\/completions$/, '')
}

export function headers(url, key) {
  const result = { 'content-type': 'application/json' }
  if (key) result.authorization = `Bearer ${key}`
  if (key && new URL(url).hostname === 'api.anthropic.com') Object.assign(result, { 'x-api-key': key, 'anthropic-version': '2023-06-01' })
  return result
}

/** What to change after a refusal, or undefined if the message names nothing that can be changed. */
export function correction(message, body) {
  if ('max_tokens' in body && /max_completion_tokens/.test(message)) return { rename: 'max_tokens' }
  const names = ['temperature', 'response_format', 'stream_options', 'reasoning_effort', 'chat_template_kwargs', 'enable_thinking', 'thinking', 'max_tokens']
  const name = names.find((candidate) => candidate in body && new RegExp(`\\b${candidate}\\b`).test(message))
  return name && { drop: name }
}

export function correct(body, corrections) {
  const result = { ...body }
  for (const { rename, drop } of corrections) {
    if (rename && rename in result) {
      result.max_completion_tokens = result[rename]
      delete result[rename]
    }
    if (drop) delete result[drop]
  }
  return result
}

/** Sends a chat request and learns from refusals. `corrections` is kept by the caller and grows. */
export async function chat({ url, key, thinking = 'none', corrections = [], fetch, signal }, body) {
  for (;;) {
    const sent = correct({ ...body, ...THINKING[thinking] }, corrections)
    const response = await fetch(`${url}/chat/completions`, { method: 'POST', headers: headers(url, key), body: JSON.stringify(sent), signal })
    if (response.status !== 400 && response.status !== 422) return response
    const text = await response.text()
    const next = corrections.length < MAX_CORRECTIONS && correction(text, sent)
    if (!next) return new Response(text, { status: response.status, headers: { 'content-type': 'application/json' } })
    corrections.push(next)
  }
}

export function errorText(status, text) {
  let message = text
  try {
    const body = JSON.parse(text)
    const error = Array.isArray(body) ? body[0]?.error : body.error
    message = error?.message ?? (typeof error === 'string' ? error : undefined) ?? body.message ?? body.detail ?? text
  } catch { /* not JSON */ }
  message = String(typeof message === 'string' ? message : JSON.stringify(message)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
  return `HTTP ${status}${message ? `: ${message}` : ''}`
}

export async function listModels({ url, key, fetch }) {
  const response = await fetch(`${url}/models`, { headers: headers(url, key), signal: AbortSignal.timeout(15000) })
  const text = await response.text()
  if (!response.ok) throw new Error(errorText(response.status, text))
  return (JSON.parse(text).data ?? []).map((item) => item.id).filter((id) => typeof id === 'string').sort()
}

// ui/model-check.png: a red disc on a screen-like picture
export const CHECK = { width: 1400, height: 700, x: 1050, y: 490 }
const NEAR = 0.05

/** Which kind of position the model gave for the disc: 'pixel', 'normalized', or undefined if it is neither. */
export function readPosition(answer) {
  const match = /(\d+(?:\.\d+)?)\s*[,，\s]\s*(\d+(?:\.\d+)?)/.exec(answer.replace(/<think>[\s\S]*?<\/think>/g, ''))
  if (!match) return undefined
  const [x, y] = [Number(match[1]), Number(match[2])]
  const near = (width, height) => Math.abs(x / width - CHECK.x / CHECK.width) < NEAR && Math.abs(y / height - CHECK.y / CHECK.height) < NEAR
  if (near(CHECK.width, CHECK.height)) return 'pixel'
  if (near(1000, 1000)) return 'normalized'
  return undefined
}

/**
 * Tries the model as the agent will use it: does it see, how does it give positions, can it answer without thinking.
 * @returns `{ thinking, coordSpace, sees, seconds, thinks }`
 */
export async function checkModel({ url, key, name, image, fetch }) {
  const body = {
    model: name,
    temperature: 0.1,
    max_tokens: 2000,
    messages: [{
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${image.toString('base64')}` } },
        { type: 'text', text: `This screenshot is ${CHECK.width} pixels wide and ${CHECK.height} pixels high. Where would you click to hit the centre of the red disc? Answer with the two numbers only, as: x, y` },
      ],
    }],
  }
  let best
  let refusal
  for (const thinking of ['template', 'switch', 'type', 'effortNone', 'effortMinimal', 'effortLow', 'none']) {
    const started = performance.now()
    const corrections = []
    const response = await chat({ url, key, thinking, corrections, fetch, signal: AbortSignal.timeout(90000) }, body)
    const text = await response.text()
    if (!response.ok) {
      refusal ??= errorText(response.status, text)
      if (response.status === 400 || response.status === 422) continue // perhaps only this way of asking
      throw new Error(errorText(response.status, text))
    }
    const seconds = (performance.now() - started) / 1000
    const reply = JSON.parse(text)
    const message = reply.choices?.[0]?.message ?? {}
    const answer = typeof message.content === 'string' ? message.content : ''
    const thinks = Boolean(message.reasoning_content || message.reasoning || /<think>/.test(answer)
      || reply.usage?.completion_tokens_details?.reasoning_tokens > 0)
    const kept = !corrections.some(({ drop }) => drop && drop in THINKING[thinking])
    const result = { thinking: kept ? thinking : 'none', coordSpace: readPosition(answer), sees: readPosition(answer) !== undefined, seconds, thinks, answer: answer.slice(0, 200) }
    if (!best || (best.thinks && (!thinks || seconds < best.seconds))) best = result
    if (!thinks) break
  }
  if (!best) throw new Error(refusal)
  return best
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new Error('request too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** The endpoint for the agent. `target` as for `chat`; `hear(wav)` returns the text of a recording, if a service recognises speech. */
export async function startModelEndpoint(target, hear) {
  const token = randomBytes(24).toString('base64url')
  const expected = Buffer.from(`Bearer ${token}`)
  const corrections = []
  const server = createServer(async (request, response) => {
    const given = Buffer.from(request.headers.authorization ?? '')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return response.writeHead(401).end()
    if (request.method === 'POST' && request.url === '/v1/audio/transcriptions' && hear) {
      const [status, answer] = await readBody(request).then(hear).then((text) => [200, { text }], (error) => [502, { error: { message: error.cause?.message ?? error.message } }])
      return response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer))
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
    const abort = new AbortController()
    response.on('close', () => abort.abort())
    try {
      const upstream = await chat({ ...target, corrections, signal: abort.signal }, JSON.parse((await readBody(request)).toString('utf8')))
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' })
      for await (const chunk of upstream.body) response.write(chunk)
      response.end()
    } catch (error) {
      if (response.destroyed) return
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: `The model cannot be reached: ${error.cause?.message ?? error.message}` } }))
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    token,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
