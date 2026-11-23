# Separate AnyConnect 2FA authentication from tunnel setup

For AnyConnect `2FA` profiles, an unprivileged helper uses `libopenconnect` to handle authentication forms, then the privileged OpenConnect CLI starts the tunnel with the resulting session cookie and authenticated endpoint. The public form callback gives the app structured access to field names, form IDs, and instructions independent of the terminal output. The app hands off the session only after it has answered a recognized or explicitly confirmed 2FA request and the gateway has accepted the sign-in. [Research notes](../research/anyconnect-interactive-2fa.md)

## Packaging

The macOS app ships the helper for Apple Silicon and Intel and loads the compatible library from the existing Homebrew or standalone OpenConnect installation. This keeps the helper and tunnel on the supported local OpenConnect installation. A profile configured for `2FA` reports an actionable error when it cannot use that library.
