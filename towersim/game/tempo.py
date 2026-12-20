"""テンポ操作 — one member's erection, in the order a tower crew does it; the robot drives.

The player makes the calls a crew makes by eye and hand, each a timing press:
  ① 玉掛け   — where along the member to grip (Enter on the swinging marker). Physics: the
               grip really is made there, and off-centre grips slip more in transport.
  ② 地切り   — strong-wind sites only: lift off in a lull of the (physics) gust.
  ③ 介錯     — the load swings on the way up; tug the tag line (Enter) at the end of each
               swing to calm it. A wide swing hits the tower. Gameplay model: the residual
               swing widens the crosshair you must stop in ④.
  ④ シノ合わせ — stop the drifting crosshair on the hole. That offset goes to the physics
               alignment; the measured hole offset decides whether the シノ (drift pin) can
               catch it (≤4.7 mm) or the member must be lifted and set again.
  ⑤ シノ打込み — strike in rhythm; more strikes the further the holes are off. The pin, the
               bolts and the 仮締め are the physics model.
  ⑥ 本締め   — stop the torque needle in the band for each bolt; over-torque means a new
               bolt. Then the 合いマーク (match mark).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pygame

from towersim.game.scoring import BOLT_CLEARANCE_MM, PIN_CAPTURE_MM
from towersim.game.session import Phase
from towersim.scene.holes import grip_point

GRIP_GREEN, GRIP_YELLOW = 0.07, 0.18  # m from the middle (yellow still holds, with more slip)
MEMBER_SWING = 0.50  # m: the marker sweeps ±50 cm along the 1.2 m member
AUTO_SPEED = 3.0  # the robot's own moves play at 3x so there is no waiting
SWING_LIMIT = 14.0  # deg: beyond this the load touches the tower
TUG_GOOD, TUG_BAD = 0.40, 1.30  # amplitude factor of a tug at the end / middle of a swing
BOLTS = 2
AI_JITTER = 0.02  # s (1σ): the AI's timing error after predicting past its own latency

# the crew's 段取り as the AI's process sheet; evidence = what decides the outcome
STEPS = [("S1", "玉掛け", "PHYSICS_VERIFIED"), ("S2", "地切り（凪待ち）", "PHYSICS_VERIFIED"),
         ("S3", "吊り上げ・介錯", "SIMPLIFIED_MODEL"), ("S4", "シノ合わせ", "PHYSICS_VERIFIED"),
         ("S5", "シノ打込み・仮ボルト", "PHYSICS_VERIFIED"), ("S6", "玉外し", "PHYSICS_VERIFIED"),
         ("S7", "本締め・合いマーク", "SIMPLIFIED_MODEL"), ("S8", "検査", "PHYSICS_VERIFIED")]


@dataclass(frozen=True)
class Level:
    grip_period: float  # s, marker sweep
    aim_amp: float  # mm, crosshair drift
    aim_period: float  # s
    beat: float  # s per hammer ring
    hit_window: float  # ring-size tolerance for a good strike
    torque_period: float  # s for the needle to sweep 0 → 150 %
    torque_band: float  # ± fraction around the specified torque
    swing_period: float  # s, the load's pendulum
    kick: float  # deg of swing at lift-off (calm sites)
    sway: float  # deg of continual forcing (crane slewing)
    carry_s: float  # s of transport (played at 1x: that is when you work the tag line)


LEVEL = {
    "yard": Level(2.0, 5.0, 2.0, 0.70, 0.10, 2.2, 0.15, 1.8, 5.0, 0.5, 6.0),
    "line27": Level(1.5, 6.0, 1.6, 0.60, 0.08, 1.7, 0.10, 1.6, 8.0, 0.8, 6.0),
    "summit": Level(1.15, 7.0, 1.25, 0.50, 0.07, 1.3, 0.08, 1.5, 4.0, 0.8, 6.5),
}

INK, INK2, INK3 = (245, 247, 250), (196, 203, 212), (140, 148, 160)
GREEN, AMBER, RED, GOLD = (72, 200, 120), (245, 175, 50), (238, 84, 72), (255, 206, 84)


def strikes_needed(err_mm: float) -> int:
    """Holes 0.5 mm off take 2 good strikes, 4.5 mm off take 5."""
    return 2 + min(3, int(err_mm / 1.5))


class TempoMixin:
    """Mixed into GameUI: uses its screen, fonts, sounds, session `s` and frame observer."""

    # ------------------------------------------------------------ the job
    def tempo_job(self) -> None:
        """One member, start to inspection. With `self.auto` the AI makes every call."""
        s = self.s
        self.mg = None
        self.ai_rng = np.random.default_rng()
        self._sheet()
        self._step("S1")
        self._auto(s.mg_approach)
        along = self._grab_until_held()
        if s.phase != Phase.CARRY:
            return self._step(None, ok=False)
        careful = abs(along) > GRIP_GREEN
        if careful:
            s.say("端寄りをつかんだ ── 傾くのでゆっくり吊る")
        self._step("S2")
        kick = self._lift_off()
        self._step("S3")
        scale = self._carry_with_tag_line(kick, self.lv.carry_s * (1.25 if careful else 1.0))
        while s.phase == Phase.CARRY:
            self._step("S4")
            err = self._auto(s.mg_place, self._aim(scale))
            if s.mg_fasten_choice() == "retry":
                s.mg_retry()
                continue
            self._step("S5")
            s.say(f"孔ずれ {err:.1f}mm ── シノを打ち込んで孔を通せ！")
            self._strikes(strikes_needed(err))
            self._auto(s.drive_pin)
        if s.phase != Phase.FASTENED:
            return self._step(None, ok=False)
        self._step("S6")
        self._auto(s.mg_release)  # 玉外し first, as on site: then the joint is in plain view
        self._step("S7")
        self._torque_up()
        self._step("S8")
        self._auto(s.mg_inspect)
        self._step(None, ok=bool(s.stats.inspection_ok))

    # ------------------------------------------------------------ the process sheet (AI mode's panel)
    def _sheet(self) -> None:
        rows = [r for r in STEPS if r[0] != "S2" or self.s.c.wind_n]
        self.s.plan_steps = [{"id": i, "name": n, "skill": i, "state": "todo", "ev": ev} for i, n, ev in rows]

    def _step(self, sid: str | None, ok: bool = True) -> None:
        """Close the running step (ok / ng) and start `sid`."""
        for row in self.s.plan_steps:
            if row["state"] == "run" and row["id"] != sid:
                row["state"], row["evidence"] = ("ok" if ok else "ng"), row["ev"]
            if row["id"] == sid:
                row["state"] = "run"

    @property
    def lv(self) -> Level:
        return LEVEL.get(self.s.c.key, LEVEL["line27"])

    def _grab_until_held(self) -> float:
        s = self.s
        while s.phase == Phase.PICK:
            along = self._grip_position()
            if abs(along) > GRIP_YELLOW:
                s.cue("buzz")
                s.stats.regrips += 1  # a redo is a rework
                s.say(f"中央から{abs(along) * 100:.0f}cm ── 重心から遠すぎて吊れない。玉掛けやり直し")
                continue
            good = abs(along) <= GRIP_GREEN
            self._flash("ナイス！" if good else "OK（端寄り）", GREEN if good else AMBER)
            self._auto(s.mg_grab, along)
        return along if s.phase == Phase.CARRY else 0.0

    def _auto(self, fn, *args):
        """Run a robot move at AUTO_SPEED (the frame observer keeps drawing)."""
        base = getattr(self, "base_speed", 1.0)
        self.speed = max(base, AUTO_SPEED)
        try:
            return fn(*args)
        finally:
            self.speed = base

    # ------------------------------------------------------------ mini-game loop
    def _wait_enter(self, kind: str, **state) -> float:
        """Keep the world running until Enter (or the AI's call); returns seconds since it began."""
        s = self.s
        self.mg = {"kind": kind, "t0": s.world.time, **state}
        self.actions.clear()
        try:
            while True:
                s.world.step(s.arm.substeps)
                if getattr(self, "auto", False) and self._ai_calls(kind, s.world.time - self.mg["t0"]):
                    return s.world.time - self.mg["t0"]
                if any(k in self.actions for k in (pygame.K_RETURN, pygame.K_SPACE)):
                    self.actions.clear()
                    return s.world.time - self.mg["t0"]
                if s.phase == Phase.FAILED:
                    return 0.0
        finally:
            self.mg = None

    # ------------------------------------------------------------ the AI's calls
    def _ai_calls(self, kind: str, t: float) -> bool:
        """Would the AI press now? It predicts past its own latency, so what is left is its timing
        jitter (AI_JITTER, drawn once per decision): it lands near, not exactly on, the mark."""
        mg = self.mg
        if "jit" not in mg:
            mg["jit"], mg["prev"] = float(self.ai_rng.normal(0.0, AI_JITTER)), None
        now, prev = t + mg["jit"], mg["prev"]
        mg["prev"] = now
        if prev is None or t < 0.3:  # look before acting
            return False
        if kind == "grip":  # the marker crosses the middle
            return np.sign(self._grip_at(prev)) != np.sign(self._grip_at(now))
        if kind == "lull":  # wait for a real lull; after 12 s settle for a moderate one
            return self._gust() < (0.30 if t < 12.0 else 0.45)
        if kind == "aim":  # the crosshair passes close to the centre (less choosy the longer it waits)
            return float(np.hypot(*self._cross_at(now))) < 0.4 + 0.15 * t
        if kind == "pin":  # the shrinking ring passes the gold one
            ring = lambda x: 1.0 - (x % self.lv.beat) / self.lv.beat  # noqa: E731
            return ring(prev) > 0.3 >= ring(now)
        if kind == "torque":  # the needle reaches 100 %
            return self._torque_at(prev) < 1.0 <= self._torque_at(now)
        return False

    def _ai_tugs(self) -> bool:
        sw = self.swing
        a, now = self._swing_amp(), self.s.world.time
        if a > 1.5 and abs(np.degrees(sw["th"])) > 0.9 * a and now > sw.get("next_tug", 0.0):
            sw["next_tug"] = now + 0.3
            return True
        return False

    def _grip_position(self) -> float:
        return self._grip_at(self._wait_enter("grip"))

    def _grip_at(self, t: float) -> float:
        return MEMBER_SWING * float(np.sin(2 * np.pi * t / self.lv.grip_period))

    # ------------------------------------------------------------ ② 地切り, ③ 介錯
    def _gust(self) -> float:
        """The physics gust on the member, 0..1 of the contract's peak."""
        return float(np.linalg.norm(self.s.wind) / self.s.c.wind_n) if self.s.c.wind_n else 0.0

    def _lift_off(self) -> float:
        """Swing (deg) the load starts with. On a windy site the player picks the moment."""
        if not self.s.c.wind_n:
            return self.lv.kick
        self._wait_enter("lull")
        g = self._gust()
        self._flash("凪で地切り！" if g < 0.45 else "突風の中で吊った…", GREEN if g < 0.45 else RED)
        return 3.0 + 14.0 * g * g

    def _carry_with_tag_line(self, kick: float, duration: float) -> float:
        """Transport at 1x while the player works the tag line. Returns the crosshair scale."""
        w = 2 * np.pi / self.lv.swing_period
        self.swing = {"th": np.radians(kick), "om": 0.0, "w": w, "last": self.s.world.time, "cool": 0.0}
        self.mg = {"kind": "tag", "t0": self.s.world.time}
        self.actions.clear()
        try:
            self.s.mg_carry(duration)
        finally:
            self.mg = None
        a = self._swing_amp()
        self._flash(f"振れ {a:.0f}°", GREEN if a < 4 else AMBER if a < 9 else RED)
        return 0.7 + 0.6 * min(a / 8.0, 1.5)

    def _swing_amp(self) -> float:
        sw = self.swing
        return float(np.degrees(np.hypot(sw["th"], sw["om"] / sw["w"])))

    def _tag_step(self) -> None:
        """Advance the pendulum to the current sim time and take any tug (Enter)."""
        s, sw = self.s, self.swing
        now = s.world.time
        dt, sw["last"] = now - sw["last"], now
        drive = np.radians(self.lv.sway + 2.5 * self._gust())
        for _ in range(4):
            h = dt / 4
            sw["om"] += h * (-sw["w"] ** 2 * (sw["th"] - drive * np.sin(0.93 * sw["w"] * now)))
            sw["th"] += h * sw["om"]
        ai = getattr(self, "auto", False) and self._ai_tugs()
        if ai or any(k in self.actions for k in (pygame.K_RETURN, pygame.K_SPACE)):
            self.actions.clear()
            self._tug()
        if self._swing_amp() > SWING_LIMIT and now > sw["cool"]:
            s.stats.swing_hits += 1
            s.cue("buzz")
            s.say("吊り荷が振れて鉄塔に当たった！ 巻上げ停止 → 振れ止め")
            self._scale_swing(5.0 / self._swing_amp())
            sw["cool"] = now + 1.0

    def _tug(self) -> None:
        sw, a = self.swing, self._swing_amp()
        if a < 0.8:
            return
        if abs(np.degrees(sw["th"])) >= 0.65 * a:  # at the end of a swing: the rope takes the energy out
            self._scale_swing(TUG_GOOD)
            self.s.cue("clunk")
            self._flash("介錯OK", GREEN)
        else:  # mid-swing: the tug only adds to it
            self._scale_swing(TUG_BAD)
            self._flash("逆効果！", RED)

    def _scale_swing(self, k: float) -> None:
        self.swing["th"] *= k
        self.swing["om"] *= k

    # ------------------------------------------------------------ ④ シノ合わせ, ⑤ シノ打込み
    def _aim(self, scale: float = 1.0) -> tuple[float, float]:
        """Stop the drifting crosshair: its offset (mm, camera-relative) becomes the aim error."""
        self.aim_scale = scale
        t = self._wait_enter("aim")
        vx, vy = self._cross_at(t)
        fwd, right = self.rig.axes()
        world = right * vx + fwd * vy
        err = float(np.hypot(vx, vy))
        self._flash(f"{err:.1f}mm", GREEN if err <= BOLT_CLEARANCE_MM else AMBER if err <= PIN_CAPTURE_MM else RED)
        return float(world[0]), float(world[1])

    def _cross_at(self, t: float) -> tuple[float, float]:
        p, amp = self.lv.aim_period, self.lv.aim_amp * getattr(self, "aim_scale", 1.0)
        return amp * float(np.sin(2 * np.pi * t / p)), amp * float(np.sin(2 * np.pi * t / (p * 0.71) + 1.1))

    def _strikes(self, need: int) -> None:
        """Rhythm: hit Enter as the shrinking ring meets the target ring.

        A good strike drives the pin one notch, a mistimed one a quarter of that, so bad
        timing costs time and the pin always goes in."""
        s, beat = self.s, self.lv.beat
        power = 0.0
        while power < need - 1e-6 and s.phase != Phase.FAILED:
            t = self._wait_enter("pin", good=power, need=need)
            ring = 1.0 - (t % beat) / beat  # 1 → 0 within a beat; target at 0.3
            if abs(ring - 0.3) < self.lv.hit_window:
                power += 1.0
                s.cue("clang")
                self._flash("カーン！", GOLD)
            else:
                power += 0.25
                s.cue("clunk")
                self._flash("コツン（浅い）", AMBER)

    # ------------------------------------------------------------ ⑥ 本締め → 合いマーク
    def _torque_at(self, t: float) -> float:
        """Fraction of the specified torque on the wrench: climbs 0 → 1.5, then starts over."""
        return 1.5 * (t % self.lv.torque_period) / self.lv.torque_period

    def _torque_up(self) -> None:
        s, band = self.s, self.lv.torque_band
        for i in range(BOLTS):
            while s.phase != Phase.FAILED:
                q = self._torque_at(self._wait_enter("torque", bolt=i))
                if abs(q - 1.0) <= band:
                    s.cue("wrench")
                    self._flash(f"カチッ 規定トルク {q * 100:.0f}%", GREEN)
                    break
                if q < 1.0:
                    s.cue("clunk")
                    self._flash(f"締め不足 {q * 100:.0f}% → 締め直し", AMBER)
                else:
                    s.cue("buzz")
                    s.stats.bolts_replaced += 1
                    s.say(f"過締め {q * 100:.0f}% ── ボルトが伸びた。新品に交換")
                    self._flash(f"過締め {q * 100:.0f}%", RED)
        s.say("本締め完了 ── 合いマーク記入")

    def _flash(self, text: str, color) -> None:
        self.flash = (text, color, self.s.world.time)

    # ------------------------------------------------------------ drawing (called from the HUD)
    def draw_tempo(self) -> None:
        mg = getattr(self, "mg", None)
        if mg is not None:
            t = self.s.world.time - mg["t0"]
            draw = {"grip": self._draw_grip, "aim": self._draw_aim, "pin": self._draw_pin, "lull": self._draw_lull,
                    "tag": self._draw_tag, "torque": self._draw_torque}[mg["kind"]]
            draw(t, mg)
        self._draw_flash()

    def _card(self, title: str, sub: str, y: int = 104) -> None:
        x, w = self_w(self) // 2 - 330, 660
        if getattr(self, "auto", False):  # between the wind panel (left) and the process sheet (right)
            title = "AI: " + title.split(" ── ")[0] + " ── AIが判断"
            x, w, y = 330, 596, 84
        self._panel(x, y, w, 62, (20, 40, 70, 215))
        self._text(title, self.f["b"], (x + 20, y + 6))
        self._text(sub, self.f["xs"], (x + 20, y + 38), INK2)

    def _draw_grip(self, t: float, mg: dict) -> None:
        self._card("① 玉掛け ── 重心（中央の緑）で Enter！", "黄色でも吊れるが傾いて滑りやすく、遅くなる。赤は吊れない")
        w, h = self_w(self), self_h(self)
        x0, bw, y = w // 2 - 300, 600, h - 250
        pygame.draw.rect(self.screen, (40, 46, 58), (x0, y, bw, 26), border_radius=6)
        scale = bw / 1.2  # px per metre: the bar is the 1.2 m member
        for lim, col in ((GRIP_YELLOW, AMBER), (GRIP_GREEN, GREEN)):
            pygame.draw.rect(self.screen, col, (w // 2 - lim * scale, y, 2 * lim * scale, 26), border_radius=6)
        x = self._grip_at(t)
        px = int(w // 2 + x * scale)
        pygame.draw.polygon(self.screen, INK, [(px, y - 4), (px - 10, y - 20), (px + 10, y - 20)])
        pygame.draw.line(self.screen, INK, (px, y - 4), (px, y + 30), 3)
        self._text("鋼材B（1.2m）", self.f["xs"], (x0, y + 32), INK3)
        d = self.s.world.data
        bid = self.s.bid
        p = d.xpos[bid] + d.xmat[bid].reshape(3, 3) @ (grip_point(self.s.world.cfg.member_b) + [x, 0, 0.045])
        col = GREEN if abs(x) <= GRIP_GREEN else AMBER if abs(x) <= GRIP_YELLOW else RED
        self.marks = [(p, 0.05, (*[c / 255 for c in col], 0.9))]

    def _draw_aim(self, t: float, mg: dict) -> None:
        self._card("④ シノ合わせ ── 十字が孔の中心に来た瞬間に Enter！",
                   f"{PIN_CAPTURE_MM:.1f}mm（黄）を超えるとシノが入らず吊り直し。ずれが小さいほど打込みが楽")
        cx, cy, r_px = self_w(self) // 2, self_h(self) // 2 + 60, 190
        scale = r_px / 10.5  # px per mm: the whole Φ17.5 hole fits in the panel
        self._panel(cx - r_px - 20, cy - r_px - 20, 2 * r_px + 40, 2 * r_px + 40, (12, 16, 24, 190))
        pygame.draw.circle(self.screen, (24, 28, 36), (cx, cy), int(8.75 * scale))  # the hole in A (Φ17.5)
        pygame.draw.circle(self.screen, AMBER, (cx, cy), int(PIN_CAPTURE_MM * scale), 3)
        pygame.draw.circle(self.screen, GREEN, (cx, cy), int(BOLT_CLEARANCE_MM * scale), 3)
        vx, vy = self._cross_at(t)
        px, py = int(cx + vx * scale), int(cy - vy * scale)
        err = np.hypot(vx, vy)
        col = GREEN if err <= BOLT_CLEARANCE_MM else AMBER if err <= PIN_CAPTURE_MM else RED
        pygame.draw.circle(self.screen, col, (px, py), int(8.75 * scale), 2)  # B's hole
        pygame.draw.line(self.screen, col, (px - 22, py), (px + 22, py), 3)
        pygame.draw.line(self.screen, col, (px, py - 22), (px, py + 22), 3)
        self._text(f"{err:4.1f} mm", self.f["b"], (cx - 40, cy + r_px - 10), col)

    def _draw_pin(self, t: float, mg: dict) -> None:
        self._card(f"⑤ シノ打込み ── 輪が重なった瞬間に Enter！（{mg['good']:.2f}/{mg['need']}）",
                   "テーパーのついたシノで孔を引き寄せ、残りの孔に仮ボルト → シノを抜いてボルト")
        cx, cy = self_w(self) // 2, self_h(self) // 2 + 40
        ring = 1.0 - (t % self.lv.beat) / self.lv.beat
        pygame.draw.circle(self.screen, GOLD, (cx, cy), int(0.3 * 200), 6)
        pygame.draw.circle(self.screen, INK, (cx, cy), max(4, int(ring * 200)), 3)
        for i in range(mg["need"]):
            fill = min(1.0, max(0.0, mg["good"] - i))
            pygame.draw.circle(self.screen, (70, 78, 90), (cx - 20 * (mg['need'] - 1) + i * 40, cy + 110), 12)
            if fill > 0:
                pygame.draw.circle(self.screen, GOLD, (cx - 20 * (mg['need'] - 1) + i * 40, cy + 110), max(3, int(12 * fill)))

    def _draw_lull(self, t: float, mg: dict) -> None:
        self._card("② 地切り ── 風が弱まった瞬間に Enter！", "突風の中で吊ると、吊り荷が大きく振れる（待つほど工期は減る）")
        g = self._gust()
        x0, bw, y = self_w(self) // 2 - 300, 600, self_h(self) - 250
        pygame.draw.rect(self.screen, (40, 46, 58), (x0, y, bw, 26), border_radius=6)
        pygame.draw.rect(self.screen, GREEN, (x0, y, int(0.45 * bw), 26), border_radius=6)
        col = GREEN if g < 0.45 else AMBER if g < 0.75 else RED
        pygame.draw.rect(self.screen, col, (x0, y + 6, int(min(g, 1.0) * bw), 14), border_radius=4)
        self._text(f"突風 {g * 100:3.0f}%", self.f["b"], (x0, y + 32), col)

    def _draw_tag(self, t: float, mg: dict) -> None:
        self._tag_step()
        self._card("③ 介錯 ── 振れが端で止まる瞬間に Enter（ロープを引く）",
                   f"真ん中で引くと逆効果。{SWING_LIMIT:.0f}° を超えると鉄塔に当たる。残った振れは孔合わせを難しくする")
        cx, top, L = (230, 250, 170) if self.auto else (self_w(self) - 230, 200, 170)  # AI mode: the sheet is on the right
        self._panel(cx - 190, top - 20, 380, L + 90, (12, 16, 24, 190))
        th, a = self.swing["th"], self._swing_amp()
        for lim, col in ((SWING_LIMIT, RED),):
            for sgn in (-1, 1):
                r = np.radians(lim * sgn * 2.5)
                pygame.draw.line(self.screen, col, (cx, top), (cx + L * np.sin(r), top + L * np.cos(r)), 2)
        vis = th * 2.5  # exaggerated so a few degrees read on screen
        bx, by = cx + L * np.sin(vis), top + L * np.cos(vis)
        col = GREEN if a < 4 else AMBER if a < 9 else RED
        pygame.draw.line(self.screen, INK2, (cx, top), (bx, by), 2)
        pygame.draw.rect(self.screen, col, (bx - 40, by - 6, 80, 12), border_radius=3)
        self._text(f"振れ {a:4.1f}°", self.f["b"], (cx - 50, top + L + 26), col)

    def _draw_torque(self, t: float, mg: dict) -> None:
        band = self.lv.torque_band
        self._card(f"⑥ 本締め ── 規定トルクの帯で Enter！（ボルト {mg['bolt'] + 1}/{BOLTS}）",
                   f"±{band * 100:.0f}% の緑帯。足りなければ締め直し、締め過ぎはボルト交換（手戻り）")
        x0, bw, y = self_w(self) // 2 - 300, 600, self_h(self) - 250
        pygame.draw.rect(self.screen, (40, 46, 58), (x0, y, bw, 26), border_radius=6)
        sc = bw / 1.5
        pygame.draw.rect(self.screen, GREEN, (x0 + (1 - band) * sc, y, 2 * band * sc, 26))
        pygame.draw.rect(self.screen, RED, (x0 + (1 + band) * sc, y, bw - (1 + band) * sc, 26), border_radius=6)
        q = self._torque_at(t)
        px = int(x0 + q * sc)
        pygame.draw.line(self.screen, INK, (px, y - 10), (px, y + 36), 4)
        self._text(f"{q * 100:3.0f}%", self.f["b"], (x0, y + 32), INK)

    def _draw_flash(self) -> None:
        fl = getattr(self, "flash", None)
        if fl is None:
            return
        age = self.s.world.time - fl[2]
        if age > 0.9:
            self.flash = None
            return
        surf = self.f["h1"].render(fl[0], True, fl[1])
        surf.set_alpha(int(255 * (1 - age / 0.9)))
        self.screen.blit(surf, (self_w(self) // 2 - surf.get_width() // 2, int(self_h(self) * 0.30 - 40 * age)))


def self_w(ui) -> int:
    return ui.screen.get_width()


def self_h(ui) -> int:
    return ui.screen.get_height()
