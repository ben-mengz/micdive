/** Settings in one JSON file. The API keys are stored encrypted when the system offers it, and never leave this process. */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULTS = {
  language: 'en', // en | zh
  hotkey: 'CommandOrControl+Shift+Space',
  openAtLogin: false,
  models: [], // see MODEL
  activeModel: '',
  voice: {
    language: '', device: '',
    engine: 'sensevoice', // sensevoice | qwen3 | cloud
    cloud: { service: 'openai', baseUrl: '', name: '' }, // its key is stored under SPEECH_KEY
    words: [], // names that the recognition should know
  },
  controlTable: true,
  mcp: { enabled: true, port: 47821, token: '', approval: 'ask', alwaysAllowed: [], coordSpace: 'pixel' },
}

/** One API with one of its models. `test` is what the last test found, '' before it. */
export const MODEL = { id: '', label: '', preset: 'custom', baseUrl: '', name: '', coordSpace: 'pixel', thinking: 'none', test: '' }

/** Not an id of a model, those are hexadecimal. */
export const SPEECH_KEY = 'speech'

const CHOICES = {
  'voice.engine': ['sensevoice', 'qwen3', 'cloud'],
  'voice.cloud.service': ['openai', 'groq', 'siliconflow', 'custom'],
  language: ['en', 'zh'],
  coordSpace: ['pixel', 'normalized'],
  'mcp.coordSpace': ['pixel', 'normalized'],
  'mcp.approval': ['ask', 'never'],
}

/** `patch` laid over `base`. Unknown names and wrong types are refused, so that a bad file or call cannot break the app. */
export function merge(base, patch, path = '') {
  const result = { ...base }
  for (const [key, value] of Object.entries(patch ?? {})) {
    const name = path + key
    if (!(key in base)) throw new Error(`unknown setting ${name}`)
    const old = base[key]
    if (Array.isArray(old)) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error(`${name} must be a list of names`)
      result[key] = value
    } else if (typeof old === 'object') {
      result[key] = merge(old, value, `${name}.`)
    } else {
      if (typeof value !== typeof old) throw new Error(`${name} must be a ${typeof old}`)
      if (CHOICES[name] && !CHOICES[name].includes(value)) throw new Error(`${name} must be one of ${CHOICES[name].join(', ')}`)
      if (name === 'mcp.port' && !(Number.isInteger(value) && value >= 1024 && value <= 65535)) throw new Error('The port must be between 1024 and 65535')
      result[key] = value
    }
  }
  return result
}

export const newToken = () => randomBytes(24).toString('base64url')

export class Settings {
  #keys = {}
  #unread = {} // stored keys that could not be decrypted now, for example because access was refused

  /** @param vault `{ encrypt(text) -> string, decrypt(string) -> text, outdated(string) -> boolean }` */
  constructor(file, vault) {
    this.file = file
    this.vault = vault
    this.values = DEFAULTS
    this.problem = ''
    let rewrite = false
    if (existsSync(file)) {
      try {
        const { keys, models, ...saved } = JSON.parse(readFileSync(file, 'utf8'))
        if (saved.language === 'auto') delete saved.language // written by the first build of 0.1.0
        this.values = { ...merge(DEFAULTS, saved), models: models.map((model) => merge(MODEL, model)) }
        for (const [id, key] of Object.entries(keys)) {
          try {
            this.#keys[id] = vault.decrypt(key)
            rewrite ||= vault.outdated(key)
          } catch (error) {
            this.#unread[id] = key
            this.problem = `A saved API key could not be read (${error.message}). Restart MicDive to try again, or enter the key again.`
          }
        }
      } catch (error) {
        this.problem = `Settings could not be read completely: ${error.message}`
        renameSync(file, `${file}.broken`)
      }
    }
    if (!this.values.mcp.token) this.update({ mcp: { token: newToken() } })
    else if (rewrite) this.#save()
  }

  /** The model in use, or undefined. */
  get model() {
    return this.values.models.find(({ id }) => id === this.values.activeModel)
  }

  key(id) {
    return this.#keys[id] ?? ''
  }

  setKey(id, key) {
    delete this.#unread[id]
    if (key.trim()) this.#keys[id] = key.trim()
    else delete this.#keys[id]
    this.#save()
  }

  /** The first one is used at once. */
  addModel(patch) {
    const model = merge(MODEL, { ...patch, id: randomBytes(6).toString('hex') })
    this.values = { ...this.values, models: [...this.values.models, model], activeModel: this.values.activeModel || model.id }
    this.#save()
    return model.id
  }

  updateModel(id, patch) {
    this.values = { ...this.values, models: this.values.models.map((model) => (model.id === id ? merge(model, { ...patch, id }) : model)) }
    this.#save()
  }

  removeModel(id) {
    const models = this.values.models.filter((model) => model.id !== id)
    delete this.#keys[id]
    delete this.#unread[id]
    this.values = { ...this.values, models, activeModel: this.values.activeModel === id ? models[0]?.id ?? '' : this.values.activeModel }
    this.#save()
  }

  update({ models, ...patch }) {
    if (models) throw new Error('use addModel, updateModel or removeModel')
    this.values = merge(this.values, patch)
    this.#save()
    return this.values
  }

  #save() {
    mkdirSync(dirname(this.file), { recursive: true })
    const text = JSON.stringify({
      ...this.values, keys: { ...this.#unread, ...Object.fromEntries(Object.entries(this.#keys).map(([id, key]) => [id, this.vault.encrypt(key)])) },
    }, null, 2)
    writeFileSync(`${this.file}.part`, text, { mode: 0o600 })
    renameSync(`${this.file}.part`, this.file)
  }
}
