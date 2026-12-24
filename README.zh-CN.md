# Click by number：DeepSeek Harness 桌面操作插件

让模型操作你电脑上的软件，不用猜该点哪个像素。每次截图时，插件会从软件本身读出当前窗口里的按钮和输入框，编好号一起交给模型：

```
#13 field "Quantity" = "2"
#19 button "Save order"
```

模型只要回答 `set #13 "37"`、`click #19`。插件用真实鼠标点击，换掉旧内容，再**把输入框读回来核对**；没填对就报错。

- 网页、办公软件、编辑器、设备软件都可以，只要软件向读屏工具公开了控件。
- 列表里没有的内容（例如表格单元格、画布）仍然按截图操作。
- 支持 macOS、Windows、Linux。macOS 上还没有以插件形式实测过。

## 和 dsh 自带的桌面操作有什么不同

自带功能只支持 macOS 和 Windows，也会读控件，还能在后台操作。这个插件多支持 **Linux**；模型只需写一行命令，不用写代码；填完会读回核对；始终使用真实鼠标键盘，所以运行期间你不能同时用电脑。

## 安装

先装 [uv](https://docs.astral.sh/uv/)，然后运行下面的命令并重启 dsh：

```sh
dsh plugin --profile web add github:ben-mengz/dsh-click-by-number
```

macOS 需要给运行 dsh 的程序打开“辅助功能”和“屏幕录制”权限。如果模型用 0 到 1000 表示位置，把 `coordSpace` 设为 `normalized`。

每个会话第一次操作桌面之前，dsh 会先问你；同意后，本次会话内对所有软件有效。截图和控件列表会发给你在 dsh 里选的模型。

设置、测试结果和已知限制见 [英文 README](README.md)。许可证：Apache-2.0，基于 [MiniSkydive](https://github.com/MiG-NJU/MiniSkydive)。
