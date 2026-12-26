"""張替（既設の電線を張り替える）の縦切り版 ── 現場のルール（描画なし、純粋なPython）。

範囲（決定27・31）: 1径間・1L上相・工程1〜5（延線できる状態にするまで）。1L は停止、2L は送電中。
SIMPLIFIED_MODEL: ゲーム用の簡略モデル。数値はすべてステージ JSON
(assets/stages/rewiring/one_span.json) にある。
  * 2L への接近: 風で電線が横に振れる。振れ ≒ たるみ × sin(atan(風の力 ÷ 重さ))。
    1L は作業中で張力が低く（たるみが大きく）よく振れ、2L は保持の張力のまま少し振れる。その差で近づく
  * 吊金車の反転（吊金工法だけ）: 風速が決まった値を超えると反転する
  * 無線: こちらの合図に隣の鉄塔が復唱し、聞いたとおりに動く。聞き違えることがある（呼ぶ側が 0〜1 の値を渡す）
未確認の用語・手順（docs/PLAN.md の D-10）は、推測した決まりを判定に入れない。
時間: 作業は「分」、突風などの出来事は「秒」で進め、秒は time_scale で分に直して工期に足す。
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
STEPS = ("safety", "rig", "release", "sleeve", "mount", "done")
STEP_NAME = {"safety": "安全の準備", "rig": "仕掛け準備", "release": "巻き取り・クランプ解体",
             "sleeve": "スリーブの処理", "mount": "延線金車に入れる", "done": "完了"}
REPLY = {"巻け": "巻きます", "止め": "止めます", "緩め": "緩めます", "よし": "よし"}
SLEEVE_ORDER = ("cut", "clamp_a", "wire_a", "clamp_b", "wire_b")  # 依頼文の順番: 切る → クランプ → ワイヤ線 → 反対側も同じ
SLEEVE_NAME = {"cut": "電線を切る", "clamp_a": "こちら側にクランプを入れる", "wire_a": "こちら側のクランプにワイヤ線を足す",
               "clamp_b": "反対側にクランプを入れる", "wire_b": "反対側のクランプにワイヤ線を足す"}


@lru_cache(maxsize=None)
def _read(path: str) -> str:
    return Path(path).read_text(encoding="utf-8")


def load_stage(path: Path | str = STAGE_PATH) -> dict:
    return json.loads(_read(str(path)))


# ---------------------------------------------------------------- 幾何と風
class Line:
    """1径間の現場: 電線の位置、たるみ、風による横の振れ、2L との離隔。"""

    def __init__(self, stage: dict | None = None):
        self.stage = stage or load_stage()
        self.site = Site(self.stage)
        self.c = self.stage["conductor"]
        a, b = self.stage["towers"][0], self.stage["towers"][1]
        self.span = math.hypot(b["x"] - a["x"], b["y"] - a["y"])

    def circuit(self, cid: str) -> dict:
        return next(c for c in self.stage["circuits"] if c["id"] == cid)

    def phase(self, pid: str) -> dict:
        return next(p for p in self.stage["phases"] if p["id"] == pid)

    def mount(self, mid: str) -> dict:
        return next(m for m in self.stage["mounts"] if m["id"] == mid)

    def point(self, tower: int, cid: str, pid: str, mount: str = "arm_tip") -> tuple[float, float, float]:
        """電線が塔に掛かる点。腕金は線に直角（±y）に向く（C と同じ）。"""
        d, t = self.site.design, self.stage["towers"][tower]
        reach = d.waist_width / 2 + d.arm_length - self.mount(mount)["inset"]
        z = self.site.ground(t["x"], t["y"]) + d.arm_levels[self.phase(pid)["arm_index"]] - self.c["drop"]
        return (t["x"], t["y"] + self.circuit(cid)["side"] * reach, z)

    def sag(self, tension: float) -> float:
        return self.c["w"] * self.span ** 2 / (8 * tension)

    def wind_force(self, v: float) -> float:
        """電線1mあたりの横向きの風の力（N/m）。"""
        w = self.stage["wind"]
        return 0.5 * w["air"] * v * v * w["cd"] * self.c["diameter"]

    def blowout(self, tension: float, v: float) -> tuple[float, float]:
        """径間の中央での (横の振れ, 下がり)。振れの向きは風下。"""
        phi = math.atan2(self.wind_force(v), self.c["w"])
        s = self.sag(tension)
        return s * math.sin(phi), s * math.cos(phi)

    def mid_y(self, cid: str, pid: str, mount: str, tension: float, v: float, factor: float = 1.0) -> float:
        """径間の中央での電線の横の位置 y。風下へ振れる。"""
        a, b = self.point(0, cid, pid, mount), self.point(1, cid, pid, mount)
        return (a[1] + b[1]) / 2 + self.stage["wind"]["toward"] * self.blowout(tension, v)[0] * factor

    def live_clearance(self, tension: float, v: float, mount: str, rope: bool) -> tuple[float, str]:
        """作業中の 1L上相と、送電中の 2L上相との、径間の中央での**横の間隔**（m）と、その相。
        SIMPLIFIED_MODEL: 横の間隔だけを見る（上下の差は見ない）。張力を上げるほど、たるみが減って振れも減る。"""
        cid, pid = self.stage["target"]["circuit"], self.stage["target"]["phase"]
        live = next(c["id"] for c in self.stage["circuits"] if c["live"])
        f = self.stage["countermeasures"]["rope"]["factor"] if rope else 1.0
        y1 = self.mid_y(cid, pid, mount, tension, v, f)
        y2 = self.mid_y(live, pid, "arm_tip", self.c["hold_tension"], v)
        return abs(y1 - y2), f"{live}{pid}"


def gust(g: dict, base: float, s: float) -> float:
    """台形の突風: s 秒目の風速。"""
    r, h, f = g["rise_s"], g["hold_s"], g["fall_s"]
    if s < 0 or s >= r + h + f:
        return base
    k = s / r if s < r else 1.0 if s < r + h else 1 - (s - r - h) / f
    return base + (g["peak"] - base) * k


def gust_length(g: dict) -> float:
    return g["rise_s"] + g["hold_s"] + g["fall_s"]


# ---------------------------------------------------------------- 工事
@dataclass
class Stats:
    method: str = ""
    tool: str = ""
    mount: str = ""
    monitor: bool = False
    rope: bool = False
    minutes: float = 0.0
    violations: list = field(default_factory=list)
    reworks: list = field(default_factory=list)
    accident: str = ""
    min_clearance: float = math.inf
    flips: int = 0
    stops: int = 0
    done: bool = False


@dataclass
class Result:
    outcome: str
    lines: list
    total: int
    rank: str
    checks: list


class Job:
    """張替の工程1〜5。画面はこれを呼んで進める。突風などの出来事の間は tick(秒) を呼ぶ。"""

    def __init__(self, line: Line | None = None, method: str = "hanging", monitor: bool = False, draws: list | None = None):
        self.line = line or Line()
        self.stage = self.line.stage
        self.st = Stats(method=method, monitor=monitor)
        self.draws = list(draws or [])
        self.step = "safety"
        self.log: list = []  # (分, 種類, 文)
        self.checked: set = set()
        self.grounded: set = set()
        # 無線: 隣の鉄塔
        self.neighbor = "止め"  # 隣が今している合図の状態
        self.pending: list = []  # [残り秒, 返事]
        # 張力
        hold = self.line.c["hold_tension"]
        self.clamp_load = hold  # クランプ装置が持っている力
        self.tool_load = 0.0  # 道具が持っている力
        self.tension = hold  # 1L上相の張力（たるみを決める）
        # スリーブ
        self.sleeve_done: list = []
        # 出来事
        self.gust_name = ""
        self.gust_s = 0.0
        self.flipped = False
        self.flip_s = 0.0
        self.rope_s = -1.0  # 振れ止めロープを張り始めてからの秒（-1 は張っていない）
        self.stopped = False
        self.wind_warned = False
        self.close_warned = False
        self.swing_done = False
        self.mount_id = ""
        self.inserted = False
        self.st.minutes += next(m["extra_min"] for m in self.stage["methods"] if m["id"] == method)

    # 共通
    @property
    def tgt(self) -> tuple[str, str]:
        t = self.stage["target"]
        return t["circuit"], t["phase"]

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
        if not self.gust_name:
            return float(base)
        return gust(self.stage["gusts"][self.gust_name], base, self.gust_s)

    def rope_ready(self) -> bool:
        return self.rope_s >= self.stage["countermeasures"]["rope"]["rig_s"]

    def clearance(self) -> tuple[float, str]:
        return self.line.live_clearance(self.tension, self.wind(), self.mount_id or "arm_tip", self.rope_ready())

    # ① 安全の準備
    def check(self, cid: str, pid: str) -> str:
        """検電。送電中の線に検電器を近づけると事故。"""
        self.spend("check")
        if self.line.circuit(cid)["live"]:
            self.crash(f"送電中の{cid}{pid}に近づいた（地絡）")
            return "accident"
        self.checked.add((cid, pid))
        self.note("check", f"{cid}{pid}を検電: 電気なし")
        return "ok"

    def ground(self, cid: str, pid: str) -> str:
        self.spend("ground")
        if self.line.circuit(cid)["live"]:
            self.crash(f"送電中の{cid}{pid}に接地線を付けようとした（地絡）")
            return "accident"
        if (cid, pid) not in self.checked:
            self.violate(f"検電の前に{cid}{pid}へ接地線を付けた")
        self.grounded.add((cid, pid))
        self.note("ground", f"{cid}{pid}に接地線を取り付け")
        return "ok"

    def leave_safety(self) -> str:
        """電線に乗る前の確かめ。"""
        if self.tgt not in self.grounded:
            self.crash("接地線なしで電線に触れ、2L からの誘導の電気で感電")
            return "accident"
        if self.tgt not in self.checked:
            self.violate("検電をしないで作業に入った")
        self.step = "rig"
        return "ok"

    # ② 仕掛け準備
    def rig(self, tool: str) -> None:
        """道具を組む。使い分けの決まりは未確認（D-10 Q4）なので、結果は変えない。"""
        self.st.tool = tool
        self.spend("rig")
        name = next(t["name"] for t in self.stage["tools"] if t["id"] == tool)
        self.note("rig", f"電線に乗り、{name}をワイヤで組んだ")
        self.step = "release"

    # 無線
    def radio(self, cmd: str) -> None:
        self.spend("radio")
        r = self.stage["radio"]
        u = self.draws.pop(0) if self.draws else 1.0
        heard = r["mishear"][cmd] if u < r["mishear_chance"] else cmd
        self.pending.append([r["reply_s"], heard])
        self.note("radio", f"こちら → {self.stage['towers'][1]['id']}: 「{cmd}」")

    def waiting_reply(self) -> bool:
        return bool(self.pending)

    # ③ 巻き取り・クランプ解体
    def clamp_off(self) -> str:
        hold, r = self.line.c["hold_tension"], self.stage["release"]
        self.spend("clamp_off")
        if self.clamp_load > r["done_ratio"] * hold:
            self.crash(f"クランプを外したら電線が走った（力がまだクランプに {self.clamp_load / 1000:.1f}kN 残っていた）")
            return "accident"
        if self.neighbor != "止め" or self.pending:
            self.violate("隣の鉄塔の「止め」を確かめずにクランプを外した")
        self.clamp_load = 0.0
        self.tension = self.line.c["work_tension"]
        self.note("clamp", "クランプ装置を解体した")
        self.step = "sleeve"
        if next(m["flips"] for m in self.stage["methods"] if m["id"] == self.st.method):
            self.gust_name, self.gust_s = "flip", 0.0
        return "ok"

    # ④ スリーブの処理
    def sleeve(self, action: str) -> str:
        """依頼文の順番どおりかだけを判定する（切る場所・クランプの種類は D-10 Q1・Q2 で未確認）。"""
        if self.flipped:
            return "flipped"
        want = SLEEVE_ORDER[len(self.sleeve_done)] if len(self.sleeve_done) < len(SLEEVE_ORDER) else None
        if action != want:
            return "order"
        self.windy_work()
        self.spend({"cut": "cut", "clamp_a": "clamp", "clamp_b": "clamp", "wire_a": "wire", "wire_b": "wire"}[action])
        self.sleeve_done.append(action)
        self.note("sleeve", SLEEVE_NAME[action])
        return "ok"

    def windy_work(self) -> None:
        """作業中止の風速を超えているのに作業をした（1回だけ数える）。"""
        stop = self.stage["wind"]["stop"]
        if self.wind() > stop and not self.wind_warned:
            self.wind_warned = True
            self.violate(f"風速 {stop}m/s を超えても作業を続けた")

    @property
    def one_piece(self) -> bool:
        return len(self.sleeve_done) == len(SLEEVE_ORDER)

    def leave_sleeve(self) -> str:
        if self.flipped or self.gust_name == "flip":
            return "wind"
        self.step = "mount"
        return "ok"

    def fix_flip(self) -> str:
        g = self.stage["gusts"]["flip"]
        if not self.flipped:
            return "none"
        if self.wind() > g["fix_max_wind"]:
            self.spend("fix_fail")
            self.note("fix", f"風が {g['fix_max_wind']}m/s を超えていて、吊金車を戻せない")
            return "windy"
        self.flipped = False
        self.note("fix", "反転した吊金車を戻した")
        return "ok"

    # ⑤ 延線金車に入れる
    def choose_mount(self, mount: str) -> None:
        self.mount_id = mount
        self.st.mount = mount
        self.spend("mount")
        self.note("mount", f"延線金車を{self.line.mount(mount)['name']}に設置")

    def start_rope(self) -> str:
        if self.rope_s >= 0:
            return "already"
        self.rope_s = 0.0
        self.st.rope = True
        self.note("rope", "振れ止めロープを取り始めた")
        return "ok"

    def toggle_stop(self) -> str:
        if not self.stopped:
            self.stopped = True
            self.st.stops += 1
            self.note("stop", "作業中止。電線を保持の張力に戻す")
            return "stopped"
        if self.wind() > self.stage["wind"]["stop"]:
            return "windy"
        self.stopped = False
        self.note("stop", "作業再開")
        return "resumed"

    def insert(self) -> str:
        if self.gust_name == "swing":
            return "wind"
        if self.neighbor != "緩め" or self.pending:
            return "neighbor"
        if not self.one_piece:
            self.rework("電線が一本ものになっておらず、延線金車を通らない（スリーブの処理をやり直し）", "not_one_piece")
            self.sleeve_done = list(SLEEVE_ORDER)
        self.spend("insert")
        self.inserted = True
        self.note("insert", f"ワイヤ・レバーを入れ込み、{self.line.mount(self.mount_id)['name']}の延線金車に入れた")
        return "ok"

    def finish(self) -> str:
        if not self.inserted:
            return "not_inserted"
        if self.neighbor != "よし" or self.pending:
            self.rework("隣の「よし」を待たずに進め、隣の側で金車に入っていなかった", "unseated")
        self.st.done = True
        self.step = "done"
        self.note("done", "延線できる状態になった")
        return "ok"

    # 時間（出来事の間）
    def tick(self, dt: float, wind_up: bool = False) -> list:
        """dt 秒進める。wind_up は ↑（レバーで巻く）を押しているか。起きたことを返す。"""
        if self.over:
            return []
        out: list = []
        cm, stg = self.stage["countermeasures"], self.stage
        self.st.minutes += dt * stg["time_scale"]
        # 無線の返事
        for p in self.pending:
            p[0] -= dt
        while self.pending and self.pending[0][0] <= 0:
            heard = self.pending.pop(0)[1]
            self.neighbor = heard
            out.append(("reply", f"{stg['towers'][1]['id']} → こちら: 「{REPLY[heard]}」"))
        # 巻き取り（工程3）: 隣が巻いているときだけ、力がクランプから道具へ移る
        hold = self.line.c["hold_tension"]
        if self.step == "release" and wind_up and self.neighbor == "巻け":
            self.tool_load += stg["release"]["wind_up_rate"] * dt
            self.clamp_load = max(0.0, hold - self.tool_load)
        # 工程5: 巻き取りで張力を上げる、作業中止で保持の張力へ戻す
        if self.step == "mount":
            if wind_up and not self.stopped:
                self.tension += cm["wind_up_rate"] * dt
            if self.stopped:
                self.tension = min(hold, self.tension + (hold - stg["conductor"]["work_tension"]) / cm["secure_s"] * dt)
            if self.neighbor == "緩め" and not self.pending and not self.swing_done and not self.gust_name:
                lead = cm["monitor"]["lead_s"] if self.st.monitor else 0.0
                self.gust_name, self.gust_s = "swing", -lead
                out.append(("gust", "監視員: 突風が来ます！ 2L 側へ振れます" if lead else "突風！ 作業中の電線が 2L の側へ振れる"))
        load = max(self.tool_load, self.tension if self.step == "mount" else 0.0)
        if load > stg["wind_capacity"]:
            self.crash(f"巻きすぎて道具の能力（{stg['wind_capacity'] / 1000:.1f}kN）を超え、ワイヤが切れた")
            return out + [("accident", self.st.accident)]
        # 突風
        if self.gust_name:
            g = stg["gusts"][self.gust_name]
            self.gust_s += dt
            v = self.wind()
            if self.gust_name == "flip":
                if not self.flipped and v > g["flip_wind"] and not self.st.flips:
                    self.flipped, self.flip_s = True, 0.0
                    self.st.flips += 1
                    self.note("flip", "風で吊金車が反転した")
                    out.append(("flip", "風で吊金車が反転した！ 風の合間に戻す"))
                if self.flipped:
                    self.flip_s += dt
                    if self.flip_s > g["fix_limit_s"]:
                        self.crash("反転した吊金車を戻さず、電線が外れて落ちた（落線）")
                        return out + [("accident", self.st.accident)]
            if self.gust_name == "swing":
                c, near = self.clearance()
                self.st.min_clearance = min(self.st.min_clearance, c)
                if c < stg["live"]["warn"] and not self.close_warned:
                    self.close_warned = True
                    out.append(("close", f"{near}まで {c:.1f}m！"))
                if c < stg["live"]["clearance"]:
                    self.crash(f"1L の電線が送電中の{near}に {c:.2f}m まで近づき、地絡（停電）")
                    return out + [("accident", self.st.accident)]
            if self.gust_s >= gust_length(g) and not self.flipped:
                if self.gust_name == "swing":
                    self.swing_done = True
                    out.append(("calm", "突風がおさまった"))
                self.gust_name = ""
        if self.rope_s >= 0:
            self.rope_s += dt
        return out

    # 精算
    def settle(self) -> Result:
        c, st, cm = self.stage["contract"], self.st, self.stage["countermeasures"]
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
        if st.monitor:
            lines.append([cm["monitor"]["name"], -cm["monitor"]["yen"]])
        if st.rope:
            lines.append([cm["rope"]["name"], -cm["rope"]["yen"]])
        if st.violations:
            lines.append([f"安全違反 {len(st.violations)}回", -round(p * c["violation_rate"] * len(st.violations))])
        total = int(sum(x[1] for x in lines))
        rank = next(name for name, lo in c["rank"] if total / p >= lo)
        return Result("完了", lines, total, rank, self.checks())

    def checks(self) -> list:
        st, lim = self.st, self.stage["live"]["clearance"]
        cid, pid = self.tgt
        mc = st.min_clearance
        return [
            ["検電・接地（1L上相）", f"検電{'○' if (cid, pid) in self.checked else '×'} 接地{'○' if (cid, pid) in self.grounded else '×'}",
             (cid, pid) in self.checked and (cid, pid) in self.grounded],
            ["電線が一本もの", "なった" if self.one_piece else "なっていない", self.one_piece],
            ["延線金車（隣の確認）", "延線できる状態" if st.done else "未完了", st.done and not st.reworks],
            ["2L との離隔（いちばん近づいた所）", "—" if mc == math.inf else f"{mc:.2f}m（安全 {lim:.1f}m）", mc >= lim],
            ["安全違反", f"{len(st.violations)}回", not st.violations],
            ["工期", f"{st.minutes:.0f}分（目標 {self.stage['contract']['deadline_min']}分）", st.minutes <= self.stage["contract"]["deadline_min"]],
        ]
