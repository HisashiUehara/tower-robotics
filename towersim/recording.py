"""Offscreen recording: frames with a HUD (step name + evidence label) -> MP4/GIF."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import mujoco
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from towersim.verification import EVIDENCE_JA, Evidence

EVIDENCE_COLOR = {Evidence.PHYSICS: (40, 170, 70), Evidence.SIMPLIFIED: (225, 150, 20), Evidence.VISUAL: (150, 150, 160)}
FONT_CANDIDATES = [
    "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
]


def _font(size: int):
    for f in FONT_CANDIDATES:
        if Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


class Recorder:
    """World observer: renders `fps` frames per simulated second."""

    def __init__(self, world, out_dir: Path, fps: int = 15, size=(960, 540), camera: str = "cell",
                 inset: str | None = "joint_detail"):
        self.w, self.out, self.fps = world, Path(out_dir), fps
        self.size, self.camera, self.inset = size, camera, inset
        self.renderer = mujoco.Renderer(world.model, size[1], size[0])
        self.small = mujoco.Renderer(world.model, size[1] // 3, size[0] // 3) if inset else None
        self.frames: list[np.ndarray] = []
        self.next_t = 0.0
        self.label = ("", "", Evidence.VISUAL)
        self.f_big, self.f_small = _font(26), _font(18)

    def on_step(self, step_id: str, name: str, evidence: Evidence) -> None:
        self.label = (step_id, name, evidence)

    def __call__(self, world) -> None:
        if world.time + 1e-9 < self.next_t:
            return
        self.next_t += 1.0 / self.fps
        self.frames.append(self.render_frame())

    def render_frame(self, camera: str | None = None) -> np.ndarray:
        self.renderer.update_scene(self.w.data, camera=camera or self.camera)
        self.renderer.scene.flags[mujoco.mjtRndFlag.mjRND_FOG] = 1
        img = Image.fromarray(self.renderer.render())
        if self.small is not None and camera is None:
            self.small.update_scene(self.w.data, camera=self.inset)
            pip = Image.fromarray(self.small.render())
            img.paste(pip, (img.width - pip.width - 12, img.height - pip.height - 12))
            ImageDraw.Draw(img).rectangle(
                [img.width - pip.width - 13, img.height - pip.height - 13, img.width - 11, img.height - 11],
                outline=(255, 255, 255), width=2)
        self._hud(img)
        return np.asarray(img)

    def _hud(self, img: Image.Image) -> None:
        sid, name, ev = self.label
        d = ImageDraw.Draw(img, "RGBA")
        d.rectangle([0, 0, img.width, 50], fill=(0, 0, 0, 150))
        d.text((14, 10), f"{sid}  {name}", font=self.f_big, fill=(255, 255, 255))
        tag = f"{EVIDENCE_JA[ev]}  {ev.value}"
        tw = d.textlength(tag, font=self.f_small)
        d.rounded_rectangle([img.width - tw - 34, 10, img.width - 12, 40], 8, fill=EVIDENCE_COLOR[ev] + (235,))
        d.text((img.width - tw - 23, 14), tag, font=self.f_small, fill=(255, 255, 255))
        d.text((14, img.height - 30), f"t = {self.w.time:6.2f} s (sim)", font=self.f_small, fill=(255, 255, 255))

    def snapshot(self, name: str, camera: str) -> Path:
        path = self.out / f"{name}.png"
        Image.fromarray(self.render_frame(camera)).save(path)
        return path

    def save_video(self) -> Path | None:
        if not self.frames:
            return None
        if shutil.which("ffmpeg"):
            path = self.out / "assembly.mp4"
            h, w = self.frames[0].shape[:2]
            cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}",
                   "-r", str(self.fps), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", str(path)]
            subprocess.run(cmd, input=np.stack(self.frames).tobytes(), check=True)
            return path
        path = self.out / "assembly.gif"
        imgs = [Image.fromarray(f).resize((self.size[0] // 2, self.size[1] // 2)) for f in self.frames[::2]]
        imgs[0].save(path, save_all=True, append_images=imgs[1:], duration=int(2000 / self.fps), loop=0)
        return path
