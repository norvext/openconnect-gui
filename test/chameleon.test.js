const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { createSocket } = require('node:dgram');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { importProfile, prepareOpenVPN, prepareRouting, buildConfig } = require('../routing');
const { withChameleon } = require('../chameleon');

test('Chameleon requires a checked UDP profile and an exact, unique catalog match', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chameleon-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'demo.ovpn');
  const source = 'remote 192.0.2.3 1194\nproto udp\n<ca>\nca\n</ca>\n<cert>\ncert\n</cert>\n<key>\nfake\n</key>\n<tls-crypt-v2>\nfixture\n</tls-crypt-v2>';
  fs.writeFileSync(file, source);
  const profile = importProfile(file);
  const service = { ip: profile.server, port: '1194', obf: { port: '51234', key: randomBytes(64).toString('hex') } };
  const entries = [{ services: { ovpn_tun_udp: service } }];
  const lookup = t.mock.method(cp, 'execFileSync', (file, args) => {
    assert.equal(file, '/usr/bin/plutil');
    assert.equal(args[1], 'savedServers_v2');
    return JSON.stringify(entries);
  });
  assert.equal(prepareOpenVPN({ profile }).openvpn['tls-crypt-v2'], 'fixture');
  assert.equal(lookup.mock.callCount(), 0);
  const input = { profile: { ...profile, chameleon: true }, cisco: '', direct: '' };
  for (const prepare of [prepareOpenVPN, prepareRouting]) {
    const result = prepare(input);
    assert.equal(result.openvpn['tls-crypt-v2'], undefined);
    assert.equal(result.openvpn.cert, 'cert');
    assert.equal(result.chameleon.port, 51234);
    assert.ok(!JSON.stringify(result.openvpn).includes(service.obf.key));
  }
  entries.push(entries[0]);
  assert.throws(() => prepareRouting(input), /No matching/);
  entries.pop();
  service.obf.port = '65536';
  assert.throws(() => prepareOpenVPN(input), /No matching/);
  service.obf.port = '51234';
  service.port = '1195';
  assert.throws(() => prepareOpenVPN(input), /No matching/);
  service.port = '1194';
  service.ip = '192.0.2.4';
  assert.throws(() => prepareOpenVPN(input), /No matching/);
  fs.writeFileSync(file, source.replace('udp', 'tcp'));
  assert.throws(() => prepareOpenVPN(input), /changed/);
  assert.throws(() => prepareOpenVPN({ profile: { ...importProfile(file), chameleon: true } }), /requires/);
});

test('missing Chameleon helper never falls back to the normal OpenVPN endpoint', async () => {
  const routing = { openvpn: { server: '192.0.2.1' }, uplink: 'en0',
    chameleon: { helper: '/does/not/exist', port: 1194, key: randomBytes(64) } };
  await assert.rejects(withChameleon(new AbortController(), routing, assert.fail), /Chameleon helper/);
});

const helper = path.resolve('dist/native', process.arch, 'chameleon');
test('native Chameleon round-trips control and data frames over loopback and exits on EOF', {
  skip: !process.env.MIHOMO_TEST_BIN || !fs.existsSync(helper), timeout: 6000
}, async t => {
  const peer = createSocket('udp4');
  const client = createSocket('udp4');
  t.after(() => { client.close(); peer.close(); });
  peer.bind(0, '127.0.0.1');
  await once(peer, 'listening');
  // Repeating a synthetic direction key lets a plain UDP echo stand in for the server.
  const key = randomBytes(32);
  const routing = { openvpn: { server: '127.0.0.1' }, uplink: 'lo0',
    chameleon: { helper, port: peer.address().port, key: Buffer.concat([key, key]) } };
  await withChameleon(new AbortController(), routing, async () => {
    const { openvpn } = routing;
    assert.equal(buildConfig(null, openvpn).proxies[0]['interface-name'], 'lo0');
    for (const [type, size] of [[7, 14], [5, 22], [4, 31], [4, 255], [6, 63], [9, 1324], [9, 1472]]) {
      const plain = randomBytes(size);
      plain[0] = type << 3;
      client.send(plain, openvpn.port, openvpn.server);
      const [wire, sender] = await once(peer, 'message');
      assert.ok(wire.length >= 32 && wire.length <= 1472 && !wire.equals(plain));
      peer.send(wire, sender.port, sender.address);
      const [reply] = await once(client, 'message');
      assert.deepEqual(reply, plain);
    }
  });
  assert.ok(routing.chameleon.key.every(byte => byte === 0));
});
