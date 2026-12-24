import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { clientName, startMcp } from '../src/mcp.mjs'

let server
afterEach(() => server?.close())

async function open(changes = {}) {
  const events = { asked: [], calls: [], cancelled: [], stopped: 0, activity: [] }
  let finish
  const worker = {
    request(method, params) {
      if (method === 'initialize') return { id: 0, reply: Promise.resolve({ result: { serverInfo: {}, capabilities: {} } }) }
      if (method === 'tools/list') return { id: 0, reply: Promise.resolve({ result: { tools: [{ name: 'computer_action' }] } }) }
      events.calls.push(params)
      if (params.arguments?.slow) return { id: 7, reply: new Promise((resolve) => { finish = resolve }) }
      return { id: 1, reply: Promise.resolve({ result: { content: [], isError: false } }) }
    },
    cancel(id) { events.cancelled.push(id); finish({ result: { content: [{ type: 'text', text: 'Stopped' }], isError: true } }) },
    close() {},
  }
  server = await startMcp({
    worker, token: 'secret', port: 0, version: '1', approve: async (name) => { events.asked.push(name); return true }, busy: () => undefined,
    task: (goal) => Promise.resolve({ outcome: 'completed', said: [`did ${goal}`] }), stopTask: () => { events.stopped += 1 },
    activity: (event) => events.activity.push(event), ...changes,
  })
  let session
  const post = (body, headers = {}) => fetch(server.url, {
    method: 'POST', headers: { authorization: 'Bearer secret', ...(session && { 'mcp-session-id': session }), ...headers }, body: JSON.stringify(body),
  })
  const call = async (name, args, id = 5) => (await (await post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })).json()).result
  const first = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'Claude <b>Code' } } })
  session = first.headers.get('mcp-session-id')
  return { events, post, call }
}

test('refuses web pages, other names for this computer, and callers without the token', async () => {
  const { post } = await open()
  assert.equal((await post({}, { origin: 'http://127.0.0.1' })).status, 403)
  assert.equal((await post({}, { authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await post({ id: 1, method: 'ping' }, { 'mcp-session-id': 'gone' })).status, 404)
})

test('asks once per connection and names the program', async () => {
  const { events, call, post } = await open()
  const { result } = await (await post({ id: 2, method: 'tools/list' })).json()
  assert.deepEqual(result.tools.map(({ name }) => name), ['computer_action', 'computer_task'])
  assert.equal(events.asked.length, 0) // looking at the list is free
  await Promise.all([call('computer_action', { commands: 'click 1 1' }), call('computer_action', {}, 6)])
  assert.deepEqual(events.asked, ['Claude bCode'])
  assert.deepEqual(events.activity.at(-1), { client: 'Claude bCode' })
})

test('without permission nothing runs', async () => {
  const { events, call } = await open({ approve: async () => false })
  assert.equal((await call('computer_action', {})).isError, true)
  assert.match((await call('computer_task', { goal: 'x' })).content[0].text, /did not allow/)
  assert.equal(events.calls.length, 0)
})

test('waits while the user talks', async () => {
  const { events, call } = await open({ busy: () => 'The user is talking' })
  assert.equal((await call('computer_action', {})).content[0].text, 'The user is talking')
  assert.equal(events.calls.length, 0)
})

test('a program can cancel its call, and the user can stop all', async () => {
  const { events, call, post } = await open()
  const slow = call('computer_action', { slow: true }, 9)
  while (!server.active) await new Promise((resolve) => setTimeout(resolve, 5))
  await post({ method: 'notifications/cancelled', params: { requestId: 8 } })
  assert.deepEqual(events.cancelled, [])
  await post({ method: 'notifications/cancelled', params: { requestId: 9 } })
  assert.equal((await slow).isError, true)
  const second = call('computer_action', { slow: true }, 10)
  while (!server.active) await new Promise((resolve) => setTimeout(resolve, 5))
  server.stop()
  assert.equal((await second).isError, true)
})

test('a whole task goes to the agent of the app', async () => {
  const { call } = await open()
  assert.equal((await call('computer_task', { goal: 'save' })).content[0].text, 'Outcome: completed\nThe agent said:\ndid save')
  assert.equal((await call('computer_task', {})).isError, true)
})

test('names are safe to show', () => {
  assert.equal(clientName({ name: 'x\n\u202Ey' }), 'xy')
  assert.equal(clientName(undefined), 'Unknown program')
})
