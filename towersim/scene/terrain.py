"""Procedural mountain terrain around a graded construction pad (VISUAL_ONLY)."""

from __future__ import annotations

import mujoco
import numpy as np

N = 241  # heightfield resolution
HALF = 90.0  # half extent (m)
ELEV = 34.0  # max elevation (m)
PAD_CENTER = (5.0, 0.0)
PAD_RADII = (26.0, 19.0)


def heights(seed: int = 7) -> np.ndarray:
    """Normalised [0, 1] heights, row = y, col = x. Pad area is exactly 0."""
    rng = np.random.default_rng(seed)
    xs = np.linspace(-HALF, HALF, N)
    x, y = np.meshgrid(xs, xs)
    r = np.hypot((x - PAD_CENTER[0]) / PAD_RADII[0], (y - PAD_CENTER[1]) / PAD_RADII[1])
    t = np.clip((r - 1.0) / 2.2, 0.0, 1.0)
    rise = t * t * (3 - 2 * t)  # smoothstep: gentle slopes from the pad edge up to the ridges
    h = np.zeros_like(x)
    for _ in range(6):
        k = rng.uniform(0.02, 0.07, size=2)
        ph = rng.uniform(0, 2 * np.pi, size=2)
        h += rng.uniform(0.3, 1.0) * np.sin(k[0] * x + ph[0]) * np.cos(k[1] * y + ph[1])
    h = (h - h.min()) / (h.max() - h.min())
    ridge = rise * (0.35 + 0.65 * h)
    ridge += 0.25 * np.clip(y / HALF, 0, 1) * rise  # higher range to the north
    return np.clip(ridge / ridge.max(), 0.0, 1.0)


def apply(model: mujoco.MjModel) -> None:
    hid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_HFIELD, "terrain")
    if hid < 0:
        return
    adr = model.hfield_adr[hid]
    model.hfield_data[adr : adr + N * N] = heights().ravel()
