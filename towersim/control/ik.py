"""Damped-least-squares inverse kinematics on a scratch MjData."""

from __future__ import annotations

import mujoco
import numpy as np

from towersim.control.interface import Pose


def rot_error(r_target: np.ndarray, r_current: np.ndarray) -> np.ndarray:
    """Axis-angle vector (world frame) rotating current onto target."""
    q = np.zeros(4)
    mujoco.mju_mat2Quat(q, (r_target @ r_current.T).ravel())
    if q[0] < 0:
        q = -q
    vec = np.zeros(3)
    mujoco.mju_quat2Vel(vec, q, 1.0)
    return vec


class IKSolver:
    def __init__(self, model: mujoco.MjModel, joint_names: tuple[str, ...], site: str = "tcp"):
        self.model = model
        self.data = mujoco.MjData(model)
        self.site_id = model.site(site).id
        self.qadr = np.array([model.joint(j).qposadr[0] for j in joint_names])
        self.dadr = np.array([model.joint(j).dofadr[0] for j in joint_names])
        self.lo = np.array([model.joint(j).range[0] for j in joint_names])
        self.hi = np.array([model.joint(j).range[1] for j in joint_names])

    def fk(self, q: np.ndarray) -> Pose:
        self.data.qpos[self.qadr] = q
        mujoco.mj_kinematics(self.model, self.data)
        mujoco.mj_comPos(self.model, self.data)
        return Pose(self.data.site_xpos[self.site_id].copy(), self.data.site_xmat[self.site_id].reshape(3, 3).copy())

    def solve(self, target: Pose, q_seed: np.ndarray, iters: int = 60, tol: float = 1e-4) -> tuple[np.ndarray, float]:
        """Returns (q, residual). Residual combines metres and radians."""
        q = q_seed.copy()
        jp, jr = np.zeros((3, self.model.nv)), np.zeros((3, self.model.nv))
        err_norm = np.inf
        for _ in range(iters):
            cur = self.fk(q)
            err = np.concatenate([target.pos - cur.pos, 0.5 * rot_error(target.rot, cur.rot)])
            err_norm = float(np.linalg.norm(err))
            if err_norm < tol:
                break
            mujoco.mj_jacSite(self.model, self.data, jp, jr, self.site_id)
            jac = np.vstack([jp[:, self.dadr], 0.5 * jr[:, self.dadr]])
            lam = 1e-3 + 0.05 * min(err_norm, 1.0)
            dq = jac.T @ np.linalg.solve(jac @ jac.T + lam * np.eye(6), err)
            q = np.clip(q + np.clip(dq, -0.2, 0.2), self.lo, self.hi)
        return q, err_norm
