/** Speech recognition by a service: the agent hands over a recording, this adds address, key, language and the user's words. */
import { randomBytes } from 'node:crypto'
import { errorText } from './model.mjs'

export const SPEECH_SERVICES = {
  openai: { url: 'https://api.openai.com/v1', model: 'gpt-transcribe' },
  groq: { url: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
  siliconflow: { url: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall' },
  custom: { url: '', model: '' },
}

const WORDS_MAX = 100
const WORD_LENGTH_MAX = 60
const TIMEOUT_MS = 20000

/** One word or name per line, without what a service refuses. */
export function readWords(text) {
  const words = String(text).split(/[\r\n,，、;；]+/).map((word) => word.replace(/[<>]/g, '').trim().slice(0, WORD_LENGTH_MAX)).filter(Boolean)
  return [...new Set(words)].slice(0, WORDS_MAX)
}

export function speechTarget({ service, baseUrl, name }) {
  const preset = SPEECH_SERVICES[service]
  return {
    url: (baseUrl || preset.url).trim().replace(/\/+$/, '').replace(/\/audio\/transcriptions$/, ''),
    name: name.trim() || preset.model,
  }
}

/** The fields beside the recording. The newer OpenAI models take lists, all others `language` and `prompt`. */
export function hints({ name, language, words }) {
  if (/^gpt-transcribe\b/.test(name)) return [...words.map((word) => ['keywords[]', word]), ...(language ? [['languages[]', language]] : [])]
  return [...(language ? [['language', language]] : []), ...(words.length ? [['prompt', `${words.join(', ')}.`]] : [])]
}

function form(fields, audio) {
  const boundary = `micdive-${randomBytes(12).toString('hex')}`
  const parts = fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
  return {
    type: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([
      Buffer.from(`${parts.join('')}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
      audio, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  }
}

/** @returns the text. A service that refuses the hints is asked once more without them. */
export async function transcribe({ url, name, key, language, words, fetch }, audio) {
  const extra = hints({ name, language, words })
  for (const fields of extra.length ? [extra, []] : [[]]) {
    const { type, body } = form([['model', name], ...fields], audio)
    const response = await fetch(`${url}/audio/transcriptions`, {
      method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'content-type': type, ...(key && { authorization: `Bearer ${key}` }) },
    })
    const text = await response.text()
    if (response.ok) {
      const answer = JSON.parse(text).text
      if (typeof answer !== 'string') throw new Error('The service sent no text.')
      return answer.trim()
    }
    if (![400, 422].includes(response.status) || fields.length === 0) throw new Error(errorText(response.status, text))
  }
}
