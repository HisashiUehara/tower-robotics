"""Physical parameters of the MVP work cell.

Everything a field engineer might want to change (member size and mass,
bolt hole spacing and clearance, jig heights) lives here or in the plan
JSON, not inside the controller code.
"""

from __future__ import annotations

from dataclasses import dataclass, field

STEEL_DENSITY = 7850.0  # kg/m^3


@dataclass(frozen=True)
class MemberSpec:
    """A straight equal-leg angle (山形鋼), L75x75x12 by default.

    The bolted leg lies flat on the lap face; the other leg stands at +y.
    """

    name: str
    length: float = 1.2
    width: float = 0.075
    height: float = 0.075
    thickness: float = 0.012
    mass: float = 8.1  # a 1.2 m L75x75x12 angle (6.68 kg/m)

    @property
    def half(self) -> tuple[float, float, float]:
        return (self.length / 2, self.width / 2, self.height / 2)


@dataclass(frozen=True)
class BoltSpec:
    """Bolt hole geometry and the capacity used for the joint check.

    Values follow a typical M16 tower bolt: 17.5 mm hole, so 1.5 mm
    diametral clearance. Shear capacity is an allowable value per shear
    plane, to be replaced with the project's own design standard.
    """

    diameter: float = 0.016
    hole_diameter: float = 0.0175
    allowable_shear_n: float = 30_000.0

    @property
    def clearance(self) -> float:
        return self.hole_diameter - self.diameter


@dataclass(frozen=True)
class DriftPinSpec:
    """Tapered drift pin (ドリフトピン / シノ) for a 17.5 mm hole.

    tip_radius == radius gives a blunt (untapered) pin — used as a negative
    control to show that the taper, not a script, does the aligning.
    """

    radius: float = 0.0085  # 17.0 mm body: 0.25 mm radial clearance in a 17.5 mm hole
    tip_radius: float = 0.0040  # 8 mm tip: captures up to ~4.7 mm misalignment
    taper_length: float = 0.050
    shank_length: float = 0.150
    friction: float = 0.3  # oiled steel on steel
    push_force_n: float = 400.0  # axial force limit of the driving unit
    xy_stiffness: float = 2.0e5  # N/m: lateral stiffness of the pin carriage


@dataclass(frozen=True)
class HoleGeometry:
    """How a bolt hole is modelled for collision: a 12-sided ring of boxes."""

    sides: int = 12
    wall: float = 0.004  # radial thickness of the ring boxes
    zone: float = 0.032  # length along the member reserved for each hole


@dataclass(frozen=True)
class CellLayout:
    """Positions in the work cell (world frame, metres)."""

    robot_base: tuple[float, float, float] = (0.0, 0.0, 0.0)
    table_top_z: float = 0.60
    rack_center: tuple[float, float] = (0.30, -1.25)  # member B pick-up
    member_a_center: tuple[float, float] = (-0.10, 1.10)  # fixed member on jig
    lap_length: float = 0.20  # overlap of the lap splice
    bolt_pitch: float = 0.10  # spacing of the two bolts along the member


@dataclass(frozen=True)
class CellConfig:
    member_a: MemberSpec = field(default_factory=lambda: MemberSpec("member_A"))
    member_b: MemberSpec = field(default_factory=lambda: MemberSpec("member_B"))
    bolt: BoltSpec = field(default_factory=BoltSpec)
    pin: DriftPinSpec = field(default_factory=DriftPinSpec)
    hole: HoleGeometry = field(default_factory=HoleGeometry)
    layout: CellLayout = field(default_factory=CellLayout)
    timestep: float = 0.002
    gripper_force_n: float = 400.0  # per finger, actuator force limit
    pad_friction: float = 0.9  # rubberised pad on steel

    def bolt_x_offsets(self) -> tuple[float, float]:
        """Bolt positions along the lap, measured from the lap centre."""
        p = self.layout.bolt_pitch / 2
        return (-p, p)
