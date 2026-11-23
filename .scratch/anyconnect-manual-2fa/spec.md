# Manual 2FA for Cisco AnyConnect

Status: resolved

## Problem Statement

Users can create a Cisco AnyConnect connection profile with a gateway address, username, and password. When the gateway also requires a manually entered 2FA code, the application does not provide a way to enter it and finish the connection attempt. Users need to connect from the macOS app using the sign-in method required by their gateway.

## Solution

Add a `2FA` authentication method to Cisco AnyConnect connection profiles. Selecting `Connect` for a `2FA` profile opens a code dialog immediately. Confirming the dialog begins sign-in with the profile settings and the manually entered code. The app handles a code field on the initial form, a follow-up request, and an intervening verification method selection. The VPN tunnel starts after the app answers a recognized or explicitly confirmed 2FA request and the gateway accepts the sign-in.

## User Stories

1. As an AnyConnect user, I want to select `2FA` when creating or editing a connection profile, so that the profile matches my gateway's sign-in requirements.
2. As an AnyConnect user, I want the saved authentication method to appear when I reopen a profile, so that I can see how it will connect.
3. As an existing user, I want profiles created before this feature to keep their password sign-in behavior, so that I can continue using my saved connections.
4. As a user of another VPN protocol, I want its existing connection flow to stay available, so that I can continue using those gateways.
5. As a `2FA` user, I want the code dialog to open as soon as I select `Connect`, so that I can enter the code before the app contacts the gateway.
6. As a `2FA` user, I want a masked code input that requires a value, so that I can enter the code privately and avoid submitting an empty response.
7. As a `2FA` user, I want the full code to reach the gateway, including any leading zeroes, so that I can use the value issued to me.
8. As a `2FA` user, I want closing the first code dialog or selecting `Cancel` to end the attempt before contacting the gateway, so that I control when sign-in starts.
9. As a `2FA` user, I want to enter the code only once for a normal successful sign-in, so that I can finish the connection without repeating input.
10. As a `2FA` user, I want my code submitted in a recognized secondary password field on the initial sign-in form, so that I can connect to gateways that collect both credentials together.
11. As a `2FA` user, I want my code submitted in response to a recognized follow-up request, so that I can connect to gateways that verify the password first.
12. As a `2FA` user, I want to read the gateway's verification instructions and choose a method when asked, so that I can reach the code request for the method I use.
13. As a `2FA` user, I want the code I entered at `Connect` available after verification method selection, so that I can use it when the gateway requests it.
14. As a `2FA` user, I want to see the gateway's instruction when a response field is ambiguous, so that I can decide whether it expects my code.
15. As a `2FA` user, I want an explicit choice to send the code, answer a verification method request separately, or cancel as appropriate, so that I can keep the code from going to the wrong field.
16. As a `2FA` user, I want to enter a fresh code when the gateway requests another one after submission, so that I can recover from a rejected or expired code.
17. As a `2FA` user, I want a clear error when the gateway ends sign-in with a rejection, so that I can diagnose the attempt and decide whether to try again.
18. As a `2FA` user, I want the app to stop before opening the tunnel if the gateway accepted only my password, so that the connection satisfies the authentication method selected in my profile.
19. As a `2FA` user, I want to cancel while the app is waiting for an authentication response, so that I can stop the current attempt and start another one cleanly.
20. As a `2FA` user, I want the app to show `Connected` after the tunnel is ready, so that I know when I can use the VPN.
21. As a VPN user, I want to disconnect a connected `2FA` session with the app's usual controls, so that I can end the VPN session normally.
22. As a `2FA` user, I want each new sign-in to request its own code, so that my connection uses fresh credentials.
23. As a `2FA` user, I want codes and session cookies excluded from saved profiles, process arguments, and logs, so that they remain private during and after a connection attempt.
24. As a macOS user, I want `2FA` available in the packaged app on Apple Silicon and Intel, so that I can use it with my Mac's supported OpenConnect installation.
25. As a macOS user, I want an actionable error if the compatible OpenConnect library is unavailable, so that I know how to restore `2FA` support.
26. As a user with a configured authentication group or server certificate pin, I want those settings applied to `2FA` sign-in, so that I connect through the intended group and verify the intended gateway.

## Implementation Decisions

- Add the authentication method to AnyConnect connection profiles and reflect it in the connection form. Interpret a missing authentication method as the existing password method. The profile stores the method, while the code belongs to the current connection attempt.
- Open the code dialog from the normal `Connect` action. Keep the code as text and mask its display. Begin gateway sign-in only after the user confirms a nonempty code. Bind responses and cancellation to the active attempt so that a stale dialog or response cannot affect a later attempt.
- Use a packaged macOS helper backed by `libopenconnect` for `2FA` sign-in. The unprivileged helper uses the structured authentication form callback and honors the profile's gateway, authentication group, and server certificate settings. Keep the privileged OpenConnect CLI responsible for tunnel setup.
- Use the profile's username and VPN password for the primary sign-in fields. Submit the staged code automatically for a recognized 2FA request, whether on the initial form or a follow-up form. Use structured form context to distinguish fields. Treat a generic response field as ambiguous when it could be used for either a code or method selection.
- Present the gateway's instruction for ambiguous requests. Let the user explicitly send the staged code or cancel. A verification method selection accepts a separate response, such as a number from the gateway's menu. That response leaves the staged code available for the subsequent 2FA request.
- Once a code has been submitted, obtain a fresh one when the gateway asks for it again. Preserve the gateway's distinction between a request for another code and a terminal failure. When the gateway supplies only a general failure, present it as such.
- Gate the tunnel handoff on both a response to a recognized or user-confirmed 2FA request and successful sign-in from the gateway. If sign-in succeeds before a code is submitted, end the attempt with a message that the gateway did not request the second factor.
- Pass the session cookie through a private input channel and give the tunnel process the authenticated endpoint and connection metadata. Exclude codes and cookies from saved profiles, process arguments, and logs. Clear the attempt's code and session data on cancellation, failure, or completion of their use.
- Start the tunnel with the app's administrator authorization flow after successful sign-in, and report `Connected` once the tunnel is ready. Release the attempt's resources on cancellation or failure and allow a new connection attempt. Use the regular disconnect control for a running tunnel.
- Ship the helper in the macOS application for Apple Silicon and Intel and use the compatible library from the installed OpenConnect distribution. Cover Homebrew and the project's standalone installation. If the library is missing or incompatible, explain how to restore the `2FA` feature.

## Testing Decisions

- Use the normal app connection flow as the primary integration boundary. Drive the connection profile controls and `Connect`/`Cancel` actions with the real authentication helper, a controlled AnyConnect gateway, and a substitute privileged tunnel process. Assert what the user sees, what the gateway receives, and whether the tunnel starts.
- Cover the successful initial-form and follow-up code requests, verification method selection followed by a code, and ambiguous fields with the same identifiers but different instructions. Verify that the code remains available after method selection and reaches only a recognized or explicitly confirmed 2FA request.
- Cover initial cancellation and closing the dialog with zero gateway requests, cancellation during sign-in, a fresh code after repeat requests, terminal rejection, gateway success without a code request, and a new attempt after failure. Verify that tunnel startup is gated on successful sign-in with the code and that status follows tunnel readiness.
- At the same boundary, check compatibility with existing password profiles, preservation of the group and certificate configuration, and exclusion of codes and cookies from observable logs, saved profiles, and process arguments. Retain the existing shell tests that exercise the real Expect script with a fake `sudo` for the existing password flow.
- Before release, verify the packaged `.app` on Apple Silicon and Intel with Homebrew and standalone OpenConnect. Exercise the missing or incompatible library error and perform a real AnyConnect 2FA connect and disconnect. Document which gateway forms were verified on live infrastructure.

## Out of Scope

- Browser-based SAML or SSO sign-in, push approval, and generating 2FA codes or managing token seeds in the app.
- Adding 2FA authentication methods to other VPN protocols.
- Migration of saved VPN passwords to a different storage mechanism.

## Further Notes

- ADR 0001 records the authentication and tunnel boundary and the macOS packaging decision. The VPN connections glossary defines the profile, authentication method, 2FA code, 2FA request, and verification method selection.
- An AnyConnect gateway can use the same form and field identifiers for method selection and code entry. Retain a test case for that collision when implementing the dialogs and form handling. [Gateway trace](https://lists.infradead.org/pipermail/openconnect-devel/2022-November/005237.html)
