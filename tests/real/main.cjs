// A window like the ones of the microscope twins: a page in Electron. MICDIVE_URL is the page.
const { app, BrowserWindow } = require('electron')
app.setPath('userData', process.env.MICDIVE_DATA)
app.whenReady().then(() => new BrowserWindow({ x: 120, y: 120, width: 760, height: 700 }).loadURL(process.env.MICDIVE_URL))
app.on('window-all-closed', () => app.quit())
