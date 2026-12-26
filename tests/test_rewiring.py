from towersim.rewiring.drive import drive
from towersim.rewiring.model import Job, Line, gust, load_stage

CAREFUL = {"method": "hanging", "tool": "lever", "mount": "arm_tip", "counter": "rope"}


def test_one_l_is_the_plus_y_side_and_two_l_is_live():
    line = Line()
    assert line.point(0, "1L", "上相")[1] > 0 > line.point(0, "2L", "上相")[1]
    assert line.circuit("2L")["live"] and not line.circuit("1L")["live"]


def test_post_base_is_closer_to_2l_than_the_arm_tip():
    line = Line()
    tip = line.live_clearance(6000, 4, "arm_tip", False)[0]
    post = line.live_clearance(6000, 4, "post_base", False)[0]
    assert post < tip


def test_more_tension_or_a_rope_keeps_the_line_away_from_2l():
    line = Line()
    slack = line.live_clearance(6000, 24, "arm_tip", False)[0]
    assert slack < load_stage()["live"]["clearance"]
    assert line.live_clearance(9500, 24, "arm_tip", False)[0] > slack
    assert line.live_clearance(6000, 24, "arm_tip", True)[0] > slack


def test_gust_is_a_trapezoid():
    g = {"peak": 20, "rise_s": 4, "hold_s": 2, "fall_s": 4}
    assert gust(g, 4, -1) == 4 and gust(g, 4, 2) == 4 + 8 and gust(g, 4, 5) == 20 and gust(g, 4, 20) == 4


def test_careful_run_finishes_with_every_check_passed():
    job = drive(CAREFUL)
    r = job.settle()
    assert r.outcome == "完了", job.log
    assert all(ok for _, _, ok in r.checks), r.checks
    assert job.st.flips == 1  # 吊金工法では反転が1回起きて、直した


def test_each_countermeasure_alone_prevents_the_2l_fault():
    for counter in ("rope", "wind_up", "stop"):
        job = drive({**CAREFUL, "counter": counter})
        assert job.st.done and not job.st.accident, (counter, job.st.accident)
    stop = drive({**CAREFUL, "counter": "stop"})
    assert stop.st.stops == 1 and not stop.st.violations


def test_no_countermeasure_faults_2l():
    job = drive({**CAREFUL, "counter": "none"})
    assert "2L" in job.st.accident and "地絡" in job.st.accident
    assert job.settle().rank == "D"


def test_post_base_needs_more_than_a_little_wind_up():
    job = drive({**CAREFUL, "mount": "post_base", "counter": "wind_up", "wind_up_to": 9500})
    assert "地絡" in job.st.accident
    assert drive({**CAREFUL, "mount": "post_base", "counter": "rope"}).st.done


def test_skipping_safety_steps():
    assert "感電" in drive({**CAREFUL, "skip_ground": True}).st.accident
    no_check = drive({**CAREFUL, "skip_check": True})
    assert no_check.st.done and len(no_check.st.violations) == 2  # 検電なしで接地・作業に入った
    assert "地絡" in drive({**CAREFUL, "wrong_circuit": True}).st.accident


def test_removing_the_clamp_before_the_load_moves_runs_the_line():
    job = drive({**CAREFUL, "unwind": True})
    assert "走った" in job.st.accident


def test_radio_mishear_means_the_neighbour_does_the_wrong_thing():
    job = Job(draws=[0.0])
    job.check("1L", "上相"), job.ground("1L", "上相"), job.leave_safety(), job.rig("lever")
    job.radio("巻け")
    for _ in range(10):
        job.tick(0.25)
    assert job.neighbor == "緩め"  # 聞き違えて緩めた
    for _ in range(40):
        job.tick(0.25, True)
    assert job.tool_load == 0  # 隣が巻いていないので、力は道具に移らない


def test_skipping_the_neighbour_checks_costs_violations_and_rework():
    job = drive({**CAREFUL, "skip_neighbor": True, "skip_last_ok": True})
    assert job.st.done and job.st.violations and job.st.reworks
    assert job.settle().total < drive(CAREFUL).settle().total


def test_sleeve_steps_must_follow_the_order():
    job = drive({**CAREFUL, "sleeve_order": ("cut", "clamp_a", "wire_a", "clamp_b")})  # 反対側のワイヤ線を忘れた
    assert job.st.done and any("一本もの" in r for r in job.st.reworks)
    j = Job(method="sheave")
    assert j.sleeve("clamp_a") == "order"


def test_overwinding_snaps_the_wire():
    job = drive({**CAREFUL, "counter": "wind_up", "wind_up_to": 1e9})
    assert "切れた" in job.st.accident


def test_working_in_strong_wind_is_a_violation():
    job = Job()
    job.gust_name, job.gust_s = "flip", 8.0  # 突風のいちばん強い所
    job.sleeve("cut")
    assert any("風速" in v for v in job.st.violations)


def test_sheave_method_has_no_flip_but_takes_longer():
    hanging, sheave = drive(CAREFUL), drive({**CAREFUL, "method": "sheave"})
    assert sheave.st.flips == 0 and sheave.st.done
    assert hanging.st.flips == 1
