"""The 3D site for the 基礎＋1段目 slice. VISUAL_ONLY: every moving thing is a mocap body.

Reuses the mountain terrain, forest, the existing line and the crawler crane of
the main scene; adds the four footings, the 16 members of the first panel, two
autonomous vehicles, two high-place robots and the stock / laydown yards.
"""

from __future__ import annotations

import mujoco
import numpy as np

from towersim.scene import erection, scenery, terrain
from towersim.scene.erection import CRANE_POS, TOWER_POS
from towersim.site.model import LOAD_XY, NARROW, ROUTE, ROUTE_S, STUB_TOP, Part, corner, level1_midpanel, level1_parts, route_point

VIS = scenery.VIS
HIDE = np.array([0.0, 0.0, -30.0])
TOWER = np.array([TOWER_POS[0], TOWER_POS[1], 0.0])
YARD = np.array([1.0, 3.6])  # laydown yard centre (world)
STOCK = LOAD_XY + np.array([0.0, 3.2])
FLANGE_T = 0.012
DECK_Z = 0.78  # top of an AGV deck


def _angle_geoms(length: float, w: float, material: str) -> str:
    t, h = FLANGE_T, length / 2
    return (f'<geom type="box" size="{h:.3f} {w / 2:.3f} {t / 2}" pos="0 {w / 2:.3f} {t / 2}" material="{material}" {VIS}/>'
            f'<geom type="box" size="{h:.3f} {t / 2} {w / 2:.3f}" pos="0 {t / 2} {w / 2:.3f}" material="{material}" {VIS}/>')


def _footing(k: int) -> str:
    """逆T字基礎: base slab + pedestal, as one mocap body that rises out of the pit when poured."""
    return (f'<body name="footing{k}" mocap="true" pos="0 0 -30">'
            f'<geom type="box" size="1.3 1.3 0.3" pos="0 0 -1.9" material="concrete" {VIS}/>'
            f'<geom type="box" size="0.55 0.55 0.95" pos="0 0 -0.65" material="concrete" {VIS}/>'
            f'<geom type="box" size="0.6 0.6 0.04" pos="0 0 0.27" material="concrete" {VIS}/></body>')


def _pit(k: int) -> str:
    c = TOWER[:2] + corner(k)
    return (f'<body name="pit{k}" mocap="true" pos="{c[0]:.2f} {c[1]:.2f} 0">'
            f'<geom type="box" size="1.45 1.45 0.012" pos="0 0 0.012" rgba="0.20 0.15 0.10 1" {VIS}/>'
            f'<geom type="box" size="1.6 0.12 0.18" pos="0 1.72 0.15" rgba="0.42 0.33 0.22 1" {VIS}/>'
            f'<geom type="box" size="1.6 0.12 0.18" pos="0 -1.72 0.15" rgba="0.42 0.33 0.22 1" {VIS}/>'
            f'<geom type="box" size="0.12 1.6 0.18" pos="1.72 0 0.15" rgba="0.42 0.33 0.22 1" {VIS}/>'
            f'<geom type="box" size="0.12 1.6 0.18" pos="-1.72 0 0.15" rgba="0.42 0.33 0.22 1" {VIS}/></body>')


def _agv(i: int) -> str:
    wheels = "".join(
        f'<geom type="cylinder" size="0.32 0.12" pos="{x} {y} 0.32" euler="1.5708 0 0" material="robot_dark" {VIS}/>'
        for x in (-2.3, 0.0, 2.3) for y in (-1.05, 1.05))
    return (f'<body name="agv{i}" mocap="true" pos="0 0 -30">'
            f'<geom type="box" size="3.0 1.0 0.22" pos="0 0 0.56" material="agv" {VIS}/>'
            f'<geom type="box" size="0.5 0.9 0.35" pos="2.55 0 0.95" material="robot_dark" {VIS}/>'
            f'<geom type="box" size="0.1 0.1 0.12" pos="2.7 0 1.42" rgba="0.1 0.9 0.3 1" {VIS}/>'
            f'<geom type="box" size="0.05 0.95 0.04" pos="3.05 0 0.6" rgba="0.95 0.8 0.1 1" {VIS}/>'
            f'{wheels}</body>')


def _robot(i: int) -> str:
    """A high-place robot: clamps to the leg and reaches the joint with a nut-runner arm."""
    return (f'<body name="robot{i}" mocap="true" pos="0 0 -30">'
            f'<geom type="box" size="0.22 0.22 0.3" material="robot_orange" {VIS}/>'
            f'<geom type="capsule" fromto="0 0 0.2 0.35 0 0.45" size="0.06" material="robot_dark" {VIS}/>'
            f'<geom type="capsule" fromto="0.35 0 0.45 0.62 0 0.2" size="0.05" material="robot_orange" {VIS}/>'
            f'<geom type="cylinder" size="0.07 0.08" pos="0.66 0 0.14" material="robot_dark" {VIS}/>'
            f'<geom type="box" size="0.05 0.05 0.05" pos="0 0 0.34" rgba="0.1 0.9 0.3 1" {VIS}/></body>')


def _yards() -> str:
    out = []
    for y in (2.0, 3.5, 5.1):  # dunnage under the laydown rows
        for x in (-3.2, 0.0, 3.2):
            out.append(f'<geom type="box" size="0.12 0.8 0.08" pos="{YARD[0] + x:.2f} {YARD[1] + y - 3.6:.2f} 0.08" material="bark" {VIS}/>')
    out.append(f'<geom type="box" size="5.4 3.2 0.01" pos="{YARD[0]} {YARD[1]} 0.01" material="gravel" {VIS}/>')
    for x in (-3.2, 0.0, 3.2):
        out.append(f'<geom type="box" size="0.12 1.8 0.08" pos="{STOCK[0] + x:.2f} {STOCK[1]:.2f} 0.08" material="bark" {VIS}/>')
    out.append(f'<geom type="box" size="5.6 2.4 0.01" pos="{STOCK[0]} {STOCK[1]} 0.01" material="gravel" {VIS}/>')
    for s in np.arange(0.0, ROUTE_S[-1], 1.0):  # the haul road
        p, yaw = route_point(s)
        w = 1.4 if NARROW[0] <= s <= NARROW[1] else 2.8
        col = 'rgba="0.55 0.52 0.48 1"' if NARROW[0] <= s <= NARROW[1] else 'material="gravel"'
        out.append(f'<geom type="box" size="0.55 {w:.2f} 0.006" pos="{p[0]:.2f} {p[1]:.2f} 0.012" euler="0 0 {yaw:.3f}" {col} {VIS}/>')
    a, _ = route_point(NARROW[0])
    b, _ = route_point(NARROW[1])
    for y in (-1.45, 1.45):  # rails of the single-lane bridge
        out.append(f'<geom type="capsule" fromto="{a[0]:.2f} {a[1] + y:.2f} 0.7 {b[0]:.2f} {b[1] + y:.2f} 0.7" size="0.04" material="safety_yellow" {VIS}/>')
    return '<body name="yards">' + "".join(out) + "</body>"


def build_site_mjcf() -> str:
    scenery.reset_meshes()
    parts = level1_parts()
    tip = erection.TIP_LOCAL
    world = "".join([
        f'<geom name="terrain" type="hfield" hfield="terrain" pos="0 0 -0.01" material="ground" {VIS}/>',
        scenery.forest(),
        scenery.existing_line(),
        f'<body name="crane_base" pos="{CRANE_POS[0]} {CRANE_POS[1]} 0">{scenery.crawler_geoms()}</body>',
        f'<body name="crane_upper" mocap="true" pos="{CRANE_POS[0]} {CRANE_POS[1]} {erection.UPPER_Z}">{scenery.crane_upper_geoms((tip[0], tip[2]))}</body>',
        f'<body name="hook" mocap="true" pos="0 0 -30"><geom type="box" size="0.32 0.22 0.42" material="safety_yellow" {VIS}/>'
        f'<geom type="cylinder" size="0.12 0.08" pos="0 0 -0.5" material="robot_dark" {VIS}/></body>',
        *(_pit(k) + _footing(k) for k in range(4)),
        *(f'<body name="stub{k}" mocap="true" pos="0 0 -30">{_angle_geoms(1.25, 0.24, "tower_steel")}</body>' for k in range(4)),
        *(f'<body name="m_{p.id}" mocap="true" pos="0 0 -30">{_angle_geoms(p.length, max(p.width, 0.09), "tower_steel")}</body>'
          for p in parts),
        *(f'<body name="mid{k}" mocap="true" pos="0 0 -30">{_angle_geoms(float(np.linalg.norm(b - a)), 0.09, "tower_steel")}</body>'
          for k, (a, b) in enumerate(level1_midpanel())),
        _agv(0), _agv(1), _robot(0), _robot(1),
        _yards(),
    ])
    return f"""<mujoco model="tower_site_level1">
  <compiler angle="radian" autolimits="true"/>
  <visual>
    <global offwidth="1280" offheight="720" azimuth="140" elevation="-25"/>
    <quality shadowsize="4096" offsamples="4"/>
    <map znear="0.002" zfar="6" haze="0.35" fogstart="0.9" fogend="3.5"/>
    <rgba fog="0.80 0.86 0.92 1" haze="0.86 0.90 0.94 1"/>
    <headlight ambient="0.42 0.43 0.45" diffuse="0.40 0.40 0.40" specular="0.1 0.1 0.1"/>
  </visual>
  <asset>
    {scenery.assets()}
    <material name="robot_orange" rgba="0.93 0.50 0.10 1" specular="0.5" shininess="0.6"/>
    <material name="robot_dark" rgba="0.16 0.17 0.19 1" specular="0.4" shininess="0.5"/>
    <material name="agv" rgba="0.20 0.42 0.62 1" specular="0.3"/>
    <hfield name="terrain" nrow="{terrain.N}" ncol="{terrain.N}" size="{terrain.HALF} {terrain.HALF} {terrain.ELEV} 1"/>
  </asset>
  <worldbody>
    <light name="sun" directional="true" pos="0 0 50" dir="-0.45 0.35 -1" diffuse="0.80 0.78 0.72" specular="0.3 0.3 0.3" castshadow="true"/>
    {world}
  </worldbody>
</mujoco>
"""


def load_site_model() -> mujoco.MjModel:
    model = mujoco.MjModel.from_xml_string(build_site_mjcf())
    terrain.apply(model)
    return model


# ---------------------------------------------------------------- posing
def quat_x_along(d: np.ndarray, roll_up: bool = True) -> np.ndarray:
    """Quaternion whose local x axis points along d (local z kept as close to up as possible)."""
    x = d / np.linalg.norm(d)
    ref = np.array([0.0, 0.0, 1.0]) if abs(x[2]) < 0.95 else np.array([1.0, 0.0, 0.0])
    y = np.cross(ref, x)
    y /= np.linalg.norm(y)
    z = np.cross(x, y)
    q = np.zeros(4)
    mujoco.mju_mat2Quat(q, np.column_stack([x, y, z]).ravel())
    return q


def yaw_quat(yaw: float) -> np.ndarray:
    return np.array([np.cos(yaw / 2), 0.0, 0.0, np.sin(yaw / 2)])


def slerp(a: np.ndarray, b: np.ndarray, t: float) -> np.ndarray:
    if np.dot(a, b) < 0:
        b = -b
    d = float(np.clip(np.dot(a, b), -1.0, 1.0))
    if d > 0.9995:
        q = a + (b - a) * t
    else:
        th = np.arccos(d)
        q = (np.sin((1 - t) * th) * a + np.sin(t * th) * b) / np.sin(th)
    return q / np.linalg.norm(q)


def final_pose(p: Part) -> tuple[np.ndarray, np.ndarray]:
    """World centre and orientation of an installed member."""
    return TOWER + (p.p1 + p.p2) / 2, quat_x_along(p.p2 - p.p1)


def midpanel_pose(k: int) -> tuple[np.ndarray, np.ndarray]:
    """World centre and orientation of the first panel's k-th 中マス材 (visual only)."""
    a, b = level1_midpanel()[k]
    return TOWER + (a + b) / 2, quat_x_along(b - a)


HORIZONTALS = [p.id for p in level1_parts() if p.kind == "horizontal"]


def stub_pose(k: int) -> tuple[np.ndarray, np.ndarray]:
    """The footing's stub angle: on the leg line, its top at STUB_TOP where the first leg splices on."""
    leg = level1_parts()[k]
    d = (leg.p2 - leg.p1) / np.linalg.norm(leg.p2 - leg.p1)
    return TOWER + leg.p1 - d * 0.625, quat_x_along(d)


def _slot(base: np.ndarray, i: int, p: Part, z: float) -> tuple[np.ndarray, np.ndarray]:
    return np.array([base[0], base[1] + i * 0.3, z]), np.array([1.0, 0, 0, 0])


ROW = {"leg": 2.0, "horizontal": 3.5, "brace": 4.6}


def yard_slot(p: Part, i: int) -> tuple[np.ndarray, np.ndarray]:
    return _slot(np.array([YARD[0], YARD[1] - 3.6 + ROW[p.kind] - 0.3]), i, p, 0.17)


def stock_slot(p: Part, i: int) -> tuple[np.ndarray, np.ndarray]:
    row = {"leg": -1.4, "horizontal": -0.2, "brace": 0.6}[p.kind]
    return _slot(np.array([STOCK[0], STOCK[1] + row]), i, p, 0.17)


def on_agv(xy: np.ndarray, yaw: float, i: int) -> tuple[np.ndarray, np.ndarray]:
    c, s = np.cos(yaw), np.sin(yaw)
    off = -0.6 + 0.3 * (i % 5)
    layer = i // 5
    return np.array([xy[0] - s * off - c * 0.3, xy[1] + c * off - s * 0.3, DECK_Z + 0.13 * layer]), yaw_quat(yaw)


class Poser:
    """Writes poses into data.mocap_*; ids are looked up once."""

    def __init__(self, model: mujoco.MjModel, data: mujoco.MjData):
        self.m, self.d = model, data
        mid = lambda name: int(model.body(name).mocapid[0])
        self.ids = {model.body(i).name: mid(model.body(i).name) for i in range(model.nbody) if model.body_mocapid[i] >= 0}
        self.yaw = erection.tower_yaw(CRANE_POS, TOWER_POS)

    def put(self, name: str, pos, quat=None) -> None:
        i = self.ids[name]
        self.d.mocap_pos[i] = pos
        if quat is not None:
            self.d.mocap_quat[i] = quat

    def hide(self, name: str) -> None:
        self.put(name, HIDE)

    def pos(self, name: str) -> np.ndarray:
        return self.d.mocap_pos[self.ids[name]].copy()

    def quat(self, name: str) -> np.ndarray:
        return self.d.mocap_quat[self.ids[name]].copy()

    def crane(self, yaw: float) -> np.ndarray:
        """Slew the crane; returns the boom tip."""
        self.yaw = yaw
        self.put("crane_upper", np.array([CRANE_POS[0], CRANE_POS[1], erection.UPPER_Z]), yaw_quat(yaw))
        return erection.tip_world(CRANE_POS, yaw)

    def tip(self) -> np.ndarray:
        return erection.tip_world(CRANE_POS, self.yaw)

    def forward(self) -> None:
        mujoco.mj_kinematics(self.m, self.d)
        mujoco.mj_camlight(self.m, self.d)  # without this light_xdir stays zero: no sun, no shadows


def yaw_to(xy) -> float:
    return erection.tower_yaw(CRANE_POS, xy)
