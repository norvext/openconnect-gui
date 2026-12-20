# hidemy.name VPN on macOS

## What version 2.2.6 tells us

The [macOS product page](https://hide.mn/en/vpn/mac/) calls the connection obfuscation feature **Chameleon**. The [Mac App Store version history](https://apps.apple.com/us/app/hidemy-name-vpn/id1200692581?platform=mac) lists **Chameleon-2** and **Combination-4** as enabled by default for OpenVPN over UDP in versions 2.1.8 through 2.2.1. The 2.2.6 entry from December 18, 2024 mentions protection improvements without identifying the mode used by a given connection.

The [current macOS guide](https://hide.mn/en/faq/vpn/vpn-installation-and-configuration/macos/) lists OpenVPN, IKEv2, WireGuard and XRay/VLESS. The App Store history places the addition of XRay in the 3.x releases.

## Manual OpenVPN profiles

The provider offers a [Tunnelblick archive for macOS](https://hide.mn/en/faq/vpn/vpn-installation-and-configuration/third-party-applications/openvpn-for-macos/) with `.tblk` configurations, keys and certificates. Its [Linux OpenVPN guide](https://hide.mn/en/faq/vpn/vpn-installation-and-configuration/third-party-applications/openvpn-for-linux/) documents an `.ovpn` archive available with an access code. [OpenConnect GUI](../../README.md#openvpn-through-mihomo) expects a single-server `.ovpn` with embedded key material.

The [OpenVPN 2.6 manual](https://openvpn.net/community-docs/community-articles/openvpn-2-6-manual/) and [Mihomo 1.19.35 OpenVPN options](https://github.com/MetaCubeX/mihomo/blob/v1.19.35/adapter/outbound/openvpn.go#L38-L70) cover `tls-crypt` and `tls-crypt-v2` for control channel protection. Neither identifies these settings as Chameleon-2 or Combination-4. The public sources reviewed provide no verified export, specification or official source implementation for either mode.

## Local interoperability check

The macOS 2.2.6 configuration examined for this project selected OpenVPN UDP with Chameleon and `hmnObfuscationMethod.maskUDP`. The [catalog lookup](../../chameleon.js) matches the original UDP endpoint and reads the separate transport parameters from `savedServers_v2`. That catalog is a version-specific dependency. The [local transport](../../native/chameleon.c) runs independently of the vendor's app and system extension.

With the other VPN disconnected, the Amsterdam profile completed the OpenVPN handshake and the HTTPS check on the physical interface. The application reported a changed public IP and the original IP returned after disconnect. This check covered standalone OpenVPN. Joint Cisco sessions were tested with simulated processes.
