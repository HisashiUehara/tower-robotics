"""Builds the MJCF scene: mountain site + MVP work cell.

Two kinds of content, kept apart on purpose:
  * PHYSICAL (collides, has mass, is simulated): the robot arm, members
    A and B, the jig, the pick-up rack, the support stand.
  * SCENERY (contype=0, conaffinity=0, or mocap = kinematically driven):
    terrain, the partly erected tower, the design ghost, the crane, the AGV,
    the laydown yard. These are VISUAL_ONLY in the MVP.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from towersim.config import CellConfig
from towersim.scene import drift_pin, erection, robot_arm, scenery, terrain
from towersim.scene.erection import CRANE_POS, TOWER_POS
from towersim.scene.meshes import Mesh
from towersim.scene.holes import member_geoms
from towersim.scene.tower import build_design

ASSETS = Path(__file__).resolve().parents[2] / "assets"
TOWER_BUILT_LEVELS = 3  # levels already erected (of 7: six body panels + the top section)
NO_COLLIDE = 'contype="0" conaffinity="0"'


def lookat_xyaxes(eye, target) -> str:
    eye, target = np.asarray(eye, float), np.asarray(target, float)
    fwd = target - eye
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, [0, 0, 1.0])
    right /= np.linalg.norm(right)
    up = np.cross(right, fwd)
    return " ".join(f"{v:.4f}" for v in (*right, *up))


def _camera(name: str, eye, target, fovy: float = 45) -> str:
    return f'<camera name="{name}" pos="{eye[0]} {eye[1]} {eye[2]}" xyaxes="{lookat_xyaxes(eye, target)}" fovy="{fovy}"/>'


def _assets_xml(cfg: CellConfig, with_ghost: bool) -> str:
    ghost = f'<mesh name="tower_design" file="{ASSETS / "meshes" / "tower_design.stl"}"/>' if with_ghost else ""
    return f"""
  <asset>
    {scenery.assets()}
    <material name="ghost" rgba="0.55 0.80 1.0 0.06"/>
    <material name="robot_orange" rgba="0.93 0.50 0.10 1" specular="0.5" shininess="0.6"/>
    <material name="robot_dark" rgba="0.16 0.17 0.19 1" specular="0.4" shininess="0.5"/>
    <material name="pad" rgba="0.08 0.08 0.08 1"/>
    <material name="jig" rgba="0.85 0.75 0.20 1"/>
    <material name="agv" rgba="0.20 0.42 0.62 1" specular="0.3"/>
    <material name="fastener" rgba="0.30 0.36 0.40 1" specular="0.4"/>
    {drift_pin.taper_mesh(cfg)}
    <hfield name="terrain" nrow="{terrain.N}" ncol="{terrain.N}" size="{terrain.HALF} {terrain.HALF} {terrain.ELEV} 1"/>
    {ghost}
  </asset>"""


def _member_box(cfg: CellConfig, which: str) -> str:
    return member_geoms(cfg, which, "steel" if which == "A" else "steel_b")


def _bolts(cfg: CellConfig) -> str:
    """Bolt + nut visuals through the two flat legs. Hidden until fastening (VISUAL_ONLY)."""
    hx, _, hz = cfg.member_b.half
    t_b, t_a = cfg.member_b.thickness, cfg.member_a.thickness
    lap_x = -(hx - cfg.layout.lap_length / 2)
    r = cfg.bolt.diameter / 2
    head_z, under_a = -hz + t_b, -hz - t_a  # top of B's flat leg / underside of A's
    out = []
    for i, dx in enumerate(cfg.bolt_x_offsets()):
        x = lap_x + dx
        out.append(
            f'<geom name="bolt{i}" type="cylinder" fromto="{x:.4f} 0 {head_z + 0.010:.4f} {x:.4f} 0 {under_a - 0.022:.4f}" size="{r}" rgba="0.85 0.80 0.25 0" mass="0" {NO_COLLIDE}/>'
            f'<geom name="nut{i}" type="cylinder" fromto="{x:.4f} 0 {head_z:.4f} {x:.4f} 0 {head_z + 0.010:.4f}" size="{r * 1.8}" rgba="0.85 0.80 0.25 0" mass="0" {NO_COLLIDE}/>'
            f'<geom name="nut{i}_lo" type="cylinder" fromto="{x:.4f} 0 {under_a - 0.012:.4f} {x:.4f} 0 {under_a:.4f}" size="{r * 1.8}" rgba="0.85 0.80 0.25 0" mass="0" {NO_COLLIDE}/>'
        )
    return "".join(out)


def _pad_pairs(cfg: CellConfig) -> str:
    """Explicit pad<->member contacts so the pad's stiff solref is used as-is.

    With default solmix the member's softer default solref would be averaged
    in, which let the grasp creep ~20 mm during a fast transport.
    """
    mu = cfg.pad_friction
    out = []
    for f in ("finger_l", "finger_r"):
        out.append(f'<pair geom1="pad_{f}" geom2="geom_member_B" condim="4" friction="{mu} {mu} 0.02 0.001 0.001" '
                   'solref="0.004 1" solimp="0.95 0.99 0.001"/>')
        out.append(f'<pair geom1="pad_{f}" geom2="leg_member_B" condim="4" friction="{mu} {mu} 0.02 0.001 0.001" '
                   'solref="0.004 1" solimp="0.95 0.99 0.001"/>')
        out.append(f'<exclude body1="{f}" body2="member_B"/>')
    return "".join(out)


def member_b_target(cfg: CellConfig) -> np.ndarray:
    """Nominal centre of member B once lapped onto A (from the drawing)."""
    ax, ay = cfg.layout.member_a_center
    x = ax + cfg.member_a.length / 2 - cfg.layout.lap_length + cfg.member_b.length / 2
    z = cfg.layout.table_top_z + cfg.member_a.height + cfg.member_b.height / 2
    return np.array([x, ay, z])


def _work_cell(cfg: CellConfig) -> str:
    L = cfg.layout
    top = L.table_top_z
    ax, ay = L.member_a_center
    rx, ry = L.rack_center
    a_hz = cfg.member_a.height / 2
    b_far = member_b_target(cfg)[0] + cfg.member_b.length / 2 - 0.10
    stand_top = top + cfg.member_a.height
    return f"""
    <body name="work_pad" pos="0 0 0">
      <geom type="box" size="3.2 3.0 0.02" pos="0.3 0 0.0" material="gravel"/>
      <geom name="rack" type="box" size="0.75 0.16 {top / 2}" pos="{rx} {ry} {top / 2}" group="3" material="jig" friction="0.6 0.01 0.001"/>
      <geom name="jig_1" type="box" size="0.06 0.16 {top / 2}" pos="{ax - 0.45} {ay} {top / 2}" group="3" material="jig"/>
      <geom name="jig_2" type="box" size="0.06 0.16 {top / 2}" pos="{ax + 0.40} {ay} {top / 2}" group="3" material="jig"/>
      <geom name="support_stand" type="box" size="0.05 0.16 {stand_top / 2}" pos="{b_far} {ay} {stand_top / 2}" group="3" material="jig" friction="0.6 0.01 0.001"/>
      {scenery.rack_visual(cfg)}
      {scenery.stand_visual(ax - 0.45, ay, top, "jig_1_vis")}
      {scenery.stand_visual(ax + 0.40, ay, top, "jig_2_vis")}
      {scenery.stand_visual(b_far, ay, stand_top, "stand_vis")}
      {scenery.cell_props()}
    </body>
    <body name="member_A" pos="{ax} {ay} {top + a_hz}">
      {_member_box(cfg, "A")}
    </body>
    <body name="member_B" pos="{rx} {ry} {top + cfg.member_b.height / 2}">
      <freejoint name="member_B_free"/>
      {_member_box(cfg, "B")}
      <geom type="box" size="0.04 0.0006 0.025" pos="{cfg.member_b.length / 2 - 0.08} {cfg.member_b.width / 2 + 0.0006} 0.004" material="marking_red" {scenery.VIS}/>
      {_bolts(cfg)}
    </body>"""


def _tower_scenery(with_ghost: bool) -> str:
    d = build_design()
    tx, ty = TOWER_POS
    geoms = []
    for k, (sx, sy) in enumerate([(1, 1), (-1, 1), (-1, -1), (1, -1)]):
        h = d.base_width / 2
        geoms.append(f'<geom name="footing{k}" type="box" size="0.8 0.8 0.35" pos="{sx * h} {sy * h} 0.2" material="concrete" {NO_COLLIDE}/>')
    geoms.append(scenery.mesh_geom("tower_built", scenery.members_into(Mesh(), d, range(TOWER_BUILT_LEVELS)), "tower_steel"))
    if with_ghost:
        geoms.append(f'<geom name="tower_ghost" type="mesh" mesh="tower_design" material="ghost" {NO_COLLIDE}/>')
    return f'<body name="tower" pos="{tx} {ty} 0">{"".join(geoms)}</body>'


def _crane() -> str:
    cx, cy = CRANE_POS
    tip = erection.TIP_LOCAL
    return f"""
    <body name="crane_base" pos="{cx} {cy} 0">{scenery.crawler_geoms()}</body>
    <body name="crane_upper" mocap="true" pos="{cx} {cy} {erection.UPPER_Z}">{scenery.crane_upper_geoms((tip[0], tip[2]))}</body>
    {erection.hook_xml(CRANE_POS, TOWER_POS)}
    {erection.block_xml(TOWER_BUILT_LEVELS, CRANE_POS, TOWER_POS)}"""


def _agv_and_yard() -> str:
    stack = []
    for row in range(3):
        for col in range(4):
            stack.append(
                f'<geom type="box" size="1.5 0.05 0.05" pos="0 {col * 0.14:.2f} {0.05 + row * 0.1:.2f}" material="steel" {NO_COLLIDE}/>'
            )
    return f"""
    <body name="laydown_yard" pos="-7 -5 0.12">
      <geom type="box" size="1.8 0.9 0.06" pos="0 0.2 -0.06" material="frame_paint" {NO_COLLIDE}/>
      {"".join(stack)}
    </body>
    <body name="agv" mocap="true" pos="-5 -2 0">
      <geom type="box" size="0.75 0.45 0.16" pos="0 0 0.24" material="agv" {NO_COLLIDE}/>
      <geom type="cylinder" size="0.13 0.05" pos="0.5 0.47 0.13" euler="1.5708 0 0" material="robot_dark" {NO_COLLIDE}/>
      <geom type="cylinder" size="0.13 0.05" pos="-0.5 0.47 0.13" euler="1.5708 0 0" material="robot_dark" {NO_COLLIDE}/>
      <geom type="cylinder" size="0.13 0.05" pos="0.5 -0.47 0.13" euler="1.5708 0 0" material="robot_dark" {NO_COLLIDE}/>
      <geom type="cylinder" size="0.13 0.05" pos="-0.5 -0.47 0.13" euler="1.5708 0 0" material="robot_dark" {NO_COLLIDE}/>
      <geom type="box" size="0.08 0.08 0.15" pos="0.6 0 0.55" rgba="0.1 0.9 0.3 1" {NO_COLLIDE}/>
      <geom type="box" size="0.6 0.0375 0.0375" pos="-0.05 -0.12 0.44" material="steel" {NO_COLLIDE}/>
      <geom type="box" size="0.6 0.0375 0.0375" pos="-0.05 0.12 0.44" material="steel" {NO_COLLIDE}/>
    </body>"""


def build_mjcf(cfg: CellConfig | None = None, with_ghost: bool = True, with_site: bool = True) -> str:
    cfg = cfg or CellConfig()
    scenery.reset_meshes()  # baked meshes are registered while the bodies are written
    if with_ghost and not (ASSETS / "meshes" / "tower_design.stl").exists():
        with_ghost = False
    site = ""
    if with_site:
        site = (
            f'<geom name="terrain" type="hfield" hfield="terrain" pos="0 0 -0.01" material="ground" {NO_COLLIDE}/>'
            + _tower_scenery(with_ghost)
            + _crane()
            + _agv_and_yard()
            + scenery.forest()
            + scenery.existing_line()
        )
    else:
        site = '<geom name="floor" type="plane" size="10 10 0.1" material="gravel"/>'
    tgt = member_b_target(cfg)
    return f"""<mujoco model="tower_assembly_mvp">
  <compiler angle="radian" autolimits="true"/>
  <size memory="128M"/>  <!-- the holed members make many box-box contacts -->
  <option timestep="{cfg.timestep}" integrator="implicitfast" cone="elliptic" impratio="10" noslip_iterations="3"/>
  <visual>
    <global offwidth="1280" offheight="720" azimuth="140" elevation="-25"/>
    <quality shadowsize="4096" offsamples="4"/>
    <map znear="0.0003" zfar="4" haze="0.35" fogstart="0.6" fogend="2.5"/>  <!-- relative to model extent (~100 m with the site) -->
    <rgba fog="0.80 0.86 0.92 1" haze="0.86 0.90 0.94 1"/>
    <headlight ambient="0.30 0.31 0.33" diffuse="0.25 0.25 0.25" specular="0.1 0.1 0.1"/>
  </visual>
  {_assets_xml(cfg, with_ghost)}
  <worldbody>
    <light name="sun" directional="true" pos="0 0 50" dir="-0.45 0.35 -1" diffuse="0.62 0.60 0.55" specular="0.3 0.3 0.3" castshadow="false"/>
    <light name="cell_key" pos="3.5 -2.5 9" dir="-0.35 0.25 -1" cutoff="35" exponent="2" diffuse="0.45 0.44 0.40" specular="0.3 0.3 0.3" castshadow="true"/>
    {_camera("cell", (2.9, -2.4, 2.2), (0.45, 0.0, 0.7), 50)}
    {_camera("joint_detail", (0.75, 1.85, 1.05), (0.40, 1.10, 0.68), 38)}
    {_camera("pin_detail", (0.80, 1.52, 0.92), (0.36, 1.10, 0.69), 30)}
    {_camera("site", (-14.0, -24.0, 30.0), (7.0, 2.0, 10.0), 55)}
    <site name="target_B" pos="{tgt[0]:.4f} {tgt[1]:.4f} {tgt[2]:.4f}" size="0.012" rgba="0 0.6 1 0.6" group="4"/>
    {site}
    {_work_cell(cfg)}
    {robot_arm.arm_bodies(cfg)}
    {drift_pin.pin_unit_body(cfg)}
  </worldbody>
  <equality>
    {robot_arm.arm_equality()}
    <weld name="bolted_joint" body1="member_A" body2="member_B" active="false" solref="0.004 1" solimp="0.95 0.99 0.001"/>
  </equality>
  <contact>
    {_pad_pairs(cfg)}
    <exclude body1="member_A" body2="work_pad"/>
    {drift_pin.pin_unit_robot_excludes()}
  </contact>
  <actuator>
    {robot_arm.arm_actuators(cfg)}
    {drift_pin.pin_actuators(cfg)}
  </actuator>
</mujoco>
"""
