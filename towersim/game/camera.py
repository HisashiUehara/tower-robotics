"""Camera rig: presets, a director that picks shots from what is happening, smooth moves."""

from __future__ import annotations

import mujoco
import numpy as np

from towersim.game.session import GameSession, Phase
from towersim.scene import erection

# name: (label, lookat or None = follow the tool, distance, azimuth, elevation)
PRESETS = {
    "follow": ("追従", None, 1.7, -150.0, -26.0),
    "joint": ("継手アップ", (0.35, 1.10, 0.70), 0.95, 200.0, -55.0),
    "cell": ("作業セル", (0.25, 0.0, 0.65), 4.2, 140.0, -24.0),
    "site": ("現場全景", (8.0, 0.0, 9.0), 40.0, 230.0, -20.0),
    "rack": ("ラック", (0.30, -1.25, 0.70), 1.6, -60.0, -32.0),
    "carry": ("搬送", None, 2.8, -150.0, -24.0),
    "carry_side": ("搬送", None, 2.8, 110.0, -22.0),
    "pin": ("ピン打込み", (0.36, 1.10, 0.74), 0.75, 150.0, -22.0),
}
AI_SHOTS = {
    "deliver_material": "cell", "grasp": "rack", "lift_and_transport": "carry_side", "align": "joint", "seat": "joint",
    "insert_bolts": "joint", "tighten": "joint", "release_and_retract": "cell", "inspect_joint": "cell",
    "drift_pin": "pin", "swing_align": "joint", "extract_pin": "pin", "lift_member": "joint",
}
KEYS = {"0": "auto", "1": "follow", "2": "joint", "3": "cell", "4": "site"}


def _wrap(a: float) -> float:
    return (a + 180.0) % 360.0 - 180.0


class CameraRig:
    def __init__(self, session: GameSession, mode: str = "follow"):
        self.s = session
        self.cam = mujoco.MjvCamera()
        self.mode = mode
        self.shot = "cell"
        self.user_orbit = (0.0, 0.0)  # mouse adjustments on top of the shot
        self.user_zoom = 1.0
        self._target = self._resolve(self._shot_name())
        self._apply(self._target, 1.0)

    @property
    def label(self) -> str:
        base = PRESETS[self.shot][0]
        return f"自動（{base}）" if self.mode == "auto" else base

    def set_mode(self, mode: str) -> None:
        self.mode, self.user_orbit, self.user_zoom = mode, (0.0, 0.0), 1.0

    def orbit(self, daz: float, del_: float) -> None:
        self.user_orbit = (self.user_orbit[0] + daz, float(np.clip(self.user_orbit[1] + del_, -40, 40)))

    def zoom(self, steps: float) -> None:
        self.user_zoom = float(np.clip(self.user_zoom * 0.9 ** steps, 0.2, 8.0))

    def _shot_name(self) -> str:
        return self._shot_name_for(self.mode)

    def _shot_name_for(self, mode: str) -> str:
        if mode != "auto":
            return mode if mode in PRESETS else self.shot
        s = self.s
        if s.current_skill in AI_SHOTS:
            return AI_SHOTS[s.current_skill]
        if s.busy and "ピン" in s.busy:
            return "pin"
        if s.phase in (Phase.CARRY, Phase.RESTING, Phase.FASTENED):
            g = s.guide()
            return "joint" if g["mode"] == "align" and max(np.linalg.norm(p) for p in g["points"]) < 0.3 else "carry"
        if s.phase == Phase.DONE:
            return "cell"
        return "follow"

    def _resolve(self, name: str) -> tuple:
        _, look, dist, az, el = PRESETS[name]
        if look is None:
            look = self.s.arm.tcp_pose().pos
        return np.array(look, float), dist, az, el

    def update(self, rate: float = 0.08) -> None:
        self.shot = self._shot_name()
        self._target = self._resolve(self.shot)
        self._apply(self._target, rate)

    def _apply(self, target: tuple, rate: float) -> None:
        look, dist, az, el = target
        az, el, dist = az + self.user_orbit[0], float(np.clip(el + self.user_orbit[1], -89, 10)), dist * self.user_zoom
        c = self.cam
        c.lookat[:] = c.lookat + rate * (look - c.lookat)
        c.distance += rate * (dist - c.distance)
        c.azimuth += rate * _wrap(az - c.azimuth)
        c.elevation += rate * (el - c.elevation)

    def snap(self) -> None:
        self._apply(self._resolve(self._shot_name()), 1.0)

    def look_at(self, look, dist: float, az: float, el: float, rate: float = 0.06) -> None:
        """Free shot for cut-scenes."""
        self._apply((np.asarray(look, float), dist, az, el), rate)

    def axes(self) -> tuple[np.ndarray, np.ndarray]:
        """Ground-plane forward and right of the current view (for WASD)."""
        az = np.radians(self.cam.azimuth)
        return np.array([np.cos(az), np.sin(az)]), np.array([np.sin(az), -np.cos(az)])


ERECTION_CAM = np.array([33.0, -15.0, 9.0])  # a clear spot on the pad, south-east of the tower


def erection_shot(block: np.ndarray) -> tuple:
    """From a fixed spot on the pad, keep both the flying block and the tower top in view."""
    tower_top = np.array([*erection.TOWER_POS, float(block[2]) + 4.0])
    look = 0.5 * (np.asarray(block, float) + tower_top) + [0, 0, 3.0]
    d = look - ERECTION_CAM
    dist = float(np.linalg.norm(d))
    return look, dist, float(np.degrees(np.arctan2(d[1], d[0]))), float(np.degrees(np.arcsin(d[2] / dist)))
