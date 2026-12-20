"""Work orders the player takes on. The game is about the job, not the tool."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Contract:
    key: str
    title: str
    client: str
    payout_yen: int
    deadline_s: float
    wind_n: float = 0.0  # peak gust force on the member while it is not fastened
    brief: str = ""


CONTRACTS = (
    Contract("yard", "訓練: 作業ヤードでの継手", "社内訓練", 50_000, 120.0, 0.0,
             "風なし。玉掛け→介錯→シノ→本締めの段取りを覚えよう"),
    Contract("line27", "○○幹線 No.27 主柱材の継手", "送電会社（架空）", 120_000, 85.0, 0.0,
             "標準工事。工期85秒、手戻りなしでSランク"),
    Contract("summit", "山頂鉄塔 強風下の継手", "送電会社（架空）", 200_000, 95.0, 35.0,
             "突風（最大35N）。凪を待って地切りし、振れを止めながら吊れ"),
)
