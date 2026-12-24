import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startModelEndpoint } from '../src/model.mjs'
import { hints, readWords, speechTarget, transcribe } from '../src/speech.mjs'

const AUDIO = Buffer.from('RIFF')
const answer = (status, body) => new Response(JSON.stringify(body), { status })

test('words: one per line or separated by commas, no doubles, nothing a service refuses', () => {
  assert.deepEqual(readWords(' Codex\nSEM, kV，Claude Code\n\n<b>Codex\nCodex'), ['Codex', 'SEM', 'kV', 'Claude Code', 'bCodex'])
  assert.equal(readWords(Array.from({ length: 300 }, (_, i) => `w${i}`).join('\n')).length, 100)
})

test('address and model come from the service unless typed in', () => {
  assert.deepEqual(speechTarget({ service: 'openai', baseUrl: '', name: '' }), { url: 'https://api.openai.com/v1', name: 'gpt-transcribe' })
  assert.deepEqual(speechTarget({ service: 'custom', baseUrl: 'http://x/v1/audio/transcriptions/', name: ' w ' }), { url: 'http://x/v1', name: 'w' })
})

test('language and words go in the form that the model takes', () => {
  assert.deepEqual(hints({ name: 'gpt-transcribe', language: 'zh', words: ['SEM', 'kV'] }), [['keywords[]', 'SEM'], ['keywords[]', 'kV'], ['languages[]', 'zh']])
  assert.deepEqual(hints({ name: 'whisper-large-v3-turbo', language: 'zh', words: ['SEM', 'kV'] }), [['language', 'zh'], ['prompt', 'SEM, kV.']])
  assert.deepEqual(hints({ name: 'x', language: '', words: [] }), [])
})

test('the recording is sent as a form with the key; refused hints are left out the second time', async () => {
  const sent = []
  const fetch = async (url, init) => {
    const body = await new Response(init.body, { headers: init.headers }).formData()
    sent.push({ url, key: init.headers.authorization, names: [...body.keys()], file: await body.get('file').text() })
    return body.has('prompt') ? answer(400, { error: { message: 'prompt is not supported' } }) : answer(200, { text: ' Codex ' })
  }
  assert.equal(await transcribe({ url: 'http://x/v1', name: 'w', key: 'k', language: '', words: ['Codex'], fetch }, AUDIO), 'Codex')
  assert.deepEqual(sent.map(({ names }) => names), [['model', 'prompt', 'file'], ['model', 'file']])
  assert.deepEqual([sent[0].url, sent[0].key, sent[0].file], ['http://x/v1/audio/transcriptions', 'Bearer k', 'RIFF'])
})

test('a wrong key is reported and not tried again', async () => {
  let calls = 0
  const fetch = async () => { calls += 1; return answer(401, { error: { message: 'bad key' } }) }
  await assert.rejects(transcribe({ url: 'http://x', name: 'w', key: 'k', language: 'zh', words: [], fetch }, AUDIO), /HTTP 401: bad key/)
  assert.equal(calls, 1)
})

test('the agent reaches the service only with the token', async () => {
  const endpoint = await startModelEndpoint({}, async (audio) => { if (audio.length > 4) throw new Error('too long'); return 'heard' })
  const post = (token, body) => fetch(`${endpoint.url}/audio/transcriptions`, { method: 'POST', body, headers: { authorization: `Bearer ${token}` } })
  assert.equal((await post('x', AUDIO)).status, 401)
  assert.deepEqual(await (await post(endpoint.token, AUDIO)).json(), { text: 'heard' })
  const failed = await post(endpoint.token, 'longer')
  assert.deepEqual([failed.status, await failed.json()], [502, { error: { message: 'too long' } }])
  endpoint.close()
})
