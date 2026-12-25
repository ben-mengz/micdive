# MicDive：你一边说，电脑一边做

DeepSeek Harness（dsh）插件。AI 自己看屏幕、动鼠标、打字，再核对结果。思路和 OpenAI 的 Skydive 类似，但它是开源的，装在 DeepSeek Harness 里，模型自己选，Linux、Windows、macOS 都支持。

它基于开源复现 [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive)，最主要的改进是：模型不用猜该点哪个像素。每次截图时，插件会从软件本身读出当前窗口里的按钮和输入框，编好号一起交给模型：

```
#13 field "Quantity" = "2"
#19 button "Save order"
```

模型只要回答 `set #13 "37"`、`click #19`。插件用真实鼠标点击，换掉旧内容，再**把输入框读回来核对**；没填对就报错。

- 网页、办公软件、编辑器、设备软件都可以，只要软件向读屏工具公开了控件。
- 列表里没有的内容（例如表格单元格、画布）仍然按截图操作。
- 可以用语音（`/talk`），也可以照常在对话里打字。

## 基于什么做的

| 部分 | 来源 | 许可证 |
| --- | --- | --- |
| 截图、鼠标键盘、智能体、语音会话、MCP 服务 | [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive)（Nie 等，[arXiv:2612.35593](https://arxiv.org/pdf/2612.35593)），在此基础上修改和扩展 | Apache-2.0 |
| 读取软件里的控件 | [MacOS-MCP](https://github.com/CursorTouch/MacOS-MCP)、[Windows-MCP](https://github.com/CursorTouch/Windows-MCP)（后者用了 [Python-UIAutomation](https://github.com/yinkaisheng/Python-UIAutomation-for-Windows)） | MIT、Apache-2.0 |
| 语音识别 | FunASR / FunAudioLLM 团队的 [SenseVoice](https://github.com/FunAudioLLM/SenseVoice) 模型，用 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 运行 | [FunASR 模型许可](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)、Apache-2.0 |
| 判断有没有人在说话 | [Silero VAD](https://github.com/snakers4/silero-vad) 模型 | MIT |
| 运行环境和模型选择 | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | |
| 边说边做的思路、屏幕上会动的图形 | 受 OpenAI 的 Skydive 启发，没有使用它的代码或素材 | |

这里自己做的：带编号的控件列表和填完读回核对、把停顿前后的话连起来执行、不需要单独 app 的语音程序、插件本身，以及屏幕上的动效（用了 Claude 的配色）。详见 [NOTICE](NOTICE)。

## 一边说，一边操作

在 dsh 里输入 `/talk`，直接说话。你还在说第二步，它已经在做第一步：比如说“把数量改成三十七，然后配送方式改成加急，最后保存订单”，话没说完，数量已经填好了。

- **打断：** 说“停”或“stop”，点屏幕底部胶囊上的方块，或者按 Esc（macOS、Windows）。一句话以“不对”“等一下”开头时，它会先停住，等你说完。
- **发送、删除、付款：** 你说了才做。说“输入你好”，字会留在输入框里；说“发送”才会发出去。这项检查靠听到的话和按钮的名称判断，仍可能漏掉；语音识别也会听错，和别人聊天时请先关掉 `/talk`。
- **结束：** 再输入一次 `/talk`，dsh 会列出听到的内容；点胶囊上的叉或连按两次 Esc 也行。
- 语音识别在你自己的电脑上运行，支持中文、粤语、英语、日语、韩语，声音不会上传；识别出的文字和截图会发给你在 dsh 里选的模型，不用另外配置密钥。
- 第一次启动要下载约 230 MB 的语音识别模型。
- 屏幕上有一滴水珠随你的声音变化，下面写着听到的内容；操作时指针带光环，点击处有波纹。拖动水珠可以移动它，AI 自己的点击会穿过它。
- 它只用文字回答，不会出声。
- 模型必须能看图，否则 `/talk` 会提示，不会启动。
- macOS 没开“辅助功能”或“屏幕录制”权限时，`/talk` 会自动打开对应的设置页，告诉你要开哪个应用，开好后自动开始。
- macOS 还需要麦克风权限；Debian、Ubuntu 需要 `libportaudio2`。

在 Linux 上用录好的合成语音测过：最终版 6 次都保存了正确的订单（中文、英文各 3 次）。中文 3 次都是第二句还没说完，数量就已经填好；英文是最后一个词说完前后半秒左右填好。作者用真麦克风在 macOS 上试过一次（0.2.5 版，在 EDMORE 里），可以正常使用。Windows 的语音还没试过。

## 比 MiniSkydive 改进了什么

- **找按钮：** MiniSkydive 靠截图猜位置；这里另外给模型一份带编号、名称和当前值的控件列表。
- **改输入框：** 原版点一下再打字，旧数字可能留在里面；这里会整个替换，再读回核对，不对就报错。
- **看不见的控件：** 点击前自动滚动到可见位置。
- **下拉列表：** 列表还开着时不会继续点别处，避免“保存”没点上却算完成。
- **连续命令：** 原版的 MCP 服务失败后会继续；这里有一步失败，或者你按了停止，就不再往下做。
- **说话中间停顿：** 原版会用后半句替换前半句，前半句可能就没做；这里两部分都会按顺序做完。
- **话没说完就点了按钮：** 原版说完后可能再点一次，开关就又关上了；这里等一句话说完才点，并告诉模型哪些已经做过。
- **你继续说话时：** 原版会等你说完才接着操作；这里会继续做，除非你在改口。
- **DeepSeek Harness：** 一条命令安装，直接用 dsh 里选的模型，第一次操作前先问你。

没有带过来的：跨会话的记忆、主动盯屏幕、在屏幕上画标记和安卓手机。

下面是在 MiniSkydive 自己的程序里测的（不是通过本插件），同一个模型，操作一个模拟设备的控制面板：

| | MiniSkydive | 加上控件列表 |
| --- | --- | --- |
| Linux，13 个任务各 3 次 | 22/39 | **39/39** |
| Windows 真鼠标，输入数值 | 6/10 | **10/10** |
| Windows 真鼠标，十个混合任务各 3 次 | 29/30 | 29/30 |
| Windows，按一个按钮 | **2.7 秒** | 4.3 秒 |

好处主要在输入数值；只按一个按钮反而慢一点。

## 和 dsh 自带的桌面操作有什么不同

自带功能只支持 macOS 和 Windows，也会读控件，还能在后台操作。这个插件多支持 **Linux**；模型只需写一行命令，不用写代码；填完会读回核对；始终使用真实鼠标键盘，所以运行期间你不能同时用电脑。

## 安装

先装 [uv](https://docs.astral.sh/uv/)，然后运行下面的命令并重启 dsh：

```sh
dsh plugin --profile web add github:ben-mengz/micdive
```

macOS 需要给运行 dsh 的程序打开“辅助功能”和“屏幕录制”权限。如果在对话里用桌面工具，而模型用 0 到 1000 表示位置，把 `coordSpace` 设为 `normalized`；`/talk` 会按模型名称自动选择。

每个会话第一次操作桌面之前，dsh 会先问你；同意后，本次会话内对所有软件有效。截图和控件列表会发给你在 dsh 里选的模型。

设置、测试结果和已知限制见 [英文 README](README.md)。许可证：Apache-2.0，来源见 [NOTICE](NOTICE)。本插件不是 OpenAI、Anthropic、DeepSeek、阿里巴巴或 MiniSkydive 作者的产品，Skydive 是 OpenAI 的产品。
