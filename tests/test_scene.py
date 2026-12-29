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


def _on_segment(p, a, b, tol=1e-6):
    p, a, b = (np.asarray(v, dtype=float) for v in (p, a, b))
    t = np.dot(p - a, b - a) / np.dot(b - a, b - a)
    return 0.0 <= t <= 1.0 and np.linalg.norm(a + t * (b - a) - p) < tol


def test_tower_has_six_crossarms_three_per_side():
    d = build_design()
    tips = {(m.p2[0], m.p2[2]) for m in d.members if m.kind == "arm" and abs(m.p2[0]) > d.waist_width}
    assert len(tips) == 6
    assert sorted(z for x, z in tips if x > 0) == sorted(z for x, z in tips if x < 0) == list(d.arm_levels)
    assert len(d.members) == 128 + 6 * 18  # each arm: 3 panel points x (2 verticals + strut), 3 panels x 3 diagonals


def test_crossarm_web_joins_the_hanger_to_the_chords():
    """Arm web members end on the arm's hanger or chords; the verticals stand straight up."""
    d = build_design()
    arms = [m for m in d.members if m.kind == "arm"]
    web = [m for m in d.members if m.kind == "arm_web"]
    assert len(web) == 6 * 18
    for m in web:
        for p in (m.p1, m.p2):
            assert any(_on_segment(p, a.p1, a.p2) for a in arms), p
    verticals = [m for m in web if abs(m.p1[0] - m.p2[0]) < 1e-9 and m.p1[2] != m.p2[2]]
    assert len(verticals) == 6 * 6


def test_crossarm_roots_sit_on_the_top_section_legs():
    """Each arm's chord roots lie on a leg, its post root on the face between two legs."""
    d = build_design()
    legs = [m for m in d.members if m.kind == "leg" and m.level == d.panels]
    faces = [(legs[k], legs[(k + 1) % 4]) for k in range(4)]
    for m in (m for m in d.members if m.kind == "arm"):
        root = m.p1
        if abs(root[1]) > 1e-9:  # chord: starts at a leg
            assert any(_on_segment(root, leg.p1, leg.p2) for leg in legs), root
        elif abs(abs(m.p2[0]) - abs(root[0])) < 0.5:  # post: on the face plane at y=0
            mid = [((a.p1[0] + b.p1[0]) / 2, 0.0, a.p1[2]) for a, b in faces]
            top = [((a.p2[0] + b.p2[0]) / 2, 0.0, a.p2[2]) for a, b in faces]
            assert any(_on_segment(root, lo, hi) for lo, hi in zip(mid, top)), root


def test_tower_numbers_come_from_the_stage_json():
    from towersim.scene.tower import load_spec

    spec = load_spec()
    spec["dimensions"]["panels"] = 4
    spec["dimensions"]["arm_levels"] = [32.0]
    d = build_design(spec)
    assert d.panels == 4 and len([m for m in d.members if m.kind == "arm"]) == 8
    assert load_spec()["dimensions"]["panels"] == 6  # the file itself is untouched
