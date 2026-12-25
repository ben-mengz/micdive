import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openVault } from '../src/vault.mjs'

const safeStorage = { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(`old ${text}`), decryptString: (data) => data.toString().slice(4) }

/** The `security` tool with one keychain. */
function keychain() {
  const calls = []
  const box = { item: undefined, calls }
  box.run = (args, input) => {
    calls.push(args[0])
    if (args[0] === '-i') { box.item = input.match(/-w (\S+)\n$/)[1]; return '' }
    if (!box.item) throw Object.assign(new Error('not found'), { status: 44 })
    return box.item
  }
  return box
}

test('macOS: the next build reads the keys, without the storage of Electron', () => {
  const box = keychain()
  const refused = { isEncryptionAvailable() { throw new Error('would ask for the password') } }
  const stored = openVault({ safeStorage: refused, mac: true, run: box.run }).encrypt('sk-ü')
  assert.ok(stored.startsWith('aes:') && !stored.includes('sk-'))
  assert.equal(openVault({ safeStorage: refused, mac: true, run: box.run }).decrypt(stored), 'sk-ü')
  assert.deepEqual(box.calls, ['find-generic-password', '-i', 'find-generic-password', 'find-generic-password'])
})

test('macOS: a keychain that cannot be read does not get a second key', () => {
  const calls = []
  const run = (args) => { calls.push(args[0]); throw Object.assign(new Error('locked'), { status: 36 }) }
  assert.throws(() => openVault({ safeStorage, mac: true, run }).encrypt('a'), /could not be read/)
  assert.deepEqual(calls, ['find-generic-password'])
})

test('keys of older versions are read and marked for writing again on macOS only', () => {
  const old = openVault({ safeStorage, mac: false }).encrypt('k')
  const vault = openVault({ safeStorage, mac: true, run: keychain().run })
  assert.equal(vault.decrypt(old), 'k')
  assert.deepEqual([vault.outdated(old), vault.outdated(vault.encrypt('k')), openVault({ safeStorage, mac: false }).outdated(old)], [true, false, false])
})
