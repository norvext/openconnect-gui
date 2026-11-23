# VPN connections

OpenConnect GUI manages VPN connection profiles and connects to VPN gateways on macOS.

## Language

**Connection profile**

A named set of connection settings for a VPN gateway, including its address, VPN protocol, and any selected authentication method.

**Authentication method**

The sign-in requirements selected for a connection profile. For Cisco AnyConnect, selecting `2FA` means the user supplies a VPN password and a 2FA code for each new sign-in.

**2FA code**

The value the user enters manually for the second factor of an AnyConnect sign-in. It belongs to the current connection attempt.

**2FA request**

A VPN gateway request for a 2FA code. It can appear in the initial sign-in form or in a follow-up form.

**Verification method selection**

A VPN gateway request for the user to choose how to verify their sign-in before the gateway requests a 2FA code.

**Connection attempt**

A single effort to establish a VPN tunnel, from the user's Connect action until the tunnel is established, the attempt fails, or the user cancels it.
