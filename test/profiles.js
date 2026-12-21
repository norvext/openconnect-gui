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
  let tunnels = [];
  const publish = () => web.send('status-changed', { status: tunnels.length ? 'connected' : 'disconnected', tunnels });
  ipcMain.handle('get-status', () => ({ status: 'disconnected', tunnels }));
  ipcMain.handle('save-profiles', (_, next) => {
    profiles = next;
    return { success: true };
  });
  ipcMain.handle('import-openvpn', (_, multiple) => ({ profiles: multiple ? [udp, openvpn] : [imported] }));
  ipcMain.handle('connect-vpn', (_, config) => {
    connections.push(config);
    tunnels.push({ id: String(connections.length), name: config.name, protocol: config.protocol,
      mode: config.routing.mode, status: 'connected', ip: '10.0.0.' + connections.length });
    publish();
    return { success: true };
  });
  ipcMain.handle('disconnect-vpn', (_, id) => {
    tunnels = tunnels.filter(t => id && t.id !== id);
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
  assert.deepEqual(connections[0], { split: false, name: 'Home', routing: { mode: 'full' }, protocol: 'openvpn', server: openvpn.server, openvpn, username: 'test', password: 'temporary' });
  await fill('[type=search]', '');
  await click('Switch');
  await wait("document.querySelector('header').innerText.includes('Disconnecting')");
  assert.equal(disconnects, 1);
  assert.equal(connections.length, 1);
  publish();
  await wait("document.querySelector('article').innerText.includes('Disconnect')");
  assert.equal(connections[1].server, 'office.example');
  await click('Edit Home');
  await click('Delete profile');
  await wait("document.querySelectorAll('article').length === 1");
  assert.equal(profiles[0].name, 'Office');
  await click('Disconnect');
  await wait("document.querySelector('header').innerText.includes('Disconnecting')");
  publish();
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
  publish();
  await fill('[type=search]', '');
  await click('Edit Office');
  await fill('#authenticationMethod', '2fa');
  await click('Save profile');
  await wait("document.querySelector('article').innerText.includes('2FA')");
  await click('Connect');
  await wait("!!document.querySelector('#vpn-authentication-answer')");
  assert.equal(connections.length, 3);
  await fill('#vpn-authentication-answer', 'mock');
  await run("document.querySelector('dialog button[type=submit]').click()");
  await wait("document.querySelector('section')?.innerText.includes('10.0.0.4')");
  assert.equal(connections[3].routing.mode, 'full');
  await click('Split Connect');
  await wait("!!document.querySelector('#addresses')");
  assert.equal(connections.length, 4);
  await fill('#addresses', '10.20.0.0/16');
  await run("document.querySelector('dialog button[value=connect]').click()");
  await wait("document.querySelector('section')?.innerText.includes('10.0.0.5')");
  assert.equal(disconnects, 3);
  assert.equal(connections[4].split, true);
  assert.deepEqual(connections[4].routing, { mode: 'selected', addresses: '10.20.0.0/16' });
  const summary = await run("document.querySelector('section').innerText");
  for (const value of ['Office', 'AnyConnect', 'UDP', 'OpenVPN', '10.0.0.4', '10.0.0.5']) assert.ok(summary.includes(value));
  assert.equal(await run("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth"), true);
  await click('Disconnect');
  assert.deepEqual(tunnels.map(t => t.name), ['UDP']);
  publish();
  await wait("!document.querySelector('section').innerText.includes('Office')");
  await click('Disconnect all');
  assert.equal(tunnels.length, 0);
  publish();
  await wait("!document.querySelector('section[aria-label]')");
  await click('Routing');
  await wait("!!document.querySelector('#routing-profile')");
  await fill('#routing-profile', 'UDP');
  await run("document.querySelectorAll('input[name=coverage]')[1].click()");
  await fill('#addresses', '*.example.org');
  await click('Save routing');
  await wait("document.querySelectorAll('article').length === 2");
  assert.deepEqual(profiles[1].routing, { mode: 'selected', addresses: '*.example.org' });
  assert.deepEqual(profiles[1].openvpn, masked);
  profiles = [{ ...profiles[0], routing: { enabled: true, profiles: [masked], selected: masked.file,
    cisco: '*.old.example', direct: 'public.old.example' } }];
  await window.loadFile(path.resolve(__dirname, '../dist/pages/index.html'));
  await wait("document.querySelectorAll('article').length === 2");
  assert.equal(profiles.length, 1);
  await click('Routing');
  await wait("document.querySelector('#addresses')?.value === '*.old.example'");
  assert.equal(await run("document.querySelector('#direct').value"), 'public.old.example');
  await click('Save routing');
  await wait("document.querySelectorAll('article').length === 2");
  assert.deepEqual(profiles[1].openvpn, masked);
  assert.equal(profiles[0].routing.mode, 'selected');
  const prompt = new BrowserWindow({
    width: 520, height: 490, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../password-preload.js'), sandbox: true, contextIsolation: true },
  });
  const submission = require('node:events').once(ipcMain, 'sudo-password-entered');
  await prompt.loadFile(path.resolve(__dirname, '../dist/pages/password-prompt.html'));
  assert.equal(await prompt.webContents.executeJavaScript(`(async () => {
    while (!document.querySelector('#password')) await new Promise(resolve => setTimeout(resolve, 10));
    const checkbox = document.querySelector('input[type=checkbox]');
    if (checkbox.checked || window.require || document.documentElement.scrollHeight > innerHeight) return false;
    checkbox.click();
    const input = document.querySelector('#password');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'test-only');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
    document.querySelector('button[type=submit]').click();
    return true;
  })()`), true);
  const [event, password, remember] = await submission;
  assert.equal(event.sender, prompt.webContents);
  assert.equal(password, 'test-only');
  assert.equal(remember, true);
  prompt.close();
  console.log('Profile gallery and administrator prompt checks passed');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
