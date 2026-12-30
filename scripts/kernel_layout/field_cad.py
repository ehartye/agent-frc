"""Deterministic field CAD SHA resolution and optional viewer GLB cache hydration.

Resolves ``fieldCadSha256`` purely from the kickoff game selection and installed season pack
``field/cad.json`` without requiring ``~/.cache/frc-design-kernel/field-cache/`` on disk. During review
page generation (never during ``--check``), optionally hydrates ``viewer-field.glb`` via
``frc_design_kernel.measure.field_assets.ensure_cached_viewer_glb``.
"""
import json
from pathlib import Path
import re

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
DEFAULT_FIELD_TRANSFORM_MM = [
    1000.0, 0.0, 0.0, 0.0,
    0.0, 1000.0, 0.0, 0.0,
    0.0, 0.0, 1000.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
]


def _read_cad_sha(cad_map_path):
    if not cad_map_path or not Path(cad_map_path).is_file():
        return None
    try:
        doc = json.loads(Path(cad_map_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    sha = ((doc.get("cad") or {}).get("sha256") if isinstance(doc, dict) else None)
    if isinstance(sha, str) and SHA256_RE.fullmatch(sha.lower()):
        return sha.lower()
    return None


def resolve_field_cad_from_selection(game_file, *, explicit_sha256=None):
    """Resolve ``(sha256, map_path, season_name)`` directly from a kickoff game-selection path."""
    if isinstance(explicit_sha256, str) and SHA256_RE.fullmatch(explicit_sha256.lower()):
        return explicit_sha256.lower(), None, None
    if not game_file or not Path(game_file).is_file():
        return None, None, None
    try:
        selection = json.loads(Path(game_file).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, None, None
    if not isinstance(selection, dict):
        return None, None, None
    season_name = selection.get("season")
    if isinstance(season_name, str) and season_name.strip():
        try:
            from game_model.installed import load_installed
            game = load_installed(season_name.strip())
            field_dir = getattr(game, "field", None)
            if field_dir is not None:
                cad_map = Path(str(field_dir)) / "cad.json"
                sha = _read_cad_sha(cad_map)
                if sha:
                    return sha, cad_map, season_name.strip()
        except Exception:
            return None, None, None
    season_pack = selection.get("seasonPack")
    if isinstance(season_pack, str) and season_pack.strip():
        cad_map = (Path(game_file).parent / season_pack).resolve() / "field" / "cad.json"
        sha = _read_cad_sha(cad_map)
        if sha:
            return sha, cad_map, None
    return None, None, None


def resolve_field_cad(inputs, *, explicit_sha256=None):
    """Return ``(sha256, map_path, season_name)`` without touching the local GLB cache."""
    return resolve_field_cad_from_selection(getattr(inputs, "game_file", None), explicit_sha256=explicit_sha256)


def resolve_field_cad_for_judgement(root, judgement, *, explicit_sha256=None):
    """Resolve ``(sha256, map_path, season_name)`` from ``judgement.json`` -> ``requirements.json``."""
    if isinstance(explicit_sha256, str) and SHA256_RE.fullmatch(explicit_sha256.lower()):
        sha = explicit_sha256.lower()
    else:
        sha = None
    req_ref = (judgement or {}).get("requirements", {}).get("file") if isinstance(judgement, dict) else None
    if isinstance(req_ref, str):
        req_path = Path(root) / req_ref
        if req_path.is_file():
            try:
                req = json.loads(req_path.read_text(encoding="utf-8"))
                game_ref = (req.get("game") or {}).get("file") if isinstance(req, dict) else None
                if isinstance(game_ref, str):
                    resolved_sha, map_path, season_name = resolve_field_cad_from_selection(Path(root) / game_ref, explicit_sha256=None)
                    return sha or resolved_sha, map_path, season_name
            except (OSError, ValueError):
                pass
    return sha, None, None


def ensure_viewer_glb(inputs, *, explicit_sha256=None, cache_dir=None):
    """Hydrate ``<cache>/<sha256>/viewer-field.glb`` when map/season is available; non-fatal offline."""
    sha, map_path, season_name = resolve_field_cad(inputs, explicit_sha256=explicit_sha256)
    if not sha or (map_path is None and season_name is None):
        return sha, False, None
    try:
        from frc_design_kernel.measure.field_assets import ensure_cached_viewer_glb
        kwargs = {"map_path": map_path} if map_path is not None else {"season_name": season_name}
        if cache_dir is not None:
            kwargs["cache_dir"] = Path(cache_dir)
        ensure_cached_viewer_glb(**kwargs)
        return sha, True, None
    except Exception as exc:
        return sha, False, str(exc)


def ensure_viewer_glb_for_judgement(root, judgement, *, explicit_sha256=None, cache_dir=None):
    """Hydrate ``<cache>/<sha256>/viewer-field.glb`` from ``judgement.json`` metadata; non-fatal offline."""
    sha, map_path, season_name = resolve_field_cad_for_judgement(root, judgement, explicit_sha256=explicit_sha256)
    if not sha or (map_path is None and season_name is None):
        return sha, False, None
    try:
        from frc_design_kernel.measure.field_assets import ensure_cached_viewer_glb
        kwargs = {"map_path": map_path} if map_path is not None else {"season_name": season_name}
        if cache_dir is not None:
            kwargs["cache_dir"] = Path(cache_dir)
        ensure_cached_viewer_glb(**kwargs)
        return sha, True, None
    except Exception as exc:
        return sha, False, str(exc)


def cargo_summary(verdict):
    """Return a compact schema-valid cargo summary from a verdict dict, or None."""
    cargo = verdict.get("cargo") if isinstance(verdict, dict) else None
    if not isinstance(cargo, dict):
        return None
    keys = (
        "status", "capacity", "packedCapacityEstimate", "packedGridCount", "clearVolumeM3",
        "minPassageClearanceMm", "passagesOk", "bayEnvelopeOk",
        "bayContainmentOk", "bayContainmentFailures",
        "launchClearanceOk", "minLaunchClearanceMm", "launchPorts", "launchClearanceFailures",
        "ignoreAuditOk", "bayBlocked", "payloadMassOk",
        "modeledPayloadMassKg", "expectedFullLoadKg",
        "dryInspectionMassKg", "loadedOperatingMassKg",
        "driveMovingKgChecks", "failures",
    )
    return {k: cargo[k] for k in keys if k in cargo}
