import numpy as np
import pytest

from towersim.ai.supervisor import load_plan
from towersim.app import DEFAULT_PLAN, build, run
from towersim.config import CellConfig
from towersim.verification import Evidence


@pytest.fixture(scope="module")
def nominal():
    return run(with_site=False)


def test_mvp_completes(nominal):
    world, sup, results = nominal
    assert len(results) == 9 and all(r.success for r in results), [(r.step_id, r.metrics) for r in results]


def test_evidence_labels(nominal):
    _, _, results = nominal
    ev = {r.step_id: r.evidence for r in results}
    assert ev["S1"] == Evidence.VISUAL
    for s in ("S2", "S3", "S4", "S5", "S8"):
        assert ev[s] == Evidence.PHYSICS
    for s in ("S6", "S7", "S9"):
        assert ev[s] == Evidence.SIMPLIFIED


def test_engineering_metrics(nominal):
    _, _, r = nominal
    m = {x.step_id: x.metrics for x in r}
    clearance = CellConfig().bolt.clearance * 1000
    assert m["S2"]["pad_normal_force_N"] == pytest.approx(800, rel=0.05)  # 2 x 400 N limit
    assert m["S3"]["grasp_slip_mm"] < 10
    assert max(m["S6"]["hole_offsets_mm"]) <= clearance
    assert m["S8"]["member_shift_on_release_mm"] < 1.0
    assert m["S9"]["bolt_shear_utilisation"] < 1.0


def test_weld_is_not_used_before_fastening():
    """Physics-verified steps must not lean on the fastening constraint."""
    world, cell, sup = build(with_site=False)
    plan = load_plan(DEFAULT_PLAN)
    for step in plan["steps"][:6]:  # S1..S6
        assert sup.run_step(plan, step).success
        assert not cell.fastener.is_fastened()


def test_negative_control_low_friction_cannot_carry():
    """With slippery pads the friction grasp must fail: the grasp is real physics."""
    world, sup, results = run(cfg=CellConfig(pad_friction=0.05), with_site=False)
    assert not all(r.success for r in results)
    failed = next(r for r in results if not r.success)
    assert failed.step_id in ("S2", "S3")


def test_negative_control_unfastened_joint_moves_under_load():
    """Skip tightening: the same test load must displace the member."""
    world, cell, sup = build(with_site=False)
    plan = load_plan(DEFAULT_PLAN)
    for step in plan["steps"]:
        if step["id"] in ("S7", "S9"):
            continue
        assert sup.run_step(plan, step).success
    rest = world.data.body("member_B").xpos.copy()
    cell.test_rig.apply_test_load("member_B", np.array([0.0, 2000.0, -2000.0]), duration=1.0)
    assert np.linalg.norm(world.data.body("member_B").xpos - rest) > 0.002


@pytest.mark.parametrize("seed", [0, 1, 2])
def test_robust_to_sensor_noise(seed):
    _, _, results = run(with_site=False, sensor_noise=0.0003, seed=seed)
    assert len(results) == 9 and all(r.success for r in results)
