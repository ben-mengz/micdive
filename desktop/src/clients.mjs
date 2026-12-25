/** Connecting other AI programs: with one click where that is possible, otherwise as text to copy. */
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

const NAME = 'micdive'

/** Programs that can be connected with one click, and the JSON file in which each keeps its MCP servers. */
export function programs(platform = process.platform, env = process.env, home = homedir()) {
  const claude = platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'Claude')
    : platform === 'win32' ? join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Claude') : join(home, '.config', 'Claude')
  return {
    'Claude Code': join(home, '.claude.json'),
    'Claude Desktop': join(claude, 'claude_desktop_config.json'),
    Cursor: join(home, '.cursor', 'mcp.json'),
  }
}

/** The command of Claude Code. Apps started from the Dock or the Start menu do not see the PATH of the shell. */
export function findClaude(platform = process.platform, env = process.env, home = homedir(), exists = existsSync) {
  const names = platform === 'win32' ? ['claude.exe'] : ['claude']
  const folders = [
    ...(env.PATH ?? env.Path ?? '').split(delimiter),
    join(home, '.local', 'bin'), join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global', 'bin'),
  ]
  return folders.filter(Boolean).flatMap((folder) => names.map((name) => join(folder, name))).find((file) => exists(file))
}

export function snippets({ url, token, python, bridge, connection }) {
  const quote = (value) => `"${value.replaceAll('\\', '\\\\')}"`
  return {
    'Claude Code': `claude mcp add --scope user ${NAME} -- "${python}" "${bridge}" "${connection}"`,
    json: JSON.stringify({ mcpServers: { [NAME]: { command: python, args: [bridge, connection] } } }, null, 2),
    Codex: `[mcp_servers.${NAME}]\ncommand = ${quote(python)}\nargs = [${quote(bridge)}, ${quote(connection)}]`,
    http: JSON.stringify({ mcpServers: { [NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
  }
}

/** Adds the entry to a JSON file and leaves everything else in it. The file as it was is kept beside it. */
export function addToFile(file, { python, bridge, connection }) {
  let config = {}
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8')
    if (text.trim()) config = JSON.parse(text) // a file that is not JSON is not touched
    copyFileSync(file, `${file}.before-${NAME}`)
  }
  config.mcpServers = { ...config.mcpServers, [NAME]: { command: python, args: [bridge, connection] } }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 30000, windowsHide: true, cwd: homedir() }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || stdout || error.message).trim().slice(0, 300)))
      else resolve(stdout)
    })
  })
}

/** Connects one of `programs()`. */
export async function connect(name, entry) {
  const file = programs()[name]
  if (!file) throw new Error(`unknown program ${name}`)
  const claude = name === 'Claude Code' && findClaude()
  if (!claude) return addToFile(file, entry)
  // Claude Code writes this file itself while it runs, so it has to make the change.
  if (isAdded(file)) await run(claude, ['mcp', 'remove', '--scope', 'user', NAME])
  await run(claude, ['mcp', 'add', '--scope', 'user', NAME, '--', entry.python, entry.bridge, entry.connection])
}

export function isAdded(file, entry) {
  try {
    const current = JSON.parse(readFileSync(file, 'utf8')).mcpServers?.[NAME]
    if (!current) return false
    if (!entry) return true // connect() also replaces a stale entry
    return current.command === entry.python && JSON.stringify(current.args) === JSON.stringify([entry.bridge, entry.connection])
  } catch {
    return false
  }
}
