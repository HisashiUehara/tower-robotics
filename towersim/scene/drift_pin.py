"""Fastening robot: a 3-axis Cartesian unit that drives a tapered drift pin.

Mounted on a frame over the lap joint. x/y carriages are position servos
with a finite lateral stiffness (cfg.pin.xy_stiffness); the z carriage is a
position servo whose force is capped at cfg.pin.push_force_n, so pushing
into a jammed hole stalls instead of teleporting through steel.
The pin itself is a convex mesh (cone frustum) plus a cylinder shank.
"""

from __future__ import annotations

import numpy as np

from towersim.config import CellConfig
from towersim.scene.holes import hole_centres_local

UNIT_Z = 1.40  # frame height (world)
TIP_LOCAL_Z = -0.20  # pin tip below the z carriage at q_z = 0
PIN_JOINTS = ("pin_x", "pin_y", "pin_z")
NO_COLLIDE = 'contype="0" conaffinity="0"'


def pin_home_xy(cfg: CellConfig) -> tuple[float, float]:
    ax, ay = cfg.layout.member_a_center
    return ax + hole_centres_local(cfg, "A")[0], ay


def taper_mesh(cfg: CellConfig, n: int = 20) -> str:
    p = cfg.pin
    pts = []
    for r, z in ((p.tip_radius, TIP_LOCAL_Z), (p.radius, TIP_LOCAL_Z + p.taper_length)):
        for k in range(n):
            a = 2 * np.pi * k / n
            pts += [r * np.cos(a), r * np.sin(a), z]
    return f'<mesh name="drift_taper" vertex="{" ".join(f"{v:.5f}" for v in pts)}"/>'


def pin_unit_body(cfg: CellConfig) -> str:
    p = cfg.pin
    hx, hy = pin_home_xy(cfg)
    shank_lo = TIP_LOCAL_Z + p.taper_length
    shank_hi = shank_lo + p.shank_length
    return f"""
    <body name="pin_frame" pos="{hx} {hy} 0">
      <geom type="box" size="0.03 0.03 {UNIT_Z / 2}" pos="0 0.32 {UNIT_Z / 2}" material="fastener" {NO_COLLIDE}/>
      <geom type="box" size="0.03 0.03 {UNIT_Z / 2}" pos="0 -0.32 {UNIT_Z / 2}" material="fastener" {NO_COLLIDE}/>
      <geom type="box" size="0.04 0.35 0.03" pos="0 0 {UNIT_Z + 0.03}" material="fastener" {NO_COLLIDE}/>
      <body name="pin_cx" pos="0 0 {UNIT_Z}">
        <joint name="pin_x" type="slide" axis="1 0 0" range="-0.08 0.08" damping="200" armature="2"/>
        <geom type="box" size="0.05 0.06 0.02" material="robot_dark" mass="3" {NO_COLLIDE}/>
        <body name="pin_cy">
          <joint name="pin_y" type="slide" axis="0 1 0" range="-0.08 0.08" damping="200" armature="2"/>
          <geom type="box" size="0.04 0.04 0.03" pos="0 0 -0.03" material="fastener" mass="2" {NO_COLLIDE}/>
          <body name="pin_cz">
            <joint name="pin_z" type="slide" axis="0 0 1" range="-0.62 0.05" damping="300" armature="2"/>
            <geom type="cylinder" size="0.025 0.05" pos="0 0 0.0" material="robot_dark" mass="2" {NO_COLLIDE}/>
            <geom name="pin_shank" type="cylinder" fromto="0 0 {shank_lo:.4f} 0 0 {shank_hi:.4f}" size="{p.radius}"
                  rgba="0.75 0.75 0.78 1" friction="{p.friction} 0.005 0.0001" condim="3" mass="0.25"/>
            <geom name="pin_taper" type="mesh" mesh="drift_taper" rgba="0.75 0.75 0.78 1"
                  friction="{p.friction} 0.005 0.0001" condim="3" mass="0.05"/>
            <site name="pin_tip" pos="0 0 {TIP_LOCAL_Z}" size="0.004" rgba="1 0.5 0 1" group="4"/>
          </body>
        </body>
      </body>
    </body>"""


def pin_actuators(cfg: CellConfig) -> str:
    k, f = cfg.pin.xy_stiffness, cfg.pin.push_force_n
    rows = [f'<position name="act_{j}" joint="{j}" kp="{k:.0f}" kv="{2 * np.sqrt(k * 8):.0f}" forcerange="-3000 3000"/>'
            for j in ("pin_x", "pin_y")]
    rows.append(f'<position name="act_pin_z" joint="pin_z" kp="40000" kv="1500" forcerange="{-f} {f}"/>')
    return "\n    ".join(rows)


def pin_unit_robot_excludes() -> str:
    """The gripper never touches the pin unit; keep it out of the contact search."""
    return "".join(f'<exclude body1="pin_cz" body2="{b}"/>' for b in ("finger_l", "finger_r", "link6"))
