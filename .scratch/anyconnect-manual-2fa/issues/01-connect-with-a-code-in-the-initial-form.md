# 01: Connect with a code in the initial form

**What to build:** An AnyConnect user can save a `2FA` connection profile, enter a code immediately after selecting `Connect`, and establish a VPN tunnel when the gateway includes a recognized secondary password field in its initial form. Follow ADR 0001 for sign-in and tunnel setup.

**Blocked by:** None (can start immediately).

Status: resolved

- [ ] A saved AnyConnect profile retains its `2FA` authentication method. Existing password profiles and other VPN protocols keep their established connection flows.
- [ ] `Connect` opens a masked code dialog before gateway contact. Confirmation requires a nonempty value and preserves leading zeroes. Canceling or closing the dialog ends the attempt before gateway contact.
- [ ] The unprivileged `libopenconnect` helper applies the configured authentication group and server certificate settings and submits the password and code to their respective fields.
- [ ] The app starts the privileged tunnel only after sending the code and receiving a successful sign-in. If the gateway accepts sign-in without a code, the app reports that the second factor was missing and ends the attempt.
- [ ] The authenticated endpoint and session cookie reach OpenConnect, with the cookie sent through a private input channel. Codes and cookies stay out of saved profiles, process arguments, and logs.
- [ ] The app shows `Connected` when the tunnel is ready and ends the session through the normal disconnect control.
