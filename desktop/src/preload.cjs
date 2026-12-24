const { contextBridge, ipcRenderer } = require('electron')

const NAMES = ['state', 'talk', 'type', 'stop', 'end', 'save', 'addModel', 'updateModel', 'removeModel', 'key', 'listModels', 'testModel', 'microphones', 'permission', 'resetPermissions', 'updates', 'restart', 'copy', 'connect', 'newToken', 'link']

async function call(name, ...args) {
  const { value, error } = await ipcRenderer.invoke(name, ...args)
  if (error !== undefined) throw new Error(error)
  return value
}

contextBridge.exposeInMainWorld('app', {
  ...Object.fromEntries(NAMES.map((name) => [name, (...args) => call(name, ...args)])),
  onState: (listener) => ipcRenderer.on('state', (_event, state) => listener(state)),
  onPage: (listener) => ipcRenderer.on('page', (_event, page) => listener(page)),
  onActivity: (listener) => ipcRenderer.on('activity', (_event, ...args) => listener(...args)),
})
