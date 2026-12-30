"""鉄塔請負 ── 基礎＋1段目（縦切り版）。プレイヤーは監督役で、要所だけ直接操作する。

流れ: チュートリアル → ①基礎の据付 → ②資材の自動運搬 → ③1段目の組立 → ④本締め
      → ⑤合いマーク点検 → ⑥完了検査 → 精算（ランク・報酬）

The flow is written as plain blocking functions; every one of them advances by
calling `_tick()`, which reads input, moves site time on, and draws one frame.
"""

from __future__ import annotations

import json
import time
from datetime import datetime

import mujoco
import numpy as np
import pygame

from towersim.game.ui import (ACCENT, BAD_RED, FPS, GOLD, H, INK, INK2, INK3, OK_GREEN, OUT, PANEL, PIN_AMBER, RANK_COLOR,
                              W, GameUI, Quit, ease)
from towersim.site import model as M
from towersim.site import scene as S

PHASES = [("found", "基礎の据付"), ("haul", "資材の自動運搬"), ("erect", "1段目の組立"), ("bolt", "本締め"),
          ("marks", "合いマーク点検"), ("inspect", "完了検査")]
SLING = 1.4  # hook to the top of a hanging member (m)
SAFE_Z = 8.0  # hook height while slewing over the tower
SWING_T = 1.7  # period of the tag-line swing (game model)
SWING_LIMIT = 14.0
SWING_DONE = 2.5
AIM_CAPTURE_MM = 5.0
TORQUE_P = 1.5


class Abort(Exception):
    """The player left the job from the pause menu."""


def smooth(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


class SiteGame(GameUI):
    def __init__(self, with_site: bool = True, fast: bool = False, bot=None, render_every: int = 1):
        super().__init__(with_site)
        pygame.display.set_caption("鉄塔請負 ── 基礎＋1段目")
        self.fast, self.bot, self.render_every = fast, bot, render_every
        self.model = self.data = self.poser = self.view = None
        self.frame_no = 0
        self.menu_sel = 0

    # ================================================================ top level
    def run(self, start: str | None = None) -> None:
        try:
            while True:
                choice, start = start or self.menu(), None
                if choice is None:
                    return
                if choice == "joint":
                    self.contracts_loop()
                    pygame.display.set_caption("鉄塔請負 ── 基礎＋1段目")
                else:
                    self.play_site()
        except Quit:
            pass
        finally:
            self.sfx.stop_all()
            pygame.quit()

    def _ensure_world(self) -> None:
        if self.model is None:
            self._loading("現場を読み込み中…")
            self.model = S.load_site_model()
            self.data = mujoco.MjData(self.model)
            self.poser = S.Poser(self.model, self.data)
            self.view = mujoco.Renderer(self.model, H, W)
            self.cam = mujoco.MjvCamera()

    def menu(self) -> str | None:
        self._ensure_world()
        self.site = M.Site(seed=0)
        self._reset_world()
        items = [("site", "新しい工事: 基礎＋1段目を建てる", "約6〜8分。監督としてロボットに指示を出し、要所は自分で操作"),
                 ("joint", "継手の訓練（旧モード）", "主柱材の継手1か所を、物理計算のシノ・ボルトで仕上げる")]
        t0 = time.perf_counter()
        while True:
            for e in self._events():
                if e.type != pygame.KEYDOWN:
                    continue
                if e.key == pygame.K_ESCAPE:
                    return None
                if e.key in (pygame.K_UP, pygame.K_DOWN):
                    self.menu_sel = (self.menu_sel + 1) % len(items)
                    self.sfx.play("coin", 0.5)
                if e.key in (pygame.K_RETURN, pygame.K_KP_ENTER):
                    self.sfx.play("clunk")
                    return items[self.menu_sel][0]
            t = time.perf_counter() - t0
            self._set_cam((11.0, 3.0, 5.0), 46.0, 200.0 + 5.0 * t, -16.0)
            self._render_3d()
            self._shade((8, 12, 20, 120))
            self._text("鉄塔請負", self.f["hero"], (64, 40))
            self._text("TOWER CONTRACT ── 完全ロボット化された現場を、監督として率いる", self.f["b"], (70, 138), INK2)
            for i, (_, title, sub) in enumerate(items):
                y = 220 + i * 120
                sel = i == self.menu_sel
                self._panel(64, y, 760, 100, (40, 60, 90, 215) if sel else PANEL, ACCENT if sel else None)
                self._text(title, self.f["b"], (90, y + 18))
                self._text(sub, self.f["s"], (90, y + 58), INK2)
            best = [h["rank"] for h in self._site_history()]
            if best:
                self._text(f"これまでの最高評価: {min(best, key='SABCD'.index)}  ({len(best)}回完工)", self.f["s"], (64, 480), INK2)
            self._text("↑↓ 選ぶ    Enter 決定    Esc 終了", self.f["s"], (64, H - 46), INK2)
            pygame.display.flip()
            self.clock.tick(FPS)

    # ================================================================ the job
    def play_site(self, seed: int | None = None) -> dict | None:
        self._ensure_world()
        seed = int(time.time()) % 100000 if seed is None else seed
        self.site = M.Site(seed=seed)
        self._reset_world()
        self.wall0 = time.perf_counter()
        self.frames = 0
        try:
            self.phase = "tutorial"
            self._tutorial()
            self.clock_on = True
            self.phase = "found"
            self._foundation()
            self.phase = "haul"
            self._haul()
            self.phase = "erect"
            self._erect()
            self.phase = "bolt"
            self._bolting()
            self.phase = "marks"
            self._marks()
            self.phase = "inspect"
            rows = self._inspection()
        except Abort:
            self.sfx.stop_all()
            return None
        rec = self._save(rows)
        self._result(rec, rows)
        return rec

    def _reset_world(self) -> None:
        mujoco.mj_resetData(self.model, self.data)
        P, site = self.poser, self.site
        self.mode, self.mg = "idle", {}
        self.toasts: list[tuple[str, tuple, float]] = []
        self.hints: list[tuple[str, str]] = []
        self.clock_on, self.speed, self.ff = False, 1.0, False
        self.dt, self.phase = 1.0 / FPS, "tutorial"
        self.shot = ((11.0, 3.0, 5.0), 46.0, 210.0, -16.0)
        self.user_az = self.user_el = 0.0
        self.user_zoom = 1.0
        self.hook = P.tip() - [0, 0, 12.0]
        self.load: str | None = None
        self.where = {p.id: "stock" for p in site.parts}
        self.marks3d: list[tuple] = []
        self.cursor_world = None
        self.calm_since = None
        self.last_render = None
        for k in range(4):
            c = S.TOWER[:2] + M.corner(k)
            P.put(f"pit{k}", np.array([c[0], c[1], 0.0]))
            P.put(f"footing{k}", np.array([c[0], c[1], -0.4]))
            P.hide(f"stub{k}")
        for kind in M.BUNDLES:
            for i, p in enumerate(q for q in site.parts if q.kind == kind):
                P.put(f"m_{p.id}", *S.stock_slot(p, i))
        self._show_midpanel()
        P.put("robot0", np.array([S.YARD[0] + 5.6, S.YARD[1] - 2.0, 0.3]), S.yaw_quat(0))
        P.put("robot1", np.array([S.YARD[0] + 5.6, S.YARD[1] - 3.0, 0.3]), S.yaw_quat(0))
        P.crane(S.yaw_to(S.TOWER[:2]))
        self._place_vehicles(M.Logistics([]))
        P.put("hook", self.hook)
        P.forward()

    # ================================================================ frame
    def _tick(self) -> list[int]:
        """One frame: input, site time, drawing. Returns the keys pressed (global keys already handled)."""
        dt_wall = 1.0 / FPS if self.fast else min(self.clock.tick(FPS) / 1000.0, 0.1)
        keys = []
        for e in self._events():
            if e.type == pygame.KEYDOWN:
                keys.append(pygame.K_RETURN if e.key == pygame.K_KP_ENTER else e.key)
            elif e.type == pygame.MOUSEMOTION and (e.buttons[0] or e.buttons[2]):
                self.user_az -= e.rel[0] * 0.3
                self.user_el = float(np.clip(self.user_el - e.rel[1] * 0.3, -50, 30))
            elif e.type == pygame.MOUSEWHEEL:
                self.user_zoom = float(np.clip(self.user_zoom * (0.9 ** e.y), 0.35, 2.5))
        if self.bot:
            keys += self.bot(self)
        keys = self._global_keys(keys)
        self.dt = dt_wall * (self.speed if self.ff else 1.0)
        if self.clock_on:
            for msg in self.site.advance(self.dt):
                self._toast_msg(msg)
            self._update_bundles()
            self._wind_watch()
        self.frames += 1
        self.frame_no += 1
        if self.frame_no % self.render_every == 0:
            self._draw()
        return keys

    def _global_keys(self, keys: list[int]) -> list[int]:
        out = []
        for k in keys:
            if k == pygame.K_ESCAPE:
                self._pause()
            elif k == pygame.K_TAB:
                self.speed = 3.0 if self.speed == 1.0 else 1.0
                self._toast("早送り ×3" if self.speed > 1 else "通常の速さ", INK2, 1.0)
            elif k == pygame.K_s and self.site.working:
                for msg in (self.site.resume_work() if self.site.stopped else self.site.stop_work()):
                    self._toast(msg, PIN_AMBER if self.site.stopped else OK_GREEN, 2.5)
                self.sfx.play("clunk", 0.6)
            elif k == pygame.K_c:
                self.user_az = self.user_el = 0.0
                self.user_zoom = 1.0
            else:
                out.append(k)
        return out

    def _pause(self) -> None:
        while True:
            for e in self._events():
                if e.type == pygame.KEYDOWN and e.key == pygame.K_ESCAPE:
                    return
                if e.type == pygame.KEYDOWN and e.key in (pygame.K_RETURN, pygame.K_KP_ENTER):
                    raise Abort
            if self.bot:  # the test bots never pause
                return
            if self.last_render is not None:
                self.screen.blit(self.last_render, (0, 0))
            self._shade((8, 12, 20, 170))
            self._panel(W // 2 - 260, H // 2 - 90, 520, 180)
            self._text("一時停止中", self.f["h2"], (W // 2 - 230, H // 2 - 70))
            self._text("Esc 続ける      Enter 工事をやめてタイトルへ", self.f["s"], (W // 2 - 230, H // 2 + 10), INK2)
            pygame.display.flip()
            self.clock.tick(FPS)

    def _wind_watch(self) -> None:
        site = self.site
        v = site.wind.speed(site.time)
        if site.stopped and v < M.STOP_WIND:
            self.calm_since = self.calm_since if self.calm_since is not None else site.time
        else:
            self.calm_since = None

    # ---------------------------------------------------------------- waiting helpers
    def _wait_keys(self, wanted: tuple[int, ...]) -> int:
        while True:
            for k in self._tick():
                if k in wanted:
                    return k

    def _hold(self) -> None:
        """While work is stopped for the wind, nothing on the job moves."""
        while self.site.stopped:
            self._tick()

    def _anim(self, dur: float, fn, ff: bool = True) -> None:
        """Run fn(u) for u 0→1 over `dur` site seconds; frozen while work is stopped."""
        u = 0.0
        self.ff = ff
        fn(0.0)
        while u < 1.0:
            self._tick()
            if self.site.stopped:
                continue
            u = min(1.0, u + self.dt / dur)
            fn(u)
        self.ff = False

    def _pause_for(self, dur: float) -> None:
        self._anim(dur, lambda u: None)

    # ---------------------------------------------------------------- crane and members
    def _hang_height(self, pid: str, q: np.ndarray) -> float:
        p = self.site.part(pid)
        mat = np.zeros(9)
        mujoco.mju_quat2Mat(mat, q)
        return SLING + abs(mat.reshape(3, 3)[2, 0]) * p.length / 2

    def _set_hook(self, h: np.ndarray) -> None:
        self.hook = np.asarray(h, float)
        self.poser.crane(S.yaw_to(self.hook[:2]))
        self.poser.put("hook", self.hook)

    def _path(self, a: np.ndarray, b: np.ndarray, u: float, safe: float) -> np.ndarray:
        """Hook path: hoist, slew around the crane, lower."""
        c = np.array(S.CRANE_POS)
        up, down = max(safe - a[2], 0.0), max(safe - b[2], 0.0)
        ra, rb = a[:2] - c, b[:2] - c
        aa, ab = np.arctan2(ra[1], ra[0]), np.arctan2(rb[1], rb[0])
        da = (ab - aa + np.pi) % (2 * np.pi) - np.pi
        la, lb = np.linalg.norm(ra), np.linalg.norm(rb)
        slew = abs(da) * (la + lb) / 2 + abs(lb - la) + 1e-6
        s = smooth(u) * (up + slew + down)
        if s <= up:
            return a + [0, 0, s]
        s -= up
        za, zb = max(a[2], safe), max(b[2], safe)
        if s <= slew:
            k = s / slew
            ang, rad = aa + da * k, la + (lb - la) * k
            return np.array([c[0] + rad * np.cos(ang), c[1] + rad * np.sin(ang), za + (zb - za) * k])
        s -= slew
        return np.array([b[0], b[1], zb - s])

    def _hook_to(self, b: np.ndarray, dur: float) -> None:
        a = self.hook.copy()
        safe = max(a[2], b[2]) + (0.0 if np.linalg.norm(a[:2] - b[:2]) < 0.5 else 1.0)
        self._anim(dur, lambda u: self._set_hook(self._path(a, b, u, safe)))

    def _pick(self, pid: str, dur: float = 1.5) -> None:
        pos = self.poser.pos(f"m_{pid}")
        q = self.poser.quat(f"m_{pid}")
        self._hook_to(pos + [0, 0, self._hang_height(pid, q)], dur)
        self.load = pid
        self.where[pid] = "crane"
        self.sfx.play("clunk", 0.5)

    def _carry(self, pid: str, centre: np.ndarray, q_to: np.ndarray, dur: float, safe: float = SAFE_Z) -> None:
        P = self.poser
        c0, q0 = P.pos(f"m_{pid}"), P.quat(f"m_{pid}")
        a = c0 + [0, 0, self._hang_height(pid, q0)]
        b = centre + [0, 0, self._hang_height(pid, q_to)]

        def step(u: float) -> None:
            q = S.slerp(q0, q_to, smooth((u - 0.1) / 0.7))
            h = self._path(a, b, u, safe)
            self._set_hook(h)
            P.put(f"m_{pid}", h - [0, 0, self._hang_height(pid, q)], q)

        self._anim(dur, step)

    def _release(self) -> None:
        self.load = None
        self._hook_to(self.hook + [0, 0, 2.0], 0.6)

    def _robot_to(self, i: int, world: np.ndarray) -> None:
        c = world - np.array([S.TOWER[0], S.TOWER[1], 0.0])
        out = np.array([c[0], c[1], 0.0])
        out = out / (np.linalg.norm(out) + 1e-9) * 0.45
        self.poser.put(f"robot{i}", world + out + [0, 0, 0.05], S.yaw_quat(float(np.arctan2(-out[1], -out[0]))))

    def _joint_world(self, g: M.BoltGroup) -> np.ndarray:
        p = self.site.part(g.part)
        return S.TOWER + (p.p1 if g.end == 0 else p.p2)

    # ---------------------------------------------------------------- bundles and vehicles
    def _place_vehicles(self, lg: M.Logistics) -> None:
        for i, v in enumerate(lg.vehicles):
            xy, yaw = lg.pose(v)
            self.poser.put(f"agv{i}", np.array([xy[0], xy[1], 0.0]), S.yaw_quat(yaw))

    def _update_bundles(self) -> None:
        lg = self.site.logistics
        if lg is None:
            return
        self._place_vehicles(lg)
        for kind in M.BUNDLES:
            parts = [p for p in self.site.parts if p.kind == kind]
            carrier = next((v for v in lg.vehicles if v.load == kind and v.state != "loading"), None)
            for i, p in enumerate(parts):
                w = self.where[p.id]
                if carrier is not None and w in ("stock", "agv"):
                    xy, yaw = lg.pose(carrier)
                    self.poser.put(f"m_{p.id}", *S.on_agv(xy, yaw, i))
                    self.where[p.id] = "agv"
                elif lg.ready(kind) and w in ("stock", "agv"):
                    self.poser.put(f"m_{p.id}", *S.yard_slot(p, i))
                    self.where[p.id] = "yard"

    # ================================================================ tutorial
    TUTORIAL = [
        ("ようこそ、現場監督", ["ここは完全ロボット化された送電鉄塔の現場。人の作業員はいません。",
                           "あなたは監督です。ロボット・自動運転クレーン・資材運搬車に指示を出し、",
                           "要所（基礎の据付・主柱の吊り込み・本締め・合いマーク点検）だけ自分で操作します。"]),
        ("今日の工事", ["① 基礎の据付  →  ② 資材の自動運搬  →  ③ 1段目の組立（主柱・水平材・筋交い）",
                     "→  ④ 本締め  →  ⑤ 合いマーク点検  →  ⑥ 完了検査  →  精算",
                     "実寸の鉄塔です（根開き8m、1段5m）。工期は7分。早く正確なほど報酬が増えます。"]),
        ("操作はこれだけ", ["Enter  決定・許可・タイミング        X  差し戻し        S  作業中止・再開",
                       "←→↑↓  位置合わせ・選ぶ        Tab  早送り        Esc  一時停止",
                       "マウスのドラッグで視点を回す、ホイールでズーム（C で元に戻す）",
                       "今使えるキーは、いつも画面のいちばん下に出ます。"]),
        ("現場のルール（守らないと是正費・違約金）", ["● 風速10m/s以上になったら S で作業中止。収まったら S で再開",
                                         "● 吊り荷の番号を図面と照合。違っていたら X で差し戻す",
                                         "● 本締めのあと合いマーク。マークのないボルトは締め忘れ",
                                         "● 基礎の据付誤差は ±5mm 以内。上の段まで響きます"]),
    ]

    def _tutorial(self) -> None:
        self.mode = "tutorial"
        self.hints = [("Enter", "次へ"), ("Esc", "説明をとばす")]
        t0 = time.perf_counter()
        for i in range(len(self.TUTORIAL)):
            self.mg = {"page": i}
            while True:
                self.shot = ((14.0, 3.0, 4.0), 40.0, 215.0 + 4.0 * (time.perf_counter() - t0), -18.0)
                keys = self._tick_tutorial()
                if pygame.K_RETURN in keys or pygame.K_SPACE in keys:
                    self.sfx.play("coin", 0.4)
                    break
                if pygame.K_ESCAPE in keys:
                    return

    def _tick_tutorial(self) -> list[int]:
        """Like _tick, but Esc skips the tutorial instead of pausing."""
        dt_wall = 1.0 / FPS if self.fast else min(self.clock.tick(FPS) / 1000.0, 0.1)
        self.dt = dt_wall
        keys = [e.key for e in self._events() if e.type == pygame.KEYDOWN]
        if self.bot:
            keys += self.bot(self)
        self.frames += 1
        self.frame_no += 1
        if self.frame_no % self.render_every == 0:
            self._draw()
        return keys

    # ================================================================ ① 基礎
    def _foundation(self) -> None:
        site, P = self.site, self.poser
        self._toast("掘削・床付けはロボットが完了。基礎材（主脚材）を据え付けます", INK, 3.0)
        for k in range(4):
            f = site.footings[k]
            c = S.TOWER[:2] + M.corner(k)
            self.shot = ((c[0], c[1], 0.4), 9.0, float(np.degrees(np.arctan2(-M.corner(k)[1], -M.corner(k)[0]))) + 25.0, -32.0)
            pos, q = S.stub_pose(k)
            self.mode, self.mg = "idle", {}
            self.hints = [("", "基礎材を吊り込み中…"), ("Tab", "早送り")]
            self._hook_to(pos + [0, 0, 4.0], 1.2)
            self._anim(1.0, lambda u: (P.put(f"stub{k}", pos + [0, 0, 3.0 * (1 - smooth(u))], q),
                                       self._set_hook(pos + [0, 0, 1.2 + 3.0 * (1 - smooth(u))])))
            self._adjust_footing(f)
            self._hook_to(pos + [0, 0, 6.0], 0.5)
        self._foundation_check()
        self._pour()

    def _adjust_footing(self, f: M.Footing) -> None:
        self.mode = "found"
        cmd = f.err.copy()
        self.mg = {"f": f, "cmd": cmd, "shown": f.err.copy(), "confirm": False}
        self.hints = [("←→↑↓", "基礎材の位置を調整（1mm）"), ("長押し", "速く動かす"), ("Enter", "この位置で固定")]
        held = 0.0
        while True:
            keys = self._tick()
            step = {pygame.K_LEFT: (-1, 0), pygame.K_RIGHT: (1, 0), pygame.K_UP: (0, 1), pygame.K_DOWN: (0, -1)}
            for k in keys:
                if k in step:
                    cmd += np.array(step[k], float)
                    self.mg["confirm"] = False
            pressed = pygame.key.get_pressed() if not self.bot else {}
            d = np.array([float(pressed[pygame.K_RIGHT]) - float(pressed[pygame.K_LEFT]),
                          float(pressed[pygame.K_UP]) - float(pressed[pygame.K_DOWN])]) if pressed else np.zeros(2)
            held = held + self.dt if d.any() else 0.0
            if held > 0.35:
                cmd += d * 12.0 * self.dt
            f.err += (cmd - f.err) * min(1.0, self.dt / 0.25)  # the robot follows with a little lag
            noise = self.site.rng.normal(0, 0.12, 2)
            self.mg["shown"] = f.err + noise
            if pygame.K_RETURN in keys:
                if f.error_mm > M.FOOT_TOL_MM and not self.mg["confirm"]:
                    self.mg["confirm"] = True
                    self.sfx.play("buzz", 0.5)
                    self._toast(f"誤差 {f.error_mm:.1f}mm は許容5mmを超えています。もう一度 Enter でそのまま固定", PIN_AMBER, 3.0)
                    continue
                f.err = cmd.copy()
                f.locked = True
                good = f.error_mm <= M.FOOT_GOOD_MM
                self.sfx.play("clunk", 0.9)
                self._toast(f"脚{f.k + 1} 固定: 誤差 {f.error_mm:.1f}mm" + ("（優）" if good else "（可）" if f.error_mm <= M.FOOT_TOL_MM else "（許容外）"),
                            OK_GREEN if f.error_mm <= M.FOOT_TOL_MM else BAD_RED, 2.0)
                self.site.log(f"基礎 脚{f.k + 1} 固定 誤差{f.error_mm:.1f}mm")
                self.mode = "idle"
                return

    def _foundation_check(self) -> None:
        self.mode = "found_check"
        self.mg = {"rep": M.foundation_report(self.site.footings)}
        self.shot = ((S.TOWER[0], S.TOWER[1], 0.5), 20.0, 225.0, -45.0)
        self.hints = [("Enter", "打設へ進む")]
        self._wait_keys((pygame.K_RETURN, pygame.K_SPACE))

    def _pour(self) -> None:
        P, site = self.poser, self.site
        self.mode, self.hints = "banner", [("Tab", "早送り")]
        self.mg = {"text": "コンクリート打設"}
        for f in site.footings:
            f.err += site.rng.normal(0, M.SETTLE_MM, 2)  # the stub moves a little while concrete goes in
            f.poured = True
        corners = [S.TOWER[:2] + M.corner(k) for k in range(4)]
        self._anim(2.0, lambda u: [P.put(f"footing{k}", np.array([c[0], c[1], -0.4 * (1 - smooth(u))])) for k, c in enumerate(corners)])
        clock = self.clock_on
        self.clock_on = False  # 養生: the waiting time is skipped
        self.mg = {"text": "養生 28日 → 待ち時間はスキップ"}
        self._anim(1.6, lambda u: None, ff=False)
        self.clock_on = clock
        self.mg = {"text": "埋戻し"}
        self._anim(1.0, lambda u: None)
        for k in range(4):
            P.hide(f"pit{k}")
        rep = M.foundation_report(site.footings)
        self._toast(f"基礎完了: 根開き・対角の許容外 {rep['out_of_tol']}箇所", OK_GREEN if rep["out_of_tol"] == 0 else PIN_AMBER, 3.0)

    # ================================================================ ② 運搬
    def _haul(self) -> None:
        self.mode = "order"
        self.mg = {"order": []}
        self.shot = ((-6.0, 7.0, 0.5), 26.0, 290.0, -38.0)
        self.hints = [("1 2 3", "運ぶ順に押す"), ("Backspace", "やり直し")]
        keymap = {pygame.K_1: "leg", pygame.K_2: "horizontal", pygame.K_3: "brace",
                  pygame.K_KP1: "leg", pygame.K_KP2: "horizontal", pygame.K_KP3: "brace"}
        while len(self.mg["order"]) < 3:
            for k in self._tick():
                if k in keymap and keymap[k] not in self.mg["order"]:
                    self.mg["order"].append(keymap[k])
                    self.sfx.play("coin", 0.5)
                elif k == pygame.K_BACKSPACE:
                    self.mg["order"].clear()
        order = self.mg["order"]
        self._pause_for(0.6)
        self.site.logistics = M.Logistics(order)
        self.site.log("搬入順: " + "→".join(M.BUNDLE_NAME[b] for b in order))
        self.mode = "haul"
        self.hints = [("", "自動運転車両が運搬中（一車線の仮設橋ではすれ違い待ち）"), ("Tab", "早送り")]
        self.ff = True
        lg = self.site.logistics
        while not lg.arrived:
            xy, _ = lg.pose(lg.vehicles[0])
            self.shot = ((float(xy[0]), float(xy[1]), 0.5), 24.0, 285.0, -36.0)
            self._tick()
        self.ff = False
        self._pause_for(1.0)

    # ================================================================ ③ 組立
    def _erect(self) -> None:
        site = self.site
        site.working = True
        site.schedule_gusts(site.time)
        for p in site.parts:
            self._await_material(p)
            self._hold()
            if p.kind == "leg":
                self._erect_leg(p)
            else:
                self._erect_auto(p)
            p.installed = True
            for g in site.groups_of(p.id):
                g.state = "temp"

    def _await_material(self, p: M.Part) -> None:
        lg = self.site.logistics
        if lg.ready(p.kind):
            return
        self.mode = "idle"
        self.hints = [("", f"資材待ち: {M.BUNDLE_NAME[p.kind]}の到着を待っています"), ("Tab", "早送り")]
        self._toast(f"資材待ち: {M.BUNDLE_NAME[p.kind]}がまだ届いていません", PIN_AMBER, 2.5)
        self.ff = True
        while not lg.ready(p.kind):
            t = self.site.time
            self._tick()
            self.site.stats.wait_material_s += self.site.time - t
        self.ff = False

    def _tower_shot(self, z: float = 2.5, dist: float = 24.0, az: float = 215.0, el: float = -18.0) -> None:
        self.shot = ((S.TOWER[0] - 2.0, S.TOWER[1] - 1.0, z), dist, az, el)

    def _erect_auto(self, p: M.Part) -> None:
        site = self.site
        self._tower_shot()
        self.mode, self.mg = "idle", {}
        self.hints = [("", f"クレーンが {p.name} を玉掛け中"), ("S", "作業中止"), ("Tab", "早送り")]
        self._pick(p.id)
        hooked = M.mirror_id(p.id) if p.id in site.wrong_plan else p.id
        self.mode = "check"
        self.mg = {"part": p, "hooked": hooked}
        self.hints = [("Enter", "吊り上げ許可"), ("X", "差し戻し（番号が違う）"), ("S", "作業中止")]
        self.sfx.play("chime", 0.25)
        key = self._wait_keys((pygame.K_RETURN, pygame.K_x))
        self.mode = "idle"
        if key == pygame.K_x:
            if hooked != p.id:
                site.stats.wrong_caught += 1
                site.log(f"{hooked} を差し戻し（図面は {p.id}）")
                self._toast(f"差し戻し: {hooked} → 正しい {p.id} に掛け替えます", OK_GREEN, 2.5)
                self.sfx.play("coin", 0.6)
                self._hook_to(self.hook + [0, 0, 0.8], 0.6)
                self._hook_to(self.hook - [0, 0, 0.8], 0.9)
            else:
                site.stats.false_rejects += 1
                self._toast("照合し直した結果、図面どおりの部材でした（時間のロス）", PIN_AMBER, 2.5)
                self._pause_for(1.5)
        elif hooked != p.id:
            p.wrong = True
            site.log(f"{p.id} の位置に {hooked} を取付け（勝手違い）")
        self.hints = [("", f"{p.name} を吊り上げ・取付け中"), ("S", "作業中止"), ("Tab", "早送り")]
        centre, q = S.final_pose(p)
        self._carry(p.id, centre, q, 3.0)
        self.where[p.id] = "installed"
        self._show_midpanel()
        mis = M.misfit_mm(site.footings, p)
        if mis > M.FIT_MM:
            site.stats.rework_holes += 1
            self._toast(f"孔ずれ {mis:.1f}mm（基礎の誤差）: リーマ通しで手戻り", PIN_AMBER, 2.5)
            self.sfx.play("buzz", 0.5)
            self._pause_for(2.5)
        self._robot_to(0, S.TOWER + p.p1)
        self._robot_to(1, S.TOWER + p.p2)
        self.sfx.play("wrench", 0.4)
        self._pause_for(0.8)
        self._release()

    def _show_midpanel(self) -> None:
        """中マス材 (provisional K1, visual only): shown once all 4 horizontals are installed."""
        on = all(self.where.get(h) == "installed" for h in S.HORIZONTALS)
        for k in range(4):
            if on:
                self.poser.put(f"mid{k}", *S.midpanel_pose(k))
            else:
                self.poser.hide(f"mid{k}")

    # -- 要所: 主柱の吊り込み
    def _erect_leg(self, p: M.Part) -> None:
        site, P = self.site, self.poser
        k = p.face
        c = S.TOWER[:2] + M.corner(k)
        self.mode, self.mg = "idle", {}
        self.hints = [("", f"クレーンが {p.name} を玉掛け中"), ("S", "作業中止"), ("Tab", "早送り")]
        self.shot = ((S.YARD[0] + 1.0, S.YARD[1], 2.0), 16.0, 250.0, -18.0)
        self._pick(p.id)
        centre, q_final = S.final_pose(p)
        lift = P.pos(f"m_{p.id}") + [0, 0, 1.2 + p.length / 2]
        q_up = S.quat_x_along(np.array([0.0, 0.0, 1.0]) + 1e-3)
        self.hints = [("", "吊り起こし・地切り"), ("S", "作業中止")]
        self._carry(p.id, lift, q_up, 1.6, safe=0.0)
        self._swing(p)
        self.shot = ((c[0], c[1], 1.5), 11.0, float(np.degrees(np.arctan2(-M.corner(k)[1], -M.corner(k)[0]))) + 30.0, -15.0)
        self.hints = [("", f"{p.name} を基礎材の上へ"), ("S", "作業中止")]
        self._carry(p.id, centre + [0, 0, 0.35], q_final, 2.4)
        self._aim(p)
        self._anim(0.6, lambda u: (P.put(f"m_{p.id}", centre + [0, 0, 0.35 * (1 - u)], q_final),
                                   self._set_hook(centre + [0, 0, 0.35 * (1 - u) + self._hang_height(p.id, q_final)])))
        self.where[p.id] = "installed"
        self._show_midpanel()
        self._robot_to(0, S.TOWER + p.p1)
        self.sfx.play("clang", 0.7)
        self._toast("シノ打込み → 仮ボルト", OK_GREEN, 1.5)
        self.sfx.play("wrench", 0.4)
        self._pause_for(0.8)
        self._release()
        site.log(f"{p.id} 建て込み完了")

    def _swing(self, p: M.Part) -> None:
        """介錯: tap Enter at the ends of the swing to pull the tag line (game model)."""
        site, P = self.site, self.poser
        self.mode = "swing"
        amp = 5.0 + 0.5 * site.wind.speed(site.time)
        self.mg = {"part": p, "A": amp, "theta": 0.0, "t": 0.0, "cool": 0.0}
        self.hints = [("Enter", "振れの端で介錯ロープを引く"), ("S", "作業中止")]
        hook0 = self.hook.copy()
        h = self._hang_height(p.id, P.quat(f"m_{p.id}"))
        radial = hook0[:2] - np.array(S.CRANE_POS)
        axis = np.array([-radial[1], radial[0], 0.0]) / np.linalg.norm(radial)
        q_up = P.quat(f"m_{p.id}")
        while True:
            keys = self._tick()
            if site.stopped:
                continue
            mg = self.mg
            v = site.wind.speed(site.time)
            mg["t"] += self.dt
            mg["cool"] = max(0.0, mg["cool"] - self.dt)
            mg["A"] += (0.35 + 0.10 * v) * self.dt
            if mg["t"] > 25.0:  # the robots on the tag lines take over after a while
                mg["A"] = max(0.0, mg["A"] - 1.5 * self.dt)
            th = mg["A"] * np.sin(2 * np.pi * mg["t"] / SWING_T)
            mg["theta"] = th
            if pygame.K_RETURN in keys:
                if abs(th) >= 0.65 * mg["A"]:
                    mg["A"] *= 0.42
                    self._toast("介錯OK", OK_GREEN, 0.8)
                    self.sfx.play("coin", 0.4)
                else:
                    mg["A"] *= 1.25
                    self._toast("逆効果！ 振れの端で引こう", PIN_AMBER, 1.2)
                    self.sfx.play("buzz", 0.35)
            if mg["A"] > SWING_LIMIT and mg["cool"] <= 0:
                site.stats.swing_hits += 1
                site.log(f"{p.id} が振れて接触")
                mg["A"], mg["cool"] = 5.0, 1.0
                self._toast("吊り荷が接触！（点検・補修）", BAD_RED, 2.0)
                self.sfx.play("clang", 0.9)
            # pose: the member swings about the hook
            r = np.zeros(4)
            mujoco.mju_axisAngle2Quat(r, axis, np.radians(th))
            qm = np.zeros(4)
            mujoco.mju_mulQuat(qm, r, q_up)
            off = np.zeros(3)
            mujoco.mju_rotVecQuat(off, np.array([0.0, 0.0, -h]), r)
            P.put(f"m_{p.id}", hook0 + off, qm)
            if mg["A"] < SWING_DONE:
                self._toast("振れ止まり", OK_GREEN, 1.0)
                P.put(f"m_{p.id}", hook0 - [0, 0, h], q_up)
                self.mode = "idle"
                return

    def _aim(self, p: M.Part) -> None:
        """建て込み: press Enter while the leg's foot is over the stub (within the drift-pin capture)."""
        site = self.site
        self.mode = "aim"
        rng = site.rng
        self.mg = {"part": p, "t": 0.0, "ph": rng.uniform(0, 6.28, 2), "off": np.zeros(2), "tries": 0}
        self.hints = [("Enter", "孔が合った瞬間に下ろす（緑の円の中）"), ("S", "作業中止")]
        while True:
            keys = self._tick()
            if site.stopped:
                continue
            mg = self.mg
            v = site.wind.speed(site.time)
            mg["t"] += self.dt
            # the foot sways in a figure of eight through the stub's hole; each miss steadies it a little
            amp = (16.0 + 1.0 * v) * 0.8 ** mg["tries"]
            t, ph = mg["t"], mg["ph"]
            drift = 0.3 * v * np.sin(0.3 * t + ph[1])
            mg["off"] = np.array([amp * np.sin(2.0 * t + ph[0]), 0.5 * amp * np.sin(4.0 * t + 2 * ph[0]) + drift])
            if pygame.K_RETURN in keys:
                d = float(np.hypot(*mg["off"]))
                if d <= AIM_CAPTURE_MM:
                    self.sfx.play("clang", 0.8)
                    self.mode = "idle"
                    return
                mg["tries"] += 1
                site.stats.rework_holes += 1
                site.log(f"{p.id} 建て込み やり直し（孔ずれ{d:.0f}mm）")
                self._toast(f"孔が合わない（{d:.0f}mm）── 吊り直し", PIN_AMBER, 1.5)
                self.sfx.play("buzz", 0.5)

    # ================================================================ ④ 本締め
    def _bolting(self) -> None:
        site = self.site
        self._tower_shot(2.5, 18.0, 230.0, -14.0)
        self.mode, self.mg = "idle", {}
        self.hints = [("", "ロボットが水平材・筋交いを本締め中"), ("S", "作業中止"), ("Tab", "早送り")]
        robot = [g for g in site.bolts if not g.by_player]
        for i, g in enumerate(robot):
            self._hold()
            self._robot_to(i % 2, self._joint_world(g))
            self.sfx.play("wrench", 0.25)
            self._pause_for(0.3)
            g.state = "skipped" if g.id in site.skip_plan else "tight"
        self._toast("ロボット: 本締め完了と報告（合いマーク済み）", INK, 2.5)
        for g in [g for g in site.bolts if g.by_player]:
            self._torque(g)

    def _torque(self, g: M.BoltGroup) -> None:
        site = self.site
        p = site.part(g.part)
        self.shot = ((S.TOWER[0] + p.p1[0], S.TOWER[1] + p.p1[1], 0.7), 5.5,
                     float(np.degrees(np.arctan2(-p.p1[1], -p.p1[0]))) + 20.0, -12.0)
        self._robot_to(0, self._joint_world(g))
        results = []
        b = 0
        while b < g.bolts:
            self.mode = "torque"
            self.mg = {"group": g, "bolt": b, "t": 0.0, "val": 0.0}
            self.hints = [("Enter", "メーターが緑の帯に入った瞬間に止める"), ("S", "作業中止")]
            while True:
                keys = self._tick()
                if site.stopped:
                    continue
                self.mg["t"] += self.dt
                self.mg["val"] = 1.5 * (self.mg["t"] % TORQUE_P) / TORQUE_P
                if pygame.K_RETURN in keys:
                    break
            val = self.mg["val"]
            self.mode = "idle"
            if val > 1 + M.TORQUE_BAND:
                site.stats.bolts_replaced += 1
                site.log(f"{g.id} 過締め {val * 100:.0f}% → ボルト交換")
                self._toast(f"過締め {val * 100:.0f}% ── ボルトを交換してやり直し", BAD_RED, 2.0)
                self.sfx.play("buzz", 0.6)
                self._pause_for(1.5)
                continue
            ok = val >= 1 - M.TORQUE_BAND
            results.append(ok)
            self.sfx.play("wrench", 0.6)
            self._toast(f"ボルト{b + 1}: {val * 100:.0f}%" + ("" if ok else "（締付不足）"), OK_GREEN if ok else PIN_AMBER, 1.2)
            b += 1
            self._pause_for(0.3)
        g.state = "tight" if all(results) else "under"

    # ================================================================ ⑤ 合いマーク点検
    def _mark_columns(self) -> list[list[M.BoltGroup]]:
        cols = []
        for k in range(4):
            ids = [f"P{k + 1} 継手", f"H{k + 1}-左", f"H{k + 1}-右"] + [f"D{k + 1}-{h}-{e}" for h in "ab" for e in "下上"]
            cols.append([next(g for g in self.site.bolts if g.id == i) for i in ids])
        return cols

    def _marks(self) -> None:
        site = self.site
        self.mode = "marks"
        self.mg = {"cols": self._mark_columns(), "c": 0, "r": 0}
        self._tower_shot(2.5, 17.0, 225.0, -12.0)
        self.hints = [("←→↑↓", "ボルトを選ぶ"), ("Enter", "マークのないボルトを締め直す"), ("Space", "点検を終えて完了検査へ")]
        while True:
            keys = self._tick()
            mg = self.mg
            col = mg["cols"][mg["c"]]
            g = col[mg["r"]]
            self.cursor_world = self._joint_world(g)
            for k in keys:
                if k == pygame.K_UP:
                    mg["r"] = (mg["r"] - 1) % len(col)
                elif k == pygame.K_DOWN:
                    mg["r"] = (mg["r"] + 1) % len(col)
                elif k == pygame.K_LEFT:
                    mg["c"] = (mg["c"] - 1) % 4
                elif k == pygame.K_RIGHT:
                    mg["c"] = (mg["c"] + 1) % 4
                elif k == pygame.K_RETURN:
                    self._fix_mark(g)
                elif k == pygame.K_SPACE:
                    self.cursor_world = None
                    return

    def _fix_mark(self, g: M.BoltGroup) -> None:
        site = self.site
        if g.marked:
            self._toast(f"{g.id}: 合いマークあり（問題なし）", INK2, 1.0)
            self._pause_for(0.4)
            return
        self.mode = "idle"
        self._robot_to(1, self._joint_world(g))
        self.sfx.play("wrench", 0.6)
        self._pause_for(1.2)
        g.state = "tight"
        site.stats.marks_fixed += 1
        site.log(f"{g.id} 締め直し・合いマーク")
        self._toast(f"{g.id}: 締め直して合いマーク", OK_GREEN, 1.2)
        self.mode = "marks"

    # ================================================================ ⑥ 完了検査
    def _inspection(self) -> list[tuple[str, str, bool]]:
        site = self.site
        site.working = False
        site.stopped = False
        site.stats.elapsed_s = site.time
        self.clock_on = False
        for i in range(2):
            self.poser.put(f"robot{i}", np.array([S.YARD[0] + 5.6, S.YARD[1] - 2.0 - i, 0.3]), S.yaw_quat(0))
        rows = site.inspect()
        self.mode = "inspect"
        self.mg = {"rows": rows, "shown": 0, "t": 0.0}
        self.hints = [("", "検査ロボットが測定中…")]
        t0 = time.perf_counter()
        while self.mg["shown"] < len(rows):
            self.shot = ((S.TOWER[0], S.TOWER[1], 3.0), 22.0, 200.0 + 8.0 * (time.perf_counter() - t0), -15.0)
            self._tick()
            self.mg["t"] += self.dt
            n = min(len(rows), int(self.mg["t"] / 0.6))
            if n > self.mg["shown"]:
                self.mg["shown"] = n
                self.sfx.play("coin" if rows[n - 1][2] else "buzz", 0.5)
        self.hints = [("Enter", "精算へ")]
        self._wait_keys((pygame.K_RETURN, pygame.K_SPACE))
        return rows

    # ================================================================ result
    def _site_history(self) -> list[dict]:
        path = OUT / "site_history.jsonl"
        if not path.exists():
            return []
        out = []
        for line in path.read_text(encoding="utf-8").splitlines():
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        return out

    def _save(self, rows) -> dict:
        site = self.site
        st = M.settle_site(site.stats)
        rec = {"time": datetime.now().strftime("%Y%m%d-%H%M%S"), "mode": "site-level1", "seed": site.seed,
               "outcome": st.outcome, "rank": st.rank, "total_yen": st.total_yen, "lines": st.lines,
               "wall_s": round(time.perf_counter() - self.wall0, 1),
               "inspection": [[a, b, bool(c)] for a, b, c in rows],
               "stats": {k: (float(v) if isinstance(v, (np.floating, float)) else int(v)) for k, v in vars(site.stats).items()},
               "events": site.events}
        if not self.bot:
            OUT.mkdir(parents=True, exist_ok=True)
            with (OUT / "site_history.jsonl").open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        return rec

    def _result(self, rec: dict, rows) -> None:
        st = M.settle_site(self.site.stats)
        last = self.last_render or self.screen.copy()
        bg = pygame.transform.smoothscale(pygame.transform.smoothscale(last, (W // 8, H // 8)), (W, H))
        reveal = 0.4 + 0.3 * len(st.lines)
        t, shown, stamped = 0.0, 0, False
        self.sfx.play("chime", 0.5)
        while True:
            dt = 1.0 / FPS if self.fast else min(self.clock.tick(FPS) / 1000.0, 0.1)
            t += dt
            keys = [e.key for e in self._events() if e.type == pygame.KEYDOWN]
            if self.bot:
                keys += self.bot(self)
            if any(k in (pygame.K_RETURN, pygame.K_SPACE, pygame.K_ESCAPE) for k in keys):
                if t < reveal + 1.2:
                    t = reveal + 1.2
                else:
                    return
            n = min(len(st.lines), int(max(0.0, t - 0.4) / 0.3) + 1)
            if n > shown:
                shown = n
                self.sfx.play("coin", 0.4)
            if not stamped and t > reveal + 0.9:
                stamped = True
                self.sfx.play("clunk", 0.9)
            if self.mode != "result":
                self.mode, self.mg = "result", {"st": st, "reveal": reveal, "rec": rec, "rows": rows}
            self.mg.update(shown=shown, t=t)
            self.frame_no += 1
            if self.frame_no % self.render_every == 0:
                self.screen.blit(bg, (0, 0))
                self._shade((8, 12, 20, 170))
                self._draw_result_site()
                pygame.display.flip()

    # ================================================================ drawing
    def _set_cam(self, look, dist, az, el) -> None:
        self.cam.lookat[:] = look
        self.cam.distance, self.cam.azimuth, self.cam.elevation = dist, az, el

    def _camera_follow(self) -> None:
        look, dist, az, el = self.shot
        k = 1.0 - np.exp(-self.dt * 3.0) if self.dt > 0 else 1.0
        cam = self.cam
        cam.lookat[:] = cam.lookat + (np.asarray(look) - cam.lookat) * k
        cam.distance += (dist * self.user_zoom - cam.distance) * k
        daz = ((az + self.user_az) - cam.azimuth + 180) % 360 - 180
        cam.azimuth += daz * k
        cam.elevation += (float(np.clip(el + self.user_el, -80, -3)) - cam.elevation) * k

    def _line(self, scene, a, b, width: float, rgba) -> None:
        if scene.ngeom >= scene.maxgeom:
            return
        g = scene.geoms[scene.ngeom]
        mujoco.mjv_initGeom(g, mujoco.mjtGeom.mjGEOM_CAPSULE, np.zeros(3), np.zeros(3), np.eye(3).ravel(), np.array(rgba, np.float32))
        mujoco.mjv_connector(g, mujoco.mjtGeom.mjGEOM_CAPSULE, width, np.asarray(a, float), np.asarray(b, float))
        scene.ngeom += 1

    def _ball(self, scene, pos, r: float, rgba) -> None:
        if scene.ngeom >= scene.maxgeom:
            return
        g = scene.geoms[scene.ngeom]
        mujoco.mjv_initGeom(g, mujoco.mjtGeom.mjGEOM_SPHERE, np.array([r, r, r]), np.asarray(pos, float), np.eye(3).ravel(),
                            np.array(rgba, np.float32))
        scene.ngeom += 1

    def _extras(self, scene) -> None:
        P = self.poser
        tip = P.tip()
        self._line(scene, tip, self.hook + [0, 0, 0.42], 0.03, (0.1, 0.1, 0.1, 1))
        if self.load:
            p = self.site.part(self.load)
            c, q = P.pos(f"m_{p.id}"), P.quat(f"m_{p.id}")
            mat = np.zeros(9)
            mujoco.mju_quat2Mat(mat, q)
            x = mat.reshape(3, 3)[:, 0]
            for s in (-0.3, 0.3):
                self._line(scene, self.hook - [0, 0, 0.5], c + x * p.length * s, 0.018, (0.15, 0.15, 0.15, 1))
        for p in self.site.parts:  # temporary guys on legs
            if p.kind == "leg" and p.face in self.site.guyed and self.where.get(p.id) == "installed":
                top = S.TOWER + p.p2
                anchor = S.TOWER + np.array([*M.corner(p.face) * 2.1, 0.0])
                self._line(scene, top, anchor, 0.012, (0.95, 0.85, 0.2, 1))
        if self.cursor_world is not None:
            self._ball(scene, self.cursor_world, 0.28, (1.0, 0.85, 0.2, 0.55))

    def _render_3d(self) -> None:
        self.poser.forward()
        self.view.update_scene(self.data, camera=self.cam)
        self.view.scene.flags[mujoco.mjtRndFlag.mjRND_FOG] = 1
        self._extras(self.view.scene)
        img = self.view.render()
        self.screen.blit(pygame.image.frombuffer(img.tobytes(), (img.shape[1], img.shape[0]), "RGB"), (0, 0))

    def _draw(self) -> None:
        self._camera_follow()
        self._render_3d()
        self.last_render = self.screen.copy()
        mode = self.mode
        if mode == "tutorial":
            self._draw_tutorial()
        else:
            self._top_bar_site()
            self._left_panel()
            draw = {"found": self._draw_found, "found_check": self._draw_found_check, "banner": self._draw_banner,
                    "order": self._draw_order, "check": self._draw_check, "swing": self._draw_swing, "aim": self._draw_aim,
                    "torque": self._draw_torque, "marks": self._draw_marks, "inspect": self._draw_inspect}.get(mode)
            if draw:
                draw()
            self._wind_banner()
        self._draw_toasts()
        self._hint_bar()
        pygame.display.flip()

    # ---------------------------------------------------------------- chrome
    def _top_bar_site(self) -> None:
        site = self.site
        self._panel(16, 12, W - 32, 52)
        name = dict(PHASES).get(self.phase, "")
        idx = [k for k, _ in PHASES].index(self.phase) + 1 if self.phase in dict(PHASES) else 0
        self._text(f"基礎＋1段目  ── {'①②③④⑤⑥'[idx - 1] if idx else ''} {name}", self.f["b"], (34, 24))
        el = site.time
        late = el > M.DEADLINE_S
        self._text(f"工期 {int(el // 60)}:{int(el % 60):02d} / {int(M.DEADLINE_S // 60)}:00", self.f["b"], (W - 520, 24),
                   BAD_RED if late else INK)
        v = site.wind.speed(site.time) if self.clock_on else site.wind.base(0.0)
        col = BAD_RED if v >= M.STOP_WIND else PIN_AMBER if v >= 8.0 else OK_GREEN
        self._text(f"風速 {v:4.1f} m/s", self.f["b"], (W - 300, 24), col)
        x0, w = W - 140, 108
        pygame.draw.rect(self.screen, (50, 56, 66), (x0, 34, w, 12), border_radius=4)
        pygame.draw.rect(self.screen, col, (x0, 34, int(w * min(v, 15.0) / 15.0), 12), border_radius=4)
        xm = x0 + int(w * M.STOP_WIND / 15.0)
        pygame.draw.line(self.screen, BAD_RED, (xm, 28), (xm, 50), 2)
        if self.ff and self.speed > 1:
            self._text("×3", self.f["s"], (W - 560, 28), GOLD)

    def _left_panel(self) -> None:
        site = self.site
        x, y = 16, 76
        self._panel(x, y, 268, 300)
        cur = [k for k, _ in PHASES].index(self.phase) if self.phase in dict(PHASES) else -1
        for i, (_, name) in enumerate(PHASES):
            col = GOLD if i == cur else (OK_GREEN if i < cur else INK3)
            mark = "▶" if i == cur else ("✓" if i < cur else "・")
            self._text(f"{mark} {'①②③④⑤⑥'[i]} {name}", self.f["s"], (x + 16, y + 12 + i * 26), col)
        n = sum(p.installed for p in site.parts)
        self._text(f"部材 {n}/16 取付", self.f["xs"], (x + 16, y + 176), INK2)
        pygame.draw.rect(self.screen, (50, 56, 66), (x + 120, y + 180, 130, 10), border_radius=4)
        pygame.draw.rect(self.screen, ACCENT, (x + 120, y + 180, int(130 * n / 16), 10), border_radius=4)
        v = site.wind.speed(site.time)
        if n:
            d, k = M.max_deflection_mm(site.parts, site.guyed, v)
            ok = d <= M.DEFLECT_LIMIT_MM
            self._text(f"骨組の変位（今の風）{d:5.2f}mm", self.f["xs"], (x + 16, y + 200), OK_GREEN if ok else BAD_RED)
        lg = site.logistics
        if lg is not None:
            for i, veh in enumerate(lg.vehicles):
                what = M.BUNDLE_NAME.get(veh.load, "空車") if veh.load else "空車"
                state = {"idle": "待機", "loading": "積込み", "out": "運搬中", "unloading": "荷下ろし", "back": "帰り"}[veh.state]
                msg = f"{veh.name} {what} {state}" + (f"（{veh.waiting}）" if veh.waiting else "")
                self._text(msg, self.f["xs"], (x + 16, y + 226 + i * 22), PIN_AMBER if veh.waiting else INK2)
        if site.stopped:
            self._chip_site("作業中止中", PIN_AMBER, x + 16, y + 276)

    def _chip_site(self, text: str, col, x: int, y: int) -> None:
        s = self.f["xs"].render(text, True, (20, 20, 20))
        pygame.draw.rect(self.screen, col, (x, y - 2, s.get_width() + 16, s.get_height() + 4), border_radius=6)
        self.screen.blit(s, (x + 8, y))

    def _hint_bar(self) -> None:
        if not self.hints:
            return
        self._panel(16, H - 52, W - 32, 40, (10, 14, 20, 215))
        x = 34
        for key, label in self.hints:
            if key:
                s = self.f["s"].render(key, True, (20, 22, 26))
                pygame.draw.rect(self.screen, INK, (x, H - 44, s.get_width() + 14, 26), border_radius=5)
                self.screen.blit(s, (x + 7, H - 42))
                x += s.get_width() + 22
            t = self.f["s"].render(label, True, INK)
            self.screen.blit(t, (x, H - 42))
            x += t.get_width() + 30

    def _toast(self, text: str, color=INK, dur: float = 2.0) -> None:
        self.toasts = [t for t in self.toasts if t[0] != text][-3:]
        self.toasts.append((text, color, time.perf_counter() + (dur if not self.fast else dur / 10)))

    def _toast_msg(self, msg: str) -> None:
        if msg.startswith("!"):
            self._toast(msg[1:], BAD_RED, 3.0)
            self.sfx.play("alarm", 0.6)
        else:
            self._toast(msg, INK2, 2.0)

    def _draw_toasts(self) -> None:
        now = time.perf_counter()
        self.toasts = [t for t in self.toasts if t[2] > now]
        y = 84
        for text, col, _ in self.toasts[-3:]:
            s = self.f["b"].render(text, True, col)
            x = W // 2 - s.get_width() // 2 + 100
            self._panel(x - 16, y - 6, s.get_width() + 32, s.get_height() + 12, (10, 14, 20, 210))
            self.screen.blit(s, (x, y))
            y += s.get_height() + 18

    def _wind_banner(self) -> None:
        site = self.site
        if not site.working:
            return
        v = site.wind.speed(site.time)
        blink = int(time.perf_counter() * 3) % 2 == 0
        if v >= M.STOP_WIND and not site.stopped:
            self._big_banner(f"強風 {v:.1f}m/s ── S で作業中止！", BAD_RED if blink else (160, 40, 30))
        elif site.stopped and self.calm_since is not None and site.time - self.calm_since > 2.0:
            self._big_banner("風が収まりました ── S で作業再開", OK_GREEN)
        elif site.stopped:
            self._big_banner(f"作業中止中（風速 {v:.1f}m/s）── 収まるまで待機", PIN_AMBER)

    def _big_banner(self, text: str, col) -> None:
        s = self.f["h2"].render(text, True, (255, 255, 255))
        w = s.get_width() + 48
        x = W // 2 - w // 2 + 100
        p = pygame.Surface((w, 60), pygame.SRCALPHA)
        pygame.draw.rect(p, (*col, 225), (0, 0, w, 60), border_radius=10)
        self.screen.blit(p, (x, H - 132))
        self.screen.blit(s, (x + 24, H - 124))

    # ---------------------------------------------------------------- per mode
    def _draw_tutorial(self) -> None:
        page = self.mg.get("page", 0)
        title, lines = self.TUTORIAL[page]
        self._shade((8, 12, 20, 120))
        self._panel(140, 150, W - 280, 330)
        self._text(f"説明 {page + 1}/{len(self.TUTORIAL)}", self.f["xs"], (172, 168), INK3)
        self._text(title, self.f["h2"], (170, 190))
        for i, line in enumerate(lines):
            self._text(line, self.f["b"], (172, 258 + i * 44), INK2)

    def _side_panel(self, title: str, h: int = 380) -> tuple[int, int]:
        x, y = W - 376, 76
        self._panel(x, y, 360, h)
        self._text(title, self.f["b"], (x + 18, y + 12))
        return x, y

    def _draw_found(self) -> None:
        mg = self.mg
        f: M.Footing = mg["f"]
        x, y = self._side_panel(f"要所: 基礎材の据付（脚{f.k + 1}/4）")
        cx, cy, sc = x + 180, y + 200, 6.0
        for r, col in ((M.FOOT_TOL_MM, PIN_AMBER), (M.FOOT_GOOD_MM, OK_GREEN)):
            pygame.draw.circle(self.screen, col, (cx, cy), int(r * sc), 2)
        pygame.draw.line(self.screen, INK3, (cx - 140, cy), (cx + 140, cy))
        pygame.draw.line(self.screen, INK3, (cx, cy - 140), (cx, cy + 140))
        e = np.clip(mg["shown"], -22, 22)
        pygame.draw.circle(self.screen, INK, (int(cx + e[0] * sc), int(cy - e[1] * sc)), 7)
        err = float(np.hypot(*mg["shown"]))
        col = OK_GREEN if err <= M.FOOT_GOOD_MM else PIN_AMBER if err <= M.FOOT_TOL_MM else BAD_RED
        self._text(f"X {mg['shown'][0]:+5.1f}mm   Y {mg['shown'][1]:+5.1f}mm", self.f["s"], (x + 18, y + 48), INK2)
        self._text(f"誤差 {err:4.1f}mm", self.f["h2"], (x + 18, y + 330), col)
        self._text("緑の円 2mm以内＝優 / 黄の円 5mm以内＝可", self.f["xs"], (x + 18, y + 72), INK3)

    def _draw_found_check(self) -> None:
        rep = self.mg["rep"]
        x, y = self._side_panel("基礎の精度チェック", 330)
        rows = [(f"根開き 辺{k + 1}", v) for k, v in enumerate(rep["sides"])] + [(f"対角 {k + 1}", v) for k, v in enumerate(rep["diags"])]
        for i, (name, v) in enumerate(rows):
            ok = abs(v) <= M.FOOT_TOL_MM
            self._text(name, self.f["s"], (x + 24, y + 54 + i * 32), INK2)
            self._text(f"{v:+6.1f}mm", self.f["s"], (x + 170, y + 54 + i * 32), INK)
            self._text("OK" if ok else "許容外", self.f["s"], (x + 270, y + 54 + i * 32), OK_GREEN if ok else BAD_RED)
        self._text(f"建て入れ（平均ずれ）{rep['tilt_mm']:.1f}mm", self.f["s"], (x + 24, y + 54 + 6 * 32 + 8),
                   OK_GREEN if rep["tilt_mm"] <= M.TILT_TOL_MM else PIN_AMBER)

    def _draw_banner(self) -> None:
        text = self.mg.get("text", "")
        s = self.f["h1"].render(text, True, INK)
        self._panel(W // 2 - s.get_width() // 2 - 30 + 100, 250, s.get_width() + 60, s.get_height() + 30, (10, 14, 20, 200))
        self.screen.blit(s, (W // 2 - s.get_width() // 2 + 100, 265))

    def _draw_order(self) -> None:
        order = self.mg["order"]
        x, y = W // 2 - 330 + 100, 150
        self._panel(x, y, 660, 330)
        self._text("指示: 資材の搬入順を決める", self.f["h2"], (x + 24, y + 18))
        self._text("自動運転車両2台が、押した順にストックヤードから運びます。", self.f["s"], (x + 26, y + 70), INK2)
        self._text("組立は 主柱 → 水平材 → 筋交い の順。先に要る物から運ぶと待ちがない。", self.f["s"], (x + 26, y + 96), INK2)
        for i, b in enumerate(M.BUNDLES):
            n = sum(p.kind == b for p in self.site.parts)
            chosen = b in order
            col = OK_GREEN if chosen else INK
            label = f"{i + 1}  {M.BUNDLE_NAME[b]}（{n}本）" + (f"   → {order.index(b) + 1}番目" if chosen else "")
            self._text(label, self.f["b"], (x + 40, y + 140 + i * 44), col)
        self._text("順番: " + " → ".join(M.BUNDLE_NAME[b] for b in order), self.f["s"], (x + 26, y + 288), GOLD)

    def _draw_check(self) -> None:
        p, hooked = self.mg["part"], self.mg["hooked"]
        x, y = W // 2 - 260 + 100, 150
        self._panel(x, y, 520, 250, (14, 18, 26, 225), ACCENT)
        self._text("指示: 吊り荷の照合", self.f["h2"], (x + 24, y + 16))
        self._text("図面の部材", self.f["s"], (x + 40, y + 78), INK3)
        self._text(p.id, self.f["h1"], (x + 40, y + 102))
        self._text("吊っている部材", self.f["s"], (x + 280, y + 78), INK3)
        self._text(hooked, self.f["h1"], (x + 280, y + 102))
        self._text(f"{M.KIND_NAME[p.kind]}  長さ {p.length:.2f}m", self.f["s"], (x + 40, y + 196), INK2)

    def _draw_swing(self) -> None:
        mg = self.mg
        x, y = self._side_panel(f"要所: 介錯（{mg['part'].name}）", 330)
        cx, cy, r = x + 180, y + 80, 200
        A, th = mg["A"], mg["theta"]
        lim = SWING_LIMIT
        for sgn in (-1, 1):  # the "pull now" zones at the ends of the swing
            a0, a1 = 0.65 * A * sgn, A * sgn
            pts = [(cx, cy)] + [(cx + r * np.sin(np.radians(a)), cy + r * np.cos(np.radians(a)))
                                for a in np.linspace(min(a0, a1), max(a0, a1), 8)]
            if len(pts) > 2:
                pygame.draw.polygon(self.screen, (40, 120, 70), pts)
        for a in (-lim, lim):
            pygame.draw.line(self.screen, BAD_RED, (cx, cy), (cx + r * np.sin(np.radians(a)), cy + r * np.cos(np.radians(a))), 2)
        ex, ey = cx + r * np.sin(np.radians(th)), cy + r * np.cos(np.radians(th))
        pygame.draw.line(self.screen, INK, (cx, cy), (ex, ey), 3)
        pygame.draw.circle(self.screen, GOLD, (int(ex), int(ey)), 10)
        col = OK_GREEN if A < 6 else PIN_AMBER if A < 10 else BAD_RED
        self._text(f"振れ幅 {A:4.1f}°  （{SWING_DONE:.1f}°未満で振れ止まり）", self.f["s"], (x + 18, y + 296), col)

    def _draw_aim(self) -> None:
        mg = self.mg
        x, y = self._side_panel(f"要所: 建て込み（{mg['part'].name}）")
        cx, cy, sc = x + 180, y + 200, 4.5
        pygame.draw.circle(self.screen, OK_GREEN, (cx, cy), int(AIM_CAPTURE_MM * sc), 0)
        pygame.draw.circle(self.screen, INK3, (cx, cy), int(30 * sc), 1)
        pygame.draw.line(self.screen, INK3, (cx - 140, cy), (cx + 140, cy))
        pygame.draw.line(self.screen, INK3, (cx, cy - 140), (cx, cy + 140))
        o = mg["off"]
        inside = np.hypot(*o) <= AIM_CAPTURE_MM
        pygame.draw.circle(self.screen, GOLD if inside else INK, (int(cx + o[0] * sc), int(cy - o[1] * sc)), 9, 3)
        self._text("○ が緑の円に入った瞬間に Enter", self.f["xs"], (x + 18, y + 48), INK2)
        self._text(f"孔ずれ {np.hypot(*o):4.1f}mm", self.f["h2"], (x + 18, y + 330), OK_GREEN if inside else INK)

    def _draw_torque(self) -> None:
        mg = self.mg
        g: M.BoltGroup = mg["group"]
        x, y = self._side_panel(f"要所: 本締め（{g.id} ボルト{mg['bolt'] + 1}/{g.bolts}）", 360)
        bx, by, bw, bh = x + 150, y + 56, 60, 270
        pygame.draw.rect(self.screen, (50, 56, 66), (bx, by, bw, bh), border_radius=6)
        lo, hi = 1 - M.TORQUE_BAND, 1 + M.TORQUE_BAND
        yb = lambda v: by + bh - int(bh * v / 1.5)
        pygame.draw.rect(self.screen, (40, 120, 70), (bx - 10, yb(hi), bw + 20, yb(lo) - yb(hi)))
        val = mg["val"]
        col = OK_GREEN if lo <= val <= hi else BAD_RED if val > hi else PIN_AMBER
        pygame.draw.rect(self.screen, col, (bx + 8, yb(val), bw - 16, by + bh - yb(val)), border_radius=4)
        self._text("規定トルク", self.f["xs"], (bx + bw + 18, yb(1.0) - 8), INK2)
        self._text(f"{val * 100:4.0f}%", self.f["h2"], (x + 24, y + 150), col)

    def _draw_marks(self) -> None:
        mg = self.mg
        x, y, w, h = W - 616, 76, 600, 420
        self._panel(x, y, w, h)
        self._text("要所: 合いマーク点検 ── マークのないボルトを探して締め直す", self.f["s"], (x + 18, y + 12))
        for c, col in enumerate(mg["cols"]):
            cx = x + 20 + c * 146
            self._text(f"第{c + 1}面", self.f["s"], (cx + 8, y + 48), INK2)
            for r, g in enumerate(col):
                yy = y + 82 + r * 46
                sel = c == mg["c"] and r == mg["r"]
                self._panel(cx, yy, 136, 40, (60, 80, 110, 230) if sel else (24, 30, 40, 220), GOLD if sel else None)
                self._text(g.id, self.f["xs"], (cx + 10, yy + 11), INK)
                if g.marked:
                    pygame.draw.line(self.screen, (230, 50, 40), (cx + 104, yy + 8), (cx + 112, yy + 32), 4)
                else:
                    self._text("—", self.f["s"], (cx + 102, yy + 8), INK3)
        self._text("赤い線 = 合いマーク（本締め済み）    — = マークなし", self.f["xs"], (x + 18, y + h - 26), INK3)

    def _draw_inspect(self) -> None:
        mg = self.mg
        x, y = W // 2 - 330 + 100, 110
        self._panel(x, y, 660, 70 + 48 * len(mg["rows"]))
        self._text("⑥ 完了検査", self.f["h2"], (x + 24, y + 14))
        for i, (name, value, ok) in enumerate(mg["rows"][:mg["shown"]]):
            yy = y + 70 + i * 48
            self._text(name, self.f["s"], (x + 28, yy), INK)
            self._text(value, self.f["s"], (x + 290, yy), INK2)
            self._text("合格" if ok else "是正", self.f["b"], (x + 580, yy - 4), OK_GREEN if ok else BAD_RED)

    def _draw_result_site(self) -> None:
        mg, f = self.mg, self.f
        st, shown, t, reveal = mg["st"], mg["shown"], mg["t"], mg["reveal"]
        self._text("基礎＋1段目  ── 精算", f["h2"], (64, 36), INK2)
        self._text(st.outcome, f["h1"], (64, 78), OK_GREEN)
        self._panel(64, 158, 800, 40 + 34 * len(st.lines) + 64)
        y = 174
        for label, yen in st.lines[:shown]:
            self._text(label, f["s"], (90, y), INK2)
            self._text(f"{yen:+,} 円" if label != "請負額" else f"{yen:,} 円", f["s"], (640, y), BAD_RED if yen < 0 else INK)
            y += 34
        y = 174 + 34 * len(st.lines)
        pygame.draw.line(self.screen, INK3, (90, y + 4), (840, y + 4))
        k = ease((t - reveal) / 0.8)
        self._text("お支払い", f["b"], (90, y + 18))
        self._text(f"{int(st.total_yen * k):,} 円", f["h2"], (620, y + 10), BAD_RED if st.total_yen < 0 else INK)
        self._stamp(st.rank, t - reveal - 0.6)
        stx = self.site.stats
        facts = [f"工期 {stx.elapsed_s:.0f}秒 / {M.DEADLINE_S:.0f}秒（養生はスキップ）   資材待ち {stx.wait_material_s:.0f}秒   作業中止 {stx.stop_s:.0f}秒",
                 f"差し戻しで防いだ取付間違い {stx.wrong_caught}件   合いマーク点検で締め直し {stx.marks_fixed}箇所",
                 "現場はゲーム用の簡略モデル（運動学・簡単な骨組剛性計算）。継手の物理は「継手の訓練」で"]
        for i, r in enumerate(facts):
            self._text(r, f["xs"], (90, min(H - 130, y + 104) + i * 24), INK2)
        self._text("Enter でタイトルへ", f["s"], (64, H - 44), INK2)
