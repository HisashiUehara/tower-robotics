import numpy as np
import pytest


from towersim.rewiring.drive import drive
from towersim.rewiring.model import Job, Line, gust, load_stage

CAREFUL = {"place": "town", "method": "hanging", "wind_call": "stop", "fix": "lull", "counter": "rope"}


def test_one_l_is_the_plus_y_side_and_two_l_is_live():
    line = Line()
    assert line.point(0, "1L", "上相")[1] > 0 > line.point(0, "2L", "上相")[1]
    assert line.circuit("2L")["live"] and not line.circuit("1L")["live"]


def test_bare_stringing_sags_far_more_than_hanging_blocks():
    line = Line()
    assert line.work_sag("bare", 6000) > 2 * line.work_sag("hanging", 6000)
    assert line.blocks() == 9  # 300m に約30m間隔


def test_what_is_under_the_span_decides_the_method():
    line = Line()
    bare, hang = line.work_sag("bare", 6000), line.work_sag("hanging", 6000)
    assert min(m for _, m in line.under_margins("town", bare)) < 0  # 住宅地: 生延線は民家に垂れ込む
    assert min(m for _, m in line.under_margins("town", hang)) > 0
    assert min(m for _, m in line.under_margins("field", bare)) > 0  # 田園: 生延線でも大丈夫


def test_deploy_gust_flips_a_block_and_then_calms_down():
    g = load_stage()["gusts"]["deploy"]
    vals = [gust(g, 4, s / 4) for s in range(0, 4 * 20)]
    assert max(vals) > g["flip_wind"] and vals[-1] <= g["fix_max_wind"]


def test_careful_hanging_in_town_finishes_with_all_checks():
    job = drive(CAREFUL)
    r = job.settle()
    assert r.outcome == "完了", job.log
    assert all(ok for _, _, ok in r.checks), r.checks
    assert job.st.flips == 1 and job.flipped == 0 and not job.st.rope_cuts


def test_auto_steps_cannot_fail():
    job = Job(method="hanging")
    assert [job.auto() for _ in range(2)] == ["safety", "pilot"] and job.step == "deploy"  # 展開は直接操作
    assert not job.st.violations and not job.st.accident
    bare = Job(method="bare")
    assert [bare.auto() for _ in range(2)] == ["safety", "rig"] and bare.step == "release"


def test_bare_in_town_needs_protection():
    assert "民家" in drive({**CAREFUL, "method": "bare"}).st.accident
    job = drive({**CAREFUL, "method": "bare", "protect": True})
    assert job.st.done and not job.st.accident


def test_bare_in_the_field_is_cheaper_than_hanging():
    bare = drive({**CAREFUL, "place": "field", "method": "bare"}).settle()
    hang = drive({**CAREFUL, "place": "field"}).settle()
    assert bare.outcome == hang.outcome == "完了" and bare.total > hang.total


def test_bare_swings_into_2l_unless_prevented():
    base = {**CAREFUL, "place": "field", "method": "bare"}
    assert "地絡" in drive({**base, "counter": "none"}).st.accident
    assert "地絡" in drive({**base, "counter": "late"}).st.accident  # 決められなかった
    for c in ("rope", "wind_up", "stop"):
        job = drive({**base, "counter": c})
        assert job.st.done, (c, job.st.accident)
    assert drive({**base, "counter": "late", "monitor": True}).st.accident  # 監視員がいても決めなければ同じ


def test_hanging_keeps_the_line_away_from_2l_even_without_action():
    assert drive({**CAREFUL, "counter": "none"}).st.done


def test_holding_the_wind_button_snaps_the_wire():
    job = drive({**CAREFUL, "wind": "hold"})
    assert "切れた" in job.st.accident


def test_removing_the_clamp_too_early_runs_the_line():
    assert "走った" in drive({**CAREFUL, "early_stop": True}).st.accident


def test_not_confirming_stop_is_a_violation():
    job = drive({**CAREFUL, "no_stop": True})
    assert job.st.done and any("止め" in v for v in job.st.violations)


def test_working_on_in_strong_wind_is_a_violation():
    job = drive({**CAREFUL, "wind_call": "go"})
    assert job.st.done and any("風速" in v for v in job.st.violations)
    assert drive(CAREFUL).st.minutes > job.st.minutes - 30  # 止めると時間はかかる


def test_flipped_blocks_must_be_fixed_during_the_deploy():
    never = drive({**CAREFUL, "fix": "never"})  # 戻さずに曳行を続ける
    assert never.st.rope_cuts == 1 and any("巻き付いて切れた" in r for r in never.st.reworks)
    spam = drive({**CAREFUL, "fix": "spam"})
    assert spam.st.fix_fails > 0  # 強い風の中で押すと失敗する
    leave = drive({**CAREFUL, "fix": "leave"})  # 反転を残したまま展開を終える
    assert "専用クランプ" in leave.st.accident


def test_clamps_stay_on_until_the_deploy_is_done():
    from towersim.rewiring.model import Job
    job = Job()
    seen = []
    while job.step != "release":
        seen.append((job.step, job.clamp_load > 0))
        if job.step == "deploy":
            while job.step == "deploy":
                job.tick(0.25, not job.flipped)
                if job.flipped and job.wind() <= job.stage["gusts"]["deploy"]["fix_max_wind"]:
                    job.fix()
        else:
            job.auto()
    assert [s for s, _ in seen] == ["safety", "pilot", "deploy", "rig"] and all(on for _, on in seen)


def test_bare_has_no_flips():
    job = drive({**CAREFUL, "place": "field", "method": "bare"})
    assert job.st.flips == 0


def test_ok_before_inserted_is_rework():
    job = drive({**CAREFUL, "ok_early": True})
    assert job.st.done and job.st.reworks


def test_radio_mishear_is_shown_and_can_be_corrected():
    job = Job(method="bare", draws=[0.0, 0.9])
    while job.step != "release":
        job.auto()
    job.radio("巻け")
    out = []
    for _ in range(10):
        out += job.tick(0.25)
    assert job.neighbor == "緩め" and any(k == "mishear" for k, _ in out)
    for _ in range(20):
        job.tick(0.25, True)
    assert job.tool == 0  # 隣が巻いていないので、力は移らない


# ---------------------------------------------------------------- 活線側の区域と遮断板（決定53）
def _points(m, n=12):
    a, b = np.asarray(m.p1, float), np.asarray(m.p2, float)
    return [a + (b - a) * t for t in np.linspace(0, 1, n)]


def _arm_points(line, side):
    """Every point along every crossarm member (chords, hanger, posts, web) on one side of the tower."""
    d = line.site.design
    return [p for m in d.members if m.kind in ("arm", "arm_web") for p in _points(m) if np.sign(p[0]) == side and abs(p[0]) > d.half_width(p[2]) + 0.05]


@pytest.mark.parametrize("live", ["2L", "1L"])
def test_work_side_arms_are_reachable_everywhere(live):
    """作業側の腕金にはどこでも行ける: no point on a work-side arm is in the live zone, and no barrier stands there."""
    from towersim.rewiring.model import with_live
    line = Line(with_live(load_stage(), live))
    work = -line.live_circuit["side"]
    pts = _arm_points(line, work)
    assert len(pts) > 200
    assert not any(line.in_live_zone(p) for p in pts)
    # the climbing leg and the work half of the body are outside the zone too
    d = line.site.design
    assert not any(line.in_live_zone((work * d.half_width(z), y, z)) for z in np.linspace(0, d.top_leg_height, 40) for y in (-1, 1))
    assert all(s["x"] * line.live_circuit["side"] > 0 for s in line.barrier_spots())


@pytest.mark.parametrize("live", ["2L", "1L"])
def test_live_side_arms_are_all_in_the_zone(live):
    from towersim.rewiring.model import with_live
    line = Line(with_live(load_stage(), live))
    pts = _arm_points(line, line.live_circuit["side"])
    assert len(pts) > 200 and all(line.in_live_zone(p) for p in pts)


@pytest.mark.parametrize("live", ["2L", "1L"])
def test_entering_the_live_zone_is_always_an_accident(live):
    """作業員が活線側の区域に入ったら必ず事故: at any step, whatever the plan."""
    from towersim.rewiring.model import with_live
    stage = with_live(load_stage(), live)
    for method in ("hanging", "bare"):
        for steps in range(6):
            j = Job(Line(stage), method=method)
            for _ in range(steps):
                if j.step in ("safety", "pilot", "rig"):
                    j.auto()
            assert j.trespass("E") == "accident"
            assert j.over and j.step == "done" and stage["target"]["circuit"] not in j.st.accident
            assert [k for _, k, _ in j.log[-2:]] == ["alarm", "accident"]
            assert j.settle().rank == "D"


def test_barriers_are_on_every_live_arm_root_and_the_peak_and_no_nets_remain():
    line = Line()
    d, spots = line.site.design, line.barrier_spots()
    assert not [s for s in spots if s["kind"] == "net"]  # 決定55: no nets across the tower body
    assert sorted(s["z0"] for s in spots if s["kind"] == "bar" and "腕金" in s["where"]) == list(d.arm_levels)
    assert [s["where"] for s in spots if s["kind"] == "bar" and "腕金" not in s["where"]] == ["頂部"]
    side = line.live_circuit["side"]
    assert all(s["x"] * side > 0 for s in spots)  # all on the live side


@pytest.mark.parametrize("live", ["2L", "1L"])
def test_circuit_signs_under_every_arm_and_at_each_climbing_leg(live):
    from towersim.rewiring.model import with_live
    line = Line(with_live(load_stage(), live))
    d, signs = line.site.design, line.signs()
    boards = [s for s in signs if s["kind"] == "circuit_sign"]
    assert len(boards) == 2 * len(d.arm_levels)
    for c in line.stage["circuits"]:
        mine = [s for s in boards if s["circuit"] == c["id"]]
        assert sorted(s["z"] for s in mine) == [z - line.stage["signs"]["below_arm"] for z in d.arm_levels]
        assert all(s["x"] * c["side"] > 0 and s["color"] == line.stage["signs"]["colors"][c["id"]] for s in mine)
    climb = [s for s in signs if s["kind"] == "climb_sign"]
    assert sorted(s["leg"] for s in climb) == sorted(d.climbing["step_bolt_legs"])
    # the stopped (work) circuit's boards carry the タブレット, the live one's do not
    target = line.stage["target"]["circuit"]
    assert all(s["tablet"] == (s["circuit"] == target) for s in signs)
    # the climbing leg is the step-bolt leg on the work side, and it is outside the live zone all the way up
    k = line.climb_leg()
    from towersim.scene.tower import leg_corner
    assert not any(line.in_live_zone(leg_corner(d, k, z)) for z in np.linspace(0, d.peak_height, 60))


def test_cannot_climb_past_a_locked_anti_climb_device_and_it_is_restored_after_the_job():
    from towersim.scene.tower import anti_climb
    job = Job(Line())
    a = anti_climb(job.line.site.design)
    assert job.anti_climb[0] == "locked"
    assert job.climb(0, a["z"] - 0.5, "A")  # below the device: fine
    assert not job.climb(0, a["z"] + 0.5, "A") and job.log[-1][1] == "blocked"
    job.unlock(0, "A")
    assert job.anti_climb[0] == "open" and job.climb(0, 30.0, "A")
    # play the job through to the end: both devices are locked again
    job = drive(CAREFUL)
    assert any("鍵を開け" in t for _, _, t in job.log) and any("鍵を掛けた" in t for _, _, t in job.log)
    assert job.st.done and job.anti_climb == {0: "locked", 1: "locked"}
    row = next(r for r in job.checks() if r[0].startswith("昇塔防止装置"))
    assert row[2]


def test_with_live_mirrors_the_job():
    from towersim.rewiring.model import with_live
    s = with_live(load_stage(), "1L")
    assert s["target"]["circuit"] == "2L" and [c["live"] for c in s["circuits"]] == [True, False]
    assert s["wind"]["toward"] == -load_stage()["wind"]["toward"]
    assert with_live(load_stage(), "2L") == load_stage()
    with pytest.raises(ValueError):
        with_live(load_stage(), "3L")
