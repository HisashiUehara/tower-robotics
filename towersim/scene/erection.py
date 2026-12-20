"""Tower erection by crane: the pre-assembled (地組) block of the next level
is lifted from the ground and set on the tower. VISUAL_ONLY (mocap bodies).

Ground assembly then crane erection is how lattice towers are built: the
robot cell does the ground-assembly joints; this shows where they end up.
"""

from __future__ import annotations

import numpy as np

from towersim.scene.scenery import VIS
from towersim.scene.tower import build_design

TOWER_POS = (17.0, 5.0)
CRANE_POS = (7.0, -7.0)
BOOM_ROOT = np.array([0.8, 0.0, 1.2])  # in the crane_upper frame
BOOM_LEN = 56.0
# luff the boom so its tip sits right over the tower centre
BOOM_ANG = float(np.arccos((np.hypot(TOWER_POS[0] - CRANE_POS[0], TOWER_POS[1] - CRANE_POS[1]) - BOOM_ROOT[0]) / BOOM_LEN))
UPPER_Z = 1.55
TIP_LOCAL = BOOM_ROOT + [BOOM_LEN * np.cos(BOOM_ANG), 0.0, BOOM_LEN * np.sin(BOOM_ANG)]
IDLE_LINE = 12.0  # hook rope length while idle (m)
SLING = 3.0  # hook to the top of the block
PICK_YAW_OFFSET = np.radians(-42)  # where the block waits, relative to the yaw that points at the tower


def level_span(level: int) -> tuple[float, float]:
    zs = [z for m in build_design().members if m.level == level for z in (m.p1[2], m.p2[2])]
    return min(zs), max(zs)


def tip_world(crane_xy, yaw: float) -> np.ndarray:
    c, s = np.cos(yaw), np.sin(yaw)
    x, y, z = TIP_LOCAL
    return np.array([crane_xy[0] + c * x - s * y, crane_xy[1] + s * x + c * y, UPPER_Z + z])


def tower_yaw(crane_xy, tower_xy) -> float:
    d = np.asarray(tower_xy) - np.asarray(crane_xy)
    return float(np.arctan2(d[1], d[0]))


def block_xml(level: int, crane_xy, tower_xy) -> str:
    """The next level's members as one mocap body, waiting on the ground."""
    if level > 6:
        return ""
    from towersim.scene.meshes import Mesh
    from towersim.scene.scenery import members_into, mesh_geom

    d = build_design()
    z0, z1 = level_span(level)
    h = z1 - z0
    steel, slings = members_into(Mesh(), d, [level], (0.0, 0.0, -z0)), Mesh()
    top_half = d.half_width(min(z1, d.body_height))
    for sx in (1, -1):  # four slings from the hook down to the top corners
        for sy in (1, -1):
            slings.prism((0, 0, h + SLING), (sx * top_half, sy * top_half, h), 0.025, sides=4)
    geoms = [mesh_geom("block_steel", steel, "tower_steel"), mesh_geom("block_slings", slings, "cable")]
    p = pick_point(crane_xy, tower_xy)
    return f'<body name="erect_block" mocap="true" pos="{p[0]:.2f} {p[1]:.2f} 0.05">{"".join(geoms)}</body>'


def pick_point(crane_xy, tower_xy) -> np.ndarray:
    return tip_world(crane_xy, tower_yaw(crane_xy, tower_xy) + PICK_YAW_OFFSET)[:2]


def hook_xml(crane_xy, tower_xy) -> str:
    tip = tip_world(crane_xy, tower_yaw(crane_xy, tower_xy))
    return f"""<body name="crane_hook" mocap="true" pos="{tip[0]:.2f} {tip[1]:.2f} {tip[2] - IDLE_LINE:.2f}">
      <geom name="hook_line" type="cylinder" size="0.03 {IDLE_LINE / 2}" pos="0 0 {IDLE_LINE / 2}" material="cable" {VIS}/>
      <geom type="box" size="0.32 0.2 0.45" pos="0 0 -0.3" material="safety_yellow" {VIS}/>
    </body>"""


_IDS: dict[int, tuple] = {}


def _ids(model) -> tuple:
    """(crane mocap id, hook mocap id or -1, hook-line geom id or -1), cached per model."""
    key = id(model)
    if key not in _IDS:
        crane = model.body("crane_upper").mocapid[0]
        try:
            hook, line = model.body("crane_hook").mocapid[0], model.geom("hook_line").id
        except KeyError:
            hook, line = -1, -1
        _IDS[key] = (crane, hook, line)
    return _IDS[key]


def place_crane(model, data, crane_xy, yaw: float, rope: float) -> np.ndarray:
    """Pose the crane (mocap) and hang the hook `rope` metres below the boom tip. Returns the hook point."""
    crane, hook_id, line = _ids(model)
    data.mocap_quat[crane] = [np.cos(yaw / 2), 0, 0, np.sin(yaw / 2)]
    hook = tip_world(crane_xy, yaw) - [0, 0, rope]
    if hook_id >= 0:
        data.mocap_pos[hook_id] = hook
        model.geom_size[line][1] = rope / 2
        model.geom_pos[line][2] = rope / 2
    return hook


class Erection:
    """Keyframed lift: swing to the block, hoist, slew to the tower, lower onto the stub."""

    DURATION = 16.0

    def __init__(self, model, level: int, crane_xy, tower_xy):
        self.m, self.level = model, level
        self.crane, self.tower = np.asarray(crane_xy, float), np.asarray(tower_xy, float)
        self.z0, self.z1 = level_span(level)
        self.yaw_t = tower_yaw(crane_xy, tower_xy)
        self.yaw_p = self.yaw_t + PICK_YAW_OFFSET
        self.lift_z = self.z0 + 4.0  # clear the stub of the tower by 4 m

    def __call__(self, model, data, t: float) -> np.ndarray:
        """Apply the pose at time t (s); returns the block's position."""
        sm = lambda a, b: float(np.clip((t - a) / (b - a), 0, 1)) ** 2 * (3 - 2 * float(np.clip((t - a) / (b - a), 0, 1)))
        tip_p = tip_world(self.crane, self.yaw_p)
        h = self.z1 - self.z0
        rope_down = tip_p[2] - (h + SLING + 0.05)  # hook at the slings with the block on the ground
        rope_up = tip_p[2] - (self.lift_z + h + SLING)
        yaw = self.yaw_p + (self.yaw_t - self.yaw_p) * sm(6.0, 11.0)
        rope = rope_down + (rope_up - rope_down) * sm(1.5, 6.0)
        rope += ((tip_p[2] - (self.z0 + h + SLING)) - rope_up) * sm(11.5, 15.0)
        if t < 1.5:  # the crane first swings over the block
            yaw0 = self.yaw_t
            yaw = yaw0 + (self.yaw_p - yaw0) * sm(0.0, 1.5)
            rope = IDLE_LINE + (rope_down - IDLE_LINE) * sm(0.0, 1.5)
        hook = place_crane(model, data, self.crane, yaw, rope)
        bid = model.body("erect_block").mocapid[0]
        if t >= 1.5:
            data.mocap_pos[bid] = hook - [0, 0, h + SLING]
        return data.mocap_pos[bid].copy()

    @property
    def place(self) -> np.ndarray:
        return np.array([self.tower[0], self.tower[1], self.z0])
