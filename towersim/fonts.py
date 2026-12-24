"""Find a Japanese-capable font on macOS, Windows or Linux (no font file is bundled)."""

from __future__ import annotations

import os
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

WIN = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"


def candidates(weight: int = 6) -> list[Path]:
    """Font files to try, boldest-looking first. `weight` follows Hiragino's W0–W9."""
    bold = weight >= 6
    mac = Path("/System/Library/Fonts")
    noto = ("Bold" if bold else "Regular")
    return [
        mac / f"ヒラギノ角ゴシック W{weight}.ttc",
        mac / "ヒラギノ角ゴシック W6.ttc",
        mac / "Hiragino Sans GB.ttc",
        WIN / ("YuGothB.ttc" if bold else "YuGothM.ttc"),
        WIN / "YuGothM.ttc",
        WIN / ("meiryob.ttc" if bold else "meiryo.ttc"),
        WIN / "meiryo.ttc",
        WIN / "msgothic.ttc",
        Path(f"/usr/share/fonts/opentype/noto/NotoSansCJK-{noto}.ttc"),
        Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
        Path(f"/usr/share/fonts/noto-cjk/NotoSansCJK-{noto}.ttc"),
        Path("/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc"),
        Path("/usr/share/fonts/truetype/fonts-japanese-gothic.ttf"),
    ]


@lru_cache(maxsize=None)
def _fc_match() -> Path | None:
    """Ask fontconfig (Linux, and macOS with Homebrew) for any Japanese font."""
    if not shutil.which("fc-match"):
        return None
    try:
        out = subprocess.run(["fc-match", "-f", "%{file}", "sans-serif:lang=ja"], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    p = Path(out.stdout.strip())
    return p if out.returncode == 0 and p.is_file() else None


@lru_cache(maxsize=None)
def japanese_font(weight: int = 6) -> Path | None:
    """Path of a font that can draw Japanese, or None (text may then show as boxes)."""
    for p in candidates(weight):
        if p.is_file():
            return p
    return _fc_match()
