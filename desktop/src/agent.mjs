/** The agent: one Python process while the user talks, or while a typed task runs. */
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'

const QUIT_MS = 4000
const LAST_WORDS_MS = 1500 // the answer of a typed task stays on the screen for a moment

/** Events: `event` (one of the agent's lines), `state` (running or not). */
export class Agent extends EventEmitter {
  #run

  /** @param launch `() => Promise<{ command, args, env, close() }>`: how to start the process, with its model endpoint */
  constructor(launch, { start = spawn } = {}) {
    super()
    this.launch = launch
    this.start = start
  }

  get running() {
    return this.#run !== undefined
  }

  get listening() {
    return this.#run?.mic === true
  }

  /** Starts to listen. */
  async talk() {
    const run = await this.#ensure()
    run.mic = true
    this.#send(run, 'mic on')
    this.emit('state')
  }

  /** Carries out a typed task. Resolves with `{ outcome, said }` when it has ended. */
  async type(text) {
    const run = await this.#ensure()
    const done = new Promise((resolve) => {
      run.tasks.push({ text, said: [], resolve })
    })
    this.#send(run, `text ${JSON.stringify(text)}`)
    this.emit('state')
    return done
  }

  /** Stops what it is doing. It goes on listening. */
  stop() {
    if (this.#run) this.#send(this.#run, 'stop')
  }

  /** Ends the process. */
  async end() {
    const run = this.#run
    if (!run) return
    if (!run.child) return void (run.cancelled = true)
    this.#send(run, 'quit')
    const timer = setTimeout(() => run.child.kill('SIGKILL'), QUIT_MS)
    await run.ended
    clearTimeout(timer)
  }

  #send(run, line) {
    if (run.child?.stdin.writable) run.child.stdin.write(`${line}\n`)
  }

  #ensure() {
    if (this.#run) return this.#run.started
    const run = { tasks: [], stderr: '', mic: false }
    this.#run = run
    run.started = this.#begin(run)
    run.started.catch(() => {
      this.#run = undefined
      this.emit('state')
    })
    return run.started
  }

  async #begin(run) {
    const { command, args, env, close } = await this.launch()
    if (run.cancelled) {
      close()
      throw new Error('Stopped')
    }
    run.child = this.start(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    run.child.stdin.on('error', () => {}) // it has already ended
    run.child.stderr.on('data', (data) => { run.stderr = (run.stderr + data).slice(-8000) })
    createInterface({ input: run.child.stdout }).on('line', (line) => {
      let event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      this.#handle(run, event)
    })
    run.ended = new Promise((resolve) => {
      run.child.once('error', (error) => { run.stderr += error.message; resolve(-1) })
      run.child.once('close', resolve)
    }).then((code) => {
      close()
      const failed = code !== 0 && code !== null && !run.reported
      if (failed) this.emit('event', { type: 'error', text: run.stderr.trim().split('\n').at(-1) || `The agent ended with code ${code}` })
      for (const task of run.tasks.splice(0)) task.resolve({ outcome: run.reported || failed ? 'error' : 'cancelled', said: task.said, error: run.reported })
      if (this.#run === run) this.#run = undefined
      this.emit('log', run.stderr)
      this.emit('state')
    })
    return run
  }

  #handle(run, event) {
    if (event.type === 'error') {
      run.reported = event.text
      run.tasks[0]?.said.push(event.text)
    }
    if (event.type === 'say') run.tasks[0]?.said.push(event.text)
    this.emit('event', event)
    // superseded: another task took its place, which has its own entry or is a spoken one
    if (event.type !== 'task') return
    const at = run.tasks.findIndex((task) => task.text === event.text)
    if (at >= 0) {
      const [task] = run.tasks.splice(at, 1)
      task.resolve({ outcome: event.outcome, said: task.said, error: run.reported })
    }
    run.reported = undefined
    if (!run.mic && run.tasks.length === 0) setTimeout(() => { if (!run.mic && run.tasks.length === 0) this.#send(run, 'quit') }, LAST_WORDS_MS)
  }
}
