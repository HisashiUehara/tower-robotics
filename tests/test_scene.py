import mujoco
import numpy as np

from towersim.config import CellConfig
from towersim.scene.builder import ASSETS, member_b_target
from towersim.scene.loader import load_model
from towersim.scene.tower import build_design, to_shapescript


def test_scene_compiles_with_and_without_site():
    for site in (True, False):
        m = load_model(with_site=site)
        assert m.nu == 16  # arm: 6 position + 6 velocity servos + gripper; pin unit: x, y, z
        assert m.body("member_B").mass[0] == CellConfig().member_b.mass


def test_design_ghost_mesh_is_loaded_from_shapescript_export():
    assert (ASSETS / "meshes" / "tower_design.stl").exists()
    m = load_model(with_site=True)
    assert m.geom("tower_ghost").type == mujoco.mjtGeom.mjGEOM_MESH


def test_drawing_target_puts_holes_on_holes():
    """At the nominal (drawing) pose, B's bolt holes coincide with A's."""
    m = load_model(with_site=False)
    d = mujoco.MjData(m)
    adr = m.joint("member_B_free").qposadr[0]
    d.qpos[adr:adr + 3] = member_b_target(CellConfig())
    d.qpos[adr + 3:adr + 7] = [1, 0, 0, 0]
    mujoco.mj_forward(m, d)
    for i in range(2):
        assert np.allclose(d.site(f"hole_A{i}").xpos, d.site(f"hole_B{i}").xpos, atol=1e-9)


def test_shapescript_generation_matches_design():
    d = build_design()
    src = to_shapescript(d)
    assert src.count("hull {") == len(d.members)


def test_erection_sets_the_block_on_the_tower():
    """The crane cut-scene (visual only) ends with the next level exactly on the stub."""
    import mujoco

    from towersim.scene import builder, erection

    model = mujoco.MjModel.from_xml_string(builder.build_mjcf())
    data = mujoco.MjData(model)
    er = erection.Erection(model, builder.TOWER_BUILT_LEVELS, erection.CRANE_POS, erection.TOWER_POS)
    path = [er(model, data, t) for t in np.linspace(0, er.DURATION, 60)]
    assert np.allclose(path[-1], er.place, atol=1e-6)
    assert max(p[2] for p in path) > er.z0 + 3  # lifted clear of the stub before setting down
    for name in ("rack", "jig_1", "jig_2", "support_stand"):  # collision shapes are not drawn
        assert model.geom(name).group[0] == 3
