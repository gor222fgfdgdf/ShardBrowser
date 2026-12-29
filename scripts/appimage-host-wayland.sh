#!/usr/bin/env bash
# Take the Wayland client libraries out of an AppImage, so it uses the ones the
# system has (#107, #242).
#
# linuxdeploy copies libwayland-*.so* from the build machine (Ubuntu 22.04)
# into the AppImage. The system's EGL (Mesa 25 and later) then loads beside
# that older copy, and WebKitWebProcess aborts with "Could not create default
# EGL display: EGL_BAD_PARAMETER" on a blank window. Every desktop that runs
# GTK 3 has these libraries already, so the system's own are always there.
#
# An AppImage is its runtime (an ELF program) with a squashfs image after it.
# This rebuilds the image without those libraries, with the same compression,
# behind the same runtime: nothing is downloaded, and nothing else changes.
#
# Usage: scripts/appimage-host-wayland.sh <file.AppImage>
# Needs: python3, unsquashfs, mksquashfs (squashfs-tools).
set -euo pipefail

app=${1:?usage: $0 <file.AppImage>}
[ -f "$app" ] || { echo "no such file: $app" >&2; exit 1; }

# Where the runtime ends: its section headers are the last thing in it.
offset=$(python3 - "$app" <<'PY'
import struct, sys
with open(sys.argv[1], "rb") as f:
    head = f.read(64)
if head[:4] != b"\x7fELF":
    sys.exit("not an AppImage: no ELF runtime at its start")
order = "<" if head[5] == 1 else ">"
if head[4] == 2:  # 64-bit
    shoff, = struct.unpack_from(order + "Q", head, 0x28)
    shentsize, shnum = struct.unpack_from(order + "HH", head, 0x3A)
else:
    shoff, = struct.unpack_from(order + "I", head, 0x20)
    shentsize, shnum = struct.unpack_from(order + "HH", head, 0x2E)
print(shoff + shentsize * shnum)
PY
)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

comp=$(unsquashfs -s -o "$offset" "$app" | sed -n 's/^Compression \(.*\)$/\1/p' | head -1)
[ -n "$comp" ] || { echo "no squashfs image at byte $offset of $app" >&2; exit 1; }
unsquashfs -q -n -d "$work/root" -o "$offset" "$app" >/dev/null

shopt -s nullglob
gone=("$work"/root/usr/lib/libwayland-*.so*)
if [ ${#gone[@]} -eq 0 ]; then
  echo "$app holds no libwayland: left as it is"
  exit 0
fi
for f in "${gone[@]}"; do echo "removing ${f#"$work/root/"}"; rm -f "$f"; done

head -c "$offset" "$app" > "$work/out.AppImage"
mksquashfs "$work/root" "$work/image" -comp "$comp" -root-owned -noappend -no-progress -quiet
cat "$work/image" >> "$work/out.AppImage"
chmod --reference="$app" "$work/out.AppImage"
mv -f "$work/out.AppImage" "$app"
echo "$app: rebuilt with $comp, the system's Wayland libraries in use"
