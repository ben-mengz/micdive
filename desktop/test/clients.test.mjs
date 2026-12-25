import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { addToFile, findClaude, isAdded, snippets } from '../src/clients.mjs'

const entry = { python: 'C:\\App\\python.exe', bridge: 'b.py', connection: 'mcp.json' }

test('an entry is added and everything else stays', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'micdive-')), 'new', 'config.json')
  addToFile(file, entry)
  writeFileSync(file, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }))
  assert.equal(isAdded(file), false)
  addToFile(file, entry)
  const config = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(config.theme, 'dark')
  assert.deepEqual(Object.keys(config.mcpServers), ['other', 'micdive'])
  assert.equal(isAdded(file), true)
  assert.equal(isAdded(file, entry), true)
  assert.equal(isAdded(file, { ...entry, python: 'new-runtime/python.exe' }), false)
})

test('a file that cannot be read is left alone', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'micdive-')), 'config.json')
  writeFileSync(file, '// comment\n{}')
  assert.throws(() => addToFile(file, entry))
  assert.equal(readFileSync(file, 'utf8'), '// comment\n{}')
})

test('texts to copy', () => {
  const { json, Codex } = snippets({ url: 'http://127.0.0.1:1/mcp', token: 't', ...entry })
  assert.equal(JSON.parse(json).mcpServers.micdive.command, entry.python)
  assert.match(Codex, /command = "C:\\\\App\\\\python.exe"/)
})

test('Claude Code is found where it installs itself', () => {
  const file = join('/home/a', '.local', 'bin', 'claude')
  assert.equal(findClaude('darwin', { PATH: '/usr/bin' }, '/home/a', (candidate) => candidate === file), file)
})
