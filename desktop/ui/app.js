import { WORDS } from './words.js'

const app = window.app
const $ = (id) => document.getElementById(id)
let state
let format = 'json'
let editing = '' // id of the model in the form

const t = (key, ...values) => WORDS[key][state.language === 'zh' ? 1 : 0].replace(/\{(\d)\}/g, (_match, index) => values[index])

function element(tag, { text, ...properties } = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties)
  if (text !== undefined) node.textContent = text
  node.append(...children)
  return node
}

function shortcut(hotkey) {
  if (!hotkey) return t('general.hotkeyOff')
  const mac = state.platform === 'darwin'
  const names = mac
    ? { CommandOrControl: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Space: 'Space', Super: '⌘' }
    : { CommandOrControl: 'Ctrl', Control: 'Ctrl', Super: 'Win' }
  return hotkey.split('+').map((key) => names[key] ?? key).join(mac ? ' ' : '+')
}

function showPage(name) {
  for (const section of document.querySelectorAll('section')) section.classList.toggle('shown', section.id === name)
  for (const button of document.querySelectorAll('nav button')) button.toggleAttribute('aria-current', button.dataset.page === name)
  if (name === 'voice') listMicrophones()
}

/** Sends a change and shows a refusal beside the field. */
async function save(patch, output) {
  try {
    await app.save(patch)
  } catch (error) {
    if (!output) throw error
    output.textContent = error.message
    output.className = 'bad'
  }
}

const at = (path) => path.split('.').reduce((value, key) => value[key], state.settings)
const nested = (path, value) => path.split('.').reduceRight((inner, key) => ({ [key]: inner }), value)

/** Does not touch a field that the user is typing in. */
function fill(input, value) {
  if (document.activeElement !== input) input.value = value
}

const allowed = () => !state.permissions || Object.values(state.permissions).every(Boolean)

const LABELS = { Listening: 'label.listening', Working: 'label.working', 'Preparing speech recognition': 'label.preparing', Idle: 'talk.starting', '': 'talk.starting' }

/** The agent reports in English. */
function label(text) {
  if (text in LABELS) return t(LABELS[text])
  const percent = /^Downloading speech recognition: (\d+)%$/.exec(text)
  return percent ? t('label.download', percent[1]) : text
}

function drawTalk() {
  document.body.classList.toggle('running', state.running)
  $('status').textContent = state.running ? label(state.label) : t('talk.idle')
  $('hint').textContent = state.running ? t('talk.runningHint') : t('talk.idleHint', shortcut(state.settings.hotkey))
  $('missing').hidden = !state.missing
  $('denied').hidden = Boolean(state.missing) || allowed()
  $('stop').hidden = !state.running
  const log = $('log')
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40
  log.replaceChildren(...state.log.map((entry) => {
    const name = entry.type === 'client' ? entry.client : t(`log.${entry.type}`)
    const text = entry.type === 'task' ? t(`outcome.${['completed', 'cancelled', 'superseded'].includes(entry.outcome) ? entry.outcome : 'other'}`, entry.text) : entry.text
    return element('li', { className: entry.type === 'client' ? 'action' : entry.type }, element('span', { text: name }), element('span', { text }))
  }))
  if (atEnd) log.scrollTop = log.scrollHeight
}

const SERVICES = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', qwen: 'Qwen (Alibaba Cloud)', openrouter: 'OpenRouter', ollama: 'Ollama', lmstudio: 'LM Studio' }
const service = (preset) => SERVICES[preset] ?? t(`model.${preset}`)
const edited = () => state.models.find(({ id }) => id === editing)

function edit(id) {
  editing = id
  $('found').replaceChildren()
  $('foundRow').hidden = true
  $('modelResult').textContent = ''
  $('key').value = ''
  drawModel()
}

function drawModel() {
  $('modelRows').replaceChildren(...state.models.map((model) => {
    const active = model.id === state.settings.activeModel
    const test = model.test && JSON.parse(model.test)
    return element('li', { className: model.id === editing ? 'editing' : '' },
      element('div', {}, element('strong', { text: model.label || service(model.preset) }), element('span', { className: test && !test.sees ? 'bad' : 'quiet', text: model.name || t('model.noName') })),
      active ? element('span', { className: 'good', text: t('model.inUse') }) : element('button', { type: 'button', text: t('model.use'), onclick: () => save({ activeModel: model.id }) }),
      element('button', { type: 'button', text: t('model.edit'), onclick: () => edit(model.id) }))
  }))
  const chosen = $('newModel').value || 'openai'
  $('newModel').replaceChildren(...Object.keys(state.presets).map((preset) => element('option', { value: preset, text: service(preset) })))
  $('newModel').value = chosen
  const model = edited()
  $('editor').hidden = !model
  if (!model) return
  $('editorTitle').textContent = model.label || service(model.preset)
  fill($('label'), model.label)
  $('label').placeholder = service(model.preset)
  fill($('baseUrl'), model.baseUrl)
  $('baseUrl').placeholder = state.presets[model.preset] || 'https://…/v1'
  $('key').placeholder = model.hasKey ? t('model.keySaved') : ['ollama', 'lmstudio', 'hu'].includes(model.preset) ? t('model.keyNone') : ''
  for (const [id, value] of [['modelName', model.name], ['coordSpace', model.coordSpace], ['thinking', model.thinking]]) fill($(id), value)
  const test = model.test && JSON.parse(model.test)
  $('testResult').replaceChildren(...(test ? [
    ['good', t('model.answers', test.seconds.toFixed(1))],
    test.sees ? ['good', t('model.seesYes')] : ['bad', t('model.seesNo', test.answer)],
    test.thinks ? ['bad', t('model.thinksYes')] : ['good', t('model.thinksNo')],
  ] : []).map(([className, text]) => element('li', { className, text })))
}

function drawPermissions() {
  if (!state.permissions) return
  $('misplaced').hidden = !state.misplaced
  $('grants').replaceChildren(...Object.entries(state.permissions).map(([name, granted]) => element('li', {},
    element('div', {}, element('strong', { text: t(`permissions.${name}`) }), element('span', { className: 'quiet', text: t(`permissions.${name}Why`) })),
    granted ? element('span', { className: 'good', text: t('permissions.granted') })
      : element('button', { type: 'button', className: 'primary', text: t('permissions.open'), onclick: () => app.permission(name) }))))
}

function drawPrograms() {
  const { mcp, settings } = state
  $('mcpError').hidden = !mcp.error
  $('mcpError').textContent = mcp.error
  $('connect').replaceChildren(...mcp.programs.map(({ name, connected, installed }) => element('li', {},
    element('span', { text: name }),
    ...(connected ? [element('span', { className: 'good', text: t('programs.connected') })] : []),
    installed ? element('button', { type: 'button', className: connected ? '' : 'primary', text: t(connected ? 'programs.again' : 'programs.connect'), onclick: (event) => connect(name, event.target) })
      : element('span', { className: 'quiet', text: t('programs.notInstalled') }))))
  const formats = { json: t('programs.formatJson'), 'Claude Code': t('programs.formatClaude'), Codex: 'Codex', http: t('programs.formatHttp') }
  $('formats').replaceChildren(...Object.entries(formats).map(([key, text]) => {
    const button = element('button', { type: 'button', text, onclick: () => { format = key; drawPrograms() } })
    button.setAttribute('aria-pressed', key === format)
    return button
  }))
  $('snippet').textContent = mcp.snippets[format]
  fill($('port'), settings.mcp.port)
  $('always').replaceChildren(...settings.mcp.alwaysAllowed.map((name) => element('li', {},
    element('span', { text: `${t('programs.always')}: ${name}` }),
    element('button', { type: 'button', text: t('programs.forget'), onclick: () => save({ mcp: { alwaysAllowed: settings.mcp.alwaysAllowed.filter((other) => other !== name) } }) }))))
}

async function connect(name, button) {
  const result = $('connectResult')
  button.disabled = true
  try {
    await app.connect(name)
    result.className = 'good'
    result.textContent = t('programs.done', name)
  } catch (error) {
    result.className = 'bad'
    result.textContent = error.message
  }
  button.disabled = false
}

const ORIGINS = [
  ['MiniSkydive', 'https://github.com/MiG-NJU/MiniSkydive', 'Apache-2.0'],
  ['SenseVoiceSmall (FunAudioLLM / FunASR, Alibaba Group)', 'https://huggingface.co/FunAudioLLM/SenseVoiceSmall', 'FunASR Model License v1.1', 'about.asr'],
  ['SenseVoiceSmall license and clarification', 'https://github.com/QwenAudio/SenseVoice/blob/995f3f014d60436dd3f0272b1cad4daa6a46d35c/MODEL_LICENSE.md', 'FunASR Model License v1.1'],
  ['Qwen3-ASR', 'https://github.com/QwenLM/Qwen3-ASR', 'Apache-2.0', 'about.asrChoice'],
  ['sherpa-onnx', 'https://github.com/k2-fsa/sherpa-onnx', 'Apache-2.0', 'about.sherpa'],
  ['Silero VAD', 'https://github.com/snakers4/silero-vad', 'MIT', 'about.vad'],
  ['MacOS-MCP', 'https://github.com/CursorTouch/MacOS-MCP', 'MIT', 'about.macos'],
  ['Windows-MCP', 'https://github.com/CursorTouch/Windows-MCP', 'MIT', 'about.windows'],
  ['Python-UIAutomation-for-Windows', 'https://github.com/yinkaisheng/Python-UIAutomation-for-Windows', 'Apache-2.0', 'about.windows'],
  ['Electron', 'https://www.electronjs.org', 'MIT', 'about.shell'],
]

const SPEECH_NAMES = { openai: 'OpenAI', groq: 'Groq', siliconflow: 'SiliconFlow (硅基流动)' }

function drawVoice() {
  const { engine, cloud, words } = state.settings.voice
  const { services, hasKey } = state.speech
  $('engineWhy').textContent = t(`voice.${engine}Why`)
  $('cloud').hidden = engine !== 'cloud'
  $('speechService').replaceChildren(...Object.keys(services).map((value) => element('option', { value, text: SPEECH_NAMES[value] ?? t('voice.custom') })))
  $('speechService').value = cloud.service
  $('speechUrl').placeholder = services[cloud.service].url || 'https://…/v1'
  $('speechName').placeholder = services[cloud.service].model
  $('speechKey').placeholder = hasKey ? t('model.keySaved') : ''
  fill($('words'), words.join('\n'))
}

/** One line for what the updater is doing or why it cannot. */
function drawUpdate() {
  const { update } = state
  const known = update.phase === 'available' || update.phase === 'ready'
  const size = Math.round(update.size / 1e6)
  const text = !update.supported ? t(update.reason) : update.error ? t(update.error)
    : { available: () => t('updates.available', update.latest, size), downloading: () => t('updates.downloading', update.latest, update.percent), preparing: () => t('updates.installing', update.latest) }[update.phase]?.()
      ?? t(`updates.${update.phase}`, update.latest)
  $('updateState').textContent = text
  $('updateState').className = update.error ? 'bad' : 'quiet'
  $('autoUpdate').checked = update.autoCheck
  for (const id of ['autoUpdate', 'checkUpdate']) $(id).disabled = !update.supported
  $('notes').hidden = !update.notesUrl
  $('newVersion').hidden = !known && !['downloading', 'preparing', 'installing'].includes(update.phase)
  $('newVersion').firstElementChild.textContent = text
  $('newVersion').lastElementChild.hidden = !known || !update.size
}

function drawAbout() {
  $('version').textContent = state.version
  $('origins').replaceChildren(...ORIGINS.map(([name, url, licence, what]) => element('li', {},
    element('a', { href: url, text: name, onclick: (event) => { event.preventDefault(); app.link(url) } }),
    ` (${licence})${what ? `: ${t(what)}` : ''}`)))
}

function draw(next) {
  state = next
  document.documentElement.lang = state.language
  document.body.classList.toggle('darwin', state.platform === 'darwin')
  for (const button of document.querySelectorAll('nav button')) button.textContent = t(`nav.${button.dataset.page}`)
  for (const node of document.querySelectorAll('[data-t]')) if (!node.classList.contains('bad')) node.textContent = t(node.dataset.t)
  for (const node of document.querySelectorAll('[data-l]')) node.setAttribute('aria-label', t(node.dataset.l))
  for (const node of document.querySelectorAll('[data-p]')) node.placeholder = t(node.dataset.p)
  for (const node of document.querySelectorAll('[data-setting]')) {
    if (node.type === 'checkbox') node.checked = at(node.dataset.setting)
    else fill(node, at(node.dataset.setting))
  }
  $('problem').hidden = !state.problem
  $('problem').textContent = state.problem
  if (document.activeElement !== $('hotkey')) $('hotkey').value = shortcut(state.settings.hotkey)
  drawTalk()
  drawModel()
  drawVoice()
  drawPermissions()
  drawPrograms()
  drawUpdate()
  drawAbout()
}

async function listMicrophones() {
  const select = $('device')
  const chosen = state.settings.voice.device
  const options = (names) => select.replaceChildren(element('option', { value: '', text: t('voice.system') }), ...names.map((name) => element('option', { value: name, text: name })))
  options(chosen ? [chosen] : [])
  select.value = chosen
  const names = await app.microphones()
  options([...new Set([...names, ...(chosen ? [chosen] : [])])])
  select.value = chosen
}

function wire() {
  for (const button of document.querySelectorAll('nav button')) button.addEventListener('click', () => showPage(button.dataset.page))
  for (const button of document.querySelectorAll('[data-go]')) button.addEventListener('click', () => showPage(button.dataset.go))
  for (const node of document.querySelectorAll('[data-setting]')) {
    node.addEventListener('change', () => { node.blur(); save(nested(node.dataset.setting, node.type === 'checkbox' ? node.checked : node.value)) })
  }
  $('orb').addEventListener('click', () => (state.running ? app.end() : app.talk()))
  $('stop').addEventListener('click', () => app.stop())
  $('task').addEventListener('submit', (event) => {
    event.preventDefault()
    const text = $('goal').value.trim()
    if (!text) return
    $('goal').value = ''
    app.type(text)
  })

  const result = $('modelResult')
  const say = (className, text) => Object.assign(result, { className, textContent: text })
  const change = async (patch) => {
    try {
      await app.updateModel(editing, patch)
    } catch (error) {
      say('bad', error.message)
    }
  }
  const saveKey = async () => {
    if (!$('key').value.trim()) return
    await app.key(editing, $('key').value)
    $('key').value = ''
  }
  $('addModel').addEventListener('click', async () => edit(await app.addModel({ preset: $('newModel').value })))
  $('remove').addEventListener('click', () => app.removeModel(editing))
  $('label').addEventListener('change', () => change({ label: $('label').value.trim() }))
  $('baseUrl').addEventListener('change', () => change({ baseUrl: $('baseUrl').value.trim() }))
  $('modelName').addEventListener('change', () => change({ name: $('modelName').value.trim() }))
  $('coordSpace').addEventListener('change', () => { $('coordSpace').blur(); change({ coordSpace: $('coordSpace').value }) })
  $('thinking').addEventListener('change', () => { $('thinking').blur(); change({ thinking: $('thinking').value }) })
  $('found').addEventListener('change', () => change({ name: $('found').value }))
  $('key').addEventListener('change', saveKey)
  $('find').addEventListener('click', async () => {
    await saveKey()
    say('quiet', '…')
    try {
      const names = await app.listModels(editing)
      $('found').replaceChildren(element('option', { value: '', text: t('model.choose', names.length), disabled: true }), ...names.map((value) => element('option', { value, text: value })))
      if (names.length === 1) await change({ name: names[0] })
      $('found').value = names.includes(edited().name) ? edited().name : ''
      $('foundRow').hidden = false
      say('quiet', '')
    } catch (error) {
      say('bad', error.message)
    }
  })
  $('test').addEventListener('click', async () => {
    await saveKey()
    if (!edited().name) return say('bad', t('model.needName'))
    $('test').disabled = true
    say('quiet', t('model.testing'))
    try {
      await app.testModel(editing)
      say('quiet', '')
    } catch (error) {
      say('bad', error.message)
    }
    $('test').disabled = false
  })

  const heard = (className, text) => Object.assign($('speechResult'), { className, textContent: text })
  const saveSpeechKey = async () => {
    if (!$('speechKey').value.trim()) return
    await app.speechKey($('speechKey').value)
    $('speechKey').value = ''
  }
  $('speechService').addEventListener('change', () => { $('speechService').blur(); app.speechService($('speechService').value) })
  $('speechKey').addEventListener('change', saveSpeechKey)
  $('words').addEventListener('change', () => { $('words').blur(); app.words($('words').value) })
  app.onSpeech((text) => heard('quiet', label(text)))
  $('testSpeech').addEventListener('click', async () => {
    await saveSpeechKey()
    $('testSpeech').disabled = true
    heard('quiet', t('voice.testing'))
    try {
      const { text, seconds } = await app.testSpeech()
      heard('good', t('voice.result', seconds.toFixed(1), text))
    } catch (error) {
      heard('bad', error.message)
    }
    $('testSpeech').disabled = false
  })
  $('device').addEventListener('change', () => save({ voice: { device: $('device').value } }))
  $('autoUpdate').addEventListener('change', () => app.updates('auto', $('autoUpdate').checked))
  $('checkUpdate').addEventListener('click', () => app.updates('check'))
  $('notes').addEventListener('click', () => app.updates('notes'))
  $('newVersion').lastElementChild.addEventListener('click', () => app.updates('install'))
  $('reset').addEventListener('click', () => app.resetPermissions())
  $('restart').addEventListener('click', () => app.restart())
  $('copy').addEventListener('click', async () => {
    await app.copy(format)
    $('copy').textContent = t('programs.copied')
    setTimeout(() => { $('copy').textContent = t('programs.copy') }, 1500)
  })
  $('port').addEventListener('change', () => save({ mcp: { port: Number($('port').value) } }, $('mcpError')))
  $('newToken').addEventListener('click', () => app.newToken())
  $('hotkey').addEventListener('keydown', (event) => {
    if (event.key === 'Tab') return
    event.preventDefault()
    if (event.key === 'Backspace') return finish('')
    const key = event.code === 'Space' ? 'Space' : /^(Key|Digit)/.test(event.code) ? event.code.replace(/^(Key|Digit)/, '') : /^F\d+$/.test(event.code) ? event.code : ''
    const mac = state.platform === 'darwin'
    const held = [
      ...((mac ? event.metaKey : event.ctrlKey) ? ['CommandOrControl'] : []), ...(mac && event.ctrlKey ? ['Control'] : []),
      ...(event.altKey ? ['Alt'] : []), ...(event.shiftKey ? ['Shift'] : []),
    ]
    // Shift alone would take a letter away from every program.
    if (key && (held.some((name) => name !== 'Shift') || key.startsWith('F'))) finish([...held, key].join('+'))
  })
  function finish(hotkey) {
    $('hotkey').blur()
    Object.assign($('hotkeyResult'), { className: 'quiet', textContent: t('general.hotkeyHint') })
    save({ hotkey }, $('hotkeyResult'))
  }
}

draw(await app.state())
if (state.settings.activeModel) edit(state.settings.activeModel)
wire()
showPage(state.missing ? 'model' : 'talk')
app.onState(draw)
app.onPage(showPage)
