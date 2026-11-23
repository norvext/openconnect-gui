const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const fieldLimit = 64 * 1024;
// OpenConnect 9.12 and later read at most 4096 bytes from --cookie-on-stdin.
const cookieLimit = 4096;
const fieldCounts = { A: 1, C: 1, M: 1, S: 4, E: 1, X: 0 };
const libraryError = 'AnyConnect 2FA needs a compatible OpenConnect library. Reinstall or update OpenConnect using Homebrew or the standalone installer.';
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
      sendFrame(child.stdin, 'I', [config.server, config.authgroup, config.serverCert, config.username, config.password]);
    } catch (error) {
      stop(error);
    }
  });
}

function startTunnel(attempt, session, password, vpncScript, onConnected) {
  const [url, resolveAddress, fingerprint, cookie] = session.fields;
  session.fields[3] = '';
  let cookieLine = cookie + '\n';
  let sudoLine = password + '\n';
  if (!url.startsWith('https://') || !fingerprint || !cookie || /[\r\n\0]/.test(cookie + password)) {
    throw new Error('OpenConnect could not use the authenticated session.');
  }
  const args = ['--protocol=anyconnect', '--non-inter', '--cookie-on-stdin', '--reconnect-timeout=60',
    '--dtls-ciphers=DEFAULT', `--server=${url}`, `--servercert=${fingerprint}`];
  if (resolveAddress) args.push(`--resolve=${resolveAddress}`);
  if (vpncScript && vpncScript !== 'vpnc-script') {
    // OpenConnect interprets --script as shell text.
    args.push('--script', "'" + vpncScript.replaceAll("'", "'\\''") + "'");
  }

  // The privileged wrapper acknowledges that sudo has stopped reading stdin.
  // This works for both a password prompt and cached administrator credentials.
  const sudoPrompt = randomUUID();
  const ready = randomUUID();
  const wrapper = `
    ready=$1
    shift
    printf '%s\\n' "$ready" >&2
    IFS= read -r cookie || exit 1
    LC_ALL=C
    export LC_ALL
    printf '%s\\n' "$cookie" | "$@" &
    vpn=$!
    unset cookie
    exec 3<&0
    (
      IFS= read -r stop <&3
      kill -TERM "$vpn" 2>/dev/null || exit 0
      /bin/sleep 5
      kill -KILL "$vpn" 2>/dev/null
    ) &
    watcher=$!
    wait "$vpn"
    result=$?
    kill "$watcher" 2>/dev/null
    exit "$result"
  `;
  const child = spawn('/usr/bin/sudo', ['-S', '-p', sudoPrompt, '--', '/bin/sh', '-c',
    wrapper, 'sh', ready, session.executable, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  attempt.child = child;
  attempt.stopTunnel = () => child.stdin.end();

  return new Promise((resolve, reject) => {
    let preamble = '';
    let tunnelLine = '';
    let suppliedCookie = false;
    let connected = false;
    let failure;
    const timer = setTimeout(() => {
      failure = 'Timed out starting the VPN tunnel.';
      attempt.stopTunnel();
    }, 60000);
    timer.unref();

    child.stdin.on('error', () => {});
    child.once('error', () => { failure = 'Could not launch OpenConnect.'; });

    const handleSudo = chunk => {
      if (attempt.signal.aborted || suppliedCookie || failure) return;
      preamble = (preamble + chunk.toString()).slice(-4096);
      if (preamble.includes(ready)) {
        suppliedCookie = true;
        child.stdin.write(cookieLine);
        cookieLine = '';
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
    child.stderr.on('data', handleSudo);

    child.stdout.on('data', chunk => {
      handleSudo(chunk);
      if (attempt.signal.aborted || connected || failure) return;
      tunnelLine += chunk.toString();
      const lines = tunnelLine.split('\n');
      tunnelLine = lines.pop().slice(-4096);
      if (suppliedCookie && lines.some(line => /^Configured as .+, with SSL/.test(line))) {
        connected = true;
        clearTimeout(timer);
        onConnected();
      }
    });

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      attempt.child = null;
      attempt.stopTunnel = null;
      cookieLine = '';
      sudoLine = '';
      child.stdout.destroy();
      child.stderr.destroy();
      if (attempt.signal.aborted) resolve();
      else reject(new Error(failure || (connected ? 'VPN disconnected.' : 'OpenConnect could not establish the VPN tunnel.')));
    };
    child.once('exit', finish);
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
        await startTunnel(this, session, password, vpncScript, onConnected);
      }
    } finally {
      this.code = '';
      config.password = '';
      if (session) session.fields[3] = '';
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
