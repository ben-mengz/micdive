import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import { installRuntime, lockVersions, planRuntime, PYTHON_URL, readyRuntime, run } from '../src/windows-bootstrap.mjs'

const lock = `# official wheel\nhttpx==0.29.0 --hash=sha256:${'a'.repeat(64)}\n`

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'micdive-bootstrap-test-'))
  t.after(async () => {
    assert.equal(dirname(await realpath(root)), await realpath(tmpdir()))
    assert.ok(root.includes('micdive-bootstrap-test-'))
    await rm(root, { recursive: true, force: true })
  })
  const lockPath = join(root, 'requirements.lock')
  await writeFile(lockPath, lock)
  return planRuntime(root, lockPath)
}

test('pins require a valid SHA256, exact version, and unique package names', () => {
  assert.deepEqual(lockVersions(lock), { httpx: '0.29.0' })
  for (const bad of ['', 'httpx>=0.1', 'httpx==0.29.0', `${lock}HTTPX==0.1 --hash=sha256:${'b'.repeat(64)}`]) assert.throws(() => lockVersions(bad))
})

test('Windows lock contains exact previously verified 25 packages', async () => {
  const text = await readFile(new URL('../runtime/requirements-windows-x64.lock', import.meta.url), 'utf8')
  const versions = lockVersions(text)
  assert.equal(Object.keys(versions).length, 25)
  assert.equal(versions.numpy, '2.5.5')
  assert.equal(versions.sherpa_onnx, '2.0.4')
  assert.equal(versions.onnxruntime, '1.32.0')
})

test('unverified runtime is not ready and corrupt download is rejected before extraction', async t => {
  const plan = await fixture(t)
  let runs = 0
  assert.equal(await readyRuntime(plan), false)
  await assert.rejects(installRuntime(plan, {
    fetch: async (url, options) => { assert.equal(url, PYTHON_URL); assert.equal(options.credentials, 'omit'); return new Response('corrupt archive') },
    execute: async () => { runs++; throw Error('must not execute') },
  }), /checksum mismatch/)
  assert.equal(runs, 0)
  assert.deepEqual(await readdir(plan.base), [])
})

test('HTTP failure and cancellation cannot activate partial installation', async t => {
  const plan = await fixture(t)
  let runs = 0
  const execute = async () => { runs++; throw Error('must not execute') }
  await assert.rejects(installRuntime(plan, { fetch: async () => new Response('', { status: 503 }), execute }), /HTTP 503/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(installRuntime(plan, { signal: controller.signal, fetch: async (_url, { signal }) => { signal.throwIfAborted() }, execute }))
  assert.equal(runs, 0)
  assert.deepEqual(await readdir(plan.base), [])
})

test('correct marker still requires successful interpreter/import verification; verified runtime skips download', async t => {
  const plan = await fixture(t)
  await mkdir(plan.folder, { recursive: true })
  await writeFile(plan.executable, '')
  await writeFile(join(plan.folder, '.micdive-runtime.json'), JSON.stringify(plan.marker))
  assert.equal(await readyRuntime(plan, { execute: async () => 'bad' }), false)
  let checks = 0
  const execute = async (command, args) => { checks++; assert.equal(command, plan.executable); assert.equal(args[0], '-I'); assert.match(args[2], /struct.calcsize/); return 'MICDIVE_RUNTIME_OK\n' }
  assert.equal(await installRuntime(plan, { execute, fetch: async () => { throw Error('must not download') } }), plan.executable)
  assert.equal(checks, 1)
})

test('packaged Windows configuration excludes Python, Mac and Linux retain their offline runtimes', async () => {
  const config = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).build
  const python = item => item.from === 'vendor/python'
  assert.equal(config.extraResources.some(python), false)
  assert.equal(config.win.extraResources.some(python), false)
  assert.equal(config.win.extraResources[0].to, 'requirements-windows-x64.lock')
  assert.equal(config.mac.extraResources.some(python), true)
  assert.equal(config.linux.extraResources.some(python), true)
})
test('actual first-run consent handler refuses download on decline, including after licence review', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  const code = main.slice(main.indexOf('async function windowsRuntime()'), main.indexOf('const environment = () => ({'))
  for (const answers of [[2], [1, 2], [-1]]) {
    let downloads = 0, reviewed = 0
    const queue = [...answers]
    const result = await runInNewContext(`${code}\nwindowsRuntime()`, {
      planRuntime: async () => ({}), readyRuntime: async () => false,
      settings: { values: { language: 'en' } }, app: { getPath: () => 'data' }, RESOURCES: 'resources', join,
      dialog: { showMessageBox: async () => ({ response: queue.shift() }) },
      shell: { openExternal: async () => { reviewed++ }, openPath: async () => { reviewed++ } },
      installRuntime: async () => { downloads++; throw Error('must not provision') },
    })
    assert.equal(result, undefined)
    assert.equal(downloads, 0)
    assert.equal(reviewed, answers[0] === 1 ? 4 : 0)
  }
})
test('actual consent handler enables setup only after the explicit agree response', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  const code = main.slice(main.indexOf('async function windowsRuntime()'), main.indexOf('const environment = () => ({'))
  let agreed = false, installs = 0
  class Progress { on() {} loadFile() {} isDestroyed() { return false } destroy() {} setTitle() {} }
  const result = await runInNewContext(`${code}\nwindowsRuntime()`, {
    planRuntime: async () => ({}), readyRuntime: async () => false,
    settings: { values: { language: 'en' } }, app: { getPath: () => 'data' }, RESOURCES: 'resources', UI: 'ui', join,
    dialog: { showMessageBox: async () => { agreed = true; return { response: 0 } } },
    runtimeWindow: undefined, runtimeSetupAbort: undefined, AbortController, BrowserWindow: Progress, net: { fetch() {} },
    installRuntime: async () => { assert.equal(agreed, true); installs++; return 'verified-python.exe' },
  })
  assert.equal(result, 'verified-python.exe')
  assert.equal(installs, 1)
})

test('setup subprocess does not receive arbitrary inherited environment values', async t => {
  const plan = await fixture(t)
  await mkdir(plan.base, { recursive: true })
  process.env.MICDIVE_QA_PRIVATE_SENTINEL = 'test-only'
  try {
    const result = await run(process.execPath, ['-e', 'console.log(Boolean(process.env.MICDIVE_QA_PRIVATE_SENTINEL), process.env.PIP_CONFIG_FILE, process.env.HOME===process.cwd())'], { cwd: plan.base })
    assert.equal(result.trim(), 'false NUL true')
  } finally { delete process.env.MICDIVE_QA_PRIVATE_SENTINEL }
})