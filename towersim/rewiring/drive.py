"""張替の縦切り版を、決まった遊び方で最後まで動かす（テスト・一致テスト用）。"""

from __future__ import annotations

from towersim.rewiring.model import AUTO_STEPS, Job

DT = 0.25  # 秒


def wait(job: Job, until, limit: float = 120.0, hold=lambda j: False, each=lambda j: None) -> None:
    t = 0.0
    while not job.over and not until(job) and t < limit:
        each(job)
        job.tick(DT, hold(job))
        t += DT


def say(job: Job, word: str, tries: int = 6) -> None:
    """隣がその状態になるまで送り直す（聞き違えに気づいて言い直す）。"""
    for _ in range(tries):
        if job.over or job.neighbor == word:
            return
        job.radio(word)
        wait(job, lambda j: not j.pending)


def drive(plan: dict, draws: list | None = None) -> Job:
    """plan のキー: place, method, protect, monitor,
    wind: "feather"（緑の帯に収める）/ "hold"（押しっぱなし）, early_stop（力が残ったまま止め・外す）, no_stop（止めを送らない）,
    wind_call: "stop" / "go" / None（決めない）, fix: "lull" / "spam" / "never", counter: rope / wind_up / stop / none / late,
    ok_early（入り終わる前によし）"""
    job = Job(place=plan.get("place", "town"), method=plan.get("method", "hanging"), protect=plan.get("protect", False),
              monitor=plan.get("monitor", False), draws=draws)
    while job.step in AUTO_STEPS:
        job.auto()
    _release(job, plan)
    if job.over:
        return job
    _sleeve(job, plan)
    if job.over:
        return job
    _mount(job, plan)
    return job


def _release(job: Job, plan: dict) -> None:
    r, hold = job.stage["release"], job.line.c["hold_tension"]
    say(job, "巻け")
    target = 0.4 * hold if plan.get("early_stop") else r["done_ratio"] * hold * 0.5
    if plan.get("wind") == "hold":
        policy = lambda j: True  # noqa: E731
    else:
        policy = lambda j: j.meter() < r["green"] * r["capacity"] and j.clamp_load > target  # noqa: E731
    wait(job, lambda j: j.clamp_load <= target and j.speed == 0, hold=policy,
         each=lambda j: say(j, "巻け") if j.neighbor != "巻け" and not j.pending else None)
    if job.over:
        return
    if not plan.get("no_stop"):
        say(job, "止め")
    job.clamp_off()


def _sleeve(job: Job, plan: dict) -> None:
    g = job.stage["gusts"]["work"]

    def each(j: Job) -> None:
        if j.decision == "wind" and plan.get("wind_call"):
            j.decide_wind(plan["wind_call"] == "stop")
        if j.flipped and (plan.get("fix") == "spam" or (plan.get("fix", "lull") == "lull" and j.wind() <= g["fix_max_wind"])):
            j.fix()

    wait(job, lambda j: j.step != "sleeve", limit=200, each=each)


def _mount(job: Job, plan: dict) -> None:
    counter = plan.get("counter", "rope")
    say(job, "緩め")

    def each(j: Job) -> None:
        if j.decision == "swing" and counter != "late":
            j.counter(counter)
        if j.neighbor != "緩め" and not j.pending and not j.inserted:
            say(j, "緩め")

    wait(job, lambda j: j.inserted or (plan.get("ok_early") and j.st.counter and not j.gust_name), limit=120, each=each)
    if job.over:
        return
    for _ in range(4):
        job.send_ok()
        wait(job, lambda j: not j.pending)
        if job.over:
            return
        wait(job, lambda j: j.inserted, limit=60, each=each)
