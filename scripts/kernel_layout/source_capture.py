"""Capture only the native robot source files an attempt can open."""
from pathlib import Path
from shutil import copyfile

from .files import read


def capture(kernel, source, folder):
    """Return a native design that loads and rebuilds entirely inside the attempt's private folder."""
    folder = folder.resolve()
    discovered = kernel.load(source)
    copied = {}

    def copy(path):
        relative = path.relative_to(discovered.folder)
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to(discovered.folder):
            raise ValueError(f"Keep the native robot source file {relative.as_posix()} within its design folder")
        # Keep the spelling used in the source, including internal directory hops.
        target = folder / relative
        canonical = target.resolve()
        if canonical == folder or not canonical.is_relative_to(folder):
            raise ValueError(f"Keep the native robot source file {relative.as_posix()} within its design folder")
        for parent in reversed(target.parents):
            if parent.is_relative_to(folder):
                parent.mkdir(exist_ok=True)
        if resolved not in copied:
            copyfile(resolved, target)
            copied[resolved] = target
        elif copied[resolved].resolve() != canonical:
            copyfile(copied[resolved], target)
        return target

    top = copy(discovered.path)
    for path in discovered.files[1:]:
        copy(path)
    captured = read(top)
    trials = captured.get("trials") if isinstance(captured, dict) else None
    if isinstance(trials, dict):
        for entry in trials.values():
            if isinstance(entry, dict) and set(entry) == {"file"} and isinstance(entry["file"], str):
                copy(discovered.folder / entry["file"])
    for name in discovered.custom_used:
        copy(discovered.custom_file(name))
    for solid in (*discovered.solids(), *discovered.solids(fixtures=True)):
        if "part" in solid:
            copy(discovered.part_file(solid["part"]))
    # Revalidate the captured bytes, including every reference, before starting any native job.
    return kernel.load(top)
