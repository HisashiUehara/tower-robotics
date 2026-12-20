"""Task supervisor: executes a work plan, checks each result, recovers.

Today this is a deterministic rule-based executor: plan (JSON) ->
skills -> measured outcome -> retry / recovery sequence. It is the slot
where a learned or LLM-based planner plugs in later: such a planner only
has to emit the same plan JSON (and may read the same report), so the
execution, safety checks and evidence labelling stay unchanged.
"""

from __future__ import annotations

import inspect
import json
from collections.abc import Callable
from pathlib import Path

import numpy as np

from towersim.tasks.skills import EVIDENCE_OF, SKILLS, Cell, SkillOutcome
from towersim.verification import Evidence, StepResult


class TaskSupervisor:
    def __init__(self, cell: Cell, clock: Callable[[], float], targets: dict[str, np.ndarray]):
        self.cell = cell
        self.clock = clock
        self.targets = targets
        self.events: list[dict] = []
        self.listeners: list[Callable[[str, str, Evidence], None]] = []

    def log(self, kind: str, msg: str, **data) -> None:
        self.events.append({"t": round(self.clock(), 3), "kind": kind, "msg": msg, **data})

    def _call(self, skill: str, plan: dict, params: dict, target: str | None) -> SkillOutcome:
        fn = SKILLS[skill]
        sig = inspect.signature(fn).parameters
        kwargs = dict(params)
        if "member" in sig:
            kwargs["member"] = plan["member"]
        if "base" in sig and "base" not in kwargs:
            kwargs["base"] = plan["base"]
        if "target" in sig:
            kwargs["target"] = self.targets[target].tolist()
        return fn(self.cell, **kwargs)

    def _recover(self, plan: dict, name: str) -> None:
        for r in plan.get("recovery", {}).get(name, []):
            out = self._call(r["skill"], plan, r.get("params", {}), r.get("target"))
            self.log("recovery", f"{name}: {r['skill']}", success=out.success, metrics=out.metrics)

    def run_step(self, plan: dict, step: dict) -> StepResult:
        for fn in self.listeners:
            fn(step["id"], step["name_ja"], EVIDENCE_OF.get(step["skill"], Evidence.PHYSICS))
        t0 = self.clock()
        if step.get("expect_fail"):
            return self._run_expected_failure(plan, step, t0)
        attempts, out = 0, None
        for attempts in range(1, step.get("retry", 0) + 2):
            out = self._call(step["skill"], plan, step.get("params", {}), step.get("target"))
            self.log("step", f"{step['id']} {step['name_ja']} attempt {attempts}", success=out.success)
            if out.success:
                break
            if step.get("on_fail"):
                self._recover(plan, step["on_fail"])
        return StepResult(step["id"], step["name_ja"], out.evidence, out.success, t0, self.clock(),
                          _jsonable(out.metrics), out.assumptions, attempts)

    def _run_expected_failure(self, plan: dict, step: dict, t0: float) -> StepResult:
        """A check that is SUPPOSED to fail (e.g. 'bolts do not fit yet'). Passing it is the anomaly."""
        out = self._call(step["skill"], plan, step.get("params", {}), step.get("target"))
        metrics = {"expected": "fail", "check_result": "pass" if out.success else "fail", **out.metrics}
        self.log("step", f"{step['id']} {step['name_ja']} (expected to fail)", check_passed=out.success)
        return StepResult(step["id"], step["name_ja"], out.evidence, not out.success, t0, self.clock(),
                          _jsonable(metrics), out.assumptions, 1)

    def run_plan(self, plan: dict) -> list[StepResult]:
        results = []
        self.log("plan", f"start {plan['plan_id']}")
        for step in plan["steps"]:
            res = self.run_step(plan, step)
            results.append(res)
            if not res.success:
                self.log("abort", f"{step['id']} failed after {res.attempts} attempt(s); stopping (safe state)")
                break
        self.log("plan", "end")
        return results


def load_plan(path: str | Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _jsonable(x):
    if isinstance(x, dict):
        return {k: _jsonable(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_jsonable(v) for v in x]
    if isinstance(x, np.generic):
        return x.item()
    if isinstance(x, np.ndarray):
        return x.tolist()
    return x
