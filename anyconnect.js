const { spawn, spawnSync } = require('node:child_process');
const { isIPv4 } = require('node:net');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { buildConfig, networkScript, routingWatcher } = require('./routing');
const { withChameleon } = require('./chameleon');

const fieldLimit = 64 * 1024;
// OpenConnect 9.12 and later read at most 4096 bytes from --cookie-on-stdin.
const cookieLimit = 4096;
const fieldCounts = { A: 1, C: 1, M: 1, S: 4, E: 1, X: 0 };
const libraryError = 'AnyConnect needs a compatible OpenConnect library. Reinstall or update OpenConnect using Homebrew or the standalone installer.';
const authErrors = {
  library: libraryError,
  gateway: 'The VPN gateway rejected sign-in or could not be reached.',
  rejected: 'The VPN gateway rejected sign-in. Check your credentials and try again.',
  password: 'The VPN gateway completed sign-in without requesting the VPN password.',
  'second-factor': 'The VPN gateway completed sign-in without requesting a 2FA code.',
  unsupported: 'The VPN gateway requested an unsupported authentication form.',
  input: 'The 2FA authentication helper could not read the sign-in settings.',
  group: 'The configured authentication group was not offered by the VPN gateway.',
  certificate: 'The VPN gateway certificate could not be verified.'
};

function authenticationError(id) {
  const message = Object.hasOwn(authErrors, id) ? authErrors[id] : authErrors.gateway;
  return Object.assign(new Error(message), { id });
}

function validField(value) {
  return typeof value === 'string' && !value.includes('\0') && Buffer.byteLength(value) < fieldLimit;
}

function sendFrame(stream, tag, fields = []) {
  if (!fields.every(validField)) throw new Error(authErrors.input);
  const frame = Buffer.alloc(1 + fields.reduce((n, field) => n + 4 + Buffer.byteLength(field), 0));
  frame.write(tag);
  let offset = 1;
  for (const field of fields) {
    const size = Buffer.byteLength(field);
    frame.writeUInt32BE(size, offset);
    frame.write(field, offset + 4, size);
    offset += 4 + size;
  }
  stream.write(frame, () => frame.fill(0));
}

function readFrame(buffer) {
  const tag = String.fromCharCode(buffer[0]);
  if (!Object.hasOwn(fieldCounts, tag)) throw new Error(authErrors.input);
  let offset = 1;
  const ranges = [];
  for (let index = 0; index < fieldCounts[tag]; index++) {
    if (buffer.length < offset + 4) return null;
    const size = buffer.readUInt32BE(offset);
    if (size >= fieldLimit) throw new Error(authErrors.input);
    const start = offset + 4;
    offset = start + size;
    if (buffer.length < offset) return null;
    ranges.push([start, offset]);
  }
  return { tag, fields: ranges.map(([start, end]) => buffer.toString('utf8', start, end)), size: offset };
}

function authenticate(attempt, helper, executablePath, config, emit) {
  if (!path.isAbsolute(executablePath)) throw authenticationError('library');
  let executable;
  try {
    executable = fs.realpathSync(executablePath);
  } catch {
    throw authenticationError('library');
  }
  const library = path.resolve(path.dirname(executable), '..', 'lib', 'libopenconnect.5.dylib');
  if (!fs.existsSync(library)) throw authenticationError('library');

  return new Promise((resolve, reject) => {
    const child = spawn(helper, [library], { stdio: ['pipe', 'pipe', 'ignore'] });
    attempt.child = child;
    let buffer = Buffer.alloc(0);
    let result;
    let failure;

    const stop = error => {
      failure ||= error;
      child.kill('SIGTERM');
    };
    child.stdin.on('error', () => {});
    child.on('error', () => stop(authenticationError('library')));
    child.stdout.on('data', chunk => {
      if (attempt.signal.aborted || failure) {
        chunk.fill(0);
        return;
      }
      const merged = Buffer.concat([buffer, chunk]);
      buffer.fill(0);
      chunk.fill(0);
      buffer = merged;
      try {
        while (buffer.length) {
          const message = readFrame(buffer);
          if (!message) break;
          const { tag, fields, size } = message;
          buffer.fill(0, 0, size);
          buffer = buffer.subarray(size);

          if (result || attempt.request) throw new Error(authErrors.input);
          if (tag === 'S') {
            result = fields;
            child.stdin.end();
          } else if (tag === 'E') {
            failure = authenticationError(fields[0]);
            child.stdin.end();
            break;
          } else if (tag === 'X') {
            if (!attempt.signal.aborted) failure = new Error(authErrors.gateway);
            child.stdin.end();
          } else if (tag === 'C' && attempt.code) {
            sendFrame(child.stdin, 'C', [attempt.code]);
            attempt.code = '';
          } else {
            attempt.request = { tag, id: randomUUID() };
            emit({
              attemptId: attempt.id,
              requestId: attempt.request.id,
              kind: { A: 'response', C: 'code', M: 'choice' }[tag],
              message: fields[0],
              hasCode: Boolean(attempt.code)
            });
          }
        }
      } catch (error) {
        stop(error);
      }
    });

    child.once('close', code => {
      const incomplete = buffer.length > 0;
      buffer.fill(0);
      attempt.child = null;
      attempt.request = null;
      emit(null);
      if (attempt.signal.aborted) resolve(null);
      else if (failure || incomplete || code !== 0 || !result) reject(failure || new Error(authErrors.gateway));
      else resolve({ executable, fields: result });
    });

    try {
      sendFrame(child.stdin, config.passwordOnly ? 'P' : 'I', [config.server, config.authgroup, config.serverCert, config.username, config.password]);
    } catch (error) {
      stop(error);
    }
  });
}

function startupDiagnostic(line) {
  const status = /^Got inappropriate HTTP CONNECT response: HTTP\/\d(?:\.\d)? ([45]\d{2})\b/.exec(line)?.[1];
  if (status) {
    return status === '401'
      ? 'The gateway rejected the VPN session after 2FA (HTTP 401).'
      : `The gateway rejected tunnel setup (HTTP ${status}).`;
  }
  if (/^VPN service unavailable; reason:/.test(line)) return 'The gateway reported that its VPN service is unavailable (HTTP 503).';
  if (/certificate.*(?:failed|fingerprint|match)|fingerprint.*match/i.test(line)) {
    return 'OpenConnect could not verify the gateway certificate when starting the tunnel.';
  }
  if (/^(?:Failed to connect to |Failed to open HTTPS connection to |getaddrinfo:|Error fetching HTTPS response)/i.test(line)) {
    return 'OpenConnect could not reach the authenticated gateway to start the tunnel.';
  }
  if (/failed to (?:open|create|configure|set up).*(?:tun|utun)|unable to (?:open|create).*(?:tun|utun)/i.test(line)) {
    return 'OpenConnect could not create the VPN network interface on macOS.';
  }
  return null;
}

function scanLines(onLine) {
  let pending = '';
  const read = chunk => {
    const lines = (pending + chunk.toString()).split('\n');
    pending = lines.pop().slice(0, 4096);
    for (const line of lines) onLine(line.trim());
  };
  read.flush = () => { if (pending) onLine(pending.trim()); };
  return read;
}

function prepareOpenConnect(session, vpncScript, routing, marker) {
  const [url, resolveAddress, fingerprint, cookie] = session.fields;
  session.fields[3] = '';
  if (!url.startsWith('https://') || !fingerprint || !cookie || /[\r\n\0]/.test(cookie)) {
    throw new Error('OpenConnect could not use the authenticated session.');
  }
  const args = ['--protocol=anyconnect', '--non-inter', '--cookie-on-stdin', '--reconnect-timeout=60',
    '--dtls-ciphers=DEFAULT', `--server=${url}`, `--servercert=${fingerprint}`];
  if (resolveAddress) args.push(`--resolve=${resolveAddress}`);
  // OpenConnect also prints gateway messages. Only accept our hook's interface details.
  if (routing) {
    args.push('--disable-ipv6', '--script', networkScript.replaceAll('OCGUI_NETWORK', marker));
  } else if (vpncScript && vpncScript !== 'vpnc-script') {
    // OpenConnect interprets --script as shell text.
    args.push('--script', "'" + vpncScript.replaceAll("'", "'\\''") + "'");
  }

  return { args: [session.executable, ...args], cookie };
}

function openVPNInterface(openvpn) {
  // Resolve the outer VPN before Mihomo installs its own routes. Keep other traffic inside TUN.
  const target = isIPv4(openvpn.server) ? openvpn.server : 'default';
  const route = spawnSync('/sbin/route', ['-n', 'get', target], { encoding: 'utf8', timeout: 1500 });
  return route.status === 0 && /^\s*interface:\s*((?:utun|en)\d+)\s*$/m.exec(route.stdout)?.[1];
}

function standaloneConfig({ openvpn, onProgress, chameleon }) {
  const config = buildConfig(null, openvpn);
  const outer = !chameleon && openVPNInterface(openvpn);
  if (outer && outer.startsWith('utun')) {
    config['interface-name'] = outer;
    config.proxies[0]['interface-name'] = outer;
    config.tun['auto-detect-interface'] = false;
    onProgress?.(`Connecting through the existing VPN on ${outer}.`);
  }
  return config;
}

function startTunnel(attempt, session, password, vpncScript, onConnected, routing) {
  if (/[\r\n\0]/.test(password)) throw new Error('Invalid administrator password.');
  const start = () => runTunnel(attempt, session, password, vpncScript, onConnected, routing);
  if (!routing?.chameleon) return start();
  routing.uplink = openVPNInterface(routing.openvpn);
  if (!routing.uplink) throw new Error('Chameleon could not find a route to the OpenVPN server.');
  return withChameleon(attempt, routing, start);
}

function runTunnel(attempt, session, password, vpncScript, onConnected, routing) {
  const marker = 'OCGUI_NETWORK_' + randomUUID();
  const { args, cookie } = session ? prepareOpenConnect(session, vpncScript, routing, marker) : { args: [] };
  const program = session ? 'OpenConnect' : 'Mihomo';
  const transport = routing?.openvpn.proto === 'tcp' ? 'TCP' : 'UDP';
  let sudoLine = password + '\n';
  let initialLine = (session ? cookie : JSON.stringify(standaloneConfig(routing))) + '\n';
  if (!session) routing.openvpn = null;

  // The privileged wrapper acknowledges that sudo has stopped reading stdin.
  // This works for both a password prompt and cached administrator credentials.
  const sudoPrompt = randomUUID();
  const ready = randomUUID();
  const wrapper = session ? `
    ready=$1
    router=$2
    shift 2
    printf '%s\\n' "$ready" >&2
    IFS= read -r cookie || exit 1
    LC_ALL=C
    export LC_ALL
    printf '%s\\n' "$cookie" | "$@" &
    vpn=$!
    unset cookie
    exec 3<&0
    (
      ${routing ? routingWatcher : 'IFS= read -r stop <&3'}
      kill -TERM "$vpn" 2>/dev/null || exit 0
      /bin/sleep 5 >/dev/null 2>&1 &
      wait $!
      kill -KILL "$vpn" 2>/dev/null
    ) &
    watcher=$!
    wait "$vpn"
    result=$?
    kill "$watcher" 2>/dev/null
    wait "$watcher" 2>/dev/null
    exit "$result"
  ` : `
    router=$2
    vpn=
    printf '%s\\n' "$1" >&2
    exec 3<&0
    ${routingWatcher}
  `;
  const child = spawn('/usr/bin/sudo', ['-S', '-p', sudoPrompt, '--', '/bin/sh', '-c',
    wrapper, 'sh', ready, routing?.executable || '', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  attempt.child = child;
  attempt.stopTunnel = () => child.stdin.end();

  return new Promise((resolve, reject) => {
    let preamble = '';
    let authorized = false;
    let connected = false;
    let configured = !session;
    let sentConfig = false;
    let listening = false;
    let healthy = false;
    let handshakeComplete = false;
    let retried = false;
    let openVPNError;
    let failure;
    let diagnostic;
    let drainTimer;
    const timer = setTimeout(() => {
      failure = routing ? 'Timed out starting the tunnel. Check Mihomo and your OpenVPN profile.' : 'Timed out starting the VPN tunnel.';
      attempt.stopTunnel();
    }, 60000);
    timer.unref();

    child.stdin.on('error', () => {});
    child.once('error', () => { failure = `Could not launch ${program}.`; });

    const handleSudo = chunk => {
      if (attempt.signal.aborted || authorized || failure) return;
      preamble = (preamble + chunk.toString()).slice(-4096);
      if (preamble.includes(ready)) {
        authorized = true;
        sentConfig = !session;
        if (sentConfig) routing.onProgress?.('Administrator access granted. Starting Mihomo.');
        child.stdin.write(initialLine);
        initialLine = '';
        sudoLine = '';
        preamble = '';
      } else if (preamble.includes(sudoPrompt)) {
        preamble = '';
        if (sudoLine) {
          child.stdin.write(sudoLine);
          sudoLine = '';
        } else {
          failure = 'macOS administrator authentication failed.';
          attempt.stopTunnel();
        }
      }
    };
    const onLine = line => {
      if (attempt.signal.aborted || (connected && !routing) || failure) return;
      if (!authorized) {
        if (/^sudo:.*(?:incorrect password|try again|authentication failure)/i.test(line)) {
          diagnostic = 'macOS administrator authentication failed.';
        } else if (/^sudo:.*(?:not allowed|sudoers|not permitted|terminal is required|password is required)/i.test(line)) {
          diagnostic = `macOS did not authorize ${program} to start the VPN tunnel.`;
        }
        return;
      }
      if (/^Configured as .+, with SSL/.test(line)) configured = true;
      if (routing) {
        try {
          if (line.startsWith(marker + ' ') && !sentConfig) {
            const [, tun, uplink, gateway, ...dns] = line.split(/\s+/);
            const config = buildConfig(routing.routes, routing.openvpn, { tun, uplink, gateway, dns });
            child.stdin.write(JSON.stringify(config) + '\n');
            routing.openvpn = null;
            sentConfig = true;
          }
          if (line === marker + '_FAILED') throw new Error('Could not configure the Cisco network interface.');
          if (!sentConfig) return;
          if (line.includes('Start TUN listening error')) throw new Error('Mihomo could not configure TUN and DNS.');
          if (line.includes('[OpenVPN](OPENVPN) handshake complete:')) {
            handshakeComplete = true;
            if (!connected) routing.onProgress?.('OpenVPN handshake complete. Checking HTTPS through the tunnel.');
          }
          if (line.includes('[OpenVPN](OPENVPN)') && line.includes('HALT,Too many connections')) {
            openVPNError = 'OpenVPN server connection limit reached. Disconnect another session or try again later.';
          }
          if (line.includes('[TUN] Tun adapter listening at:')) {
            listening = true;
            routing.onProgress?.('TUN ready.');
          }
          if (line.includes('Health Checked, proxy: OPENVPN,')) {
            healthy = line.includes('alive: true');
            if (!healthy && !connected) {
              // A previous UDP session can still occupy a server slot when switching profiles.
              if (!handshakeComplete || retried) {
                throw new Error(openVPNError || (handshakeComplete
                  ? `OpenVPN ${transport} handshake succeeded, but both HTTPS checks through the tunnel failed. Try the same profile on another network.`
                  : 'OpenVPN connection failed before the handshake. Check the server and credentials.'));
              }
              retried = true;
              routing.onProgress?.(openVPNError ? 'OpenVPN server connection limit reached. Waiting to retry.'
                : 'HTTPS check failed. Waiting to retry through the same VPN.');
            }
            if (connected) routing.onHealth(healthy);
          }
        } catch (error) {
          failure = error.message;
          attempt.stopTunnel();
          return;
        }
      }
      if (!connected && configured && (!routing || (sentConfig && listening && healthy))) {
        connected = true;
        clearTimeout(timer);
        onConnected();
      } else if (!connected && session) {
        diagnostic = startupDiagnostic(line) || diagnostic;
      }
    };
    const stdout = scanLines(onLine);
    const stderr = scanLines(onLine);
    child.stdout.on('data', chunk => { handleSudo(chunk); stdout(chunk); });
    child.stderr.on('data', chunk => { handleSudo(chunk); stderr(chunk); });

    let finished = false;
    const finish = code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
      stdout.flush();
      stderr.flush();
      attempt.child = null;
      attempt.stopTunnel = null;
      initialLine = '';
      sudoLine = '';
      child.stdout.destroy();
      child.stderr.destroy();
      if (attempt.signal.aborted) {
        resolve();
      } else {
        const stage = authorized ? `${program} exited before the VPN tunnel was ready`
          : `The administrator process exited before it could start ${program}`;
        const fallback = Number.isInteger(code) ? `${stage} (exit ${code}).` : `${stage}.`;
        reject(new Error(failure || (connected ? 'VPN disconnected.' : diagnostic ||
          (sentConfig ? 'Mihomo stopped during setup. Check its version and the OpenVPN profile.' : fallback))));
      }
    };
    // A descendant can retain the output pipes. Allow a short drain for the last error.
    child.once('exit', code => { drainTimer = setTimeout(() => finish(code), 250); });
    child.once('close', finish);
  });
}

class AnyConnectAttempt {
  constructor(emit) {
    this.id = randomUUID();
    this.emit = emit;
    this.controller = new AbortController();
    this.signal = this.controller.signal;
  }

  async run(helper, config, promptForPassword, vpncScript, onConnected) {
    this.code = config.code;
    let session;
    try {
      config.code = '';
      if (!fs.existsSync(helper)) throw authenticationError('library');
      for (const executable of config.executables) {
        if (this.signal.aborted) return;
        try {
          session = await authenticate(this, helper, executable, config, this.emit);
          break;
        } catch (error) {
          if (error.id !== 'library') throw error;
        }
      }
      config.password = '';
      if (this.signal.aborted) return;
      if (!session) throw authenticationError('library');
      if (Buffer.byteLength(session.fields[3]) > cookieLimit) {
        throw new Error('The VPN gateway returned a session cookie too large for OpenConnect.');
      }
      const password = await promptForPassword(this.signal);
      if (password && !this.signal.aborted) {
        await startTunnel(this, session, password, vpncScript, onConnected, config.routing);
      }
    } finally {
      this.code = '';
      config.password = '';
      if (session) session.fields[3] = '';
    }
  }

  async runOpenVPN(routing, promptForPassword, onConnected) {
    try {
      if (this.signal.aborted) return;
      const password = await promptForPassword(this.signal);
      if (password && !this.signal.aborted) {
        await startTunnel(this, null, password, null, onConnected, routing);
      }
    } finally {
      routing.openvpn = null;
    }
  }

  respond({ attemptId, requestId, action, value }) {
    if (this.signal.aborted || attemptId !== this.id || !this.request || requestId !== this.request.id) {
      return { success: false, error: 'This authentication request has ended.' };
    }
    if (action === 'cancel') {
      this.cancel();
      return { success: true };
    }
    const { tag } = this.request;
    const code = action === 'code' && tag !== 'M';
    const response = action === 'response' && tag !== 'C';
    const field = code && !value ? this.code : value;
    if ((!code && !response) || !validField(field) || !field.trim()) {
      return { success: false, error: 'Enter a response to continue.' };
    }

    this.request = null;
    this.emit(null);
    sendFrame(this.child.stdin, code ? 'C' : 'M', [field]);
    if (code) this.code = '';
    return { success: true };
  }

  cancel() {
    this.controller.abort();
    this.code = '';
    this.request = null;
    this.emit(null);
    if (this.stopTunnel) this.stopTunnel();
    else this.child?.kill('SIGTERM');
  }
}

module.exports = { AnyConnectAttempt, validField };
