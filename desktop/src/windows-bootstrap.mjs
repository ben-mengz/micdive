/** Windows only: the user downloads Python and its dependencies from their original distributors.
 * Nothing from this runtime is included in our installer. No shell, global Python or user packages.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'

export const PYTHON_VERSION = '3.12.16'
export const PYTHON_URL = 'https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz'
export const PYTHON_SHA = '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da'
export const PYTHON_SIZE = 22404750
export const PYPI = 'https://pypi.org/simple'
const ARCHIVE = 'python.tar.gz'
const MARKER = '.micdive-runtime.json'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const exists = path => access(path).then(() => true, () => false)

export function lockVersions(lock) {
  const versions = {}
  for (const row of String(lock).split(/\r?\n/)) {
    if (!row.trim() || row.startsWith('#')) continue
    const m = /^([a-zA-Z0-9_.-]+)==([a-zA-Z0-9_.+-]+) --hash=sha256:([a-f0-9]{64})$/.exec(row)
    if (!m || Object.keys(versions).some(name => name.toLowerCase().replace(/[-_.]+/g, '-') === m[1].toLowerCase().replace(/[-_.]+/g, '-'))) throw new Error('Invalid Windows dependency lock')
    versions[m[1]] = m[2]
  }
  if (!Object.keys(versions).length) throw new Error('Empty Windows dependency lock')
  return versions
}

// execFile (no shell) and a clean Python environment; only the child processes are affected.
export function run(command, args, { cwd, signal } = {}) {
  // Preserve only OS/network configuration (including a user's explicit proxy), not inherited model API keys.
  const allowed = /^(SystemRoot|WINDIR|SystemDrive|PATH|PATHEXT|COMSPEC|ProgramFiles(?:\(x86\))?|ProgramW6432|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY|SSL_CERT_FILE|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE)$/i
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.test(name)))
  Object.assign(env, cwd && { TEMP: cwd, TMP: cwd, TMPDIR: cwd, USERPROFILE: cwd, HOME: cwd, APPDATA: cwd, LOCALAPPDATA: cwd }, { PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1', PIP_CONFIG_FILE: 'NUL' })
  return new Promise((ok, fail) => execFile(command, args, { cwd, env, windowsHide: true, timeout: 900000, signal, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => error ? fail(new Error(`Upstream setup command failed (${error.code ?? 'error'})`)) : ok(stdout)))
}

const VERIFY = `import sys,struct,json,importlib.metadata as m
assert sys.platform == 'win32' and struct.calcsize('P') == 8 and tuple(sys.version_info[:3]) == (3,12,16)
for name,version in json.loads(sys.argv[1]).items():
    assert m.version(name) == version, name
import numpy, onnxruntime, sherpa_onnx, sounddevice, comtypes, httpx, pydantic, PIL, starlette, websockets
print('MICDIVE_RUNTIME_OK')`

async function check(python, versions, execute, options) {
  return (await execute(python, ['-I', '-c', VERIFY, JSON.stringify(versions)], options)).trim() === 'MICDIVE_RUNTIME_OK'
}

export async function planRuntime(dataDir, lockPath) {
  const lock = await readFile(lockPath)
  const versions = lockVersions(lock.toString('utf8'))
  const marker = { python: PYTHON_SHA, requirements: sha(lock) }
  const base = resolve(dataDir, 'windows-runtime')
  const folder = join(base, `python-${PYTHON_VERSION}-${marker.requirements.slice(0, 16)}`)
  return { base, folder, executable: join(folder, 'python.exe'), marker, lock, versions }
}

export async function readyRuntime(plan, { execute = run, signal } = {}) {
  try {
    const saved = JSON.parse(await readFile(join(plan.folder, MARKER), 'utf8'))
    if (saved.python !== plan.marker.python || saved.requirements !== plan.marker.requirements) return false
    if (!await exists(plan.executable)) return false
    return await check(plan.executable, plan.versions, execute, { cwd: plan.folder, signal })
  } catch { return false }
}

// Remove only a generated direct child of the app-owned base, never a caller-provided arbitrary folder.
async function cleanStage(base, stage) {
  const parent = await realpath(base)
  const target = await realpath(stage)
  if (dirname(target) !== parent || !relative(parent, target).startsWith('.setup-')) throw new Error('Invalid staging directory')
  await rm(stage, { recursive: true, force: true })
}

/** Called only after affirmative consent. Existing verified runtime stays untouched until replacement is complete. */
export async function installRuntime(plan, { fetch = globalThis.fetch, execute = run, tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), signal, stage: notify = () => {} } = {}) {
  if (await readyRuntime(plan, { execute, signal })) return plan.executable
  await mkdir(plan.base, { recursive: true })
  const stage = await mkdtemp(join(plan.base, '.setup-'))
  try {
    notify('Downloading Python from its upstream distributor')
    const response = await fetch(PYTHON_URL, { credentials: 'omit', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(600000)]) : AbortSignal.timeout(600000) })
    if (!response.ok) throw new Error(`Python download failed: HTTP ${response.status}`)
    const pieces = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > PYTHON_SIZE) throw new Error('Python download checksum mismatch')
      pieces.push(Buffer.from(chunk))
    }
    const bytes = Buffer.concat(pieces)
    if (size !== PYTHON_SIZE || sha(bytes) !== PYTHON_SHA) throw new Error('Python download checksum mismatch')
    await writeFile(join(stage, ARCHIVE), bytes, { flag: 'wx' })
    notify('Extracting verified Python')
    await execute(tar, ['-xzf', ARCHIVE], { cwd: stage, signal })
    const python = join(stage, 'python', 'python.exe')
    const lockPath = join(stage, 'requirements.lock')
    await writeFile(lockPath, plan.lock, { flag: 'wx' })
    notify('Downloading and verifying pinned PyPI wheels')
    await execute(python, ['-I', '-m', 'pip', '--isolated', 'install', '--disable-pip-version-check', '--no-input', '--keyring-provider', 'disabled', '--no-cache-dir', '--index-url', PYPI, '--only-binary=:all:', '--require-hashes', '--no-deps', '-r', lockPath], { cwd: stage, signal })
    notify('Checking dependencies')
    await execute(python, ['-I', '-m', 'pip', '--isolated', 'check'], { cwd: stage, signal })
    if (!await check(python, plan.versions, execute, { cwd: stage, signal })) throw new Error('Python runtime verification failed')
    if (signal?.aborted) throw new Error('Python setup cancelled')
    const staged = join(stage, 'python')
    await writeFile(join(staged, MARKER), JSON.stringify(plan.marker), { flag: 'wx' })
    // A corrupt previous runtime is kept aside until we have a verified replacement. No files outside base are touched.
    let previous
    if (await exists(plan.folder)) {
      previous = join(await mkdtemp(join(plan.base, '.previous-')), 'python')
      await rename(plan.folder, previous)
    }
    try {
      await rename(staged, plan.folder)
      if (!await readyRuntime(plan, { execute, signal })) throw new Error('Installed runtime did not pass verification')
    } catch (error) {
      // Roll back before reporting failure; even a relocation error cannot leave a runtime marked as usable.
      if (await exists(plan.folder)) await rename(plan.folder, staged)
      if (previous) await rename(previous, plan.folder)
      throw error
    }
    return plan.executable
  } finally { await cleanStage(plan.base, stage) }
}