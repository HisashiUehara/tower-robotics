"""PC版のルール（towersim.site.model）の答えを書き出す。model.test.mjs がブラウザ版と突き合わせる。"""
import json

import numpy as np

from towersim.site import model as m

settlements = [
    dict(foot=[[0, 0]] * 4, elapsed=320, wrong=0, unmarked=0, violations=0, placed=16, guys=False),
    dict(foot=[[4, 0]] * 4, elapsed=450, wrong=0, unmarked=0, violations=1, placed=4, guys=False),
    dict(foot=[[4, 0], [-4, 0], [-4, 0], [4, 0]], elapsed=500, wrong=1, unmarked=2, violations=2, placed=4, guys=True),
]
for c in settlements:
    s = m.Site(seed=1)
    for f, v in zip(s.footings, c["foot"]):
        f.err = np.array(v, dtype=float)
    for p in s.parts[:c["placed"]]:
        p.installed = True
    if c["wrong"]:
        s.parts[4].wrong = True
    for b in s.bolts[c["unmarked"]:]:
        b.state = "tight"
    if c["guys"]:
        s.guyed = set(range(4))
    s.stats.elapsed_s = c["elapsed"]
    s.stats.wind_violations = c["violations"]
    rows = s.inspect()
    result = m.settle_site(s.stats)
    c["expected"] = {"checks": [[name, value, bool(ok)] for name, value, ok in rows], "lines": result.lines,
                     "total": result.total_yen, "rank": result.rank, "deflection": s.stats.final_deflection_mm}

hauls = []
for order in ([0, 1, 2], [2, 1, 0], [1, 0, 2]):
    lg = m.Logistics([m.BUNDLES[i] for i in order])
    trace = []  # 1秒ごとの、2台の [位置, 向き, 状態, 待つ理由]
    for i in range(1200):
        lg.step(0.05)
        if i % 20 == 0:
            trace.append([[*(round(float(x), 6) for x in lg.pose(v)[0]), round(lg.pose(v)[1], 6), v.state, v.waiting] for v in lg.vehicles])
    hauls.append({"order": order, "arrived": [round(lg.arrived[m.BUNDLES[i]], 6) for i in order], "trace": trace})

wind = m.Wind(np.random.default_rng(3))
wind.gusts = [m.Gust(20.0, 13.0), m.Gust(60.0, 8.5, ramp=5.0, hold=8.0)]
winds = {"ph": wind.ph.tolist(), "speed": [round(wind.speed(t), 9) for t in range(90)]}
print(json.dumps({"settlements": settlements, "hauls": hauls, "wind": winds}, ensure_ascii=False, separators=(",", ":")))
