"""Settlement: what the client pays for the job. Pure functions, no simulator."""

from __future__ import annotations

from dataclasses import dataclass, field

from towersim.config import CellConfig
from towersim.game.contracts import Contract

_CFG = CellConfig()
BOLT_CLEARANCE_MM = _CFG.bolt.clearance * 1000  # bolts go in below this hole offset
PIN_CAPTURE_MM = (_CFG.bolt.hole_diameter / 2 - _CFG.pin.tip_radius) * 1000  # the taper catches up to this

DAMAGE_FORCE_N = 1500.0  # contact force above which the member is judged damaged
LATE_RATE = 0.01  # of payout, per second late
EARLY_RATE = 0.004  # bonus, per second early
EARLY_CAP = 0.20
REWORK_RATE = 0.03  # each bolt attempt that did not fit / each pin jam
SWING_HIT_RATE = 0.08  # each time the swinging load touches the tower
ASSIST_RATE = 0.10  # each AI assist (the AI is subcontracted)
FAILED_INSPECTION_RATE = 0.50
ACCIDENT_LIABILITY = 0.30


@dataclass
class JobStats:
    elapsed_s: float = 0.0
    fastened: bool = False
    accident: str | None = None
    bolt_misfits: int = 0
    regrips: int = 0  # grips refused as too far off-centre (テンポ操作)
    realigns: int = 0  # placements too far off for bolt or pin (テンポ操作)
    pin_jams: int = 0
    swing_hits: int = 0  # the load swung into the tower (テンポ操作: 介錯)
    bolts_replaced: int = 0  # over-torqued bolts replaced (テンポ操作: 本締め)
    pin_used: bool = False
    ai_assists: int = 0
    autopilot: bool = False
    peak_force_n: float = 0.0
    inspection_ok: bool | None = None
    hole_error_mm: float | None = None
    shift_under_load_mm: float | None = None
    bolt_utilisation: float | None = None


@dataclass
class Settlement:
    outcome: str  # 完工 / 事故 / 未完
    lines: list[tuple[str, int]] = field(default_factory=list)
    total_yen: int = 0
    rank: str = "D"


def settle(c: Contract, s: JobStats) -> Settlement:
    p = c.payout_yen
    if s.accident:
        loss = -round(p * ACCIDENT_LIABILITY)
        return Settlement("事故", [(f"事故: {s.accident}", 0), ("損害賠償（請負額の30%）", loss)], loss, "D")
    if not s.fastened:
        return Settlement("未完", [("締結未完了のため支払いなし", 0)], 0, "D")
    lines = [("請負額", p)]
    over = s.elapsed_s - c.deadline_s
    if over > 0:
        lines.append((f"工期超過 {over:.0f}秒", -round(p * min(0.5, LATE_RATE * over))))
    elif not s.autopilot:
        lines.append((f"早期完工 {-over:.0f}秒", round(p * min(EARLY_CAP, EARLY_RATE * -over))))
    if s.regrips:
        lines.append((f"手戻り: つかみ直し {s.regrips}回", -round(p * REWORK_RATE * s.regrips)))
    if s.realigns:
        lines.append((f"手戻り: 孔の合わせ直し {s.realigns}回", -round(p * REWORK_RATE * s.realigns)))
    if s.bolt_misfits:
        lines.append((f"手戻り: ボルトが入らず {s.bolt_misfits}回", -round(p * REWORK_RATE * s.bolt_misfits)))
    if s.pin_jams:
        lines.append((f"手戻り: ピン詰まり {s.pin_jams}回", -round(p * REWORK_RATE * s.pin_jams)))
    if s.swing_hits:
        lines.append((f"吊り荷が鉄塔に接触 {s.swing_hits}回（点検・補修）", -round(p * SWING_HIT_RATE * s.swing_hits)))
    if s.bolts_replaced:
        lines.append((f"手戻り: 過締めボルト交換 {s.bolts_replaced}本", -round(p * REWORK_RATE * s.bolts_replaced)))
    if s.ai_assists:
        lines.append((f"AIアシスト外注 {s.ai_assists}回", -round(p * ASSIST_RATE * s.ai_assists)))
    if s.peak_force_n > DAMAGE_FORCE_N:
        lines.append((f"部材損傷の補修（最大接触力 {s.peak_force_n:.0f}N）", -round(p * 0.10)))
    if s.inspection_ok is False:
        lines.append(("検査不合格の是正工事", -round(p * FAILED_INSPECTION_RATE)))
    total = sum(v for _, v in lines)
    return Settlement("完工", lines, total, rank(total / p))


def rank(ratio: float) -> str:
    for r, th in (("S", 1.10), ("A", 0.95), ("B", 0.80), ("C", 0.50)):
        if ratio >= th:
            return r
    return "D"
