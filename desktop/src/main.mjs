/** MicDive: the window with the settings, the tray icon, the shortcut, and what ties agent, model and MCP server together. */
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, safeStorage, screen, shell, systemPreferences, Tray,
} from 'electron'
import { Agent } from './agent.mjs'
import { connect, isAdded, programs, snippets } from './clients.mjs'
import { startMcp, Worker } from './mcp.mjs'
import { baseUrl, checkModel, listModels, PRESETS, startModelEndpoint } from './model.mjs'
import { newToken, Settings, SPEECH_KEY } from './settings.mjs'
import { readWords, SPEECH_SERVICES, speechTarget, transcribe } from './speech.mjs'
import { testFeed, Updater } from './updater.mjs'
import { translator } from './words.mjs'
import { installRuntime, planRuntime, readyRuntime } from './windows-bootstrap.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI = join(HERE, '..', 'ui')
const mac = process.platform === 'darwin'
const LOG_LINES = 200
const PAGES = {
  accessibility: 'Privacy_Accessibility',
  screen: 'Privacy_ScreenCapture',
  microphone: 'Privacy_Microphone',
}
const LINKS = new Set([
  'https://github.com/MiG-NJU/MiniSkydive', 'https://arxiv.org/abs/2612.35593', 'https://github.com/FunAudioLLM/SenseVoice',
  'https://huggingface.co/FunAudioLLM/SenseVoiceSmall',
  'https://github.com/QwenAudio/SenseVoice/blob/995f3f014d60436dd3f0272b1cad4daa6a46d35c/MODEL_LICENSE.md',
  'https://github.com/k2-fsa/sherpa-onnx', 'https://github.com/QwenLM/Qwen3-ASR', 'https://github.com/snakers4/silero-vad', 'https://github.com/CursorTouch/MacOS-MCP',
  'https://github.com/CursorTouch/Windows-MCP', 'https://github.com/yinkaisheng/Python-UIAutomation-for-Windows',
  'https://www.electronjs.org', 'https://www.python.org',
])

let window
let pill
let tray
let settings
let agent
let mcp
let mcpError = ''
let updater
let replace // the last step of an update, run after the agent has stopped
let label = ''
let quitting = false
let runtimeExecutable
let runtimeWindow
let runtimeSetupAbort
const log = []

app.setName('MicDive')
if (process.env.MICDIVE_DATA) app.setPath('userData', process.env.MICDIVE_DATA)
if (process.platform === 'win32') app.setAppUserModelId('org.edmore.micdive')

const word = (key, ...values) => translator(settings.values.language)(key, ...values)

// ---- the Python side ----

const RESOURCES = app.isPackaged ? process.resourcesPath : join(HERE, '..', '..')
const PYTHON_DIR = app.isPackaged ? join(RESOURCES, 'agent', 'python') : join(HERE, '..', 'python')
const SOURCE_DIR = app.isPackaged ? join(RESOURCES, 'agent', 'src') : join(RESOURCES, 'src')

function python() {
  if (process.env.MICDIVE_PYTHON) return process.env.MICDIVE_PYTHON
  if (runtimeExecutable) return runtimeExecutable
  const home = app.isPackaged ? join(RESOURCES, 'python') : join(HERE, '..', 'vendor', 'python')
  return process.platform === 'win32' ? join(home, 'python.exe') : join(home, 'bin', 'python3')
}

/** Windows packaged app only. Explicit consent precedes all upstream downloads. */
async function windowsRuntime() {
  const plan = await planRuntime(app.getPath('userData'), join(RESOURCES, 'requirements-windows-x64.lock'))
  if (await readyRuntime(plan)) return plan.executable
  const zh = settings.values.language === 'zh'
  for (;;) {
    const consent = await dialog.showMessageBox({
      type: 'question', title: 'MicDive', noLink: true, defaultId: 2, cancelId: 2,
      message: zh ? '首次运行：准备 Python 环境' : 'First run: prepare the Python environment',
      detail: zh
        ? 'Windows 版不包含 Python 或原生依赖。继续后，将从 Astral 官方 GitHub 发布下载 Python 3.12.16，并直接从 PyPI 下载校验过哈希的依赖。安装仅位于 MicDive 的个人数据目录，不修改系统 Python。Python、Microsoft VC Runtime 和各依赖的上游许可适用。请先查看许可；只有同意后才开始下载。需要联网，可能耗时几分钟。'
        : 'The Windows installer does not contain Python or native dependencies. Continuing downloads Python 3.12.16 from Astral’s official GitHub release and hash-pinned dependencies directly from PyPI, to MicDive’s private user-data folder only. System Python is not changed. The upstream Python, Microsoft VC Runtime and dependency licences apply. Review the terms before agreeing. Internet access is required and setup may take several minutes.',
      buttons: zh ? ['同意并下载', '查看许可', '退出'] : ['Agree and download', 'Review licences', 'Quit'],
    })
    if (consent.response === 2) return undefined
    if (consent.response === 1) {
      await shell.openExternal('https://docs.python.org/3/license.html')
      await shell.openExternal('https://visualstudio.microsoft.com/license-terms/vs2022-cruntime/')
      await shell.openPath(join(RESOURCES, 'NOTICE.txt'))
      await shell.openPath(join(RESOURCES, 'third-party-licenses'))
      continue
    }
    if (consent.response !== 0) return undefined
    const controller = new AbortController()
    runtimeSetupAbort = controller
    let cancelled = false
    runtimeWindow = new BrowserWindow({ width: 540, height: 245, resizable: false, minimizable: false, title: 'MicDive setup', show: true, autoHideMenuBar: true })
    runtimeWindow.on('close', () => { cancelled = true; controller.abort() })
    runtimeWindow.loadFile(join(UI, 'runtime.html'))
    try {
      return await installRuntime(plan, { fetch: net.fetch.bind(net), signal: controller.signal, stage: text => {
        if (runtimeWindow && !runtimeWindow.isDestroyed()) runtimeWindow.setTitle(`MicDive: ${text}`)
      } })
    } catch (error) {
      if (cancelled || quitting) return undefined
      if (!runtimeWindow.isDestroyed()) runtimeWindow.destroy()
      const retry = await dialog.showMessageBox({ type: 'error', title: 'MicDive', message: zh ? 'Python 环境准备失败' : 'Python setup failed',
        detail: `${error.message}\n${zh ? '请检查网络后重试。' : 'Check the network and try again.'}`,
        buttons: zh ? ['重试', '退出'] : ['Retry', 'Quit'], defaultId: 1, cancelId: 1 })
      if (retry.response !== 0) return undefined
    } finally {
      runtimeSetupAbort = undefined
      if (runtimeWindow && !runtimeWindow.isDestroyed()) runtimeWindow.destroy()
      runtimeWindow = undefined
    }
  }
}
const environment = () => ({
  PYTHONPATH: SOURCE_DIR,
  PYTHONDONTWRITEBYTECODE: '1', // the signed app must not change
  PYTHONUTF8: '1',
  SKYDIVE_CONTROL_TABLE: settings.values.controlTable ? '1' : '0',
})

/** Sends a recording to the chosen service. */
function hear(audio) {
  const { language, words, cloud } = settings.values.voice
  return transcribe({ ...speechTarget(cloud), key: settings.key(SPEECH_KEY), language, words, fetch: net.fetch.bind(net) }, audio)
}

const speechEnvironment = () => {
  const { language, engine, words } = settings.values.voice
  return { APP_VOICE_LANGUAGE: language, APP_SPEECH_ENGINE: engine, APP_SPEECH_WORDS: JSON.stringify(words) }
}

async function launchAgent() {
  const { model, values: { voice } } = settings
  const endpoint = await startModelEndpoint({ url: baseUrl(model), key: settings.key(model.id), thinking: model.thinking, fetch: net.fetch.bind(net) }, hear)
  return {
    command: python(),
    args: [join(PYTHON_DIR, 'agent.py')],
    env: {
      ...environment(),
      SKYDIVE_API_BASE_URL: endpoint.url,
      SKYDIVE_API_TOKEN: endpoint.token,
      SKYDIVE_MODEL: model.name,
      SKYDIVE_MCP_COORD_SPACE: model.coordSpace,
      ...speechEnvironment(),
      APP_VOICE_DEVICE: voice.device,
    },
    close: endpoint.close,
  }
}

function microphones() {
  return new Promise((resolve) => {
    execFile(python(), [join(PYTHON_DIR, 'agent.py'), 'devices'], { env: { ...process.env, ...environment() }, timeout: 20000, windowsHide: true },
      (error, stdout) => {
        try {
          resolve(JSON.parse(stdout.trim().split('\n').at(-1)))
        } catch {
          resolve([])
        }
      })
  })
}

let speechTest

/** Lets the chosen recognition read a recorded sentence, with the same code as while talking. Downloads the engine if needed. */
async function testSpeech() {
  speechTest?.kill()
  const endpoint = await startModelEndpoint({}, hear)
  const recording = join(app.getPath('userData'), 'speech-check.wav')
  writeFileSync(recording, readFileSync(join(UI, 'speech-check.wav'))) // Python cannot read inside the packed app
  const child = spawn(python(), [join(PYTHON_DIR, 'agent.py'), 'hear', recording], {
    env: { ...process.env, ...environment(), ...speechEnvironment(), SKYDIVE_API_BASE_URL: endpoint.url, SKYDIVE_API_TOKEN: endpoint.token }, windowsHide: true,
  })
  speechTest = child
  let result
  let stderr = ''
  child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-2000) })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const event = JSON.parse(line)
    if (event.type === 'state') window.webContents.send('speech', event.text)
    else result = event
  })
  await new Promise((resolve) => { child.once('error', resolve).once('close', resolve) })
  endpoint.close()
  rmSync(recording, { force: true })
  if (speechTest === child) speechTest = undefined
  if (!result || result.type === 'error') throw new Error(result?.text ?? (stderr.trim().split('\n').at(-1) || word('speech.stopped')))
  return { text: result.text, seconds: result.seconds }
}

// ---- talking and typing ----

/** Why the agent cannot start, as a page of the settings that solves it, or undefined. */
function missing() {
  const { model } = settings
  return !model || !baseUrl(model) || !model.name ? 'model' : undefined
}

function show(page) {
  if (!window) { runtimeWindow?.show(); return }
  window.show()
  window.focus()
  if (page) window.webContents.send('page', page)
}

/** Out of the way: the agent works in the window that was in front before this one. */
function stepAside() {
  if (!window.isVisible()) return
  if (mac) app.hide()
  else window.minimize()
}

async function talk() {
  if (agent.running && agent.listening) return agent.end()
  if (missing()) return show('model')
  if (mac && !await systemPreferences.askForMediaAccess('microphone')) return show('permissions')
  mcp?.stop()
  stepAside()
  try {
    await agent.talk()
  } catch (error) {
    note({ type: 'error', text: error.message })
  }
}

async function typeTask(text) {
  if (missing()) return show('model')
  mcp?.stop()
  stepAside()
  try {
    await agent.type(text)
  } catch (error) {
    note({ type: 'error', text: error.message })
  }
}

function toggle() {
  if (mcp?.active) return mcp.stop()
  if (agent.running) return agent.end()
  return talk()
}

function note(event) {
  if (event.type === 'state' && event.text === 'Paused') return // the session before the microphone is on
  if (['state', 'ready', 'needs'].includes(event.type)) label = event.text
  const last = log.at(-1)
  if (event.type === 'heard' && last?.type === 'heard' && !last.final) log.pop() // the same sentence, further on
  if (['heard', 'say', 'ask', 'task', 'error', 'needs', 'action', 'client'].includes(event.type)) {
    log.push({ ...event, at: Date.now() })
    log.splice(0, log.length - LOG_LINES)
  }
  push()
}

// ---- MCP server for other programs ----

const entry = () => ({ python: python(), bridge: join(PYTHON_DIR, 'stdio_bridge.py'), connection: connectionFile() })
const connectionFile = () => join(app.getPath('userData'), 'mcp.json')

async function approve(name) {
  const { approval, alwaysAllowed } = settings.values.mcp
  if (approval === 'never' || alwaysAllowed.includes(name)) return true
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'MicDive',
    message: word('ask.title', name),
    detail: word('ask.detail'),
    buttons: [word('ask.once'), word('ask.always'), word('ask.no')],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  })
  if (response === 1) settings.update({ mcp: { alwaysAllowed: [...alwaysAllowed, name] } })
  push()
  return response !== 2
}

async function restartMcp() {
  mcp?.close()
  mcp = undefined
  mcpError = ''
  const { enabled, port, token } = settings.values.mcp
  if (enabled) {
    const worker = new Worker(() => ({
      command: python(),
      args: ['-m', 'skydive_agent.mcp_server'],
      env: { ...environment(), SKYDIVE_MCP_DESKTOP_ONLY: '1', SKYDIVE_MCP_COORD_SPACE: settings.values.mcp.coordSpace },
    }))
    try {
      mcp = await startMcp({
        worker, token, port, version: app.getVersion(), approve,
        busy: () => (agent.running ? 'The user is operating the computer with MicDive right now. Wait until they have finished.' : undefined),
        task: (goal) => (missing() ? undefined : agent.type(goal)),
        stopTask: () => agent.end(),
        activity: showActivity,
      })
      const start = app.isPackaged ? (mac ? ['open', '-a', process.execPath.split('/Contents/')[0]] : [process.env.APPIMAGE ?? process.execPath]) : [process.execPath, join(HERE, '..')]
      writeFileSync(connectionFile(), JSON.stringify({ url: mcp.url, token, start }), { mode: 0o600 })
    } catch (error) {
      mcpError = error.code === 'EADDRINUSE' ? word('mcp.portTaken', port) : error.message
      worker.close()
    }
  }
  push()
}

/** While another program works, a small bar says which one, with a button that stops it. */
function showActivity({ client, tool, text }) {
  if (!tool) return pill?.hide()
  note({ type: 'client', client, text: text || tool })
  if (!pill) {
    pill = new BrowserWindow({
      width: 460, height: 52, show: false, frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, hasShadow: false,
      alwaysOnTop: true, ...(mac && { type: 'panel' }), webPreferences: { preload: join(HERE, 'preload.cjs') },
    })
    pill.setAlwaysOnTop(true, 'screen-saver')
    pill.setContentProtection(true) // not in the screenshots
    pill.loadFile(join(UI, 'pill.html'))
    pill.webContents.once('did-finish-load', () => pill.webContents.send('activity', word('pill.text', client), word('stop')))
  }
  const { x, y, width } = screen.getPrimaryDisplay().workArea
  pill.setPosition(Math.round(x + (width - 460) / 2), y + 8)
  pill.webContents.send('activity', word('pill.text', client), word('stop'))
  pill.showInactive()
}

// ---- the window ----

function permissions() {
  if (!mac) return undefined
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    microphone: systemPreferences.getMediaAccessStatus('microphone') === 'granted',
  }
}

function state() {
  const { mcp: { token, ...mcpSettings }, ...values } = settings.values
  const url = mcp?.url ?? `http://127.0.0.1:${mcpSettings.port}/mcp`
  return {
    settings: { ...values, mcp: mcpSettings },
    models: values.models.map((model) => ({ ...model, url: baseUrl(model), hasKey: settings.key(model.id) !== '' })),
    language: settings.values.language,
    platform: process.platform,
    version: app.getVersion(),
    presets: PRESETS,
    speech: { services: SPEECH_SERVICES, hasKey: settings.key(SPEECH_KEY) !== '' },
    problem: settings.problem,
    missing: missing(),
    running: agent.running,
    listening: agent.listening,
    label: agent.running ? label : '',
    update: updater.state,
    log,
    permissions: permissions(),
    misplaced: mac && app.isPackaged && !app.isInApplicationsFolder(),
    mcp: {
      running: mcp !== undefined,
      error: mcpError,
      snippets: snippets({ url, token, ...entry() }),
      programs: Object.entries(programs()).map(([name, file]) => ({
        name, connected: isAdded(file, entry()), installed: existsSync(name === 'Claude Code' ? file : dirname(file)),
      })),
    },
  }
}

function push() {
  if (window && !window.isDestroyed()) window.webContents.send('state', state())
  if (!tray) return
  tray.setToolTip(agent.running ? `MicDive: ${label}` : 'MicDive')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: agent.running ? word('end') : word('talk'), accelerator: settings.values.hotkey || undefined, click: toggle },
    ...(agent.running || mcp?.active ? [{ label: word('stop'), click: () => { agent.stop(); mcp?.stop() } }] : []),
    { type: 'separator' },
    { label: word('open'), click: () => show() },
    ...(updater.state.latest ? [{ label: word('update', updater.state.latest), click: () => show('general') }] : []),
    { label: word('quit'), click: () => app.quit() },
  ]))
}

function setHotkey() {
  globalShortcut.unregisterAll()
  const { hotkey } = settings.values
  if (!hotkey) return true
  try {
    return globalShortcut.register(hotkey, toggle)
  } catch {
    return false
  }
}

function byId(id) {
  const model = settings.values.models.find((candidate) => candidate.id === id)
  if (!model) throw new Error('no such model')
  return model
}

const HANDLERS = {
  state,
  talk,
  type: (text) => { typeTask(String(text).trim()) },
  stop: () => { agent.stop(); mcp?.stop() },
  end: () => agent.end(),
  async save(patch) {
    const before = settings.values
    settings.update(patch)
    const now = settings.values
    if (now.hotkey !== before.hotkey && !setHotkey()) {
      settings.update({ hotkey: before.hotkey })
      setHotkey()
      throw new Error(word('hotkey.taken'))
    }
    if (now.openAtLogin !== before.openAtLogin) app.setLoginItemSettings({ openAtLogin: now.openAtLogin })
    if (JSON.stringify([now.mcp.enabled, now.mcp.port, now.mcp.coordSpace, now.controlTable]) !== JSON.stringify([before.mcp.enabled, before.mcp.port, before.mcp.coordSpace, before.controlTable])) await restartMcp()
    push()
  },
  addModel(patch) {
    const id = settings.addModel(patch)
    push()
    return id
  },
  updateModel(id, patch) {
    const old = byId(id)
    // A result belongs to the model that was tested, and a key to the service that it was typed in for.
    const other = ['preset', 'baseUrl', 'name'].some((key) => key in patch && patch[key] !== old[key])
    if ('preset' in patch && patch.preset !== old.preset) settings.setKey(id, '')
    settings.updateModel(id, { ...(other && { test: '', thinking: 'none', coordSpace: 'pixel' }), ...patch })
    push()
  },
  removeModel: (id) => { settings.removeModel(id); push() },
  key: (id, key) => { settings.setKey(byId(id).id, String(key)); push() },
  listModels: (id) => listModels({ url: baseUrl(byId(id)), key: settings.key(id), fetch: net.fetch.bind(net) }),
  async testModel(id) {
    const model = byId(id)
    const result = await checkModel({ url: baseUrl(model), key: settings.key(id), name: model.name, image: readFileSync(join(UI, 'model-check.png')), fetch: net.fetch.bind(net) })
    settings.updateModel(id, { thinking: result.thinking, test: JSON.stringify(result), ...(result.sees && { coordSpace: result.coordSpace }) })
    push()
  },
  microphones,
  testSpeech,
  words: (text) => { settings.update({ voice: { words: readWords(text) } }); push() },
  speechKey: (key) => { settings.setKey(SPEECH_KEY, String(key)); push() },
  speechService(service) {
    // A key and a model name belong to the service that they were typed in for.
    if (service === settings.values.voice.cloud.service) return
    settings.setKey(SPEECH_KEY, '')
    settings.update({ voice: { cloud: { service, baseUrl: '', name: '' } } })
    push()
  },
  async permission(name) {
    if (!mac || !(name in PAGES)) return
    // Asking puts the app on the list, so that the user only has to switch it on.
    if (name === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true)
    if (name === 'microphone' && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') {
      await systemPreferences.askForMediaAccess('microphone')
      return push()
    }
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${PAGES[name]}`)
  },
  /** For entries that belong to an older signature of MicDive: macOS shows them as switched on and does not accept them. */
  async resetPermissions() {
    if (!mac || !app.isPackaged) return
    for (const service of ['Accessibility', 'ScreenCapture', 'Microphone']) {
      await new Promise((resolve, reject) => execFile('/usr/bin/tccutil', ['reset', service, 'org.edmore.micdive'], (error, _out, text) => (error ? reject(new Error(text || error.message)) : resolve())))
    }
    app.relaunch()
    app.quit()
  },
  async updates(what, value) {
    if (what === 'check') await updater.check({ manual: true })
    if (what === 'auto') await updater.setAutoCheck(value)
    if (what === 'notes') await shell.openExternal(updater.state.notesUrl)
    if (what === 'install') await installUpdate()
  },
  restart: () => { app.relaunch(); app.quit() },
  copy: (name) => { clipboard.writeText(state().mcp.snippets[name] ?? '') },
  async connect(name) {
    await connect(name, entry())
    push()
  },
  async newToken() {
    settings.update({ mcp: { token: newToken() } })
    await restartMcp()
  },
  link: (url) => { if (LINKS.has(url)) shell.openExternal(url) },
}

// ---- updates ----

const CHECK_EVERY = 6 * 60 * 60 * 1000

async function startUpdater() {
  updater = new Updater({
    version: app.getVersion(), packaged: app.isPackaged, exe: app.getPath('exe'), dataDir: app.getPath('userData'),
    fetch: net.fetch.bind(net), feed: testFeed(process.env.MICDIVE_UPDATE_FEED),
  })
  await updater.init()
  updater.on('state', push)
  const check = () => { if (updater.state.autoCheck) updater.check() }
  setTimeout(check, 10000)
  setInterval(check, CHECK_EVERY)
}

/** The user pressed the button: download, verify, and quit for the exchange. */
async function installUpdate() {
  if (updater.busy || replace) return
  if (updater.state.phase === 'available') await updater.download()
  if (updater.state.phase !== 'ready') return
  replace = await updater.prepare().catch(() => undefined) // the reason is in updater.state
  if (replace) app.quit()
}

function createWindow() {
  window = new BrowserWindow({
    width: 980, height: 700, minWidth: 760, minHeight: 540, title: 'MicDive', show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#262522' : '#FAF9F5',
    ...(mac && { titleBarStyle: 'hiddenInset' }), autoHideMenuBar: true,
    icon: join(UI, 'icon.png'),
    webPreferences: { preload: join(HERE, 'preload.cjs') },
  })
  window.loadFile(join(UI, 'index.html'))
  window.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) window.show() })
  window.on('focus', push) // the permissions may have changed meanwhile
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    window.hide()
  })
}

async function finish() {
  if (agent.running) await agent.end()
  try {
    await replace?.()
  } catch (error) {
    updater.failed(error) // the old version stays and comes back
    app.relaunch()
  }
}

function menu() {
  // macOS takes copy and paste in text fields from this menu.
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null)
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => show())
  app.on('activate', () => show())
  app.on('window-all-closed', () => {})
  app.on('before-quit', (event) => {
    if (quitting) return
    quitting = true
    runtimeSetupAbort?.abort()
    speechTest?.kill()
    if (!agent?.running && !replace) return void mcp?.close()
    event.preventDefault() // the agent releases mouse and keyboard first
    mcp?.close()
    finish().finally(() => app.quit())
  })
  app.whenReady().then(async () => {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const encrypted = safeStorage.isEncryptionAvailable()
    settings = new Settings(join(app.getPath('userData'), 'settings.json'), {
      encrypt: (text) => (encrypted ? `safe:${safeStorage.encryptString(text).toString('base64')}` : `plain:${Buffer.from(text).toString('base64')}`),
      decrypt: (text) => {
        const data = Buffer.from(text.slice(text.indexOf(':') + 1), 'base64')
        return text.startsWith('safe:') ? safeStorage.decryptString(data) : data.toString()
      },
    })
    if (process.platform === 'win32' && app.isPackaged && !process.env.MICDIVE_PYTHON) {
      try { runtimeExecutable = await windowsRuntime() } catch (error) { dialog.showErrorBox('MicDive', error.message) }
      if (!runtimeExecutable) { app.quit(); return }
    }
    agent = new Agent(launchAgent)
    agent.on('event', note)
    agent.on('log', (text) => writeFileSync(join(app.getPath('userData'), 'last-session.log'), text))
    agent.on('state', () => {
      // The user started it from this window, so the result is shown there. Not in front: they may be typing elsewhere.
      if (!agent.running && window.isMinimized()) window.showInactive()
      push()
    })
    for (const [name, handler] of Object.entries(HANDLERS)) {
      ipcMain.handle(name, async (event, ...args) => {
        if (!event.senderFrame.url.startsWith('file://')) throw new Error('not allowed')
        try {
          return { value: await handler(...args) }
        } catch (error) {
          return { error: error.message }
        }
      })
    }
    await startUpdater()
    menu()
    createWindow()
    const icon = nativeImage.createFromPath(join(UI, mac ? 'trayTemplate.png' : 'tray.png'))
    tray = new Tray(icon)
    tray.on('click', () => { if (!mac) show() })
    setHotkey()
    await restartMcp()
  })
}
