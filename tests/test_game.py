"""The game: real-time teleoperation scored as a contract. Outcomes must come from physics."""

import numpy as np
import pytest

from towersim.game.contracts import CONTRACTS, Contract
from towersim.game.scoring import JobStats, rank, settle
from towersim.game.session import Command, GameSession, Phase
from towersim.scene.holes import grip_point

JOB = CONTRACTS[1]


# ------------------------------------------------------------ a scripted "player"
def drive_to(g, goal, fine=False, tol=0.002, tmax=20.0):
    for _ in range(int(tmax * 30)):
        e = goal - g.arm.tcp_pose().pos
        if np.linalg.norm(e) < tol:
            return True
        g.tick(Command(move=np.clip(e / (0.004 if fine else 0.05), -1, 1), fine=fine), 1 / 30)
    return False


def hole_mids(g):
    d = g.world.data
    return (np.mean([d.site(f"hole_A{i}").xpos for i in range(2)], 0),
            np.mean([d.site(f"hole_B{i}").xpos for i in range(2)], 0))


def pick(g):
    d = g.world.data
    mem = d.xpos[g.bid] + d.xmat[g.bid].reshape(3, 3) @ grip_point(g.world.cfg.member_b)  # the standing leg
    drive_to(g, mem + [0, 0, 0.2])
    drive_to(g, mem, tol=0.003)
    g.toggle_grip()


def carry_and_seat(g, offset_mm=(0.0, 0.0)):
    drive_to(g, g.arm.tcp_pose().pos + [0, 0, 0.3])
    for hover, tol in ((0.0, 0.005), (0.02, 0.003)):
        a, b = hole_mids(g)
        goal = g.arm.tcp_pose().pos + (a - b)
        goal[2] = g.arm.tcp_pose().pos[2] if hover == 0 else goal[2] + hover
        drive_to(g, goal, tol=tol)
    for _ in range(3):
        a, b = hole_mids(g)
        drive_to(g, g.arm.tcp_pose().pos + np.r_[(a - b)[:2] + np.array(offset_mm) / 1000, 0], fine=True, tol=3e-4, tmax=5)
    for _ in range(300):
        if g.seated:
            break
        g.tick(Command(move=np.array([0, 0, -1.0]), fine=True), 1 / 30)
    for _ in range(10):  # keep pressing a moment (the push is force-limited), as a player holding F would
        g.tick(Command(move=np.array([0, 0, -1.0]), fine=True), 1 / 30)
    for _ in range(15):
        g.tick(Command(), 1 / 30)


@pytest.fixture
def game():
    return GameSession(JOB, with_site=False)


# ------------------------------------------------------------ settlement
def test_tempo_rework_is_charged():
    st = JobStats(elapsed_s=60.0, fastened=True, inspection_ok=True, swing_hits=1, bolts_replaced=2)
    lines = dict(settle(JOB, st).lines)
    assert any("鉄塔に接触" in k and v < 0 for k, v in lines.items())
    assert any("過締めボルト交換 2本" in k and v < 0 for k, v in lines.items())


def test_settlement_rules():
    c = Contract("t", "t", "t", 100_000, 100.0)
    assert settle(c, JobStats(accident="落下")).total_yen == -30_000
    assert settle(c, JobStats(elapsed_s=50)).total_yen == 0  # not fastened: nothing is paid
    on_time = settle(c, JobStats(elapsed_s=100, fastened=True, inspection_ok=True))
    assert on_time.total_yen == 100_000 and on_time.rank == "A"
    assert settle(c, JobStats(elapsed_s=130, fastened=True)).total_yen == 70_000
    assert settle(c, JobStats(elapsed_s=0, fastened=True)).total_yen == 120_000  # early bonus is capped
    assert settle(c, JobStats(elapsed_s=0, fastened=True, autopilot=True)).total_yen == 100_000
    assert settle(c, JobStats(elapsed_s=100, fastened=True, ai_assists=2, bolt_misfits=1)).total_yen == 77_000
    assert settle(c, JobStats(elapsed_s=100, fastened=True, inspection_ok=False)).total_yen == 50_000
    assert [rank(x) for x in (1.2, 1.0, 0.9, 0.6, 0.2)] == ["S", "A", "B", "C", "D"]


# ------------------------------------------------------------ teleoperation
def test_player_bolts_an_aligned_joint(game):
    pick(game)
    assert game.phase == Phase.CARRY
    carry_and_seat(game)
    assert game.seated and max(game.guide()["per_hole_mm"]) < 1.5
    assert not game.cell.fastener.is_fastened()  # nothing is welded before the bolts go in
    game.bolt()
    assert game.phase == Phase.FASTENED
    game.toggle_grip()
    s = settle(game.c, game.stats)
    assert game.phase == Phase.DONE and s.outcome == "完工" and game.stats.inspection_ok
    assert game.stats.peak_force_n < 1500
    assert len(game.demo) > 300 and game.demo_arrays()["data"].shape[1] == 22


def test_misaligned_bolts_do_not_fit_and_the_pin_fixes_it(game):
    pick(game)
    carry_and_seat(game, offset_mm=(2.0, -2.0))
    err = max(game.guide()["per_hole_mm"])
    assert 1.5 < err < 4.7
    game.bolt()
    assert game.phase == Phase.CARRY and game.stats.bolt_misfits == 1
    game.drive_pin()
    assert game.phase == Phase.FASTENED and game.stats.pin_used and game.stats.pin_jams == 0


def test_grip_on_nothing_fails(game):
    drive_to(game, game.world.data.xpos[game.bid] + [0.0, 0.10, 0.0], tol=0.004)  # beside the member
    game.toggle_grip()
    assert game.phase == Phase.PICK


def test_letting_go_in_the_air_is_an_accident(game):
    pick(game)
    drive_to(game, game.arm.tcp_pose().pos + [0, 0, 0.15])
    game.toggle_grip()
    s = settle(game.c, game.stats)
    assert game.phase == Phase.FAILED and s.outcome == "事故" and s.total_yen < 0


def test_out_of_reach_target_is_refused(game):
    before = game.tgt.copy()
    for _ in range(200):
        game.tick(Command(move=np.array([-1.0, 1.0, 1.0])), 1 / 30)
    assert np.linalg.norm(game.tgt[:2]) <= 1.45 + 1e-6 and game.tgt[2] <= 1.4 + 1e-6
    assert np.linalg.norm(game.tgt - before) > 0.1


def test_ai_takes_the_whole_job(game):
    game.autopilot()
    s = settle(game.c, game.stats)
    assert game.phase == Phase.DONE and s.outcome == "完工" and game.stats.inspection_ok


def test_a_crooked_grip_is_accepted_and_far_off_centre_is_warned(game):
    """The jaws pinch the angle's 12 mm upright leg: a few degrees of skew still holds,
    and gripping far from the middle is allowed but flagged (the pinch is near its torque limit)."""
    d = game.world.data
    rot = d.xmat[game.bid].reshape(3, 3)
    target = d.xpos[game.bid] + rot @ (grip_point(game.world.cfg.member_b) + [0.30, 0, 0])
    drive_to(game, target + [0, 0, 0.2])
    for _ in range(12):  # skew the tool by a few degrees
        game.tick(Command(yaw=1.0), 1 / 30)
    drive_to(game, target, tol=0.003)
    game.toggle_grip()
    assert game.phase == Phase.CARRY
    assert "離れている" in game.messages[-1][1]


def test_easy_controls_wasd_and_space_only():
    """かんたん操作: steering sideways and pressing Space is enough for the whole job,
    and every step still goes through the physics (grasp, seat, bolt, inspection)."""
    g = GameSession(JOB, with_site=False)
    for _ in range(4):
        for _ in range(900):
            if g.next_action()[1] or g.phase == Phase.DONE:
                break
            gd = g.guide()
            aim = gd["points"][0] if gd["mode"] == "grasp" else -np.mean(gd["points"], axis=0)
            g.tick(Command(move=np.r_[np.clip(aim / 0.05, -1, 1), 0.0]), 1 / 30)
        g.action()
    s = settle(g.c, g.stats)
    assert g.phase == Phase.DONE and s.outcome == "完工" and g.stats.inspection_ok
    assert g.stats.ai_assists == 0  # the robot's own reach-in is not the paid AI assist


def test_passing_through_the_lap_height_away_from_the_joint_is_not_seated(game):
    pick(game)
    for _ in range(30):  # lift straight up through A's top-face height, far from the joint
        game.tick(Command(move=np.array([0, 0, 1.0])), 1 / 30)
        assert not game.seated


@pytest.mark.parametrize("aim_mm, fastener", [((0.5, -0.3), "bolt"), ((2.0, -2.5), "pin")])
def test_tempo_minigame_aim_goes_into_the_physics(aim_mm, fastener):
    """テンポ操作: the player's stopped crosshair is the alignment offset; the hole offset
    the physics then produces decides what fits. As on a real tower the シノ (drift pin)
    goes in first either way, and the job completes."""
    g = GameSession(JOB, with_site=False)
    g.mg_approach()
    assert g.mg_grab(0.0) and g.mg_carry()
    err = g.mg_place(aim_mm)
    assert abs(err - float(np.hypot(*aim_mm))) < 1.0  # the aim error really is where B ends up
    assert g.mg_fasten_choice() == fastener
    g.drive_pin()
    assert g.phase == Phase.FASTENED and g.stats.pin_used
    g.finish()
    assert settle(g.c, g.stats).outcome == "完工"
