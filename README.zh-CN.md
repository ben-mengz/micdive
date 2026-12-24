# Click by number：DeepSeek Harness 里的 Skydive 式桌面操作

用一句话告诉 AI 要在电脑上做什么，它自己看屏幕、动鼠标、打字，再核对结果。思路和 OpenAI 的 Skydive 类似，但它是开源的，装在 DeepSeek Harness 里，模型自己选，Linux、Windows、macOS 都支持。

它基于开源复现 [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive)，多加了一样东西：模型不用猜该点哪个像素。每次截图时，插件会从软件本身读出当前窗口里的按钮和输入框，编好号一起交给模型：

```
#13 field "Quantity" = "2"
#19 button "Save order"
```

模型只要回答 `set #13 "37"`、`click #19`。插件用真实鼠标点击，换掉旧内容，再**把输入框读回来核对**；没填对就报错。

- 网页、办公软件、编辑器、设备软件都可以，只要软件向读屏工具公开了控件。
- 列表里没有的内容（例如表格单元格、画布）仍然按截图操作。
- 没有语音控制，也不能边听边做；需要这些请直接用 MiniSkydive。
- macOS 上还没有以插件形式实测过。

## 比 MiniSkydive 改进了什么

- **找按钮：** MiniSkydive 靠截图猜位置；这里另外给模型一份带编号、名称和当前值的控件列表。
- **改输入框：** 原版点一下再打字，旧数字可能留在里面；这里会整个替换，再读回核对，不对就报错。
- **看不见的控件：** 点击前自动滚动到可见位置。
- **下拉列表：** 列表还开着时不会继续点别处，避免“保存”没点上却算完成。
- **连续命令：** 原版的 MCP 服务失败后会继续；这里有一步失败，或者你按了停止，就不再往下做。
- **DeepSeek Harness：** 一条命令安装，第一次操作前先问你。

没有带过来的：语音、边听边做、屏幕记忆、安卓手机，以及任务结束时的单独检查。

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
dsh plugin --profile web add github:ben-mengz/dsh-click-by-number
```

macOS 需要给运行 dsh 的程序打开“辅助功能”和“屏幕录制”权限。如果模型用 0 到 1000 表示位置，把 `coordSpace` 设为 `normalized`。

每个会话第一次操作桌面之前，dsh 会先问你；同意后，本次会话内对所有软件有效。截图和控件列表会发给你在 dsh 里选的模型。

设置、测试结果和已知限制见 [英文 README](README.md)。许可证：Apache-2.0，基于 [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive)。 本插件不是 OpenAI、DeepSeek 或 MiniSkydive 作者的产品，Skydive 是 OpenAI 的产品。
