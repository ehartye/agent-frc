"""Zero-dependency evidence I/O leaf helpers shared across mechanical-readiness modules.

Re-exports file, digest, and validation primitives from ``kernel_layout.files`` alongside
canonical JSON encoding, recursive digest filling, and native Fusion archive checks so
check modules never import ``mechanical_readiness`` just for basic I/O helpers.
"""
from hashlib import sha256
import json
from pathlib import Path
import zipfile

from kernel_layout.files import digest, named, number, pinned, project_path, read, require


def encoded(value):
    """Canonical compact UTF-8 JSON bytes for deterministic evidence digests."""
    return json.dumps(
        value,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")


def fill_digests(root, node):
    """Give every file reference written without a SHA-256 the digest of the file it names, in place.

    A study, roster or plan names its files by project-relative path. The checker reads each one here, before any
    comparison, so the fields that repeat a digest downstream hold the one that was read.
    """
    if isinstance(node, dict):
        name = node.get("file")
        if named(name) and node.get("sha256") is None and not Path(name).is_absolute():
            target = (root / name).resolve()
            if target.is_relative_to(root) and target.is_file():
                node["sha256"] = digest(target)
        for value in node.values():
            fill_digests(root, value)
    elif isinstance(node, list):
        for value in node:
            fill_digests(root, value)
    return node


def scope_digest(study):
    """Digest the criteria fields of a mechanical-readiness study."""
    frozen = {k: v for k, v in study.items() if k not in ("coverage", "distribution", "geometry")}
    return sha256(encoded(frozen)).hexdigest()


def inspect_archive(path):
    """Recognize the registered archive as a native Fusion design with BRep content."""
    require(zipfile.is_zipfile(path), "Unrecognized Fusion archive")
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if path.suffix.lower() == ".f3z":
            require(any(n.lower().endswith(".f3d") for n in names), "Fusion distributed design contains no native design")
            return
        root = "FusionAssetName[Active]/"
        require(
            all(
                n in names and archive.getinfo(n).file_size > 0
                for n in ("Manifest.dat", root + "Manifest.dat", root + "FusionDesignSegmentType1/BulkStream.dat")
            )
            and any(
                n.startswith(root + "Breps.BlobParts/")
                and n.endswith((".smb", ".smbh"))
                and archive.getinfo(n).file_size > 0
                for n in names
            ),
            "Archive has no recognized native Fusion design and BRep content",
        )
