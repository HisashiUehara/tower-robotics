"""Drift-pin alignment: the taper, acting through contact, must do the aligning."""

import copy

import numpy as np
import pytest

from towersim.ai.supervisor import load_plan
from towersim.app import DRIFT_PLAN, build
from towersim.config import CellConfig, DriftPinSpec
from towersim.verification import Evidence


def run_drift(offset_mm: float, pin: DriftPinSpec | None = None, skip_s6: bool = False):
    world, cell, sup = build(CellConfig(pin=pin) if pin else CellConfig(), with_site=False)
    plan = copy.deepcopy(load_plan(DRIFT_PLAN))
    a = np.radians(-53)
    next(s for s in plan["steps"] if s["id"] == "S4")["params"]["target_offset_mm"] = [offset_mm * np.cos(a), offset_mm * np.sin(a)]
    if skip_s6:
        plan["steps"] = [s for s in plan["steps"] if s["id"] != "S6"]
    results = sup.run_plan(plan)
    return plan, {r.step_id: r for r in results}, cell


@pytest.fixture(scope="module")
def nominal():
    return run_drift(2.5)


def test_drift_plan_completes(nominal):
    plan, r, _ = nominal
    assert len(r) == len(plan["steps"]) and all(x.success for x in r.values()), \
        {k: v.metrics for k, v in r.items() if not v.success}


def test_bolts_do_not_fit_before_the_pin(nominal):
    _, r, _ = nominal
    s6 = r["S6"].metrics
    assert s6["check_result"] == "fail" and min(s6["hole_offsets_mm"]) > s6["bolt_clearance_mm"]


def test_pin_pulls_holes_into_line_physically(nominal):
    _, r, _ = nominal
    m = r["S7"].metrics
    assert r["S7"].evidence == Evidence.PHYSICS
    assert m["hole_error_before_mm"] > 1.5 and m["hole_error_after_mm"] < 1.0
    assert m["reached_depth"] and m["tip_depth_into_A_mm"] > 25
    # the correction happens while the taper crosses B's hole: error falls with depth
    trace = np.array(m["trace"])
    in_taper = (trace[:, 0] > 0) & (trace[:, 0] < 60)
    assert np.polyfit(trace[in_taper, 0], trace[in_taper, 1], 1)[0] < -0.03  # mm of error per mm of depth


def test_weld_only_after_pin_and_second_hole(nominal):
    _, r, cell = nominal
    assert r["S11"].metrics["member_shift_on_extraction_mm"] < 1.0
    assert cell.fastener.is_fastened()


def test_negative_control_blunt_pin_jams():
    """Same misalignment, no taper: the pin stalls at its force limit."""
    _, r, _ = run_drift(2.5, pin=DriftPinSpec(tip_radius=0.0085))
    assert not r["S7"].success and not r["S7"].metrics["reached_depth"]


def test_beyond_capture_range_jams():
    """Taper captures up to hole radius - tip radius (4.75 mm). 5.5 mm must jam, not teleport."""
    _, r, _ = run_drift(5.5)
    assert not r["S7"].success and not r["S7"].metrics["reached_depth"]


@pytest.mark.parametrize("offset", [1.0, 4.2])
def test_capture_range(offset):
    plan, r, _ = run_drift(offset, skip_s6=True)
    assert r["S7"].success, r["S7"].metrics
