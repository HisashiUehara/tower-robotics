"""Scripted players for the site slice: they drive the real game loop (tests, timing runs).

`careful` plays like an attentive first-timer; `sloppy` rushes and ignores the rules.
They only see what the screen shows (mode, gauges, numbers), with a human-like delay.
"""

from __future__ import annotations

import numpy as np
import pygame

from towersim.site import model as M

FPS = 30


class Bot:
    def __init__(self, style: str = "careful", seed: int = 0, react_s: float = 0.35):
        self.style = style
        self.rng = np.random.default_rng(seed)
        self.react = int(react_s * FPS)
        self.cool = 0
        self.seen = None
        self.wait = 0
        self.order = [pygame.K_1, pygame.K_2, pygame.K_3] if style == "careful" else [pygame.K_3, pygame.K_1, pygame.K_2]

    def _press(self, k: int, delay: int | None = None) -> list[int]:
        self.cool = self.react if delay is None else delay
        return [k]

    def __call__(self, g) -> list[int]:
        if self.cool > 0:
            self.cool -= 1
            return []
        key = (g.mode, id(g.mg))
        if key != self.seen:  # a new screen: take a moment to read it
            self.seen, self.wait = key, self.react * (3 if g.mode in ("tutorial", "order", "check", "found_check") else 1)
        if self.wait > 0:
            self.wait -= 1
            if not self._wind(g):
                return []
        w = self._wind(g)
        if w:
            return w
        fn = getattr(self, f"_{g.mode}", None)
        return fn(g) if fn else []

    def _wind(self, g) -> list[int]:
        site = g.site
        if self.style != "careful" or not site.working:
            return []
        v = site.wind.speed(site.time)
        if v >= M.STOP_WIND and not site.stopped:
            return self._press(pygame.K_s)
        if site.stopped and g.calm_since is not None and site.time - g.calm_since > 2.5:
            return self._press(pygame.K_s)
        return []

    def _tutorial(self, g):
        return self._press(pygame.K_RETURN, self.react * 4)

    def _found(self, g):
        e = g.mg["shown"]
        tol = 0.7 if self.style == "careful" else 6.0
        if abs(e[0]) > tol:
            return self._press(pygame.K_LEFT if e[0] > 0 else pygame.K_RIGHT, 2)
        if abs(e[1]) > tol:
            return self._press(pygame.K_DOWN if e[1] > 0 else pygame.K_UP, 2)
        return self._press(pygame.K_RETURN)

    def _found_check(self, g):
        return self._press(pygame.K_RETURN)

    def _order(self, g):
        n = len(g.mg["order"])
        return self._press(self.order[n]) if n < 3 else []

    def _check(self, g):
        if self.style == "careful" and g.mg["hooked"] != g.mg["part"].id:
            return self._press(pygame.K_x)
        return self._press(pygame.K_RETURN)

    def _swing(self, g):
        A, th = g.mg["A"], g.mg["theta"]
        if self.style == "careful":
            return self._press(pygame.K_RETURN, 12) if abs(th) >= 0.8 * A else []
        return self._press(pygame.K_RETURN, 14) if self.rng.random() < 0.08 else []

    def _aim(self, g):
        d = float(np.hypot(*g.mg["off"]))
        lim = 2.5 if self.style == "careful" else 9.0
        return self._press(pygame.K_RETURN, 10) if d < lim else []

    def _torque(self, g):
        v = g.mg["val"]
        if self.style == "careful":
            return self._press(pygame.K_RETURN, 10) if abs(v - 1.0) < 0.05 else []
        return self._press(pygame.K_RETURN, 10) if v > 0.75 and self.rng.random() < 0.3 else []

    def _marks(self, g):
        if self.style != "careful":
            return self._press(pygame.K_SPACE)
        mg = g.mg
        todo = [(c, r) for c, col in enumerate(mg["cols"]) for r, b in enumerate(col) if not b.marked]
        if not todo:
            return self._press(pygame.K_SPACE)
        c, r = todo[0]
        if mg["c"] != c:
            return self._press(pygame.K_RIGHT if c > mg["c"] else pygame.K_LEFT, 4)
        if mg["r"] != r:
            return self._press(pygame.K_DOWN if r > mg["r"] else pygame.K_UP, 4)
        return self._press(pygame.K_RETURN)

    def _inspect(self, g):
        return self._press(pygame.K_RETURN) if g.mg["shown"] >= len(g.mg["rows"]) else []

    def _result(self, g):
        return self._press(pygame.K_RETURN, self.react * 3)
