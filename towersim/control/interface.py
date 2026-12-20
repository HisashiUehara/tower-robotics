"""Hardware-agnostic interfaces.

Skills and the AI supervisor talk ONLY to these protocols. The MuJoCo
backend implements them today; a real robot backend (ROS 2, a vendor SDK,
or a small desktop arm for Phase 7) implements the same methods later and
the task code does not change.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

import numpy as np


@dataclass
class Pose:
    pos: np.ndarray  # (3,) metres, world frame
    rot: np.ndarray  # (3, 3) rotation matrix, columns = tool axes in world

    def copy(self) -> "Pose":
        return Pose(self.pos.copy(), self.rot.copy())


class RobotArm(Protocol):
    def joint_positions(self) -> np.ndarray: ...
    def tcp_pose(self) -> Pose: ...
    def move_tcp(self, target: Pose, duration: float) -> bool:
        """Blocking Cartesian move. Returns False if IK/limits failed."""
    def stream_tcp(self, target: Pose, dt: float) -> float:
        """Non-blocking servo command (teleoperation, ~100 Hz). Returns IK residual (m)."""
    def set_gripper(self, opening: float, duration: float) -> None:
        """Opening per finger (m). 0 = fully closed (force limited)."""
    def gripper_opening(self) -> float: ...
    def hold(self, duration: float) -> None:
        """Keep the current command for `duration` seconds."""
    def set_compliance(self, scale: float) -> None:
        """Scale servo stiffness (1 = normal, <1 = yields to external force).
        Bumpless: the command is reset to the current pose first."""


class Perception(Protocol):
    """Where things are. Sim: ground truth (+ optional noise). Real: vision."""

    def body_pose(self, name: str) -> Pose: ...
    def point(self, name: str) -> np.ndarray:
        """A named feature point, e.g. a bolt hole centre."""


class ForceSensing(Protocol):
    def contact_force(self, body_a: str, body_b: str) -> float:
        """Total normal contact force between two bodies (N)."""


class Fastener(Protocol):
    def fasten(self, body_a: str, body_b: str) -> None: ...
    def is_fastened(self) -> bool: ...


class PinDriver(Protocol):
    """A unit that drives a tapered drift pin along -z."""

    def move_xy(self, x: float, y: float, duration: float) -> None: ...
    def drive_to(self, tip_z: float, speed: float, on_sample=None) -> bool:
        """Push the pin tip down to tip_z (force limited). False if it stalled."""
    def retract(self, duration: float) -> None: ...
    def tip(self) -> np.ndarray: ...
    def axial_force(self) -> float:
        """Force the unit is pushing with (N, + = downward)."""
    def lateral_force(self) -> np.ndarray:
        """Force on the pin carriage in x/y (N)."""
