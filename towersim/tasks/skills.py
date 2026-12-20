"""Work skills: one function per construction operation.

Skills see only the hardware-agnostic interfaces (towersim.control.interface)
plus the cell configuration, so the same code can drive a real arm later.
Each skill returns a SkillOutcome; the supervisor adds timing and retries.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from towersim.config import CellConfig
from towersim.control.interface import Fastener, ForceSensing, Perception, Pose, RobotArm
from towersim.scene.holes import grip_point, grip_width
from towersim.scene.robot_arm import GRIP_CLOSE
from towersim.verification import Evidence

TOOL_DOWN = np.column_stack([[-1.0, 0, 0], [0, 1.0, 0], [0, 0, -1.0]])  # tool z down, fingers close along world y
MM = 1000.0
SAMPLES = 8  # measurements averaged per reading (vision would average frames)


@dataclass
class Cell:
    cfg: CellConfig
    arm: RobotArm
    eyes: Perception
    force: ForceSensing
    fastener: Fastener
    test_rig: object | None = None  # sim-only: applies test loads, reads joint forces
    pin: object | None = None  # PinDriver: the drift-pin fastening unit
    grasp_offset: Pose | None = None  # member pose expressed in the TCP frame
    memo: dict = field(default_factory=dict)


@dataclass
class SkillOutcome:
    success: bool
    evidence: Evidence
    metrics: dict = field(default_factory=dict)
    assumptions: list[str] = field(default_factory=list)


def _rz(theta: float) -> np.ndarray:
    c, s = np.cos(theta), np.sin(theta)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.0]])


def measure_grasp_offset(cell: Cell, member: str) -> Pose:
    tcp, mem = cell.arm.tcp_pose(), cell.eyes.body_pose(member)
    return Pose(tcp.rot.T @ (mem.pos - tcp.pos), tcp.rot.T @ mem.rot)


def tcp_for_member(cell: Cell, member_pose: Pose) -> Pose:
    off = cell.grasp_offset
    rot = member_pose.rot @ off.rot.T
    return Pose(member_pose.pos - rot @ off.pos, rot)


def point(cell: Cell, name: str) -> np.ndarray:
    return np.mean([cell.eyes.point(name) for _ in range(SAMPLES)], axis=0)


def body_pos(cell: Cell, name: str) -> np.ndarray:
    return np.mean([cell.eyes.body_pose(name).pos for _ in range(SAMPLES)], axis=0)


def hole_error(cell: Cell) -> tuple[np.ndarray, float, np.ndarray]:
    """(xy offset A-B at hole midpoint, yaw error rad, per-hole xy errors)."""
    a = np.array([point(cell, f"hole_A{i}") for i in range(2)])
    b = np.array([point(cell, f"hole_B{i}") for i in range(2)])
    va, vb = a[1] - a[0], b[1] - b[0]
    yaw = np.arctan2(va[1], va[0]) - np.arctan2(vb[1], vb[0])
    return (a - b).mean(axis=0)[:2], float(yaw), np.linalg.norm((a - b)[:, :2], axis=1)


# ---------------------------------------------------------------- skills


def deliver_material(cell: Cell, member: str) -> SkillOutcome:
    pose = cell.eyes.body_pose(member)
    cell.memo["start_pose"] = pose
    return SkillOutcome(
        True,
        Evidence.VISUAL,
        {"member": member, "found_at_m": np.round(pose.pos, 3).tolist()},
        ["AGVの搬入は経路アニメーション（mocap）。部材は最初からラック上に置かれている",
         "部材の識別はシミュレーションの真値（実機では刻印/QRの読取りが必要）"],
    )


def grasp(cell: Cell, member: str, approach: float = 0.25, along: float = 0.0) -> SkillOutcome:
    """Pinch the angle's standing leg, `along` metres from the middle of the member."""
    arm, spec = cell.arm, cell.cfg.member_b
    body = cell.eyes.body_pose(member)
    pos = body.pos + body.rot @ (grip_point(spec) + [along, 0.0, 0.0])
    arm.set_gripper(0.07, 0.3)
    ok = arm.move_tcp(Pose(pos + [0, 0, approach], TOOL_DOWN), 2.0)
    ok &= arm.move_tcp(Pose(pos, TOOL_DOWN), 1.5)
    arm.set_gripper(GRIP_CLOSE, 0.8)  # force-limited squeeze
    opening = arm.gripper_opening()
    pad_force = cell.force.contact_force("finger_l", member) + cell.force.contact_force("finger_r", member)
    closed_on_part = abs(opening - grip_width(spec) / 2) < 0.003
    cell.grasp_offset = measure_grasp_offset(cell, member)
    return SkillOutcome(
        bool(ok and closed_on_part and pad_force > 100),
        Evidence.PHYSICS,
        {"finger_opening_mm": round(opening * MM, 2), "pad_normal_force_N": round(pad_force, 1),
         "grip_width_mm": grip_width(spec) * MM},
        ["把持力はアクチュエータ上限（片側400N）で制限された摩擦把持。拘束（weld）は使っていない"],
    )


def arc_waypoints(start: np.ndarray, goal: np.ndarray, base=(0.0, 0.0), n: int = 8) -> list[np.ndarray]:
    """Path around the robot base at interpolated radius (keeps the arm extended)."""
    rel0, rel1 = start[:2] - base, goal[:2] - base
    a0, a1 = np.arctan2(rel0[1], rel0[0]), np.arctan2(rel1[1], rel1[0])
    r0, r1 = np.linalg.norm(rel0), np.linalg.norm(rel1)
    pts = []
    for s in np.linspace(0, 1, n + 1)[1:]:
        a, r = a0 + s * (a1 - a0), r0 + s * (r1 - r0)
        pts.append(np.array([base[0] + r * np.cos(a), base[1] + r * np.sin(a), start[2] + s * (goal[2] - start[2])]))
    return pts


def lift_and_transport(cell: Cell, member: str, target: list[float], hover: float = 0.03,
                       lift: float = 0.30, duration: float = 4.0, slip_limit: float = 0.010) -> SkillOutcome:
    arm = cell.arm
    off0 = cell.grasp_offset
    z0 = cell.eyes.body_pose(member).pos[2]
    tcp = arm.tcp_pose()
    ok = arm.move_tcp(Pose(tcp.pos + [0, 0, lift], TOOL_DOWN), 1.8)
    lifted = cell.eyes.body_pose(member).pos[2] - z0
    goal = np.asarray(target, float)
    path = [tcp_for_member(cell, Pose(p, np.eye(3))) for p in arc_waypoints(tcp.pos + [0, 0, lift], goal + [0, 0, lift])]
    ok &= arm.move_tcp_path(path, duration)
    ok &= arm.move_tcp(tcp_for_member(cell, Pose(goal + [0, 0, hover], np.eye(3))), 2.0)
    off1 = measure_grasp_offset(cell, member)
    slip = np.linalg.norm(off1.pos - off0.pos)
    cell.grasp_offset = off1
    return SkillOutcome(
        bool(ok and lifted > lift * 0.9 and slip < slip_limit),
        Evidence.PHYSICS,
        {"lift_height_mm": round(lifted * MM, 1), "grasp_slip_mm": round(slip * MM, 2),
         "grasp_slip_limit_mm": slip_limit * MM, "transport_time_s": duration, "transport_hover_mm": hover * MM},
        ["鋼材の自重・慣性に対する摩擦把持の保持を物理計算で確認。把持ずれ（数mm）は次工程の孔合わせで補正する前提",
         "アームのリンク同士・アームと鋼材の干渉判定は省略（グリッパ・爪のみ衝突あり）"],
    )


def align(cell: Cell, member: str, base: str, hover: float | None = 0.02, tol: float | None = None,
          max_iter: int = 6, target_offset_mm: tuple[float, float] = (0.0, 0.0)) -> SkillOutcome:
    """Closed-loop hole alignment. hover=None aligns in contact (sliding on the base).

    target_offset_mm aims B's holes off A's on purpose. It is a TEST
    CONDITION standing in for coarse positioning (e.g. a crane), so that the
    drift pin has a real misalignment to correct.
    """
    tol = tol if tol is not None else cell.cfg.bolt.clearance / 3
    off = np.array(target_offset_mm, float) / MM
    history = []
    for _ in range(max_iter):
        residual, dyaw = _aim_residual(cell, off)
        history.append(round(residual * MM, 3))
        if residual < tol and abs(dyaw) < 2e-3 and _tilt(cell, member, base) < 2e-3:
            break
        _correct(cell, member, base, z_gap=hover, offset=off)
    residual, dyaw = _aim_residual(cell, off)
    _, _, per_hole = hole_error(cell)
    return SkillOutcome(
        bool(residual < tol),
        Evidence.PHYSICS,
        {"mode": "in_contact" if hover is None else f"hover_{hover * MM:.0f}mm",
         "aim_residual_history_mm": history, "final_hole_error_mm": round(float(per_hole.max()) * MM, 3),
         "intended_offset_mm": list(target_offset_mm),
         "final_yaw_error_deg": round(float(np.degrees(dyaw)), 4),
         "final_tilt_deg": round(float(np.degrees(_tilt(cell, member, base))), 4), "tolerance_mm": round(tol * MM, 3)},
        ["ボルト孔位置の計測は真値（ノイズ設定可）。実機ではカメラ/レーザによる孔検出が必要",
         "サーボ追従誤差（積載物による垂れ）と把持ずれを、孔位置フィードバックで補正する閉ループ制御"],
    )


def _aim_residual(cell: Cell, off: np.ndarray) -> tuple[float, float]:
    """Max distance of B's holes from where they are aimed (A's holes - offset)."""
    a = np.array([point(cell, f"hole_A{i}") for i in range(2)])[:, :2]
    b = np.array([point(cell, f"hole_B{i}") for i in range(2)])[:, :2]
    _, dyaw, _ = hole_error(cell)
    return float(np.linalg.norm(a - off - b, axis=1).max()), dyaw


def _tilt(cell: Cell, member: str, base: str) -> float:
    ra, rb = cell.eyes.body_pose(base).rot, cell.eyes.body_pose(member).rot
    return float(np.arccos(np.clip((np.trace(ra.T @ rb) - 1) / 2, -1, 1)))


def _correct(cell: Cell, member: str, base: str, z_gap: float | None, offset: np.ndarray | None = None) -> None:
    """Move the member so its holes sit on the base's holes, faces parallel."""
    mem = cell.eyes.body_pose(member)
    holes_a = np.array([point(cell, f"hole_A{i}") for i in range(2)])
    holes_b = np.array([point(cell, f"hole_B{i}") for i in range(2)])
    local_mid = mem.rot.T @ (holes_b.mean(axis=0) - mem.pos)
    rot = cell.eyes.body_pose(base).rot  # lap splice: member B parallel to member A
    want_mid = holes_a.mean(axis=0)
    if offset is not None:
        want_mid[:2] -= offset
    want_mid[2] = want_mid[2] + z_gap if z_gap is not None else holes_b.mean(axis=0)[2]
    target_mem = Pose(want_mid - rot @ local_mid, rot)
    cell.grasp_offset = measure_grasp_offset(cell, member)
    want = tcp_for_member(cell, target_mem)
    # the servo sags under load: shift the command by the observed tracking error
    cmd = cell.arm.commanded_pose() if hasattr(cell.arm, "commanded_pose") else cell.arm.tcp_pose()
    act = cell.arm.tcp_pose()
    sag = cmd.pos - act.pos
    rot_cmd = want.rot @ act.rot.T @ cmd.rot  # actual = cmd·E  ->  command want·E⁻¹
    if z_gap is None:
        sag[2] = 0.0  # in contact: keep pressing as before, slide in-plane only
        want.pos[2] = cmd.pos[2]
    cell.arm.move_tcp(Pose(want.pos + sag, rot_cmd), 0.8)


def seat(cell: Cell, member: str, base: str, step: float = 0.002, force_threshold: float = 40.0,
         max_travel: float = 0.06) -> SkillOutcome:
    arm = cell.arm
    travelled, f = 0.0, 0.0
    while travelled < max_travel:
        cmd = arm.commanded_pose() if hasattr(arm, "commanded_pose") else arm.tcp_pose()
        arm.move_tcp(Pose(cmd.pos - [0, 0, step], cmd.rot), 0.15)
        travelled += step
        f = cell.force.contact_force(member, base)
        if f > force_threshold:
            break
    _, _, per_hole = hole_error(cell)
    gap = np.mean([point(cell, f"hole_B{i}")[2] - point(cell, f"hole_A{i}")[2] for i in range(2)])
    return SkillOutcome(
        bool(f > force_threshold and abs(gap) < 0.002),
        Evidence.PHYSICS,
        {"contact_force_N": round(f, 1), "descent_mm": round(travelled * MM, 1),
         "face_gap_mm": round(float(gap) * MM, 3), "hole_error_after_seat_mm": round(float(per_hole.max()) * MM, 3)},
        ["着座は接触力（法線力）しきい値で判定。力覚センサは接触力の真値で代用"],
    )


def insert_bolts(cell: Cell, member: str, base: str, holes: tuple[int, ...] = (0, 1)) -> SkillOutcome:
    _, _, all_holes = hole_error(cell)
    per_hole = all_holes[list(holes)]
    clearance = cell.cfg.bolt.clearance
    fits = bool(per_hole.max() <= clearance)
    return SkillOutcome(
        fits,
        Evidence.SIMPLIFIED,
        {"holes": list(holes), "hole_offsets_mm": [round(float(e) * MM, 3) for e in per_hole],
         "bolt_clearance_mm": round(clearance * MM, 2),
         "bolt": f"M{int(cell.cfg.bolt.diameter * MM)} / 孔径{cell.cfg.bolt.hole_diameter * MM:.1f}mm"},
        ["ボルト挿入の動作は物理計算していない。孔ずれ ≤ 孔クリアランス の幾何判定のみ",
         "ボルトの表示は視覚再現のみ（衝突なし・質量なし）"],
    )


def tighten(cell: Cell, member: str, base: str) -> SkillOutcome:
    if not cell.fastener.is_fastened():
        cell.fastener.fasten(base, member)
    cell.arm.hold(0.3)
    return SkillOutcome(
        cell.fastener.is_fastened(),
        Evidence.SIMPLIFIED,
        {"joint_model": "weld equality constraint (rigid)"},
        ["締付けは剛結（weld拘束）に置換。軸力・トルク管理・すべり・支圧は未モデル化"],
    )


def release_and_retract(cell: Cell, member: str, retract: float = 0.25) -> SkillOutcome:
    before = body_pos(cell, member)
    if hasattr(cell.arm, "set_compliance"):
        cell.arm.set_compliance(1.0)  # leave any compliant mode before moving away
    cell.arm.set_gripper(0.07, 0.6)
    tcp = cell.arm.tcp_pose()
    ok = cell.arm.move_tcp(Pose(tcp.pos + [0, 0, retract], TOOL_DOWN), 1.5)
    moved = np.linalg.norm(body_pos(cell, member) - before)
    return SkillOutcome(
        bool(ok and moved < 0.001),
        Evidence.PHYSICS,
        {"member_shift_on_release_mm": round(float(moved) * MM, 3)},
        ["解放後の部材は重力・接触・接合拘束のみで支持される"],
    )


def inspect_joint(cell: Cell, member: str, base: str, load_n: float = 2000.0, settle: float = 1.0) -> SkillOutcome:
    cell.arm.hold(settle)
    _, _, per_hole = hole_error(cell)
    rest = body_pos(cell, member)
    metrics = {"hole_error_at_rest_mm": round(float(per_hole.max()) * MM, 3)}
    ok = per_hole.max() <= cell.cfg.bolt.clearance
    if cell.test_rig is not None:
        res = cell.test_rig.apply_test_load(member, np.array([0.0, load_n, -load_n]), duration=1.0)
        shift = np.linalg.norm(body_pos(cell, member) - rest)
        per_bolt = res["per_bolt_shear_N"]
        util = per_bolt / cell.cfg.bolt.allowable_shear_n
        metrics.update({"test_load_N": [0.0, load_n, -load_n], "shift_under_load_mm": round(float(shift) * MM, 3),
                        "joint_force_N": res["joint_force_N"], "joint_moment_Nm": res["joint_moment_Nm"],
                        "per_bolt_shear_N": round(per_bolt, 1), "per_bolt_tension_N": round(res["per_bolt_tension_N"], 1),
                        "bolt_shear_utilisation": round(util, 3)})
        ok &= util < 1.0 and shift < 0.002
    return SkillOutcome(
        bool(ok),
        Evidence.SIMPLIFIED,
        metrics,
        ["静置後の孔ずれ・部材の変位は物理計算の結果",
         "試験荷重は部材先端への外力（xfrc_applied）。接合部の反力は剛結拘束の拘束力から算出",
         "ボルト1本あたりのせん断力 = 拘束力を2本で等分 + 面内モーメント/ピッチ の概算。設計照査ではない"],
    )


def drift_pin(cell: Cell, member: str, base: str, hole: int = 0, depth: float = 0.058, speed: float = 0.02,
              arm_compliance: float = 0.03) -> SkillOutcome:
    """Drive the tapered pin through B's hole into A's: the taper cams B into line.

    The arm keeps its grasp but goes compliant so B can be pushed sideways.
    The pin is aimed at A's hole (measured); B's hole is wherever it is.
    """
    pin, spec = cell.pin, cell.cfg.pin
    # enter the compliant mode with zero holding force: keeping the seating push would
    # keep shoving B sideways while the pin is still on its way down
    cell.arm.set_compliance(arm_compliance, keep_torque=False)
    a_hole = point(cell, f"hole_A{hole}")
    b_top = point(cell, f"hole_B{hole}")[2] + cell.cfg.member_b.thickness  # top of B's bolted (flat) leg
    before = float(hole_error(cell)[2][hole])
    pin.move_xy(a_hole[0], a_hole[1], 1.0)
    pin.drive_to(b_top + 0.02, 0.10)  # fast approach to 20 mm above the member
    trace = []

    def sample(p) -> None:
        err = np.linalg.norm((cell.eyes.point(f"hole_A{hole}") - cell.eyes.point(f"hole_B{hole}"))[:2])
        trace.append([round(float(b_top - p.tip()[2]) * MM, 1), round(float(err) * MM, 3),
                      round(p.axial_force(), 1), round(float(np.linalg.norm(p.lateral_force())), 1)])

    reached = pin.drive_to(a_hole[2] - depth, speed, on_sample=sample)
    after = float(hole_error(cell)[2][hole])
    # geometric limit: the hole is a 12-gon, so the pin can sit in a corner (circumradius)
    r_corner = (cell.cfg.bolt.hole_diameter / 2) / np.cos(np.pi / cell.cfg.hole.sides)
    pin_clear = 2 * (r_corner - spec.radius)
    tip_depth = float(a_hole[2] - pin.tip()[2])
    cell.memo["drift_trace"] = trace
    return SkillOutcome(
        bool(reached and after <= cell.cfg.bolt.clearance),
        Evidence.PHYSICS,
        {"hole": hole, "hole_error_before_mm": round(before * MM, 3), "hole_error_after_mm": round(after * MM, 3),
         "geometric_limit_mm": round(pin_clear * MM, 3), "bolt_clearance_mm": round(cell.cfg.bolt.clearance * MM, 2), "tip_depth_into_A_mm": round(tip_depth * MM, 1),
         "reached_depth": bool(reached), "peak_axial_force_N": max((t[2] for t in trace), default=0.0),
         "peak_lateral_force_N": max((t[3] for t in trace), default=0.0),
         "trace_cols": ["tip_depth_below_B_top_mm", "hole_error_mm", "axial_N", "lateral_N"],
         "trace": trace[:: max(1, len(trace) // 40)]},
        ["ピンのテーパー（凸メッシュ）と孔壁（12角形の箱リング）の接触・摩擦で部材Bが押し動かされる。孔合わせの動きはスクリプトではない",
         f"押込み力は上限{spec.push_force_n:.0f}N の静的な押し込み。ハンマー打撃（衝撃）は未モデル化",
         f"打込み中、アームは把持したまま剛性を{arm_compliance:.0%}に下げた倣いモード"],
    )


def swing_align(cell: Cell, member: str, base: str, pivot: int = 0, hole: int = 1, tol: float | None = None,
                max_iter: int = 6) -> SkillOutcome:
    """With the pin in `pivot`, rotate B about it until `hole` lines up."""
    tol = tol if tol is not None else cell.cfg.bolt.clearance / 3
    cell.arm.set_compliance(1.0)
    history = []
    for _ in range(max_iter):
        err = hole_error(cell)[2][hole]
        history.append(round(float(err) * MM, 3))
        if err < tol:
            break
        pv, ha, hb = point(cell, f"hole_A{pivot}"), point(cell, f"hole_A{hole}"), point(cell, f"hole_B{hole}")
        dyaw = np.arctan2(*(ha - pv)[1::-1]) - np.arctan2(*(hb - pv)[1::-1])
        tcp = cell.arm.commanded_pose()
        rz = _rz(dyaw)
        p = pv + rz @ (tcp.pos - pv)
        cell.arm.move_tcp(Pose(np.array([p[0], p[1], tcp.pos[2]]), rz @ tcp.rot), 0.6)
    err = float(hole_error(cell)[2][hole])
    return SkillOutcome(
        bool(err < tol),
        Evidence.PHYSICS,
        {"pivot_hole": pivot, "hole": hole, "error_history_mm": history, "final_error_mm": round(err * MM, 3)},
        ["ピンを軸に部材Bを旋回させ、2つ目の孔を合わせる。ピンと孔壁の接触は物理計算"],
    )


def extract_pin(cell: Cell, member: str, duration: float = 1.5) -> SkillOutcome:
    before = body_pos(cell, member)
    cell.pin.retract(duration)
    cell.pin.move_xy(*cell.pin.home, 0.5)
    shift = float(np.linalg.norm(body_pos(cell, member) - before))
    return SkillOutcome(
        bool(shift < 0.001),
        Evidence.PHYSICS,
        {"member_shift_on_extraction_mm": round(shift * MM, 3)},
        ["引き抜き時のピンと孔壁の摩擦で部材が動かないことを確認（接合は剛結で代用済み）"],
    )


def lift_member(cell: Cell, member: str, dz: float = 0.01) -> SkillOutcome:
    cmd = cell.arm.commanded_pose() if hasattr(cell.arm, "commanded_pose") else cell.arm.tcp_pose()
    ok = cell.arm.move_tcp(Pose(cmd.pos + [0, 0, dz], cmd.rot), 0.5)
    return SkillOutcome(bool(ok), Evidence.PHYSICS, {"lift_mm": dz * MM})


SKILLS = {
    "lift_member": lift_member,
    "drift_pin": drift_pin,
    "swing_align": swing_align,
    "extract_pin": extract_pin,
    "deliver_material": deliver_material,
    "grasp": grasp,
    "lift_and_transport": lift_and_transport,
    "align": align,
    "seat": seat,
    "insert_bolts": insert_bolts,
    "tighten": tighten,
    "release_and_retract": release_and_retract,
    "inspect_joint": inspect_joint,
}

# evidence level each skill produces (for live overlays before the result exists)
EVIDENCE_OF = {
    "deliver_material": Evidence.VISUAL,
    "insert_bolts": Evidence.SIMPLIFIED,
    "tighten": Evidence.SIMPLIFIED,
    "inspect_joint": Evidence.SIMPLIFIED,
}
