#!/usr/bin/env python3
"""The Arch package's PKGBUILD for a release (#107), from packaging/arch/PKGBUILD.in.

Usage: aur-pkgbuild.py <version> <the .deb> <LICENSE> [<release key fingerprint>]

With a fingerprint, makepkg also checks the .deb's detached signature
(<asset>.asc on the release) against that key.
"""
import hashlib
import pathlib
import re
import sys

PGP = """source+=("${{pkgname}}-${{pkgver}}.deb.asc::${{url}}/releases/download/v${{pkgver}}/${{_asset}}_${{pkgver}}_amd64.deb.asc")
sha256sums+=('SKIP')
validpgpkeys=('{fpr}')
"""


def sha256(path: str) -> str:
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


def render(template: str, version: str, deb: str, license_: str, fpr: str = "") -> str:
    if not re.fullmatch(r"[0-9]+(\.[0-9]+)*([A-Za-z0-9_+]*)", version):
        raise SystemExit(f"not a version pacman takes: {version!r}")
    if fpr and not re.fullmatch(r"[0-9A-F]{40}", fpr):
        raise SystemExit(f"not a full key fingerprint: {fpr!r}")
    out = (
        template.replace("@VERSION@", version)
        .replace("@DEB_SHA256@", sha256(deb))
        .replace("@LICENSE_SHA256@", sha256(license_))
        .replace("@PGP@\n", PGP.format(fpr=fpr) if fpr else "")
    )
    if "@" in re.sub(r"<[^>]*>", "", out):
        raise SystemExit("a placeholder is left in the PKGBUILD")
    return out


if __name__ == "__main__":
    if len(sys.argv) not in (4, 5):
        raise SystemExit(__doc__)
    root = pathlib.Path(__file__).resolve().parent.parent
    template = (root / "packaging/arch/PKGBUILD.in").read_text()
    sys.stdout.write(render(template, *sys.argv[1:]))
