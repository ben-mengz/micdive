/**
 * Signs the Mac app with a key of our own, so that every version has the same signature. macOS then sees an update as the same
 * program and keeps its permissions (Accessibility, Screen Recording, Microphone). It is not a certificate of Apple: whoever
 * downloads the app still has to allow it once under Privacy & Security.
 *
 *   node scripts/sign-mac.mjs      makes the key, once per computer that builds; electron-builder calls the function below
 *
 * The key stays in ~/.micdive-signing, never in the repository. Without it the app is signed ad hoc, as before.
 * With a new key, macOS asks for the permissions again, and older versions refuse to update themselves to it.
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { signAsync } from '@electron/osx-sign'

const FOLDER = join(homedir(), '.micdive-signing')
const KEYCHAIN = join(FOLDER, 'micdive.keychain-db')
const PASSWORD = join(FOLDER, 'password')
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const security = (...args) => run('/usr/bin/security', ...args)

export function makeKey() {
  if (existsSync(KEYCHAIN)) throw new Error(`There is a key already: ${KEYCHAIN}`)
  mkdirSync(FOLDER, { recursive: true, mode: 0o700 })
  const password = randomBytes(24).toString('hex')
  writeFileSync(PASSWORD, password, { mode: 0o600 })
  const work = mkdtempSync(join(tmpdir(), 'micdive-key-'))
  try {
    const at = (name) => join(work, name)
    writeFileSync(at('config'), [
      '[req]', 'distinguished_name=name', 'x509_extensions=use', 'prompt=no', '[name]', 'CN=MicDive (self-signed)',
      '[use]', 'basicConstraints=critical,CA:false', 'keyUsage=critical,digitalSignature', 'extendedKeyUsage=critical,codeSigning', '',
    ].join('\n'))
    run('/usr/bin/openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '9000', '-config', at('config'), '-keyout', at('key'), '-out', at('certificate'))
    run('/usr/bin/openssl', 'pkcs12', '-export', '-inkey', at('key'), '-in', at('certificate'), '-out', at('both.p12'), '-passout', `file:${PASSWORD}`)
    security('create-keychain', '-p', password, KEYCHAIN)
    security('set-keychain-settings', KEYCHAIN) // no lock after a time
    security('import', at('both.p12'), '-k', KEYCHAIN, '-P', password, '-T', '/usr/bin/codesign')
    security('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, KEYCHAIN)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return identity()
}

/** SHA-1 of the certificate, which is how codesign names it. */
function identity() {
  security('unlock-keychain', '-p', readFileSync(PASSWORD, 'utf8'), KEYCHAIN)
  const found = /\b[0-9A-F]{40}\b/.exec(security('find-identity', '-p', 'codesigning', KEYCHAIN))?.[0]
  if (!found) throw new Error(`No signing key in ${KEYCHAIN}`)
  return found
}

export default async function sign(options) {
  if (!existsSync(KEYCHAIN)) {
    console.warn('  No key of our own (node scripts/sign-mac.mjs makes one): signed ad hoc, macOS will ask for the permissions again.')
    return signAsync(options)
  }
  // The timestamp counts only per file. Without 'none' codesign asks Apple's server for each of the thousands of files.
  const optionsForFile = (file) => ({ ...options.optionsForFile?.(file), timestamp: 'none' })
  await signAsync({ ...options, identity: identity(), identityValidation: false, keychain: KEYCHAIN, preAutoEntitlements: false, optionsForFile })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Signing key: ${makeKey()}`)
