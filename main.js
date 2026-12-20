const { app, BrowserWindow, ipcMain, Tray, Menu, dialog, shell } = require('electron');
const { spawn, spawnSync, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const { AnyConnectAttempt, validField } = require('./anyconnect');
const { importProfile, prepareOpenVPN, prepareRouting, supportedMihomo } = require('./routing');

let mainWindow;
let splashWindow;
let installerWindow;
let tray;
let openconnectProcess = null;
let anyConnectAttempt = null;
let passwordConnectionStarting = false;
let connectionStatus = 'disconnected';
const PROFILES_FILE = path.join(app.getPath('userData'), 'profiles.json');
let systemChecksComplete = false;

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
      label: connectionStatus === 'connected' ? 'Disconnect' : 'Connect',
      enabled: false,
      click: () => {
        // Quick connect with last profile could be implemented here
      }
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
  if (!executable) throw new Error('OpenVPN requires Mihomo. Run brew install mihomo.');
  const version = spawnSync(executable, ['-v'], { encoding: 'utf8', timeout: 2500 });
  if (version.status !== 0 || !supportedMihomo(version.stdout)) {
    throw new Error('OpenVPN requires Mihomo 1.19.35 or later. Check your installation.');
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

function onOpenVPNHealth(healthy) {
  const status = healthy ? 'connected' : 'reconnecting';
  if (connectionStatus === status) return;
  updateStatus(status);
  sendLog(healthy ? 'OpenVPN is reachable again.' : 'OpenVPN is unavailable. Retrying through the selected profile.', healthy ? 'info' : 'error');
}

function nativeHelper(name) {
  return app.isPackaged ? path.join(process.resourcesPath, name)
    : path.join(__dirname, 'dist', 'native', process.arch, name);
}

function startManagedConnection(sender, config) {
  const standalone = config.protocol === 'openvpn';
  let settings;
  try {
    settings = standalone ? {} : anyConnectSettings(config);
    if (standalone || config.routing) {
      const executable = getMihomoPath();
      const routing = standalone
        ? prepareOpenVPN({ profile: config.openvpn, username: config.username, password: config.password })
        : prepareRouting(config.routing);
      if (routing.chameleon) {
        routing.chameleon.helper = nativeHelper('chameleon');
        if (!fs.existsSync(routing.chameleon.helper)) throw new Error('This build does not include the Chameleon helper.');
      }
      settings.routing = { ...routing, executable, onHealth: onOpenVPNHealth, onProgress: sendLog };
    }
  } catch (error) {
    return { success: false, error: error.message };
  }
  const attempt = new AnyConnectAttempt(payload => {
    if (!sender.isDestroyed() && anyConnectAttempt === attempt) sender.send('vpn-authentication', payload);
  });
  const cancel = () => attempt.cancel();
  anyConnectAttempt = attempt;
  sender.once('destroyed', cancel);
  updateStatus('connecting');
  void (async () => {
    try {
      if (standalone) {
        await attempt.runOpenVPN(settings.routing, promptForSudoPassword, () => {
          updateStatus('connected');
          sendLog('OpenVPN connected through Mihomo.');
        });
        return;
      }
      const helper = nativeHelper('anyconnect-auth');
      const executable = await getOpenConnectPath();
      if (!attempt.signal.aborted) {
        settings.executables = [...new Set([...openConnectLocations(true).filter(file => fs.existsSync(file)), executable])];
        await attempt.run(helper, settings, promptForSudoPassword, getVpncScriptPath(), () => {
          updateStatus('connected');
          sendLog(settings.routing ? 'Split tunneling active. Cisco and OpenVPN are connected.' : 'Connection established successfully!', 'info');
        });
      }
    } catch (error) {
      if (!attempt.signal.aborted && !sender.isDestroyed()) {
        sender.send('connection-error', error.message);
      }
    } finally {
      settings.code = '';
      settings.password = '';
      settings.routing?.chameleon?.key.fill(0);
      sender.removeListener('destroyed', cancel);
      anyConnectAttempt = null;
      updateStatus('disconnected');
    }
  })();
  return { success: true };
}

ipcMain.handle('respond-vpn-authentication', (event, response) => {
  if (event.sender !== mainWindow?.webContents || !anyConnectAttempt || !response) {
    return { success: false, error: 'This authentication request has ended.' };
  }
  return anyConnectAttempt.respond(response);
});

// Handle VPN connection
ipcMain.handle('connect-vpn', async (event, config) => {
  if (event.sender !== mainWindow?.webContents || !config) return { success: false, error: 'Request denied.' };
  if (openconnectProcess || anyConnectAttempt || passwordConnectionStarting) {
    return { success: false, error: 'Already connected or connecting' };
  }
  if (config.protocol === 'openvpn') return startManagedConnection(event.sender, config);
  if (config.authenticationMethod === '2fa' || config.routing) {
    if ((config.protocol || 'anyconnect') !== 'anyconnect') {
      return { success: false, error: 'Split tunneling and manual 2FA require Cisco AnyConnect.' };
    }
    return startManagedConnection(event.sender, config);
  }

  passwordConnectionStarting = true;
  try {
    updateStatus('connecting');

    // Get OpenConnect binary path
    const openconnectPath = await getOpenConnectPath();

    // Get vpnc-script path (optional)
    const vpncScriptPath = getVpncScriptPath();

    // Build openconnect command arguments
    const args = [];

    // Only add vpnc-script if found (to match working manual command)
    if (vpncScriptPath && vpncScriptPath !== 'vpnc-script') {
      args.push('-s', vpncScriptPath);
    }

    // Don't add --user flag - let server prompt for it interactively
    // (Server ignores --user and prompts anyway)

    // Add protocol (default is anyconnect)
    const protocol = config.protocol || 'anyconnect';
    args.push(`--protocol=${protocol}`);

    // Add server (keep https:// if present, add it if not)
    let serverUrl = config.server;
    if (!serverUrl.startsWith('http://') && !serverUrl.startsWith('https://')) {
      serverUrl = `https://${serverUrl}`;
    }
    args.push(`--server=${serverUrl}`);

    // Add server certificate pinning if specified
    if (config.serverCert) {
      args.push('--servercert', config.serverCert);
    }

    if (config.authgroup) {
      args.push(`--authgroup=${config.authgroup}`);
    }

    // Add stability and reconnection options
    args.push('--reconnect-timeout', '60'); // Try to reconnect for 60 seconds
    args.push('--dtls-ciphers', 'DEFAULT'); // Use default DTLS ciphers
    args.push('--verbose'); // More detailed logging

    // Log the command being executed (without password)
    sendLog(`Executing: sudo openconnect ${args.join(' ')}`, 'info');

    // Request sudo password from user
    sendLog('[DEBUG] Prompting for sudo password...', 'info');
    const sudoPassword = await promptForSudoPassword();
    if (!sudoPassword) {
      sendLog('[ERROR] No sudo password provided by user', 'error');
      updateStatus('disconnected');
      return { success: false, error: 'Sudo password required' };
    }
    sendLog('[DEBUG] Sudo password received (length: ' + sudoPassword.length + ')', 'info');

    // Use expect script for proper PTY handling
    // In production, it's in extraResources; in dev, it's in project root
    const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
    const expectScriptPath = isDev
      ? path.join(__dirname, 'vpn-connect.exp')
      : path.join(process.resourcesPath, 'vpn-connect.exp');

    const expectArgs = [
      expectScriptPath,
      openconnectPath,
      sudoPassword,
      config.username.trim(),
      config.password.trim(),
      ...args
    ];

    sendLog('[DEBUG] Using expect script for interactive authentication', 'info');
    sendLog(`[DEBUG] Expect script path: ${expectScriptPath}`, 'info');

    const sudoProcess = spawn('expect', expectArgs, {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    openconnectProcess = sudoProcess;

    // Track connection status
    let connected = false;
    let authError = false;

    // Handle stdout
    sudoProcess.stdout.on('data', (data) => {
      const output = data.toString();
      sendLog(output);

      if ((output.includes('CONNECTED') || output.includes('Established') || output.includes('Configured as')) && !connected) {
        connected = true;
        updateStatus('connected');
        sendLog('Connection established successfully!', 'info');
      }
    });

    // Handle stderr - this is where OpenConnect output appears
    sudoProcess.stderr.on('data', (data) => {
      const output = data.toString();
      sendLog(output);

      // Check for sudo password errors
      if (output.includes('[EXPECT ERROR] Incorrect sudo password')) {
        authError = true;
        sendLog('[ERROR] Sudo password authentication failed!', 'error');
      }

      // Check for VPN authentication errors
      if (output.includes('[EXPECT ERROR] VPN authentication failed')) {
        authError = true;
        sendLog('[ERROR] VPN credentials are incorrect!', 'error');
      }

      // Check for timeout errors
      if (output.includes('[EXPECT ERROR] Timeout')) {
        authError = true;
        sendLog('[ERROR] Connection timeout occurred', 'error');
      }

      if ((output.includes('CONNECTED') || output.includes('Established') || output.includes('Configured as')) && !connected) {
        connected = true;
        updateStatus('connected');
        sendLog('Connection established successfully!', 'info');
      }

      // Ignore vpnc-script errors (connection still works)
      if (output.includes('is not a recognized network service') || output.includes('Error: The parameters were not valid')) {
        sendLog('Note: Route configuration had errors but VPN tunnel is established', 'info');
      }
    });

    // Handle process exit
    sudoProcess.on('close', (code) => {
      if (openconnectProcess !== sudoProcess) return;
      const exitTime = new Date().toLocaleTimeString();
      sendLog(`[DEBUG] OpenConnect process exited with code ${code} at ${exitTime}`);

      openconnectProcess = null;
      updateStatus('disconnected');
      if (sudoProcess.killed) return;

      if (code !== 0 && code !== null) {
        let errorMessage = `Connection closed with exit code ${code}`;

        // Provide specific error messages based on context
        if (authError) {
          if (code === 1) {
            errorMessage = 'Authentication failed. Please check your credentials.';
          }
        } else if (code === 1) {
          errorMessage = 'Connection failed. This may be due to incorrect sudo password or network issues.';
        }

        sendLog(`[ERROR] ${errorMessage}`, 'error');

        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('connection-error', errorMessage);
        }
      } else if (code === 0 && connected) {
        // Clean exit while connected - this is unexpected
        sendLog(`[WARNING] VPN disconnected cleanly. This may be due to:`, 'error');
        sendLog(`  - Network interruption or timeout`, 'error');
        sendLog(`  - Server-side disconnect (idle timeout, policy, etc.)`, 'error');
        sendLog(`  - MTU/DTLS issues`, 'error');

        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('connection-error', 'VPN disconnected. Check logs for details.');
        }
      }
    });

    sudoProcess.on('error', (error) => {
      if (openconnectProcess !== sudoProcess) return;
      sendLog(`Error: ${error.message}`, 'error');
      openconnectProcess = null;
      updateStatus('disconnected');
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('connection-error', error.message);
      }
    });

    return { success: true };
  } catch (error) {
    updateStatus('disconnected');
    return { success: false, error: error.message };
  } finally {
    passwordConnectionStarting = false;
  }
});

// Handle VPN disconnection
ipcMain.handle('disconnect-vpn', async () => {
  return disconnectVPN();
});

function disconnectVPN() {
  if (anyConnectAttempt) {
    anyConnectAttempt.cancel();
    return { success: true };
  }
  if (openconnectProcess) {
    sendLog('Disconnecting...');

    // Close stdin to signal clean shutdown
    try {
      openconnectProcess.stdin.end();
    } catch (e) {
      // Ignore errors if stdin already closed
    }

    // Send SIGINT for graceful shutdown
    openconnectProcess.kill('SIGINT');

    // Give it 5 seconds to shut down gracefully, then force kill
    const processToStop = openconnectProcess;
    setTimeout(() => {
      if (openconnectProcess === processToStop) {
        sendLog('Force killing OpenConnect process...');
        openconnectProcess.kill('SIGKILL');
      }
    }, 5000);

    return { success: true };
  }
  return { success: false, error: 'Not connected' };
}

// Get connection status
ipcMain.handle('get-status', async () => {
  return connectionStatus;
});

// Save profiles
ipcMain.handle('save-profiles', async (event, profiles) => {
  try {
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
function updateStatus(status) {
  connectionStatus = status;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('status-changed', status);
  }
  updateTrayMenu();
}

function sendLog(message, type = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log-message', { message, type, timestamp: new Date().toISOString() });
  }
}

async function promptForSudoPassword(signal) {
  if (signal?.aborted) return null;
  return new Promise((resolve) => {
    // Create a simple dialog to get sudo password
    sendLog('[DEBUG] Creating sudo password prompt window...', 'info');

    const promptWindow = new BrowserWindow({
      width: 520,
      height: 400,
      parent: mainWindow,
      modal: true,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false
      }
    });

    const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

    if (isDev) {
      promptWindow.loadURL('http://localhost:5173/pages/password-prompt.html');
    } else {
      promptWindow.loadFile(path.join(__dirname, 'dist', 'pages', 'password-prompt.html'));
    }

    const abort = () => promptWindow.close();
    const entered = (event, password) => {
      if (event.sender !== promptWindow.webContents) return;
      sendLog('[DEBUG] Sudo password entered by user', 'info');
      resolve(password);
      promptWindow.close();
    };
    ipcMain.on('sudo-password-entered', entered);
    signal?.addEventListener('abort', abort, { once: true });

    promptWindow.on('closed', () => {
      ipcMain.removeListener('sudo-password-entered', entered);
      signal?.removeEventListener('abort', abort);
      sendLog('[DEBUG] Sudo password prompt window closed', 'info');
      // If window was closed without entering password, resolve with null
      resolve(null);
    });

    promptWindow.once('ready-to-show', () => {
      sendLog('[DEBUG] Sudo password prompt ready to show', 'info');
      promptWindow.show();
    });

    // Fallback: show after a short delay if ready-to-show doesn't fire
    setTimeout(() => {
      if (promptWindow && !promptWindow.isDestroyed() && !promptWindow.isVisible()) {
        sendLog('[DEBUG] Showing sudo password prompt (fallback)', 'info');
        promptWindow.show();
      }
    }, 100);
  });
}

// App lifecycle
app.whenReady().then(() => {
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
  anyConnectAttempt?.cancel();
  if (openconnectProcess) {
    openconnectProcess.kill('SIGTERM');
  }
});
