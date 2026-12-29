#!/usr/bin/env bash
# SHA256SUMS for a release's files and, given a release key, PGP signatures (#107).
#
# Usage: scripts/release-sums.sh <dir>
#
# SHA256SUMS in <dir> then lists every file there. A SHA256SUMS already there
# keeps its lines for files that are not, so a later upload to the same
# release (the team server's) adds to the list instead of replacing it.
#
# With RELEASE_GPG_PRIVATE_KEY (an armored secret key) and, if it has one,
# RELEASE_GPG_PASSPHRASE: SHA256SUMS.asc, an <file>.asc for each Linux package
# (.AppImage, .deb, .rpm), and the public key as shardbrowser-release-key.asc.
# Check a download with
#   sha256sum --check --ignore-missing SHA256SUMS
#   gpg --verify SHA256SUMS.asc SHA256SUMS
set -euo pipefail

dir=${1:?usage: $0 <dir>}
cd "$dir"
shopt -s nullglob

listed=$(mktemp)
trap 'rm -f "$listed"' EXIT
if [ -f SHA256SUMS ]; then
  while read -r sum name; do
    name=${name#\*}
    [ -e "$name" ] || printf '%s  %s\n' "$sum" "$name"
  done < SHA256SUMS > "$listed"
fi
for f in *; do
  case "$f" in SHA256SUMS | *.asc) continue ;; esac
  [ -f "$f" ] && sha256sum -- "$f"
done >> "$listed"
sort -k2 "$listed" > SHA256SUMS
echo "SHA256SUMS: $(wc -l < SHA256SUMS) files"

if [ -z "${RELEASE_GPG_PRIVATE_KEY:-}" ]; then
  echo "no release key: nothing signed"
  exit 0
fi
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
trap 'rm -f "$listed"; rm -rf "$GNUPGHOME"' EXIT
printf '%s\n' "$RELEASE_GPG_PRIVATE_KEY" | gpg --batch --quiet --import
fpr=$(gpg --batch --with-colons --list-secret-keys | awk -F: '/^fpr:/ { print $10; exit }')
sign() {
  # The passphrase through a pipe: on the command line, ps would show it.
  printf '%s' "${RELEASE_GPG_PASSPHRASE:-}" | gpg --batch --yes --quiet --pinentry-mode loopback \
    --passphrase-fd 0 --local-user "$fpr" --armor --detach-sign --output "$1.asc" -- "$1"
  echo "signed $1"
}
sign SHA256SUMS
for f in *.AppImage *.deb *.rpm; do sign "$f"; done
gpg --batch --armor --export "$fpr" > shardbrowser-release-key.asc
echo "release key: $fpr"
