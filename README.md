# MicDive: talk, and your computer does it while you speak

**[Homepage](https://ben-mengz.github.io/micdive/) · [EDMORE](https://ben-mengz.github.io/EDMORE/)**

MicDive is available as a standalone desktop application, with a choice of model APIs, speech recognition and an MCP server for other AI programs. The DeepSeek Harness plugin is also available.

## Standalone desktop app

- [Release v0.1.3](https://github.com/ben-mengz/micdive/releases/tag/v0.1.3) and [all releases](https://github.com/ben-mengz/micdive/releases): see the listed assets for current platform availability.
- [Installation, permissions, model configuration and source build instructions](desktop/README.md).
- For microscopy workflows, see [EDMORE](https://github.com/ben-mengz/EDMORE).

## DeepSeek Harness plugin

A plugin for DeepSeek Harness (dsh). The agent looks at the screen, moves the mouse, types and checks the
result, in the programs you already have. In the spirit of OpenAI's Skydive, but open source, inside DeepSeek Harness,
with the model of your choice, and on Linux as well as Windows and macOS.

It is built on [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive), the open re-creation of Skydive. The main addition:
the model does not have to guess where to click. With each screenshot it gets a numbered list of the buttons and fields of
the window in front, read from the program itself:

```
#13 field "Quantity" = "2"
#14 field "Unit price" = "19.90"
#16 combobox "Shipping" = "Standard"
#19 button "Save order"
```

The model answers `set #13 "37"` and `click #19`. The plugin finds the control where it is now, clicks it with the real
mouse, replaces the old text and **reads the field back**, so a number that did not arrive is reported as an error.

- Works in web pages, office programs, editors, device software: whatever publishes its controls for screen readers.
- What is not in the list, such as spreadsheet cells or drawings, is operated from the screenshot.
- By voice (`/talk`) or by typing in the chat as usual.
- macOS, Windows, Linux. Any model that dsh can use; the list alone also serves models that cannot read images.

[中文说明](README.zh-CN.md)

## Built on

| Part | From | Licence |
| --- | --- | --- |
| Screenshots, mouse and keyboard, the agent, the voice session, the MCP server | [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive) (Nie et al., [arXiv:2612.35593](https://arxiv.org/pdf/2612.35593)), changed and extended here | Apache-2.0 |
| Reading the controls of a program | [MacOS-MCP](https://github.com/CursorTouch/MacOS-MCP), [Windows-MCP](https://github.com/CursorTouch/Windows-MCP), which uses [Python-UIAutomation](https://github.com/yinkaisheng/Python-UIAutomation-for-Windows) | MIT, Apache-2.0 |
| Speech recognition | [SenseVoice](https://github.com/FunAudioLLM/SenseVoice) model of the FunASR / FunAudioLLM team, run by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | [FunASR model licence](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE), Apache-2.0 |
| Speech detection | [Silero VAD](https://github.com/snakers4/silero-vad) model | MIT |
| Host and choice of the model | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | |
| Idea of talking while it works, and of a living shape on the screen | OpenAI's Skydive; no code or graphics of it | |

Made here: the numbered control list with read-back, joining what is said in several breaths, the voice program without a
separate app, the plugin itself, and the look on the screen (in the colours of Claude). Details in [NOTICE](NOTICE).

## Install

1. Install [uv](https://docs.astral.sh/uv/). It prepares the Python packages at the first start, which needs the internet
   once.
2. Add the plugin to a profile and restart dsh (0.3.0-rc.4 or later):

   ```sh
   dsh plugin --profile web add github:ben-mengz/micdive
   ```

3. macOS: allow **Accessibility** and **Screen Recording** in System Settings for the program that runs dsh (the terminal
   or the DSH app). Linux: an X11 session; the control list needs `python3-gi` and `gir1.2-atspi-2.0`.

Then ask, for example: "In the order form set the quantity to 37, choose Express shipping and save."

## Talk while it works

Type `/talk` in dsh and speak. While you are still describing the second step, the agent carries out the first:

| Seconds | You say | It does |
| --- | --- | --- |
| 0 to 2 | "Set the quantity to thirty-seven." | |
| 3 to 5 | "Then change the shipping to express." | sets the quantity to 37, while you speak |
| 6 to 8 | "Finally, save the order." | |
| 8 to 16 | | chooses Express, then saves |

(One of the tests below: Linux, recorded Chinese speech, a model that needs 2 to 3 seconds for each step. A faster model
keeps up better.)

- **Interrupt:** say "stop" or "停", click the square on the bar at the bottom of the screen, or press Esc (macOS,
  Windows). When you begin a sentence with "no", "wait" or "不对", it holds until you have finished.
- **Sending, deleting, paying:** it does these only if you ask for it. "Type hello" leaves the text in the field; say "send
  it" to send it. This check goes by the words it heard and the names of the buttons, so it can miss a case. Speech
  recognition also mishears: do not leave `/talk` on during other conversations.
- **End:** type `/talk` again, and dsh shows what was heard. The cross on the bar or Esc twice end it too.
- Speech is recognised on your computer (Chinese, Cantonese, English, Japanese, Korean). Audio does not leave it; the
  recognised words and screenshots go to the model chosen in the dsh session, without separate key or account.
- The first start downloads the speech recognition, about 230 MB.
- On the screen a drop moves with your voice, and below it stands what was heard. While the agent works, a light follows the
  pointer and a ring shows each click. Drag the drop to move the bar. The agent's own clicks go through it.
- It answers in writing on the bar, not with a voice.
- The model needs image input; without it `/talk` says so and does not start.
- If macOS has not allowed Accessibility or Screen Recording, `/talk` opens the right page of System Settings, says which
  app to switch on, and starts by itself once that is done.
- macOS asks for the microphone as well. Debian and Ubuntu need `libportaudio2`. On Linux the soft light
  needs a compositor, which most desktops have.
- While you talk, the agent of the chat cannot operate the desktop, so that two do not pull the same mouse.
- dsh keeps the screenshots of a voice session in `$DSH_HOME/attachments`.

## What it may do

- Before the agent first looks at or operates the desktop in a session, dsh asks you. A yes holds for that session and
  covers **all** programs, not a single one. Sessions with full access are not asked. `/talk` starts without asking,
  because you typed it yourself.
- Stopping the agent stops a running series of commands before its next command.
- Values of password fields are not listed. They are still in the screenshot if the program shows them.
- Screenshots and control lists go to the model you have chosen in dsh.

## What is new compared with MiniSkydive

| | MiniSkydive | This plugin |
| --- | --- | --- |
| How the model finds a button | guesses the position on the screenshot | gets a numbered list of the controls with names and values, plus the screenshot |
| Changing a field | click and type; an old number can stay in front of the new one | `set #N "text"` replaces the content and reads it back; a wrong value is an error |
| Control scrolled out of view | the model has to scroll | is scrolled into view before the click |
| Open drop-down list | a click elsewhere only closes it, yet counts as done | the series stops until an entry is chosen |
| Series of commands sent to the MCP server | goes on after a failed one | stops at the first failure or when you press Stop |
| macOS: typing after Cmd+A | Cmd stays pressed | is released |
| Voice: a pause in the middle of a sentence | the second half replaces the first, which may never be done | both halves are carried out, in order |
| Voice: a button clicked before the sentence ends | can be clicked again afterwards, so a switch goes back | clicks wait for the end of the sentence, and the model is told what is already done |
| Voice: you go on speaking | the running step waits until you are silent | it goes on, unless you take something back |
| DeepSeek Harness | own app and MCP server | installs with one command, uses the model chosen in dsh, asks before first use |

Left out: memory of past sessions, watching the screen unasked, drawing on the screen, and the Android phone. By voice, the
result is checked in a separate step at the end, as in MiniSkydive; in the chat, the model of dsh judges it itself.

Measured with MiniSkydive's own agent (not through this plugin), without and with the control list, same model, on the
control panel of a simulated device, 60 s limit:

| | MiniSkydive | With control list |
| --- | --- | --- |
| Linux, virtual display: 13 tasks, 3 times each | 22/39, five reported as done but wrong | **39/39** |
| Windows, real mouse: enter a number | 6/10, one reported as done but wrong | **10/10** |
| Windows, real mouse: ten mixed tasks, 3 times each | 29/30 | 29/30, one reported as done but wrong |
| Windows: press one button | **2.7 s** | 4.3 s |

The gain is in number fields. Simple buttons take longer.

## Compared with the computer use built into dsh

The built-in one (macOS and Windows, on by default) also reads the controls of a program, and it can work in the
background. This plugin differs:

- It runs on **Linux** too.
- It has four plain tools with one-line commands; the model writes no program code.
- `set` reads the field back and reports a value that did not arrive.
- It always moves the real mouse pointer in the window in front. You see every step, but cannot use the computer meanwhile.

Both can be installed. To make the agent use this plugin only, switch off **Computer use** under **Plugins → Built-in
plugin settings**.

## Tools

| Tool | What it does |
| --- | --- |
| `computer_screenshot` | screenshot and control list |
| `computer_controls` | control list only |
| `computer_action` | one or more commands: `click #N`, `set #N "text"`, `click X Y`, `type`, `hotkey`, `scroll`, `drag` ... |
| `computer_open` | opens a program or an address |

## Settings

In `$DSH_HOME/profiles/<profile>/cordis.patch.yml`:

```yaml
- id: micdive
  config:
    coordSpace: normalized
```

| Field | Default | Meaning |
| --- | --- | --- |
| `approval` | `session` | `session`: ask once per session. `never`: do not ask |
| `tools` | `true` | `false`: no desktop tools in the chat, only `/talk` |
| `coordSpace` | `auto` | how the model gives positions: `pixel`, or `normalized` for 0 to 1000. `auto`: `/talk` goes by the name of the model, the tools use pixels |
| `controlTable` | `true` | `false`: screenshots only |
| `python` | `3.12`, on Linux `/usr/bin/python3` | Python 3.11 or later for uv: a version or a path |
| `uv` | found by itself | path of uv |
| `toolCallTimeoutMs` | `120000` | time limit of one tool call |

## Tests

24 December 2026, dsh 0.3.0-rc.4 (headless), one model without special computer-use training, positions from 0 to 1000.
Each run started from a fresh program and was judged by what was really saved, not by the model's answer. "Screenshots
only" is this plugin with `controlTable: false`. Seconds are medians and include the start of dsh.

Ordinary programs, Linux with a virtual display, three runs each:

| Task | With control list | Screenshots only |
| --- | --- | --- |
| Web form: two numbers, a drop-down list, save | 3/3, **18 s** | 3/3, 36 s |
| Web form: name, checkbox, save | 3/3, **10 s** | 3/3, 29 s |
| Mousepad: search and replace, save | 3/3, 68 s | 3/3, **50 s** |
| LibreOffice Calc: change one cell, save | 3/3, 31 s | 2/3, **24 s**; once not saved, but reported as saved |

Control panel of a simulated device in a browser, six tasks (enter a number, press a button), three runs each:

| | With control list | Screenshots only |
| --- | --- | --- |
| Windows 11, real mouse: tasks done | 18/18 | 18/18 |
| Windows: enter a number, median and slowest | **15 s**, 17 s | 19 s, 54 s |
| Linux: tasks done | 18/18 | 18/18 |
| Linux: enter a number, median and slowest | **12 s**, 16 s | 29 s, 74 s |

The gain is in forms and number fields. Single buttons, menus and spreadsheet cells are not faster, sometimes slower. The
numbers of runs are small. The device tests ran before the last fix (no click while a drop-down list may still be open).

Voice, Linux with a virtual display and **recorded, computer-generated speech** instead of a microphone. The task was to
set the quantity, choose express shipping and save, in English and in Chinese:

- 6 of 6 runs of the final version saved the right order (3 English, 3 Chinese). Two of them went through the web
  interface of dsh with `/talk`, four started the voice program directly.
- In Chinese (three short sentences) the quantity was in the form before the second sentence ended, in all three runs. In
  English (one sentence with a short pause) it got there within about half a second of the last word.
- "Stop" during the task stopped it, 1 of 1 through dsh; "Stop" and "停下来" also worked when started directly.
- Version 0.3.3, switches: "open the beam valve, turn on the beam, and raise the magnification two steps" and similar
  sentences, on a test page and on a simulated electron microscope, 16 of 16 right. Version 0.3.1 clicked a switch twice in
  1 of 14 runs here, and in 2 of 2 on another setup.
- Version 0.3.3, a page with two chats: 8 recordings (dictation, a correction, talk with somebody else), nothing was sent
  without being asked for.
- Before the change for pauses, one run saved the order with the old quantity.

In the web interface of dsh, the question before the first use and the Stop button were tried on Linux.

## Known limits

- Voice with a real microphone has been tried once, by the author on macOS (version 0.2.5, inside the EDMORE app), and
  worked. It has not been tried on Windows. The first try failed because Accessibility was not allowed; since then it asks. In a noisy room it may act on
  what others say.
- A sentence spoken without any pause is mostly carried out after it ends.
- In a new, empty session dsh does not show the answer of `/talk`; look at the bar.
- The desktop tools in the chat have not been run on macOS, only `/talk`. The DSH desktop app and
  DeepSeek's own models are untried.
- Some programs publish few controls or none. Then only the screenshot is used.
- Linux: `set #N` on a combined text and list field opens the list instead of typing. The model then has to click and type.
- Controls with similar names can be mixed up. Each result names the control that was used.

```sh
PYTHONPATH=src python -m pytest tests
node --test dsh/test.mjs    # needs @deepseek-ai/dsh-mcp-client and @deepseek-ai/schemastery
```

## Licence and credits

Apache-2.0 ([LICENSE](LICENSE)). What it is built on, with sources, versions and licences: [NOTICE](NOTICE) and
[THIRD_PARTY.md](src/skydive_agent/_vendor/THIRD_PARTY.md).

Not a product of OpenAI, Anthropic, DeepSeek, Alibaba or the MiniSkydive authors. Skydive is a product of OpenAI.
