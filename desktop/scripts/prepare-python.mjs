/**
 * Puts a complete Python with the agent's packages into vendor/python, so that users install nothing.
 * For another system than this one: `node scripts/prepare-python.mjs win32 x64` (needs uv).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..')
const RELEASE = '20261215'
const VERSION = '3.12.16'
const BUILDS = {
  'darwin-arm64': ['aarch64-apple-darwin', '608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255', 'aarch64-apple-darwin'],
  'darwin-x64': ['x86_64-apple-darwin', 'c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995', 'x86_64-apple-darwin'],
  'win32-x64': ['x86_64-pc-windows-msvc', '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da', 'x86_64-pc-windows-msvc'],
  'linux-x64': ['x86_64-unknown-linux-gnu', '482ab7e324d42b0701f9ae88a8a86e9591b84a9a89d69e91d760796474609aad', 'x86_64-manylinux_2_28'],
}
const SILERO = ['https://huggingface.co/deepghs/silero-vad-onnx/resolve/main/silero_vad.onnx', '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f']

const installer = process.argv.includes('--installer')
const [platform = process.platform, arch = process.arch] = process.argv.slice(2).filter(arg => arg !== '--installer')
const [triple, sha256, uvPlatform] = BUILDS[`${platform}-${arch}`] ?? (() => { throw new Error(`no Python for ${platform}-${arch}`) })()

async function download(url, wanted, file) {
  if (existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === wanted) return
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  const got = createHash('sha256').update(data).digest('hex')
  if (got !== wanted) throw new Error(`${url}: checksum ${got}, expected ${wanted}`)
  writeFileSync(file, data)
}

const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' })
const vendor = join(HERE, 'vendor')
const python = join(vendor, 'python')
mkdirSync(vendor, { recursive: true })
await download(SILERO[0], SILERO[1], join(vendor, 'silero_vad.onnx'))
// For the Windows installer, users explicitly download Python and wheels from the upstream distributors.
// Keep an existing development runtime intact: only Silero is needed for packaging.
if (installer && platform === 'win32') process.exit(0)
const archive = `cpython-${VERSION}-${triple}.tar.gz`
await download(`https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/cpython-${VERSION}%2B${RELEASE}-${triple}-install_only_stripped.tar.gz`, sha256, join(vendor, archive))
rmSync(python, { recursive: true, force: true })
execFileSync('tar', ['-xzf', archive], { cwd: vendor, stdio: 'inherit' }) // a plain name: tar takes C: for a computer

const windows = platform === 'win32'
const library = windows ? join(python, 'Lib') : join(python, 'lib', 'python3.12')
const packages = join(library, 'site-packages')
const requirements = join(HERE, '..', 'dsh', 'requirements-voice.txt')
if (platform === process.platform && arch === process.arch) {
  run(windows ? join(python, 'python.exe') : join(python, 'bin', 'python3'), '-m', 'pip', 'install', '--disable-pip-version-check', '--only-binary=:all:', '-r', requirements)
} else {
  run('uv', 'pip', 'install', '--python-platform', uvPlatform, '--python-version', '3.12', '--only-binary', ':all:', '--target', packages, '-r', requirements)
}

// Not needed to run: tests, Tk, headers, pip.
for (const name of ['test', 'idlelib', 'turtledemo', 'tkinter', 'ensurepip', 'lib2to3']) rmSync(join(library, name), { recursive: true, force: true })
for (const name of readdirSync(packages)) if (/^pip(-|$)/.test(name)) rmSync(join(packages, name), { recursive: true, force: true })
for (const name of ['include', 'share', 'tcl', 'libs']) rmSync(join(python, name), { recursive: true, force: true })
if (!windows) {
  for (const name of readdirSync(join(python, 'lib'))) if (/^(lib)?(tcl|tk|itcl|thread)/.test(name)) rmSync(join(python, 'lib', name), { recursive: true, force: true })
  for (const name of readdirSync(join(python, 'bin'))) if (!name.startsWith('python')) rmSync(join(python, 'bin', name), { force: true })
}
if (platform === process.platform && arch === process.arch) {
  // Compiled files name the folder they were made in. Compile again without it, so that no user name gets into the app.
  for (const name of readdirSync(python, { recursive: true })) if (name.endsWith('__pycache__')) rmSync(join(python, name), { recursive: true, force: true })
  run(windows ? join(python, 'python.exe') : join(python, 'bin', 'python3'), '-m', 'compileall', '-q', '-j', '0', '--invalidation-mode', 'unchecked-hash', '-s', python, '-p', 'python', python)
}
writeFileSync(join(vendor, 'target.txt'), `${platform}-${arch}\n`)
console.log(`Python ${VERSION} for ${platform}-${arch} is in ${python}`)
