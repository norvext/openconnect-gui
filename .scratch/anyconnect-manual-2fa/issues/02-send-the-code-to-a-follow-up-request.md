# 02: Send the code to a follow-up request

**What to build:** An AnyConnect user can connect when the gateway verifies the VPN password first and requests the 2FA code on a later form. The code entered at `Connect` is available to that request for the same connection attempt.

**Blocked by:** 01 — Connect with a code in the initial form.

Status: resolved

- [ ] The first form receives the primary sign-in credentials. The code stays available for a later recognized 2FA request.
- [ ] The recognized follow-up request receives the code entered at `Connect`, and the app can establish a tunnel without requesting the same code a second time.
- [ ] The gateway must accept sign-in after the 2FA submission before the app can start the tunnel.
