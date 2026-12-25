# MicDive, the app

**[MicDive homepage](https://ben-mengz.github.io/micdive/)**

Open it, talk or type, and it operates your computer. No system Python setup is needed: macOS contains the Python runtime; Windows downloads it and pinned wheels directly from upstream on the first run.
Other AI programs can use it over MCP.

The desktop app and the plugin for DeepSeek Harness share this repository; both use the
same agent in `../src`. Status: first version, see [Tested](#tested).

## Start

1. **macOS** (Apple silicon, macOS 14 or later): open the dmg and drag MicDive to Applications. The app is not signed with a
   paid certificate. If macOS refuses to open it: System Settings, Privacy & Security, **Open Anyway**.
   **Windows** 10 or 11 (x64): run the installer. SmartScreen: **More info**, **Run anyway**. On the first run, review the upstream licences and choose **Agree and download** if you accept. MicDive fetches the exact Python 3.12.16 build directly from the Astral GitHub release and hash-pinned wheels from PyPI, into its personal application-data folder; no system Python install or elevation is required. Internet access is necessary for setup. Subsequent starts reuse the verified runtime.
2. **Model**: choose a service, **Add API**, enter the key, **Find models**, **Test**. The test sends one picture and shows
   whether the model reads pictures, how fast it answers and whether it can answer without thinking first. It also finds
   out in which form the model gives positions. Several APIs can be saved; one is in use.
3. **Permissions** (macOS only): allow Accessibility, Screen Recording and Microphone, then restart MicDive.
4. **Talk**: click the round button or press ⌘⇧Space (Windows: Ctrl+Shift+Space). The window steps aside and MicDive works
   in the program behind it. Or type a task.

The window is in English; Chinese is under General, Language.

Say "stop", or press Esc, to interrupt; Esc twice ends it. The first time, the speech recognition is downloaded (about
230 MB). 
**Updates**: MicDive looks for a new version on the [release page](https://github.com/ben-mengz/micdive/releases) at start and
every 6 hours, shows it, and installs it when you press **Update and restart**. It installs only a file with the published
checksum; on macOS it must also carry the same signature as the installed app. Switch it off under **General**. If the Python runtime path changes after a Windows update, reconnect any external MCP clients once in MicDive (or copy the updated configuration). Your settings are preserved.

If macOS shows MicDive as allowed but MicDive says it is not: **Permissions**, **Ask again from the start**.

Closing the window leaves MicDive in the menu bar or the notification area; Quit ends it.

## Speech recognition

**Voice** has three to choose from. **Test** reads a recorded sentence with the chosen one.

| | Where | Notes |
| --- | --- | --- |
| SenseVoice (default) | this computer | fast; 230 MB download |
| Qwen3-ASR 0.6B | this computer | better with names and mixed Chinese and English; about 1 s more per sentence, 1.4 GB of memory, 1 GB more to download |
| A service | OpenAI, Groq, SiliconFlow or another one with the same interface | your key; each sentence is sent there as a recording |

**Your words** are names that are often misheard, such as Codex, SEM or kV. With the last two, SenseVoice still shows the words
while you speak, and stands in if the chosen one fails.

One comparison on synthetic speech, 4 processor cores: SenseVoice understood "Codex" as "Cds" and left it out of a Chinese
sentence; Qwen3-ASR got it right in all three recordings, in 0.5 to 1.3 s each.

## Use it from Claude Code and other AI programs

**Connect AI programs**, **Connect** beside Claude Code, Claude Desktop or Cursor. Restart that program and ask it, for
example: "Look at my screen with micdive and set the quantity in the order form to 37."

For others, the same page has the configuration to copy. The command for Claude Code looks like this on macOS:

```sh
claude mcp add --scope user micdive -- "/Applications/MicDive.app/Contents/Resources/python/bin/python3" \
  "/Applications/MicDive.app/Contents/Resources/agent/python/stdio_bridge.py" \
  "$HOME/Library/Application Support/MicDive/mcp.json"
```

| Tool | What it does |
| --- | --- |
| `computer_screenshot` | screenshot, and the numbered list of buttons and fields |
| `computer_controls` | the list only, for models that cannot read pictures |
| `computer_action` | `click #12`, `set #7 "37"`, `type`, `hotkey`, `scroll`, `drag` ... |
| `computer_open` | opens a program or an address |
| `computer_task` | hands a whole task to MicDive's own agent and model |

- The first time a connection wants to do something, MicDive asks you. You can allow it once or always.
- While another program works, a bar at the top says which one, with **Stop**.
- While you talk to MicDive, other programs have to wait.
- If MicDive is not running, it is started.

## Where things go

- What you say is recognised on your computer, unless you choose a service for it. The words, screenshots and control lists go to the service you chose.
  Another program that uses MicDive sends what it sees to its own model.
- API keys are stored encrypted. The key to them lies in the login keychain of macOS (item "MicDive") or is that of the data
  protection of Windows. Other programs that run as you could read it there. Up to 0.1.4 macOS asked for the keychain password
  after each update; the first start of 0.1.5 can ask one last time, to take the old keys over.
- The MCP server listens on this computer only (127.0.0.1), wants an access key, and refuses web pages.
- Settings: `~/Library/Application Support/MicDive` or `%APPDATA%\MicDive`. Speech recognition:
  `~/Library/Application Support/Skydive-Agent` or `%LOCALAPPDATA%\MiniSkydive`, shared with the plugin.

## Known limits

- It can mishear, and type into the wrong program. It sends, deletes and pays only if you ask for it. This check goes by the
  words it heard and the names of the buttons, so it can miss a case. Do not leave it listening while you do something else,
  and watch it in programs that send, delete or pay.
- It uses the real mouse and keyboard, so you cannot work on the computer at the same time.

## Built on

MicDive is built on [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive) (Nie et al.,
[arXiv:2612.35593](https://arxiv.org/abs/2612.35593), Apache-2.0). All sources and licences are in [NOTICE](../NOTICE) and on
the page **About** of the app. Not a product of OpenAI, Anthropic or the MiniSkydive authors.

## Build

Node 22.12 or later. Each installer is built on its own system. There is no paid certificate. On the Mac that builds the
releases, `node scripts/sign-mac.mjs` makes a key once; with it every version has the same signature, so that macOS can keep the
permissions after an update.

```sh
cd desktop
npm install
npm test
npm run dist      # release/MicDive-<version>-mac-arm64.dmg or -win-x64.exe
```

`npm start` runs it from the source with the Python in `vendor/python` (`npm run python`), or with `MICDIVE_PYTHON`. The packaged Windows app instead downloads its runtime on the first run. `npm run dist` on Windows excludes `vendor/python`, even if a development runtime is present. The exact upstream wheel requirements and SHA-256 values are in `runtime/requirements-windows-x64.lock`.

| Path | Content |
| --- | --- |
| `src/main.mjs` | window, tray, shortcut, everything tied together |
| `src/model.mjs` | the APIs: list, test, and the endpoint through which the agent uses them |
| `src/mcp.mjs` | the MCP server for other programs |
| `src/updater.mjs` | updates from the GitHub releases (test: `MICDIVE_UPDATE_FEED=http://127.0.0.1:<port>/releases.json`) |
| `scripts/sign-mac.mjs` | the signature on macOS |
| `src/speech.mjs`, `../src/skydive_agent/audio/engines.py` | the speech recognition to choose from |
| `src/clients.mjs` | connecting Claude Code, Claude Desktop, Cursor |
| `python/agent.py` | the agent process: microphone on and off, typed tasks |
| `python/stdio_bridge.py` | from a program that starts its MCP servers itself to the running app |

## Tested

24 December 2026, Linux with a virtual display, the model llm3 of Humboldt-Universität, run from the source. An order form in
Chromium: set the quantity, choose Express shipping, save.

- Typed: right in 11 s with the control list. One run without the list first saved a wrong quantity (372), noticed it and
  corrected it, 37 s.
- Spoken, computer-generated recordings: one run in Chinese, one in English, both right.
- MCP: a test program took a screenshot, changed a field, was cancelled, handed over a task, and was refused without
  permission. **Connect** wrote the entry with the real `claude mcp add`, and Claude Code reported the server as connected.

macOS on Apple silicon, 24 December 2026, installer built on the Mac: the build, the signature, the bundled Python and its
packages, the list of microphones, the start of the app and the list of MCP tools are right, and the bridge starts the app
when it is closed. Not tried there yet: speaking, operating the Mac, the test of an API. Windows is not tried yet.
