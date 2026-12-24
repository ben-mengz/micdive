import assert from 'node:assert/strict'
import { test } from 'node:test'
import { baseUrl, chat, checkModel, correction, errorText, readPosition, startModelEndpoint } from '../src/model.mjs'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const answer = (content, more = {}) => json({ choices: [{ message: { content, ...more } }] })

/** A service that answers through `reply(body)` and keeps what it was sent. */
function service(reply) {
  const sent = []
  return { sent, fetch: async (url, init) => { sent.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return reply(sent.at(-1).body) } }
}

test('positions: pixels, 0 to 1000, neither', () => {
  assert.equal(readPosition('1050, 490'), 'pixel')
  assert.equal(readPosition('(748,699)'), 'normalized')
  assert.equal(readPosition('<think>1050, 490?</think> 10, 10'), undefined)
  assert.equal(readPosition('I cannot see images.'), undefined)
})

test('address: preset, own address, full path pasted', () => {
  assert.equal(baseUrl({ preset: 'openai', baseUrl: '' }), 'https://api.openai.com/v1')
  assert.equal(baseUrl({ preset: 'openai', baseUrl: 'http://proxy/v1/' }), 'http://proxy/v1')
  assert.equal(baseUrl({ preset: 'custom', baseUrl: 'http://x/v1/chat/completions' }), 'http://x/v1')
  assert.equal(baseUrl({ preset: 'custom', baseUrl: '' }), '')
})

test('a refused parameter is changed and the request repeated', async () => {
  const { sent, fetch } = service((body) => {
    if ('max_tokens' in body) return json({ error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } }, 400)
    if ('temperature' in body) return json({ error: { message: "'temperature' does not support 0.1" } }, 400)
    return answer('ok')
  })
  const corrections = []
  const response = await chat({ url: 'http://x', corrections, fetch }, { max_tokens: 5, temperature: 0.1 })
  assert.equal(response.status, 200)
  assert.deepEqual(sent.at(-1).body, { max_completion_tokens: 5 })
  await chat({ url: 'http://x', corrections, fetch }, { max_tokens: 5, temperature: 0.1 })
  assert.equal(sent.length, 4) // learned: the second request needs no repetition
})

test('an error that names nothing changeable is passed on', async () => {
  assert.equal(correction('model not found', { temperature: 1 }), undefined)
  const { fetch } = service(() => json({ error: { message: 'model not found' } }, 400))
  const response = await chat({ url: 'http://x', fetch }, { temperature: 1 })
  assert.equal(errorText(response.status, await response.text()), 'HTTP 400: model not found')
})

test('test of a model finds how to switch the thinking off', async () => {
  const { sent, fetch } = service((body) => (body.enable_thinking === false ? answer('750, 700') : answer('750, 700', { reasoning_content: 'hm' })))
  const result = await checkModel({ url: 'http://x', name: 'm', image: Buffer.from('x'), fetch })
  assert.deepEqual([result.thinking, result.thinks, result.sees, result.coordSpace], ['switch', false, true, 'normalized'])
  assert.equal(sent.length, 2)
})

test('test of a model: a wrong key ends it, a strict service is asked plainly', async () => {
  const denied = service(() => json({ error: { message: 'bad key' } }, 401))
  await assert.rejects(checkModel({ url: 'http://x', name: 'm', image: Buffer.from('x'), fetch: denied.fetch }), /HTTP 401: bad key/)
  const strict = service((body) => (Object.keys(body).length > 4 ? json({ error: 'extra fields not permitted' }, 422) : answer('1050,490')))
  const result = await checkModel({ url: 'http://x', name: 'm', image: Buffer.from('x'), fetch: strict.fetch })
  assert.deepEqual([result.thinking, result.coordSpace], ['none', 'pixel'])
})

test('endpoint for the agent: own token inside, the key only outside', async () => {
  const { sent, fetch: upstream } = service(() => answer('hello'))
  const endpoint = await startModelEndpoint({ url: 'http://x', key: 'sk-1', thinking: 'template', fetch: upstream })
  try {
    const post = (token) => fetch(`${endpoint.url}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{"model":"m"}' })
    assert.equal((await post('wrong')).status, 401)
    const reply = await post(endpoint.token)
    assert.equal((await reply.json()).choices[0].message.content, 'hello')
    assert.equal(sent[0].headers.authorization, 'Bearer sk-1')
    assert.deepEqual(sent[0].body, { model: 'm', chat_template_kwargs: { enable_thinking: false } })
  } finally {
    endpoint.close()
  }
})
