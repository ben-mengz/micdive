/**
 * Encrypts the API keys for the settings file.
 *
 * Windows: the data protection of the system, through Electron.
 * macOS: AES-256-GCM with a random key that lies in the login keychain and is read with Apple's `security` tool. Electron's own
 * way asks for the password of the keychain after every update, because the keychain ties an item to one build of a program
 * unless it is signed with a certificate from Apple, which MicDive does not have. The price: other programs of the same user can
 * read this item with the same tool.
 */
import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const ITEM = ['-s', 'MicDive', '-a', 'api-keys']
const NOT_FOUND = 44

const security = (args, input) => execFileSync('/usr/bin/security', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 }).trim()

function keychainKey(run) {
  const read = () => Buffer.from(run(['find-generic-password', ...ITEM, '-w']), 'base64url')
  let key
  try {
    key = read()
  } catch (error) {
    if (error.status !== NOT_FOUND) throw new Error('The keychain of macOS could not be read.')
    // Through the input, because other users can see the arguments of a program.
    run(['-i'], `add-generic-password ${ITEM.join(' ')} -w ${randomBytes(32).toString('base64url')}\n`)
    key = read()
  }
  if (key.length !== 32) throw new Error('The keychain item "MicDive" is damaged. Delete it in Keychain Access and enter the API keys again.')
  return key
}

const plain = (text) => `plain:${Buffer.from(text).toString('base64')}`

/** @param safeStorage of Electron. On macOS only used for keys that MicDive 0.1.2 and before have stored. */
export function openVault({ safeStorage, mac = process.platform === 'darwin', run = security }) {
  let cached
  const key = () => (cached ??= keychainKey(run))
  return {
    encrypt(text) {
      if (!mac) return safeStorage.isEncryptionAvailable() ? `safe:${safeStorage.encryptString(text).toString('base64')}` : plain(text)
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key(), iv)
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return `aes:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`
    },
    decrypt(text) {
      const [kind, value] = text.split(':')
      const data = Buffer.from(value, 'base64')
      if (kind === 'safe') return safeStorage.decryptString(data)
      if (kind === 'plain') return data.toString()
      const decipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12)).setAuthTag(data.subarray(12, 28))
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString()
    },
    /** Whether a stored key should be written again in the present way. */
    outdated: (text) => mac && !text.startsWith('aes:'),
  }
}
