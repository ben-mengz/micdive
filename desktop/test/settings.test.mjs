import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULTS, merge, Settings } from '../src/settings.mjs'

const vault = { encrypt: (text) => [...text].reverse().join(''), decrypt: (text) => [...text].reverse().join(''), outdated: () => false }
const place = () => join(mkdtempSync(join(tmpdir(), 'micdive-')), 'settings.json')

test('models and keys are kept, the key not in plain text', () => {
  const file = place()
  const settings = new Settings(file, vault)
  const first = settings.addModel({ preset: 'openai', name: 'a' })
  const second = settings.addModel({ preset: 'custom', baseUrl: 'http://x/v1' })
  settings.setKey(first, ' sk-secret ')
  assert.equal(settings.model.id, first)
  assert.ok(!readFileSync(file, 'utf8').includes('sk-secret'))
  const again = new Settings(file, vault)
  assert.equal(again.key(first), 'sk-secret')
  assert.equal(again.values.mcp.token, settings.values.mcp.token)
  again.removeModel(first)
  assert.equal(again.model.id, second)
  assert.equal(new Settings(file, vault).key(first), '')
})

test('refuses unknown names, wrong types and wrong choices', () => {
  assert.throws(() => merge(DEFAULTS, { nothing: 1 }))
  assert.throws(() => merge(DEFAULTS, { mcp: { port: '80' } }))
  assert.throws(() => merge(DEFAULTS, { mcp: { port: 80 } }))
  assert.throws(() => merge(DEFAULTS, { mcp: { approval: 'maybe' } }))
})

test('the window is English unless Chinese is chosen, also after the first build, which followed the system', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'micdive-')), 'settings.json')
  const first = new Settings(file, vault)
  assert.equal(first.values.language, 'en')
  first.setKey(first.addModel({ label: 'A' }), 'secret')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), language: 'auto' }))
  const next = new Settings(file, vault)
  assert.equal(next.values.language, 'en')
  assert.equal(next.key(next.model.id), 'secret')
})

test('a key that cannot be read now is kept for the next start, and the models stay', () => {
  const file = place()
  const settings = new Settings(file, vault)
  const id = settings.addModel({ label: 'A' })
  settings.setKey(id, 'secret')
  const refused = new Settings(file, { ...vault, decrypt() { throw new Error('refused') } })
  assert.equal(refused.model.id, id)
  assert.equal(refused.key(id), '')
  assert.match(refused.problem, /API key could not be read/)
  refused.update({ language: 'zh' })
  assert.equal(new Settings(file, vault).key(id), 'secret')
})

test('keys stored in an older way are written again at the start', () => {
  const file = place()
  const settings = new Settings(file, vault)
  settings.setKey(settings.addModel({}), 'secret')
  const next = { encrypt: (text) => `new ${text}`, decrypt: vault.decrypt, outdated: () => true }
  new Settings(file, next)
  assert.ok(readFileSync(file, 'utf8').includes('new secret'))
})

test('a broken file is set aside and the app starts', () => {
  const file = place()
  writeFileSync(file, '{ broken')
  const settings = new Settings(file, vault)
  assert.match(settings.problem, /could not be read/)
  assert.equal(readFileSync(`${file}.broken`, 'utf8'), '{ broken')
  assert.equal(settings.values.hotkey, DEFAULTS.hotkey)
})
