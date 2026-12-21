const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { tunnelConfig, workerConfig, parseOpenVPN } = require('../routing');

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
  const proxy = { type: 'socks5', server: loopback, port: 23456, username: 'vpn', password: 'fake', udp: true };
  const config = tunnelConfig([
    { target: 'CISCO', routing: { mode: 'selected', addresses: '*.corp.example\n10.0.1.2\n10.42.0.0/16',
      direct: 'public.corp.example\n*.bank.example' },
      network: { tun: 'utun7', gateway: '192.0.2.1', dns: ['10.20.0.1'] } },
    { target: 'OPENVPN', proxy }
  ], 'en0');
  const worker = workerConfig({ ...vpn, username: 'fake', password: 'fake' }, proxy, 'en0');
  const env = { HOME: dir, PATH: '/usr/bin:/bin' };
  for (const settings of [config, worker]) {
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
    mode: config.mode, rules: config.rules, proxies: [], 'log-level': worker['log-level'],
    'proxy-groups': [{ ...worker['proxy-groups'][0], url: 'http://192.0.2.211/health' }]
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

test('the live router adds and removes an authenticated worker without stopping the other one', {
  skip: !binary, timeout: 12000
}, async t => {
  const cp = require('node:child_process');
  const { routerScript } = require('../routing');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reserve = async () => {
    const socket = net.createServer();
    const port = await listen(socket);
    socket.close();
    return port;
  };
  const port = await reserve();
  async function worker(target, routing) {
    const stub = net.createServer(socket => {
      socket.once('data', () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
        socket.once('data', () => socket.end(target));
      });
    });
    t.after(() => stub.close());
    const proxy = { type: 'socks5', server: loopback, port: await reserve(), username: 'vpn', password: 'test', udp: true };
    const config = workerConfig({}, proxy, 'lo0');
    config.proxies = [{ name: 'OPENVPN', type: 'http', server: loopback, port: await listen(stub) }];
    delete config['proxy-groups'];
    delete config.dns;
    const home = path.join(dir, target);
    fs.mkdirSync(home);
    const child = spawn(binary, ['-d', home, '-f', '-']);
    t.after(() => child.kill());
    child.stdin.end(JSON.stringify(config));
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      if (chunk.toString().includes('SOCKS proxy listening at:')) break;
    }
    child.stdout.resume();
    return { target, routing, proxy };
  }
  const home = await worker('VPN1');
  const office = await worker('VPN2', { mode: 'selected', addresses: '192.0.2.2' });
  // Substitute a loopback HTTP listener for the system TUN. Never invoke sudo.
  t.mock.method(cp, 'spawn', (file, args) => {
    assert.equal(file, '/usr/bin/sudo');
    assert.equal(args.at(-3), 'sh');
    assert.ok(args.includes(routerScript));
    const shell = args.slice(args.indexOf('/bin/sh') + 1);
    shell[1] = routerScript.replace('-f -', "-post-up ': > ready' -f -");
    const child = spawn('/bin/sh', shell, { cwd: dir });
    child.stdout.on('data', chunk => {
      if (chunk.toString().includes('Mixed(http+socks) proxy listening at:')) {
        child.stdout.emit('data', Buffer.from('[TUN] Tun adapter listening at: stub\n'));
      }
    });
    return child;
  });
  delete require.cache[require.resolve('../anyconnect')];
  const { TunnelRouter } = require('../anyconnect');
  const router = new TunnelRouter(assert.fail);
  t.after(() => router.stop());
  const apply = (...active) => {
    const { rules, proxies } = tunnelConfig(active, 'lo0');
    return router.apply({ 'mixed-port': port, 'allow-lan': false, mode: 'rule', rules, proxies }, binary, 'test');
  };
  await apply(home);
  for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'ready')); i++) await delay(10);
  assert.ok(fs.existsSync(path.join(dir, 'ready')));
  assert.equal(await route(port, '192.0.2.2'), 'VPN1');
  await apply(home, office);
  assert.equal(await route(port, '192.0.2.2'), 'VPN2');
  assert.equal(await route(port, '192.0.2.3'), 'VPN1');
  await apply(office);
  assert.equal(await route(port, '192.0.2.2'), 'VPN2');
  await apply(home, office);
  await apply(home);
  assert.equal(await route(port, '192.0.2.2'), 'VPN1');
});
