#!/usr/bin/env sh
set -eu

REPO="${GRANTBOUND_REPO:-Grantbound/agent-harness}"
BIN_DIR="${GRANTBOUND_INSTALL_DIR:-$HOME/.local/bin}"
SHARE_DIR="${GRANTBOUND_HOME:-$HOME/.local/share/grantbound}"
VERSION="${GRANTBOUND_VERSION:-0.2.0}"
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

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

INSTALLED_MODE=""

# 1. Try prebuilt native Single Executable App (SEA) from GitHub Releases if available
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
    ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/grantbound"
    ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/gb"
    INSTALLED_MODE="native"
  fi
fi

# 2. Fallback to zero-dependency standalone CLI + Studio bundle (requires Node.js >= 22.5)
if [ -z "$INSTALLED_MODE" ]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js >= 22.5 is required for the standalone bundle. Install Node 22+ from https://nodejs.org and re-run." >&2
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
  ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/grantbound"
  ln -sf "${SHARE_DIR}/grantbound" "${BIN_DIR}/gb"
  INSTALLED_MODE="bundle"
fi

echo ""
echo "Installed Grantbound v${VERSION} (${INSTALLED_MODE})!"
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
echo "  grantbound doctor        # verify Node >= 22.5, node:sqlite, sandbox, and Studio GUI"
echo "  grantbound login         # configure OpenAI / Anthropic credentials"
echo "  grantbound ui            # open Grantbound Studio (installable PWA)"
echo "  grantbound               # launch interactive Ink TUI"
