#!/bin/sh
# Installs Ascend Realms on macOS or Linux (issue #165).
#
#   curl -fsSL https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.sh | sh
#
# It downloads the binary for this machine and the release's SHA256SUMS,
# refuses to continue unless they match, puts the binary on your PATH and runs
# `ascend install`, which sets up start-at-login and the browser extension's
# link to the Service. It never touches a vault.
#
# Settings, for testing or a mirror:
#   ASCEND_RELEASE_BASE  where the release files are (default: GitHub's latest release)
#   ASCEND_INSTALL_DIR   where the binary goes (default: ~/.local/bin)
#   ASCEND_SKIP_INSTALL  set to 1 to stop after the binary is in place
set -eu

base="${ASCEND_RELEASE_BASE:-https://github.com/GooseGustin/Ascend-Realms/releases/latest/download}"
dir="${ASCEND_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "ascend install: $1" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=macos ;;
  Linux) os=linux ;;
  *) fail "this installer is for macOS and Linux; on Windows use install.ps1" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) fail "no build for the processor $(uname -m)" ;;
esac
asset="ascend-$os-$arch"
case "$asset" in
  ascend-macos-arm64 | ascend-macos-x64 | ascend-linux-x64) ;;
  *) fail "no release is published for $os $arch" ;;
esac

if command -v sha256sum >/dev/null 2>&1; then
  hash_of() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  hash_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail "neither sha256sum nor shasum is available to check the download"
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "Downloading $asset ..."
curl -fsSL "$base/$asset" -o "$work/$asset" || fail "could not download $base/$asset"
curl -fsSL "$base/SHA256SUMS" -o "$work/SHA256SUMS" || fail "could not download the checksums"

expected="$(grep -E "[[:space:]]\*?$asset\$" "$work/SHA256SUMS" | head -n 1 | cut -d' ' -f1)"
[ -n "$expected" ] || fail "SHA256SUMS has no entry for $asset"
actual="$(hash_of "$work/$asset")"
if [ "$expected" != "$actual" ]; then
  fail "checksum mismatch for $asset (expected $expected, got $actual). Nothing was installed."
fi
echo "Checksum verified."

mkdir -p "$dir"
cp "$work/$asset" "$dir/ascend"
chmod 755 "$dir/ascend"
# A downloaded binary is quarantined on macOS; an unsigned one would not start.
if [ "$os" = macos ]; then xattr -d com.apple.quarantine "$dir/ascend" 2>/dev/null || true; fi
echo "Installed $dir/ascend"

case ":$PATH:" in
  *":$dir:"*) ;;
  *)
    profile="$HOME/.profile"
    [ -n "${ZSH_VERSION:-}" ] || [ "$(basename "${SHELL:-}")" = zsh ] && profile="$HOME/.zprofile"
    printf '\n# Added by the Ascend Realms installer\nexport PATH="%s:$PATH"\n' "$dir" >>"$profile"
    echo "Added $dir to your PATH in $profile; open a new terminal to use \`ascend\` there."
    ;;
esac

if [ "${ASCEND_SKIP_INSTALL:-0}" = 1 ]; then
  exit 0
fi
"$dir/ascend" install
