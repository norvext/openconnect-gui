const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');

// Exercise the real connection IPC without accessing Keychain, sudo or a VPN.
test('only opted-in VPN connections reuse administrator credentials until lock or failure', async t => {
  const app = Object.assign(new EventEmitter(), { getPath: os.tmpdir, whenReady: async () => {} });
  const ipcMain = new EventEmitter();
  const powerMonitor = new EventEmitter();
  const handlers = {};
  ipcMain.handle = (name, fn) => { handlers[name] = fn; };
  let current, prompts = 0, remember = false, rejectLogin = false;
  class BrowserWindow extends EventEmitter {
    constructor({ modal }) {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        send: (name, value) => {
          assert.doesNotMatch(JSON.stringify(value), /test-admin|test-vpn/);
          if (name === 'status-changed') ipcMain.emit(value.status);
        }
      });
      if (!modal) current = this.webContents;
      else {
        prompts++;
        setImmediate(() => ipcMain.emit('sudo-password-entered', { sender: this.webContents }, 'test-admin', remember));
      }
    }
    center() {}
    loadURL() {}
    isDestroyed() { return false; }
    close() { this.emit('closed'); }
  }
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value).reverse(),
    decryptString: bytes => Buffer.from(bytes).reverse().toString()
  };
  process.resourcesPath = os.tmpdir();
  require.cache[require.resolve('electron')] = {
    loaded: true, exports: { app, ipcMain, BrowserWindow, powerMonitor, safeStorage }
  };
  t.mock.method(fs, 'existsSync', file => file.endsWith('/openconnect') || file === '/usr/bin/expect');
  t.mock.method(cp, 'spawn', (file, args) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {}
    });
    if (file === 'groups') setImmediate(() => child.emit('close', 0));
    else {
      assert.equal(file, '/usr/bin/expect');
      assert.doesNotMatch(args.join(' '), /test-admin|test-user|test-vpn/);
      child.stdin.once('data', data => {
        assert.equal(String(data), 'test-admin\ntest-user\ntest-vpn\n');
        setImmediate(() => child.stdout.write(rejectLogin
          ? '[EXPECT ERROR] Incorrect sudo password!\n' : 'Configured as 10.0.0.5, with SSL connected\n'));
      });
      child.stdin.once('finish', () => setImmediate(() => child.emit('close', 0)));
    }
    return child;
  });
  require('../main');
  await Promise.resolve();
  await handlers['splash-loaded']({ sender: current });
  ipcMain.emit('splash-ready', { sender: current });
  const event = { sender: current };
  async function connect(server) {
    const done = once(ipcMain, 'disconnected');
    const started = once(ipcMain, rejectLogin ? 'disconnecting' : 'connected');
    assert.equal(handlers['connect-vpn'](event, {
      server, username: 'test-user', password: 'test-vpn', protocol: 'gp'
    }).success, true);
    await started;
    if (!rejectLogin) handlers['disconnect-vpn'](event);
    await done;
    return prompts;
  }
  assert.equal(await connect('one.example'), 1);
  remember = true;
  assert.equal(await connect('two.example'), 2);
  assert.equal(await connect('one.example'), 2);
  powerMonitor.emit('lock-screen');
  assert.equal(await connect('two.example'), 3);
  rejectLogin = true;
  assert.equal(await connect('one.example'), 3);
  rejectLogin = false;
  assert.equal(await connect('two.example'), 4);
  powerMonitor.emit('suspend');
  assert.equal(await connect('one.example'), 5);
});
