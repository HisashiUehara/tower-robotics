"""Run the MVP: robot grasps member B, aligns it to member A and joins them.

  python run_mvp.py                 # headless, writes outputs/<timestamp>/ (report + video)
  python run_mvp.py --no-record     # fastest: report only
  mjpython run_mvp.py --viewer      # interactive 3D viewer (macOS needs mjpython)
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime
from pathlib import Path

from towersim import report
from towersim.ai.supervisor import load_plan
from towersim.app import DEFAULT_PLAN, ROOT, build


def parse() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--plan", type=Path, default=DEFAULT_PLAN)
    p.add_argument("--out", type=Path, default=None)
    p.add_argument("--no-record", action="store_true", help="skip video and snapshots")
    p.add_argument("--viewer", action="store_true", help="open the interactive MuJoCo viewer (run with mjpython)")
    p.add_argument("--noise", type=float, default=0.0, help="hole/body sensing noise std (m), e.g. 0.0003")
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--no-site", action="store_true", help="work cell only (no mountain site scenery)")
    p.add_argument("--fps", type=int, default=15)
    p.add_argument("--xray", action="store_true", help="draw the steel members translucent (visual only)")
    p.add_argument("--inset", default=None, help="camera for the picture-in-picture (default: by plan)")
    return p.parse_args()


def attach_viewer(world):
    import mujoco.viewer

    viewer = mujoco.viewer.launch_passive(world.model, world.data)
    with viewer.lock():  # start looking at the work cell
        viewer.cam.lookat[:] = (0.45, 0.0, 0.7)
        viewer.cam.distance, viewer.cam.azimuth, viewer.cam.elevation = 4.2, -40.0, -25.0
    viewer.sync()
    time.sleep(1.5)  # let the window come up before the robot starts
    start = [time.perf_counter(), world.time]

    def sync(w) -> None:
        if int(w.time / w.model.opt.timestep) % 8:
            return
        lag = (w.time - start[1]) - (time.perf_counter() - start[0])
        if lag > 0:
            time.sleep(lag)
        viewer.sync()
        if not viewer.is_running():
            sys.exit(0)

    world.observers.append(sync)
    return viewer


def main() -> int:
    a = parse()
    out = a.out or ROOT / "outputs" / datetime.now().strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    world, cell, sup = build(with_site=not a.no_site, sensor_noise=a.noise, seed=a.seed)
    plan = load_plan(a.plan)
    uses_pin = any(st["skill"] == "drift_pin" for st in plan["steps"])
    if a.xray or uses_pin:
        for mat in ("steel", "steel_b"):  # VISUAL_ONLY: see the pin inside the holes
            world.model.mat_rgba[world.model.material(mat).id, 3] = 0.45
    rec = None
    viewer = None
    if a.viewer:
        viewer = attach_viewer(world)
        sup.listeners.append(lambda sid, name, ev: print(f"▶ {sid} {name}  [{ev.value}]", flush=True))
    elif not a.no_record:
        from towersim.recording import Recorder

        rec = Recorder(world, out, fps=a.fps, inset=a.inset or ("pin_detail" if uses_pin else "joint_detail"))
        world.observers.append(rec)
        sup.listeners.append(rec.on_step)
        if not a.no_site:
            rec.snapshot("site_overview_start", "site")
    t0 = time.perf_counter()
    results = sup.run_plan(plan)
    wall = time.perf_counter() - t0
    extra = {"wall_time_s": round(wall, 2), "sensor_noise_m": a.noise, "seed": a.seed}
    if rec:
        rec.snapshot("joint_detail_end", "joint_detail")
        if uses_pin:
            rec.snapshot("pin_detail_end", "pin_detail")
        rec.snapshot("cell_end", "cell")
        if not a.no_site:
            rec.snapshot("site_overview_end", "site")
        video = rec.save_video()
        extra["video"] = str(video.name) if video else None
    jp, mp = report.write(out, plan, results, sup.events, extra)
    s = report.summary(results, len(plan["steps"]))
    for r in results:
        print(f"{r.step_id} {r.name_ja:<20} [{r.evidence.value:<16}] {'OK' if r.success else 'NG'}  (attempts {r.attempts})")
    print(f"\n{'SUCCESS' if s['success'] else 'INCOMPLETE'}: {s['steps_completed']}/{s['steps_planned']} steps, "
          f"sim {s['sim_time_s']} s, wall {wall:.1f} s\nreport: {mp}")
    if viewer is not None:
        print("\n組立完了。ビューアは開いたままです（ウィンドウを閉じると終了）。", flush=True)
        while viewer.is_running():
            world.step(8)  # arm holds, crane/AGV keep moving; paced by the viewer observer
    return 0 if s["success"] else 1


if __name__ == "__main__":
    sys.exit(main())
