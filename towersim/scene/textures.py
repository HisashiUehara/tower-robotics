"""Procedural textures and meshes for the scenery (VISUAL_ONLY).

Generated once into assets/generated/ (git-ignored) so the scene needs no
downloaded art. Every image is deterministic (fixed seeds).
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

from towersim.scene import terrain

GEN = Path(__file__).resolve().parents[2] / "assets" / "generated"
VERSION = "v4"  # bump to regenerate after changing anything below


def _noise(n: int, seed: int, beta: float = 2.0) -> np.ndarray:
    """Tileable fractal noise in [0, 1] (power-law filtered white noise)."""
    rng = np.random.default_rng(seed)
    f = np.fft.fftfreq(n)
    k = np.hypot(*np.meshgrid(f, f))
    k[0, 0] = 1.0
    spec = np.fft.fft2(rng.standard_normal((n, n))) / k ** (beta / 2)
    spec[0, 0] = 0
    img = np.real(np.fft.ifft2(spec))
    return (img - img.min()) / (img.max() - img.min())


def _save(arr: np.ndarray, name: str) -> Path:
    GEN.mkdir(parents=True, exist_ok=True)
    path = GEN / f"{name}_{VERSION}.png"
    if not path.exists():
        Image.fromarray(np.clip(arr * 255, 0, 255).astype(np.uint8)).save(path)
    return path


def _mix(t: np.ndarray, c0, c1) -> np.ndarray:
    return np.asarray(c0) * (1 - t[..., None]) + np.asarray(c1) * t[..., None]


def gravel() -> Path:
    n = 512
    base = _noise(n, 1, 1.2)
    grain = (np.random.default_rng(2).random((n, n)) ** 3)
    t = np.clip(0.55 * base + 0.45 * grain, 0, 1)
    return _save(_mix(t, (0.40, 0.37, 0.33), (0.70, 0.67, 0.62)), "gravel")


def concrete() -> Path:
    n = 512
    t = 0.7 * _noise(n, 3, 2.4) + 0.3 * np.random.default_rng(4).random((n, n))
    return _save(_mix(t, (0.48, 0.48, 0.46), (0.62, 0.62, 0.60)), "concrete")


def galvanized() -> Path:
    """Hot-dip galvanized steel: grey with soft 'spangle' mottling."""
    n = 256
    t = 0.65 * _noise(n, 5, 1.6) + 0.35 * _noise(n, 6, 3.0)
    return _save(_mix(t, (0.56, 0.59, 0.61), (0.80, 0.82, 0.83)), "galvanized")


def paint(seed: int, c0, c1) -> Path:
    n = 128
    t = 0.8 * _noise(n, seed, 2.6) + 0.2 * np.random.default_rng(seed).random((n, n))
    return _save(_mix(t, c0, c1), f"paint{seed}")


def terrain_map() -> Path:
    """Colour the mountains from the heightfield itself: grass, forest, rock, the graded pad."""
    h = terrain.heights()
    n = 1024
    xs = np.linspace(0, terrain.N - 1, n)
    hi = np.array([np.interp(xs, np.arange(terrain.N), row) for row in h])
    hi = np.array([np.interp(xs, np.arange(terrain.N), col) for col in hi.T]).T
    dz = np.hypot(*np.gradient(hi * terrain.ELEV, 2 * terrain.HALF / n))
    detail = _noise(n, 9, 1.8)
    forest = np.clip((hi - 0.12) * 4 + (detail - 0.5) * 1.5, 0, 1)
    rock = np.clip((dz - 0.75) * 2.0 + (detail - 0.5), 0, 1)
    col = _mix(np.clip(detail * 1.2, 0, 1), (0.30, 0.42, 0.18), (0.42, 0.50, 0.24))  # meadow
    col = _mix(forest, col, _mix(detail, (0.13, 0.24, 0.11), (0.20, 0.31, 0.14)))  # forest
    col = _mix(rock, col, _mix(detail, (0.40, 0.38, 0.34), (0.56, 0.54, 0.50)))  # rock
    x, y = np.meshgrid(np.linspace(-terrain.HALF, terrain.HALF, n), np.linspace(-terrain.HALF, terrain.HALF, n))
    r = np.hypot((x - terrain.PAD_CENTER[0]) / terrain.PAD_RADII[0], (y - terrain.PAD_CENTER[1]) / terrain.PAD_RADII[1])
    pad = np.clip((1.05 - r) * 6, 0, 1) * (0.6 + 0.4 * detail)
    col = _mix(pad, col, _mix(detail, (0.47, 0.41, 0.32), (0.60, 0.54, 0.44)))  # graded earth
    return _save(col[::-1], "terrain")  # image rows run top (north) to bottom


def conifer_obj(scale: float, name: str) -> Path:
    """A low-poly conifer: trunk plus three stacked cones (single convex pieces are not needed: visual only)."""
    sides, verts, faces = 9, [], []

    def cone(z0, z1, r, cap=True):
        base = len(verts)
        for k in range(sides):
            a = 2 * np.pi * k / sides
            verts.append((r * np.cos(a), r * np.sin(a), z0))
        verts.append((0, 0, z1))
        top = len(verts) - 1
        if cap:
            verts.append((0, 0, z0))
        for k in range(sides):
            a, b = base + k, base + (k + 1) % sides
            faces.append((a, b, top))
            if cap:
                faces.append((b, a, top + 1))

    cone(0.0, 2.0, 0.18)  # trunk
    for z0, z1, r in ((1.2, 5.0, 1.9), (2.8, 6.6, 1.45), (4.4, 8.2, 0.95)):
        cone(z0, z1, r)
    GEN.mkdir(parents=True, exist_ok=True)
    path = GEN / f"{name}_{VERSION}.obj"
    if not path.exists():
        lines = [f"v {x * scale:.3f} {y * scale:.3f} {z * scale:.3f}" for x, y, z in verts]
        lines += [f"f {a + 1} {b + 1} {c + 1}" for a, b, c in faces]
        path.write_text("\n".join(lines))
    return path
