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

function parseRules(routes) {
  const rules = [];
  const seen = new Set();
  for (const [list, target] of [[routes.cisco, 'CISCO'], [routes.direct, 'BYPASS']]) {
    if (typeof list !== 'string' || list.length > 32768) throw new Error('Invalid or oversized rule list.');
    for (const value of list.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
      const [ip] = value.split('/');
      if (isIPv4(ip)) {
        if (target !== 'CISCO' || !/^[\d.]+(?:\/(?:[1-9]|[12]\d|3[0-2]))?$/.test(value)) {
          throw new Error('Invalid IPv4 rule. Use an address or a Cisco subnet with prefix 1–32.');
        }
        rules.push(['IP-CIDR', value.includes('/') ? value : ip + '/32', target]);
      } else {
        const suffix = value.startsWith('*.');
        const domain = suffix ? value.slice(2) : value;
        if (!validDomain(domain)) throw new Error('Invalid domain rule. Use example.org or *.example.org.');
        if (seen.has(value)) {
          throw new Error('Duplicate domain rule. Remove repeated names from the two lists.');
        }
        seen.add(value);
        rules.push([suffix ? 'DOMAIN-SUFFIX' : 'DOMAIN', domain, target]);
      }
    }
  }
  // A named exception takes precedence over its parent domain and over resolved IPs.
  const priority = { DOMAIN: 0, 'DOMAIN-SUFFIX': 1, 'IP-CIDR': 2 };
  return rules.sort(([typeA, a], [typeB, b]) => priority[typeA] - priority[typeB] ||
    (typeA === 'DOMAIN-SUFFIX' ? b.split('.').length - a.split('.').length : 0));
}

function buildConfig(routes, openvpn, network) {
  const { tun, uplink, gateway, dns } = network || {};
  if (network && (!/^utun\d+$/.test(tun) || !/^en\d+$/.test(uplink) || !isIPv4(gateway))) {
    throw new Error('Split tunneling requires a Cisco IPv4 gateway and a Wi-Fi or Ethernet interface.');
  }
  const rules = network ? parseRules(routes) : [];
  const policy = Object.create(null);
  const bypass = [network ? 'udp://1.1.1.1#BYPASS' : 'udp://1.1.1.1#DIRECT'];
  for (const [type, domain, target] of rules) {
    if (type === 'IP-CIDR') continue;
    if (target === 'CISCO' && (!dns.length || !dns.every(isIPv4))) {
      throw new Error('Cisco domain rules need IPv4 DNS servers from the gateway.');
    }
    policy[type === 'DOMAIN' ? domain : '+.' + domain] = target === 'CISCO'
      ? dns.map(ip => 'udp://' + ip + '#CISCO') : bypass;
  }
  return {
    mode: 'rule',
    'log-level': 'debug',
    'interface-name': uplink,
    ipv6: true,
    tun: {
      enable: true, stack: 'system', 'auto-route': true, 'auto-detect-interface': !network,
      'route-exclude-address': network ? [gateway + '/32'] : [],
      'dns-mode': 'native', 'dns-hijack': ['any:53', 'tcp://any:53']
    },
    dns: {
      enable: true, ipv6: false, 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16',
      'proxy-server-nameserver': bypass,
      'nameserver-policy': policy,
      nameserver: ['udp://1.1.1.1#OPENVPN', 'udp://9.9.9.9#OPENVPN']
    },
    proxies: [
      ...(network ? [
        { name: 'CISCO', type: 'direct', 'interface-name': tun },
        { name: 'BYPASS', type: 'direct', 'interface-name': uplink }
      ] : []),
      { ...openvpn, name: 'OPENVPN', type: 'openvpn', 'interface-name': openvpn.server === '127.0.0.1' ? 'lo0' : uplink,
        'ip-version': 'ipv4', udp: true }
    ],
    // Mihomo connects OpenVPN lazily. Exercise the actual exit before reporting Connected.
    'proxy-groups': [{
      name: 'Health', type: 'url-test', proxies: ['OPENVPN'], lazy: false,
      url: 'https://1.1.1.1/cdn-cgi/trace', interval: 30, timeout: 20000
    }],
    rules: ['IP-CIDR6,::/0,REJECT,no-resolve', ...rules.map(rule => rule.join(',')), 'MATCH,OPENVPN']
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

function prepareRouting(input) {
  const routes = { cisco: input.cisco, direct: input.direct };
  parseRules(routes);
  return { routes, ...prepareOpenVPN(input) };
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
  printf '\\nOCGUI_NETWORK %s %s %s %s\\n' "$TUNDEV" "$uplink" "$VPNGATEWAY" "$INTERNAL_IP4_DNS" >&2
`;

// fd 3 is the GUI's control pipe. EOF on app exit must stop both children.
// Keep the profile, keys and passwords off disk and out of the command line.
const routingWatcher = `
  dir= mi= stopper=
  cleanup() {
    if [ -n "$stopper" ]; then kill "$stopper" 2>/dev/null; fi
    if [ -n "$mi" ]; then kill -TERM "$mi" 2>/dev/null; wait "$mi" 2>/dev/null; fi
    if [ -n "$dir" ]; then /bin/rm -rf "$dir"; fi
  }
  trap cleanup EXIT
  trap 'exit 0' TERM INT HUP
  if IFS= read -r config <&3; then
    umask 077
    dir=$(/usr/bin/mktemp -d /tmp/ocgui.XXXXXXXX) || { if [ -n "$vpn" ]; then kill -TERM "$vpn"; fi; exit 1; }
    printf '%s\\n' "$config" | "$router" -d "$dir" -f - 3<&- &
    mi=$!
    unset config
    (
      IFS= read -r stop <&3
      kill -TERM "$mi" 2>/dev/null || exit 0
      /bin/sleep 5 >/dev/null 2>&1 &
      wait $!
      kill -KILL "$mi" 2>/dev/null
    ) &
    stopper=$!
    wait "$mi"
    mi=
  fi
`;

module.exports = { buildConfig, parseOpenVPN, importProfile, prepareOpenVPN, prepareRouting, supportedMihomo, networkScript, routingWatcher };
