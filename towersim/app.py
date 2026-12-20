"""Wires the MuJoCo backend, skills and supervisor into a runnable MVP."""

from __future__ import annotations

from pathlib import Path

from towersim.ai.supervisor import TaskSupervisor, load_plan
from towersim.config import CellConfig
from towersim.control.sim_backend import (SimArm, SimFastener, SimForce, SimLoadRig, SimPerception,
                                          SimPinDriver, SimWorld)
from towersim.scene.builder import member_b_target
from towersim.tasks.skills import Cell

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PLAN = ROOT / "plans" / "mvp_lap_joint.json"
DRIFT_PLAN = ROOT / "plans" / "mvp_drift_pin.json"


def build(cfg: CellConfig | None = None, with_site: bool = True, sensor_noise: float = 0.0, seed: int = 0):
    world = SimWorld(cfg, with_site=with_site)
    fastener = SimFastener(world)
    cell = Cell(world.cfg, SimArm(world), SimPerception(world, sensor_noise, seed), SimForce(world), fastener,
                test_rig=SimLoadRig(world, fastener), pin=SimPinDriver(world))
    sup = TaskSupervisor(cell, lambda: world.time, {"member_B_target": member_b_target(world.cfg)})
    return world, cell, sup


def run(plan_path: Path = DEFAULT_PLAN, **kw):
    world, cell, sup = build(**kw)
    results = sup.run_plan(load_plan(plan_path))
    return world, sup, results
