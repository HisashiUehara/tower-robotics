"""Extension point for real hardware (Phase 7). Not implemented yet.

To drive a physical arm, implement the protocols in
towersim/control/interface.py — RobotArm, Perception, ForceSensing,
Fastener — on top of the vendor SDK or ROS 2 (e.g. MoveIt servo for
move_tcp, a gripper action server for set_gripper, a camera-based hole
detector for Perception.point). Then pass these objects into
towersim.tasks.skills.Cell instead of the Sim* classes; the skills, the
work plan JSON and the supervisor stay as they are.

Things the sim lets you ignore that a real backend must handle:
  * an emergency stop and a speed/force limit enforced below the planner
  * calibration: robot base -> work cell, camera -> robot (hand-eye)
  * latency: move_tcp must block until the motion is actually done
  * sensing that fails (hole not found) must surface as an exception,
    not as a silently wrong point
"""

from __future__ import annotations

from towersim.control.interface import Pose


class RealArm:
    """Skeleton. Every method raises until a backend is written."""

    def __init__(self, connection: str):
        self.connection = connection

    def joint_positions(self):
        raise NotImplementedError("connect a vendor SDK / ROS 2 joint_states here")

    def tcp_pose(self) -> Pose:
        raise NotImplementedError

    def move_tcp(self, target: Pose, duration: float) -> bool:
        raise NotImplementedError

    def set_gripper(self, opening: float, duration: float) -> None:
        raise NotImplementedError

    def gripper_opening(self) -> float:
        raise NotImplementedError

    def hold(self, duration: float) -> None:
        raise NotImplementedError
