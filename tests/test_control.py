import numpy as np

from towersim.control.interface import Pose
from towersim.control.sim_backend import SimArm, SimWorld
from towersim.scene.builder import member_b_target
from towersim.tasks.skills import TOOL_DOWN


def test_ik_reaches_pick_and_place_and_servo_tracks():
    w = SimWorld(with_site=False)
    arm = SimArm(w)
    pick = w.data.body("member_B").xpos.copy()
    for p in (pick + [0, 0, 0.25], member_b_target(w.cfg) + [0, 0, 0.25]):
        assert arm.move_tcp(Pose(p, TOOL_DOWN), 2.0)
        assert np.linalg.norm(arm.tcp_pose().pos - p) < 0.002  # 2 mm, no payload


def test_dropping_the_member_falls_under_gravity():
    """Sanity: the member is a free dynamic body, not attached to anything."""
    w = SimWorld(with_site=False)
    adr = w.model.joint("member_B_free").qposadr[0]
    w.data.qpos[adr + 2] += 0.5
    w.step(int(0.2 / w.model.opt.timestep))
    v = w.data.qvel[w.model.joint("member_B_free").dofadr[0] + 2]
    assert v < -1.5  # ~ -g * 0.2 s
