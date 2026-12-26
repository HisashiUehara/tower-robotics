"""張替（既設の電線を張り替える）の縦切り版 ── 現場のルール（描画なし、純粋なPython）。

範囲（決定27・31）: 1径間・1L上相・工程1〜5（延線できる状態にするまで）。1L は停止、2L は送電中。
作り直し（決定34〜39、docs/PLAN.md の D-11）:
  * 工法は「吊金工法」と「生延線（吊金なし）」。生延線は垂れ込みが大きく、下に物があれば防護が要る
  * 検電・接地、仕掛け準備、吊金車の展開、クランプの解体、スリーブの処理は「見せるだけ」で失敗しない
  * 失敗は判断（強風で止めるか、2L 接近の防ぎ方、合図のタイミング）と直接操作（巻き取り、吊金車を戻す）だけ
SIMPLIFIED_MODEL: ゲーム用の簡略モデル。数値はすべてステージ JSON (assets/stages/rewiring/one_span.json) にある。
  * たるみ ≒ w·S²/(8T)。吊金工法では、電線は支持線（保持の張力）のたるみ＋吊金車の高さまでしか垂れない
  * 2L への接近: 径間の中央での横の間隔だけを見る。振れ ≒ たるみ × sin(atan(風の力 ÷ 重さ))
  * 巻き取り: 押している間だけ速さが上がる。張力計 = 道具の力 + 衝撃（速さ × shock）
  * 無線: こちらの合図に隣が復唱し、聞いたとおりに動く。聞き違えることがある（呼ぶ側が 0〜1 の値を渡す）
時間: 作業は「分」、出来事は「秒」で進め、秒は time_scale で分に直して工期に足す。
ブラウザ版 (web/rewiring-model.mjs) はこのファイルを移植したもの。
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from towersim.stringing.model import STAGES, Site

STAGE_PATH = STAGES / "rewiring" / "one_span.json"
AUTO_STEPS = ("safety", "rig", "deploy")
STEP_NAME = {"safety": "検電・接地", "rig": "仕掛け準備", "deploy": "吊金車の展開", "release": "巻き取り・クランプ解体",
             "sleeve": "スリーブの処理", "mount": "延線金車に入れる", "done": "完了"}
REPLY = {"巻け": "巻きます", "止め": "止めます", "緩め": "緩めます", "よし": "よし"}
AUTO_LOG = {"safety": "1L上相を検電（電気なし）し、接地線を取り付けた", "rig": "作業員が電線に乗り、レバーとワイヤを組んだ",
            "deploy": "吊金車を約30m間隔に展開した"}
COUNTERS = ("rope", "wind_up", "stop", "none")


@lru_cache(maxsize=None)
def _read(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


def load_stage(path: Path | str = STAGE_PATH) -> dict:
    return json.loads(_read(str(path)))


def by_id(items: list, key: str) -> dict:
    return next(x for x in items if x["id"] == key)


# ---------------------------------------------------------------- 幾何と風
class Line:
    """1径間の現場: 電線の位置、たるみ、下の物との離隔、風による横の振れ、2L との間隔。"""

    def __init__(self, stage: dict | None = None):
        self.stage = stage or load_stage()
        self.site = Site(self.stage)
        self.c = self.stage["conductor"]
        a, b = self.stage["towers"][0], self.stage["towers"][1]
        self.span = math.hypot(b["x"] - a["x"], b["y"] - a["y"])

    def circuit(self, cid: str) -> dict:
        return by_id(self.stage["circuits"], cid)

    def phase(self, pid: str) -> dict:
        return by_id(self.stage["phases"], pid)

    def point(self, tower: int, cid: str, pid: str) -> tuple[float, float, float]:
        """電線が塔に掛かる点（アーム先）。腕金は線に直角（±y）に向く（C と同じ）。"""
        d, t = self.site.design, self.stage["towers"][tower]
        reach = d.waist_width / 2 + d.arm_length - self.stage["mounts"][0]["inset"]
        z = self.site.ground(t["x"], t["y"]) + d.arm_levels[self.phase(pid)["arm_index"]] - self.c["drop"]
        return (t["x"], t["y"] + self.circuit(cid)["side"] * reach, z)

    def sag(self, tension: float) -> float:
        return self.c["w"] * self.span ** 2 / (8 * tension)

    def work_sag(self, method: str, tension: float) -> float:
        """作業中の 1L上相のたるみ。吊金工法では支持線のたるみ＋吊金車の高さまで。"""
        if method == "hanging":
            return self.sag(self.c["hold_tension"]) + self.stage["hanging"]["block_drop"]
        return self.sag(tension)

    def blocks(self) -> int:
        """径間に並べる吊金車の台数（約30m間隔）。"""
        return int(self.span // self.stage["hanging"]["spacing"]) - 1

    def wind_force(self, v: float) -> float:
        w = self.stage["wind"]
        return 0.5 * w["air"] * v * v * w["cd"] * self.c["diameter"]

    def swing(self, sag: float, v: float) -> float:
        """径間の中央での横の振れ（風下へ）。"""
        return sag * math.sin(math.atan2(self.wind_force(v), self.c["w"]))

    def live_clearance(self, sag: float, v: float, factor: float = 1.0) -> float:
        """作業中の 1L上相と、送電中の 2L上相との、径間の中央での横の間隔（m）。"""
        cid, pid = self.stage["target"]["circuit"], self.stage["target"]["phase"]
        live = next(c["id"] for c in self.stage["circuits"] if c["live"])
        toward = self.stage["wind"]["toward"]
        y1 = (self.point(0, cid, pid)[1] + self.point(1, cid, pid)[1]) / 2 + toward * self.swing(sag, v) * factor
        y2 = (self.point(0, live, pid)[1] + self.point(1, live, pid)[1]) / 2 + toward * self.swing(self.sag(self.c["hold_tension"]), v)
        return abs(y1 - y2)

    def height_at(self, at: float, sag: float) -> float:
        """No.1 から at m の所の、作業中の電線の高さ（地面から）。"""
        cid, pid = self.stage["target"]["circuit"], self.stage["target"]["phase"]
        a, b = self.point(0, cid, pid), self.point(1, cid, pid)
        t = at / self.span
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        return a[2] + (b[2] - a[2]) * t - 4 * sag * t * (1 - t) - self.site.ground(x, y)

    def under_margins(self, place: str, sag: float) -> list:
        """径間の下の物ごとの (名前, 余裕m)。余裕 = 電線の高さ − 物の高さ − 必要な離隔。"""
        return [(u["name"], self.height_at(u["at"], sag) - u["height"] - u["margin"])
                for u in by_id(self.stage["places"], place)["under"]]


def gust(g: dict, base: float, s: float) -> float:
    """台形の突風に、強いときほど大きい揺らぎ（風の合間）を重ねた、s 秒目の風速。"""
    r, h, f = g["rise_s"], g["hold_s"], g["fall_s"]
    if s < 0 or s >= r + h + f:
        return base
    k = s / r if s < r else 1.0 if s < r + h else 1 - (s - r - h) / f
    return base + (g["peak"] - base) * k + g["wobble"] * k * math.sin(2 * math.pi * s / g["wobble_s"])


def gust_length(g: dict) -> float:
    return g["rise_s"] + g["hold_s"] + g["fall_s"]


# ---------------------------------------------------------------- 工事
@dataclass
class Stats:
    place: str = ""
    method: str = ""
    protect: bool = False
    monitor: bool = False
    counter: str = ""
    minutes: float = 0.0
    violations: list = field(default_factory=list)
    reworks: list = field(default_factory=list)
    accident: str = ""
    min_clearance: float = math.inf
    min_under: float = math.inf
    flips: int = 0
    fix_fails: int = 0
    peak_meter: float = 0.0
    done: bool = False


@dataclass
class Result:
    outcome: str
    lines: list
    total: int
    rank: str
    checks: list


class Job:
    """張替の工程1〜5。画面はこれを呼んで進める。出来事の間は tick(秒, 押しているか) を呼ぶ。"""

    def __init__(self, line: Line | None = None, place: str = "town", method: str = "hanging",
                 protect: bool = False, monitor: bool = False, draws: list | None = None):
        self.line = line or Line()
        self.stage = self.line.stage
        self.st = Stats(place=place, method=method, protect=protect, monitor=monitor)
        self.draws = list(draws or [])
        self.step = "safety"
        self.log: list = []  # (分, 種類, 文)
        self.neighbor = "止め"
        self.pending: list = []  # [残り秒, 送った合図, 聞いた合図]
        self.tool = 0.0  # 道具（レバー）が持っている力
        self.speed = 0.0  # 巻く速さ（N/秒）
        self.tension = self.line.c["hold_tension"]  # 1L上相の張力
        self.gust_name = ""
        self.gust_s = 0.0
        self.progress = 0.0  # スリーブの処理・入れ込みの進み（0〜1）
        self.decision = ""  # 待っている判断: "wind" / "swing"
        self.decide_left = 0.0
        self.wind_stop = False
        self.wind_decided = False
        self.flipped = 0  # 反転している吊金車の台数
        self.flip_s = 0.0
        self.rope_s = -1.0
        self.secured = False
        self.inserted = False
        self.ok_early = False
        self.st.minutes += self.method["setup_min"]
        if protect:
            self.st.minutes += self.stage["protection"]["minutes"]

    # 共通
    @property
    def method(self) -> dict:
        return by_id(self.stage["methods"], self.st.method)

    def note(self, kind: str, text: str) -> None:
        self.log.append((round(self.st.minutes, 6), kind, text))

    def spend(self, key: str) -> None:
        self.st.minutes += self.stage["minutes"][key]

    def violate(self, text: str) -> None:
        self.st.violations.append(text)
        self.note("violation", f"安全違反: {text}")

    def rework(self, text: str, key: str) -> None:
        self.st.reworks.append(text)
        self.spend(key)
        self.note("rework", f"手戻り: {text}")

    def crash(self, text: str) -> None:
        self.st.accident = text
        self.step = "done"
        self.note("accident", f"事故: {text}")

    @property
    def over(self) -> bool:
        return bool(self.st.accident) or self.st.done

    def wind(self) -> float:
        base = self.stage["wind"]["base"]
        return gust(self.stage["gusts"][self.gust_name], base, self.gust_s) if self.gust_name else float(base)

    def sag(self) -> float:
        return self.line.work_sag(self.st.method, self.tension)

    def rope_factor(self) -> float:
        rope = self.stage["countermeasures"]["rope"]
        return rope["factor"] if self.rope_s >= rope["rig_s"] else 1.0

    def clearance(self) -> float:
        return self.line.live_clearance(self.sag(), self.wind(), self.rope_factor())

    def meter(self) -> float:
        """張力計: 道具の力＋巻く速さによる衝撃。"""
        return self.tool + self.stage["release"]["shock"] * self.speed

    @property
    def clamp_load(self) -> float:
        before = self.step in ("safety", "rig", "deploy", "release")
        return max(0.0, self.line.c["hold_tension"] - self.tool) if before else 0.0

    # 見せるだけの工程（失敗しない）
    def auto(self) -> str:
        """今の「見せる」工程を1つ済ませる。済ませた工程の名前を返す。"""
        done = self.step
        if done not in AUTO_STEPS:
            raise ValueError(done)
        if done != "deploy":
            self.spend(done)
        self.note("auto", AUTO_LOG[done])
        order = [s for s in AUTO_STEPS if s != "deploy" or self.st.method == "hanging"] + ["release"]
        self.step = order[order.index(done) + 1]
        return done

    # 無線
    def radio(self, cmd: str) -> None:
        self.spend("radio")
        r = self.stage["radio"]
        u = self.draws.pop(0) if self.draws else 1.0
        heard = r["mishear"][cmd] if u < r["mishear_chance"] else cmd
        self.pending.append([r["reply_s"], cmd, heard])
        self.note("radio", f"こちら → {self.stage['towers'][1]['id']}: 「{cmd}」")

    def _replies(self, dt: float, out: list) -> None:
        for p in self.pending:
            p[0] -= dt
        while self.pending and self.pending[0][0] <= 0:
            _, sent, heard = self.pending.pop(0)
            self.neighbor = heard
            out.append(("reply", f"{self.stage['towers'][1]['id']} → こちら: 「{REPLY[heard]}」"))
            if heard != sent:
                out.append(("mishear", f"「{sent}」が「{heard}」と伝わった ── 言い直す"))
            if heard == "よし" and self.step == "mount":
                self._finish_mount()

    # ③ 巻き取り・クランプ解体
    def _release_tick(self, dt: float, hold: bool, out: list) -> None:
        r = self.stage["release"]
        if hold and self.neighbor == "巻け" and not self.pending:
            self.speed = min(r["speed_max"], self.speed + r["accel"] * dt)
        else:
            self.speed = max(0.0, self.speed - r["decay"] * dt)
        self.tool += self.speed * dt
        self.st.peak_meter = max(self.st.peak_meter, self.meter())
        if self.meter() > r["capacity"]:
            self.crash(f"巻きすぎて道具の能力（{r['capacity'] / 1000:.1f}kN）を超え、ワイヤが切れた")
            out.append(("accident", self.st.accident))

    def clamp_off(self) -> str:
        hold, r = self.line.c["hold_tension"], self.stage["release"]
        self.spend("clamp_off")
        if self.clamp_load > r["done_ratio"] * hold:
            self.crash(f"クランプを外したら電線が走った（力がまだクランプに {self.clamp_load / 1000:.1f}kN 残っていた）")
            return "accident"
        if self.neighbor != "止め" or self.pending:
            self.violate("隣の鉄塔の「止め」を確かめずにクランプを外した")
        self.note("auto", "クランプ装置を解体した")
        self.tool, self.speed = 0.0, 0.0
        self.tension = self.line.c["work_tension"]
        self.step = "sleeve"
        self.gust_name, self.gust_s = "work", -self.stage["gusts"]["work"]["start_s"]
        self.progress = 0.0
        return self._check_under()

    def _check_under(self) -> str:
        """電線が作業の張力まで緩んだとき、径間の下の物に垂れ込まないか。"""
        name, low = min(self.line.under_margins(self.st.place, self.sag()), key=lambda m: m[1])
        self.st.min_under = low
        if low < 0 and not self.st.protect:
            self.crash(f"電線が{name}に垂れ込んだ（防護なし）")
            return "accident"
        if low < 0:
            self.note("protect", f"垂れ込んだ電線を、{name}の上の防護（足場・ネット）が受けた")
        return "ok"

    # ④ スリーブの処理（作業は自動。強風の判断と、吊金車を戻す直接操作）
    def decide_wind(self, stop: bool) -> None:
        if self.decision != "wind":
            return
        self.decision, self.wind_decided = "", True
        if stop:
            self.wind_stop = True
            self.note("stop", "強風のため作業を止めた")
        else:
            self.violate(f"風速 {self.stage['wind']['stop']}m/s を超えても作業を続けた")

    def fix(self) -> str:
        """反転した吊金車を1台戻す（直接操作）。"""
        if not self.flipped:
            return "none"
        g = self.stage["gusts"]["work"]
        if self.wind() > g["fix_max_wind"]:
            self.spend("fix_fail")
            self.st.fix_fails += 1
            self.note("fix", f"風が {g['fix_max_wind']}m/s を超えていて、戻せなかった")
            return "windy"
        self.flipped -= 1
        self.note("fix", f"反転した吊金車を戻した（残り {self.flipped}台）")
        return "ok"

    def _sleeve_tick(self, dt: float, out: list) -> None:
        g, stop = self.stage["gusts"]["work"], self.stage["wind"]["stop"]
        v = self.wind()
        if v > stop and not self.wind_decided and not self.decision:
            self.decision = "wind"
            out.append(("decide", f"風速が {stop}m/s を超えた ── 作業を止めるか、続けるか"))
        if self.wind_stop and v <= stop and self.gust_s > g["rise_s"] + g["hold_s"]:
            self.wind_stop = False
            self.note("stop", "風が弱まったので作業を再開した")
            out.append(("resume", "風が弱まった ── 作業を再開"))
        if self.method["flips"] and not self.st.flips and v > g["flip_wind"]:
            self.flipped = self.st.flips = g["flips"]
            self.flip_s = 0.0
            self.note("flip", f"風で吊金車が{self.flipped}台反転した")
            out.append(("flip", f"風で吊金車が{self.flipped}台反転した！ 風の合間に戻す"))
        if self.flipped:
            self.flip_s += dt
            if self.flip_s > g["fix_limit_s"]:
                self.crash("反転した吊金車を戻せず、電線が外れて落ちた（落線）")
                out.append(("accident", self.st.accident))
                return
        if not (self.decision or self.wind_stop or self.flipped):
            self.progress = min(1.0, self.progress + dt / self.stage["sleeve_s"])
        if self.progress >= 1 and not self.flipped and self.gust_s >= gust_length(g):
            self.spend("sleeve")
            self.note("auto", "スリーブを処理して、電線を一本ものにした")
            self._enter_mount(out)

    def _enter_mount(self, out: list) -> None:
        self.step = "mount"
        self.gust_name, self.progress = "", 0.0
        self.spend("mount")
        self.note("auto", "アーム先に延線金車を設置した")
        out.append(("step", "延線金車を設置した"))

    # ⑤ 延線金車に入れる（2L 接近の判断と、「よし」のタイミング）
    def counter(self, choice: str) -> None:
        if self.decision != "swing":
            return
        self.decision = ""
        self.st.counter = choice
        if choice == "rope":
            self.rope_s = 0.0
        if choice == "stop":
            self.secured = True
        self.note("counter", f"2L への接近を防ぐ: {self.stage['countermeasures'][choice]['name']}")

    def _mount_tick(self, dt: float, out: list) -> None:
        cm, hold = self.stage["countermeasures"], self.line.c["hold_tension"]
        if self.neighbor == "緩め" and not self.pending and not self.gust_name and not self.st.counter and not self.decision:
            lead = cm["monitor"]["lead_s"] if self.st.monitor else 0.0
            self.gust_name, self.gust_s = "swing", -lead
            self.decision, self.decide_left = "swing", cm["decide_s"] + lead
            out.append(("gust", "監視員: 突風が来ます！ 2L 側へ振れます" if lead else "突風！ 作業中の電線が 2L の側へ振れる"))
        if self.decision == "swing":
            self.decide_left -= dt
            if self.decide_left <= 0:
                self.counter("none")
                out.append(("late", "決められなかった（何もしない）"))
        if self.st.counter == "wind_up" and self.tension < cm["wind_up"]["target"]:
            self.tension = min(cm["wind_up"]["target"], self.tension + cm["wind_up"]["rate"] * dt)
        if self.secured:
            self.tension = min(hold, self.tension + (hold - self.line.c["work_tension"]) / cm["stop"]["secure_s"] * dt)
        if self.rope_s >= 0:
            self.rope_s += dt
        if self.gust_name == "swing":
            self._swing_check(out)
        elif self.st.counter and not self.inserted:
            self.progress = min(1.0, self.progress + dt / self.stage["insert_s"])
            if self.progress >= 1:
                self.inserted = True
                self.spend("insert")
                self.note("auto", "ワイヤ・レバーを入れ込み、延線金車に入れた")
                out.append(("inserted", "延線金車に入った ── 「よし」を送る"))

    def _swing_check(self, out: list) -> None:
        g, lim = self.stage["gusts"]["swing"], self.stage["live"]
        c = self.clearance()
        self.st.min_clearance = min(self.st.min_clearance, c)
        if c < lim["clearance"]:
            self.crash(f"1L の電線が送電中の 2L に {c:.2f}m まで近づき、地絡（停電）")
            out.append(("accident", self.st.accident))
            return
        if self.gust_s >= gust_length(g):
            self.gust_name = ""
            out.append(("calm", "突風がおさまった ── 入れ込みを始める"))

    def send_ok(self) -> None:
        """「よし」を送る。入り終わる前に送ると、隣が先に進めてしまう（手戻り）。"""
        self.ok_early = not self.inserted
        self.radio("よし")

    def _finish_mount(self) -> None:
        if self.ok_early:
            self.ok_early = False
            self.rework("入り終わる前に「よし」を送り、隣の側で金車に入っていなかった", "unseated")
            self.neighbor = "緩め"
            return
        self.st.done = True
        self.step = "done"
        self.note("done", "延線できる状態になった")

    # 時間
    def tick(self, dt: float, hold: bool = False) -> list:
        """dt 秒進める。hold は「巻く」を押しているか。起きたことを返す。"""
        if self.over or self.step in AUTO_STEPS:
            return []
        out: list = []
        self.st.minutes += dt * self.stage["time_scale"]
        if self.gust_name:
            self.gust_s += dt
        self._replies(dt, out)
        if self.over:
            return out
        if self.step == "release":
            self._release_tick(dt, hold, out)
        elif self.step == "sleeve":
            self._sleeve_tick(dt, out)
        elif self.step == "mount":
            self._mount_tick(dt, out)
        return out

    # 精算
    def settle(self) -> Result:
        c, st, stg = self.stage["contract"], self.st, self.stage
        p = c["payout"]
        if st.accident:
            loss = -round(p * c["accident_rate"])
            return Result("事故", [[f"事故: {st.accident}", 0], ["損害賠償（請負額の30%）", loss]], loss, "D", self.checks())
        if not st.done:
            return Result("未完", [["張替の準備が終わっていないため支払いなし", 0]], 0, "D", self.checks())
        lines = [["請負額", p]]
        over = st.minutes - c["deadline_min"]
        if over > 0:
            lines.append([f"工期超過 {over:.0f}分", -round(min(c["late_cap"] * p, c["late_yen_per_min"] * over))])
        else:
            lines.append([f"早期完工 {-over:.0f}分", round(min(c["early_cap"] * p, c["early_yen_per_min"] * -over))])
        lines.append([f"人件費（班の拘束 {st.minutes:.0f}分）", -round(c["crew_yen_per_min"] * st.minutes)])
        if st.method == "hanging":
            lines.append([f"吊金車 {self.line.blocks()}台", -(self.method["yen"] + stg["hanging"]["block_yen"] * self.line.blocks())])
        if st.protect:
            lines.append([stg["protection"]["name"], -stg["protection"]["yen"]])
        if st.monitor:
            lines.append([stg["countermeasures"]["monitor"]["name"], -stg["countermeasures"]["monitor"]["yen"]])
        if st.counter == "rope":
            lines.append([stg["countermeasures"]["rope"]["name"], -stg["countermeasures"]["rope"]["yen"]])
        if st.violations:
            lines.append([f"安全違反 {len(st.violations)}回", -round(p * c["violation_rate"] * len(st.violations))])
        total = int(sum(x[1] for x in lines))
        rank = next(name for name, lo in c["rank"] if total / p >= lo)
        return Result("完了", lines, total, rank, self.checks())

    def checks(self) -> list:
        st, lim, cap = self.st, self.stage["live"]["clearance"], self.stage["release"]["capacity"]
        mc, mu = st.min_clearance, st.min_under
        return [
            ["径間の下の物との離隔", "—" if mu == math.inf else f"余裕 {mu:.1f}m{'（防護あり）' if st.protect else ''}", mu >= 0 or st.protect],
            ["巻き取り（張力計の最大）", f"{st.peak_meter / 1000:.1f}kN（能力 {cap / 1000:.1f}kN）", st.peak_meter <= cap],
            ["2L との離隔（いちばん近づいた所）", "—" if mc == math.inf else f"{mc:.2f}m（安全 {lim:.1f}m）", mc >= lim],
            ["延線金車（隣の確認）", "延線できる状態" if st.done else "未完了", st.done and not st.reworks],
            ["安全違反", f"{len(st.violations)}回", not st.violations],
            ["工期", f"{st.minutes:.0f}分（目標 {self.stage['contract']['deadline_min']}分）", st.minutes <= self.stage["contract"]["deadline_min"]],
        ]
