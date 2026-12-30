"""Scenery and dressing (VISUAL_ONLY: no collision, no mass).

The physics cell keeps its simple collision shapes; they are put in geom
group 3, which the game and recorder do not draw. What you see is this
dressing, built to sit exactly on those collision surfaces.
"""

from __future__ import annotations

import numpy as np

from towersim.config import CellConfig
from towersim.scene import terrain, textures
from towersim.scene.meshes import Mesh
from towersim.scene.tower import anti_climb, build_design, step_bolts

VIS = 'contype="0" conaffinity="0" mass="0"'
HIDDEN_GROUP = 3  # collision-only geoms of the cell
LINE_X = -46.0  # an existing transmission line on the western ridge
LINE_TOWERS_Y = (-52.0, 48.0)


_MESHES: dict[str, object] = {}


def mesh_geom(name: str, mesh: Mesh, material: str, extra: str = "") -> str:
    """Register a baked mesh asset and return the geom that draws it."""
    if not mesh:
        return ""
    _MESHES[name] = mesh.write(name)
    return f'<geom name="{name}_g" type="mesh" mesh="{name}" material="{material}" {extra} {VIS}/>'


def mesh_assets() -> str:
    return "".join(f'<mesh name="{k}" file="{v}" inertia="shell"/>' for k, v in _MESHES.items())


def reset_meshes() -> None:
    _MESHES.clear()


def assets() -> str:
    t = textures
    trees = mesh_assets()
    return f"""
    <texture name="sky" type="skybox" builtin="gradient" rgb1="0.36 0.55 0.82" rgb2="0.86 0.90 0.94" width="512" height="512"/>
    <texture name="terrain" type="2d" file="{t.terrain_map()}"/>
    <texture name="gravel" type="2d" file="{t.gravel()}"/>
    <texture name="concrete" type="2d" file="{t.concrete()}"/>
    <texture name="galv" type="2d" file="{t.galvanized()}"/>
    <texture name="paint_grey" type="2d" file="{t.paint(11, (0.24, 0.29, 0.34), (0.32, 0.37, 0.42))}"/>
    <texture name="paint_yellow" type="2d" file="{t.paint(12, (0.80, 0.62, 0.10), (0.93, 0.74, 0.16))}"/>
    <material name="ground" texture="terrain" texrepeat="1 1" specular="0.05" shininess="0.05"/>
    <material name="gravel" texture="gravel" texrepeat="10 10" texuniform="true" specular="0.05"/>
    <material name="concrete" texture="concrete" texrepeat="2 2" texuniform="true" specular="0.1"/>
    <material name="steel" texture="galv" texrepeat="4 4" texuniform="true" specular="0.55" shininess="0.55"/>
    <material name="steel_b" texture="galv" texrepeat="4 4" texuniform="true" rgba="1 1 1 1" specular="0.55" shininess="0.55"/>
    <material name="tower_steel" texture="galv" texrepeat="1 1" specular="0.45" shininess="0.4"/>
    <material name="frame_paint" texture="paint_grey" texrepeat="2 2" texuniform="true" specular="0.3" shininess="0.3"/>
    <material name="safety_yellow" texture="paint_yellow" texrepeat="2 2" texuniform="true" specular="0.3"/>
    <material name="foliage" rgba="0.13 0.25 0.12 1" specular="0.02"/>
    <material name="foliage2" rgba="0.17 0.30 0.13 1" specular="0.02"/>
    <material name="bark" rgba="0.24 0.17 0.11 1" specular="0.02"/>
    <material name="cable" rgba="0.12 0.12 0.12 1" specular="0.4"/>
    <material name="insulator" rgba="0.55 0.62 0.68 1" specular="0.6" shininess="0.7"/>
    <material name="marking_red" rgba="0.78 0.12 0.10 1"/>
    <material name="cone_orange" rgba="0.95 0.36 0.06 1" specular="0.2"/>
    <material name="white" rgba="0.92 0.92 0.90 1" specular="0.2"/>
    <material name="container" rgba="0.18 0.36 0.52 1" specular="0.15"/>
    <material name="glass" rgba="0.25 0.35 0.42 1" specular="0.9" shininess="0.9"/>
    {trees}"""


def ground_z(x: float, y: float) -> float:
    h = terrain.heights()
    f = (np.array([x, y]) + terrain.HALF) / (2 * terrain.HALF) * (terrain.N - 1)
    c, r = np.clip(f, 0, terrain.N - 1.001)
    c0, r0 = int(c), int(r)
    tc, tr = c - c0, r - r0
    v = (h[r0, c0] * (1 - tc) * (1 - tr) + h[r0, c0 + 1] * tc * (1 - tr)
         + h[r0 + 1, c0] * (1 - tc) * tr + h[r0 + 1, c0 + 1] * tc * tr)
    return float(v * terrain.ELEV - 0.01)


def forest(count: int = 420, seed: int = 21) -> str:
    rng = np.random.default_rng(seed)
    crowns, trunks = (Mesh(), Mesh()), Mesh()
    placed, tries = 0, 0
    while placed < count and tries < count * 20:
        tries += 1
        x, y = rng.uniform(-terrain.HALF + 4, terrain.HALF - 4, 2)
        r = np.hypot((x - terrain.PAD_CENTER[0]) / terrain.PAD_RADII[0], (y - terrain.PAD_CENTER[1]) / terrain.PAD_RADII[1])
        if r < 1.6 or abs(x - LINE_X) < 7:  # keep the pad, its slopes and the line corridor clear
            continue
        z = ground_z(x, y)
        if z > 0.75 * terrain.ELEV:  # tree line
            continue
        k = rng.uniform(0.8, 1.35)
        base = np.array([x, y, z - 0.3])
        trunks.prism(base, base + [0, 0, 2.0 * k], 0.18 * k, sides=5)
        crown = crowns[rng.integers(2)]
        for z0, z1, rad in ((1.2, 3.8, 1.9), (2.8, 3.8, 1.45), (4.4, 3.8, 0.95)):
            crown.cone(base + [0, 0, z0 * k], z1 * k, rad * k)
        placed += 1
    return ('<body name="forest">' + mesh_geom("forest_a", crowns[0], "foliage") + mesh_geom("forest_b", crowns[1], "foliage2")
            + mesh_geom("forest_trunks", trunks, "bark") + "</body>")


def members_into(mesh: Mesh, design, levels, offset=(0.0, 0.0, 0.0)) -> Mesh:
    off = np.asarray(offset, float)
    for m in design.members:
        if m.level in levels:
            mesh.prism(np.array(m.p1) + off, np.array(m.p2) + off, m.radius * 0.8)
    return mesh


def existing_line() -> str:
    """Two finished towers and their conductors: the line this job extends."""
    d = build_design()
    hw = d.waist_width / 2
    steel, insul, cable, gear = Mesh(), Mesh(), Mesh(), Mesh()
    for y in LINE_TOWERS_Y:
        base = np.array([LINE_X, y, ground_z(LINE_X, y)])
        members_into(steel, d, range(d.panels + 1), base)
        climbing_into(gear, d, base)
        for z in d.arm_levels:
            for sx in (1, -1):
                x = sx * (hw + d.arm_length - 0.2)
                insul.prism(base + [x, 0, z], base + [x, 0, z - 2.4], 0.11, sides=8)
    ys = (-terrain.HALF, *LINE_TOWERS_Y, terrain.HALF)
    zs = [ground_z(LINE_X, y) for y in ys]
    zs[0], zs[-1] = zs[1], zs[2]
    for z_arm in d.arm_levels:
        for sx in (1, -1):
            x = LINE_X + sx * (hw + d.arm_length - 0.2)
            for (ya, za), (yb, zb) in zip(zip(ys, zs), list(zip(ys, zs))[1:]):
                _catenary(cable, x, ya, za + z_arm - 2.4, yb, zb + z_arm - 2.4, sag=3.5)
    return (mesh_geom("line_steel", steel, "tower_steel") + mesh_geom("line_climb", gear, "steel") + mesh_geom("line_insul", insul, "insulator")
            + mesh_geom("line_cable", cable, "cable"))


def climbing_into(mesh: Mesh, d, base) -> Mesh:
    """昇降設備 (決定54) of a finished tower: the step bolts, and the anti-climb device closed and locked —
    its frame, and the wire mesh of the skirt drawn as a 0.3 m grid of thin bars."""
    base = np.asarray(base, float)
    r = d.climbing["bolt_radius"]
    for b in step_bolts(d):
        mesh.prism(base + b["p1"], base + b["p2"], r, sides=4)
    a = anti_climb(d)
    for f in range(4):
        n = (f + 1) % 4
        i0, i1, o0, o1 = (base + np.asarray(p) for p in (a["inner"][f], a["inner"][n], a["outer"][f], a["outer"][n]))
        for p0, p1 in ((i0, i1), (o0, o1), (i0, o0)):
            mesh.prism(p0, p1, 0.025, sides=4)
        across = max(2, int(round(np.linalg.norm(i1 - i0) / 0.3)))
        for k in range(1, across):
            t = k / across
            mesh.prism(i0 + (i1 - i0) * t, o0 + (o1 - o0) * t, 0.006, sides=4)
        for k in range(1, 4):
            t = k / 4
            mesh.prism(i0 + (o0 - i0) * t, i1 + (o1 - i1) * t, 0.006, sides=4)
    return mesh


def _catenary(mesh: Mesh, x, ya, za, yb, zb, sag: float, n: int = 12) -> None:
    pts = [(x, ya + s * (yb - ya), za + s * (zb - za) - 4 * sag * s * (1 - s)) for s in np.linspace(0, 1, n + 1)]
    for a, b in zip(pts, pts[1:]):
        mesh.prism(a, b, 0.03, sides=4)


def lattice_into(mesh: Mesh, p0, p1, width: float, chord: float = 0.06, bays: int = 12) -> Mesh:
    """A square lattice boom between two points (4 chords + zig-zag lacing)."""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    ax = (p1 - p0) / np.linalg.norm(p1 - p0)
    u = np.cross(ax, [0, 0, 1.0])
    u = u / np.linalg.norm(u) if np.linalg.norm(u) > 1e-6 else np.array([0, 1.0, 0])
    v = np.cross(ax, u)
    corners = [(u + v), (u - v), (-u - v), (-u + v)]
    for c in corners:
        mesh.prism(p0 + c * width / 2, p1 + c * width / 2, chord)
    for i in range(bays):
        a, b = p0 + (p1 - p0) * i / bays, p0 + (p1 - p0) * (i + 1) / bays
        for k in range(4):
            mesh.prism(a + corners[k] * width / 2, b + corners[(k + 1) % 4] * width / 2, chord * 0.45, sides=4)
    return mesh


# ---------------------------------------------------------------- work-cell dressing
def rack_visual(cfg: CellConfig) -> str:
    """Two trestles and a top rail: the member rests on the rail (collision box hidden)."""
    rx, ry = cfg.layout.rack_center
    top = cfg.layout.table_top_z
    out = [f'<geom type="box" size="0.75 0.09 0.02" pos="{rx} {ry} {top - 0.02}" material="frame_paint" {VIS}/>']
    for dx in (-0.6, 0.6):
        for dy in (-0.13, 0.13):
            out.append(f'<geom type="box" size="0.03 0.03 {(top - 0.04) / 2:.3f}" pos="{rx + dx} {ry + dy} {(top - 0.04) / 2:.3f}" material="frame_paint" {VIS}/>')
        out.append(f'<geom type="box" size="0.035 0.16 0.02" pos="{rx + dx} {ry} {top - 0.06}" material="frame_paint" {VIS}/>')
        out.append(f'<geom type="box" size="0.05 0.2 0.015" pos="{rx + dx} {ry} 0.015" material="frame_paint" {VIS}/>')
    return "".join(out)


def stand_visual(x: float, y: float, top: float, name: str) -> str:
    """An H-section post with a cap plate, under a jig or the support stand."""
    h = top - 0.03
    return (f'<geom name="{name}_cap" type="box" size="0.07 0.13 0.015" pos="{x} {y} {top - 0.015}" material="frame_paint" {VIS}/>'
            f'<geom type="box" size="0.006 0.08 {h / 2:.3f}" pos="{x} {y} {h / 2:.3f}" material="safety_yellow" {VIS}/>'
            f'<geom type="box" size="0.06 0.006 {h / 2:.3f}" pos="{x} {y - 0.08} {h / 2:.3f}" material="safety_yellow" {VIS}/>'
            f'<geom type="box" size="0.06 0.006 {h / 2:.3f}" pos="{x} {y + 0.08} {h / 2:.3f}" material="safety_yellow" {VIS}/>'
            f'<geom type="box" size="0.12 0.16 0.012" pos="{x} {y} 0.012" material="frame_paint" {VIS}/>')


def cell_props() -> str:
    """Safety fence, cones, a site container and bolt boxes around the cell."""
    out = ['<geom type="box" size="1.0 1.0 0.012" pos="0 0 0.012" material="concrete" ' + VIS + '/>']
    fence = [(-2.6, -2.4), (3.2, -2.4), (3.2, 2.6), (-2.6, 2.6)]
    for (xa, ya), (xb, yb) in zip(fence, fence[1:] + fence[:1]):
        n = int(np.hypot(xb - xa, yb - ya) / 1.2)
        for i in range(n + 1):
            x, y = xa + (xb - xa) * i / n, ya + (yb - ya) * i / n
            out.append(f'<geom type="cylinder" size="0.025 0.5" pos="{x:.2f} {y:.2f} 0.5" material="safety_yellow" {VIS}/>')
        for z in (0.55, 0.95):
            out.append(f'<geom type="capsule" fromto="{xa} {ya} {z} {xb} {yb} {z}" size="0.012" material="safety_yellow" {VIS}/>')
    for x, y in ((2.6, -1.9), (2.6, 1.9), (-2.2, -1.9), (-1.8, 2.2), (1.5, -2.1)):
        out.append(f'<geom type="cylinder" size="0.16 0.015" pos="{x} {y} 0.015" material="cone_orange" {VIS}/>'
                   f'<geom type="capsule" fromto="{x} {y} 0.05 {x} {y} 0.45" size="0.06" material="cone_orange" {VIS}/>'
                   f'<geom type="cylinder" size="0.066 0.03" pos="{x} {y} 0.3" material="white" {VIS}/>')
    out.append(f'<geom type="box" size="1.2 3.0 1.3" pos="-5.2 4.5 1.3" material="container" {VIS}/>'
               f'<geom type="box" size="0.02 0.7 0.45" pos="-3.99 3.6 1.5" material="glass" {VIS}/>'
               f'<geom type="box" size="0.02 0.45 1.0" pos="-3.99 5.6 1.0" material="white" {VIS}/>')
    for i, (x, y) in enumerate(((-1.9, -1.4), (-1.9, -1.0))):
        out.append(f'<geom type="box" size="0.18 0.14 0.12" pos="{x} {y} 0.12" material="frame_paint" {VIS}/>')
    return "".join(out)


# ---------------------------------------------------------------- crane
def crane_upper_geoms(tip_xz: tuple[float, float]) -> str:
    tx, tz = tip_xz
    return f"""
      <geom type="box" size="2.6 1.6 0.75" pos="-1.2 0 0.8" material="safety_yellow" {VIS}/>
      <geom type="box" size="1.0 1.55 1.05" pos="-3.2 0 1.15" material="frame_paint" {VIS}/>
      <geom type="box" size="0.9 0.65 0.85" pos="1.6 1.05 1.25" material="safety_yellow" {VIS}/>
      <geom type="box" size="0.5 0.02 0.45" pos="2.2 1.05 1.45" euler="0 0.3 0" material="glass" {VIS}/>
      {mesh_geom("crane_boom", lattice_into(Mesh(), (0.8, 0, 1.2), (tx, 0, tz), 1.3, chord=0.08, bays=28), "safety_yellow")}
      <geom type="capsule" fromto="-3.6 0 2.2 {tx:.2f} 0 {tz:.2f}" size="0.03" material="cable" {VIS}/>
      <geom type="capsule" fromto="-1.0 0 1.6 -3.2 0 4.2" size="0.18" material="safety_yellow" {VIS}/>
      <geom type="capsule" fromto="-3.2 0 4.2 -3.6 0 2.2" size="0.12" material="safety_yellow" {VIS}/>
      <geom type="box" size="0.4 0.5 0.3" pos="{tx:.2f} 0 {tz:.2f}" material="safety_yellow" {VIS}/>"""


def crawler_geoms() -> str:
    out = []
    for y in (-2.0, 2.0):
        out.append(f'<geom type="box" size="3.3 0.62 0.5" pos="0 {y} 0.55" material="frame_paint" {VIS}/>')
        for x in np.linspace(-3.0, 3.0, 9):
            out.append(f'<geom type="box" size="0.12 0.64 0.06" pos="{x:.2f} {y} 1.03" material="cable" {VIS}/>')
    out.append(f'<geom type="cylinder" size="1.6 0.25" pos="0 0 1.25" material="frame_paint" {VIS}/>')
    return "".join(out)


# ---------------------------------------------------------------- robot dressing
def motor(pos: str, euler: str = "0 0 0", r: float = 0.075, h: float = 0.06) -> str:
    return f'<geom type="cylinder" size="{r} {h}" pos="{pos}" euler="{euler}" material="robot_dark" {VIS}/>'
