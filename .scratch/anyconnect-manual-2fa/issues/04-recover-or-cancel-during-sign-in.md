# 04: Recover or cancel during sign-in

**What to build:** An AnyConnect user can enter a fresh code when the gateway requests another one and can end an active connection attempt. A terminal failure or cancellation returns the app to a state where the user can try again.

**Blocked by:** 02 — Send the code to a follow-up request.

Status: resolved

- [ ] A repeated code request after submission opens a masked dialog for a fresh code. Each response applies only to its active attempt and request.
- [ ] A terminal rejection ends the attempt and displays an error. The app presents a general gateway error as general when the gateway gives no specific reason.
- [ ] Canceling during sign-in closes the dialog, stops the attempt, and prevents a later gateway response from starting a tunnel.
- [ ] A new attempt opens a fresh code dialog. Completion, failure, and cancellation clear the code and transient session data held by the previous attempt.
