import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { Agent } from '../src/agent.mjs'

/** Stands in for python/agent.py. */
const SCRIPT = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const say = (event) => console.log(JSON.stringify(event))
  if (line.startsWith('text ')) {
    const text = JSON.parse(line.slice(5))
    if (text === 'crash') { console.error('no module'); process.exit(1) }
    if (text === 'wait') return
    say({ type: 'say', text: 'ok ' + text }); say({ type: 'task', text, outcome: 'completed' })
  }
  if (line === 'stop') say({ type: 'task', text: 'wait', outcome: 'cancelled' })
  if (line === 'quit') process.exit(0)
}).on('close', () => process.exit(0))`

function make() {
  let closed = 0
  const agent = new Agent(async () => ({ command: process.execPath, args: ['-e', SCRIPT], env: {}, close: () => { closed += 1 } }), { start: spawn })
  const events = []
  agent.on('event', (event) => events.push(event))
  return { agent, events, closed: () => closed }
}

const ended = async (agent) => { while (agent.running) await new Promise((resolve) => agent.once('state', resolve)) }

test('a typed task reports its result, then the process ends', async () => {
  const { agent, closed } = make()
  assert.deepEqual(await agent.type('save'), { outcome: 'completed', said: ['ok save'], error: undefined })
  await ended(agent)
  assert.equal(closed(), 1)
})

test('while listening it stays after a task, until ended', async () => {
  const { agent } = make()
  await agent.talk()
  await agent.type('save')
  await new Promise((resolve) => setTimeout(resolve, 1800))
  assert.equal(agent.listening, true)
  await agent.end()
  assert.equal(agent.running, false)
})

test('stop and a crash both end the waiting', async () => {
  const { agent, events } = make()
  const waiting = agent.type('wait')
  await new Promise((resolve) => setTimeout(resolve, 200))
  agent.stop()
  assert.equal((await waiting).outcome, 'cancelled')
  await ended(agent)
  assert.equal((await agent.type('crash')).outcome, 'error')
  assert.equal(events.at(-1).text, 'no module')
})
