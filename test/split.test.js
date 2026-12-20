const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

// Test the actual stdin handoff and process supervision. Only temporary stubs may be launched.
async function session(t, mode) {
  const standalone = mode.startsWith('openvpn');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib/libopenconnect.5.dylib'), '');
  function stub(file, script) {
    const name = path.join(dir, 'bin', file);
    fs.writeFileSync(name, '#!/bin/sh\n' + script, { mode: 0o700 });
    return name;
  }
  const helper = stub('auth', 'exec "' + process.execPath + '" "$FAKE/auth.js"');
  fs.writeFileSync(path.join(dir, 'auth.js'), `process.stdin.once('data', input => {
    require('fs').writeFileSync(process.env.FAKE + '/method', input.toString('ascii', 0, 1));
    const fields = ['https://corp.example/', '', 'sha256:dummy', 'test-cookie'];
    process.stdout.write('S');
    for (const field of fields) {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(field.length);
      process.stdout.write(size);
      process.stdout.write(field);
    }
    process.stdin.destroy();
  });`);
  const oc = stub('openconnect', `
    read -r cookie
    [ "$cookie" = test-cookie ] || exit 2
    trap 'echo stopped > "$FAKE/oc.stop"; exit 0' TERM
    echo "$$" > "$FAKE/oc.pid"
    echo 'OCGUI_NETWORK utun88 en8 192.0.2.77 10.0.0.2' >&2
    echo 'Configured as 10.0.0.2, with SSL connected'
    while [ "$1" != --script ]; do shift || exit 5; done
    reason=connect TUNDEV=utun7 INTERNAL_IP4_ADDRESS=10.0.0.2 VPNGATEWAY=192.0.2.1 INTERNAL_IP4_DNS=10.0.0.53 /bin/sh -c "$2" || exit 6
    while :; do sleep 0.05; done`);
  const mihomo = stub('mihomo', `
    trap 'echo stopped > "$FAKE/mi.stop"; exit 0' TERM
    cat > "$FAKE/input.json"
    echo "$$" > "$FAKE/mi.pid"
    echo '[TUN] Tun adapter listening at: utun8'
    if [ "$MODE" = openvpn-no-traffic ]; then
      echo '[OpenVPN](OPENVPN) handshake complete: prefixes=[]'
      echo 'Health Checked, proxy: OPENVPN, alive: false'
      echo 'Health Checked, proxy: OPENVPN, alive: false'
    fi
    if [ "$MODE" = openvpn-limit ] || [ "$MODE" = openvpn-retry ]; then
      echo '[OpenVPN](OPENVPN) handshake complete: prefixes=[]'
      echo '[OpenVPN](OPENVPN) OpenVPN link closed while reading packet: openvpn server terminated the control session: HALT,Too many connections'
      echo 'Health Checked, proxy: OPENVPN, alive: false'
      if [ "$MODE" = openvpn-limit ]; then echo 'Health Checked, proxy: OPENVPN, alive: false'; fi
    fi
    if [ "$MODE" = openvpn-fail ]; then echo "Health Checked, proxy: OPENVPN, alive: false"; fi
    if [ "$MODE" = fail ]; then exit 1; fi
    sleep 0.08
    echo 'Health Checked, proxy: OPENVPN, url: https://1.1.1.1/cdn-cgi/trace, alive: true, delay: 30 ms'
    while :; do sleep 0.05; done`);
  const spawn = cp.spawn;
  const progress = [];
  t.mock.method(cp, 'spawnSync', (file, args) => {
    assert.equal(file, '/sbin/route');
    assert.deepEqual(args, ['-n', 'get', '192.0.2.20']);
    return { status: 0, stdout: '  interface: ' + (mode === 'openvpn-nested' ? 'utun5' : 'en0') + '\n' };
  });
  stub('ifconfig', 'echo "$@" > "$FAKE/ifconfig"');
  stub('route', 'case "$2" in get) echo "interface: en0" ;; add) echo "$@" > "$FAKE/route" ;; *) exit 1 ;; esac');
  t.mock.method(cp, 'spawn', (file, args, opts) => {
    if (file === '/usr/bin/sudo') {
      args = args.slice(args.indexOf('--') + 1);
      file = args.shift();
      assert.ok(['/bin/bash', '/bin/sh'].includes(file));
      assert.equal(args.includes(fs.realpathSync(oc)), !standalone);
      assert.ok(args.includes(mihomo));
      assert.doesNotMatch(args.join(' '), /test-cookie|dummy-password|private-key/);
      const script = args.indexOf('--script') + 1;
      if (standalone) assert.equal(script, 0);
      else {
        assert.ok(script);
        args[script] = args[script].replaceAll('/sbin/', '"$FAKE/bin/"');
        assert.doesNotMatch(args[script], /\/sbin\//);
      }
    } else {
      assert.ok(!standalone);
      assert.equal(file, helper);
    }
    return spawn(file, args, { ...opts, env: { PATH: '/usr/bin:/bin', MODE: mode, FAKE: dir } });
  });
  delete require.cache[require.resolve('../anyconnect')];
  const { AnyConnectAttempt } = require('../anyconnect');
  const attempt = new AnyConnectAttempt(() => {});
  let connected = false;
  const onConnected = () => { connected = true; };
  const running = standalone ? attempt.runOpenVPN({
    executable: mihomo, openvpn: { server: '192.0.2.20', proto: 'udp', key: 'private-key', password: 'dummy-password' },
    onProgress: message => progress.push(message)
  }, async () => 'admin', onConnected) : attempt.run(helper, {
    executables: [oc], server: 'https://corp.example', authgroup: '', serverCert: '',
    username: 'user', password: 'dummy-password', code: mode === 'password' ? '' : '123456',
    passwordOnly: mode === 'password',
    routing: { executable: mihomo, routes: { cisco: '*.corp.example', direct: 'bank.example' },
      openvpn: { key: 'private-key' } }
  }, async () => 'admin', 'vpnc-script', onConnected);
  running.catch(() => {});
  t.after(async () => { attempt.cancel(); await running.catch(() => {}); });
  const timeout = setTimeout(() => attempt.cancel(), 3500);
  t.after(() => clearTimeout(timeout));
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8').trim();
  return { attempt, running, read, progress, connected: () => connected };
}

test('waits for the OpenVPN probe and closes both children on disconnect', async t => {
  const s = await session(t, 'password');
  for (let i = 0; i < 100 && !s.connected(); i++) await Promise.race([s.running, delay(25)]);
  assert.equal(s.connected(), true);
  assert.equal(s.read('method'), 'P');
  assert.match(s.read('ifconfig'), /^utun7 inet 10\.0\.0\.2 /);
  assert.equal(s.read('route'), '-n add -inet -ifscope utun7 default -interface utun7');
  const config = JSON.parse(s.read('input.json'));
  assert.equal(config.proxies[2].key, 'private-key');
  assert.equal(config.proxies[0]['interface-name'], 'utun7');
  s.attempt.cancel();
  await s.running;
  assert.equal(s.read('oc.stop'), 'stopped');
  assert.equal(s.read('mi.stop'), 'stopped');
});

test('Mihomo failure before a successful probe stops Cisco without reporting Connected', async t => {
  const s = await session(t, 'fail');
  await assert.rejects(s.running, /Mihomo/);
  assert.equal(s.read('method'), 'I');
  assert.equal(s.connected(), false);
  assert.equal(s.read('oc.stop'), 'stopped');
});

test('unexpected Cisco exit does not leave Mihomo running', async t => {
  const s = await session(t, '2fa');
  for (let i = 0; i < 100 && !s.connected(); i++) await Promise.race([s.running, delay(25)]);
  process.kill(Number(s.read('oc.pid')), 'SIGTERM');
  await assert.rejects(s.running, /disconnected/);
  assert.equal(s.read('mi.stop'), 'stopped');
});

test('standalone OpenVPN runs only Mihomo, sends secrets via stdin and stops on cancel', async t => {
  const s = await session(t, 'openvpn');
  for (let i = 0; i < 100 && !s.connected(); i++) await Promise.race([s.running, delay(25)]);
  assert.equal(s.connected(), true);
  const config = JSON.parse(s.read('input.json'));
  assert.deepEqual(config.proxies.map(p => p.name), ['OPENVPN']);
  assert.equal(config.proxies[0].key, 'private-key');
  assert.equal(config.proxies[0].password, 'dummy-password');
  assert.equal(config.tun['auto-detect-interface'], true);
  assert.deepEqual(config.rules, ['IP-CIDR6,::/0,REJECT,no-resolve', 'MATCH,OPENVPN']);
  assert.ok(config.dns.nameserver.every(server => server.endsWith('#OPENVPN')));
  s.attempt.cancel();
  await s.running;
  assert.equal(s.read('mi.stop'), 'stopped');
});

test('keeps the OpenVPN transport on the existing VPN when starting a second TUN', async t => {
  const s = await session(t, 'openvpn-nested');
  for (let i = 0; i < 100 && !s.connected(); i++) await Promise.race([s.running, delay(25)]);
  assert.equal(s.connected(), true);
  const config = JSON.parse(s.read('input.json'));
  assert.equal(config['interface-name'], 'utun5');
  assert.equal(config.proxies[0]['interface-name'], 'utun5');
  assert.equal(config.tun['auto-detect-interface'], false);
  assert.deepEqual(config.tun['route-exclude-address'], []);
  assert.match(s.progress.join(' '), /utun5.*TUN ready/);
  assert.doesNotMatch(s.progress.join(' '), /private-key|dummy-password|192\.0\.2\.20/);
});

test('standalone OpenVPN never reports Connected for a failed exit check', async t => {
  const s = await session(t, 'openvpn-fail');
  await assert.rejects(s.running, /OpenVPN connection failed/);
  assert.equal(s.connected(), false);
  assert.equal(s.read('mi.stop'), 'stopped');
});

test('distinguishes a failed HTTPS check after UDP sign-in from an authentication error', async t => {
  const s = await session(t, 'openvpn-no-traffic');
  await assert.rejects(s.running, /UDP handshake succeeded.*HTTPS.*another network/);
  assert.equal(s.connected(), false);
});

test('reports the OpenVPN server connection limit without exposing its log', async t => {
  const s = await session(t, 'openvpn-limit');
  await assert.rejects(s.running, /connection limit/);
  assert.equal(s.connected(), false);
  assert.equal(s.read('mi.stop'), 'stopped');
});

test('waits for the next HTTPS probe after a transient post-handshake failure', async t => {
  const s = await session(t, 'openvpn-retry');
  for (let i = 0; i < 100 && !s.connected(); i++) await Promise.race([s.running, delay(25)]);
  assert.equal(s.connected(), true);
  const group = JSON.parse(s.read('input.json'))['proxy-groups'][0];
  assert.ok(group.interval * 1000 + group.timeout < 60000);
  assert.match(s.progress.join(' '), /handshake complete.*retry/i);
});

test('cancelling during the administrator prompt discards the OpenVPN profile', async t => {
  t.mock.method(cp, 'spawn', () => assert.fail('Unexpected process launch'));
  delete require.cache[require.resolve('../anyconnect')];
  const { AnyConnectAttempt } = require('../anyconnect');
  const attempt = new AnyConnectAttempt(() => {});
  const routing = { openvpn: { key: 'private-key' } };
  await attempt.runOpenVPN(routing, async signal => {
    attempt.cancel();
    assert.equal(signal.aborted, true);
    return 'admin';
  }, assert.fail);
  assert.equal(routing.openvpn, null);
});
