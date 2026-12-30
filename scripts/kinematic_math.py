"""Leaf rigid-motion math and strict schema-key helpers shared across kinematics and transfer modules."""
import math

from evidence_io import require


def rotation_vector(matrix):
    import numpy as np

    cosine = float(np.clip((np.trace(matrix) - 1) / 2, -1, 1))
    axis = np.array([matrix[2, 1] - matrix[1, 2], matrix[0, 2] - matrix[2, 0], matrix[1, 0] - matrix[0, 1]]) / 2
    sine = np.linalg.norm(axis)
    angle = math.atan2(sine, cosine)
    if sine > 1e-9:
        return axis * (angle / sine)
    if cosine > 0:
        return axis
    _, vectors = np.linalg.eigh((matrix + matrix.T) / 2)
    return vectors[:, -1] * angle


def relative_errors(base_a, base_b, current_a, current_b):
    import numpy as np

    first = np.linalg.inv(base_a) @ base_b
    now = np.linalg.inv(current_a) @ current_b
    angle = np.linalg.norm(first[:3, :3] - now[:3, :3], ord=2) / 2
    return float(np.linalg.norm(first[:3, 3] - now[:3, 3])), float(np.degrees(2 * np.arcsin(np.clip(angle, 0, 1))))


def keys(data, allowed, kind):
    require(
        isinstance(data, dict) and data.keys() <= allowed,
        "Unsupported or unregistered " + kind + " fields: " + str(sorted(set(data) - allowed) if isinstance(data, dict) else type(data).__name__),
    )
