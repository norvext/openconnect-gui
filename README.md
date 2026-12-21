# OpenConnect VPN GUI

A macOS desktop app for connecting to VPNs with [OpenConnect](https://www.infradead.org/openconnect/) or [Mihomo](https://github.com/MetaCubeX/mihomo). It includes a profile gallery, live logs, route diagnostics and a process list. Built with Electron, React and shadcn/ui.

## Screenshots

### Startup
![Startup checks](screenshots/startup.png)

### Connection
![VPN profile gallery](screenshots/profiles.png)
Each tile shows the server, protocol and available actions. The active profile also appears in the header.

### Process monitor
![Process Monitor](screenshots/openconnect-vpn-2.png)
Running OpenConnect processes, with a Kill button that asks for your sudo password.

## What it does

- Connects with a username and password over seven protocols: AnyConnect (Cisco), Juniper Network Connect, GlobalProtect (Palo Alto), Pulse Connect Secure, F5 Big-IP, Fortinet and Array Networks.
- Supports manually entered 2FA codes for Cisco AnyConnect.
- Connects to OpenVPN through Mihomo. Each profile can carry all traffic or only selected addresses.
- Manages saved connection profiles in a searchable gallery.
- Shows your public IP before and after connecting (looked up from ipify.org).
- Shows connection events and streams OpenConnect output for password-only connections. The Connection tab shows the last 10 log entries.
- Flags network routes left over from a previous network, a common cause of failed connections after switching networks, and deletes them.
- Lists OpenConnect processes, including ones started from a terminal or another tool, and kills them.
- Checks for OpenConnect and `expect` at startup, and warns if your account is not an administrator.
- Puts an icon in the menu bar. Its menu shows the connection status and has Show Window and Quit.

## Install

1. Download the `.dmg` from [Releases](https://github.com/jadedm/openconnect-gui/releases). The published build is for Apple Silicon; on an Intel Mac, build it yourself ([CONTRIBUTING.md](CONTRIBUTING.md#build-the-dmg)).
2. Open it and drag "OpenConnect VPN" into Applications.
3. For AnyConnect and other OpenConnect protocols, install OpenConnect if needed.

   ```bash
   brew install openconnect
   ```

For OpenVPN, address rules or Split Connect, install Mihomo 1.19.35 or later with `brew install mihomo`. Leave its background service off. OpenConnect uses `expect`, which ships with macOS. Both clients require administrator privileges to set up a tunnel.

### First launch

The published build is not code-signed, so macOS reports "OpenConnect VPN is damaged" and refuses to open it. Clear the quarantine flag once:

```bash
xattr -cr "/Applications/OpenConnect VPN.app"
```

Later launches work normally. The right-click Open workaround does not help with this message.

## Usage

Use the sidebar to switch between Connection, Routing, Logs, Diagnostics and Processes. In a narrow window, hover over an icon to see its name.

### Connect

1. Open **Connection** → **New profile** and enter the following settings.
   - Server URL, for example `https://vpn.example.com:443`
   - Username and password
   - Protocol (defaults to AnyConnect)
   - Authentication for AnyConnect. Select `2FA` if your gateway requires a manually entered code.
   - Group or authgroup under **Advanced settings**, if your server uses one
   - Server certificate under **Advanced settings**, if you need to pin the gateway, for example `pin-sha256:...`.
2. Click **Connect** or press Enter in the password field. With `2FA`, enter your code in the first dialog and follow any verification instructions from the gateway. The app asks for your macOS password when it is ready to start the tunnel with `sudo`.
3. The status changes from Disconnected to Connecting to Connected. The public IP in the header updates automatically. Click the refresh icon to check it again.

### Reuse the administrator password

Check **Remember for this session** in the macOS password window to switch servers or add a second tunnel without retyping your Mac password. This is optional and off by default. The app keeps an encrypted copy in memory for VPN connections only. Use **Forget administrator password** in the menu bar icon to clear it while staying connected.

Locking your Mac, switching users, sleep or quitting clears the copy. A failed connection attempt after requesting administrator access also clears it. Closing the main window leaves the app running in the menu bar. VPN sign-in, 2FA, deleting routes and stopping processes manually still use their usual prompts.

### Profiles

Choose **New profile**, enter a name and settings, then click **Save profile**. Use **Connect** for a one-time connection without saving. Search by name, server or protocol. Click the pencil to edit or rename a profile. The trash button in the editor removes the profile after confirmation.

Click **Connect** on a tile to start a session. **Switch** asks for confirmation and waits for the current session to end before connecting to another profile. Disconnect before editing the active profile.

OpenConnect profiles are stored in plaintext, password included. To keep the password out of the file, leave the password field empty before saving and type it in each time you connect.

### OpenVPN through Mihomo

1. Choose **New profile** → **Protocol** → **OpenVPN** → **Import .ovpn**. Use a trusted file with one remote server and embedded keys. The file requirements below apply to both OpenVPN modes.
2. Check the profile name and server, then click **Save profile**. Keep the file in place. If it changes, use **Replace .ovpn** to import it again.
3. Click **Connect** on the tile. Enter OpenVPN credentials if requested and approve the macOS administrator prompt. The app stores the file reference and checksum. It does not copy private keys or save the OpenVPN password.

Mihomo routes captured IPv4 traffic through the selected server and rejects captured IPv6. The app waits for the TUN adapter and an HTTPS check through OpenVPN before showing **Connected**. There is no system kill switch. Ordinary routing can resume when Mihomo stops.

If another VPN already routes traffic to the OpenVPN server through a macOS `utun` interface, the app binds the OpenVPN connection to that interface before creating its own tunnel. For server names it checks the default route. Keep the outer VPN connected and reconnect OpenVPN if the outer interface changes.

#### hidemy.name Chameleon

To use Chameleon, import a hidemy.name OpenVPN UDP profile with a single IPv4 endpoint and embedded certificates. Select **hidemy.name Chameleon** in the profile editor, then save the profile. The choice applies to that file. Replacing the file resets the option.

The hidemy.name app can stay closed. OpenConnect VPN reads the local server catalog saved by hidemy.name for macOS 2.2.6. The original server address and port must match exactly one catalog entry. If the entry is missing, refresh the catalog in hidemy.name or import an updated profile. The app will not retry using ordinary UDP.

Chameleon uses the provider's separate `maskUDP` port in place of the regular `tls-crypt-v2` transport. A local helper runs without administrator privileges. Mihomo still authenticates the VPN server and uses the certificates from the selected file. Only the Chameleon selection is added to the profile. The transport key stays out of the renderer, logs and command line.

### Split tunneling with Mihomo

Each profile starts in **Full tunnel** mode. To limit a profile, choose it in **Routing**, select **Specific addresses** and click **Save routing**. The same choices are available in the profile editor.

1. Enter one domain, IPv4 address or subnet per line. For example, use `*.corp.example`, `10.20.0.0/16` and `10.8.1.4`. A wildcard covers the domain itself and its subdomains. Exact names take precedence, then the most specific suffix, then the longest IPv4 prefix.
2. In **Connection**, click **Connect** on either profile and **Split Connect** on the other. Only one profile can handle all remaining traffic. If both use Full tunnel, enter addresses for the second profile. Use **Save profile** to keep those changes or **Split Connect** to use them once.
3. Check each profile’s protocol, assigned VPN IP and status at the top of **Connection**. The public IP in the header is the address seen by ipify for that request.
4. Click **Disconnect** on one tunnel to keep the other running, or **Disconnect all** to stop both. A profile limited to specific addresses stays limited when used alone. Without a full tunnel, unmatched traffic goes directly over the uplink.

Previously embedded OpenVPN files appear as separate profiles. The old AnyConnect list becomes that profile’s address list, including its direct exceptions. Connect each profile separately. The app writes the converted profiles on the next explicit profile save.

Mihomo 1.19.35 or newer manages a shared TUN and DNS. Each OpenVPN profile runs in its own unprivileged Mihomo process with an authenticated loopback proxy. OpenConnect uses a scoped interface when Mihomo is available. Without Mihomo, standalone OpenConnect uses its normal network script. AnyConnect with specific addresses uses the native authentication helper for password and 2FA sign-in.

Use a single `remote`, `dev tun`, TCP or UDP, inline `<ca>`, and either inline `<cert>` and `<key>` or `auth-user-pass`. The importer accepts a subset of OpenVPN settings, including embedded TLS keys. It rejects external key files, scripts, plugins and unsupported verification options. Provider routes and DNS settings do not override the rules.

Use system DNS for domain rules. Private DNS can bypass name matching. Routed OpenConnect sessions require an IPv4 gateway and Wi-Fi or Ethernet. OpenConnect domain rules also require IPv4 DNS from the gateway. The app checks each OpenVPN exit via HTTPS at startup and every 30 seconds.

Mihomo rejects captured IPv6 connections. Local routes and apps that bind their own interfaces can bypass TUN. Reconnect after changing uplinks. **There is no system kill switch.** If a tunnel exits, its rules are removed. If the shared router stops, both tunnels stop and macOS can resume ordinary routing.

Run `npm run test:routing` for synthetic profiles and simulated process lifecycles. Set `MIHOMO_TEST_BIN` to an absolute binary path to also validate the generated configuration and test routing through three loopback proxies. After `node native/build.js`, this also tests Chameleon over loopback. The tests use no system TUN, DNS changes, VPN credentials or administrator privileges.

### Diagnostics

Opening the Diagnostics tab lists network interfaces (`ifconfig`), reads the routing table (`netstat -rn`), and, if the Connection form has a server URL, tests whether that server is reachable (`nc -zv`).

A route is marked in red with a Delete button when its gateway is a private address (`10.x`, `172.16.x` to `172.31.x`, `192.168.x`) whose first three numbers match none of your interface addresses. That usually means it is left over from another network, for example a phone hotspot. The check assumes every network is a `/24`, so it can flag a valid route on a larger network, and it never flags public gateways ([#11](https://github.com/jadedm/openconnect-gui/issues/11)).

Delete asks for your sudo password and runs `sudo route delete <destination>`. It only accepts `default` or a full four-part address such as `172.20.10.0/28`; routes that `netstat` prints in short form, like `10/8`, fail with "Invalid destination format" and have to be removed from a terminal.

### Processes

Each time you open the Processes tab it lists running processes whose command line matches `sudo ... openconnect`, `/usr/...openconnect` or `/opt/...openconnect`. One connection from this app shows as several rows (sudo, openconnect and the connection script), and the badge on the tab counts all of them ([#13](https://github.com/jadedm/openconnect-gui/issues/13)). Kill asks for your sudo password and sends `SIGKILL`, which drops that VPN connection immediately.

The process list and confirmation dialog omit command arguments in this build. In the previously published app this tab can show your sudo password, VPN username and VPN password while you are connected. Do not open it while sharing your screen until [#4](https://github.com/jadedm/openconnect-gui/issues/4) is fixed.

### Logs

The Logs tab shows all OpenConnect output as it arrives. Lines from the connection script start with `[EXPECT]`, errors with `[ERROR]` and debug detail with `[DEBUG]`. It keeps the last 500 entries (an entry can span several lines). Copy puts them on the clipboard; Clear removes them and leaves a single "Logs cleared" line.

## Troubleshooting

**Startup check fails.** Install OpenConnect with `brew install openconnect`. `expect` should be at `/usr/bin/expect`. After installing a missing dependency, select **Check again**. The app opens automatically once the checks pass. If your account lacks administrator privileges, review the warning and select **Continue** to open the app.

After a Vite build, run `npm run test:splash` to check startup errors, warnings and retries in a hidden Electron window.

**"Connection failed. This may be due to incorrect sudo password or network issues."** The app shows this message whenever the connection exits with code 1, and "Connection closed with exit code N" for other codes, whatever the cause ([#9](https://github.com/jadedm/openconnect-gui/issues/9)). The Logs tab has the real cause on an `[EXPECT ERROR]` line:

- `OpenConnect process ended unexpectedly` straight after the sudo prompt: usually a wrong sudo password ([#9](https://github.com/jadedm/openconnect-gui/issues/9) makes this say so). Enter your macOS login password, not the VPN password.
- `VPN authentication failed`: check the VPN username and password, the server URL, and the certificate pin if you set one.
- `Network connection failed before authentication` or `Timeout waiting for ...`: the server did not answer. Check the URL and try Diagnostics.

**"Failed to connect" or "Can't assign requested address".** Usually a stale route. Open Diagnostics and delete the routes marked in red. A typical one is a route to `172.20.10.1` left over from a phone hotspot.

**Connected but no internet.** The tunnel is up but route setup failed. Look for `vpnc-script` errors in the logs and check routes in Diagnostics. As a last resort you can add a default route by hand: `sudo route add -net 0.0.0.0/0 <gateway>`.

**Stray OpenConnect processes.** Kill them from the Processes tab, from Activity Monitor, or from a terminal:

```bash
pgrep -lf openconnect
sudo kill -9 <PID>
sudo pkill -9 openconnect   # all of them
```

**Connect fails at once in the installed app with an `expect` error about a missing file.** The connection script should be at `/Applications/OpenConnect VPN.app/Contents/Resources/vpn-connect.exp`. If it is missing, the package is broken; rebuild or download again.

## Security and your data

Saved profiles, passwords included, are plaintext in `profiles.json` in the app's folder under `~/Library/Application Support/`. Leave the password empty before saving to keep it out of the file. The app asks for your macOS password when it needs administrator privileges and never writes it to disk. The app looks up your public IP address from api.ipify.org when it starts and whenever the connection status changes.

The app has open security issues, including one that shows your passwords in the Processes tab of the previously published app ([#4](https://github.com/jadedm/openconnect-gui/issues/4)). [SECURITY.md](SECURITY.md) lists them, explains how credentials are handled, and says how to report a new one privately.

## Limitations

- macOS only. OpenConnect password sign-in uses `expect`. Both tunnel engines use `sudo`.
- The published build is unsigned, so the first launch needs the step above.
- Manual 2FA is available for AnyConnect. Browser sign-in, push approval, and [certificate login](https://github.com/jadedm/openconnect-gui/discussions/15) are outside the supported sign-in flows.
- Reconnect is limited to what OpenConnect does itself: it retries a dropped connection for 60 seconds. After that you reconnect by hand ([idea](https://github.com/jadedm/openconnect-gui/discussions/17)).
- Up to two active profiles, with one full tunnel at most.
- The menu bar icon [cannot connect or disconnect](https://github.com/jadedm/openconnect-gui/discussions/25).
- Light theme only.

## Roadmap and ideas

Planned work is in [issues labelled `enhancement`](https://github.com/jadedm/openconnect-gui/issues?q=is%3Aissue+is%3Aopen+label%3Aenhancement). Ideas that are not planned yet live in [Discussions: Ideas](https://github.com/jadedm/openconnect-gui/discussions/categories/ideas); upvote the ones you want or start a new one.

## Contributing

Bug reports, fixes and ideas are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers where each goes, how to build the app from source, and how it is put together. Questions go in [Discussions: Q&A](https://github.com/jadedm/openconnect-gui/discussions/categories/q-a).

## License

[MIT](LICENSE)

---

**Built by [Manish Jadhav](https://manishj.com)**, engineer & technical consultant.

Need something like this designed or built? [Inoltro](https://inoltro.ai) is my studio.
