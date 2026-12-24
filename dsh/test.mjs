// node --test dsh/test.mjs   (needs @deepseek-ai/dsh-mcp-client and @deepseek-ai/schemastery to be resolvable)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, Config, coordSpaceOf, findUv, serverCommand } from './index.mjs'
import { startModelBridge } from './model-bridge.mjs'
import { VoiceControl } from './voice.mjs'

function fakeHost({ outcome = 'allowed-once', mode = 'workspace-write', approval = true, inputModalities = ['text', 'image'] } = {}) {
  const host = { asked: 0, gate: undefined, mounted: undefined }
  const services = {
    sandboxPolicy: { resolve: () => ({ mode }) },
    approval: approval ? { request: async () => { host.asked += 1; return outcome } } : undefined,
  }
  host.ctx = {
    get: (name) => services[name],
    // the later listener decides when the earlier one passes the call on, as in dsh
    on: (_event, listener) => {
      const earlier = host.gate
      host.gate = earlier ? (exec, next) => earlier(exec, () => listener(exec, next)) : listener
    },
    effect: () => {},
    inject: (_names, use) => use({ ...host.ctx, llm: { resolveModelInfo: async () => ({ inputModalities }) }, commands: { register: (command) => { host.talk = command } } }),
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
  assert.equal((await never.gate(call(), next)).kind, 'allow')
  assert.equal(never.asked, 0)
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

test('without tools only /talk is there', async () => {
  const host = fakeHost()
  await apply(host.ctx, config({ tools: false }))
  assert.equal(host.mounted, undefined)
  assert.equal(host.talk.name, 'talk')
})

test('positions follow the model unless they are set', () => {
  assert.equal(coordSpaceOf('auto', 'llm3'), 'normalized')
  assert.equal(coordSpaceOf('auto', 'Qwen3-VL-235B'), 'normalized')
  assert.equal(coordSpaceOf('auto', 'claude-opus-5-6'), 'pixel')
  assert.equal(coordSpaceOf('pixel', 'llm3'), 'pixel')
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

const PIXEL = 'data:image/jpeg;base64,/9j/'

function fakeModel(chunks, seen = {}) {
  return {
    attachments: { saveImage: async ({ mediaType }) => { seen.saved = (seen.saved ?? 0) + 1; return { mediaType } } },
    llm: {
      prepareCall: async (config, _signal, configure) => {
        const chosen = configure(config, { reasoning: { efforts: [{ id: 'none' }, { id: 'high' }] } })
        return { config: chosen, async *stream(options) { seen.options = options; yield* chunks } }
      },
    },
  }
}

const ask = (bridge, body, token = bridge.token) => fetch(`${bridge.url}/chat/completions`, {
  method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
})

test('the model bridge answers only with its token, and passes text and pictures on', async (t) => {
  const seen = {}
  const bridge = await startModelBridge(fakeModel([
    { type: 'reasoning-delta', text: 'hm' }, { type: 'text-delta', text: 'click ' }, { type: 'text-delta', text: '#3' },
    { type: 'finish', reason: { kind: 'stop' } },
  ], seen), { provider: 'p', model: 'm' })
  t.after(() => bridge.close())
  const messages = [
    { role: 'system', content: 'rules' },
    { role: 'user', content: [{ type: 'text', text: 'now' }, { type: 'image_url', image_url: { url: PIXEL } }] },
    { role: 'assistant', content: 'noop' },
    { role: 'user', content: [{ type: 'image_url', image_url: { url: PIXEL } }] },
  ]
  assert.equal((await ask(bridge, { messages }, 'wrong')).status, 401)
  const whole = await (await ask(bridge, { messages, max_tokens: 50 })).json()
  assert.equal(whole.choices[0].message.content, 'click #3')
  assert.equal(seen.options.system, 'rules')
  assert.equal(seen.options.reasoningEffort, 'none')
  assert.equal(seen.options.maxTokens, 50)
  assert.deepEqual(seen.options.messages.map((message) => message.role), ['user', 'assistant', 'user'])
  assert.equal(seen.saved, 1) // the same screenshot is stored once
  const streamed = await (await ask(bridge, { messages, stream: true })).text()
  assert.match(streamed, /"click ".*"#3".*\[DONE\]/s)
})

test('the model bridge reports a failed call', async (t) => {
  const bridge = await startModelBridge(
    fakeModel([{ type: 'finish', reason: { kind: 'error', failure: { message: 'no credit' } } }]), { provider: 'p', model: 'm' })
  t.after(() => bridge.close())
  const reply = await ask(bridge, { messages: [] })
  assert.equal(reply.status, 500)
  assert.equal((await reply.json()).error.message, 'no credit')
})

const bridge = async () => ({ url: 'http://127.0.0.1:1/v1', token: 't', close() {} })
const script = (code) => ({ command: process.execPath, args: ['-e', code], env: {} })
const LISTENS = `
  console.log(JSON.stringify({ type: 'ready', text: 'Listening' }))
  console.log(JSON.stringify({ type: 'heard', text: 'save', final: false }))
  console.log(JSON.stringify({ type: 'heard', text: 'save it', final: true }))
  process.stdin.on('data', (data) => { if (String(data) === 'quit\\n') process.exit() })`

test('/talk starts listening and ends with what was said', async () => {
  const voice = new VoiceControl({}, script(LISTENS), { bridge })
  assert.match((await voice.toggle({ provider: 'p', model: 'm' })).text, /^Listening/)
  assert.equal(voice.running, true)
  const { text } = await voice.toggle()
  assert.match(text, /You: save it/)
  assert.doesNotMatch(text, /You: save$/m)
  assert.equal(voice.running, false)
})

test('/talk says why it could not start', async () => {
  const failing = `console.log(JSON.stringify({ type: 'error', text: 'No microphone' })); process.exitCode = 1`
  const voice = new VoiceControl({}, script(failing), { bridge })
  const { kind, text } = await voice.toggle({ provider: 'p', model: 'm' })
  assert.equal(kind, 'error')
  assert.match(text, /No microphone/)
  assert.equal(voice.running, false)
})

test('/talk passes on what the user has to allow, and goes on waiting', async () => {
  const waiting = `console.log(JSON.stringify({ type: 'needs', text: 'Please switch on X' })); process.stdin.once('data', () => process.exit())`
  const voice = new VoiceControl({}, script(waiting), { bridge })
  assert.deepEqual(await voice.toggle({ provider: 'p', model: 'm' }), { kind: 'success', text: 'Please switch on X' })
  assert.equal(voice.running, true)
  await voice.toggle()
  assert.equal(voice.running, false)
})

test('/talk needs a model', async () => {
  const host = fakeHost()
  await apply(host.ctx, config())
  assert.equal((await host.talk.handler({ agent: { model: { current: () => undefined } } })).kind, 'error')
})

test('/talk refuses a model that gets no pictures', async () => {
  const host = fakeHost({ inputModalities: ['text'] })
  await apply(host.ctx, config())
  const { kind, text } = await host.talk.handler({ agent: { model: { current: () => ({ provider: 'p', model: 'blind' }) } } })
  assert.equal(kind, 'error')
  assert.match(text, /blind is set up without image input/)
})

test('the agent keeps off the desktop while the user controls it by voice', { skip: process.platform === 'win32' }, async () => {
  const uv = join(mkdtempSync(join(tmpdir(), 'talk-')), 'uv')
  writeFileSync(uv, `#!/bin/sh\necho '{"type":"ready","text":"Listening"}'\nread line\n`, { mode: 0o755 })
  const host = fakeHost()
  await apply(host.ctx, config({ uv }))
  const invocation = { agent: { model: { current: () => ({ provider: 'p', model: 'm' }) } } }
  assert.match((await host.talk.handler(invocation)).text, /^Listening/)
  assert.equal((await host.gate(call(), next)).kind, 'deny')
  assert.equal((await host.gate(call('bash'), next)).kind, 'allow')
  await host.talk.handler(invocation)
  assert.equal((await host.gate(call(), next)).kind, 'allow')
})
