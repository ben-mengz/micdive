import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFAULTS, merge, Settings } from '../src/settings.mjs'

const vault = { encrypt: (text) => [...text].reverse().join(''), decrypt: (text) => [...text].reverse().join('') }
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

test('a broken file is set aside and the app starts', () => {
  const file = place()
  writeFileSync(file, '{ broken')
  const settings = new Settings(file, vault)
  assert.match(settings.problem, /could not be read/)
  assert.equal(readFileSync(`${file}.broken`, 'utf8'), '{ broken')
  assert.equal(settings.values.hotkey, DEFAULTS.hotkey)
})
