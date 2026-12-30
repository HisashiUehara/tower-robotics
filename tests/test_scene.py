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
    # 12 panels (10 + the 2 peak panels) x (4 legs + 4 horizontals + 8 braces + 4 midpanel), 6 arms x (4 + 18 web),
    # 2 地線腕金 x (2 chords + 2 struts + 2 diagonals)
    assert len(d.members) == 12 * 20 + 6 * 22 + 2 * 6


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
    by_panel = [legs[i:i + 4] for i in range(0, len(legs), 4)]
    faces = [(p[k], p[(k + 1) % 4]) for p in by_panel for k in range(4)]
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


# ---------------------------------------------------------------- every panel, every face
FACE_SIGNS = [(1, 1), (-1, 1), (-1, -1), (1, -1)]  # corner k; face k lies between corners k and k+1


def panel_audit(segs, tol=0.05):
    """Count members per panel and face from the geometry alone (no member kinds): the same rules as
    web/tower-audit.mjs. Returns {(panel, face): {"legs", "horizontals", "braces", "midpanels"}}."""
    segs = [(np.asarray(a, float), np.asarray(b, float)) for a, b in segs]

    def corner(p):
        if abs(abs(p[0]) - abs(p[1])) > tol or abs(p[0]) < 0.3:
            return None
        return FACE_SIGNS.index((int(np.sign(p[0])), int(np.sign(p[1]))))

    is_leg = lambda a, b: corner(a) is not None and corner(a) == corner(b) and abs(a[2] - b[2]) > tol
    legs = [(a, b) for a, b in segs if is_leg(a, b)]
    bands = sorted({(round(min(a[2], b[2]), 2), round(max(a[2], b[2]), 2)) for a, b in legs})
    pos = sorted([(a, b) if a[2] < b[2] else (b, a) for a, b in legs if corner(a) == 0], key=lambda s: s[0][2])

    def half(z):
        a, b = next(((a, b) for a, b in pos if a[2] - 1e-6 <= z <= b[2] + 1e-6), pos[0] if z < pos[0][0][2] else pos[-1])
        return a[0] + (b[0] - a[0]) * (z - a[2]) / (b[2] - a[2])

    def faces(p):
        h = half(p[2])
        if abs(p[0]) > h + tol or abs(p[1]) > h + tol:
            return []
        return [f for f, on in enumerate((abs(p[1] - h) < tol, abs(p[0] + h) < tol, abs(p[1] + h) < tol, abs(p[0] - h) < tol)) if on]

    def face_mid(p):
        f = faces(p)
        return len(f) == 1 and abs(p[0] if f[0] % 2 == 0 else p[1]) < tol

    out = {(i, f): {"legs": 0, "horizontals": 0, "braces": 0, "midpanels": 0} for i in range(len(bands)) for f in range(4)}
    top = lambda z: next((i for i, (lo, hi) in enumerate(bands) if abs(hi - z) < tol), None)
    for a, b in segs:
        z0, z1 = sorted((a[2], b[2]))
        fa, fb = faces(a), faces(b)
        shared = [f for f in fa if f in fb]
        if is_leg(a, b):
            i = next(i for i, (lo, hi) in enumerate(bands) if abs(lo - z0) < tol and abs(hi - z1) < tol)
            k = corner(a)
            for f in (k, (k + 3) % 4):
                out[i, f]["legs"] += 1
        elif len(fa) == 2 and len(fb) == 2 and len(shared) == 1:
            if abs(z1 - z0) < tol:
                i = top(z1)
                if i is not None:
                    out[i, shared[0]]["horizontals"] += 1
            else:
                i = next((i for i, (lo, hi) in enumerate(bands) if lo < (z0 + z1) / 2 < hi and abs(hi - z1) < tol), None)
                if i is not None:
                    out[i, shared[0]]["braces"] += 1
        elif abs(z1 - z0) < tol and face_mid(a) and face_mid(b) and fa[0] != fb[0]:
            i = top(z1)
            if i is not None:
                for f in (fa[0], fb[0]):
                    out[i, f]["midpanels"] += 1
    return bands, out


def test_every_panel_face_has_horizontals_braces_and_midpanel_members():
    """Leg to peak: no panel face may be left with only its legs (the top section once was)."""
    d = build_design()
    bands, audit = panel_audit([(m.p1, m.p2) for m in d.members])
    assert bands[0][0] == 0 and bands[-1][1] == d.peak_height
    assert len(bands) == d.panels + len(d.top_panel_heights) + len(d.peak_panel_heights)
    lacking = [(i, f, key) for (i, f), n in audit.items() for key, v in n.items() if v < 1]
    assert lacking == []


def test_panel_audit_catches_a_missing_brace():
    d = build_design()
    top = d.top_panel_heights[-1]
    segs = [(m.p1, m.p2) for m in d.members if not (m.kind == "brace" and max(m.p1[2], m.p2[2]) == top)]
    _, audit = panel_audit(segs)
    assert {f for (i, f), n in audit.items() if n["braces"] == 0} == {0, 1, 2, 3}


def test_peak_and_ground_wire_arms_are_framed():
    """頂部 (地線支持部) is braced like the body, and each 地線腕金 has struts and diagonals, not just chords."""
    d = build_design()
    gw = [m for m in d.members if m.kind == "gw_arm"]
    for sx in (1, -1):
        mine = [m for m in gw if np.sign(m.p1[0] + m.p2[0]) == sx]
        far = max(abs(p[0]) for m in mine for p in (m.p1, m.p2))
        chords = [m for m in mine if max(abs(m.p1[0]), abs(m.p2[0])) == far]
        struts = [m for m in mine if m not in chords and abs(m.p1[0] - m.p2[0]) < 1e-9]
        diagonals = [m for m in mine if m not in chords and m not in struts]
        assert len(chords) == 2 and len(struts) >= 1 and len(diagonals) >= 1
        assert all(m.p1[2] == m.p2[2] == d.peak_height for m in mine)
    # nothing ends at a single apex point any more
    assert not any(np.hypot(*p[:2]) < 1e-6 for m in d.members for p in (m.p1, m.p2))


# ---------------------------------------------------------------- 昇降設備（決定54）
def test_step_bolts_are_staggered_every_40cm_up_each_climbing_leg():
    """ステップボルト: 主柱材の上下方向に千鳥・縦2列 (JP4104249B2)、40cm 間隔で片面ずつ交互 (JP2008253091A)。"""
    from towersim.scene.tower import leg_corner, step_bolts

    d = build_design()
    c, bolts = d.climbing, step_bolts(d)
    assert sorted({b["leg"] for b in bolts}) == sorted(c["step_bolt_legs"]) and len(c["step_bolt_legs"]) == 2
    for k in c["step_bolt_legs"]:
        mine = sorted((b for b in bolts if b["leg"] == k), key=lambda b: b["z"])
        gaps = np.diff([b["z"] for b in mine])
        assert np.allclose(gaps, 0.4)  # every 40 cm
        assert all(a["flange"] != b["flange"] for a, b in zip(mine, mine[1:]))  # the two flanges in turn
        assert mine[0]["z"] <= 0.5 and mine[-1]["z"] >= d.peak_height - 0.5  # from the foot to the peak
        for b in mine:  # each sits on its leg and sticks out of the tower
            corner = np.array(leg_corner(d, k, b["z"]))
            assert np.linalg.norm(np.array(b["p1"]) - corner) < 0.08
            assert np.hypot(*b["p2"][:2]) > np.hypot(*b["p1"][:2])
    # the climbing legs are diagonal, one on each circuit's side (x > 0 and x < 0)
    signs = [np.sign(leg_corner(d, k, 1)[0]) for k in c["step_bolt_legs"]]
    assert sorted(signs) == [-1, 1]


def test_anti_climb_device_closes_every_leg_3_to_5m_above_ground():
    """昇塔防止装置: 地上3〜5m (JP2539514Y2)、4本の脚を囲い外が高い。昇る脚の脇だけが開く扉。"""
    from towersim.scene.tower import anti_climb, step_bolts

    d = build_design()
    a = anti_climb(d)
    assert 3.0 <= a["z"] < a["top"] <= 5.0
    assert len(a["inner"]) == len(a["outer"]) == 4
    assert all(np.hypot(*o[:2]) > np.hypot(*i[:2]) and o[2] > i[2] for i, o in zip(a["inner"], a["outer"]))
    assert sorted({g["leg"] for g in a["gates"]}) == sorted(d.climbing["step_bolt_legs"]) and len(a["gates"]) == 4
    # some bolts run right through the device's height: without opening it there is no way past
    assert any(a["z"] <= b["z"] <= a["top"] for b in step_bolts(d))
