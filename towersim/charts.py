"""Static report charts (PNG via Pillow). Two panels sharing x — never a dual axis."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

from towersim.recording import _font

SURFACE, INK, INK2, GRID, SERIES = (255, 255, 255), (25, 25, 25), (102, 102, 102), (232, 232, 232), (37, 125, 224)
W, PANEL_H, LEFT, RIGHT, TOP = 960, 250, 90, 30, 64


def nice_ticks(lo: float, hi: float, n: int = 4) -> list[float]:
    """Round tick values (1, 2, 2.5, 5 x 10^k) covering [lo, hi]."""
    import math

    raw = (hi - lo) / n or 1.0
    mag = 10 ** math.floor(math.log10(raw))
    step = next(f * mag for f in (1, 2, 2.5, 5, 10) if f * mag >= raw)
    start = math.floor(lo / step) * step
    ticks, v = [], start
    while v < hi + step * 0.999:
        ticks.append(round(v, 10))
        v += step
    return ticks


def _panel(d: ImageDraw.ImageDraw, y0: int, xs, ys, xr, yr, title: str, font, small, ref=None) -> None:
    ticks = nice_ticks(*yr)
    yr = (ticks[0], ticks[-1])
    x_px = lambda v: LEFT + (v - xr[0]) / (xr[1] - xr[0]) * (W - LEFT - RIGHT)
    y_px = lambda v: y0 + PANEL_H - (v - yr[0]) / (yr[1] - yr[0]) * PANEL_H
    for v in ticks:  # recessive grid + y labels
        d.line([LEFT, y_px(v), W - RIGHT, y_px(v)], fill=GRID, width=1)
        d.text((LEFT - 10, y_px(v)), f"{v:g}", font=small, fill=INK2, anchor="rm")
    d.text((LEFT, y0 - 14), title, font=font, fill=INK, anchor="ls")
    if ref is not None:
        val, label = ref
        yy = y_px(val)
        for x in range(LEFT, W - RIGHT, 14):
            d.line([x, yy, min(x + 7, W - RIGHT), yy], fill=INK2, width=2)
        d.text((W - RIGHT, yy - 6), label, font=small, fill=INK2, anchor="rs")
    pts = [(x_px(x), y_px(y)) for x, y in zip(xs, ys)]
    d.line(pts, fill=SERIES, width=2, joint="curve")


def drift_chart(trace: list[list[float]], clearance_mm: float, path: Path) -> Path:
    """trace rows: [tip depth below B top mm, hole error mm, axial N, lateral N]."""
    depth = [t[0] for t in trace]
    err, axial = [t[1] for t in trace], [t[2] for t in trace]
    h = TOP + 2 * PANEL_H + 150
    img = Image.new("RGB", (W, h), SURFACE)
    d = ImageDraw.Draw(img)
    font, small = _font(20), _font(15)
    d.text((LEFT, 26), "ドリフトピン打ち込み: ピン深さに対する孔ずれと押込み力", font=_font(22), fill=INK, anchor="ls")
    xr = (min(depth), max(depth))
    emax = max(max(err), clearance_mm) * 1.15
    _panel(d, TOP + 20, depth, err, xr, (0, emax), "孔ずれ (mm)", font, small,
           ref=(clearance_mm, f"ボルト孔クリアランス {clearance_mm} mm"))
    fmax = max(10.0, max(axial) * 1.1)
    _panel(d, TOP + PANEL_H + 90, depth, axial, xr, (min(0.0, min(axial)), fmax), "押込み力（自重を除く正味, N）", font, small)
    base = TOP + 2 * PANEL_H + 90
    for v in nice_ticks(*xr, n=6):
        if xr[0] <= v <= xr[1]:
            x = LEFT + (v - xr[0]) / (xr[1] - xr[0]) * (W - LEFT - RIGHT)
            d.text((x, base + 12), f"{v:g}", font=small, fill=INK2, anchor="mt")
    d.text(((LEFT + W - RIGHT) / 2, base + 42), "ピン先端の深さ（部材B上面から, mm）　0〜75 = 部材B内, 75〜 = 部材A内",
           font=small, fill=INK2, anchor="mt")
    img.save(path)
    return path
