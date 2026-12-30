"""Parametric lattice transmission tower (送電鉄塔) definition.

One definition feeds two outputs, so the two never drift apart:
  * MuJoCo geoms for the members already erected (static scenery)
  * a ShapeScript source of the complete design (-> STL via MulmoTerminal,
    loaded back into MuJoCo as a translucent "design ghost")

All units are metres, world frame Z-up, tower base centre at the origin
(the scene builder places it on site).

The numbers (sizes, member radii, erection order) live in a stage JSON file,
assets/stages/towers/standard_50m.json, so a stage can be swapped without code.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np

SPEC_PATH = Path(__file__).resolve().parents[2] / "assets" / "stages" / "towers" / "standard_50m.json"


@lru_cache(maxsize=None)
def _read_spec(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


def load_spec(path: Path | str = SPEC_PATH) -> dict:
    """The tower stage file (a fresh copy, safe to modify)."""
    return json.loads(_read_spec(str(path)))

Vec = tuple[float, float, float]


@dataclass(frozen=True)
class Member:
    """One straight steel member between two node points."""

    p1: Vec
    p2: Vec
    radius: float
    kind: str  # leg | horizontal | brace | midpanel | arm | arm_web | peak
    level: int  # erection level: 0 = first panel above the footing


@dataclass
class TowerDesign:
    base_width: float  # leg spacing at ground (m)
    waist_width: float  # leg spacing at the top of the body (m)
    body_height: float
    panels: int  # body panels = erection levels
    top_leg_height: float  # the top section's legs end here
    top_width_ratio: float  # leg spacing there, as a fraction of the waist
    peak_height: float
    arm_levels: tuple[float, ...]  # crossarm heights; one arm on each side per level
    arm_length: float  # from the waist face to the tip
    arm_post_height: float
    top_panel_heights: tuple[float, ...]  # tops of the panels above the waist (the last one is top_leg_height)
    arm_panels: int  # crossarm panels between the tower face and the tip (verticals = panels - 1)
    radius: dict[str, float]
    members: list[Member] = field(default_factory=list)

    def half_width(self, z: float) -> float:
        """Half the leg spacing at height z: the body tapers to the waist, the top section beyond it."""
        if z <= self.body_height:
            t = max(z / self.body_height, 0.0)
            return 0.5 * (self.base_width + (self.waist_width - self.base_width) * t)
        hw = self.waist_width / 2
        t = min((z - self.body_height) / (self.top_leg_height - self.body_height), 1.0)
        return hw * (1.0 + (self.top_width_ratio - 1.0) * t)


def _corners(half: float, z: float) -> list[Vec]:
    return [(half, half, z), (-half, half, z), (-half, -half, z), (half, -half, z)]


def _panel(d: TowerDesign, z0: float, z1: float, leg_radius: float, level: int) -> list[Member]:
    """One panel of the tower body: 4 legs, the 4 horizontals at its top, an X of braces on each face,
    and the 中マス材 (provisional K1: a diamond joining the midpoints of the 4 top horizontals; visual only)."""
    lo, hi = _corners(d.half_width(z0), z0), _corners(d.half_width(z1), z1)
    r = d.radius
    out: list[Member] = []
    for k in range(4):
        n = (k + 1) % 4
        out.append(Member(lo[k], hi[k], leg_radius, "leg", level))
        out.append(Member(hi[k], hi[n], r["horizontal"], "horizontal", level))
        out.append(Member(lo[k], hi[n], r["brace"], "brace", level))
        out.append(Member(lo[n], hi[k], r["brace"], "brace", level))
    mids = [tuple((a + b) / 2 for a, b in zip(hi[k], hi[(k + 1) % 4])) for k in range(4)]
    out += [Member(mids[k], mids[(k + 1) % 4], r["midpanel"], "midpanel", level) for k in range(4)]
    return out


def _body_panel(d: TowerDesign, i: int) -> list[Member]:
    z0, z1 = d.body_height * i / d.panels, d.body_height * (i + 1) / d.panels
    return _panel(d, z0, z1, d.radius["leg"], i)


def _arm(d: TowerDesign, z: float, sx: float, level: int) -> list[Member]:
    """One crossarm on the +x (sx=1) or -x face. Its roots sit on the tapering top-section legs."""
    h, h_post = d.half_width(z), d.half_width(z + d.arm_post_height)
    tip = (sx * (d.waist_width / 2 + d.arm_length), 0.0, z)
    post_top = (sx * h_post, 0.0, z + d.arm_post_height)
    chord, web = d.radius["arm_chord"], d.radius["arm_web"]
    return [
        Member((sx * h, h, z), tip, chord, "arm", level),
        Member((sx * h, -h, z), tip, chord, "arm", level),
        Member((sx * h, 0.0, z), post_top, web, "arm", level),
        Member(post_top, tip, web, "arm", level),
    ] + _arm_lattice(d, h, tip, post_top, level)


def _arm_lattice(d: TowerDesign, h: float, tip: Vec, post_top: Vec, level: int) -> list[Member]:
    """The crossarm's web: at each panel point a vertical from the hanger down to each chord and a
    strut between the chords; in each panel a diagonal from the hanger out to each chord and one
    across the bottom. Panel points split the chords evenly from the tower face to the tip."""
    n, r = d.arm_panels, d.radius["arm_web"]
    sx, z, x0 = (1.0 if tip[0] > 0 else -1.0), tip[2], h

    def chord(i: int, side: float) -> Vec:
        t = i / n
        return (sx * (x0 + (abs(tip[0]) - x0) * t), side * h * (1 - t), z)

    def hanger(i: int) -> Vec:
        if i == 0:
            return post_top
        x = abs(chord(i, 1.0)[0])
        s = (x - abs(post_top[0])) / (abs(tip[0]) - abs(post_top[0]))
        return (sx * x, 0.0, post_top[2] + (z - post_top[2]) * s)

    out: list[Member] = []
    for i in range(1, n):
        out += [Member(hanger(i), chord(i, side), r, "arm_web", level) for side in (1.0, -1.0)]
        out.append(Member(chord(i, 1.0), chord(i, -1.0), r, "arm_web", level))
    for i in range(n - 1):
        out += [Member(hanger(i), chord(i + 1, side), r, "arm_web", level) for side in (1.0, -1.0)]
        out.append(Member(chord(i, 1.0), chord(i + 1, -1.0), r, "arm_web", level))
    return out


def _top_section(d: TowerDesign) -> list[Member]:
    level = d.panels
    top = _corners(d.half_width(d.top_leg_height), d.top_leg_height)
    zs = (d.body_height, *d.top_panel_heights)
    out = [m for z0, z1 in zip(zs, zs[1:]) for m in _panel(d, z0, z1, d.radius["top_leg"], level)]
    for z in d.arm_levels:
        for sx in (1.0, -1.0):
            out += _arm(d, z, sx, level)
    out += [Member(top[k], (0.0, 0.0, d.peak_height), d.radius["peak"], "peak", level) for k in range(4)]
    return out


def design_from_spec(spec: dict, **overrides) -> TowerDesign:
    dims = {**spec["dimensions"], **overrides}
    dims["arm_levels"] = tuple(dims["arm_levels"])
    dims["top_panel_heights"] = tuple(dims["top_panel_heights"])
    return TowerDesign(**dims, radius=dict(spec["member_radius"]))


def build_design(spec: dict | None = None, **overrides) -> TowerDesign:
    d = design_from_spec(spec or load_spec(), **overrides)
    for i in range(d.panels):
        d.members.extend(_body_panel(d, i))
    d.members.extend(_top_section(d))
    return d


def to_shapescript(d: TowerDesign) -> str:
    """ShapeScript source of the full design (ShapeScript is Y-up).

    Each member is the hull of two spheres (a capsule), which avoids
    orientation maths and fuses cleanly at the nodes for STL export.
    """
    lines = [
        "// Generated by towersim.scene.tower.to_shapescript — do not edit by hand",
        "// Units: metres (export with unitScale 1000 for mm). Y is up in ShapeScript.",
        "detail 8",
        "color 0.62 0.66 0.70",
        "metallicity 0.6",
        "roughness 0.4",
    ]
    for m in d.members:
        a, b = np.round(m.p1, 3), np.round(m.p2, 3)
        dia = round(2 * m.radius, 3)
        lines += [
            "hull {",
            f"    sphere {{\n        position {a[0]} {a[2]} {-a[1]}\n        size {dia}\n    }}",
            f"    sphere {{\n        position {b[0]} {b[2]} {-b[1]}\n        size {dia}\n    }}",
            "}",
        ]
    return "\n".join(lines) + "\n"
