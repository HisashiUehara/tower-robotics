"""Regenerate assets/shapescript/tower_design.shape from the parametric design.

After running this, export the STL with MulmoTerminal's ShapeScript tool
(exportShapeScriptStl, unitScale 1 so 1 ShapeScript unit = 1 m) and copy it
to assets/meshes/tower_design.stl. See README §ShapeScript.
"""

from pathlib import Path

from towersim.scene.tower import build_design, to_shapescript

out = Path(__file__).parent / "assets" / "shapescript" / "tower_design.shape"
out.write_text(to_shapescript(build_design()), encoding="utf-8")
print(f"wrote {out}")
