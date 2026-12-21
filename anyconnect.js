const { spawn, spawnSync } = require('node:child_process');
const { isIPv4 } = require('node:net');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { workerConfig, networkScript, routerScript } = require('./routing');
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
  const target = isIPv4(openvpn.server) ? openvpn.server : 'default';
  const route = spawnSync('/sbin/route', ['-n', 'get', target], { encoding: 'utf8', timeout: 1500 });
  return route.status === 0 && /^\s*interface:\s*((?:utun|en)\d+)\s*$/m.exec(route.stdout)?.[1];
}

function privileged(script, args, password, initialLine, onLine) {
  if (!password || /[\r\n\0]/.test(password)) throw new Error('Invalid administrator password.');
  const prompt = randomUUID();
  const ready = randomUUID();
  const child = spawn('/usr/bin/sudo', ['-S', '-p', prompt, '--', '/bin/sh', '-c', script, 'sh', ready, ...args]);
  child.stdin.on('error', () => {});
  let preamble = '';
  let authorized = false;
  const read = scanLines(line => {
    if (authorized) onLine(line);
  });
  child.stderr.on('data', chunk => {
    if (!authorized && !child.stdin.writableEnded) {
      preamble = (preamble + chunk.toString()).slice(-4096);
      if (preamble.includes(ready)) {
        authorized = true;
        child.stdin.write(initialLine + '\n');
        initialLine = password = preamble = '';
      } else if (preamble.includes(prompt)) {
        if (password) child.stdin.write(password + '\n');
        else {
          child.failure = 'macOS administrator authentication failed.';
          child.stdin.end();
        }
        password = preamble = '';
      }
    }
    read(chunk);
  });
  child.stdout.on('data', scanLines(line => { if (authorized) onLine(line); }));
  return child;
}

// Only the router owns system routes. Reloading its rules leaves the VPN processes running.
class TunnelRouter {
  constructor(onFailure) {
    this.onFailure = onFailure;
  }

  apply(config, executable, password) {
    if (!this.child && (!password || /[\r\n\0]/.test(password))) throw new Error('Administrator access is required to start routing.');
    const payload = JSON.stringify(config);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.finish('Timed out applying VPN routes.'), 15000);
      this.finish = error => {
        clearTimeout(timer);
        this.finish = null;
        if (error) reject(new Error(error));
        else resolve();
      };
      if (this.child) {
        this.child.stdin.write(JSON.stringify({ payload }) + '\n');
        return;
      }
      let controller = false, tun = false;
      const child = this.child = privileged(routerScript, [executable], password, payload, line => {
        if (line.includes('Start TUN listening error') || line.includes('unix listen error') || line === 'OCGUI_REJECTED') {
          const error = 'Mihomo could not apply the VPN routes.';
          if (this.finish) this.finish(error);
          else this.onFailure(error);
        } else if (line === 'OCGUI_APPLIED') this.finish?.();
        else if (!this.started) {
          if (line.includes('RESTful API unix listening at:')) controller = true;
          if (line.includes('[TUN] Tun adapter listening at:')) tun = true;
          if (controller && tun) {
            this.started = true;
            this.finish?.();
          }
        }
      });
      child.once('error', () => { child.failure = 'Could not launch Mihomo.'; });
      this.closed = new Promise(done => child.once('close', () => {
        const error = child.failure || 'Mihomo stopped routing VPN traffic.';
        if (this.finish) this.finish(error);
        else if (!this.stopping) this.onFailure(error);
        done();
      }));
    });
  }

  stop() {
    this.stopping = true;
    this.child?.stdin.end();
    return this.closed;
  }
}

function runTunnel(attempt, session, password, vpncScript, onConnected, routed) {
  const marker = 'OCGUI_NETWORK_' + randomUUID();
  const { args, cookie } = prepareOpenConnect(session, vpncScript, routed, marker);
  const wrapper = `
    printf '%s\\n' "$1" >&2
    shift
    IFS= read -r cookie || exit 1
    export LC_ALL=C
    printf '%s\\n' "$cookie" | "$@" &
    vpn=$!
    unset cookie
    exec 3<&0
    (
      IFS= read -r stop <&3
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
  `;
  let network, ip, diagnostic;
  const child = privileged(wrapper, args, password, cookie, line => {
    if (line.startsWith(marker + ' ')) network = readNetwork(line);
    if (line === marker + '_FAILED') {
      child.failure = 'Could not configure the VPN network interface.';
      child.stdin.end();
    }
    const match = /^Configured as ([^, ]+).*, with SSL/.exec(line);
    if (match) ip = match[1];
    if (ip && (!routed || network)) child.ready({ network, ip: network?.ip || ip });
    else diagnostic = startupDiagnostic(line) || diagnostic;
  });
  return supervise(attempt, child, onConnected, () => diagnostic || 'OpenConnect exited before the tunnel was ready.');
}

function readNetwork(line) {
  const [, tun, uplink, gateway, ip, ...dns] = line.trim().split(/\s+/);
  if (!isIPv4(ip)) return null;
  return { tun, uplink, gateway, ip, dns };
}

function supervise(attempt, child, onConnected, failure) {
  attempt.child = child;
  attempt.stopTunnel = () => child.stdin.end();
  return new Promise((resolve, reject) => {
    let connected = false;
    const timer = setTimeout(() => {
      child.failure = 'Timed out starting the VPN tunnel.';
      attempt.stopTunnel();
    }, 60000);
    child.ready = details => {
      if (connected || attempt.signal.aborted || child.failure) return;
      connected = true;
      clearTimeout(timer);
      onConnected(details);
    };
    child.stdin.on('error', () => {});
    child.once('error', () => { child.failure = 'Could not launch the VPN process.'; });
    child.once('close', () => {
      clearTimeout(timer);
      attempt.child = attempt.stopTunnel = null;
      if (attempt.signal.aborted) resolve();
      else reject(new Error(child.failure || (connected ? 'VPN disconnected.' : failure())));
    });
  });
}

async function runWorker(attempt, routing, onConnected) {
  const { createServer } = require('node:net');
  const { once } = require('node:events');
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const proxy = { type: 'socks5', server: '127.0.0.1', port: socket.address().port,
    username: 'vpn', password: randomUUID(), udp: true };
  socket.close();
  if (attempt.signal.aborted) return;
  const transport = routing.openvpn.proto === 'tcp' ? 'TCP' : 'UDP';
  const config = workerConfig(routing.openvpn, proxy, routing.uplink);
  routing.openvpn = null;
  // EOF on the control pipe also stops this unprivileged worker after an app crash.
  const child = spawn('/bin/sh', ['-c', `
    umask 077
    dir=$(/usr/bin/mktemp -d /tmp/ocgui.XXXXXXXX) || exit 1
    trap '/bin/rm -rf "$dir"' EXIT
    IFS= read -r config || exit 1
    exec 3<&0
    printf '%s\\n' "$config" | "$1" -d "$dir" -f - 3<&- &
    mi=$!
    unset config
    (
      IFS= read -r stop <&3
      kill -TERM "$mi" 2>/dev/null || exit 0
      /bin/sleep 5 >/dev/null 2>&1 &
      wait $!
      kill -KILL "$mi" 2>/dev/null
    ) &
    reader=$!
    wait "$mi"
    kill "$reader" 2>/dev/null
  `, 'sh', routing.executable]);
  let listening = false, healthy = false, handshakeComplete = false, retried = false;
  let ip, openVPNError;
  const onLine = line => {
    if (attempt.signal.aborted || child.failure) return;
    if (line.includes('SOCKS proxy listening at:')) listening = true;
    if (line.includes('Start SOCKS server error')) child.failure = 'Could not start the local OpenVPN proxy.';
    if (line.includes('[OpenVPN](OPENVPN) handshake complete:')) {
      handshakeComplete = true;
      const address = /prefixes=\[([\d.]+)/.exec(line)?.[1];
      if (isIPv4(address)) ip = address;
      routing.onProgress?.('OpenVPN handshake complete. Checking HTTPS through the tunnel.');
    }
    if (line.includes('[OpenVPN](OPENVPN)') && line.includes('HALT,Too many connections')) {
      openVPNError = 'OpenVPN server connection limit reached. Disconnect another session or try again later.';
    }
    if (line.includes('Health Checked, proxy: OPENVPN,')) {
      const alive = line.includes('alive: true');
      if (healthy) routing.onHealth?.(alive, ip);
      else if (alive) healthy = true;
      else if (!handshakeComplete || retried) {
        child.failure = openVPNError || (handshakeComplete
          ? `OpenVPN ${transport} handshake succeeded, but both HTTPS checks through the tunnel failed. Try the same profile on another network.`
          : 'OpenVPN connection failed before the handshake. Check the server and credentials.');
      } else {
        retried = true;
        routing.onProgress?.('HTTPS check failed. Waiting to retry through the same VPN.');
      }
    }
    if (child.failure) child.stdin.end();
    else if (healthy && listening) child.ready({ proxy, ip });
  };
  child.stdout.on('data', scanLines(onLine));
  child.stderr.on('data', scanLines(onLine));
  child.stdin.write(JSON.stringify(config) + '\n');
  return supervise(attempt, child, onConnected, () => 'Mihomo stopped before OpenVPN was ready.');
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
      let password = await promptForPassword(this.signal);
      if (password && !this.signal.aborted) {
        const running = runTunnel(this, session, password, vpncScript, onConnected, config.routing);
        password = null;
        await running;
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
      if (await promptForPassword(this.signal) && !this.signal.aborted) {
        routing.uplink ||= openVPNInterface(routing.openvpn);
        if (!routing.uplink) throw new Error('Could not find a route to the OpenVPN server.');
        const start = () => runWorker(this, routing, onConnected);
        if (routing.chameleon) await withChameleon(this, routing, start);
        else await start();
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
    if (this.request) this.emit(null);
    this.request = null;
    if (this.stopTunnel) this.stopTunnel();
    else this.child?.kill('SIGTERM');
  }
}

module.exports = { AnyConnectAttempt, TunnelRouter, validField, readNetwork, scanLines, openVPNInterface };
