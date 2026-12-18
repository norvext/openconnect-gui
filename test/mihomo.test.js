const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { buildConfig, parseOpenVPN } = require('../routing');

const binary = process.env.MIHOMO_TEST_BIN;
const loopback = '127.0.0.1';

async function listen(server) {
  server.listen(0, loopback);
  await once(server, 'listening');
  return server.address().port;
}

async function route(port, host) {
  const socket = net.connect(port, loopback);
  socket.write('CONNECT ' + host + ':443 HTTP/1.1\r\nHost: ' + host + ':443\r\n\r\n');
  let reply = '';
  socket.once('data', () => socket.write('test'));
  for await (const data of socket) reply += data;
  return reply.split('\r\n\r\n').pop();
}

test('Mihomo validates the full config and routes real CONNECTs to three loopback stubs', {
  skip: !binary, timeout: 12000
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mihomo-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { needsPassword, ...vpn } = parseOpenVPN('remote 192.0.2.2 1194\nauth-user-pass\n<ca>\n-----BEGIN CERTIFICATE-----\ndGVzdA==\n-----END CERTIFICATE-----\n</ca>');
  assert.equal(needsPassword, true);
  const config = buildConfig({
    cisco: '*.corp.example\n10.0.1.2\n10.42.0.0/16',
    direct: 'public.corp.example\n*.bank.example'
  }, { ...vpn, username: 'fake', password: 'fake' }, {
    tun: 'utun7', uplink: 'en0', gateway: '192.0.2.1', dns: ['10.20.0.1']
  });
  const env = { HOME: dir, PATH: '/usr/bin:/bin' };
  for (const settings of [config, buildConfig(null, { ...vpn, username: 'fake', password: 'fake' })]) {
    const check = spawnSync(binary, ['-t', '-d', dir, '-f', '-'], { env, input: JSON.stringify(settings), encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr + check.stdout);
  }

  // Only the parser sees TUN settings. Live traffic is strictly loopback to fake HTTP proxies.
  const reservation = net.createServer();
  const port = await listen(reservation);
  reservation.close();
  const local = {
    'mixed-port': port, 'bind-address': loopback, 'allow-lan': false,
    hosts: { 'other.example': '203.0.113.25' },
    mode: config.mode, rules: config.rules, proxies: [], 'log-level': config['log-level'],
    'proxy-groups': [{ ...config['proxy-groups'][0], url: 'http://192.0.2.211/health' }]
  };
  for (const { name } of config.proxies) {
    const stub = net.createServer(socket => {
      socket.once('data', request => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
        socket.once('data', () => socket.end(request.toString().includes('192.0.2.211')
          ? 'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n' : name));
      });
    });
    t.after(() => stub.close());
    local.proxies.push({ name, type: 'http', server: loopback, port: await listen(stub) });
  }
  const child = spawn(binary, ['-d', dir, '-f', '-', '-post-up', ': > ready'], { env, cwd: dir });
  t.after(() => child.kill());
  child.stdin.end(JSON.stringify(local));
  let logs = '';
  await new Promise((resolve, reject) => {
    child.once('exit', () => reject(new Error(logs)));
    child.once('error', reject);
    child.stdout.on('data', data => {
      logs += data;
      if (/Health Checked, proxy: OPENVPN, .*alive: true/.test(logs)) resolve();
      if (/Health Checked, proxy: OPENVPN, .*alive: false/.test(logs)) reject(new Error(logs));
    });
    child.stderr.on('data', data => { logs += data; });
  });
  // A loopback health check can finish before Mihomo accepts inbound traffic.
  for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'ready')); i++) await delay(10);
  assert.ok(fs.existsSync(path.join(dir, 'ready')), logs);
  for (const [dest, expected] of [
    ['git.corp.example', 'CISCO'], ['corp.example', 'CISCO'], ['10.0.1.2', 'CISCO'],
    ['10.42.3.4', 'CISCO'], ['public.corp.example', 'BYPASS'], ['www.bank.example', 'BYPASS'],
    ['203.0.113.4', 'OPENVPN'], ['other.example', 'OPENVPN']
  ]) assert.equal(await route(port, dest), expected, dest + '\n' + logs);
});
