"""Synthesised sound effects (no audio files). Silent if no audio device."""

from __future__ import annotations

import numpy as np

RATE = 44100


def _env(n: int, attack: float = 0.005, release: float = 0.2) -> np.ndarray:
    t = np.arange(n) / RATE
    a = np.clip(t / attack, 0, 1)
    r = np.clip((n / RATE - t) / release, 0, 1)
    return a * r


def _noise(n: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).uniform(-1, 1, n)


def _lowpass(x: np.ndarray, k: float) -> np.ndarray:
    y, acc = np.empty_like(x), 0.0
    for i, v in enumerate(x):
        acc += k * (v - acc)
        y[i] = acc
    return y


def clunk() -> np.ndarray:  # gripper closing on steel
    n = int(0.25 * RATE)
    t = np.arange(n) / RATE
    tone = np.sin(2 * np.pi * 180 * t) * np.exp(-t * 30) + 0.5 * np.sin(2 * np.pi * 520 * t) * np.exp(-t * 45)
    return 0.7 * tone + 0.25 * _lowpass(_noise(n, 1), 0.3) * np.exp(-t * 60)


def clang() -> np.ndarray:  # drift-pin strike: inharmonic steel ring
    n = int(0.9 * RATE)
    t = np.arange(n) / RATE
    partials = [(820, 1.0, 6), (1310, 0.6, 8), (2270, 0.4, 11), (3190, 0.25, 14)]
    ring = sum(a * np.sin(2 * np.pi * f * t) * np.exp(-t * d) for f, a, d in partials)
    return 0.45 * ring + 0.4 * _noise(n, 2) * np.exp(-t * 90)


def wrench() -> np.ndarray:  # impact wrench run-down
    n = int(0.8 * RATE)
    t = np.arange(n) / RATE
    hits = (np.sin(2 * np.pi * 28 * t) > 0.6).astype(float)
    body = _lowpass(_noise(n, 3), 0.25) * hits + 0.3 * np.sin(2 * np.pi * 140 * t)
    return 0.6 * body * _env(n, 0.01, 0.1)


def chime() -> np.ndarray:  # job done
    n = int(1.2 * RATE)
    t = np.arange(n) / RATE
    out = np.zeros(n)
    for i, f in enumerate((660, 880, 1320)):
        k = int(i * 0.12 * RATE)
        tt = t[: n - k]
        out[k:] += np.sin(2 * np.pi * f * tt) * np.exp(-tt * 3.5) * 0.35
    return out


def buzz() -> np.ndarray:  # refused / misfit
    n = int(0.35 * RATE)
    t = np.arange(n) / RATE
    return 0.35 * np.sign(np.sin(2 * np.pi * 110 * t)) * _env(n, 0.005, 0.05)


def alarm() -> np.ndarray:  # accident
    n = int(1.4 * RATE)
    t = np.arange(n) / RATE
    f = 700 + 250 * (np.sin(2 * np.pi * 2.5 * t) > 0)
    return 0.4 * np.sin(2 * np.pi * np.cumsum(f) / RATE) * _env(n, 0.01, 0.2)


def coin() -> np.ndarray:  # settlement tick
    n = int(0.12 * RATE)
    t = np.arange(n) / RATE
    return 0.3 * np.sin(2 * np.pi * 1760 * t) * np.exp(-t * 30)


def hum() -> np.ndarray:  # servo drive whine, looped; volume follows joint speed
    n = RATE
    t = np.arange(n) / RATE
    return 0.25 * (np.sin(2 * np.pi * 220 * t) + 0.4 * np.sin(2 * np.pi * 440 * t) + 0.2 * _lowpass(_noise(n, 4), 0.05))


def rumble() -> np.ndarray:  # crane diesel, looped
    n = RATE
    t = np.arange(n) / RATE
    return 0.35 * (np.sin(2 * np.pi * 42 * t) * (0.6 + 0.4 * np.sin(2 * np.pi * 7 * t)) + 0.3 * _lowpass(_noise(n, 5), 0.02))


SOUNDS = {"clunk": clunk, "clang": clang, "wrench": wrench, "chime": chime, "buzz": buzz,
          "alarm": alarm, "coin": coin, "hum": hum, "rumble": rumble}


class Sfx:
    def __init__(self):
        self.ok, self.snd, self.loops = False, {}, {}
        try:
            import pygame

            pygame.mixer.init(RATE, -16, 2, 512)
            for k, fn in SOUNDS.items():
                x = np.clip(fn(), -1, 1)
                arr = (np.column_stack([x, x]) * 32000).astype(np.int16)
                self.snd[k] = pygame.sndarray.make_sound(arr)
            self.ok = True
        except Exception:  # no audio device: play silently
            self.ok = False

    def play(self, name: str, volume: float = 1.0) -> None:
        if self.ok and name in self.snd:
            self.snd[name].set_volume(volume)
            self.snd[name].play()

    def loop(self, name: str, volume: float) -> None:
        """Keep a looped sound running at `volume` (0 stops it)."""
        if not self.ok:
            return
        ch = self.loops.get(name)
        if volume <= 0.01:
            if ch:
                ch.stop()
                self.loops.pop(name)
            return
        if ch is None or not ch.get_busy():
            ch = self.snd[name].play(loops=-1)
            self.loops[name] = ch
        if ch:
            ch.set_volume(min(1.0, volume))

    def stop_all(self) -> None:
        if self.ok:
            import pygame

            pygame.mixer.stop()
            self.loops.clear()
