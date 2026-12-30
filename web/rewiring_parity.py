"""PC版の張替ルール（towersim.rewiring）の答えを書き出す。rewiring-model.test.mjs がブラウザ版と突き合わせる。

ルートから: PYTHONPATH=. .venv/bin/python web/rewiring_parity.py > web/rewiring-parity.json
"""
import json
import math
from dataclasses import asdict

from towersim.rewiring.drive import drive
from towersim.rewiring.model import Job, Line, gust, load_stage, with_live

BASE = {"place": "town", "method": "hanging", "wind_call": "stop", "fix": "lull", "counter": "rope"}
PLANS = [
    BASE,
    {**BASE, "counter": "none", "monitor": True},
    {**BASE, "method": "bare"},
    {**BASE, "method": "bare", "protect": True, "counter": "wind_up"},
    {**BASE, "place": "field", "method": "bare", "counter": "stop"},
    {**BASE, "place": "field", "method": "bare", "counter": "none"},
    {**BASE, "place": "field", "method": "bare", "counter": "late", "monitor": True},
    {**BASE, "wind": "hold"},
    {**BASE, "early_stop": True},
    {**BASE, "no_stop": True},
    {**BASE, "wind_call": "go"},
    {**BASE, "fix": "never"},
    {**BASE, "fix": "spam"},
    {**BASE, "fix": "leave"},
    {**BASE, "ok_early": True},
]
DRAWS = [[], [0.1, 0.9, 0.9, 0.0, 0.9, 0.9, 0.2, 0.9]]


def fin(x):
    return None if isinstance(x, float) and math.isinf(x) else x


def run(plan, draws):
    j = drive(plan, list(draws))
    st = asdict(j.st)
    st["min_clearance"], st["min_under"] = fin(st["min_clearance"]), fin(st["min_under"])
    return {"plan": plan, "draws": draws, "stats": st, "log": [list(x) for x in j.log], "result": asdict(j.settle()),
            "step": j.step, "neighbor": j.neighbor, "tension": j.tension}


line = Line()
stage = load_stage()
out = {
    "points": [list(line.point(t, c, p)) for t in (0, 1) for c in ("1L", "2L") for p in ("上相", "中相", "下相")],
    "sag": [[m, T, line.work_sag(m, T)] for m in ("hanging", "bare") for T in (6000, 9500, 20000)],
    "clearance": [[s, v, f, line.live_clearance(s, v, f)] for s in (10.5, 20, 30) for v in (4, 12, 24) for f in (1.0, 0.45)],
    "under": [[p, s, line.under_margins(p, s)] for p in ("town", "field") for s in (10.5, 30)],
    "gust": [[name, s / 4, gust(g, stage["wind"]["base"], s / 4)] for name, g in stage["gusts"].items() for s in range(-8, 160, 7)],
    "runs": [run(p, d) for p in PLANS for d in (DRAWS if p is BASE else DRAWS[:1])],
    "zone": [[[x, y, z], line.in_live_zone((x, y, z))] for x in (-8, -1, -0.31, -0.2, 0, 0.2, 0.31, 1, 8) for y in (-2, 0, 3) for z in (0.5, 1.6, 30)],
    "spots": line.barrier_spots(),
    "spots_1L": Line(with_live(stage, "1L")).barrier_spots(),
    "target_1L": with_live(stage, "1L")["target"],
    "signs": line.signs(),
    "signs_1L": Line(with_live(stage, "1L")).signs(),
    "climb_leg": [line.climb_leg(), Line(with_live(stage, "1L")).climb_leg()],
}
j = Job(line)
out["trespass"] = [j.trespass("A"), j.trespass("B"), [list(x) for x in j.log], j.st.accident]
j = Job(line)
out["lock"] = [j.climb(0, 2.0, "A"), j.climb(0, 6.0, "A"), j.unlock(0, "A"), j.climb(0, 6.0, "A"), j.relock(1, "E"), j.climb(1, 40.0, "E"),
               dict(j.anti_climb), [list(x) for x in j.log]]
print(json.dumps(out, ensure_ascii=False, indent=1))
