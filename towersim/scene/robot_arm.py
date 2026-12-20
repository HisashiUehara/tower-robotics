"""6-axis industrial-style arm with a force-limited parallel gripper (MJCF).

Kinematics: yaw / shoulder pitch / elbow pitch / wrist roll / wrist pitch /
tool roll, reach about 1.9 m. Links carry `gravcomp="1"` — this stands in
for the gravity compensation term a real servo drive applies; the payload
(the steel member) is NOT compensated, so carrying it loads the servos.
"""

from __future__ import annotations

from towersim.config import CellConfig

JOINTS = ("j1_yaw", "j2_shoulder", "j3_elbow", "j4_wrist_roll", "j5_wrist_pitch", "j6_tool_roll")
FINGERS = ("finger_l", "finger_r")
# (kp N·m/rad, kv N·m·s/rad, torque limit N·m) per joint
SERVO = ((40000, 4000, 3000), (60000, 6000, 4000), (40000, 4000, 3000), (8000, 400, 600), (8000, 400, 600), (4000, 200, 300))
LINK = {"base": 0.45, "column": 0.30, "upper": 0.85, "fore": 0.75, "wrist": 0.10, "tool": 0.10}
TCP_FROM_FLANGE = 0.18  # flange (j6) -> pad centre


def arm_bodies(cfg: CellConfig) -> str:
    bx, by, _ = cfg.layout.robot_base
    pad_fric = f"{cfg.pad_friction} 0.02 0.001"
    return f"""
    <body name="robot_pedestal" pos="{bx} {by} 0">
      <geom type="cylinder" size="0.22 {LINK['base']/2}" pos="0 0 {LINK['base']/2}" material="robot_dark"/>
      <geom type="box" size="0.34 0.34 0.02" pos="0 0 0.02" material="robot_dark" contype="0" conaffinity="0" mass="0"/>
      <geom type="cylinder" size="0.24 0.03" pos="0 0 {LINK['base'] - 0.03}" material="robot_orange" contype="0" conaffinity="0" mass="0"/>
      <body name="link1" pos="0 0 {LINK['base']}" gravcomp="1">
        <joint name="j1_yaw" axis="0 0 1" range="-3.0 3.0" armature="2" damping="5"/>
        <geom type="cylinder" size="0.17 {LINK['column']/2}" pos="0 0 {LINK['column']/2}" material="robot_orange" mass="60" contype="0" conaffinity="0"/>
        <body name="link2" pos="0 0 {LINK['column']}" gravcomp="1">
          <joint name="j2_shoulder" axis="0 1 0" range="-1.6 1.9" armature="2" damping="5"/>
          <geom type="capsule" fromto="0 0 0 0 0 {LINK['upper']}" size="0.11" material="robot_orange" mass="40" contype="0" conaffinity="0"/>
          <geom type="cylinder" size="0.15 0.13" euler="1.5708 0 0" material="robot_orange" contype="0" conaffinity="0" mass="0"/>
          <geom type="cylinder" size="0.10 0.07" pos="0 0.2 0" euler="1.5708 0 0" material="robot_dark" contype="0" conaffinity="0" mass="0"/>
          <geom type="box" size="0.035 0.115 {LINK['upper'] * 0.32:.3f}" pos="-0.08 0 {LINK['upper'] * 0.5:.3f}" material="robot_orange" contype="0" conaffinity="0" mass="0"/>
          <body name="link3" pos="0 0 {LINK['upper']}" gravcomp="1">
            <joint name="j3_elbow" axis="0 1 0" range="-0.3 2.7" armature="1" damping="5"/>
            <geom type="capsule" fromto="0 0 0 0 0 {LINK['fore']}" size="0.085" material="robot_orange" mass="25" contype="0" conaffinity="0"/>
            <geom type="cylinder" size="0.12 0.11" euler="1.5708 0 0" material="robot_orange" contype="0" conaffinity="0" mass="0"/>
            <geom type="cylinder" size="0.08 0.06" pos="0 -0.16 0" euler="1.5708 0 0" material="robot_dark" contype="0" conaffinity="0" mass="0"/>
            <geom type="cylinder" size="0.07 0.09" pos="0 0 -0.12" material="robot_dark" contype="0" conaffinity="0" mass="0"/>
            <body name="link4" pos="0 0 {LINK['fore']}" gravcomp="1">
              <joint name="j4_wrist_roll" axis="0 0 1" range="-3.1 3.1" armature="0.2" damping="5"/>
              <geom type="cylinder" size="0.07 0.05" pos="0 0 0.05" material="robot_dark" mass="5" contype="0" conaffinity="0"/>
              <body name="link5" pos="0 0 {LINK['wrist']}" gravcomp="1">
                <joint name="j5_wrist_pitch" axis="0 1 0" range="-2.2 2.2" armature="0.2" damping="5"/>
                <geom type="cylinder" size="0.06 0.05" euler="1.5708 0 0" material="robot_orange" mass="4" contype="0" conaffinity="0"/>
                <body name="link6" pos="0 0 {LINK['tool']}" gravcomp="1">
                  <joint name="j6_tool_roll" axis="0 0 1" range="-3.1 3.1" armature="0.1" damping="3"/>
                  {_gripper(pad_fric)}
                </body>
              </body>
            </body>
          </body>
        </body>
      </body>
    </body>"""


GRIP_CLOSE = -0.03  # "close" command below the joint stop: the squeeze saturates at the force limit even on a thin leg


def _gripper(pad_fric: str) -> str:
    finger = """
                  <body name="{n}" pos="0 0 0.05" gravcomp="1">
                    <joint name="{n}" type="slide" axis="0 {s}1 0" range="0 0.08" damping="40" armature="0.5"/>
                    <geom type="box" size="0.02 0.008 0.045" pos="0 {s}0.008 0.06" material="robot_dark" mass="0.3" contype="0" conaffinity="0"/>
                    <geom name="pad_{n}" type="box" size="0.035 0.006 0.03" pos="0 {s}0.006 0.13"
                          material="pad" friction="{f}" condim="4" mass="0.1" solref="0.004 1" solimp="0.95 0.99 0.001"/>
                  </body>"""
    return f"""<geom name="palm" type="box" size="0.05 0.11 0.025" pos="0 0 0.025" material="robot_dark" mass="2"/>
                  <site name="tcp" pos="0 0 {TCP_FROM_FLANGE}" size="0.008" rgba="0 1 0 1" group="4"/>
                  {finger.format(n='finger_l', s='', f=pad_fric)}
                  {finger.format(n='finger_r', s='-', f=pad_fric)}"""


def arm_actuators(cfg: CellConfig) -> str:
    rows = []
    # servo = P on position + D on velocity error: tau = kp (q_ref - q) + kv (qd_ref - qd).
    # Two actuators per joint; the controller feeds q_ref and the feed-forward qd_ref.
    for name, (kp, kv, lim) in zip(JOINTS, SERVO):
        rows.append(f'<position name="act_{name}" joint="{name}" kp="{kp}" forcerange="{-lim} {lim}" ctrlrange="-3.2 3.2"/>')
        rows.append(f'<velocity name="vel_{name}" joint="{name}" kv="{kv}" forcerange="{-lim} {lim}" ctrlrange="-5 5"/>')
    # one actuator drives both (mechanically synchronised) fingers. Virtual work:
    # F * dq = N * (dq_l + dq_r) = 2N * dq  ->  per-finger clamp force N = F / 2
    f = 2 * cfg.gripper_force_n
    rows.append(f'<position name="act_gripper" joint="finger_l" kp="40000" kv="400" forcerange="{-f} {f}" ctrlrange="{GRIP_CLOSE} 0.08"/>')
    return "\n    ".join(rows)


def arm_equality() -> str:
    """Rack-and-pinion style coupling: finger_r mirrors finger_l."""
    return '<joint name="finger_sync" joint1="finger_r" joint2="finger_l" polycoef="0 1 0 0 0" solref="0.002 1"/>'

