// Run with Electron after the Vite build. No installation or VPN connection is started.
const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const { app, BrowserWindow, ipcMain } = require('electron');

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 480, height: 440, frame: false, show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });
  const run = code => window.webContents.executeJavaScript(code);
  const results = [{ error: 'Missing OpenConnect', install: true }, { warning: 'Admin access needed' }, {}];
  ipcMain.handle('splash-loaded', () => results.shift());
  let opened = 0;
  ipcMain.on('splash-ready', () => opened++);

  const timeout = setTimeout(() => {
    console.error("Startup stalled");
    app.exit(1);
  }, 10000);
  await window.loadFile(path.join(__dirname, '../dist/pages/splash.html'));
  for (const expected of ['Install OpenConnect', 'Continue']) {
    await run(`new Promise(resolve => {
      function check() {
        if (document.body.innerText.includes('${expected}')) resolve();
        else setTimeout(check, 20);
      }
      check();
    })`);
    assert.equal(opened, 0);
    assert.ok(await run('document.documentElement.scrollHeight <= innerHeight'));
    await run(`Array.from(document.querySelectorAll('button')).find(b => b.innerText === 'Check again').click()`);
  }
  if (!opened) await once(ipcMain, 'splash-ready');
  assert.equal(opened, 1);
  assert.equal(results.length, 0);
  clearTimeout(timeout);
  console.log('Splash checks passed');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
