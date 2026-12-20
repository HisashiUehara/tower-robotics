"""Angle-section members with real through-holes (collision, not just a marker).

Each member is an equal-leg angle (山形鋼). The bolted leg lies flat on the
lap face: on A it is the top leg (the other leg hangs down), on B the bottom
leg (the other leg stands up), so the two flat legs meet back to back.

MuJoCo collides convex shapes only, so the bolted leg is built from boxes:
plain segments between holes, and around each hole a 12-sided ring of thin
boxes (the hole wall) plus two filler blocks that keep the lap face flat.
The hole's inscribed radius is the real hole radius, so a pin or bolt
touching the wall feels the true clearance. The standing leg is one box.
"""

from __future__ import annotations

import numpy as np

from towersim.config import CellConfig

MAIN_GEOM = "geom_{name}"  # the segment the gripper pads are paired with (B) / main body (A)
PAD_HALF_HEIGHT = 0.03  # gripper pad, half height (robot_arm._gripper)


def grip_point(spec) -> np.ndarray:
    """Where the tool centre goes to pinch the standing leg (member frame).

    The pads close on the two faces of B's upright leg (12 mm apart), with the
    pad bottom 3 mm above the flat leg so they never ride on its edge.
    """
    hy, hz, t = spec.width / 2, spec.height / 2, spec.thickness
    return np.array([0.0, hy - t / 2, -hz + t + PAD_HALF_HEIGHT + 0.003])


def grip_width(spec) -> float:
    """Distance between the pads when they hold the member (the leg thickness)."""
    return spec.thickness


def hole_centres_local(cfg: CellConfig, which: str) -> list[float]:
    spec = cfg.member_a if which == "A" else cfg.member_b
    hx = spec.length / 2
    lap_x = (hx - cfg.layout.lap_length / 2) * (1 if which == "A" else -1)
    return [lap_x + dx for dx in cfg.bolt_x_offsets()]


def _segments(cfg: CellConfig, which: str) -> list[tuple[float, float]]:
    """x-intervals of plain box segments between hole zones."""
    spec = cfg.member_a if which == "A" else cfg.member_b
    hx, half_zone = spec.length / 2, cfg.hole.zone / 2
    cuts = sorted(hole_centres_local(cfg, which))
    edges = [-hx]
    for c in cuts:
        edges += [c - half_zone, c + half_zone]
    edges.append(hx)
    return [(edges[i], edges[i + 1]) for i in range(0, len(edges), 2)]


def _ring(cx: float, r: float, cfg: CellConfig, hy: float, hz: float, z: float, attrs: str, tag: str) -> list[str]:
    n, t, half_zone = cfg.hole.sides, cfg.hole.wall, cfg.hole.zone / 2
    tangential = r * np.tan(np.pi / n) * 1.25  # overlap at the corners so the wall is closed
    out = []
    for k in range(n):
        a = 2 * np.pi * k / n
        x, y = cx + (r + t / 2) * np.cos(a), (r + t / 2) * np.sin(a)
        out.append(f'<geom name="{tag}_w{k}" type="box" size="{t / 2:.5f} {tangential:.5f} {hz}" pos="{x:.5f} {y:.5f} {z:.5f}" '
                   f'euler="0 0 {a:.5f}" {attrs}/>')
    side = hy - (r + t)
    for s in (1, -1):
        out.append(f'<geom name="{tag}_f{"p" if s > 0 else "n"}" type="box" size="{half_zone:.5f} {side / 2:.5f} {hz}" '
                   f'pos="{cx:.5f} {s * (r + t + side / 2):.5f} {z:.5f}" {attrs}/>')
    return out


def section_centroid(cfg: CellConfig, which: str) -> tuple[float, float]:
    """(y, z) of the angle's centroid in the member frame."""
    spec = cfg.member_a if which == "A" else cfg.member_b
    _, hy, hz = spec.half
    t = spec.thickness
    flat_z = hz - t / 2 if which == "A" else -hz + t / 2
    leg_z = -t / 2 if which == "A" else t / 2
    a_flat, a_leg = spec.width * t, (spec.height - t) * t
    y = (a_flat * 0 + a_leg * (hy - t / 2)) / (a_flat + a_leg)
    z = (a_flat * flat_z + a_leg * leg_z) / (a_flat + a_leg)
    return y, z


def member_geoms(cfg: CellConfig, which: str, material: str) -> str:
    spec = cfg.member_a if which == "A" else cfg.member_b
    hx, hy, hz = spec.half
    t = spec.thickness
    r = cfg.bolt.hole_diameter / 2
    # steel on steel: stiff contact (same as the gripper pads). The default softer solref
    # let B creep ~0.3 mm/s sideways under the arm's seating push (MuJoCo friction is soft).
    attrs = (f'material="{material}" friction="0.5 0.01 0.001" condim="4" mass="0" '
             'solref="0.004 1" solimp="0.95 0.99 0.001"')
    flat_z = hz - t / 2 if which == "A" else -hz + t / 2  # the bolted leg, on the lap face
    leg_z = -t / 2 if which == "A" else t / 2  # the standing (A: hanging) leg
    geoms = []
    for x0, x1 in _segments(cfg, which):
        contains_centre = x0 <= 0.0 <= x1
        name = f' name="{MAIN_GEOM.format(name=spec.name)}"' if contains_centre else ""
        geoms.append(f'<geom{name} type="box" size="{(x1 - x0) / 2:.5f} {hy} {t / 2}" pos="{(x0 + x1) / 2:.5f} 0 {flat_z:.5f}" {attrs}/>')
    for i, cx in enumerate(hole_centres_local(cfg, which)):
        geoms += _ring(cx, r, cfg, hy, t / 2, flat_z, attrs, f"{which}_hole{i}")
    geoms.append(f'<geom name="leg_{spec.name}" type="box" size="{hx} {t / 2} {(spec.height - t) / 2:.5f}" '
                 f'pos="0 {hy - t / 2:.5f} {leg_z:.5f}" {attrs}/>')
    # explicit inertia of the angle about its centroid (holes ignored: < 1 % of the volume)
    m, l = spec.mass, spec.length
    cy, cz = section_centroid(cfg, which)
    a_flat, a_leg = spec.width * t, (spec.height - t) * t
    parts = [(a_flat, spec.width, t, 0.0, flat_z), (a_leg, t, spec.height - t, hy - t / 2, leg_z)]
    iyy_s = sum(a * h * h / 12 + a * (z - cz) ** 2 for a, _, h, _, z in parts) / (a_flat + a_leg)  # per unit area
    izz_s = sum(a * w * w / 12 + a * (y - cy) ** 2 for a, w, _, y, _ in parts) / (a_flat + a_leg)
    ixx = m * (iyy_s + izz_s)
    inertia = (ixx, m * (l * l / 12 + iyy_s), m * (l * l / 12 + izz_s))
    geoms.insert(0, f'<inertial pos="0 {cy:.5f} {cz:.5f}" mass="{m}" diaginertia="{inertia[0]:.6f} {inertia[1]:.6f} {inertia[2]:.6f}"/>')
    face_z = hz if which == "A" else -hz
    geoms += [f'<site name="hole_{which}{i}" pos="{cx:.4f} 0 {face_z}" size="0.009" rgba="1 0.1 0.1 1" group="4"/>'
              for i, cx in enumerate(hole_centres_local(cfg, which))]
    return "".join(geoms)
