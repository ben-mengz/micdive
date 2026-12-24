/**
 * MCP server for other AI programs, on 127.0.0.1 (Streamable HTTP). The tools run in one Python process of this app, so
 * the permissions of the system belong to this app and not to every program that calls it.
 */
import { spawn } from 'node:child_process'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'

const BODY_LIMIT = 16 * 1024 * 1024
const SESSION_LIMIT = 200
const START_MS = 60000

export const TASK_TOOL = {
  name: 'computer_task',
  description: 'Hand a whole task to the agent of this app, in plain words. It uses its own model, sees the screen itself, '
    + 'carries the task out step by step and checks the result. Use this if you cannot read images, or for a longer series of '
    + 'steps in one program. It needs up to several minutes. Afterwards look at the result with `computer_screenshot` or `computer_controls`.',
  inputSchema: {
    type: 'object',
    properties: { goal: { type: 'string', description: 'What to do, with all names and values, and in which program.' } },
    required: ['goal'],
  },
}

const text = (message, isError = false) => ({ content: [{ type: 'text', text: message }], isError })

/** A JSON-RPC server behind stdin and stdout. Started when it is first needed. */
export class Worker {
  #child
  #next = 1
  #waiting = new Map()

  constructor(launch, { start = spawn, log = () => {} } = {}) {
    this.launch = launch
    this.start = start
    this.log = log
  }

  #open() {
    if (this.#child) return this.#child
    const { command, args, env } = this.launch()
    const child = this.start(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.#child = child
    let stderr = ''
    child.stdin.on('error', () => {})
    child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-4000) })
    createInterface({ input: child.stdout }).on('line', (line) => {
      const reply = JSON.parse(line)
      this.#waiting.get(reply.id)?.resolve(reply)
      this.#waiting.delete(reply.id)
    })
    const ended = (error) => {
      if (this.#child !== child) return
      this.#child = undefined
      this.log(stderr)
      const reason = error?.message ?? stderr.trim().split('\n').at(-1) ?? ''
      for (const { reject } of this.#waiting.values()) reject(new Error(`The desktop tools ended. ${reason}`))
      this.#waiting.clear()
    }
    child.once('error', ended)
    child.once('close', () => ended())
    return child
  }

  /** @returns `{ id, reply }`; `cancel(id)` withdraws the request */
  request(method, params) {
    const child = this.#open()
    const id = this.#next++
    const reply = new Promise((resolve, reject) => this.#waiting.set(id, { resolve, reject }))
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    return { id, reply }
  }

  cancel(id) {
    this.#child?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } })}\n`)
    this.#waiting.get(id)?.resolve({ id, result: text('Stopped by the user.', true) })
    this.#waiting.delete(id)
  }

  close() {
    this.#child?.kill()
  }
}

/** The name a program gives itself, made safe to show. */
export function clientName(info) {
  const name = String(info?.title || info?.name || '').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 40)
  return name || 'Unknown program'
}

/**
 * @param host
 *   `worker`           a Worker with the desktop tools
 *   `token`, `port`
 *   `approve(name)`    asks the user, `true` if this program may operate the computer in this session
 *   `busy()`           a reason why the desktop is taken right now, or undefined
 *   `task(goal)`       runs a task with the agent of the app; undefined while no model is set up
 *   `stopTask()`
 *   `activity(event)`  `{ client, tool, text }` when a call begins, `{ client }` when all calls have ended
 */
export async function startMcp(host) {
  const expected = Buffer.from(`Bearer ${host.token}`)
  const sessions = new Map()
  const calls = new Map() // key -> { session, stop }

  async function allowed(session) {
    if (session.allowed) return true
    session.asking ??= host.approve(session.name).then((yes) => {
      session.allowed = yes
      session.refused = !yes
    }).finally(() => { session.asking = undefined })
    await session.asking
    return session.allowed
  }

  async function callTool(session, message) {
    const { name, arguments: args = {} } = message.params ?? {}
    if (session.refused) return text('The user did not allow this program to operate the computer. Do not try again unless the user asks for it.', true)
    if (!await allowed(session)) return text('The user did not allow this program to operate the computer.', true)
    const reason = host.busy()
    if (reason) return text(reason, true)
    const key = Symbol('call')
    host.activity({ client: session.name, tool: name, text: describe(name, args) })
    try {
      if (name === TASK_TOOL.name) {
        if (calls.size) return text('Another program is operating the computer right now. Try again when it has finished.', true)
        if (typeof args.goal !== 'string' || !args.goal.trim()) return text('Say in `goal` what to do.', true)
        const running = host.task(args.goal.trim())
        if (!running) return text('No model is set up in the app. Use the other tools, or ask the user to choose a model in its settings.', true)
        calls.set(key, { session, id: message.id, stop: host.stopTask })
        const { outcome, said, error } = await running
        const words = [...new Set(said)].join('\n')
        return text(`Outcome: ${outcome}${error ? ` (${error})` : ''}${words ? `\nThe agent said:\n${words}` : ''}`, outcome !== 'completed')
      }
      if ([...calls.values()].some((call) => call.stop === host.stopTask)) return text('A task is running. Wait until it has finished.', true)
      const { id, reply } = host.worker.request('tools/call', { name, arguments: args })
      calls.set(key, { session, id: message.id, stop: () => host.worker.cancel(id) })
      const { result, error } = await reply
      return result ?? text(error.message, true)
    } finally {
      calls.delete(key)
      if (calls.size === 0) host.activity({ client: session.name })
    }
  }

  async function answer(session, message) {
    const { id, method } = message
    const result = (value) => ({ jsonrpc: '2.0', id, result: value })
    try {
      if (method === 'ping') return result({})
      if (method === 'tools/call') return result(await callTool(session, message))
      const { reply } = host.worker.request(method, message.params)
      const inner = await Promise.race([reply, new Promise((_, reject) => { setTimeout(reject, START_MS, new Error('The desktop tools did not start in time')).unref() })])
      if (inner.error) return { ...inner, id }
      if (method === 'initialize') inner.result.serverInfo = { name: 'micdive', title: 'MicDive', version: host.version }
      if (method === 'tools/list') inner.result.tools.push(TASK_TOOL)
      return result(inner.result)
    } catch (error) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: error.message } }
    }
  }

  function refuse(request) {
    // A web page must never get here, not even through a name that points to 127.0.0.1.
    if (request.headers.origin !== undefined) return 403
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) return 403
    const given = Buffer.from(request.headers.authorization ?? '')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 401
    if (request.url !== '/mcp') return 404
    return undefined
  }

  async function handle(request, response) {
    const status = refuse(request)
    if (status) return response.writeHead(status).end()
    const sessionId = request.headers['mcp-session-id']
    if (request.method === 'DELETE') {
      sessions.delete(sessionId)
      return response.writeHead(204).end()
    }
    if (request.method !== 'POST') return response.writeHead(405, { allow: 'POST, DELETE' }).end()
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > BODY_LIMIT) return response.writeHead(413).end()
      chunks.push(chunk)
    }
    let message
    try {
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return response.writeHead(400).end()
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) return response.writeHead(400).end()
    let session = sessions.get(sessionId)
    const head = { 'content-type': 'application/json' }
    if (message.method === 'initialize') {
      session = { name: clientName(message.params?.clientInfo) }
      head['mcp-session-id'] = randomUUID()
      sessions.set(head['mcp-session-id'], session)
      if (sessions.size > SESSION_LIMIT) sessions.delete(sessions.keys().next().value)
    } else if (!session) {
      return response.writeHead(sessionId ? 404 : 400).end()
    }
    if (message.id === undefined || message.method === undefined) {
      if (message.method === 'notifications/cancelled') {
        for (const call of calls.values()) if (call.session === session && call.id === message.params?.requestId) call.stop()
      }
      return response.writeHead(202).end()
    }
    const body = JSON.stringify(await answer(session, message))
    if (!response.destroyed) response.writeHead(200, head).end(body)
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => { if (!response.headersSent) response.writeHead(500).end() })
  })
  server.requestTimeout = 0 // a task can take minutes
  await new Promise((resolve, reject) => server.once('error', reject).listen(host.port, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    /** Stops every call that is running, for all programs. */
    stop() {
      for (const call of calls.values()) call.stop()
    },
    get active() {
      return calls.size > 0
    },
    close() {
      server.close()
      server.closeAllConnections()
      host.worker.close()
    },
  }
}

function describe(name, args) {
  if (name === TASK_TOOL.name) return String(args.goal ?? '')
  if (name === 'computer_action') return [args.commands ?? []].flat().join('\n')
  if (name === 'computer_open') return String(args.app ?? args.url ?? '')
  return ''
}
