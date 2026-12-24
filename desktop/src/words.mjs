/** Texts of the main process; those of the window are in ui/words.js. */
const WORDS = {
  talk: ['Start talking', '开始说话'],
  end: ['End', '结束'],
  stop: ['Stop', '停止'],
  open: ['Open MicDive', '打开 MicDive'],
  update: ['Update to {0}…', '更新到 {0}…'],
  quit: ['Quit', '退出'],
  'ask.title': ['{0} wants to operate your computer', '{0} 想操作你的电脑'],
  'ask.detail': [
    'It will see your screen and use mouse and keyboard, in all programs. What it sees goes to the model that this program uses.',
    '它会看到你的屏幕，并在所有程序里使用鼠标和键盘。看到的内容会发给该程序使用的模型。',
  ],
  'ask.once': ['Allow this time', '这次允许'],
  'ask.always': ['Always allow', '始终允许'],
  'ask.no': ["Don't allow", '不允许'],
  'pill.text': ['{0} is operating your computer', '{0} 正在操作你的电脑'],
  'mcp.portTaken': ['Port {0} is used by another program. Choose another one.', '端口 {0} 已被其他程序占用，请换一个。'],
  'speech.stopped': ['The test was stopped.', '测试已停止。'],
  'hotkey.taken': ['This shortcut cannot be used. Another program may have it.', '这个快捷键用不了，可能已被其他程序占用。'],
}

export const translator = (language) => (key, ...values) =>
  WORDS[key][language === 'zh' ? 1 : 0].replace(/\{(\d)\}/g, (_match, index) => values[index])
