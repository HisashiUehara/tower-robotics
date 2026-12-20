"""Bake many static scenery parts into single meshes (one draw call each).

Rendering cost here is per geom, not per pixel, so 400 trees as 400 geoms
cost more than the whole robot cell. A baked mesh renders in one call.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import numpy as np

from towersim.scene.textures import GEN


class Mesh:
    def __init__(self):
        self.v: list[np.ndarray] = []
        self.f: list[np.ndarray] = []
        self.n = 0

    def _add(self, verts: np.ndarray, faces: np.ndarray) -> None:
        self.v.append(verts)
        self.f.append(faces + self.n)
        self.n += len(verts)

    def prism(self, p0, p1, r: float, sides: int = 6) -> None:
        """Closed n-gon prism from p0 to p1 (a member, a cable, a chord)."""
        p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
        ax = p1 - p0
        L = np.linalg.norm(ax)
        if L < 1e-6:
            return
        ax /= L
        u = np.cross(ax, [0, 0, 1.0] if abs(ax[2]) < 0.9 else [1.0, 0, 0])
        u /= np.linalg.norm(u)
        w = np.cross(ax, u)
        ang = 2 * np.pi * np.arange(sides) / sides
        ring = r * (np.cos(ang)[:, None] * u + np.sin(ang)[:, None] * w)
        verts = np.vstack([p0 + ring, p1 + ring, [p0, p1]])
        k = np.arange(sides)
        k1 = (k + 1) % sides
        side = np.vstack([np.column_stack([k, k1, sides + k1]), np.column_stack([k, sides + k1, sides + k])])
        caps = np.vstack([np.column_stack([np.full(sides, 2 * sides), k1, k]),
                          np.column_stack([np.full(sides, 2 * sides + 1), sides + k, sides + k1])])
        self._add(verts, np.vstack([side, caps]))

    def cone(self, base, z1: float, r: float, sides: int = 9) -> None:
        base = np.asarray(base, float)
        ang = 2 * np.pi * np.arange(sides) / sides
        ring = base + np.column_stack([r * np.cos(ang), r * np.sin(ang), np.zeros(sides)])
        verts = np.vstack([ring, [base + [0, 0, z1]], [base]])
        k = np.arange(sides)
        k1 = (k + 1) % sides
        faces = np.vstack([np.column_stack([k, k1, np.full(sides, sides)]),
                           np.column_stack([k1, k, np.full(sides, sides + 1)])])
        self._add(verts, faces)

    def write(self, name: str) -> Path:
        v, f = np.vstack(self.v), np.vstack(self.f)
        digest = hashlib.md5(v.round(3).tobytes() + f.tobytes()).hexdigest()[:10]
        GEN.mkdir(parents=True, exist_ok=True)
        path = GEN / f"{name}_{digest}.obj"
        if not path.exists():
            lines = [f"v {a:.3f} {b:.3f} {c:.3f}" for a, b, c in v] + [f"f {a + 1} {b + 1} {c + 1}" for a, b, c in f]
            path.write_text("\n".join(lines))
        return path

    def __bool__(self) -> bool:
        return self.n > 0
