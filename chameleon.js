const cp = require('node:child_process');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');

function chameleonService({ server, port }) {
  // Read only the server catalog. Authentication material comes from the checked .ovpn.
  let entries;
  try {
    const prefs = path.join(os.homedir(), 'Library/Preferences/hidemyname.vpn.plist');
    entries = JSON.parse(cp.execFileSync('/usr/bin/plutil', ['-extract', 'savedServers_v2', 'raw', '-o', '-', prefs],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2500 }));
    if (!Array.isArray(entries)) throw new Error();
  } catch {
    throw new Error('Open hidemy.name on this Mac to refresh its local server list, then close it and try again.');
  }
  const matches = entries.map(entry => entry?.services?.ovpn_tun_udp)
    .filter(service => service?.ip === server && Number(service.port) === port);
  const obf = matches.length === 1 && matches[0].obf;
  if (!/^\d{1,5}$/.test(obf?.port) || +obf.port < 1 || +obf.port > 65535 || +obf.port === port ||
      typeof obf.key !== 'string' || !/^[\da-f]{128}$/i.test(obf.key)) {
    throw new Error('No matching Chameleon endpoint. Refresh the hidemy.name server list or import a current UDP profile.');
  }
  return { port: Number(obf.port), key: Buffer.from(obf.key, 'hex') };
}

async function withChameleon(attempt, routing, start) {
  const { port, key, helper } = routing.chameleon;
  const relay = cp.spawn(helper, [routing.openvpn.server, String(port), routing.uplink], { stdio: ['pipe', 'pipe', 'ignore'] });
  relay.stdin.on('error', () => {});
  relay.stdin.write(key, () => key.fill(0));
  const stop = () => relay.kill();
  const timer = setTimeout(stop, 5000);
  attempt.signal.addEventListener('abort', stop, { once: true });
  let exited = false;
  const closed = new Promise(resolve => {
    relay.once('error', () => resolve(null));
    relay.once('exit', () => {
      exited = true;
      attempt.stopTunnel?.();
      resolve(null);
    });
  });
  try {
    const ready = await Promise.race([once(relay.stdout, 'data'), closed]);
    clearTimeout(timer);
    if (attempt.signal.aborted) return;
    const localPort = Number(ready?.[0].toString().trim());
    if (exited || !Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      throw new Error('Could not start the Chameleon helper. Check the network interface and app installation.');
    }
    routing.onProgress?.(`Chameleon ready on ${routing.uplink}. Starting OpenVPN UDP.`);
    routing.openvpn.server = '127.0.0.1';
    routing.openvpn.port = localPort;
    await start();
  } catch (error) {
    if (attempt.signal.aborted) return;
    if (exited) throw new Error('Chameleon stopped. Check the selected server and network interface.');
    throw error;
  } finally {
    clearTimeout(timer);
    attempt.signal.removeEventListener('abort', stop);
    relay.stdin.end();
    await closed;
  }
}

module.exports = { chameleonService, withChameleon };
