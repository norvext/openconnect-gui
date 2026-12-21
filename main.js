const { app, BrowserWindow, ipcMain, Tray, Menu, dialog, shell, safeStorage, powerMonitor } = require('electron');
const { spawn, spawnSync, exec } = require('child_process');
const { randomUUID } = require('node:crypto');
const path = require('path');
const fs = require('fs');
const { AnyConnectAttempt, TunnelRouter, validField, readNetwork, scanLines, openVPNInterface } = require('./anyconnect');
const { importProfile, prepareOpenVPN, parseRules, tunnelConfig, networkScript, supportedMihomo } = require('./routing');

let mainWindow;
let splashWindow;
let installerWindow;
let tray;
const tunnels = [];
let router;
let routeChanges = Promise.resolve();
let connectionStatus = 'disconnected';
const PROFILES_FILE = path.join(app.getPath('userData'), 'profiles.json');
let systemChecksComplete = false;
const sessionEndEvents = ['lock-screen', 'suspend', 'user-did-resign-active'];
let encryptedAdministrator = null;

// Create splash window
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 480,
    height: 440,
    show: false,
    backgroundColor: '#ffffff',
    titleBarStyle: 'hiddenInset',
    minimizable: false,
    maximizable: false,
    resizable: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    }
  });

  // Load the splash screen - in dev mode, load from vite server; in production, load from dist
  const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

  if (isDev) {
    splashWindow.loadURL('http://localhost:5173/pages/splash.html');
  } else {
    splashWindow.loadFile(path.join(__dirname, 'dist', 'pages', 'splash.html'));
  }

  splashWindow.center();
  splashWindow.once('ready-to-show', () => splashWindow?.show());

  // Handle splash window events
  splashWindow.on('closed', () => {
    splashWindow = null;
  });
}

async function performSystemChecks() {
  const warnings = [];
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
  } catch (error) {
    warnings.push(`Cannot access the profiles folder. ${error.message}`);
  }

  const installed = (await checkOpenConnect()).installed;
  if (!installed || !(await checkExpect()).installed) {
    try {
      getMihomoPath();
      warnings.push('Only OpenVPN is available. Other protocols require OpenConnect and Expect.');
    } catch {
      if (!installed) return { error: 'Install OpenConnect or Mihomo 1.19.35+ for OpenVPN.', install: true };
      return { error: 'Expect is missing. Run “brew install expect” in Terminal, then try again.' };
    }
  }
  if (!(await checkSudoAccess()).available) {
    warnings.push('Connecting requires administrator privileges. You may need help from an administrator.');
  }
  return { warning: warnings.join(' ') };
}

// Create main window
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 740,
    minHeight: 540,
    backgroundColor: '#f6f8fc',
    show: false, // Don't show immediately
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 10, y: 10 }
  });

  // Load the app - in dev mode, load from vite server; in production, load from dist
  const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

  if (isDev) {
    // Development mode - load from Vite dev server
    mainWindow.loadURL('http://localhost:5173/pages/index.html');
    // Open DevTools in development
    // mainWindow.webContents.openDevTools();
  } else {
    // Production mode - load from built files
    mainWindow.loadFile(path.join(__dirname, 'dist', 'pages', 'index.html'));
  }

  // Prevent window close, minimize to tray instead
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

// Create installer helper window
function createInstallerWindow() {
  if (installerWindow) {
    installerWindow.focus();
    return;
  }

  installerWindow = new BrowserWindow({
    width: 700,
    height: 650,
    minWidth: 540,
    minHeight: 440,
    parent: splashWindow,
    modal: true,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 10, y: 10 },
    minimizable: false,
    maximizable: false
  });

  // Load the installer helper - in dev mode, load from vite server; in production, load from dist
  const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

  if (isDev) {
    installerWindow.loadURL('http://localhost:5173/pages/installer-helper.html');
  } else {
    installerWindow.loadFile(path.join(__dirname, 'dist', 'pages', 'installer-helper.html'));
  }

  installerWindow.on('closed', () => {
    installerWindow = null;
  });
}

// Helper function to check OpenConnect
function openConnectLocations(preferNativeArchitecture) {
  const homebrewPaths = ['/usr/local/bin/openconnect', '/opt/homebrew/bin/openconnect'];
  if (preferNativeArchitecture && process.arch === 'arm64') homebrewPaths.reverse();
  return [
    ...homebrewPaths,
    path.join(process.env.HOME, '.local/openconnect/bin/openconnect'),
    path.join(__dirname, 'bin', 'openconnect'),
    path.join(process.resourcesPath, 'bin', 'openconnect'),
  ];
}

function checkOpenConnect() {
  return new Promise((resolve) => {
    // Check each location
    for (const location of openConnectLocations(false)) {
      if (fs.existsSync(location)) {
        resolve({ installed: true, path: location });
        return;
      }
    }

    // Fallback to 'which' command
    const checkProcess = spawn('which', ['openconnect']);
    let executable = '';
    checkProcess.stdout.on('data', data => { executable += data.toString(); });
    checkProcess.on('error', () => resolve({ installed: false, path: null }));
    checkProcess.on('close', (code) => {
      if (code === 0 && path.isAbsolute(executable.trim())) {
        resolve({ installed: true, path: executable.trim() });
      } else {
        resolve({ installed: false });
      }
    });
  });
}

// Check if expect is installed
function checkExpect() {
  return new Promise((resolve) => {
    // Check for expect in common locations
    const locations = [
      '/usr/bin/expect',           // Standard macOS location
      '/opt/homebrew/bin/expect',  // Homebrew (Apple Silicon)
      '/usr/local/bin/expect',     // Homebrew (Intel Mac)
    ];

    // Check each location
    for (const location of locations) {
      if (fs.existsSync(location)) {
        resolve({ installed: true, path: location });
        return;
      }
    }

    // Fallback to 'which' command
    const checkProcess = spawn('which', ['expect']);
    checkProcess.on('error', () => resolve({ installed: false }));
    checkProcess.on('close', (code) => {
      if (code === 0) {
        resolve({ installed: true, path: 'expect' });
      } else {
        resolve({ installed: false });
      }
    });
  });
}

// Check if user has sudo access
function checkSudoAccess() {
  return new Promise((resolve) => {
    // Check if user is in admin/sudo group
    // Note: This doesn't guarantee they know the password, just that they have potential access
    const checkProcess = spawn('groups');
    checkProcess.on('error', () => resolve({ available: false }));
    let output = '';

    checkProcess.stdout.on('data', (data) => {
      output += data.toString();
    });

    checkProcess.on('close', () => {
      // Check if user is in admin or wheel group (common sudo groups on macOS)
      const hasAdminAccess = output.includes('admin') || output.includes('wheel');
      resolve({ available: hasAdminAccess });
    });
  });
}

// Get the OpenConnect binary path
function getOpenConnectPath() {
  return new Promise((resolve) => {
    checkOpenConnect().then(result => {
      resolve(result.path || 'openconnect');
    });
  });
}

// Get the vpnc-script path
function getVpncScriptPath() {
  const locations = [
    '/opt/homebrew/etc/vpnc/vpnc-script',           // Homebrew (Apple Silicon)
    '/usr/local/etc/vpnc/vpnc-script',              // Homebrew (Intel)
    '/opt/homebrew/opt/vpnc-scripts/etc/vpnc/vpnc-script', // Homebrew alternate
    '/usr/local/opt/vpnc-scripts/etc/vpnc/vpnc-script',    // Homebrew alternate
    path.join(process.env.HOME, '.local/openconnect/etc/vpnc/vpnc-script'), // Standalone
    path.join(process.env.HOME, '.local/openconnect/bin/vpnc-script'),
  ];

  // Check each location
  for (const location of locations) {
    if (fs.existsSync(location)) {
      return location;
    }
  }

  // Fallback to just 'vpnc-script' and hope it's in PATH
  return 'vpnc-script';
}

// Create system tray
function createTray() {
  tray = new Tray(path.join(__dirname, 'assets', 'tray-icon.png'));

  updateTrayMenu();

  tray.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });
}

function updateTrayMenu() {
  // Only update tray if it exists
  if (!tray) {
    return;
  }

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `Status: ${connectionStatus}`,
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Show Window',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
        }
      }
    },
    {
      label: 'Forget administrator password',
      enabled: !!encryptedAdministrator,
      click: forgetAdministratorPassword
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.setToolTip(`OpenConnect VPN - ${connectionStatus}`);
}

ipcMain.handle('import-openvpn', async (event, multiple = true) => {
  if (event.sender !== mainWindow?.webContents) return { error: 'Request denied.' };
  try {
    const { filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Select OpenVPN configuration with embedded keys',
      properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'OpenVPN', extensions: ['ovpn'] }]
    });
    return { profiles: filePaths.map(importProfile) };
  } catch (error) {
    return { error: error.message };
  }
});

function getMihomoPath() {
  const locations = ['/opt/homebrew/bin/mihomo', '/usr/local/bin/mihomo'];
  if (app.isPackaged) {
    locations.unshift(path.join(process.resourcesPath, 'mihomo'));
  } else {
    const output = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
    locations.push(path.join(__dirname, 'dist', output, 'OpenConnect VPN.app', 'Contents', 'Resources', 'mihomo'));
  }
  const executable = locations.find(file => fs.existsSync(file));
  if (!executable) throw new Error('OpenVPN and split routing require Mihomo. Run brew install mihomo.');
  const version = spawnSync(executable, ['-v'], { encoding: 'utf8', timeout: 2500 });
  if (version.status !== 0 || !supportedMihomo(version.stdout)) {
    throw new Error('OpenVPN and split routing require Mihomo 1.19.35 or later. Check your installation.');
  }
  return executable;
}

function anyConnectSettings(config) {
  const { server, username, password, code = '', authgroup = '', serverCert = '' } = config;
  const passwordOnly = Boolean(config.routing) && config.authenticationMethod === 'password';
  if (![server, username, password, code, authgroup, serverCert].every(validField) ||
      !username.trim() || !password || (!passwordOnly && !code.trim())) {
    throw new Error('Check the server, username and sign-in details.');
  }
  let url;
  try {
    url = new URL(server.includes('://') ? server : `https://${server}`);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error();
  } catch {
    throw new Error('Enter a valid HTTPS VPN gateway address.');
  }
  return { server: url.href, username: username.trim(), password, code, authgroup, serverCert, passwordOnly };
}

function nativeHelper(name) {
  return app.isPackaged ? path.join(process.resourcesPath, name)
    : path.join(__dirname, 'dist', 'native', process.arch, name);
}

function statusSnapshot() {
  return {
    status: connectionStatus,
    tunnels: tunnels.map(({ attempt, name, protocol, status, ip, routing }) => ({
      id: attempt.id, name, protocol, status, ip, mode: routing?.mode || 'full'
    }))
  };
}

function updateStatus() {
  connectionStatus = ['connecting', 'reconnecting', 'connected', 'disconnecting']
    .find(status => tunnels.some(t => t.status === status)) || 'disconnected';
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('status-changed', statusSnapshot());
  updateTrayMenu();
}

function reportError(message) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('connection-error', message);
}

function stopTunnel(tunnel) {
  if (tunnel.attempt.signal.aborted) return;
  tunnel.status = 'disconnecting';
  tunnel.attempt.cancel();
}

function routerFailed(message) {
  reportError(message);
  tunnels.forEach(stopTunnel);
  updateStatus();
}

// Process exits and button actions may overlap. Apply complete snapshots in order.
function refreshRoutes(password) {
  const change = routeChanges.then(async () => {
    const active = tunnels.filter(t => t.ready && !t.attempt.signal.aborted);
    if (!active.length) {
      await router?.stop();
      router = null;
      return;
    }
    const [first] = active;
    if (!first.executable) return;
    const config = tunnelConfig(active, first.uplink);
    const gateways = tunnels.filter(t => t.host && !t.attempt.signal.aborted);
    config.dns['fake-ip-filter'] = gateways.map(t => t.host);
    for (const t of gateways) {
      for (const address of t.endpoints || []) {
        const cidr = address + '/32';
        if (!config.tun['route-exclude-address'].includes(cidr)) config.tun['route-exclude-address'].push(cidr);
      }
    }
    if (!router && !password) {
      password = await administratorPassword(first.attempt);
      if (!password || first.attempt.signal.aborted) throw new Error('Administrator access is required for routing.');
    }
    router ||= new TunnelRouter(routerFailed);
    await router.apply(config, first.executable, password);
  });
  routeChanges = change.catch(() => {});
  return change;
}

async function runPasswordTunnel(attempt, config, routed, prompt, connected) {
  const executable = await getOpenConnectPath();
  const { path: interpreter } = await checkExpect();
  if (!interpreter) throw new Error('OpenConnect needs Expect to start a password connection.');
  let password = await prompt();
  if (!password || attempt.signal.aborted) return;
  const marker = 'OCGUI_NETWORK_' + attempt.id;
  const script = routed ? networkScript.replaceAll('OCGUI_NETWORK', marker) : getVpncScriptPath();
  const args = [];
  if (script !== 'vpnc-script') args.push('-s', script);
  const server = /^https?:\/\//.test(config.server) ? config.server : 'https://' + config.server;
  args.push('--protocol=' + config.protocol, '--server=' + server);
  if (config.serverCert) args.push('--servercert', config.serverCert);
  if (config.authgroup) args.push('--authgroup=' + config.authgroup);
  args.push('--reconnect-timeout', '60', '--dtls-ciphers', 'DEFAULT', '--verbose');
  if (routed) args.push('--disable-ipv6');
  const expect = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'vpn-connect.exp');
  const fields = [password, config.username.trim(), config.password.trim()];
  if (fields.some(value => !value || /[\r\n\0]/.test(value))) throw new Error('Invalid sign-in details.');
  const child = spawn(interpreter, ['-N', '-n', expect, executable, randomUUID(), ...args], {
    env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:' + process.env.PATH }
  });
  child.stdin.on('error', () => {});
  child.stdin.write(fields.join('\n') + '\n');
  fields.fill('');
  password = '';
  attempt.child = child;
  attempt.stopTunnel = () => {
    child.stdin.end();
    child.kill('SIGINT');
    setTimeout(() => { if (attempt.child === child) child.kill('SIGKILL'); }, 5000).unref();
  };
  await new Promise((resolve, reject) => {
    let started = false, network, ip, failure;
    const timer = setTimeout(() => {
      failure = 'Timed out starting OpenConnect.';
      attempt.stopTunnel();
    }, 90000);
    const onLine = line => {
      if (attempt.signal.aborted || failure) return;
      if (line.startsWith(marker + ' ')) network = readNetwork(line);
      else if (line === marker + '_FAILED') failure = 'Could not configure the VPN network interface.';
      else if (line.includes('[EXPECT ERROR]')) failure = line;
      else if (line) sendLog(line);
      if (failure) return attempt.stopTunnel();
      const match = /Configured as ([0-9a-f:.]+)/i.exec(line);
      if (match) ip = match[1];
      if (!started && (routed ? network && ip : ip || /CONNECTED/.test(line))) {
        started = true;
        clearTimeout(timer);
        connected({ network, ip: network?.ip || ip });
      }
    };
    child.stdout.on('data', scanLines(onLine));
    child.stderr.on('data', scanLines(onLine));
    child.once('error', () => { failure = 'Could not launch expect.'; });
    child.once('close', code => {
      clearTimeout(timer);
      attempt.child = attempt.stopTunnel = null;
      if (attempt.signal.aborted) resolve();
      else reject(new Error(failure || (started ? 'VPN disconnected.' : 'OpenConnect exited before connecting (exit ' + code + ').')));
    });
  });
}

async function runConnection(sender, tunnel, config, settings) {
  const { attempt, executable, protocol } = tunnel;
  const cancel = () => stopTunnel(tunnel);
  sender.once('destroyed', cancel);
  let administrator;
  const prompt = async () => {
    if (protocol === 'openvpn' && router) return true;
    const password = await administratorPassword(attempt);
    if (!router && executable && !encryptedAdministrator) administrator = password;
    return password;
  };
  const connected = async details => {
    Object.assign(tunnel, details, { ready: true });
    try {
      const applied = refreshRoutes(administrator);
      administrator = null;
      await applied;
      if (attempt.signal.aborted || !tunnel.ready) return;
      tunnel.status = 'connected';
      attempt.administratorPending = false;
      updateStatus();
      sendLog('VPN tunnel connected.');
    } catch (error) {
      reportError(error.message);
      cancel();
    }
  };
  try {
    if (tunnel.host && router) {
      // Resolve the real gateway outside the fake-IP pool before OpenConnect starts.
      await refreshRoutes();
      if (attempt.signal.aborted) return;
      const addresses = await require('node:dns').promises.lookup(tunnel.host, { family: 4, all: true });
      tunnel.endpoints = addresses.map(item => item.address);
      if (tunnel.endpoints.some(ip => /^198\.1[89]\./.test(ip))) throw new Error('Could not resolve the VPN gateway. Try its IPv4 address.');
      await refreshRoutes();
    }
    if (attempt.signal.aborted) return;
    if (protocol === 'openvpn') {
      settings.onHealth = (healthy, ip) => {
        if (attempt.signal.aborted || tunnel.status === 'connecting') return;
        const status = healthy ? 'connected' : 'reconnecting';
        if (tunnel.status === status && tunnel.ip === ip) return;
        tunnel.status = status;
        tunnel.ip = ip;
        sendLog(healthy ? 'OpenVPN is reachable again.' : 'OpenVPN is unavailable. Retrying.', healthy ? 'info' : 'error');
        updateStatus();
      };
      await attempt.runOpenVPN(settings, prompt, connected);
    } else if (settings) {
      const binary = await getOpenConnectPath();
      settings.executables = [...new Set([...openConnectLocations(true).filter(file => fs.existsSync(file)), binary])];
      await attempt.run(nativeHelper('anyconnect-auth'), settings, prompt, getVpncScriptPath(), connected);
    } else {
      await runPasswordTunnel(attempt, config, executable, prompt, connected);
    }
  } catch (error) {
    if (!attempt.signal.aborted) reportError(error.message);
  } finally {
    administrator = null;
    if (attempt.administratorPending) forgetAdministratorPassword();
    settings?.chameleon?.key.fill(0);
    sender.removeListener('destroyed', cancel);
    tunnel.status = 'disconnecting';
    tunnel.ready = false;
    tunnel.host = null;
    updateStatus();
    try {
      await refreshRoutes();
    } catch (error) {
      routerFailed(error.message);
    }
    tunnels.splice(tunnels.indexOf(tunnel), 1);
    updateStatus();
  }
}

ipcMain.handle('respond-vpn-authentication', (event, response) => {
  const tunnel = tunnels.find(t => t.attempt.id === response?.attemptId);
  if (event.sender !== mainWindow?.webContents || !tunnel) {
    return { success: false, error: 'This authentication request has ended.' };
  }
  return tunnel.attempt.respond(response);
});

ipcMain.handle('connect-vpn', (event, config) => {
  if (event.sender !== mainWindow?.webContents || !config) return { success: false, error: 'Request denied.' };
  try {
    const [first] = tunnels;
    if (config.split ? tunnels.length !== 1 || first.status !== 'connected' : tunnels.length) {
      throw new Error('The active connection changed. Check the tunnels and try again.');
    }
    const protocol = config.protocol || 'anyconnect';
    const name = config.name || config.server;
    if (!validField(name) || !validField(config.server) || !['anyconnect', 'nc', 'gp', 'pulse', 'f5', 'fortinet', 'array', 'openvpn'].includes(protocol)) {
      throw new Error('Invalid VPN profile.');
    }
    if (first?.name === name) throw new Error('This profile is already connected.');
    const target = first?.target === 'VPN1' ? 'VPN2' : 'VPN1';
    const routing = config.routing;
    parseRules([...tunnels, { routing, target }]);
    let executable = first?.executable;
    if (!first) {
      try { executable = getMihomoPath(); }
      catch (error) {
        if (protocol === 'openvpn' || routing?.mode === 'selected') throw error;
      }
    } else if (!executable) throw new Error('Split Connect requires Mihomo 1.19.35 or later. Install it and reconnect.');
    const uplink = first?.uplink || (executable && openVPNInterface({ server: config.openvpn?.server }));
    if (executable && !uplink) throw new Error('Could not find the network interface.');
    let settings, host;
    if (protocol === 'openvpn') {
      settings = { ...prepareOpenVPN({ profile: config.openvpn, username: config.username, password: config.password }),
        uplink, executable, onProgress: sendLog };
      if (settings.chameleon) {
        settings.chameleon.helper = nativeHelper('chameleon');
        if (!fs.existsSync(settings.chameleon.helper)) throw new Error('This build does not include the Chameleon helper.');
      }
    } else {
      if (executable) host = new URL(config.server.includes('://') ? config.server : 'https://' + config.server).hostname;
      if (config.authenticationMethod === '2fa' || (protocol === 'anyconnect' && routing?.mode === 'selected')) {
        if (protocol !== 'anyconnect') throw new Error('Manual 2FA requires Cisco AnyConnect.');
        settings = { ...anyConnectSettings(config), routing: Boolean(executable) };
      }
    }
    const sender = event.sender;
    const attempt = new AnyConnectAttempt(payload => {
      if (!sender.isDestroyed()) sender.send('vpn-authentication', payload);
    });
    const tunnel = { attempt, name, protocol, target, routing, executable, uplink, host, status: 'connecting' };
    tunnels.push(tunnel);
    updateStatus();
    void runConnection(event.sender, tunnel, settings ? null : { ...config, protocol }, settings);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('disconnect-vpn', (event, id) => {
  if (event.sender !== mainWindow?.webContents) return { success: false, error: 'Request denied.' };
  const selected = id == null ? tunnels : tunnels.filter(t => t.attempt.id === id);
  if (!selected.length) return { success: false, error: 'The tunnel is no longer active.' };
  selected.forEach(stopTunnel);
  updateStatus();
  return { success: true };
});

ipcMain.handle('get-status', statusSnapshot);

// Save profiles
ipcMain.handle('save-profiles', async (event, profiles) => {
  try {
    for (const profile of profiles) {
      if (profile.routing?.mode) parseRules([{ routing: profile.routing, target: 'VPN1' }]);
    }
    fs.writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2));
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Load profiles
ipcMain.handle('load-profiles', async () => {
  try {
    if (fs.existsSync(PROFILES_FILE)) {
      const data = fs.readFileSync(PROFILES_FILE, 'utf8');
      return { success: true, profiles: JSON.parse(data) };
    }
    return { success: true, profiles: [] };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Check if openconnect is installed
ipcMain.handle('check-openconnect', async () => {
  const result = await checkOpenConnect();
  return result.installed && !(await checkExpect()).installed ? { installed: false } : result;
});

// Check for running openconnect processes
ipcMain.handle('check-running-processes', async () => {
  return new Promise((resolve) => {
    // Look for actual openconnect VPN processes, not the GUI app
    exec('ps aux | grep -E "sudo.*openconnect|/usr.*openconnect|/opt.*openconnect" | grep -v grep | grep -v "openconnect-gui"', (error, stdout, stderr) => {
      if (error && error.code !== 1) {
        // Code 1 means no processes found, which is not an error
        resolve({ success: false, error: stderr || error.message, processes: [] });
        return;
      }

      const processes = stdout.trim().split('\n').filter(line => line.length > 0);
      resolve({
        success: true,
        processes: processes,
        count: processes.length
      });
    });
  });
});

// Kill a process by PID
ipcMain.handle('kill-process', async (event, pid, sudoPassword) => {
  return new Promise((resolve) => {
    if (!pid) {
      resolve({ success: false, error: 'PID is required' });
      return;
    }

    // Validate PID is a positive integer (prevent command injection)
    const pidNumber = parseInt(pid, 10);
    if (!Number.isInteger(pidNumber) || pidNumber <= 0 || pidNumber.toString() !== pid.toString()) {
      resolve({ success: false, error: 'Invalid PID format' });
      return;
    }

    if (!sudoPassword) {
      resolve({
        success: false,
        error: 'Sudo password required to kill processes',
        needsSudo: true
      });
      return;
    }

    // Use spawn with sudo -S to pass password via stdin
    // PID is validated as integer, safe to use in command
    const sudoProcess = spawn('sudo', ['-S', 'kill', '-9', pidNumber.toString()], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    sudoProcess.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    sudoProcess.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    sudoProcess.on('close', (code) => {
      if (code === 0) {
        resolve({ success: true, message: `Process ${pid} killed successfully` });
      } else {
        // Check for common error messages
        if (stderr.includes('Sorry, try again') || stderr.includes('incorrect password')) {
          resolve({
            success: false,
            error: 'Incorrect sudo password',
            incorrectPassword: true
          });
        } else if (stderr.includes('No such process')) {
          resolve({
            success: false,
            error: `Process ${pid} not found or already terminated`
          });
        } else {
          resolve({
            success: false,
            error: stderr || `Failed to kill process with exit code ${code}`
          });
        }
      }
    });

    sudoProcess.on('error', (error) => {
      resolve({ success: false, error: error.message });
    });

    // Send password to sudo
    sudoProcess.stdin.write(sudoPassword + '\n');
    sudoProcess.stdin.end();
  });
});

// Install OpenConnect via the bundled script
ipcMain.handle('install-openconnect', async () => {
  return new Promise((resolve) => {
    const scriptPath = path.join(__dirname, 'scripts', 'install-openconnect.sh');

    // Check if running in development or production
    const actualScriptPath = fs.existsSync(scriptPath)
      ? scriptPath
      : path.join(process.resourcesPath, 'scripts', 'install-openconnect.sh');

    if (!fs.existsSync(actualScriptPath)) {
      resolve({ success: false, error: 'Installation script not found' });
      return;
    }

    // Open Terminal and run the script
    const command = `osascript -e 'tell application "Terminal" to do script "bash \\"${actualScriptPath}\\"; exit"'`;

    exec(command, (error) => {
      if (error) {
        resolve({ success: false, error: error.message });
      } else {
        resolve({ success: true });
      }
    });
  });
});

// Open Terminal
ipcMain.on('open-terminal', () => {
  shell.openPath('/System/Applications/Utilities/Terminal.app');
});

// Network diagnostics: Get routing table
ipcMain.handle('get-routes', async () => {
  return new Promise((resolve) => {
    exec('netstat -rn', (error, stdout, stderr) => {
      if (error) {
        resolve({ success: false, error: stderr || error.message });
        return;
      }

      // Parse routing table
      const lines = stdout.split('\n');
      const routes = [];
      let inInternetSection = false;

      for (const line of lines) {
        if (line.includes('Internet:')) {
          inInternetSection = true;
          continue;
        }
        if (line.includes('Internet6:')) {
          inInternetSection = false;
          break;
        }
        if (inInternetSection && line.trim() && !line.includes('Destination')) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 4) {
            routes.push({
              destination: parts[0],
              gateway: parts[1],
              flags: parts[2],
              interface: parts[3]
            });
          }
        }
      }

      resolve({ success: true, routes });
    });
  });
});

// Network diagnostics: Test connectivity to a host
ipcMain.handle('test-connectivity', async (event, host, port) => {
  return new Promise((resolve) => {
    if (!host || !port) {
      resolve({ success: false, error: 'Host and port are required' });
      return;
    }

    // Validate port is a number between 1-65535
    const portNumber = parseInt(port, 10);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      resolve({ success: false, error: 'Invalid port number' });
      return;
    }

    // Validate host format (basic hostname/IP validation)
    // Allow alphanumeric, dots, hyphens, and colons (for IPv6)
    const validHostPattern = /^[a-zA-Z0-9\.\-:]+$/;
    if (!validHostPattern.test(host)) {
      resolve({ success: false, error: 'Invalid host format' });
      return;
    }

    const timeout = 5000;
    // Use spawn instead of exec to prevent command injection
    const ncProcess = spawn('nc', ['-zv', '-G', '5', host, portNumber.toString()], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    ncProcess.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    ncProcess.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    ncProcess.on('close', (code) => {
      const output = stdout + stderr;
      const success = code === 0 && (output.includes('succeeded') || output.includes('open'));

      resolve({
        success,
        host,
        port: portNumber,
        message: output.trim(),
        reachable: success
      });
    });

    ncProcess.on('error', (error) => {
      resolve({
        success: false,
        host,
        port: portNumber,
        message: error.message,
        reachable: false
      });
    });

    // Set timeout
    setTimeout(() => {
      if (!ncProcess.killed) {
        ncProcess.kill();
        resolve({
          success: false,
          host,
          port: portNumber,
          message: 'Connection timed out',
          reachable: false
        });
      }
    }, timeout);
  });
});

// Network diagnostics: Delete a route
ipcMain.handle('delete-route', async (event, destination, sudoPassword) => {
  return new Promise((resolve) => {
    if (!destination) {
      resolve({ success: false, error: 'Destination is required' });
      return;
    }

    // Validate destination format to prevent command injection
    // Allow: IP addresses, CIDR notation, or "default"
    const validDestinationPattern = /^(default|(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?)$/;
    if (!validDestinationPattern.test(destination)) {
      resolve({ success: false, error: 'Invalid destination format' });
      return;
    }

    if (!sudoPassword) {
      resolve({
        success: false,
        error: 'Sudo password required',
        needsSudo: true
      });
      return;
    }

    // Use spawn with sudo -S to pass password via stdin
    // Destination is validated, safe to use in command
    const sudoProcess = spawn('sudo', ['-S', 'route', 'delete', destination], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    sudoProcess.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    sudoProcess.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    sudoProcess.on('close', (code) => {
      if (code === 0) {
        resolve({ success: true, message: `Route to ${destination} deleted` });
      } else {
        // Check for common error messages
        if (stderr.includes('Sorry, try again') || stderr.includes('incorrect password')) {
          resolve({
            success: false,
            error: 'Incorrect sudo password',
            incorrectPassword: true
          });
        } else {
          resolve({
            success: false,
            error: stderr || `Failed with exit code ${code}`
          });
        }
      }
    });

    sudoProcess.on('error', (error) => {
      resolve({ success: false, error: error.message });
    });

    // Send password to sudo
    sudoProcess.stdin.write(sudoPassword + '\n');
    sudoProcess.stdin.end();
  });
});

// Network diagnostics: Get network interfaces
ipcMain.handle('get-network-interfaces', async () => {
  return new Promise((resolve) => {
    exec('ifconfig', (error, stdout, stderr) => {
      if (error) {
        resolve({ success: false, error: stderr || error.message });
        return;
      }

      // Parse interfaces - simplified version
      const interfaces = [];
      const sections = stdout.split(/\n(?=[a-z])/);

      for (const section of sections) {
        const lines = section.split('\n');
        const firstLine = lines[0];
        if (!firstLine) continue;

        const nameMatch = firstLine.match(/^([a-z0-9]+):/);
        if (!nameMatch) continue;

        const name = nameMatch[1];
        const statusMatch = section.match(/status: (\w+)/);
        const inetMatch = section.match(/inet (\d+\.\d+\.\d+\.\d+)/);

        if (inetMatch || statusMatch) {
          interfaces.push({
            name,
            status: statusMatch ? statusMatch[1] : 'unknown',
            ip: inetMatch ? inetMatch[1] : null
          });
        }
      }

      resolve({ success: true, interfaces });
    });
  });
});

// Handle successful OpenConnect installation
ipcMain.on('openconnect-installed', event => {
  if (event.sender !== installerWindow?.webContents) return;
  installerWindow.close();
  splashWindow?.reload();
});

ipcMain.handle('splash-loaded', async event => {
  if (event.sender !== splashWindow?.webContents) return { error: 'Request denied.' };
  systemChecksComplete = false;
  const result = await performSystemChecks();
  systemChecksComplete = !result.error;
  return result;
});

ipcMain.on('splash-ready', event => {
  if (event.sender !== splashWindow?.webContents || !systemChecksComplete || mainWindow) return;
  createWindow();
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    splashWindow?.close();
    try {
      if (!tray) createTray();
    } catch (error) {
      console.log('Tray icon not found, skipping tray creation');
    }
  });
});

ipcMain.on('open-installer', event => {
  if (event.sender === splashWindow?.webContents) createInstallerWindow();
});

// Helper functions
function sendLog(message, type = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log-message', { message, type, timestamp: new Date().toISOString() });
  }
}

function forgetAdministratorPassword() {
  if (!encryptedAdministrator) return;
  encryptedAdministrator.fill(0);
  encryptedAdministrator = null;
  updateTrayMenu();
}

async function administratorPassword(attempt) {
  const { signal } = attempt;
  if (signal.aborted) return null;
  attempt.administratorPending = true;
  if (encryptedAdministrator) {
    try {
      return safeStorage.decryptString(encryptedAdministrator);
    } catch {
      forgetAdministratorPassword();
    }
  }
  return new Promise(resolve => {
    const promptWindow = new BrowserWindow({
      width: 520, height: 490, parent: mainWindow, modal: true, show: false,
      resizable: false, minimizable: false, maximizable: false,
      webPreferences: {
        preload: path.join(__dirname, 'password-preload.js'),
        nodeIntegration: false, contextIsolation: true, sandbox: true
      }
    });
    const abort = () => promptWindow.close();
    for (const event of sessionEndEvents) powerMonitor.once(event, abort);
    const entered = (event, password, remember) => {
      if (event.sender !== promptWindow.webContents || signal.aborted) return;
      if (typeof password !== 'string' || !password || /[\r\n\0]/.test(password)) return abort();
      if (remember === true) {
        try {
          if (!safeStorage.isEncryptionAvailable()) throw new Error();
          encryptedAdministrator = safeStorage.encryptString(password);
          updateTrayMenu();
        } catch {
          reportError('Could not remember the administrator password. Using it for this connection only.');
        }
      }
      resolve(password);
      promptWindow.close();
    };
    ipcMain.on('sudo-password-entered', entered);
    signal.addEventListener('abort', abort, { once: true });
    promptWindow.once('closed', () => {
      ipcMain.removeListener('sudo-password-entered', entered);
      signal.removeEventListener('abort', abort);
      for (const event of sessionEndEvents) powerMonitor.removeListener(event, abort);
      resolve(null);
    });
    promptWindow.once('ready-to-show', () => promptWindow.show());
    if (process.env.NODE_ENV === 'development' || !app.isPackaged) {
      promptWindow.loadURL('http://localhost:5173/pages/password-prompt.html');
    } else {
      promptWindow.loadFile(path.join(__dirname, 'dist', 'pages', 'password-prompt.html'));
    }
  });
}

// App lifecycle
app.whenReady().then(() => {
  for (const event of sessionEndEvents) {
    powerMonitor.on(event, forgetAdministratorPassword);
  }
  createSplashWindow();

  app.on('activate', () => {
    if (splashWindow) return;
    if (mainWindow) mainWindow.show();
    else createSplashWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
  forgetAdministratorPassword();
  tunnels.forEach(stopTunnel);
  router?.stop();
});
