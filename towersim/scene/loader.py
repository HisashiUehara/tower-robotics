"""Compile the scene and finish model setup that MJCF cannot express."""

from __future__ import annotations

import mujoco

from towersim.config import CellConfig
from towersim.scene import terrain
from towersim.scene.builder import build_mjcf


def load_model(cfg: CellConfig | None = None, with_site: bool = True, with_ghost: bool = True) -> mujoco.MjModel:
    model = mujoco.MjModel.from_xml_string(build_mjcf(cfg, with_ghost=with_ghost, with_site=with_site))
    terrain.apply(model)
    return model
