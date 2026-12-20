"""MuJoCo implementation of the robot / perception / force / fastener interfaces."""

from __future__ import annotations

from collections.abc import Callable

import mujoco
import numpy as np

from towersim.config import CellConfig
from towersim.control.ik import IKSolver
from towersim.control.interface import Pose
from towersim.scene import builder, erection
from towersim.scene.loader import load_model
from towersim.scene.robot_arm import FINGERS, JOINTS

CONTROL_HZ = 100.0
SEED_Q = np.array([0.0, 0.5, 1.3, 0.0, 1.3, 0.0])


def min_jerk(s: float) -> float:
    s = min(max(s, 0.0), 1.0)
    return 10 * s**3 - 15 * s**4 + 6 * s**5


def slerp_rot(r0: np.ndarray, r1: np.ndarray, s: float) -> np.ndarray:
    q0, q1, q = np.zeros(4), np.zeros(4), np.zeros(4)
    mujoco.mju_mat2Quat(q0, r0.ravel())
    mujoco.mju_mat2Quat(q1, r1.ravel())
    if np.dot(q0, q1) < 0:
        q1 = -q1
    ang = np.arccos(np.clip(np.dot(q0, q1), -1, 1))
    if ang < 1e-6:
        q = q1
    else:
        q = (np.sin((1 - s) * ang) * q0 + np.sin(s * ang) * q1) / np.sin(ang)
    m = np.zeros(9)
    mujoco.mju_quat2Mat(m, q / np.linalg.norm(q))
    return m.reshape(3, 3)


class SimWorld:
    """Owns model + data and advances time. Observers hook into `step`."""

    def __init__(self, cfg: CellConfig | None = None, with_site: bool = True):
        self.cfg = cfg or CellConfig()
        self.model = load_model(self.cfg, with_site=with_site)
        self.data = mujoco.MjData(self.model)
        self.observers: list[Callable[["SimWorld"], None]] = []
        self.has_scenery = with_site
        self.scenery_override: Callable[[mujoco.MjModel, mujoco.MjData], None] | None = None  # e.g. an erection cut-scene
        self._init_arm()
        mujoco.mj_forward(self.model, self.data)

    def _init_arm(self) -> None:
        for j, v in zip(JOINTS, SEED_Q):
            self.data.joint(j).qpos = v
            self.data.actuator("act_" + j).ctrl = v
        for f in FINGERS:
            self.data.joint(f).qpos = 0.07
        self.data.actuator("act_gripper").ctrl = 0.07

    def step(self, n: int = 1) -> None:
        for _ in range(n):
            self._k = getattr(self, "_k", 0) + 1
            if self.has_scenery and self._k % 8 == 0:  # kinematic scenery: 60 Hz is plenty
                (self.scenery_override or animate_scenery)(self.model, self.data)
            mujoco.mj_step(self.model, self.data)
            for obs in self.observers:
                obs(self)

    @property
    def time(self) -> float:
        return float(self.data.time)


_AGV: dict[int, int] = {}


def _agv_id(model: mujoco.MjModel) -> int:
    if id(model) not in _AGV:
        _AGV[id(model)] = model.body("agv").mocapid[0]
    return _AGV[id(model)]


def animate_scenery(model: mujoco.MjModel, data: mujoco.MjData) -> None:
    """Kinematic (mocap) motion of crane and AGV. VISUAL_ONLY."""
    t = data.time
    yaw = erection.tower_yaw(erection.CRANE_POS, erection.TOWER_POS) + 0.35 * np.sin(0.15 * t)
    erection.place_crane(model, data, erection.CRANE_POS, yaw, erection.IDLE_LINE)
    s = (0.04 * t) % 1.0
    path = np.array([[-6.0, -3.2], [-1.5, -3.2], [-1.5, -2.2], [-6.0, -2.2]])
    seg = int(s * 4)
    a, b = path[seg], path[(seg + 1) % 4]
    p = a + (b - a) * (s * 4 - seg)
    heading = np.arctan2(*(b - a)[::-1])
    mid = _agv_id(model)
    data.mocap_pos[mid] = [p[0], p[1], 0.02]
    data.mocap_quat[mid] = [np.cos(heading / 2), 0, 0, np.sin(heading / 2)]


class SimArm:
    def __init__(self, world: SimWorld):
        self.w = world
        m = world.model
        self.ik = IKSolver(m, JOINTS)
        self.qadr = self.ik.qadr
        self.act = np.array([m.actuator("act_" + j).id for j in JOINTS])
        self.vel_act = np.array([m.actuator("vel_" + j).id for j in JOINTS])
        self.finger_act = m.actuator("act_gripper").id
        self.finger_q = np.array([m.joint(f).qposadr[0] for f in FINGERS])
        self.q_cmd = world.data.qpos[self.qadr].copy()
        self.substeps = max(1, round(1.0 / (CONTROL_HZ * m.opt.timestep)))
        self.last_ik_residual = 0.0

    def joint_positions(self) -> np.ndarray:
        return self.w.data.qpos[self.qadr].copy()

    def tcp_pose(self) -> Pose:
        d, sid = self.w.data, self.ik.site_id
        return Pose(d.site_xpos[sid].copy(), d.site_xmat[sid].reshape(3, 3).copy())

    def commanded_pose(self) -> Pose:
        return self.ik.fk(self.q_cmd)

    def _command(self, q: np.ndarray, qd: np.ndarray | None = None) -> None:
        self.q_cmd = q
        self.w.data.ctrl[self.act] = q
        self.w.data.ctrl[self.vel_act] = 0.0 if qd is None else qd

    def move_tcp(self, target: Pose, duration: float) -> bool:
        start = self.commanded_pose()
        ticks = max(1, int(duration * CONTROL_HZ))
        q = self.q_cmd.copy()
        worst = 0.0
        for k in range(1, ticks + 1):
            s = min_jerk(k / ticks)
            waypoint = Pose(start.pos + s * (target.pos - start.pos), slerp_rot(start.rot, target.rot, s))
            q_prev = q
            q, res = self.ik.solve(waypoint, q, iters=20)
            worst = max(worst, res)
            self._command(q, (q - q_prev) * CONTROL_HZ)
            self.w.step(self.substeps)
        q, res = self.ik.solve(target, q, iters=100)
        self._command(q)
        self.last_ik_residual = res
        self.hold(0.3)
        return res < 1e-3 and worst < 5e-2

    def move_tcp_path(self, waypoints: list[Pose], duration: float) -> bool:
        """Smooth move through waypoints (min-jerk on arc length, no stops)."""
        pts = [self.commanded_pose()] + list(waypoints)
        seg = np.array([np.linalg.norm(b.pos - a.pos) for a, b in zip(pts, pts[1:])])
        cum = np.concatenate([[0.0], np.cumsum(seg)]) / max(seg.sum(), 1e-9)
        ticks = max(1, int(duration * CONTROL_HZ))
        q, worst = self.q_cmd.copy(), 0.0
        for k in range(1, ticks + 1):
            s = min_jerk(k / ticks)
            i = min(int(np.searchsorted(cum, s, side="right")) - 1, len(seg) - 1)
            u = (s - cum[i]) / max(cum[i + 1] - cum[i], 1e-9)
            a, b = pts[i], pts[i + 1]
            wp = Pose(a.pos + u * (b.pos - a.pos), slerp_rot(a.rot, b.rot, u))
            q_prev = q
            q, res = self.ik.solve(wp, q, iters=20)
            worst = max(worst, res)
            self._command(q, (q - q_prev) * CONTROL_HZ)
            self.w.step(self.substeps)
        q, res = self.ik.solve(pts[-1], q, iters=100)
        self._command(q)
        self.last_ik_residual = res
        self.hold(0.3)
        return res < 1e-3 and worst < 5e-2

    def stream_tcp(self, target: Pose, dt: float) -> float:
        """Streaming command for teleoperation: one IK step toward `target`.

        Does not advance time (the caller steps the world, as a real-time
        servo loop would). Returns the IK residual; above 5 mm the command
        is not sent (target out of reach), so the arm stays where it is.
        """
        q, res = self.ik.solve(target, self.q_cmd, iters=8)
        if res > 5e-3:
            return res
        self._command(q, (q - self.q_cmd) / dt)
        return res

    def set_gripper(self, opening: float, duration: float) -> None:
        self.w.data.ctrl[self.finger_act] = opening
        self.hold(duration)

    def gripper_opening(self) -> float:
        return float(np.mean(self.w.data.qpos[self.finger_q]))

    def hold(self, duration: float) -> None:
        self.w.step(max(1, int(duration / self.w.model.opt.timestep)))

    def set_compliance(self, scale: float, keep_torque: bool = True) -> None:
        """Change servo stiffness without a jump in torque (bumpless gain change).

        The servo was producing kp_old * (q_cmd - q). To keep exactly that
        torque at the switch, the command moves to q + (q_cmd - q) * old/new.
        Otherwise the holding torque would vanish and the arm would drift.
        """
        m = self.w.model
        if not hasattr(self, "_kp0"):
            self._kp0 = m.actuator_gainprm[self.act, 0].copy()
            self._scale = 1.0
        q = self.joint_positions()
        self._command(q + (self.q_cmd - q) * (self._scale / scale) if keep_torque else q)
        m.actuator_gainprm[self.act, 0] = self._kp0 * scale
        m.actuator_biasprm[self.act, 1] = -self._kp0 * scale
        self._scale = scale


class SimPinDriver:
    """MuJoCo driver for the drift-pin unit (towersim/scene/drift_pin.py)."""

    def __init__(self, world: SimWorld):
        self.w = world
        m = world.model
        self.act = {j: m.actuator("act_" + j).id for j in ("pin_x", "pin_y", "pin_z")}
        self.q = {j: m.joint(j).qposadr[0] for j in ("pin_x", "pin_y", "pin_z")}
        self.home = world.data.body("pin_frame").xpos[:2].copy()
        self.tip0_z = world.data.site("pin_tip").xpos[2] - world.data.qpos[self.q["pin_z"]]
        self.dt = m.opt.timestep

    def _ramp(self, joint: str, target: float, duration: float) -> None:
        d = self.w.data
        start = float(d.ctrl[self.act[joint]])
        n = max(1, int(duration / self.dt))
        for k in range(1, n + 1):
            d.ctrl[self.act[joint]] = start + (target - start) * min_jerk(k / n)
            self.w.step()

    def move_xy(self, x: float, y: float, duration: float) -> None:
        self._ramp("pin_x", x - self.home[0], duration)
        self._ramp("pin_y", y - self.home[1], duration * 0.5)

    def drive_to(self, tip_z: float, speed: float, on_sample=None, tol: float = 0.002) -> bool:
        """Ramp the z command down at `speed`. Stalled = force at its limit for 0.3 s."""
        d, m, a = self.w.data, self.w.model, self.act["pin_z"]
        limit = float(m.actuator_forcerange[a, 1])
        target_q = tip_z - self.tip0_z
        cmd, k, saturated = float(d.ctrl[a]), 0, 0
        while cmd > target_q:
            cmd = max(target_q, cmd - speed * self.dt)
            d.ctrl[a] = cmd
            self.w.step()
            k += 1
            if on_sample and k % 10 == 0:
                on_sample(self)
            saturated = saturated + 1 if -d.actuator_force[a] > 0.98 * limit else 0
            if saturated * self.dt > 0.3:  # pushing at full force and not moving: jammed
                d.ctrl[a] = d.qpos[self.q["pin_z"]]  # stop pushing
                return False
        self.w.step(int(0.3 / self.dt))
        return abs(d.qpos[self.q["pin_z"]] - target_q) < tol

    def retract(self, duration: float) -> None:
        self._ramp("pin_z", 0.0, duration)

    def tip(self) -> np.ndarray:
        return self.w.data.site("pin_tip").xpos.copy()

    def axial_force(self) -> float:
        """Net downward push on the pin (actuator force minus the weight it carries)."""
        m = self.w.model
        weight = float(m.body_subtreemass[m.body("pin_cz").id]) * -float(m.opt.gravity[2])
        return float(-self.w.data.actuator_force[self.act["pin_z"]]) + weight

    def lateral_force(self) -> np.ndarray:
        d = self.w.data
        return np.array([d.actuator_force[self.act["pin_x"]], d.actuator_force[self.act["pin_y"]]])


class SimPerception:
    """Ground-truth sensing with optional Gaussian noise (metres)."""

    def __init__(self, world: SimWorld, noise_std: float = 0.0, seed: int = 0):
        self.w = world
        self.noise = noise_std
        self.rng = np.random.default_rng(seed)

    def body_pose(self, name: str) -> Pose:
        b = self.w.data.body(name)
        return Pose(b.xpos.copy() + self._n(), b.xmat.reshape(3, 3).copy())

    def point(self, name: str) -> np.ndarray:
        return self.w.data.site(name).xpos.copy() + self._n()

    def _n(self) -> np.ndarray:
        return self.rng.normal(0, self.noise, 3) if self.noise > 0 else np.zeros(3)


class SimForce:
    def __init__(self, world: SimWorld):
        self.w = world

    def contact_force(self, body_a: str, body_b: str) -> float:
        m, d = self.w.model, self.w.data
        ids = {m.body(body_a).id, m.body(body_b).id}
        total = 0.0
        f6 = np.zeros(6)
        for i in range(d.ncon):
            c = d.contact[i]
            pair = {m.geom_bodyid[c.geom1], m.geom_bodyid[c.geom2]}
            if pair == ids:
                mujoco.mj_contactForce(m, d, i, f6)
                total += abs(f6[0])
        return total


class SimFastener:
    """SIMPLIFIED bolting: activates a weld constraint at the current pose."""

    def __init__(self, world: SimWorld, eq_name: str = "bolted_joint"):
        self.w = world
        self.eq = world.model.equality(eq_name).id

    def fasten(self, body_a: str, body_b: str) -> None:
        m, d = self.w.model, self.w.data
        a, b = d.body(body_a), d.body(body_b)
        rel_pos = a.xmat.reshape(3, 3).T @ (b.xpos - a.xpos)
        qa_inv, rel_q = np.zeros(4), np.zeros(4)
        mujoco.mju_negQuat(qa_inv, a.xquat)
        mujoco.mju_mulQuat(rel_q, qa_inv, b.xquat)
        m.eq_data[self.eq, 0:3] = 0.0
        m.eq_data[self.eq, 3:6] = rel_pos
        m.eq_data[self.eq, 6:10] = rel_q
        m.eq_data[self.eq, 10] = 1.0
        d.eq_active[self.eq] = 1
        for name in ("bolt0", "bolt1", "nut0", "nut1", "nut0_lo", "nut1_lo"):
            m.geom_rgba[m.geom(name).id, 3] = 1.0  # VISUAL_ONLY: show the bolts

    def is_fastened(self) -> bool:
        return bool(self.w.data.eq_active[self.eq])

    def constraint_force(self) -> np.ndarray:
        """Force (N) and torque (N·m) the weld transmits, from the solver."""
        d = self.w.data
        rows = [i for i in range(d.nefc) if d.efc_type[i] == mujoco.mjtConstraint.mjCNSTR_EQUALITY and d.efc_id[i] == self.eq]
        f = d.efc_force[rows] if rows else np.zeros(6)
        return np.asarray(f[:6]) if len(f) >= 6 else np.zeros(6)


class SimLoadRig:
    """Sim-only test harness: pushes on a member and reads the joint force."""

    def __init__(self, world: SimWorld, fastener: SimFastener):
        self.w = world
        self.fastener = fastener

    def apply_test_load(self, member: str, force: np.ndarray, duration: float = 1.0) -> dict:
        m, d = self.w.model, self.w.data
        bid = m.body(member).id
        far_end = d.body(member).xpos + d.body(member).xmat.reshape(3, 3) @ [self.w.cfg.member_b.length / 2, 0, 0]
        torque = np.cross(far_end - d.xipos[bid], force)
        d.xfrc_applied[bid] = np.concatenate([force, torque])
        steps = int(duration / m.opt.timestep)
        samples = []
        for k in range(steps):
            self.w.step()
            if k > steps // 2:
                samples.append(self.fastener.constraint_force())
        d.xfrc_applied[bid] = 0.0
        f = np.mean(samples, axis=0)
        pitch = self.w.cfg.layout.bolt_pitch
        shear = np.linalg.norm(f[:2]) / 2 + abs(f[5]) / pitch
        tension = abs(f[2]) / 2 + np.linalg.norm(f[3:5]) / pitch
        self.w.step(int(0.5 / m.opt.timestep))  # let it settle back
        return {"joint_force_N": np.round(f[:3], 1).tolist(), "joint_moment_Nm": np.round(f[3:], 1).tolist(),
                "per_bolt_shear_N": float(shear), "per_bolt_tension_N": float(tension)}
