// node --test dsh/test.mjs   (needs @deepseek-ai/dsh-mcp-client and @deepseek-ai/schemastery to be resolvable)
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, Config, findUv, serverCommand } from './index.mjs'

function fakeHost({ outcome = 'allowed-once', mode = 'workspace-write', approval = true } = {}) {
  const host = { asked: 0, gate: undefined, mounted: undefined }
  const services = {
    sandboxPolicy: { resolve: () => ({ mode }) },
    approval: approval ? { request: async () => { host.asked += 1; return outcome } } : undefined,
  }
  host.ctx = {
    get: (name) => services[name],
    on: (_event, listener) => { host.gate = listener },
    plugin: (_module, config) => { host.mounted = config; return { await: async () => {} } },
  }
  return host
}

const config = (extra = {}) => Config({ uv: '/opt/uv', ...extra })
const session = {}
const call = (name = 'mcp__desktop__computer_action', s = session) => ({ name, agent: s && { session: s } })
const next = async () => ({ kind: 'allow' })

test('asks once per session, and only for its own tools', async () => {
  const host = fakeHost()
  await apply(host.ctx, config())
  assert.equal((await host.gate(call('bash'), next)).kind, 'allow')
  assert.equal(host.asked, 0)
  await host.gate(call(), next)
  await host.gate(call('mcp__desktop__computer_screenshot'), next)
  assert.equal(host.asked, 1)
  await host.gate(call(undefined, {}), next)
  assert.equal(host.asked, 2)
})

test('anything but a clear yes stops the call', async () => {
  for (const [options, kind] of [
    [{ outcome: 'rejected' }, 'deny'],
    [{ outcome: 'unavailable' }, 'deny'],
    [{ outcome: 'cancelled' }, 'cancel'],
    [{ approval: false }, 'deny'],
  ]) {
    const host = fakeHost(options)
    await apply(host.ctx, config())
    assert.equal((await host.gate(call(), next)).kind, kind)
    assert.equal((await host.gate(call(), next)).kind, kind)
  }
  const host = fakeHost()
  await apply(host.ctx, config())
  assert.equal((await host.gate({ name: call().name }, next)).kind, 'deny')
})

test('does not ask with full access or approval: never', async () => {
  const full = fakeHost({ mode: 'danger-full-access' })
  await apply(full.ctx, config())
  assert.equal((await full.gate(call(), next)).kind, 'allow')
  assert.equal(full.asked, 0)
  const never = fakeHost()
  await apply(never.ctx, config({ approval: 'never' }))
  assert.equal(never.gate, undefined)
})

test('starts the server of this package', async () => {
  const host = fakeHost()
  await apply(host.ctx, config({ coordSpace: 'normalized', controlTable: false }))
  const { command, args, env } = host.mounted
  assert.equal(command, '/opt/uv')
  assert.ok(existsSync(args[args.indexOf('--with-requirements') + 1]))
  assert.ok(existsSync(`${env.PYTHONPATH}/skydive_agent/mcp_server.py`))
  assert.equal(env.SKYDIVE_MCP_COORD_SPACE, 'normalized')
  assert.equal(env.SKYDIVE_CONTROL_TABLE, '0')
  assert.equal(serverCommand(config({ python: '3.13' }), 'darwin').args[3], '3.13')
  assert.equal(serverCommand(config(), 'darwin').args[3], '3.12')
})

test('finds uv outside PATH, as apps started from the Dock need', () => {
  const brew = join('/opt/homebrew/bin', 'uv') // with backslashes when the tests run on Windows
  assert.equal(findUv({ PATH: '/usr/bin' }, 'darwin', (f) => f === brew), brew)
  assert.equal(findUv({ PATH: '/usr/bin' }, 'darwin', () => false), undefined)
})

test('finds uv.exe where WinGet and the uv installer put it', () => {
  const links = join('C:/Users/me/AppData/Local', 'Microsoft', 'WinGet', 'Links', 'uv.exe')
  const env = { Path: '', LOCALAPPDATA: 'C:/Users/me/AppData/Local' }
  assert.equal(findUv(env, 'win32', (f) => f === links), links)
  assert.ok(findUv(env, 'win32', (f) => f.endsWith(join('.local', 'bin', 'uv.exe'))))
})
