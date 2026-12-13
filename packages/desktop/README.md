# Grantbound Studio Desktop App

Native installable desktop shell (macOS `.dmg`, Windows `.exe`, Linux `.AppImage`/`.deb`) wrapping `packages/gui` and running `@grantbound/harness-server` (`HarnessSessionController`) directly in-process on `127.0.0.1:0` with a random per-launch 256-bit `authToken`.

## Build & Run Locally

Requires Electron >= 35 (Node >= 22.5 for built-in `node:sqlite`):

```bash
# From repo root:
npm run build:all

# Install desktop packager tools (only needed when building native installers):
npm install --no-save -w @grantbound/harness-desktop electron@^35.0.0 electron-builder@^26.18.0

# Launch locally:
npm run start -w @grantbound/harness-desktop

# Build native installer (.dmg / .exe / .AppImage):
npm run dist -w @grantbound/harness-desktop

# Verify macOS .dmg integrity and inside-out code signatures (macOS only):
npm run verify:mac -w @grantbound/harness-desktop
```

## Quick Install (macOS, zero Gatekeeper prompt)

```bash
curl -fsSL https://grantbound.com/install-desktop.sh | sh
```

Downloads the matching `arm64` or `x64` `.dmg`, verifies its SHA-256 against `checksums.txt`, installs `Grantbound Studio.app` into `/Applications` (or `~/Applications`) without browser quarantine, verifies `codesign --verify --deep --strict`, and opens the app.

## macOS Code Signing

- **Default (open-source CI without an Apple Developer ID certificate):** `scripts/run-builder.mjs` ad-hoc signs the full `.app` bundle inside-out (`mac.identity: "-"`, `hardenedRuntime: false`), binding `Info.plist` and sealing `extraResources/gui` so macOS verifies the bundle cleanly instead of reporting it as damaged. Use `curl -fsSL https://grantbound.com/install-desktop.sh | sh` for a zero-prompt install, or if downloading the `.dmg` via a browser, approve first launch in **System Settings -> Privacy & Security -> Open Anyway** or run `xattr -dr com.apple.quarantine "/Applications/Grantbound Studio.app"`.
- **Developer ID + Notarization:** Set `CSC_LINK` and `CSC_KEY_PASSWORD` (plus `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` or App Store Connect API key env vars) and `run-builder.mjs` automatically enables Hardened Runtime and notarization.
