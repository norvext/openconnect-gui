const { isIPv4 } = require('node:net');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chameleonService } = require('./chameleon');

function supportedMihomo(version) {
  const match = /^Mihomo Meta v(\d+)\.(\d+)\.(\d+) darwin /i.exec(version);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major > 1 || (major === 1 && (minor > 19 || (minor === 19 && patch >= 35)));
}

function validDomain(name) {
  return name.length <= 253 && !/^[\d.]+$/.test(name) &&
    name.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

function parseRules(tunnels) {
  const rules = [];
  const seen = new Set();
  let fallback = 'BYPASS';
  for (const { routing, target } of tunnels) {
    if (!routing || routing.mode === 'full') {
      if (fallback !== 'BYPASS') throw new Error('Only one full tunnel can be active. Choose specific addresses for one profile.');
      fallback = target;
      continue;
    }
    if (routing.mode !== 'selected' || typeof routing.addresses !== 'string' || !routing.addresses.trim()) {
      throw new Error('Enter at least one address for the tunnel.');
    }
    for (const [list, destination] of [[routing.addresses, target], [routing.direct ?? '', 'BYPASS']]) {
      if (typeof list !== 'string' || list.length > 32768) throw new Error('Invalid or oversized rule list.');
      for (const value of list.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
        const [ip, prefix = '32'] = value.split('/');
        let type, address;
        if (isIPv4(ip)) {
          if (!/^[\d.]+(?:\/(?:[1-9]|[12]\d|3[0-2]))?$/.test(value)) {
            throw new Error('Invalid IPv4 rule. Use an address or a subnet with prefix 1–32.');
          }
          const bits = ip.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0);
          const base = bits & (-1 << (32 - Number(prefix)));
          address = [24, 16, 8, 0].map(shift => (base >>> shift) & 255).join('.') + '/' + prefix;
          type = 'IP-CIDR';
        } else {
          const suffix = value.startsWith('*.');
          address = suffix ? value.slice(2) : value;
          if (!validDomain(address)) throw new Error('Invalid domain rule. Use example.org or *.example.org.');
          type = suffix ? 'DOMAIN-SUFFIX' : 'DOMAIN';
        }
        const key = type + ',' + address;
        if (seen.has(key)) throw new Error('Duplicate routing rule. Remove repeated addresses from the profiles.');
        seen.add(key);
        rules.push([type, address, destination]);
      }
    }
  }
  const priority = { DOMAIN: 0, 'DOMAIN-SUFFIX': 1, 'IP-CIDR': 2 };
  rules.sort(([typeA, a], [typeB, b]) => priority[typeA] - priority[typeB] ||
    (typeA === 'IP-CIDR' ? Number(b.split('/')[1]) - Number(a.split('/')[1]) : b.split('.').length - a.split('.').length));
  return { rules, fallback };
}

function tunnelConfig(tunnels, uplink) {
  const { rules, fallback } = parseRules(tunnels);
  const proxies = [{ name: 'BYPASS', type: 'direct', 'interface-name': uplink }];
  const excluded = [];
  const resolvers = { BYPASS: ['udp://1.1.1.1#BYPASS'] };
  for (const { target, network, proxy } of tunnels) {
    if (network) {
      const { tun, gateway, dns } = network;
      if (!/^utun\d+$/.test(tun) || !/^en\d+$/.test(uplink) || !isIPv4(gateway)) {
        throw new Error('Routing requires an IPv4 gateway and a Wi-Fi or Ethernet interface.');
      }
      if (dns.length && !dns.every(isIPv4)) throw new Error('Invalid VPN DNS servers.');
      if (!dns.length && rules.some(([type, , to]) => type !== 'IP-CIDR' && to === target)) {
        throw new Error('Domain rules need IPv4 DNS servers from the VPN gateway.');
      }
      excluded.push(gateway + '/32');
      proxies.push({ name: target, type: 'direct', 'interface-name': tun });
      if (dns.length) resolvers[target] = dns.map(ip => 'udp://' + ip + '#' + target);
    } else {
      if (!proxy) throw new Error('VPN interface is unavailable.');
      proxies.push({ ...proxy, name: target, 'interface-name': 'lo0' });
    }
    resolvers[target] ??= ['udp://1.1.1.1#' + target, 'udp://9.9.9.9#' + target];
  }
  const policy = Object.create(null);
  for (const [type, domain, target] of rules) {
    if (type !== 'IP-CIDR') policy[type === 'DOMAIN' ? domain : '+.' + domain] = resolvers[target];
  }
  return {
    mode: 'rule', 'log-level': 'info', 'interface-name': uplink, ipv6: true,
    tun: {
      enable: true, stack: 'system', 'auto-route': true, 'auto-detect-interface': !uplink,
      'route-exclude-address': [...new Set(excluded)],
      'dns-mode': 'native', 'dns-hijack': ['any:53', 'tcp://any:53']
    },
    dns: {
      enable: true, ipv6: false, 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16',
      'proxy-server-nameserver': resolvers.BYPASS,
      'nameserver-policy': policy, nameserver: resolvers[fallback]
    },
    proxies,
    rules: ['IP-CIDR6,::/0,REJECT,no-resolve', ...rules.map(rule => rule.join(',')), 'MATCH,' + fallback]
  };
}

// Translate data only. Never pass an imported file or its commands to a privileged process.
function parseOpenVPN(text) {
  const options = { proto: 'udp', port: 1194, needsPassword: false };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/(?:^|\s)[#;].*$/, '').trim();
    if (!line) continue;
    const block = /^<(ca|cert|key|tls-auth|tls-crypt|tls-crypt-v2)>$/.exec(line)?.[1];
    if (block) {
      const start = ++i;
      while (i < lines.length && lines[i].trim() !== '</' + block + '>') i++;
      if (i === lines.length || options[block]) throw new Error('Invalid inline OpenVPN block.');
      options[block] = lines.slice(start, i).join('\n').trim();
      continue;
    }
    const [key, value, port, proto, extra] = line.split(/\s+/);
    const unsupported = new Error('Unsupported OpenVPN setting on line ' + (i + 1) + '. Use a profile with embedded keys.');
    if (!value && !['client', 'tls-client', 'auth-user-pass', 'nobind', 'persist-key', 'persist-tun',
      'auth-nocache', 'remote-random', 'pull', 'fast-io', 'mute-replay-warnings', 'explicit-exit-notify'].includes(key)) {
      throw unsupported;
    }
    switch (key) {
      case 'remote':
        if (options.server || extra || !value || !(isIPv4(value) || validDomain(value))) {
          throw new Error('Choose an OpenVPN profile with one remote server.');
        }
        options.server = value;
        if (port) options.port = Number(port);
        if (proto) options.proto = proto;
        break;
      case 'proto': options.proto = value; break;
      case 'port': case 'rport': options.port = Number(value); break;
      case 'auth-user-pass':
        if (value) throw unsupported;
        options.needsPassword = true;
        break;
      case 'comp-lzo':
        if (value !== 'no') throw unsupported;
        options[key] = value;
        break;
      case 'ping': case 'ping-restart': case 'tun-mtu':
        if (!/^\d{1,5}$/.test(value)) throw unsupported;
        options[key === 'tun-mtu' ? 'mtu' : key] = Number(value);
        break;
      case 'data-ciphers': case 'ncp-ciphers': options['data-ciphers'] = value.split(':'); break;
      case 'cipher': case 'auth': case 'key-direction': case 'data-ciphers-fallback':
        if (port || value === 'none') throw unsupported;
        options[key] = value;
        break;
      case 'dev': case 'remote-cert-tls':
        if (value !== (key === 'dev' ? 'tun' : 'server')) throw new Error('Expected dev tun and server authentication.');
        break;
      case 'tls-version-min':
        if (value !== '1.2' || port) throw unsupported;
        break;
      case 'client': case 'tls-client': case 'nobind': case 'resolv-retry': case 'auth-nocache':
      case 'pull': case 'mute': case 'mute-replay-warnings': case 'remote-random': case 'fast-io':
      case 'route': case 'route-delay': case 'dhcp-option': case 'explicit-exit-notify':
      case 'sndbuf': case 'rcvbuf': case 'mssfix': case 'reneg-sec': case 'connect-retry':
      case 'persist-tun': case 'persist-key': case 'verb': case 'redirect-gateway':
        break;
      default: throw unsupported;
    }
  }
  if (!options.server || !Number.isInteger(options.port) || options.port < 1 || options.port > 65535 ||
      !/^(tcp4?(-client)?|udp4?)$/.test(options.proto)) throw new Error('Invalid OpenVPN server, port or protocol.');
  options.proto = options.proto.startsWith('tcp') ? 'tcp' : 'udp';
  // Mihomo otherwise advertises only the legacy cipher instead of the OpenVPN 2.6 defaults.
  options['data-ciphers'] ??= ['AES-256-GCM', 'AES-128-GCM', 'CHACHA20-POLY1305'];
  // Leave room for UDP encapsulation even when the uplink is itself a tunnel.
  if (options.proto === 'udp') options.mtu ??= 1300;
  if (!options.ca || Boolean(options.cert) !== Boolean(options.key) || (!options.cert && !options.needsPassword)) {
    throw new Error('Expected inline <ca> with <cert> and <key> or auth-user-pass.');
  }
  return options;
}

function readProfile(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.ovpn') {
    throw new Error('Select an .ovpn file.');
  }
  let text;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error();
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error('Cannot read the .ovpn file. Select a regular file up to 256 KB.');
  }
  const hash = createHash('sha256').update(text).digest('hex');
  return { hash, options: parseOpenVPN(text) };
}

function importProfile(file) {
  const { hash, options } = readProfile(file);
  return { file, hash, name: path.parse(file).name, server: options.server, needsPassword: options.needsPassword };
}

function prepareOpenVPN({ profile, username, password }) {
  const { hash, options } = readProfile(profile?.file);
  if (hash !== profile.hash) throw new Error('The OpenVPN file has changed. Import it again.');
  const { needsPassword, ...openvpn } = options;
  if (profile.chameleon) {
    if (profile.chameleon !== true || openvpn.proto !== 'udp' || !isIPv4(openvpn.server) || needsPassword ||
        !openvpn.cert || !openvpn.key || openvpn['tls-auth'] || openvpn['tls-crypt']) {
      throw new Error('Chameleon requires a hidemy.name UDP profile with an IPv4 server and embedded certificates.');
    }
    // The provider's maskUDP listener uses a separate port and OpenVPN control channel format.
    delete openvpn['tls-crypt-v2'];
    return { openvpn, chameleon: chameleonService(openvpn) };
  }
  if (needsPassword) {
    if (![username, password].every(s => typeof s === 'string' && s && s.length <= 4096 && !/[\r\n\0]/.test(s))) {
      throw new Error('Enter the OpenVPN username and password.');
    }
    Object.assign(openvpn, { username, password });
  }
  return { openvpn };
}

function workerConfig(openvpn, proxy, uplink) {
  return {
    mode: 'rule', 'log-level': 'debug',
    'socks-port': proxy.port, 'bind-address': '127.0.0.1', 'allow-lan': false,
    authentication: [proxy.username + ':' + proxy.password],
    'interface-name': uplink,
    dns: { enable: true, ipv6: false, nameserver: ['udp://1.1.1.1#OPENVPN', 'udp://9.9.9.9#OPENVPN'], 'proxy-server-nameserver': ['1.1.1.1'] },
    proxies: [{ ...openvpn, name: 'OPENVPN', type: 'openvpn', 'ip-version': 'ipv4', udp: true,
      'interface-name': openvpn.server === '127.0.0.1' ? 'lo0' : uplink }],
    'proxy-groups': [{
      name: 'Health', type: 'url-test', proxies: ['OPENVPN'], lazy: false,
      url: 'https://1.1.1.1/cdn-cgi/trace', interval: 30, timeout: 20000
    }],
    rules: ['MATCH,OPENVPN']
  };
}

// This replaces vpnc-script for split sessions. The scoped route belongs to
// this utun and vanishes with it. Only Mihomo installs global routes and DNS.
const networkScript = `
  [ "$reason" = connect ] || exit 0
  fail() { echo OCGUI_NETWORK_FAILED >&2; exit 1; }
  case "$TUNDEV" in utun[0-9]*) ;; *) fail ;; esac
  case "$INTERNAL_IP4_ADDRESS" in ''|*[!0-9.]*) fail ;; esac
  mtu=\${INTERNAL_IP4_MTU:-1400}
  case "$mtu" in *[!0-9]*) fail ;; esac
  uplink=$(/sbin/route -n get default | /usr/bin/awk '/interface:/ {print $2; exit}')
  [ -n "$uplink" ] || fail
  /sbin/ifconfig "$TUNDEV" inet "$INTERNAL_IP4_ADDRESS" "$INTERNAL_IP4_ADDRESS" netmask 255.255.255.255 mtu "$mtu" up || fail
  /sbin/route -n add -inet -ifscope "$TUNDEV" default -interface "$TUNDEV" >/dev/null || fail
  printf '\\nOCGUI_NETWORK %s %s %s %s %s\\n' "$TUNDEV" "$uplink" "$VPNGATEWAY" "$INTERNAL_IP4_ADDRESS" "$INTERNAL_IP4_DNS" >&2
`;

// The controller is reachable only inside sudo's private directory. Never put
// profiles, credentials or control requests in shell arguments or files.
const routerScript = `
  umask 077
  dir=$(/usr/bin/mktemp -d /tmp/ocgui.XXXXXXXX) || exit 1
  cleanup() {
    if [ -n "$reader" ]; then kill "$reader" 2>/dev/null; fi
    if [ -n "$mi" ]; then kill -TERM "$mi" 2>/dev/null; wait "$mi" 2>/dev/null; fi
    /bin/rm -rf "$dir"
  }
  trap cleanup EXIT
  trap 'exit 0' TERM INT HUP
  printf '%s\\n' "$1" >&2
  IFS= read -r config || exit 1
  exec 3<&0
  printf '%s\\n' "$config" | "$2" -d "$dir" -ext-ctl-unix "$dir/control" -f - 3<&- &
  mi=$!
  unset config
  (
    while IFS= read -r body <&3; do
      if printf '%s' "$body" | /usr/bin/curl -q -fs --max-time 10 --noproxy '*' --unix-socket "$dir/control" \\
        -X PUT -H 'Content-Type: application/json' --data-binary @- -o /dev/null http://localhost/configs; then
        echo OCGUI_APPLIED
      else
        echo OCGUI_REJECTED
      fi
    done
    kill -TERM "$mi" 2>/dev/null || exit 0
    /bin/sleep 5 >/dev/null 2>&1 &
    wait $!
    kill -KILL "$mi" 2>/dev/null
  ) &
  reader=$!
  wait "$mi"
  mi=
`;

module.exports = { parseRules, tunnelConfig, workerConfig, parseOpenVPN, importProfile, prepareOpenVPN,
  supportedMihomo, networkScript, routerScript };
