"""PC版の延線ルール（towersim.stringing.model）の答えを書き出す。stringing-model.test.mjs がブラウザ版と突き合わせる。

ルートから: PYTHONPATH=. .venv/bin/python web/stringing_parity.py > web/stringing-parity.json
"""
import json
from dataclasses import asdict

from towersim.scene.tower import anti_climb, step_bolts
from towersim.stringing import model as m

site = m.Site()
PATHS = [
    (0, []), (0, [[20, -70], [170, -70]]), (0, [[30, 50], [160, 50]]),
    (1, []), (1, [[330, -110], [420, -110]]), (1, [[330, 150], [400, 150]]),
    (2, []), (2, [[560, 110], [740, 110]]), (2, [[540, -115], [740, -115]]), (2, [[620, -160]]),
]
SCENARIOS = [
    dict(method="walk", drum="E1", engine="W2", protect=True, cruise=[45, 30], careful=True, watch=True, draws=[0.9, 0.9, 0.9]),
    dict(method="walk", drum="W1", engine="E1", protect=False, cruise=[50, 40], careful=True, watch=False, draws=[0.0, 0.1, 0.5]),
    dict(method="drone", drum="E1", engine="W1", protect=True, cruise=[45, 25], careful=True, watch=True, draws=[0.1, 0.9, 0.2]),
    dict(method="drone", drum="W1", engine="E2", protect=True, cruise=[40, 30], careful=False, watch=True, draws=[0.9, 0.9, 0.9]),
]


def job(c):
    j = m.Job()
    walks = [[[20, -70], [170, -70]], [[330, -110], [420, -110]], [[560, 110], [740, 110]]]
    rope = j.rope_by_drone(c["draws"]) if c["method"] == "drone" else j.rope_by_walk(walks, [c["watch"]] * 3, c["draws"])
    thread = j.thread()
    sites = j.set_sites(c["drum"], c["engine"], c["protect"])
    traces = []
    for v in c["cruise"]:
        p = j.start_pull()
        trace = []
        # drive() と同じ速度の決め方で、4分ごとの様子を残す
        while not p.done and p.t < 600:
            pp = site.stage["pull"]
            near = any(k not in p.passed and -2 * pp["snag_window"] - 10 < p.route.s[k] - p.s < 15
                       for k in range(1, len(p.route.points) - 1))
            p.step(pp["snag_speed"] - 5 if c["careful"] and near else v, 0.25)
            if round(p.t * 4) % 16 == 0:
                trace.append([p.t, p.s, p.hold, p.tension, [mg for mg, _ in p.margins]])
        j.finish_pull(p)
        traces.append({"trace": trace, "events": p.events, "passed": p.passed})
    r = j.finish()
    return {**c, "expected": {"rope": rope, "thread": thread, "sites": sites, "pulls": traces, "log": j.log,
                              "stats": asdict(j.stats), "result": asdict(r)}}


hills = [(x, y) for x in range(-200, 1001, 137) for y in range(-250, 251, 83)]
out = {
    "members": [[*mm.p1, *mm.p2, mm.radius, mm.kind, mm.level] for mm in site.design.members],
    "step_bolts": [[b["leg"], b["z"], b["flange"], *b["p1"], *b["p2"]] for b in step_bolts(site.design)],
    "anti_climb": anti_climb(site.design),
    "sheaves": [site.sheave(i) for i in range(len(site.towers))],
    "ground": [[x, y, site.ground(x, y), site.slope(x, y), *site.span_obstacle(x, y)] for x, y in hills],
    "walks": [{"span": s, "waypoints": w, "expected": m.walk_eval(site, s, w)} for s, w in PATHS],
    "sites": [m.site_eval(site, sid, role) for sid in ("W1", "W2", "E1", "E2") for role in ("drum", "engine")],
    "routes": [],
    "wind": [[t, m.wind_at(site.stage, t), m.drone_wait(site.stage, t)] for t in range(0, 80, 3)],
    "jobs": [job(c) for c in SCENARIOS],
    "road_under_line": m.road_under_line(site),
}
for d, e in (("W1", "E1"), ("E1", "W2"), ("E1", "W1"), ("W1", "E2")):
    r = m.make_route(site, d, e)
    out["routes"].append({"drum": d, "engine": e, "points": r.points, "s": r.s, "towers": r.towers, "deflections": r.deflections,
                          "factor": m.route_factor(site, r),
                          "tension": [[line, v, m.engine_tension(site, r, line, v), m.back_tension(site, line, v),
                                       [list(m.span_clearance(site, r, k, site.lines[line]["w"], m.back_tension(site, line, v))) for k in range(3)]]
                                      for line in ("wire10", "conductor") for v in (0, 15, 30, 45, 60)]})
print(json.dumps(out, ensure_ascii=False, default=list))
