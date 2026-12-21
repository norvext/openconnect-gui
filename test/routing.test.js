const test = require('node:test');
const assert = require('node:assert/strict');
const { tunnelConfig, workerConfig } = require('../routing');

const network = { tun: 'utun7', uplink: 'en1', gateway: '192.0.2.4', dns: ['10.0.0.53'] };
const routes = {
  cisco: '*.corp.example\ngit.example\n10.12.3.4\n172.16.0.0/16',
  direct: 'bank.example\n*.local.example'
};

function buildConfig(routes, network) {
  return tunnelConfig([
    { target: 'CISCO', routing: { mode: 'selected', addresses: routes.cisco, direct: routes.direct }, network },
    { target: 'OPENVPN', proxy: { type: 'socks5', server: '127.0.0.1', port: 1234 } }
  ], network.uplink);
}

test('routes work names and IPv4 through Cisco, exceptions via the uplink and the rest via OpenVPN', () => {
  const config = buildConfig(routes, network);
  assert.deepEqual(config.rules, [
    'IP-CIDR6,::/0,REJECT,no-resolve',
    'DOMAIN,git.example,CISCO',
    'DOMAIN,bank.example,BYPASS',
    'DOMAIN-SUFFIX,corp.example,CISCO',
    'DOMAIN-SUFFIX,local.example,BYPASS',
    'IP-CIDR,10.12.3.4/32,CISCO',
    'IP-CIDR,172.16.0.0/16,CISCO',
    'MATCH,OPENVPN'
  ]);
  assert.deepEqual(config.proxies.map(p => [p.name, p.type, p['interface-name']]), [
    ['BYPASS', 'direct', 'en1'], ['CISCO', 'direct', 'utun7'], ['OPENVPN', 'socks5', 'lo0']
  ]);
  assert.deepEqual(config.tun['route-exclude-address'], ['192.0.2.4/32']);
  assert.equal(config.tun['dns-mode'], 'native');
  assert.equal(config.dns['enhanced-mode'], 'fake-ip');
  assert.deepEqual(config.dns['nameserver-policy']['+.corp.example'], ['udp://10.0.0.53#CISCO']);
  assert.match(config.dns['nameserver-policy']['bank.example'][0], /#BYPASS$/);
  assert.match(config.dns.nameserver[0], /#OPENVPN$/);
});

test('invalid rules, conflicts and missing Cisco DNS fail before applying routes', () => {
  for (const cisco of ['bad.example,DIRECT', '10.2.3.4/33', '10.0.0.999', '1.1.1.1/1/1', 'bad#.net', 'https://bad.net', '*', 'BANK.EXAMPLE']) {
    assert.throws(() => buildConfig({ ...routes, cisco }, network), /rule|both/i);
  }
  assert.throws(() => buildConfig(routes, { ...network, dns: [] }), /DNS/);
  assert.throws(() => buildConfig(routes, { ...network, uplink: 'utun4' }), /interface/);
  assert.throws(() => buildConfig(routes, { ...network, dns: ['1.1.1.1#DIRECT'] }), /DNS/);
});

const { parseOpenVPN } = require('../routing');
const profile = `client
dev tun
proto tcp-client
remote de.example 443
remote-cert-tls server
auth-user-pass
resolv-retry infinite
persist-key
persist-tun
nobind
redirect-gateway def1
cipher AES-256-CBC
data-ciphers AES-256-GCM:AES-128-GCM
auth SHA256
<ca>
-----BEGIN CERTIFICATE-----
dGVzdA==
-----END CERTIFICATE-----
</ca>`;

test('imports an inline HideMyName-style profile without inheriting global routes', () => {
  const parsed = parseOpenVPN(profile.replaceAll('\n', '\r\n'));
  assert.equal(parsed.server, 'de.example');
  assert.equal(parsed.port, 443);
  assert.equal(parsed.proto, 'tcp');
  assert.equal(parsed.cipher, 'AES-256-CBC');
  assert.equal(parsed.auth, 'SHA256');
  assert.deepEqual(parsed['data-ciphers'], ['AES-256-GCM', 'AES-128-GCM']);
  assert.ok(parsed.ca.startsWith('-----BEGIN CERTIFICATE-----'));
  assert.equal(parsed['redirect-gateway'], undefined);
  assert.equal(parsed.needsPassword, true);
});

test('UDP profiles with only a legacy cipher negotiate modern data ciphers in both modes', () => {
  const udp = profile.replace('tcp-client', 'udp').replace(/data-ciphers .*\nauth SHA256/, '');
  const parsed = parseOpenVPN(udp);
  for (const link of [undefined, network]) {
    const proxy = workerConfig(parsed, {}, link?.uplink).proxies[0];
    assert.equal(proxy.cipher, 'AES-256-CBC');
    assert.deepEqual(proxy['data-ciphers'], ['AES-256-GCM', 'AES-128-GCM', 'CHACHA20-POLY1305']);
    assert.equal(proxy.mtu, 1300);
  }
  const explicit = parseOpenVPN(udp + '\ntun-mtu 1380\nncp-ciphers AES-128-GCM');
  assert.equal(explicit.mtu, 1380);
  assert.deepEqual(explicit['data-ciphers'], ['AES-128-GCM']);
  assert.equal(parseOpenVPN(profile).mtu, undefined);
});

test('rejects scripts, file references, ambiguous endpoints and unsupported security settings', () => {
  for (const directive of ['up /tmp/example', 'plugin lib.so', 'ca ../file', 'remote second.example 443',
    'verify-x509-name custom', 'data-ciphers', 'auth-user-pass credentials', 'config more.ovpn',
    'tls-auth secret', 'cipher none', 'port 65536', 'dev tap', '<key>\nsecret']) {
    assert.throws(() => parseOpenVPN(profile + '\n' + directive), /OpenVPN|inline|dev tun/);
  }
});

test('accepts a UDP profile with embedded credentials, without a separate password', () => {
  const parsed = parseOpenVPN(profile.replace('auth-user-pass', '<cert>\ncert\n</cert>\n<key>\nkey\n</key>')
    .replace('tcp-client', 'udp') + '\nkey-direction 1\n<tls-auth>\nstatic key\n</tls-auth>\ncomp-lzo no\nping 10');
  assert.equal(parsed.proto, 'udp');
  assert.equal(parsed['tls-auth'], 'static key');
  assert.equal(parsed['key-direction'], '1');
  assert.equal(parsed.ping, 10);
  assert.equal(parsed.needsPassword, false);
});

test('health monitoring uses only the selected tunnel and IPv6 cannot silently fall through', () => {
  const config = buildConfig(routes, network);
  const worker = workerConfig({}, {}, 'en0');
  assert.deepEqual(worker['proxy-groups'][0].proxies, ['OPENVPN']);
  assert.equal(worker['proxy-groups'][0].lazy, false);
  assert.equal(config.ipv6, true);
  assert.equal(config.dns.ipv6, false);
  assert.ok(config.rules.includes('IP-CIDR6,::/0,REJECT,no-resolve'));
});

test('the profile picker returns references only and changes require re-import before sending credentials', t => {
  const { importProfile, prepareOpenVPN } = require('../routing');
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'ovpn-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = dir + '/Germany.ovpn';
  fs.writeFileSync(file, profile);
  const selected = importProfile(file);
  assert.equal(selected.name, 'Germany');
  assert.equal(selected.needsPassword, true);
  assert.equal(selected.server, 'de.example');
  assert.doesNotMatch(JSON.stringify(selected), /CERTIFICATE/);
  const input = { ...routes, profile: selected, username: 'test-user', password: 'test-password' };
  assert.throws(() => prepareOpenVPN({ ...input, password: '' }), /password/);
  assert.equal(prepareOpenVPN(input).openvpn.username, 'test-user');
  assert.equal(prepareOpenVPN(input).openvpn.server, 'de.example');
  fs.writeFileSync(file, profile.replace('de.example', 'other.example'));
  assert.throws(() => prepareOpenVPN(input), /changed/);
  assert.throws(() => importProfile(dir), /ovpn/);
});

test('a build without macOS native DNS support cannot activate split tunneling', () => {
  const { supportedMihomo } = require('../routing');
  assert.equal(supportedMihomo('Mihomo Meta v1.19.35 darwin arm64 with go1.26.12'), true);
  assert.equal(supportedMihomo('Mihomo Meta v1.20.0 darwin amd64'), true);
  assert.equal(supportedMihomo('Mihomo Meta v1.19.9 darwin arm64'), false);
  assert.equal(supportedMihomo('unknown'), false);
});

test('per-profile coverage works independently of connection order and survives either disconnect', () => {
  const office = { target: 'VPN1', network, routing: { mode: 'selected', addresses: '*.corp.example\n10.0.0.0/8' } };
  const home = { target: 'VPN2', proxy: { type: 'socks5', server: '127.0.0.1', port: 1234 } };
  const rules = (...tunnels) => tunnelConfig(tunnels, 'en1').rules;
  assert.deepEqual(rules(office, home), [
    'IP-CIDR6,::/0,REJECT,no-resolve', 'DOMAIN-SUFFIX,corp.example,VPN1', 'IP-CIDR,10.0.0.0/8,VPN1', 'MATCH,VPN2'
  ]);
  assert.deepEqual(rules(home, office), rules(office, home));
  assert.equal(rules(office).at(-1), 'MATCH,BYPASS');
  assert.equal(rules(home).at(-1), 'MATCH,VPN2');
  const limited = { ...home, routing: { mode: 'selected', addresses: 'git.corp.example 10.1.0.0/16' } };
  assert.deepEqual(rules(office, limited).slice(1), [
    'DOMAIN,git.corp.example,VPN2', 'DOMAIN-SUFFIX,corp.example,VPN1',
    'IP-CIDR,10.1.0.0/16,VPN2', 'IP-CIDR,10.0.0.0/8,VPN1', 'MATCH,BYPASS'
  ]);
  assert.throws(() => rules(home, { ...office, routing: undefined }), /full tunnel/i);
  for (const addresses of ['', ' ', 'bad,rule', '10.0.0.0/8', '10.42.0.1/8', '*.CORP.example', '0.0.0.0/0']) {
    assert.throws(() => rules(office, { ...home, routing: { mode: 'selected', addresses } }));
  }
});
