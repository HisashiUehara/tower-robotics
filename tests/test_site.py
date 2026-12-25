"""The 基礎＋1段目 slice: site logic (no window) and the scene."""

import numpy as np
import pytest

from towersim.site import model as M


def test_level1_has_16_members_at_real_scale():
    parts = M.level1_parts()
    assert [p.kind for p in parts].count("leg") == 4
    assert [p.kind for p in parts].count("horizontal") == 4
    assert [p.kind for p in parts].count("brace") == 8
    assert all(abs(p.p2[2] - 5.0) < 1e-9 for p in parts if p.kind == "leg")  # one panel = 5 m
    assert np.allclose(M.corner(0), [4.0, 4.0])  # 根開き 8 m


def test_foundation_report_sees_a_wide_leg():
    fs = [M.Footing(k, np.zeros(2)) for k in range(4)]
    assert M.foundation_report(fs)["out_of_tol"] == 0
    fs[0].err = np.array([8.0, 0.0])  # corner 0 pushed 8 mm out in x
    rep = M.foundation_report(fs)
    assert rep["sides"][0] == pytest.approx(8.0, abs=0.05)
    assert rep["out_of_tol"] >= 1
    assert rep["tilt_mm"] == pytest.approx(2.0, abs=0.01)


def _run(order, until=120.0, dt=0.05):
    lg = M.Logistics(order)
    while not lg.done and lg.time < until:
        lg.step(dt)
    return lg


def test_vehicles_deliver_everything_in_the_order_given():
    lg = _run(["leg", "horizontal", "brace"])
    assert lg.done
    assert lg.arrived["leg"] < lg.arrived["horizontal"] < lg.arrived["brace"]


def test_wrong_order_makes_the_legs_late():
    good = _run(["leg", "horizontal", "brace"]).arrived["leg"]
    bad = _run(["brace", "horizontal", "leg"]).arrived["leg"]
    assert bad > good + 10.0


def test_vehicles_never_meet_on_the_single_lane_bridge():
    lg = M.Logistics(["leg", "horizontal", "brace"])
    while not lg.done:
        lg.step(0.05)
        on = [v for v in lg.vehicles if lg._in_narrow(v.s) and v.state in ("out", "back")]
        assert len({v.heading_out for v in on}) <= 1


def test_unbraced_legs_need_a_guy_in_strong_wind():
    parts = M.level1_parts()
    for p in parts[:4]:
        p.installed = True
    assert M.max_deflection_mm(parts, set(), 12.0)[0] > M.DEFLECT_LIMIT_MM
    assert M.max_deflection_mm(parts, {0, 1, 2, 3}, 12.0)[0] < M.DEFLECT_LIMIT_MM
    for p in parts:
        p.installed = True
    assert M.max_deflection_mm(parts, set(), 15.0)[0] < 0.5


def test_working_through_a_gust_is_a_violation_and_stopping_is_not():
    for stop in (False, True):
        s = M.Site(seed=1)
        for p in s.parts[:2]:
            p.installed = True
        s.wind.gusts.append(M.Gust(5.0, 13.0))
        s.working = True
        while s.time < 40.0:
            if stop and s.wind.speed(s.time) >= M.STOP_WIND and not s.stopped:
                s.stop_work()
            s.advance(0.05)
        assert s.stats.wind_violations == (0 if stop else 1)
        assert s.stats.deformed == (0 if stop else 1)


def test_failures_cost_money():
    clean = M.settle_site(M.SiteStats(elapsed_s=300.0))
    sloppy = M.settle_site(M.SiteStats(elapsed_s=300.0, wrong_installed=1, unmarked_left=2, wind_violations=1))
    assert clean.total_yen > sloppy.total_yen
    labels = " ".join(label for label, _ in sloppy.lines)
    assert "取付間違い" in labels and "締め忘れ" in labels and "強風" in labels
    assert clean.rank == "S"


def test_site_scene_compiles_with_every_moving_body():
    from towersim.site.scene import load_site_model

    m = load_site_model()
    names = {m.body(i).name for i in range(m.nbody)}
    assert {"crane_upper", "hook", "agv0", "agv1", "robot0", "robot1"} <= names
    assert all(f"m_{p.id}" in names for p in M.level1_parts())
    assert all(f"footing{k}" in names and f"stub{k}" in names for k in range(4))


def test_sun_shines_after_posing():
    import mujoco

    from towersim.site.scene import Poser, load_site_model

    m = load_site_model()
    d = mujoco.MjData(m)
    Poser(m, d).forward()
    sun = d.light_xdir[m.light("sun").id]
    assert np.linalg.norm(sun) == pytest.approx(1.0)  # stays (0, 0, 0) unless mj_camlight runs
    assert sun[2] < -0.5  # and it shines down


def _play(style: str, seed: int):
    import os

    os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
    os.environ.setdefault("SDL_AUDIODRIVER", "dummy")
    from towersim.site.bot import Bot
    from towersim.site.game import SiteGame

    g = SiteGame(fast=True, bot=Bot(style, seed), render_every=60)
    try:
        return g.play_site(seed=seed)
    finally:
        import pygame

        pygame.quit()


def test_careful_play_runs_start_to_finish_and_ranks_well():
    rec = _play("careful", 1)
    assert rec is not None and rec["outcome"] == "完工"
    assert rec["rank"] in ("S", "A")
    st = rec["stats"]
    assert st["wind_violations"] == 0 and st["wrong_installed"] == 0 and st["unmarked_left"] == 0
    assert st["elapsed_s"] < M.DEADLINE_S


def test_sloppy_play_finishes_but_the_failures_are_charged():
    rec = _play("sloppy", 2)
    assert rec is not None
    labels = " ".join(label for label, _ in rec["lines"])
    for word in ("取付間違い", "締め忘れ", "強風"):
        assert word in labels
    assert rec["rank"] in ("C", "D")
