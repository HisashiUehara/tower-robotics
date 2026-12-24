"""鉄塔請負 — the game window (pygame). Renders the MuJoCo world offscreen.

Everything on screen is drawn in `_frame`, which runs as a world observer
30 times per simulated second, so the picture keeps moving the same way
whether the player drives the arm or an automatic operation is running.
"""

from __future__ import annotations

import json
import time
from datetime import datetime
from pathlib import Path

import mujoco
import numpy as np
import pygame

from towersim.app import ROOT
from towersim.fonts import japanese_font
from towersim.game.camera import KEYS, CameraRig, erection_shot
from towersim.game.contracts import CONTRACTS, Contract
from towersim.game.scoring import BOLT_CLEARANCE_MM, PIN_CAPTURE_MM, Settlement, settle
from towersim.game.session import GRAB_RADIUS, PLACE_RADIUS, Command, GameSession, Phase
from towersim.game.sound import Sfx
from towersim.game.tempo import TempoMixin
from towersim.scene import builder, erection

W, H = 1280, 720
FPS = 30
OUT = ROOT / "outputs" / "game"
INK, INK2, INK3 = (245, 247, 250), (196, 203, 212), (140, 148, 160)
PANEL, PANEL_EDGE = (14, 18, 26, 200), (255, 255, 255, 28)
OK_GREEN, PIN_AMBER, BAD_RED, ACCENT, GOLD = (72, 200, 120), (245, 175, 50), (238, 84, 72), (110, 170, 255), (255, 206, 84)
RANK_COLOR = {"S": GOLD, "A": OK_GREEN, "B": ACCENT, "C": PIN_AMBER, "D": BAD_RED}
EVIDENCE_TAG = {"PHYSICS_VERIFIED": ("物理", OK_GREEN), "SIMPLIFIED_MODEL": ("簡略", PIN_AMBER), "VISUAL_ONLY": ("視覚", INK3)}
TOWER_LEVELS = 7
LEVEL_NAME = ["第1段", "第2段", "第3段", "第4段", "第5段", "第6段", "頂部"]


class Quit(Exception):
    pass


def font(size: int, weight: int = 6) -> pygame.font.Font:
    path = japanese_font(weight)
    if path is None:
        if not getattr(font, "warned", False):
            font.warned = True
            print("警告: 日本語フォントが見つかりません。README の「日本語フォント」を参照してください。")
        return pygame.font.Font(None, size)
    return pygame.font.Font(str(path), size)


def load_history() -> list[dict]:
    path = OUT / "history.jsonl"
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def towers_done(history: list[dict]) -> int:
    return sum(1 for h in history if h["outcome"] == "完工")


def built_levels(history: list[dict]) -> int:
    return min(TOWER_LEVELS, 3 + towers_done(history))


def ease(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


class GameUI(TempoMixin):
    def __init__(self, with_site: bool = True):
        pygame.init()
        pygame.display.set_caption("鉄塔請負 — Tower Contract")
        self.screen = pygame.display.set_mode((W, H), pygame.SCALED)
        self.clock = pygame.time.Clock()
        self.with_site = with_site
        sizes = {"hero": (84, 9), "h1": (56, 8), "h2": (30, 7), "b": (22, 6), "s": (17, 5), "xs": (14, 4), "stamp": (150, 9)}
        self.f = {k: font(sz, w) for k, (sz, w) in sizes.items()}
        self.sfx = Sfx()
        self.history = load_history()
        self.sel = 0

    # ================================================================ top level
    def run(self, start: tuple[Contract, bool] | None = None) -> None:
        try:
            self.contracts_loop(start)
        except Quit:
            pass
        finally:
            self.sfx.stop_all()
            pygame.quit()

    def contracts_loop(self, start: tuple[Contract, bool] | None = None) -> None:
        """The joint-training contracts: title, play, result, until Esc on the title."""
        while True:
            choice, start = start or self.title(), None
            if choice is None:
                return
            session, record, last = self.play(*choice)
            self.result(session, record, last)

    def _events(self) -> list[pygame.event.Event]:
        evs = pygame.event.get()
        if any(e.type == pygame.QUIT for e in evs):
            raise Quit
        return evs

    # ================================================================ title
    def title(self) -> tuple[Contract, bool] | None:
        self._loading("現場を読み込み中…")
        s = GameSession(CONTRACTS[0], towers_done(self.history), with_site=self.with_site)
        r = mujoco.Renderer(s.world.model, H, W)
        cam = mujoco.MjvCamera()
        t0 = time.perf_counter()
        try:
            while True:
                choice = self._title_keys()
                if choice is not False:
                    return choice
                t = time.perf_counter() - t0
                s.world.step(17)
                cam.lookat[:] = (13.0, 2.0, 16.0)
                cam.distance, cam.azimuth, cam.elevation = 46.0, 200.0 + 6.0 * t, -10.0
                self._blit_render(r, s.world.data, cam)
                self._shade((8, 12, 20, 110))
                self._draw_title()
                pygame.display.flip()
                self.clock.tick(FPS)
        finally:
            r.close()

    def _title_keys(self):
        for e in self._events():
            if e.type != pygame.KEYDOWN:
                continue
            if e.key == pygame.K_ESCAPE:
                return None
            if e.key in (pygame.K_UP, pygame.K_DOWN):
                self.sel = (self.sel + (1 if e.key == pygame.K_DOWN else -1)) % len(CONTRACTS)
                self.sfx.play("coin", 0.5)
            if e.key in (pygame.K_RETURN, pygame.K_a):
                self.sfx.play("clunk")
                return CONTRACTS[self.sel], e.key == pygame.K_a
        return False

    def _draw_title(self) -> None:
        f = self.f
        self._text("鉄塔請負", f["hero"], (64, 34))
        self._text("TOWER CONTRACT ── 道具を売るな、仕事を請け負え", f["b"], (70, 132), INK2)
        for i, c in enumerate(CONTRACTS):
            self._contract_card(c, 64, 196 + i * 128, i == self.sel)
        self._tower_progress(W - 300, 196)
        self._text("↑↓ 案件を選ぶ    Enter 自分で施工（ミニゲーム）    A AIに施工させる    Esc 終了", f["s"], (64, H - 46), INK2)

    def _contract_card(self, c: Contract, x: int, y: int, selected: bool) -> None:
        w, h = 760, 112
        self._panel(x, y, w, h, (40, 60, 90, 215) if selected else PANEL, ACCENT if selected else None)
        self._text(c.title, self.f["b"], (x + 22, y + 14))
        meta = f"発注: {c.client}    請負額 ¥{c.payout_yen:,}    工期 {c.deadline_s:.0f}秒" + (f"    突風 最大{c.wind_n:.0f}N" if c.wind_n else "")
        self._text(meta, self.f["s"], (x + 22, y + 48), INK2)
        self._text(c.brief, self.f["s"], (x + 22, y + 76), INK3)
        best = [h["rank"] for h in self.history if h["contract"] == c.key and h["outcome"] == "完工"]
        if best:
            r = min(best, key="SABCD".index)
            self._text("最高", self.f["xs"], (x + w - 76, y + 18), INK3)
            self._text(r, self.f["h1"], (x + w - 70, y + 30), RANK_COLOR[r])

    def _tower_progress(self, x: int, y: int) -> None:
        built = built_levels(self.history)
        self._panel(x, y, 236, 376)
        self._text("鉄塔の建方", self.f["b"], (x + 20, y + 14))
        for i in range(TOWER_LEVELS):
            top = y + 330 - (i + 1) * 40
            wl, wr = 70 + i * 6, 166 - i * 6
            done = i < built
            col = (150, 170, 190) if done else (70, 78, 90)
            pts = [(x + wl, top + 36), (x + wr, top + 36), (x + wr - 6, top + 2), (x + wl + 6, top + 2)]
            pygame.draw.polygon(self.screen, col, pts, 0 if done else 2)
            self._text(LEVEL_NAME[i], self.f["xs"], (x + 178, top + 10), INK2 if done else INK3)
        total = sum(h["total_yen"] for h in self.history)
        msg = "鉄塔完成！" if built >= TOWER_LEVELS else f"あと {TOWER_LEVELS - built} 件で完成"
        self._text(msg, self.f["s"], (x + 20, y + 332), GOLD if built >= TOWER_LEVELS else INK)
        self._text(f"累計売上 ¥{total:,}", self.f["xs"], (x + 20, y + 354), INK3)

    # ================================================================ play
    def play(self, contract: Contract, auto: bool):
        self._loading(f"{contract.title} ── 現場を準備中…")
        self.s = s = GameSession(contract, towers_done(self.history), with_site=self.with_site)
        self.auto = auto
        self.big = mujoco.Renderer(s.world.model, H, W)
        self.pip = mujoco.Renderer(s.world.model, 216, 384)
        self.rig = CameraRig(s, "auto")
        self.actions, self.overlay, self.overlay_level = [], None, 0
        self.marks, self.mg, self.flash = [], None, None
        self.speed, self.next_t, self.anchor, self.last_pin_clang = 1.0, s.world.time, None, 0.0
        self.base_speed = 1.0
        s.world.observers.append(self._frame)
        self._intro()
        s.stats.autopilot = auto  # the AI is not paid an early-completion bonus
        self.tempo_job()  # same 段取り either way: with `auto` the AI makes every call
        self.actions.clear()
        while not (s.phase in (Phase.DONE, Phase.FAILED) and pygame.K_RETURN in self.actions):
            s.tick(Command(), 1.0 / FPS)
        self.sfx.stop_all()
        record = self._save(s)
        if record["outcome"] == "完工" and self.with_site and builder.TOWER_BUILT_LEVELS < TOWER_LEVELS:
            self._erection()
        last = self.screen.copy()
        self.big.close()
        self.pip.close()
        return s, record, last

    def _loading(self, msg: str) -> None:
        self.screen.fill((10, 14, 22))
        self._text(msg, self.f["b"], (64, H // 2 - 16), INK2)
        pygame.display.flip()
        self._events()

    def _intro(self) -> None:
        """Fly from the whole site down to the cell while the work order is shown."""
        s = self.s
        self.overlay, self.intro_t0 = "intro", s.world.time
        start = (np.array([10.0, 2.0, 14.0]), 48.0, 215.0, -14.0)
        cam = self.rig.cam
        cam.lookat[:], cam.distance, cam.azimuth, cam.elevation = start
        self.rig.mode_saved, self.rig.mode = self.rig.mode, "free"
        self.sfx.play("chime", 0.4)
        while s.world.time - self.intro_t0 < 3.6:
            k = ease((s.world.time - self.intro_t0 - 0.6) / 2.8)
            look, dist, az, el = self.rig._resolve(self.rig._shot_name_for(self.rig.mode_saved))
            cam.lookat[:] = start[0] + (look - start[0]) * k
            cam.distance = start[1] + (dist - start[1]) * k
            cam.azimuth = start[2] + ((az - start[2] + 180) % 360 - 180) * k
            cam.elevation = start[3] + (el - start[3]) * k
            s.world.step(s.arm.substeps)
            if pygame.K_RETURN in self.actions or pygame.K_SPACE in self.actions:
                break
        self.actions.clear()
        self.overlay, self.rig.mode = None, self.rig.mode_saved
        s.t0 = s.world.time  # the clock starts when the crew is on site
        s.messages.clear()
        s.say("受注しました。" + ("AIが施工します" if self.auto else "ラックの鋼材Bをつかもう"))

    def _erection(self) -> None:
        """Cut-scene: the crane sets this level's ground-assembled block on the tower (VISUAL_ONLY)."""
        s = self.s
        level = builder.TOWER_BUILT_LEVELS
        er = erection.Erection(s.world.model, level, erection.CRANE_POS, erection.TOWER_POS)
        t0 = s.world.time
        state = {"block": er.place}
        s.world.scenery_override = lambda m, d: state.update(block=er(m, d, d.time - t0))
        self.overlay, self.overlay_level = "erect", level
        self.actions.clear()
        self.rig.mode = "free"
        first = True
        try:
            while s.world.time - t0 < er.DURATION + 3.0:
                if pygame.K_RETURN in self.actions or pygame.K_SPACE in self.actions:
                    break
                tt = s.world.time - t0
                self.sfx.loop("rumble", 0.35 if tt < er.DURATION else 0.0)
                look, dist, az, el = erection_shot(state["block"])
                self.rig.look_at(look, dist, az, el, 1.0 if first else 0.05)
                first = False
                s.world.step(s.arm.substeps * 3)
                if er.DURATION - 0.03 <= tt < er.DURATION + 0.03:
                    self.sfx.play("clang", 0.8)
                    self.sfx.play("chime", 0.6)
        finally:
            self.sfx.stop_all()
            s.world.scenery_override = None
            self.overlay = None

    # ---------------------------------------------------------------- input
    def _abandon(self) -> None:
        self.s.stats.elapsed_s = self.s.elapsed
        self.s.phase = Phase.DONE
        self.s.say("工事を中断した")

    def _input(self) -> None:
        for e in self._events():
            if e.type == pygame.KEYDOWN:
                name = pygame.key.name(e.key)
                if name in KEYS and self.overlay is None:
                    self.rig.set_mode(KEYS[name])
                elif e.key == pygame.K_c and self.overlay is None:
                    self._cycle_camera()
                elif e.key == pygame.K_TAB and self.auto:
                    self.base_speed = 3.0 if self.base_speed == 1.0 else 1.0
                    self.speed = max(self.speed, self.base_speed) if self.base_speed > 1 else self.base_speed
                elif e.key == pygame.K_ESCAPE and not self.auto and self.s.phase not in (Phase.DONE, Phase.FAILED):
                    self._abandon()
                else:
                    self.actions.append(pygame.K_RETURN if e.key == pygame.K_KP_ENTER else e.key)
            elif e.type == pygame.MOUSEMOTION and (e.buttons[0] or e.buttons[2]):
                self._take_camera()
                self.rig.orbit(-e.rel[0] * 0.3, -e.rel[1] * 0.3)
            elif e.type == pygame.MOUSEWHEEL:
                self._take_camera()
                self.rig.zoom(e.y)
        self._camera_keys()

    def _camera_keys(self) -> None:
        """Held keys: arrows turn the view, Z / X zoom in / out."""
        if self.overlay is not None:
            return
        k = pygame.key.get_pressed()
        turn = float(k[pygame.K_RIGHT]) - float(k[pygame.K_LEFT])
        tilt = float(k[pygame.K_UP]) - float(k[pygame.K_DOWN])
        zoom = float(k[pygame.K_z] or k[pygame.K_EQUALS]) - float(k[pygame.K_x] or k[pygame.K_MINUS])
        if turn or tilt or zoom:
            self._take_camera()
            self.rig.orbit(turn * 3.0, tilt * 2.0)
            self.rig.zoom(zoom * 0.25)

    def _take_camera(self) -> None:
        """The player touched the view: stop the automatic cuts and keep this shot."""
        if self.rig.mode == "auto":
            self.rig.mode = self.rig.shot

    def _cycle_camera(self) -> None:
        order = ["auto", "follow", "joint", "cell", "site"]
        cur = self.rig.mode if self.rig.mode in order else "auto"
        self.rig.set_mode(order[(order.index(cur) + 1) % len(order)])

    # ---------------------------------------------------------------- per frame (world observer)
    def _frame(self, world) -> None:
        if world.time + 1e-9 < self.next_t:
            return
        self.next_t = world.time + 1.0 / FPS
        self._input()
        if self.rig.mode != "free":
            self.rig.update()
        self._blit_render(self.big, world.data, self.rig.cam)
        if self.overlay == "intro":
            self._draw_intro()
        elif self.overlay == "erect":
            self._draw_erection()
        else:
            self._draw_hud()
        pygame.display.flip()
        self._sounds()
        self._pace(world.time)

    def _blit_render(self, r: mujoco.Renderer, data, cam, pos=(0, 0)) -> None:
        r.update_scene(data, camera=cam)
        r.scene.flags[mujoco.mjtRndFlag.mjRND_FOG] = 1
        if r is getattr(self, "big", None):
            self._scene_marks(r.scene)
        img = r.render()
        self.screen.blit(pygame.image.frombuffer(img.tobytes(), (img.shape[1], img.shape[0]), "RGB"), pos)

    def _scene_marks(self, scene) -> None:
        """Markers drawn into the 3D scene (e.g. the grip-position ball), then cleared."""
        for pos, radius, rgba in self.marks:
            if scene.ngeom >= scene.maxgeom:
                break
            g = scene.geoms[scene.ngeom]
            mujoco.mjv_initGeom(g, mujoco.mjtGeom.mjGEOM_SPHERE, np.array([radius, radius, radius]),
                                np.asarray(pos, float), np.eye(3).ravel(), np.array(rgba, np.float32))
            scene.ngeom += 1
        self.marks = []

    def _sounds(self) -> None:
        s = self.s
        for c in s.cues:
            self.sfx.play(c)
        s.cues.clear()
        qd = float(np.linalg.norm(s.world.data.qvel[s.arm.qadr]))
        self.sfx.loop("hum", min(0.5, qd * 0.35) if self.overlay is None else 0.0)
        if s.busy and "ピン" in s.busy and s.world.time - self.last_pin_clang > 0.55:
            self.last_pin_clang = s.world.time
            self.sfx.play("clang", 0.35)

    def _pace(self, sim_t: float) -> None:
        now = time.perf_counter()
        if self.anchor is None or self.anchor[2] != self.speed:
            self.anchor = (now, sim_t, self.speed)
        due = self.anchor[0] + (sim_t - self.anchor[1]) / self.speed
        if due > now:
            time.sleep(due - now)
        elif now - due > 0.25:  # fell behind: do not try to catch up
            self.anchor = (now, sim_t, self.speed)

    # ---------------------------------------------------------------- overlays
    def _draw_intro(self) -> None:
        c = self.s.c
        t = self.s.world.time - self.intro_t0
        a = int(255 * min(1.0, t / 0.3, max(0.0, (3.4 - t) / 0.6)))
        x0, y0 = W // 2 - 320, H // 2 - 130
        card = pygame.Surface((640, 236), pygame.SRCALPHA)
        pygame.draw.rect(card, (10, 14, 22, min(225, a)), (0, 0, 640, 236), border_radius=14)
        self.screen.blit(card, (x0, y0))
        rows = (("受　注", self.f["s"], 20, GOLD), (c.title, self.f["h2"], 48, INK),
                (f"発注: {c.client}", self.f["s"], 102, INK2),
                (f"請負額 ¥{c.payout_yen:,}    工期 {c.deadline_s:.0f}秒" + (f"    突風 最大{c.wind_n:.0f}N" if c.wind_n else ""), self.f["b"], 138, INK),
                ("AIが施工します" if self.auto else "段取りの要所で Enter ── 玉掛け・介錯・シノ・本締め", self.f["s"], 188, INK3))
        for text, fnt, dy, col in rows:
            surf = fnt.render(text, True, col)
            surf.set_alpha(a)
            self.screen.blit(surf, (x0 + 30, y0 + dy))

    def _draw_erection(self) -> None:
        lvl = self.overlay_level
        self._panel(0, 0, W, 64)
        self._text(f"建方 ── {LEVEL_NAME[lvl]}の地組ブロックをクレーンで据え付け", self.f["b"], (20, 18))
        self._text("視覚再現のみ（クレーンの動きは演出）", self.f["xs"], (W - 290, 26), INK3)
        built = lvl + 1
        self._panel(20, H - 74, 540, 54)
        done = built >= TOWER_LEVELS
        self._text(f"鉄塔の建方 {built} / {TOWER_LEVELS} 段" + ("　鉄塔完成！" if done else ""), self.f["b"], (42, H - 62), GOLD if done else INK)
        self._text("Enter でスキップ", self.f["xs"], (W - 160, H - 44), INK3)

    # ---------------------------------------------------------------- HUD
    def _draw_hud(self) -> None:
        s = self.s
        self._top_bar()
        if self.auto:
            self._plan_panel(W - 344, 84)
        if s.c.wind_n:
            self._wind(16, 84)
        if not self.auto and ((self.mg and self.mg["kind"] in ("aim", "torque")) or (s.busy and "ピン" in s.busy)):
            self._pip()
        self.draw_tempo()
        if s.busy:
            self._banner(s.busy)
        self._toasts()
        if s.reach_warn and not self.auto:
            self._text("可動範囲外 ── それ以上は届かない", self.f["b"], (W // 2 - 170, 170), BAD_RED)
        self._help()

    def _space_prompt(self) -> None:
        label, ready = self.s.next_action()
        if not label:
            return
        key = self.f["b"].render("Enter", True, (10, 14, 20) if ready else INK3)
        text = self.f["b"].render(label, True, INK if ready else INK3)
        w = key.get_width() + text.get_width() + 70
        x, y = W // 2 - w // 2, H - 100
        pulse = 0.5 + 0.5 * np.sin(time.perf_counter() * 5) if ready else 0.0
        self._panel(x, y, w, 50, (24, 84, 60, int(200 + 40 * pulse)) if ready else PANEL, GOLD if ready else None)
        pygame.draw.rect(self.screen, GOLD if ready else (70, 78, 90), (x + 14, y + 9, key.get_width() + 20, 32), border_radius=7)
        self.screen.blit(key, (x + 24, y + 12))
        self.screen.blit(text, (x + key.get_width() + 50, y + 12))

    def _top_bar(self) -> None:
        s = self.s
        self._panel(0, 0, W, 64)
        self._text(s.c.title + ("（AI施工）" if self.auto else ""), self.f["b"], (18, 18))
        el, dl = s.elapsed, s.c.deadline_s
        self._text(f"{el:5.1f}", self.f["h2"], (560, 10), BAD_RED if el > dl else INK)
        self._text(f"/ 工期 {dl:.0f}秒", self.f["s"], (652, 22), INK2)
        frac = min(1.0, el / dl)
        pygame.draw.rect(self.screen, (60, 66, 78), (560, 52, 240, 4), border_radius=2)
        pygame.draw.rect(self.screen, BAD_RED if el > dl else ACCENT, (560, 52, int(240 * frac), 4), border_radius=2)
        est = s.estimate()
        self._text("見込み", self.f["xs"], (W - 300, 26), INK3)
        self._text(f"¥{est.total_yen:,}", self.f["h2"], (W - 250, 10))
        self._text(est.rank, self.f["h2"], (W - 46, 10), RANK_COLOR[est.rank])

    def _plan_panel(self, x: int, y: int) -> None:
        steps = self.s.plan_steps
        self._panel(x, y, 328, 54 + 34 * len(steps))
        self._text("AI施工 段取り表", self.f["b"], (x + 18, y + 12))
        for i, st in enumerate(steps):
            yy = y + 50 + i * 34
            state = st["state"]
            if state == "run":
                pygame.draw.rect(self.screen, (50, 80, 120), (x + 8, yy - 4, 312, 30), border_radius=6)
            mark, col = {"ok": ("✓", OK_GREEN), "ng": ("✕", BAD_RED), "run": ("▶", GOLD)}.get(state, ("・", INK3))
            self._text(mark, self.f["s"], (x + 18, yy), col)
            self._text(f"{st['id']} {st['name']}", self.f["s"], (x + 44, yy), INK if state != "todo" else INK3)
            if "evidence" in st:
                tag, tcol = EVIDENCE_TAG[st["evidence"]]
                self._chip(tag, tcol, x + 272, yy + 1)

    def _chip(self, text: str, col, x: int, y: int) -> None:
        surf = self.f["xs"].render(text, True, (10, 14, 20))
        pygame.draw.rect(self.screen, col, (x - 6, y - 1, surf.get_width() + 12, 22), border_radius=11)
        self.screen.blit(surf, (x, y + 1))

    def _gauge(self, x: int, y: int) -> None:
        g = self.s.guide()
        self._panel(x, y, 300, 344)
        cx, cy, R = x + 150, y + 172, 118
        fwd, right = self.rig.axes()
        coarse = g["mode"] == "grasp" or not self.s.seated
        if coarse:
            radius = GRAB_RADIUS if g["mode"] == "grasp" else PLACE_RADIUS
            title = "鋼材Bの位置（中心 = 爪）" if g["mode"] == "grasp" else "継手の位置（中心 = 鋼材Aの孔）"
            self._text(title, self.f["s"], (x + 14, y + 12))
            scale, rings = R / (0.40 * 1000), [(radius * 1000, OK_GREEN, "Enter OK")]
        else:
            self._text("孔合わせゲージ（中心 = 孔A）", self.f["s"], (x + 14, y + 12))
            scale, rings = R / 6.0, [(BOLT_CLEARANCE_MM, OK_GREEN, "ボルト"), (PIN_CAPTURE_MM, PIN_AMBER, "ピン")]
        for rr in (R, R * 0.66, R * 0.33):
            pygame.draw.circle(self.screen, (64, 70, 82), (cx, cy), int(rr), 1)
        pygame.draw.line(self.screen, (64, 70, 82), (cx - R, cy), (cx + R, cy))
        pygame.draw.line(self.screen, (64, 70, 82), (cx, cy - R), (cx, cy + R))
        for mm, col, label in rings:
            pygame.draw.circle(self.screen, col, (cx, cy), max(2, int(mm * scale)), 2)
            if label:
                self._text(label, self.f["xs"], (cx + int(mm * scale * 0.72) + 2, cy - int(mm * scale * 0.72) - 16), col)
        pts = g["points"] if not coarse or g["mode"] == "grasp" else [np.mean(g["points"], axis=0)]
        for i, p in enumerate(pts):
            self._gauge_dot(g, i, p, (cx, cy), R, scale, fwd, right, coarse)
        self._gauge_text(g, x, y + 300)

    def _gauge_dot(self, g, i, p, c, R, scale, fwd, right, coarse=False) -> None:
        v = np.array([p @ right, -(p @ fwd)]) * 1000 * scale
        far = np.linalg.norm(v) > R
        if far:
            v = v / np.linalg.norm(v) * R
        mm = np.linalg.norm(p) * 1000
        if coarse:
            col = OK_GREEN if mm <= (GRAB_RADIUS if g["mode"] == "grasp" else PLACE_RADIUS) * 1000 else INK
        else:
            col = OK_GREEN if mm <= BOLT_CLEARANCE_MM else PIN_AMBER if mm <= PIN_CAPTURE_MM else BAD_RED
        pos = (c[0] + int(v[0]), c[1] + int(v[1]))
        pygame.draw.circle(self.screen, (0, 0, 0), pos, 10)
        pygame.draw.circle(self.screen, col, pos, 8, 0 if not far else 3)
        if g["mode"] == "align" and not coarse:
            self._text(str(i + 1), self.f["xs"], (pos[0] + 10, pos[1] - 10), col)

    def _gauge_text(self, g: dict, x: int, y: int) -> None:
        if g["mode"] == "grasp":
            d = np.linalg.norm(g["points"][0]) * 1000
            line = f"鋼材Bまで {d / 10:.0f}cm" + ("   → Enter でつかむ" if d <= GRAB_RADIUS * 1000 else "")
        else:
            h = g["per_hole_mm"]
            seat = "着座OK" if self.s.seated else f"隙間 {g['dz'] * 1000:.0f}mm"
            far = np.mean(h) / 10
            line = (f"継手まで {far:.0f}cm" + ("   → Enter で据える" if far <= PLACE_RADIUS * 100 else "") if not self.s.seated
                    else f"孔1 {h[0]:.1f}  孔2 {h[1]:.1f}mm   {seat}")
        self._text(line, self.f["s"], (x + 14, y + 10))

    def _wind(self, x: int, y: int) -> None:
        self._panel(x, y, 300, 48)
        w = self.s.wind[:2]
        fwd, right = self.rig.axes()
        v = np.array([w @ right, -(w @ fwd)])
        n = np.linalg.norm(v)
        cx, cy = x + 262, y + 24
        if n > 0.1:
            tip = (cx + v[0] / n * 16, cy + v[1] / n * 16)
            pygame.draw.line(self.screen, INK, (cx - v[0] / n * 16, cy - v[1] / n * 16), tip, 3)
            pygame.draw.circle(self.screen, INK, (int(tip[0]), int(tip[1])), 4)
        self._text(f"突風 {np.linalg.norm(w):4.1f} N", self.f["s"], (x + 14, y + 13))

    def _show_pip(self) -> bool:
        g = self.s.guide()
        return g["mode"] == "align" and max(np.linalg.norm(p) for p in g["points"]) < 0.35 and self.rig.shot != "joint"

    def _pip(self) -> None:
        cam = "pin_detail" if self.s.busy and "ピン" in self.s.busy else "joint_detail"
        x, y = W - 384 - 18, H - 216 - 62
        self._blit_render(self.pip, self.s.world.data, cam, (x, y))
        pygame.draw.rect(self.screen, INK, (x - 2, y - 2, 388, 220), 2, border_radius=4)
        self._text("継手カメラ", self.f["xs"], (x + 8, y + 6))

    def _banner(self, text: str) -> None:
        surf = self.f["b"].render(text, True, INK)
        bw = surf.get_width() + 64
        x, y = (W // 2 - bw // 2, 112) if not self.auto else (24, 140 if self.s.c.wind_n else 84)
        self._panel(x, y, bw, 46, (24, 84, 60, 225))
        self.screen.blit(surf, (x + 24, y + 9))
        self._text("・" * (1 + int(time.perf_counter() * 3) % 3), self.f["s"], (x + bw - 34, y + 13), INK2)

    def _toasts(self) -> None:
        now = self.s.world.time
        recent = [m for t, m in self.s.messages if now - t < 6.0][-3:]
        for i, m in enumerate(reversed(recent)):
            surf = self.f["s"].render(m, True, INK)
            y = H - 150 - i * 40
            x = W // 2 - surf.get_width() // 2 - 16
            self._panel(x, y, surf.get_width() + 32, 32)
            self.screen.blit(surf, (x + 16, y + 6))

    def _help(self) -> None:
        self._panel(0, H - 40, W, 40)
        if self.auto:
            t = "AIが施工中 │ Tab 速度 1倍/3倍 │ 視点: ←→↑↓ 回転  Z/X ズーム  ドラッグ 回転  C 切替  0 自動 │ 終了後 Enter"
        else:
            t = "Enter ここぞで決める │ 視点: ←→↑↓ 回転  Z/X ズーム  ドラッグ 回転  C 切替  0 自動 │ Esc 中断"
        self._text(t, self.f["xs"], (16, H - 29), INK2)
        lab = self.f["xs"].render(f"カメラ: {self.rig.label}", True, INK3)
        self.screen.blit(lab, (W - lab.get_width() - 16, H - 29))

    # ================================================================ result
    def _save(self, s: GameSession) -> dict:
        st = settle(s.c, s.stats)
        OUT.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        rec = {"time": stamp, "contract": s.c.key, "mode": "ai" if self.auto else "player", "outcome": st.outcome,
               "rank": st.rank, "total_yen": st.total_yen, "lines": st.lines,
               "stats": {k: (float(v) if isinstance(v, np.floating) else v) for k, v in vars(s.stats).items()},
               "events": s.events}
        if s.demo:
            demo_dir = OUT / "demos"
            demo_dir.mkdir(exist_ok=True)
            path = demo_dir / f"{stamp}_{s.c.key}.npz"
            np.savez_compressed(path, **s.demo_arrays())
            rec["demo"] = str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)
        with (OUT / "history.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.history.append(rec)
        return rec

    def result(self, s: GameSession, rec: dict, last: pygame.Surface) -> None:
        st = settle(s.c, s.stats)
        bg = pygame.transform.smoothscale(pygame.transform.smoothscale(last, (W // 8, H // 8)), (W, H))
        t0, shown, stamped = time.perf_counter(), 0, False
        self.sfx.play("alarm" if st.outcome == "事故" else "chime", 0.5)
        reveal = 0.4 + 0.35 * len(st.lines)
        while True:
            for e in self._events():
                if e.type == pygame.KEYDOWN and e.key in (pygame.K_RETURN, pygame.K_ESCAPE, pygame.K_SPACE):
                    if time.perf_counter() - t0 < reveal + 1.2:
                        t0 -= 60.0  # first press: finish the animation
                    else:
                        return
            t = time.perf_counter() - t0
            n = min(len(st.lines), int(max(0.0, t - 0.4) / 0.35) + 1)
            if n > shown:
                shown = n
                self.sfx.play("coin", 0.4)
            if not stamped and t > reveal + 0.9:
                stamped = True
                self.sfx.play("clunk", 0.9)
            self.screen.blit(bg, (0, 0))
            self._shade((8, 12, 20, 170))
            self._draw_result(s, st, rec, shown, t, reveal)
            pygame.display.flip()
            self.clock.tick(FPS)

    def _draw_result(self, s: GameSession, st: Settlement, rec: dict, shown: int, t: float, reveal: float) -> None:
        f = self.f
        self._text(f"{s.c.title}  ── 精算", f["h2"], (64, 40), INK2)
        self._text(st.outcome, f["h1"], (64, 84), OK_GREEN if st.outcome == "完工" else BAD_RED)
        self._panel(64, 168, 760, 46 + 38 * len(st.lines) + 70)
        y = 186
        for label, yen in st.lines[:shown]:
            self._text(label, f["b"], (90, y), INK2)
            self._text(f"{yen:+,} 円" if label != "請負額" else f"{yen:,} 円", f["b"], (600, y), BAD_RED if yen < 0 else INK)
            y += 38
        y = 186 + 38 * len(st.lines)
        pygame.draw.line(self.screen, INK3, (90, y + 6), (800, y + 6))
        k = ease((t - reveal) / 0.8)
        self._text("お支払い", f["b"], (90, y + 22))
        self._text(f"{int(st.total_yen * k):,} 円", f["h2"], (600, y + 14), BAD_RED if st.total_yen < 0 else INK)
        self._stamp(st.rank, t - reveal - 0.6)
        self._facts(s, rec, y + 96)
        self._text("Enter で案件一覧へ", f["s"], (64, H - 44), INK2)

    def _stamp(self, rank: str, t: float) -> None:
        if t < 0:
            return
        k = ease(t / 0.3)
        surf = pygame.transform.rotozoom(self.f["stamp"].render(rank, True, RANK_COLOR[rank]), 10, 2.2 - 1.2 * k)
        surf.set_alpha(int(255 * k))
        self._text("評価", self.f["s"], (W - 300, 190), INK3)
        self.screen.blit(surf, (W - 200 - surf.get_width() // 2, 300 - surf.get_height() // 2))

    def _facts(self, s: GameSession, rec: dict, y: int) -> None:
        st = s.stats
        rows = [f"工期 {st.elapsed_s:.1f}秒 / {s.c.deadline_s:.0f}秒"]
        if st.hole_error_mm is not None:
            rows.append(f"検査: 孔ずれ {st.hole_error_mm:.2f}mm（許容1.5mm）・試験荷重時の変位 {st.shift_under_load_mm:.3f}mm"
                        f"・ボルトせん断利用率 {st.bolt_utilisation:.2f} ── {'合格' if st.inspection_ok else '不合格'}")
        rows.append(f"操作中の最大接触力 {st.peak_force_n:.0f}N（1500N超で部材損傷）" + ("・ドリフトピン使用" if st.pin_used else ""))
        if rec.get("demo"):
            rows.append(f"操作ログをロボット学習用デモとして保存: {Path(rec['demo']).name}")
        rows.append("把持・搬送・着座・ピン打込みは物理計算。ボルト挿入は幾何判定、締付けは剛結で代用（簡略化）")
        for i, r in enumerate(rows):
            self._text(r, self.f["xs"], (90, y + i * 26), INK2)

    # ================================================================ drawing helpers
    def _text(self, s: str, fnt: pygame.font.Font, pos, color=INK) -> None:
        self.screen.blit(fnt.render(s, True, color), pos)

    def _panel(self, x: int, y: int, w: int, h: int, color=PANEL, edge=None) -> None:
        p = pygame.Surface((w, h), pygame.SRCALPHA)
        pygame.draw.rect(p, color, (0, 0, w, h), border_radius=10)
        pygame.draw.rect(p, edge or PANEL_EDGE, (0, 0, w, h), 2 if edge else 1, border_radius=10)
        self.screen.blit(p, (x, y))

    def _shade(self, color) -> None:
        p = pygame.Surface((W, H), pygame.SRCALPHA)
        p.fill(color)
        self.screen.blit(p, (0, 0))
