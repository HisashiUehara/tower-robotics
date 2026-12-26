"""PC版の張替ルール（towersim.rewiring）の答えを書き出す。rewiring-model.test.mjs がブラウザ版と突き合わせる。

ルートから: PYTHONPATH=. .venv/bin/python web/rewiring_parity.py > web/rewiring-parity.json
"""
import json
import math
from dataclasses import asdict

from towersim.rewiring.drive import drive
from towersim.rewiring.model import Line, gust, load_stage

PLANS = [
    {"counter": "rope"},
    {"counter": "wind_up", "monitor": True},
    {"counter": "stop", "method": "sheave", "tool": "double"},
    {"counter": "none"},
    {"counter": "rope", "mount": "post_base"},
    {"counter": "wind_up", "mount": "post_base"},
    {"counter": "wind_up", "wind_up_to": 1e9},
    {"skip_ground": True},
    {"skip_check": True},
    {"wrong_circuit": True},
    {"unwind": True},
    {"skip_neighbor": True, "skip_last_ok": True},
    {"sleeve_order": ["cut", "clamp_a", "wire_a", "clamp_b"]},
]
DRAWS = [[], [0.1, 0.9, 0.9, 0.9], [0.9, 0.0, 0.9, 0.9]]


def fin(x):
    return None if isinstance(x, float) and math.isinf(x) else x


def run(plan, draws):
    j = drive(plan, list(draws))
    st = asdict(j.st)
    st["min_clearance"] = fin(st["min_clearance"])
    r = asdict(j.settle())
    return {"plan": plan, "draws": draws, "stats": st, "log": [list(x) for x in j.log], "result": r,
            "step": j.step, "neighbor": j.neighbor, "tension": j.tension}


line = Line()
stage = load_stage()
out = {
    "points": [list(line.point(t, c, p, m)) for t in (0, 1) for c in ("1L", "2L") for p in ("上相", "中相", "下相")
               for m in ("arm_tip", "post_base")],
    "clearance": [[T, v, m, rope, *line.live_clearance(T, v, m, rope)] for T in (6000, 9500, 20000)
                  for v in (4, 12, 24) for m in ("arm_tip", "post_base") for rope in (False, True)],
    "gust": [[name, s, gust(g, stage["wind"]["base"], s)] for name, g in stage["gusts"].items() for s in range(-2, 32, 3)],
    "runs": [run(p, d) for p in PLANS for d in (DRAWS if p == {"counter": "rope"} else DRAWS[:1])],
}
print(json.dumps(out, ensure_ascii=False, indent=1))
