"""Small helpers the preliminary path shares: read a project file, check an input and resolve a file reference.

They hold no geometry and import nothing of the plugin, so the check, its review page and the staging commands can use
them without loading the detailed-design path. A premise is named by its path alone (reference); the digest helpers below
serve the detailed-design review, which pins its own evidence."""
from hashlib import file_digest
import json
import math
import os
from pathlib import Path
import time


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def digest(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def named(value):
    return isinstance(value, str) and bool(value.strip())


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def require(condition, text):
    if not condition:
        raise ValueError(text)


def project_path(root, name):
    require(named(name) and not Path(name).is_absolute(), "Use a project-relative file")
    result = (root/name).resolve()
    require(result.is_relative_to(root) and result.is_file(), "Unresolved project file: "+name)
    return result


def reference(root, ref, where, problems):
    """The project file a {file} reference names, or None with the problem appended. A reference holds its path and nothing else."""
    if not (isinstance(ref, dict) and named(ref.get("file"))):
        problems.append("Name " + where + " as {file: PATH}, a project-relative path")
        return None
    extra = sorted(set(ref) - {"file"})
    if extra:
        problems.append("A file reference is {file}: " + where + " holds " + ", ".join(extra))
        return None
    name = ref["file"]
    found = (root / name).resolve() if not Path(name).is_absolute() else None
    if found is None or not found.is_relative_to(root) or not found.is_file():
        problems.append("Unresolved project file: " + name)
        return None
    return found


def replace_json(path, data, patience_s=5.0):
    """Write JSON whole or not at all: beside its place, then moved into it. A reader that holds the file is waited for."""
    temporary = path.with_name("." + path.name + ".part")
    temporary.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8", newline="\n")
    deadline = time.monotonic() + patience_s
    while True:
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if time.monotonic() > deadline:
                raise
            time.sleep(0.01)


def pinned(root, ref):
    """The project file a reference names. A SHA-256 the author typed is verified; none is required.

    A reference written as {"file": "..."} is given the digest of the file as read, so a result still records what
    was checked."""
    require(isinstance(ref, dict), "Missing revision-bound file")
    target = project_path(root,ref.get("file"))
    if ref.get("sha256") is None:
        ref["sha256"] = digest(target)
        return target
    require(digest(target)==ref.get("sha256"), "Changed evidence: "+ref["file"])
    return target


# Keys that may sit beside `file` in a reference an author writes without a SHA-256.
PATH_REFERENCE = {"file", "role", "field"}


def path_reference(node):
    """Whether a node is a file reference that names its project-relative path and no SHA-256."""
    return isinstance(node, dict) and named(node.get("file")) and set(node) <= PATH_REFERENCE


def resolve_references(root, node):
    """Return a copy of a plan or record in which every path-only file reference also holds its SHA-256.

    An author names a file by its project-relative path, as {"file": "..."}. The checker reads the file and records
    the digest it found, so the record still says what was checked. A reference that already holds a sha256 is left
    as typed and is verified wherever it is used."""
    if path_reference(node):
        return dict(node, sha256=digest(project_path(root, node["file"])))
    if isinstance(node, dict):
        return {key: resolve_references(root, value) for key, value in node.items()}
    if isinstance(node, list):
        return [resolve_references(root, value) for value in node]
    return node
