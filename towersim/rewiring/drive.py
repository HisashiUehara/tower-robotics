"""張替の縦切り版を、決まった手順で最後まで動かす（テスト・一致テスト用）。"""

from __future__ import annotations

from towersim.rewiring.model import SLEEVE_ORDER, Job

DT = 0.25  # 秒


def wait(job: Job, until, limit: float = 120.0, wind_up=lambda j: False) -> None:
    t = 0.0
    while not job.over and not until(job) and t < limit:
        job.tick(DT, wind_up(job))
        t += DT


def drive(plan: dict, draws: list | None = None) -> Job:
    """plan のキー: method, monitor, tool, mount, counter（rope / wind_up / stop / none）, skip_check, skip_ground,
    wrong_circuit, skip_neighbor, skip_last_ok, unwind（クランプを外す前に巻き取らない）, sleeve_order"""
    job = Job(method=plan.get("method", "hanging"), monitor=plan.get("monitor", False), draws=draws)
    cid, pid = job.tgt
    if plan.get("wrong_circuit"):
        job.check("2L", pid)
        return job
    if not plan.get("skip_check"):
        job.check(cid, pid)
    if not plan.get("skip_ground"):
        job.ground(cid, pid)
    if job.leave_safety() != "ok":
        return job
    job.rig(plan.get("tool", "lever"))
    # ③ 巻け → 復唱 → 巻き取る → 止め → 復唱 → クランプ解体
    if not plan.get("unwind"):
        job.radio("巻け")
        wait(job, lambda j: not j.waiting_reply())
        hold = job.line.c["hold_tension"]
        wait(job, lambda j: j.clamp_load <= 0 or j.neighbor != "巻け", wind_up=lambda j: j.neighbor == "巻け")
        _ = hold
    if not plan.get("skip_neighbor"):
        job.radio("止め")
        wait(job, lambda j: not j.waiting_reply())
    if job.clamp_off() != "ok":
        return job
    # ④ スリーブの処理（吊金工法なら途中で反転が起きる）
    for a in plan.get("sleeve_order", SLEEVE_ORDER):
        wait(job, lambda j: not j.flipped)
        if job.flipped:
            break
        job.sleeve(a)
        wait(job, lambda j: j.flipped or not j.gust_name, limit=DT * 8)
        while job.flipped and not job.over:
            wait(job, lambda j: j.wind() <= j.stage["gusts"]["flip"]["fix_max_wind"])
            job.fix_flip()
    wait(job, lambda j: j.leave_sleeve() == "ok" or j.step == "mount")
    if job.over:
        return job
    # ⑤ 延線金車
    job.choose_mount(plan.get("mount", "arm_tip"))
    counter = plan.get("counter", "rope")
    if counter == "rope":
        job.start_rope()
        wait(job, lambda j: j.rope_ready())
    job.radio("緩め")
    wait(job, lambda j: not j.waiting_reply())
    if counter == "stop":
        wait(job, lambda j: j.gust_name == "swing" and j.gust_s > 0)
        job.toggle_stop()
    target = plan.get("wind_up_to", 9500)
    wait(job, lambda j: j.swing_done, limit=60, wind_up=lambda j: counter == "wind_up" and j.tension < target)
    if job.over:
        return job
    if job.stopped:
        job.toggle_stop()
    if job.neighbor != "緩め":
        job.radio("緩め")
        wait(job, lambda j: not j.waiting_reply())
    job.insert()
    if not plan.get("skip_last_ok"):
        job.radio("よし")
        wait(job, lambda j: not j.waiting_reply())
    job.finish()
    return job
