"""Run report: JSON for machines, Markdown for people."""

from __future__ import annotations

import json
from pathlib import Path

from towersim.verification import EVIDENCE_DESC_JA, EVIDENCE_JA, Evidence, StepResult

NOT_MODELLED = [
    "ボルト挿入の動力学（孔とボルトの接触・かじり）",
    "ボルト締付けの軸力・トルク・すべり耐力・支圧（剛結拘束で代用）",
    "鋼材の弾性変形・たわみ（剛体）",
    "アームのリンク間・アームと鋼材の干渉（グリッパの爪とパッドのみ衝突判定あり）",
    "孔位置の画像認識（真値＋任意ノイズで代用）",
    "クレーン・AGV の動力学（mocap による経路アニメーション）",
    "風・地盤・高所作業特有の条件",
]


def summary(results: list[StepResult], expected_steps: int) -> dict:
    by_ev = {e.value: [r.step_id for r in results if r.evidence == e] for e in Evidence}
    return {
        "success": len(results) == expected_steps and all(r.success for r in results),
        "steps_completed": sum(r.success for r in results),
        "steps_planned": expected_steps,
        "sim_time_s": round(results[-1].t_end, 2) if results else 0.0,
        "steps_by_evidence": by_ev,
    }


def write(out: Path, plan: dict, results: list[StepResult], events: list[dict], extra: dict) -> tuple[Path, Path]:
    out.mkdir(parents=True, exist_ok=True)
    for r in results:
        if "trace" in r.metrics:
            from towersim.charts import drift_chart

            clearance = r.metrics.get("bolt_clearance_mm", 1.5)
            extra.setdefault("charts", []).append(drift_chart(r.metrics["trace"], clearance, out / f"drift_{r.step_id}.png").name)
    data = {"plan_id": plan["plan_id"], "summary": summary(results, len(plan["steps"])),
            "steps": [r.to_dict() for r in results], "events": events, "not_modelled": NOT_MODELLED, **extra}
    jp = out / "report.json"
    jp.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=float), encoding="utf-8")
    mp = out / "report.md"
    mp.write_text(_markdown(plan, data), encoding="utf-8")
    return jp, mp


def _markdown(plan: dict, data: dict) -> str:
    s = data["summary"]
    lines = [
        f"# 組立シミュレーション結果 — {plan['plan_id']}",
        "",
        plan.get("description", ""),
        "",
        f"**結果: {'成功' if s['success'] else '未完了'}**（{s['steps_completed']}/{s['steps_planned']} 工程, シミュレーション時間 {s['sim_time_s']} 秒）",
        "",
        "## 工程ごとの結果と検証レベル",
        "",
        "| 工程 | 内容 | 検証レベル | 結果 | 試行 | 所要(s) | 主な計測値 |",
        "|---|---|---|---|---|---|---|",
    ]
    for st in data["steps"]:
        m = ", ".join(f"{k}={v}" for k, v in st["metrics"].items() if k not in ("trace", "trace_cols"))
        lines.append(f"| {st['step_id']} | {st['name_ja']} | {st['evidence_ja']} | {'OK' if st['success'] else 'NG'} | "
                     f"{st['attempts']} | {st['duration_s']} | {m} |")
    for st in data["steps"]:
        if "trace" in st["metrics"]:
            lines += ["", f"## {st['step_id']} ドリフトピン打ち込みの経過", "",
                      f"![ピン深さと孔ずれ・押込み力](drift_{st['step_id']}.png)", "",
                      "| ピン先端の深さ（B上面から, mm） | 孔ずれ (mm) | 押込み力 (N) | 横力 (N) |", "|---|---|---|---|"]
            lines += [f"| {t[0]} | {t[1]} | {t[2]} | {t[3]} |" for t in st["metrics"]["trace"]]
    lines += ["", "## 検証レベルの定義", ""]
    for e in Evidence:
        lines.append(f"- **{EVIDENCE_JA[e]}（{e.value}）**: {EVIDENCE_DESC_JA[e]}")
    lines += ["", "## 前提・簡略化（工程別）", ""]
    for st in data["steps"]:
        for a in st["assumptions"]:
            lines.append(f"- {st['step_id']}: {a}")
    lines += ["", "## このシミュレーションでモデル化していないもの", ""] + [f"- {x}" for x in data["not_modelled"]]
    lines += ["", "## イベントログ", "", "| t(s) | 種別 | 内容 |", "|---|---|---|"]
    for e in data["events"]:
        lines.append(f"| {e['t']} | {e['kind']} | {e['msg']} |")
    return "\n".join(lines) + "\n"
