# Grantbound Studio Desktop App

Native installable desktop shell (macOS `.dmg`, Windows `.exe`, Linux `.AppImage`/`.deb`) wrapping `packages/gui` and running `@grantbound/harness-server` (`HarnessSessionController`) directly in-process on `127.0.0.1:0` with a random per-launch 256-bit `authToken`.

## Build & Run Locally

Requires Electron >= 35 (Node >= 22.5 for built-in `node:sqlite`):

```bash
# From repo root:
npm run build:all

# Install desktop packager tools (only needed when building native installers):
npm install --no-save -w @grantbound/harness-desktop electron@^35.0.0 electron-builder@^25.1.8

# Launch locally:
npm run start -w @grantbound/harness-desktop

# Build native installer (.dmg / .exe / .AppImage):
npm run dist -w @grantbound/harness-desktop
```
