"""Find a Japanese-capable font on macOS or Windows (no font file is bundled)."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

WIN = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"


def candidates(weight: int = 6) -> list[Path]:
    """Font files to try, boldest-looking first. `weight` follows Hiragino's W0–W9."""
    bold = weight >= 6
    mac = Path("/System/Library/Fonts")
    return [
        mac / f"ヒラギノ角ゴシック W{weight}.ttc",
        mac / "ヒラギノ角ゴシック W6.ttc",
        mac / "Hiragino Sans GB.ttc",
        WIN / ("YuGothB.ttc" if bold else "YuGothM.ttc"),
        WIN / "YuGothM.ttc",
        WIN / ("meiryob.ttc" if bold else "meiryo.ttc"),
        WIN / "meiryo.ttc",
        WIN / "msgothic.ttc",
    ]


@lru_cache(maxsize=None)
def japanese_font(weight: int = 6) -> Path | None:
    """Path of a font that can draw Japanese, or None (text may then show as boxes)."""
    for p in candidates(weight):
        if p.is_file():
            return p
    return None
