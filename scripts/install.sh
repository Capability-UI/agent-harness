#!/usr/bin/env sh
set -eu

REPO="${GRANTBOUND_REPO:-Grantbound/agent-harness}"
BIN_DIR="${GRANTBOUND_INSTALL_DIR:-$HOME/.local/bin}"
SHARE_DIR="${GRANTBOUND_HOME:-$HOME/.local/share/grantbound}"
VERSION="${GRANTBOUND_VERSION:-0.2.1}"
SITE_BASE="${GRANTBOUND_SITE_URL:-https://grantbound.com}"
FORCE_BUNDLE="${GRANTBOUND_FORCE_BUNDLE:-0}"

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

case "$OS" in
  darwin|linux) ;;
  *) echo "Unsupported OS: $OS (download grantbound-cli-v${VERSION}.tar.gz from ${SITE_BASE}/download/)" >&2; exit 1 ;;
esac

verify_sha256() {
  FILE_PATH="$1"
  EXPECTED_HASH="$2"
  if [ -z "$EXPECTED_HASH" ]; then
    return 0
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_HASH="$(sha256sum "$FILE_PATH" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    ACTUAL_HASH="$(shasum -a 256 "$FILE_PATH" | awk '{print $1}')"
  else
    return 0
  fi
  if [ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]; then
    echo "SHA-256 checksum mismatch for ${FILE_PATH}!" >&2
    echo "  expected: ${EXPECTED_HASH}" >&2
    echo "  actual:   ${ACTUAL_HASH}" >&2
    exit 1
  fi
}

node_version_ok() {
  CAND="$1"
  [ -x "$CAND" ] || return 1
  VER="$("$CAND" -p 'process.versions.node' 2>/dev/null || true)"
  [ -n "$VER" ] || return 1
  MAJ="$(printf '%s' "$VER" | cut -d. -f1)"
  MIN="$(printf '%s' "$VER" | cut -d. -f2)"
  case "$MAJ" in ''|*[!0-9]*) return 1 ;; esac
  case "$MIN" in ''|*[!0-9]*) return 1 ;; esac
  [ "$MAJ" -gt 22 ] || { [ "$MAJ" -eq 22 ] && [ "$MIN" -ge 5 ]; }
}

find_compatible_node() {
  if [ -n "${GRANTBOUND_NODE:-}" ] && node_version_ok "$GRANTBOUND_NODE"; then
    printf '%s' "$GRANTBOUND_NODE"
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    SYS_NODE="$(command -v node)"
    if node_version_ok "$SYS_NODE"; then
      printf '%s' "$SYS_NODE"
      return 0
    fi
  fi
  for CAND in \
    /opt/homebrew/opt/node@22/bin/node \
    /opt/homebrew/opt/node/bin/node \
    /usr/local/opt/node@22/bin/node \
    /usr/local/opt/node/bin/node \
    "$HOME"/.nvm/versions/node/v24.*/bin/node \
    "$HOME"/.nvm/versions/node/v23.*/bin/node \
    "$HOME"/.nvm/versions/node/v22.*/bin/node \
    "$HOME"/.fnm/node-versions/v24.*/installation/bin/node \
    "$HOME"/.fnm/node-versions/v23.*/installation/bin/node \
    "$HOME"/.fnm/node-versions/v22.*/installation/bin/node \
    "$HOME"/.volta/tools/image/node/24.*/bin/node \
    "$HOME"/.volta/tools/image/node/23.*/bin/node \
    "$HOME"/.volta/tools/image/node/22.*/bin/node \
    "$HOME"/.local/share/mise/installs/node/24.*/bin/node \
    "$HOME"/.local/share/mise/installs/node/23.*/bin/node \
    "$HOME"/.local/share/mise/installs/node/22.*/bin/node; do
    if node_version_ok "$CAND"; then
      printf '%s' "$CAND"
      return 0
    fi
  done
  return 1
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

INSTALLED_MODE=""

# 1. Try prebuilt native Single Executable App (SEA) from GitHub Releases (bundles Node 22+, zero system Node needed)
if [ "$FORCE_BUNDLE" != "1" ]; then
  SEA_ASSET="grantbound-${OS}-${ARCH}.tar.gz"
  RELEASE_BASE="https://github.com/${REPO}/releases/latest/download"
  if curl -fsSL "${RELEASE_BASE}/${SEA_ASSET}" -o "${TMP_DIR}/${SEA_ASSET}" 2>/dev/null; then
    echo "Downloaded native release ${SEA_ASSET}..."
    if curl -fsSL "${RELEASE_BASE}/checksums.txt" -o "${TMP_DIR}/checksums.txt" 2>/dev/null; then
      EXPECTED="$(grep " ${SEA_ASSET}\$" "${TMP_DIR}/checksums.txt" | awk '{print $1}' || true)"
      verify_sha256 "${TMP_DIR}/${SEA_ASSET}" "$EXPECTED"
    fi
    rm -rf "$SHARE_DIR"
    mkdir -p "$SHARE_DIR" "$BIN_DIR"
    tar -xzf "${TMP_DIR}/${SEA_ASSET}" -C "$SHARE_DIR"
    chmod +x "${SHARE_DIR}/grantbound"
    if [ "$OS" = "darwin" ] && command -v xattr >/dev/null 2>&1; then
      xattr -dr com.apple.quarantine "$SHARE_DIR" 2>/dev/null || true
    fi
    ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/grantbound"
    ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/gb"
    INSTALLED_MODE="native"
  fi
fi

# 2. Fallback to zero-dependency standalone CLI + Studio JS bundle (requires Node.js >= 22.5)
if [ -z "$INSTALLED_MODE" ]; then
  NODE_BIN="$(find_compatible_node || true)"
  if [ -z "$NODE_BIN" ]; then
    FOUND_VER="$(node -v 2>/dev/null || echo 'not installed')"
    echo "Error: Prebuilt native binary for ${OS}-${ARCH} could not be downloaded, and the JS bundle requires Node.js >= 22.5 (for built-in node:sqlite)." >&2
    echo "  Detected node on PATH: ${FOUND_VER}" >&2
    echo "" >&2
    echo "Please install Node.js 22+ and re-run:" >&2
    if [ "$OS" = "darwin" ]; then
      echo "  brew install node@22" >&2
    fi
    echo "  nvm install 22 && nvm use 22" >&2
    echo "  https://nodejs.org/" >&2
    echo "" >&2
    echo "Or download the native Desktop App (.dmg / .exe / .AppImage) from:" >&2
    echo "  ${SITE_BASE}/download/" >&2
    exit 1
  fi

  BUNDLE_ASSET="grantbound-cli-v${VERSION}.tar.gz"
  BUNDLE_URL="${GRANTBOUND_BUNDLE_URL:-${SITE_BASE}/downloads/${BUNDLE_ASSET}}"
  SHA_URL="${GRANTBOUND_BUNDLE_SHA_URL:-${BUNDLE_URL}.sha256}"

  echo "Downloading Grantbound CLI + Studio bundle (${BUNDLE_ASSET})..."
  curl -fsSL "$BUNDLE_URL" -o "${TMP_DIR}/${BUNDLE_ASSET}"
  if curl -fsSL "$SHA_URL" -o "${TMP_DIR}/${BUNDLE_ASSET}.sha256" 2>/dev/null; then
    EXPECTED="$(awk '{print $1}' "${TMP_DIR}/${BUNDLE_ASSET}.sha256")"
    verify_sha256 "${TMP_DIR}/${BUNDLE_ASSET}" "$EXPECTED"
  fi

  rm -rf "$SHARE_DIR"
  mkdir -p "$SHARE_DIR" "$BIN_DIR"
  tar -xzf "${TMP_DIR}/${BUNDLE_ASSET}" -C "$SHARE_DIR"
  chmod +x "${SHARE_DIR}/grantbound"
  printf '%s\n' "$NODE_BIN" > "${SHARE_DIR}/.node-path"
  ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/grantbound"
  ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/gb"
  INSTALLED_MODE="bundle"
fi

echo ""
if [ "$INSTALLED_MODE" = "native" ]; then
  echo "Installed Grantbound v${VERSION} (native standalone binary — includes Node 22+ runtime)!"
else
  echo "Installed Grantbound v${VERSION} (JS bundle using ${NODE_BIN})!"
fi
echo "  Binary:   ${BIN_DIR}/grantbound (alias: gb)"
echo "  Home:     ${SHARE_DIR}"
case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo ""
    echo "Add ${BIN_DIR} to your PATH:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac
echo ""
echo "Next steps:"
echo "  grantbound doctor        # verify runtime, node:sqlite, sandbox, and Studio GUI"
echo "  grantbound login         # configure OpenAI / Anthropic credentials"
echo "  grantbound ui            # open Grantbound Studio (installable PWA)"
echo "  grantbound               # launch interactive Ink TUI"
