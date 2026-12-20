// Exercise the built gallery and real preload with in-memory IPC handlers only.
const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, ipcMain } = require('electron');

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 740, height: 540, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../preload.js'), partition: 'profiles-test' },
  });
  const web = window.webContents;
  web.session.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_, reply) => reply({ cancel: true }));
  const openvpn = { file: '/demo/lab.ovpn', name: 'Lab', hash: 'demo', server: 'lab.example', needsPassword: true };
  const udp = { file: '/demo/udp.ovpn', name: 'UDP', hash: 'demo2', server: '192.0.2.1', needsPassword: false };
  let imported = openvpn;
  let profiles = [{ name: 'Office', server: 'office.example', username: 'demo', password: 'fake' }];
  const connections = [];
  let disconnects = 0;
  ipcMain.handle('check-openconnect', () => ({ installed: true }));
  ipcMain.handle('load-profiles', () => ({ success: true, profiles }));
  ipcMain.handle('get-status', () => 'disconnected');
  ipcMain.handle('save-profiles', (_, next) => {
    profiles = next;
    return { success: true };
  });
  ipcMain.handle('import-openvpn', (_, multiple) => ({ profiles: multiple ? [udp, openvpn] : [imported] }));
  ipcMain.handle('connect-vpn', (_, config) => {
    connections.push(config);
    web.send('status-changed', 'connected');
    return { success: true };
  });
  ipcMain.handle('disconnect-vpn', () => {
    disconnects++;
    return { success: true };
  });

  const run = code => web.executeJavaScript(code);
  const wait = async condition => {
    for (let i = 0; i < 100; i++) {
      if (await run(condition)) return;
      await delay(25);
    }
    assert.fail('Timed out waiting for ' + condition);
  };
  const click = async label => {
    const match = `[...document.querySelectorAll('button')].find(b => !b.disabled &&
      (b.textContent.trim() === '${label}' || b.getAttribute('aria-label') === '${label}'))`;
    await wait('!!' + match);
    await run(match + '.click()');
  };
  const fill = (selector, value) => run(`{
    const field = document.querySelector('${selector}');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, '${value}');
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }`);
  await window.loadFile(path.resolve(__dirname, '../dist/pages/index.html'));
  await wait("document.querySelector('article h2')?.textContent === 'Office'");
  await run('window.confirm = () => true; void 0');
  await click('New profile');
  await fill('#protocol', 'openvpn');
  await click('Import .ovpn');
  await wait("document.querySelector('#name')?.value === 'Lab'");
  await fill('#openvpnPassword', 'transient');
  await click('Save profile');
  await wait("document.querySelectorAll('article').length === 2");
  assert.deepEqual(profiles[1], { name: 'Lab', protocol: 'openvpn', server: openvpn.server, openvpn });
  await fill('[type=search]', 'lab');
  await wait("document.querySelectorAll('article').length === 1");
  await click('Edit Lab');
  await fill('#name', 'office');
  await click('Save profile');
  await wait("document.querySelector('dialog [role=alert]')?.textContent.includes('already exists')");
  assert.equal(profiles[1].name, 'Lab');
  await fill('#name', 'Home');
  await click('Save profile');
  await wait("document.querySelector('article h2')?.textContent === 'Home'");
  assert.equal(profiles.length, 2);
  await click('Connect');
  await fill('#openvpnUser', 'test');
  await fill('#openvpnPassword', 'temporary');
  await run("document.querySelector('dialog button[value=connect]').click()");
  await wait("document.querySelector('article').innerText.includes('Disconnect')");
  assert.deepEqual(connections[0], { protocol: 'openvpn', server: openvpn.server, openvpn, username: 'test', password: 'temporary' });
  await fill('[type=search]', '');
  await click('Switch');
  await wait("document.querySelector('header').innerText.includes('Disconnecting')");
  assert.equal(disconnects, 1);
  assert.equal(connections.length, 1);
  web.send('status-changed', 'disconnected');
  await wait("document.querySelector('article').innerText.includes('Disconnect')");
  assert.equal(connections[1].server, 'office.example');
  await click('Edit Home');
  await click('Delete profile');
  await wait("document.querySelectorAll('article').length === 1");
  assert.equal(profiles[0].name, 'Office');
  await click('Disconnect');
  await wait("document.querySelector('header').innerText.includes('Disconnecting')");
  web.send('status-changed', 'disconnected');
  imported = udp;
  await click('New profile');
  await fill('#protocol', 'openvpn');
  await click('Import .ovpn');
  await wait("document.querySelector('#chameleon')?.checked === false");
  await run("document.querySelector('#chameleon').click()");
  await wait("document.querySelector('#chameleon').checked");
  await click('Replace .ovpn');
  await wait("!document.querySelector('#chameleon').checked");
  await run("document.querySelector('#chameleon').click()");
  await click('Save profile');
  await fill('[type=search]', 'UDP');
  await wait("document.querySelector('article')?.innerText.includes('Chameleon')");
  const masked = { ...udp, chameleon: true };
  assert.deepEqual(profiles[1].openvpn, masked);
  await click('Connect');
  await wait("document.querySelector('article').innerText.includes('Disconnect')");
  assert.deepEqual(connections[2].openvpn, masked);
  await click('Disconnect');
  await wait("document.querySelector('header').innerText.includes('Disconnecting')");
  web.send('status-changed', 'disconnected');
  await fill('[type=search]', '');
  await click('Edit Office');
  await fill('#authenticationMethod', '2fa');
  await run("Array.from(document.querySelectorAll('dialog button')).find(b => b.textContent.startsWith('Split tunneling')).click()");
  await wait("document.body.innerText.includes('Use Mihomo')");
  await click('Import .ovpn');
  await wait("document.querySelector('#chameleon')?.checked === false");
  await run("document.querySelector('#chameleon').click()");
  await run("Array.from(document.querySelectorAll('main button')).find(b => b.textContent === 'Connection').click()");
  await wait("document.querySelector('#authenticationMethod')?.value === '2fa'");
  await click('Save profile');
  await wait("document.querySelector('article').innerText.includes('2FA')");
  assert.deepEqual(profiles[0].routing.profiles, [masked, openvpn]);
  await click('Connect');
  await wait("!!document.querySelector('#vpn-authentication-answer')");
  assert.equal(connections.length, 3);
  await fill('#vpn-authentication-answer', 'mock');
  await run("document.querySelector('dialog button[type=submit]').click()");
  await wait("document.querySelector('article').innerText.includes('Disconnect')");
  assert.deepEqual(connections[3].routing.profile, masked);
  console.log('Profile gallery checks passed');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
