# 05: Enable 2FA in the packaged macOS app

**What to build:** An AnyConnect user can use the completed `2FA` flow from the installed macOS app with a compatible Homebrew or standalone OpenConnect installation. The app explains how to restore the feature when its library is unavailable or incompatible.

**Blocked by:** 03 — Handle verification method selection and ambiguous requests, and 04 — Recover or cancel during sign-in.

Status: resolved

- [ ] Apple Silicon and Intel builds include the helper with the correct architecture. The app resolves the library from the existing supported OpenConnect installation.
- [ ] The app provides an actionable `2FA` error for missing and incompatible libraries. Existing password profiles remain usable in those cases.
- [x] Verify the application build, the helper's presence in each package, and the packaged app's launch on the available Mac.
- [x] Record the build and launch evidence and mark real gateway sign-in as unverified.

## Verification for this delivery

Use build and launch checks in place of the automated tests and live gateway verification described in the parent spec. The user approved proceeding without those tests and has no AnyConnect gateway available. The product behavior in the spec is the implementation target.

The arm64 and x64 package builds completed. Each package includes an executable helper for its architecture. Both packaged apps reached the main window on Apple Silicon, with the Intel app running under Rosetta. Real gateway sign-in remains unverified.
