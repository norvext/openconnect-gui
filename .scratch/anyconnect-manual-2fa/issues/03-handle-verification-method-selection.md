# 03: Handle verification method selection and ambiguous requests

**What to build:** An AnyConnect user can follow a gateway instruction that asks them to choose a verification method, then submit the staged 2FA code. If a field could expect either response, the user sees the instruction and controls which response is sent.

**Blocked by:** 02 — Send the code to a follow-up request.

Status: resolved

- [ ] The app displays the gateway's instruction for an ambiguous request and offers explicit code submission, a separate answer for verification method selection, or cancellation as appropriate.
- [ ] An answer to verification method selection leaves the code available and does not satisfy the second-factor requirement.
- [ ] The flow handles a method selection and a code request that share the same form ID, field name, type, and label. An ambiguous request receives the staged code only after explicit confirmation.
- [ ] If the gateway accepts sign-in after method selection without a code, the app ends the attempt before launching the tunnel.
