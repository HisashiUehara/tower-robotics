"""One job on site: real-time teleoperation of the arm in the physics cell.

The player streams Cartesian commands to the same SimArm the AI uses; the
skills (drift pin, bolting, inspection) are the same functions the AI plan
calls. Nothing here moves a body directly: every outcome comes from the
MuJoCo contacts, so a sloppy grasp really slips and a misaligned bolt really
does not fit.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

import mujoco
import numpy as np

from towersim.ai.supervisor import load_plan
from towersim.app import DEFAULT_PLAN, build
from towersim.control.interface import Pose
from towersim.control.sim_backend import CONTROL_HZ
from towersim.game.contracts import Contract
from towersim.game.scoring import PIN_CAPTURE_MM, JobStats, settle
from towersim.scene import builder
from towersim.scene.holes import grip_point, grip_width
from towersim.scene.robot_arm import GRIP_CLOSE
from towersim.tasks import skills as sk

MEMBER, BASE = "member_B", "member_A"
SPEED, FINE_SPEED = 0.15, 0.010  # m/s
YAW_RATE, FINE_YAW_RATE = 0.6, 0.06  # rad/s
SEATED_REACH = 0.010  # m: holes within 1 cm sideways, i.e. B actually lies on the joint
SEATED_GAP = 0.0005  # B's lap face within 0.5 mm of A's (contact force flickers at a light touch)
PUSH_LIMIT_N = 250.0  # downward commands stop above this contact force
MAX_LEAD = 0.03  # anti wind-up: target may lead the real tool by 3 cm
HOME = np.array([0.45, -0.45, 1.0])
OFF_CENTRE_WARN = 0.20  # m from the middle: beyond this the pinch is near its torque limit
DROP_SLIP = 0.02
# かんたん操作: the player steers roughly, the robot does the last centimetres with its own sensors
GRAB_RADIUS = 0.12  # m: Enter grabs B by itself when the jaws are this close (horizontally)
PLACE_RADIUS = 0.15  # m: Enter sets B on the joint by itself when its holes are this close to A's
TRAVEL_CLEARANCE = 0.25  # m above the table: the height the arm rises to while you drive it sideways


class Phase(str, Enum):
    PICK = "pick"
    CARRY = "carry"
    RESTING = "resting"  # put down on A, not fastened, not held
    FASTENED = "fastened"
    DONE = "done"
    FAILED = "failed"


@dataclass
class Command:
    move: np.ndarray = field(default_factory=lambda: np.zeros(3))  # world frame, each -1..1
    yaw: float = 0.0
    fine: bool = False


def tool_yaw(rot: np.ndarray) -> float:
    return float(np.arctan2(rot[1, 0], rot[0, 0]) - np.pi)


class GameSession:
    def __init__(self, contract: Contract, towers_done: int = 0, with_site: bool = True, seed: int = 0):
        builder.TOWER_BUILT_LEVELS = min(7, 3 + towers_done)
        self.world, self.cell, self.sup = build(with_site=with_site)
        self.c, self.stats, self.phase = contract, JobStats(), Phase.PICK
        self.arm, m = self.cell.arm, self.world.model
        self.bid, self.base_bid = m.body(MEMBER).id, m.body(BASE).id
        self.finger_bids = {m.body(f).id for f in ("finger_l", "finger_r")}
        self.messages: list[tuple[float, str]] = []
        self.cues: list[str] = []  # sound / effect triggers for the UI
        self.plan_steps: list[dict] = []  # AI mode: the plan, with a "state" per step
        self.current_skill: str | None = None
        self.busy: str | None = None
        self.contact_ba = 0.0
        self.wind = np.zeros(3)
        self.reach_warn = False
        self.demo: list[list[float]] = []
        self.events: list[dict] = []
        self.rack_pose = self.world.data.xpos[self.bid].copy()
        self._k, self._wind_phase = 0, np.random.default_rng(seed).uniform(0, 2 * np.pi)
        self.world.observers.append(self._observe)
        self.arm.move_tcp(Pose(HOME, sk.TOOL_DOWN), 1.5)
        self._sync_target()
        self.t0 = self.world.time
        self.say("受注しました。ラックの鋼材Bをつかもう")

    # ------------------------------------------------------------ helpers
    @property
    def elapsed(self) -> float:
        return self.stats.elapsed_s if self.phase in (Phase.DONE, Phase.FAILED) else self.world.time - self.t0

    @property
    def seated(self) -> bool:
        d = self.world.data
        diff = np.array([d.site(f"hole_B{i}").xpos - d.site(f"hole_A{i}").xpos for i in range(2)])
        # on A's lap face AND over the joint: passing through that height elsewhere is not seating
        return abs(diff[:, 2].mean()) < SEATED_GAP and np.linalg.norm(diff[:, :2], axis=1).max() < SEATED_REACH

    def cue(self, name: str) -> None:
        self.cues.append(name)

    def say(self, text: str) -> None:
        self.messages.append((self.world.time, text))
        self.events.append({"t": round(self.elapsed if hasattr(self, "t0") else 0.0, 2), "msg": text})

    def _sync_target(self) -> None:
        pose = self.arm.commanded_pose()
        self.tgt, self.yaw = pose.pos.copy(), tool_yaw(pose.rot)

    def _run(self, label: str, fn, *a, **kw):
        self.busy, self.current_skill = label, getattr(fn, "__name__", None)
        try:
            return fn(*a, **kw)
        finally:
            self.busy, self.current_skill = None, None
            self._sync_target()

    def estimate(self):
        """What the client would pay if the job were finished now."""
        from dataclasses import replace

        return settle(self.c, replace(self.stats, elapsed_s=self.elapsed, fastened=True))

    # ------------------------------------------------------------ physics observer
    def _observe(self, world) -> None:
        d = world.data
        self._k += 1
        fastened = self.cell.fastener.is_fastened()
        if self.c.wind_n and not fastened:
            t = d.time + self._wind_phase
            mag = self.c.wind_n * np.clip(0.55 + 0.3 * np.sin(0.9 * t) + 0.15 * np.sin(2.7 * t + 1.0), 0, 1)
            ang = 0.6 + 0.5 * np.sin(0.13 * t)
            self.wind = np.array([np.cos(ang), np.sin(ang), 0.0]) * mag
            d.xfrc_applied[self.bid, :3] = self.wind
        if self._k % 10:
            return
        # damage is judged on what the player does; automatic operations (pin unit,
        # AI) are verified by their own skills, and after fastening the test load
        # and the weld act on the joint by design
        self._scan_contacts(d, count_peak=not fastened and self.busy is None)
        if fastened or self.phase in (Phase.FAILED, Phase.DONE):
            return
        if d.xpos[self.bid][2] < self.world.cfg.layout.table_top_z - 0.15:
            self._accident("鋼材が作業台から落下した")
        elif (self.phase == Phase.CARRY and self.contact_ba < 5 and self.cell.grasp_offset is not None
              and self.arm.gripper_opening() < 0.045 and d.ctrl[self.arm.finger_act] < 0.01):
            tcp = self.arm.tcp_pose()
            rel = tcp.rot.T @ (d.xpos[self.bid] - tcp.pos)
            if np.linalg.norm(rel - self.cell.grasp_offset.pos) > DROP_SLIP:
                self._accident("吊り荷が爪からすべった")

    def _scan_contacts(self, d, count_peak: bool = True) -> None:
        m, f6 = self.world.model, np.zeros(6)
        ba, peak = 0.0, 0.0
        for i in range(d.ncon):
            c = d.contact[i]
            b1, b2 = m.geom_bodyid[c.geom1], m.geom_bodyid[c.geom2]
            if self.bid not in (b1, b2):
                continue
            other = b2 if b1 == self.bid else b1
            if other in self.finger_bids:
                continue
            mujoco.mj_contactForce(m, d, i, f6)
            peak += abs(f6[0])
            if other == self.base_bid:
                ba += abs(f6[0])
        self.contact_ba = ba
        if count_peak:  # after fastening, test loads and the weld are not handling damage
            self.stats.peak_force_n = max(self.stats.peak_force_n, float(peak))

    def _accident(self, why: str) -> None:
        self.cue("alarm")
        self.stats.accident = why
        self._end(Phase.FAILED)
        self.say(f"事故: {why}")

    def _end(self, phase: Phase) -> None:
        self.stats.elapsed_s = self.world.time - self.t0
        self.phase = phase

    # ------------------------------------------------------------ real-time control
    def tick(self, cmd: Command, dt: float) -> None:
        """Advance `dt` seconds of simulated time under the player's command."""
        n = max(1, min(8, round(dt * CONTROL_HZ)))
        if self.busy or self.phase in (Phase.DONE, Phase.FAILED, Phase.RESTING):
            self.world.step(n * self.arm.substeps)
            return
        fine = cmd.fine
        for _ in range(n):
            step = np.asarray(cmd.move, float) * (FINE_SPEED if fine else SPEED) / CONTROL_HZ
            if self.contact_ba > PUSH_LIMIT_N and step[2] < 0:
                step[2] = 0.0  # force-limited pressing: the arm will not crush the joint
            if self.contact_ba > 1.6 * PUSH_LIMIT_N:
                step[2] = 0.2e-3
            step, auto_yaw = self._assist_motion(cmd, step)
            new = self._clamp(self.tgt + step)
            yaw = self.yaw + (cmd.yaw * (FINE_YAW_RATE if fine else YAW_RATE) if cmd.yaw else auto_yaw) / CONTROL_HZ
            res = self.arm.stream_tcp(Pose(new, sk._rz(yaw) @ sk.TOOL_DOWN), 1.0 / CONTROL_HZ)
            self.reach_warn = res > 5e-3
            if not self.reach_warn:
                self.tgt, self.yaw = new, yaw
            self.world.step(self.arm.substeps)
        self._record(cmd)

    def _assist_motion(self, cmd: Command, step: np.ndarray) -> tuple[np.ndarray, float]:
        """かんたん操作 while the player only drives sideways (no R/F, no Q/E).

        The tool turns by itself to match the member (or the joint), and rises to a
        safe travelling height, so moving sideways alone (arrows / click) gets you anywhere without collisions.
        Returns the (possibly lifted) step and a yaw rate in rad/s.
        """
        if self.phase not in (Phase.PICK, Phase.CARRY) or self.seated:
            return step, 0.0
        g = self.guide()
        yaw_err = -np.radians(g["dyaw_deg"]) if g["mode"] == "grasp" else self._joint_yaw_error()
        auto_yaw = float(np.clip(yaw_err * 3.0, -YAW_RATE, YAW_RATE))
        sideways = np.linalg.norm(np.asarray(cmd.move, float)[:2]) > 0 and cmd.move[2] == 0
        travel_z = self.world.cfg.layout.table_top_z + TRAVEL_CLEARANCE
        if sideways and self.tgt[2] < travel_z and self._near() is None:
            step = step.copy()
            step[2] = min(SPEED / CONTROL_HZ, travel_z - self.tgt[2])
        return step, auto_yaw

    def _joint_yaw_error(self) -> float:
        """Turn needed so B's hole line is parallel to A's."""
        d = self.world.data
        a = d.site("hole_A1").xpos - d.site("hole_A0").xpos
        b = d.site("hole_B1").xpos - d.site("hole_B0").xpos
        return float((np.arctan2(a[1], a[0]) - np.arctan2(b[1], b[0]) + np.pi) % (2 * np.pi) - np.pi)

    def _near(self) -> float | None:
        """Horizontal distance to the current target, if within the robot's own reach-in range."""
        g = self.guide()
        if g["mode"] == "grasp":
            dist, radius = float(np.linalg.norm(g["points"][0])), GRAB_RADIUS
        else:
            dist, radius = float(np.mean([np.linalg.norm(p) for p in g["points"]])), PLACE_RADIUS
        return dist if dist <= radius else None

    def _clamp(self, p: np.ndarray) -> np.ndarray:
        act = self.arm.tcp_pose().pos
        lead = p - act
        if np.linalg.norm(lead) > MAX_LEAD:
            p = act + lead * MAX_LEAD / np.linalg.norm(lead)
        r = np.linalg.norm(p[:2])
        if r > 1.45:
            p[:2] *= 1.45 / r
        if r < 0.30:
            p[:2] *= 0.30 / max(r, 1e-6)
        p[2] = np.clip(p[2], self.world.cfg.layout.table_top_z + 0.02, 1.4)
        return p

    def _record(self, cmd: Command) -> None:
        d = self.world.data
        tcp = self.arm.tcp_pose().pos
        self.demo.append([self.elapsed, *np.asarray(cmd.move, float), cmd.yaw, float(cmd.fine), *self.tgt, self.yaw,
                          *tcp, *self.arm.joint_positions(), float(d.ctrl[self.arm.finger_act]),
                          list(Phase).index(self.phase), self.contact_ba])

    # ------------------------------------------------------------ テンポ操作 (mini-games): the robot drives,
    # the player supplies the two numbers a crew actually judges by eye: where to grip, and where to aim
    def mg_approach(self) -> None:
        """Robot moves over member B on the rack."""
        d = self.world.data
        top = d.xpos[self.bid] + d.xmat[self.bid].reshape(3, 3) @ grip_point(self.world.cfg.member_b) + [0, 0, 0.25]
        self._run("ロボットが鋼材Bへ", self.arm.move_tcp, Pose(top, sk.TOOL_DOWN), 1.6)

    def mg_grab(self, along: float) -> bool:
        """Grip `along` metres from the middle (the player's timing). Physics decides if it holds."""
        self.arm.set_compliance(1.0)
        out = self._run("把持", sk.grasp, self.cell, MEMBER, 0.06, along)
        self.cue("clunk")
        if not out.success:
            self.say("つかみ損ねた。もう一度")
            self._run("爪を開く", self.arm.set_gripper, 0.07, 0.3)
            return False
        self.phase = Phase.CARRY
        if abs(along) > OFF_CENTRE_WARN:
            self.say(f"中央から{abs(along) * 100:.0f}cm の位置をつかんだ。傾いて滑りやすい")
        else:
            self.say("把持OK！")
        return True

    def mg_carry(self, duration: float = 3.0) -> bool:
        target = builder.member_b_target(self.world.cfg).tolist()
        out = self._run("ロボットが継手へ搬送", sk.lift_and_transport, self.cell, MEMBER, target, 0.03, 0.25, duration, 0.03)
        return self.phase != Phase.FAILED and out is not None

    def mg_place(self, aim_mm: tuple[float, float]) -> float:
        """Align with the player's aim error (mm) and seat. Returns the worst hole offset (mm)."""
        self._run("孔合わせ", sk.align, self.cell, MEMBER, BASE, 0.015, None, 6, tuple(aim_mm))
        self._run("据付け", sk.seat, self.cell, MEMBER, BASE)
        self.cue("clunk")
        return float(max(self.guide()["per_hole_mm"]))

    def mg_fasten_choice(self) -> str:
        """What the measured offset allows: 'bolt', 'pin' or 'retry'."""
        if not self.seated:
            return "retry"
        err = max(self.guide()["per_hole_mm"])
        if err <= self.world.cfg.bolt.clearance * 1000:
            return "bolt"
        return "pin" if err <= PIN_CAPTURE_MM else "retry"

    def mg_retry(self) -> None:
        self.stats.realigns += 1  # a rework: counted in the settlement
        self.say("孔ずれが大きすぎる。持ち上げて合わせ直し")

    # ------------------------------------------------------------ かんたん操作: one key for the next step
    def next_action(self) -> tuple[str, bool]:
        """(label, available now) of what Enter will do: shown on the HUD."""
        p = self.phase
        if p in (Phase.PICK, Phase.RESTING) and not self.seated:
            return ("つかむ", True) if self._near() is not None else (f"つかむ（鋼材Bまであと{self._gap_cm()}cm）", False)
        if p in (Phase.CARRY, Phase.RESTING) and self.seated:
            return "締結する（ボルト／必要ならピン）", True
        if p == Phase.CARRY:
            return ("継手に据える", True) if self._near() is not None else (f"継手に据える（あと{self._gap_cm()}cm）", False)
        if p == Phase.FASTENED:
            return "手を放して検査へ", True
        return "", False

    def _gap_cm(self) -> int:
        g = self.guide()
        radius = GRAB_RADIUS if g["mode"] == "grasp" else PLACE_RADIUS
        dist = float(np.mean([np.linalg.norm(p) for p in g["points"]]))
        return max(1, int(np.ceil((dist - radius) * 100)))

    def action(self) -> None:
        """Enter: do whatever comes next. The robot finishes the fine positioning itself."""
        if self.busy or self.phase in (Phase.DONE, Phase.FAILED):
            return
        label, ok = self.next_action()
        if not ok:
            return self.say("もう少し近づこう: " + label) if label else None
        if self.phase == Phase.FASTENED:
            return self.finish()
        if self.seated:
            return self._auto_fasten()
        if self.phase in (Phase.PICK, Phase.RESTING):
            return self._auto_grab()
        return self._auto_place()

    def _auto_grab(self) -> None:
        self.arm.set_compliance(1.0)
        out = self._run("ロボットが把持中", sk.grasp, self.cell, MEMBER)
        self.cue("clunk")
        if out.success:
            self.phase = Phase.CARRY
            self.say("把持OK。矢印キーかクリックで鋼材Aの継手まで運ぼう")
        else:
            self.say("つかみ損ねた。もう一度 Enter")

    def _auto_place(self) -> None:
        self._run("ロボットが孔合わせ中", sk.align, self.cell, MEMBER, BASE, hover=0.015)
        self._run("ロボットが据付け中", sk.seat, self.cell, MEMBER, BASE)
        self.cue("clunk")
        if self.seated:
            err = max(self.guide()["per_hole_mm"])
            self.say(f"据付けOK（孔ずれ {err:.1f}mm）。Enter で締結")
        else:
            self.say("据付けできなかった。少し動かしてもう一度 Enter")

    def _auto_fasten(self) -> None:
        """Bolt if the holes are within the clearance, otherwise drive the pin if it can catch them."""
        err = max(self.guide()["per_hole_mm"])
        if err <= self.world.cfg.bolt.clearance * 1000:
            return self.bolt()
        if self.phase == Phase.RESTING:
            return self.say(f"孔ずれ {err:.1f}mm でボルトが入らない。G でつかみ直してから Enter")
        if err <= PIN_CAPTURE_MM:
            self.say(f"孔ずれ {err:.1f}mm はボルトが入らない → ドリフトピンで引き寄せる")
            return self.drive_pin()
        self.say(f"孔ずれ {err:.1f}mm が大きい → 持ち上げて合わせ直す")
        self._auto_place()

    # ------------------------------------------------------------ player actions (manual keys)
    def toggle_grip(self) -> None:
        if self.busy or self.phase in (Phase.DONE, Phase.FAILED):
            return
        if self.phase == Phase.FASTENED:
            return self.finish()
        if self.phase in (Phase.PICK, Phase.RESTING):
            return self._close_grip()
        seated = self.seated
        on_rack = np.linalg.norm(self.world.data.xpos[self.bid] - self.rack_pose) < 0.01
        self.phase = Phase.RESTING if seated or on_rack else Phase.CARRY
        if not (seated or on_rack):
            self._run("爪を開く", self.arm.set_gripper, 0.07, 0.8)
            if self.phase != Phase.FAILED:
                self._accident("吊り荷を空中で離した")
            return
        self._run("爪を開く", self.arm.set_gripper, 0.07, 0.5)
        if seated:
            self.say("鋼材Aの上に仮置きした（未締結）。G でつかみ直し / B でボルト")
        else:
            self.phase = Phase.PICK
            self.say("ラックに戻した")

    def _close_grip(self) -> None:
        aim = self.guide()  # where the jaws were relative to the leg, before the squeeze
        self._run("把持", self.arm.set_gripper, GRIP_CLOSE, 0.7)
        ok = self._grasp_ok()
        self.cue("clunk")
        if not ok:
            self._run("爪を開く", self.arm.set_gripper, 0.07, 0.4)
            self.say("つかみ損ね: " + self._miss_reason(aim))
            return
        self.cell.grasp_offset = sk.measure_grasp_offset(self.cell, MEMBER)
        self.phase = Phase.CARRY
        along = abs(self._grip_along())
        if along > OFF_CENTRE_WARN:
            self.say(f"把持OK。ただし中央から{along * 100:.0f}cm 離れている。傾いて滑りやすいので静かに運ぼう")
        else:
            self.say("把持OK。鋼材Aの継手まで運ぼう")

    def _grip_along(self) -> float:
        """How far along the member (m) the jaws hold it, from its middle."""
        d = self.world.data
        tcp = self.arm.tcp_pose().pos
        return float(d.xmat[self.bid].reshape(3, 3)[:, 0] @ (tcp - d.xpos[self.bid]))

    @staticmethod
    def _miss_reason(aim: dict) -> str:
        side = np.linalg.norm(aim["points"][0]) * 1000
        if abs(aim["dz"]) > 0.015:
            return "爪の高さを合わせよう（ゲージの「高さ」を0に）" if aim["dz"] > 0 else "爪が低すぎて平らな脚に当たった。少し上げよう"
        if side > 25:
            return f"爪の間に立ち上がり（縦の脚）が入っていない（{side:.0f}mmずれ）"
        if abs(aim["dyaw_deg"]) > 15:
            return f"爪の向きが鋼材と{aim['dyaw_deg']:+.0f}°ずれている。Q/Eで合わせよう"
        return "はさむ力が足りない。ゲージの中心に合わせてもう一度"

    def _grasp_ok(self) -> bool:
        """Something is squeezed between the jaws (the leg, or the leg at an angle) with real force.

        Whether that grip then *holds* during transport is left to the physics.
        """
        opening = self.arm.gripper_opening()
        pads = sum(self.cell.force.contact_force(f, MEMBER) for f in ("finger_l", "finger_r"))
        return grip_width(self.world.cfg.member_b) / 2 - 0.003 < opening < 0.03 and pads > 100

    def bolt(self) -> None:
        if self.busy or self.phase not in (Phase.CARRY, Phase.RESTING):
            return
        if not self.seated:
            return self.say("まず鋼材Aの上に着座させよう（F で下げる）")
        out = sk.insert_bolts(self.cell, MEMBER, BASE)
        if not out.success:
            self.stats.bolt_misfits += 1
            self.cue("buzz")
            offs = " / ".join(f"{e:.1f}" for e in out.metrics["hole_offsets_mm"])
            return self.say(f"ボルトが入らない（孔ずれ {offs}mm > 1.5mm）。合わせ直すか P でドリフトピン")
        self.cue("wrench")
        self._run("本締め", sk.tighten, self.cell, MEMBER, BASE)
        self._fastened()

    def _fastened(self) -> None:
        self.cue("chime")
        self.phase = Phase.FASTENED
        self.world.data.xfrc_applied[self.bid] = 0.0
        self.say("ボルト2本 仮締め完了！")

    def drive_pin(self) -> None:
        if self.busy or self.phase != Phase.CARRY:
            return self.say("ドリフトピンは鋼材をつかんで着座させた状態で使う") if self.phase == Phase.RESTING else None
        if not self.seated:
            return self.say("まず鋼材Aの上に着座させよう（F で下げる）")
        self.stats.pin_used = True
        out = self._run("締結ロボット: ドリフトピン打込み", sk.drift_pin, self.cell, MEMBER, BASE)
        if not out.success:
            self.stats.pin_jams += 1
            self.cue("buzz")
            self._run("ピン引き抜き", sk.extract_pin, self.cell, MEMBER)
            self.arm.set_compliance(1.0)
            self._sync_target()
            e = out.metrics["hole_error_before_mm"]
            return self.say(f"ピンが詰まった（孔ずれ {e:.1f}mm）。テーパーで呼び込めるのは約4.7mmまで")
        self._run("ピンを軸に旋回して孔2を合わせる", sk.swing_align, self.cell, MEMBER, BASE)
        fit = sk.insert_bolts(self.cell, MEMBER, BASE, holes=(1,))
        if not fit.success:
            self.stats.bolt_misfits += 1
            self._run("ピン引き抜き", sk.extract_pin, self.cell, MEMBER)
            return self.say("孔2にボルトが入らない。角度を合わせ直そう（Q/E）")
        self.cue("wrench")
        self._run("孔2に仮ボルト・仮締め", sk.tighten, self.cell, MEMBER, BASE)
        self._run("シノを抜いて孔1に仮ボルト", sk.extract_pin, self.cell, MEMBER)
        self.say(f"シノで孔ずれ {out.metrics['hole_error_before_mm']:.1f} → {out.metrics['hole_error_after_mm']:.1f}mm")
        self._fastened()

    def assist(self) -> None:
        """Subcontract the current phase to the AI (charged in the settlement)."""
        if self.busy or self.phase not in (Phase.PICK, Phase.RESTING, Phase.CARRY):
            return
        self.stats.ai_assists += 1
        if self.phase in (Phase.PICK, Phase.RESTING):
            self.arm.set_compliance(1.0)
            out = self._run("AIアシスト: 把持", sk.grasp, self.cell, MEMBER)
            if out.success:
                self.phase = Phase.CARRY
                self.say("AIが把持した。運ぶのはあなた")
            return
        if self.seated:
            self._run("AIアシスト: 接触したまま孔合わせ", sk.align, self.cell, MEMBER, BASE, hover=None)
            return self.say("AIが孔を合わせた。B でボルト")
        holes_b = np.mean([self.world.data.site(f"hole_B{i}").xpos for i in range(2)], axis=0)
        holes_a = np.mean([self.world.data.site(f"hole_A{i}").xpos for i in range(2)], axis=0)
        if np.linalg.norm((holes_b - holes_a)[:2]) > 0.08:
            self._run("AIアシスト: 搬送", sk.lift_and_transport, self.cell, MEMBER,
                      builder.member_b_target(self.world.cfg).tolist())
        self._run("AIアシスト: 孔合わせ", sk.align, self.cell, MEMBER, BASE, hover=0.015)
        self._run("AIアシスト: 着座", sk.seat, self.cell, MEMBER, BASE)
        self.say("AIが運んで着座させた。B でボルト")

    def finish(self) -> None:
        self.mg_release()
        self.mg_inspect()

    def mg_release(self) -> None:
        """玉外し: let go of the fastened member and retract."""
        self._run("玉外し・退避", sk.release_and_retract, self.cell, MEMBER)

    def mg_inspect(self) -> None:
        """The crew's work ends here (the clock stops); then the inspection."""
        self.stats.elapsed_s = self.world.time - self.t0
        out = self._run("検査: 静置・試験荷重", sk.inspect_joint, self.cell, MEMBER, BASE)
        self._take_inspection(out.success, out.metrics)
        self._end_done()

    def _take_inspection(self, ok: bool, m: dict) -> None:
        self.stats.fastened = self.cell.fastener.is_fastened()
        self.stats.inspection_ok = bool(ok)
        self.stats.hole_error_mm = m.get("hole_error_at_rest_mm")
        self.stats.shift_under_load_mm = m.get("shift_under_load_mm")
        self.stats.bolt_utilisation = m.get("bolt_shear_utilisation")

    def _end_done(self) -> None:
        self.phase = Phase.DONE  # elapsed_s was frozen when the arm let go
        self.say("検査完了")

    def autopilot(self, plan_path=DEFAULT_PLAN) -> None:
        """Let the AI take the whole job (the same plan as run_mvp.py)."""
        self.stats.autopilot = True
        plan = load_plan(plan_path)
        self.plan_steps = [{"id": st["id"], "name": st["name_ja"], "skill": st["skill"], "state": "todo"} for st in plan["steps"]]
        results = []
        for step, row in zip(plan["steps"], self.plan_steps):
            if self.phase == Phase.FAILED:
                break
            row["state"], self.current_skill = "run", step["skill"]
            self.busy = f"AI施工 {step['id']} {step['name_ja']}"
            r = self.sup.run_step(plan, step)
            results.append(r)
            row["state"], row["evidence"] = ("ok" if r.success else "ng"), r.evidence.value
            self.cue({"grasp": "clunk", "tighten": "wrench", "inspect_joint": "chime"}.get(step["skill"], "coin") if r.success else "buzz")
            if step["skill"] == "release_and_retract":
                self.stats.elapsed_s = self.world.time - self.t0  # the job ends when the arm lets go
            if not r.success:
                break
        self.busy, self.current_skill = None, None
        self.stats.fastened = self.cell.fastener.is_fastened()
        insp = next((r for r in results if "hole_error_at_rest_mm" in r.metrics), None)
        if insp is not None:
            self._take_inspection(insp.success, insp.metrics)
        if self.phase != Phase.FAILED:
            self.stats.elapsed_s = self.stats.elapsed_s or self.world.time - self.t0
            self._end_done()
        self._sync_target()

    # ------------------------------------------------------------ readouts for the HUD
    def guide(self) -> dict:
        """Where the player should aim, in metres (world frame)."""
        d = self.world.data
        if self.phase in (Phase.PICK, Phase.RESTING):
            tcp = self.arm.tcp_pose()
            mem = d.xpos[self.bid] + d.xmat[self.bid].reshape(3, 3) @ grip_point(self.world.cfg.member_b)
            mem_yaw = np.arctan2(d.xmat[self.bid][3], d.xmat[self.bid][0])
            dyaw = (tool_yaw(tcp.rot) - mem_yaw + np.pi / 2) % np.pi - np.pi / 2
            return {"mode": "grasp", "points": [(mem - tcp.pos)[:2]], "dz": float(tcp.pos[2] - mem[2]),
                    "dyaw_deg": float(np.degrees(dyaw))}
        a = np.array([d.site(f"hole_A{i}").xpos for i in range(2)])
        b = np.array([d.site(f"hole_B{i}").xpos for i in range(2)])
        err = (b - a)[:, :2]
        return {"mode": "align", "points": [e for e in err], "dz": float(np.mean(b[:, 2] - a[:, 2])),
                "per_hole_mm": (np.linalg.norm(err, axis=1) * 1000).tolist()}

    def instruction(self) -> str:
        p = self.phase
        if p == Phase.PICK:
            return "矢印キーで動かすか、ラックの鋼材B（白い山形鋼）をクリック → 近づいたら Enter でつかむ"
        if p == Phase.CARRY:
            if self.seated:
                return "据付け完了。Enter で締結（孔ずれに応じてボルトかドリフトピンを自動で選ぶ）"
            return "矢印キーで運ぶか、鋼材Aをクリック → 近づいたら Enter でロボットが孔を合わせて据える"
        if p == Phase.RESTING:
            return "仮置き中（未締結）。Enter で締結"
        if p == Phase.FASTENED:
            return "締結完了！ Enter で爪を開いて退避 → 検査"
        if p == Phase.DONE:
            return "施工完了。Enter で精算へ"
        return "事故発生。Enter で精算へ"

    def demo_arrays(self) -> dict:
        cols = ["t", "cmd_x", "cmd_y", "cmd_z", "cmd_yaw", "fine", "tgt_x", "tgt_y", "tgt_z", "tgt_yaw",
                "tcp_x", "tcp_y", "tcp_z", "q1", "q2", "q3", "q4", "q5", "q6", "gripper_cmd", "phase", "contact_BA_N"]
        return {"columns": np.array(cols), "data": np.array(self.demo, dtype=np.float32).reshape(-1, len(cols))}
