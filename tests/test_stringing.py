"""延線の縦切り版のルール（towersim.stringing.model）。"""
import copy

import pytest

from towersim.stringing.model import (Job, Pull, Site, back_tension, drive, drone_wait, engine_tension, load_stage,
                                      make_route, road_under_line, route_factor, site_eval, span_clearance, walk_eval)

GOOD_PATHS = [[[20, -70], [170, -70]], [[330, -110], [420, -110]], [[560, 110], [740, 110]]]


@pytest.fixture(scope="module")
def site():
    return Site()


def test_sheaves_hang_below_the_top_arm_on_four_50m_towers(site):
    assert len(site.towers) == 4
    for i, t in enumerate(site.towers):
        x, y, z = site.sheave(i)
        assert (x, round(y, 6)) == (t["x"], 7.0)  # 腕金の先（2.6/2 + 6 − 0.3）
        assert z == pytest.approx(site.ground(t["x"], t["y"]) + 44.0 - 1.2)
    assert site.design.peak_height == 50.0


def test_walking_straight_is_blocked_and_detours_are_scored(site):
    assert walk_eval(site, 0, [])["reason"].startswith("水田")
    assert "橋か浅瀬" in walk_eval(site, 1, [])["reason"]
    south = walk_eval(site, 0, GOOD_PATHS[0])
    assert south["valid"] and south["road_crossings"] == 1
    bridge = walk_eval(site, 1, GOOD_PATHS[1])
    assert bridge["crossings_used"] == ["橋"]
    through_wood, around = walk_eval(site, 2, []), walk_eval(site, 2, GOOD_PATHS[2])
    assert through_wood["forest_m"] > 100 and through_wood["risk"] > around["risk"]
    assert through_wood["minutes"] > around["minutes"]  # 林の中は遅い


def test_drum_needs_a_truck_and_sharp_leads_need_a_guy(site):
    assert not site_eval(site, "W2", "drum")["allowed"]
    assert site_eval(site, "W2", "engine")["allowed"]
    assert site_eval(site, "W1", "drum")["guy"] and not site_eval(site, "E1", "drum")["guy"]
    assert road_under_line(site) == ["県道"]


def test_a_sharp_lead_raises_the_pulling_tension(site):
    sharp, straight = make_route(site, "W1", "E1"), make_route(site, "E1", "W2")
    assert route_factor(site, sharp) > route_factor(site, straight)
    cap = site.stage["pull"]["capacity"]
    assert engine_tension(site, sharp, "conductor", 40) > cap > engine_tension(site, straight, "conductor", 40)


def test_pulling_fast_slackens_the_conductor_into_the_trees(site):
    r = make_route(site, "E1", "W2")
    w = site.lines["conductor"]["w"]
    slow = [span_clearance(site, r, k, w, back_tension(site, "conductor", 20))[0] for k in range(3)]
    fast = [span_clearance(site, r, k, w, back_tension(site, "conductor", 50))[0] for k in range(3)]
    assert min(slow) > 0 > min(fast)
    assert span_clearance(site, r, 0, w, back_tension(site, "conductor", 50))[1] == "雑木林"


def test_the_connector_snags_on_a_sheave_when_too_fast(site):
    r = make_route(site, "E1", "W2")
    fast = Pull(site, r, "rope6", "wire10")
    while not fast.events:
        fast.step(40, 0.25)
    assert fast.events[0][1] == "snag" and fast.hold > 0
    careful = Pull(site, r, "rope6", "wire10")
    drive(careful, cruise=40)
    assert careful.done and not [e for e in careful.events if e[1] == "snag"]
    assert len(careful.passed) == 4


def test_the_drone_waits_for_the_wind(site):
    assert drone_wait(site.stage, 0) == 0
    assert drone_wait(site.stage, 35) > 10


def _job(method="walk", drum="E1", engine="W2", protect=True, cruise=(45, 30), draws=(0.9, 0.9, 0.9), stage=None):
    j = Job(Site(stage) if stage else None)
    if method == "drone":
        j.rope_by_drone(list(draws))
    else:
        j.rope_by_walk(GOOD_PATHS, [True] * 3, list(draws))
    j.thread()
    j.set_sites(drum, engine, protect)
    for c in cruise:
        p = j.start_pull()
        drive(p, cruise=c)
        j.finish_pull(p)
    return j, j.finish()


def test_a_careful_job_finishes_with_a_good_rank():
    j, r = _job()
    assert j.stats.completed and r.rank in ("S", "A")
    assert all(ok for _, _, ok in r.checks[:2])
    assert r.lines[0] == ["請負額", 2600000]


def test_choices_change_time_money_and_trouble():
    drone, _ = _job("drone")
    walk, _ = _job("walk")
    assert drone.stats.elapsed < walk.stats.elapsed  # ドローンは速い
    assert drone.stats.drone and not walk.stats.drone
    sloppy, r = _job(protect=False, cruise=(45, 50))
    assert sloppy.stats.damages >= 1 and sloppy.stats.unprotected_passes == 2
    labels = [x[0] for x in r.lines]
    assert any(s.startswith("線の補修") for s in labels) and any(s.startswith("安全違反") for s in labels)
    tangled, _ = _job(draws=(0.0, 0.0, 0.0))
    assert tangled.stats.tangles == 3 and tangled.stats.elapsed > walk.stats.elapsed


def test_an_unfinished_job_is_not_paid():
    j = Job()
    j.rope_by_drone([0.9] * 3)
    j.thread()
    j.set_sites("E1", "W2", True)
    j.start_pull()
    r = j.finish()
    assert r.total == 0 and r.rank == "D"


def test_the_stage_json_drives_the_rules():
    stage = copy.deepcopy(load_stage())
    stage["pull"]["capacity"] = 5000
    j, _ = _job(stage=stage)
    assert j.stats.overloads > 0 and not j.stats.completed
