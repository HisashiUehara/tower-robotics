"""Evidence levels: how much a step's result can be trusted.

Every step result carries exactly one of these, and the report groups by it.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from enum import Enum


class Evidence(str, Enum):
    PHYSICS = "PHYSICS_VERIFIED"
    """Outcome produced by MuJoCo dynamics: gravity, contact, friction,
    actuator force limits. No kinematic override of the parts involved."""

    SIMPLIFIED = "SIMPLIFIED_MODEL"
    """Physics runs, but part of the real mechanism is replaced by an
    idealised model (e.g. a weld constraint instead of bolt preload and
    bearing, a geometric fit check instead of bolt insertion dynamics)."""

    VISUAL = "VISUAL_ONLY"
    """Scripted or kinematic motion, or static scenery. Proves nothing."""


EVIDENCE_JA = {
    Evidence.PHYSICS: "物理検証済み",
    Evidence.SIMPLIFIED: "簡略化モデル",
    Evidence.VISUAL: "視覚再現のみ",
}

EVIDENCE_DESC_JA = {
    Evidence.PHYSICS: "MuJoCo の動力学（重力・接触・摩擦・アクチュエータ力の上限）で得た結果。対象物の運動を運動学的に上書きしていない",
    Evidence.SIMPLIFIED: "物理計算は行うが、実際の機構の一部を理想化モデルに置換（例: ボルト接合→剛結拘束、ボルト挿入→孔ずれの幾何判定）",
    Evidence.VISUAL: "スクリプト/運動学による動き、または静的な背景。物理的な裏付けはない",
}


@dataclass
class StepResult:
    step_id: str
    name_ja: str
    evidence: Evidence
    success: bool
    t_start: float
    t_end: float
    metrics: dict = field(default_factory=dict)
    assumptions: list[str] = field(default_factory=list)
    attempts: int = 1

    def to_dict(self) -> dict:
        d = asdict(self)
        d["evidence"] = self.evidence.value
        d["evidence_ja"] = EVIDENCE_JA[self.evidence]
        d["duration_s"] = round(self.t_end - self.t_start, 3)
        return d
