"""Klali weapon family standard: the shared grip module, the Y2K variant switch and its constants.

Imported by every Klali build script (K-09, K-24, K-57, K-86, K-03) from its sibling folder:

    import sys
    from pathlib import Path
    sys.dont_write_bytecode = True                      # no __pycache__ inside the catalog library
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    import klali_family as kf

Units are millimetres unless a name ends in _M. World frame: Blender authoring, muzzle +X, left flank +Y, Z up.
Side-view 2D points are (x, z) mm. The grip frame is (n, s) mm:

    s  down the front strap from the grip datum G0 (the front strap's top, where it leaves the guard or frame)
    n  back from the front-strap line, square to it (n = 0 front strap, n = GRIP_DEPTH backstrap)

    world(n, s) = G0 + s * GRIP_DOWN + n * GRIP_BACK          GRIP_DOWN = (-sin r, -cos r), GRIP_BACK = (-cos r, sin r)

The README in this folder is the family brief: numbers, references, per-gun mapping and rebuild commands.
Only Blender's bundled Python runs this module; mathutils is imported lazily so the pure-number parts also run in a
plain interpreter.
"""
import math
import sys

# ----------------------------------------------------------------------------------------------- grip standard (KG-22)
GRIP_RAKE_DEG = 22.0          # front strap and backstrap, from vertical (square to the bore). Glock 22, SIG P320C 18,
                              # AR-15 A2 / MOE 25, MOE-K2 and BCM Gunfighter Mod 3 about 17; family median 21.5
GRIP_DEPTH = 47.0             # front strap to backstrap, square to the axis (G19 46-50; A2 / HK416 47-53)
GRIP_WIDTH = 30.0             # across the flanks (G19 30.0; MOE / K2 30.5)
GRIP_R_FRONT = 8.0            # section corner radius at the front strap (leaves a 14 mm flat strap face)
GRIP_R_BACK = 6.0             # section corner radius at the backstrap (leaves an 18 mm flat backstrap face)
TRIGGER_REACH = 70.0          # trigger face point F to the web point W0 (GLOCK G19 Gen5 'trigger distance' 70;
                              # ANSUR II M50 index-pad reach 72.4, F50 67.5; family audit target 67-73)
STRAP_TOP_FILLET = 8.0        # side-view fillet where the front strap leaves the guard / frame underside (G0 = its tangent)
WEB_FILLET_MIN = 10.0         # smallest concave side-view radius where the backstrap meets the tang / stock / loop

GRIP_LENGTH = {"rifle": 88.0, "pistol": 58.0}    # G0 down the front strap to the heel cap's bottom face
CAP_HEIGHT = 6.0              # separate heel cap (slot 10), measured along the axis; split and bottom square to the axis
CAP_GROW = 1.0                # cap plan = grip section grown 1.0 all round (32.0 x 49.0)
CAP_SPLIT_CHAMFER = 0.4       # 45-degree break on the cap's top (split) edge
CAP_BOTTOM_ROUND = 1.5        # round on the cap's bottom perimeter
CAP_FRONT_LIP = (1.2, 5.0)    # finger lip: proud of the front strap, blend length up the strap

PANEL_RECESS = 0.8            # dotted panel (slot 1) recess depth; floor at |y| 14.2
PANEL_WALL_RUN = 0.8          # recess wall run (45 degrees)
PANEL_FRONT_N = 6.0           # panel front edge, parallel to the front strap
PANEL_REAR_BORDER = 7.0       # panel rear edge, parallel to the backstrap, this far in (n = 40.0)
PANEL_TOP_S = {"rifle": 10.0, "pistol": -4.0}    # panel top edge, square to the axis
PANEL_BOTTOM_BORDER = 8.0     # panel bottom edge this far above the cap split
PANEL_CLIP_LEG = 6.0          # bottom-front corner clip, equal legs
PANEL_RADII = (3.0, 14.0, 3.0, 4.0, 4.0)         # P1 top-front, P2 top-rear shoulder, P3 rear-bottom, P4 / P5 clip ends
STRIP_GAP = 1.0               # flush polymer rib between the panel recess edge and the wrap strip (strip line n = 41.0)
EMBLEM = (17.0, 5.0)          # GRIP_MARK length and its inset from the panel's front and top edges
GROOVES = {"count": 6, "width": 2.0, "depth": 1.0, "pitch": 7.0, "half_span": 8.0, "above_panel_bottom": 0.0}
HAND_S_FRACTION = 0.5         # the grip socket sits half way down the shell (G0 to the cap split), mid-depth


def grip_axes(rake_deg=GRIP_RAKE_DEG):
    """(GRIP_DOWN, GRIP_BACK) as (x, z) tuples: unit vectors down the strap and back across the grip."""
    r = math.radians(rake_deg)
    return (-math.sin(r), -math.cos(r)), (-math.cos(r), math.sin(r))


GRIP_DOWN, GRIP_BACK = grip_axes()


def grip_world(g0, n, s):
    """(x, z) mm of grip-frame point (n, s) for the datum g0 = (x, z) mm."""
    return (g0[0] + s * GRIP_DOWN[0] + n * GRIP_BACK[0], g0[1] + s * GRIP_DOWN[1] + n * GRIP_BACK[1])


def grip_local(g0, x, z):
    """(n, s) mm of world (x, z) mm."""
    dx, dz = x - g0[0], z - g0[1]
    return dx * GRIP_BACK[0] + dz * GRIP_BACK[1], dx * GRIP_DOWN[0] + dz * GRIP_DOWN[1]


def web_point(g0):
    """W0 (x, z) mm: the backstrap square across from G0 (n = GRIP_DEPTH, s = 0), where the hand's web sits."""
    return grip_world(g0, GRIP_DEPTH, 0.0)


def grip_datum(f, z_g0):
    """G0 (x, z) mm for trigger face point F = (x, z) mm and the gun's junction height z_g0 (where the front strap leaves
    the guard or frame underside): the grip slides fore and aft at that height until |F - W0| = TRIGGER_REACH."""
    wz = z_g0 + GRIP_DEPTH * GRIP_BACK[1]
    dz = f[1] - wz
    if abs(dz) >= TRIGGER_REACH:
        raise ValueError(f"junction height {z_g0} is too far from the trigger for a {TRIGGER_REACH} mm reach")
    wx = f[0] - math.sqrt(TRIGGER_REACH ** 2 - dz ** 2)
    return wx - GRIP_DEPTH * GRIP_BACK[0], z_g0


def trigger_to_strap(f, g0):
    """Horizontal distance (mm) from F back to the front-strap line at F's height (a check value, not a datum)."""
    return f[0] - (g0[0] + (f[1] - g0[1]) * math.tan(math.radians(GRIP_RAKE_DEG)))


def grip_side_profile(kind="rifle"):
    """Closed side outline of the grip shell plus cap, (n, s) mm, counter-clockwise in (n, s): front strap n 0, backstrap
    n GRIP_DEPTH, from s 0 to the cap bottom. The top (s < 0) belongs to each gun (guard, tang, stock, loop) and is left
    open: the first and last points are the strap tops. Returns dict(points, cap_split_s, cap_bottom_s)."""
    length = GRIP_LENGTH[kind]
    split = length - CAP_HEIGHT
    pts = [(0.0, 0.0), (0.0, split), (-CAP_GROW, split), (-CAP_GROW, length), (GRIP_DEPTH + CAP_GROW, length),
           (GRIP_DEPTH + CAP_GROW, split), (GRIP_DEPTH, split), (GRIP_DEPTH, 0.0)]
    return {"points": pts, "cap_split_s": split, "cap_bottom_s": length}


def _rounded_section(depth, half_width, r_front, r_back, segs):
    pts = []
    corners = ((r_front, half_width - r_front, r_front, 90.0), (r_front, -half_width + r_front, r_front, 180.0),
               (depth - r_back, -half_width + r_back, r_back, 270.0), (depth - r_back, half_width - r_back, r_back, 0.0))
    for cn, cy, r, a0 in corners:
        for k in range(segs + 1):
            a = math.radians(a0 + 90.0 * k / segs)
            pts.append((cn + r * math.cos(a), cy + r * math.sin(a)))
    # order: front-left corner (+y) round to front-right, back-right, back-left; return counter-clockwise in (n, y)
    out = []
    for p in pts:
        if not out or math.dist(p, out[-1]) > 1e-9:
            out.append(p)
    if math.dist(out[0], out[-1]) < 1e-9:
        out.pop()
    if _area(out) < 0:
        out.reverse()
    return out


def _area(loop):
    return 0.5 * sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(loop, loop[1:] + loop[:1]))


def grip_section(segs=6, grow=0.0):
    """Grip cross-section, (n, y) mm, counter-clockwise: flat flanks at |y| 15.0, R8 front and R6 back corners.
    grow offsets it (the heel cap plan is grip_section(grow=CAP_GROW))."""
    loop = _rounded_section(GRIP_DEPTH + 2 * grow, GRIP_WIDTH / 2 + grow, GRIP_R_FRONT + grow, GRIP_R_BACK + grow, segs)
    return [(n - grow, y) for n, y in loop]


def grip_girth():
    """Perimeter of the grip section (mm): 2 (W + D) - (4 - pi)(R_front + R_back) = 141.99."""
    return 2 * (GRIP_WIDTH + GRIP_DEPTH) - (4 - math.pi) * (GRIP_R_FRONT + GRIP_R_BACK)


def panel_corners(kind="rifle"):
    """P1..P5 of the dotted panel's recess edge, (n, s) mm, before the PANEL_RADII fillets: front edge n 6, top edge
    square to the axis, rear edge 7 in from the backstrap, bottom edge 8 above the cap split, clipped bottom-front."""
    split = GRIP_LENGTH[kind] - CAP_HEIGHT
    top, bottom = PANEL_TOP_S[kind], split - PANEL_BOTTOM_BORDER
    front, rear = PANEL_FRONT_N, GRIP_DEPTH - PANEL_REAR_BORDER
    return [(front, top), (rear, top), (rear, bottom), (front + PANEL_CLIP_LEG, bottom), (front, bottom - PANEL_CLIP_LEG)]


def strip_line_n():
    """n of the wrap strip's edge (parallel to the backstrap): panel rear edge + STRIP_GAP."""
    return GRIP_DEPTH - PANEL_REAR_BORDER + STRIP_GAP


def groove_stations(kind="rifle"):
    """s mm of the backstrap groove centres, bottom-up from the panel's bottom edge at GROOVES['pitch']."""
    s0 = GRIP_LENGTH[kind] - CAP_HEIGHT - PANEL_BOTTOM_BORDER - GROOVES["above_panel_bottom"]
    return [s0 - GROOVES["pitch"] * k for k in range(GROOVES["count"])]


def emblem_origin(kind="rifle"):
    """(n, s) of the grip emblem's path origin: EMBLEM[1] in from the panel's front and top edges."""
    return PANEL_FRONT_N + EMBLEM[1], PANEL_TOP_S[kind] + EMBLEM[1]


def hand_socket(g0, kind="rifle", side_offset_m=None):
    """The item.json 'grip' attachment (and the K-09's 'support', side_offset_m = 0.0142) from datum g0 (x, z) mm:
    position at mid-depth half way down the shell, direction down the grip axis. Returns dict(position, direction) in
    metres, rounded to 1e-6 like the shipped items."""
    s = HAND_S_FRACTION * (GRIP_LENGTH[kind] - CAP_HEIGHT)
    x, z = grip_world(g0, GRIP_DEPTH / 2, s)
    y = 0.0 if side_offset_m is None else side_offset_m * 1000.0
    rnd = lambda v: round(v, 6) + 0.0
    return {"position": [rnd(x / 1000), rnd(y / 1000), rnd(z / 1000)],
            "direction": [rnd(GRIP_DOWN[0]), 0.0, rnd(GRIP_DOWN[1])]}


# ------------------------------------------------------------------------------------------- controls standard (KC-1)
# Everything here is placed from the trigger face point F (the item's 'trigger' attachment, (x, z) mm), the same point
# the grip's 70 mm reach is measured from, so the grip, trigger and guard stay one rigid layout. Local frame: x forward
# (muzzle), z up, origin F. F stays where each gun has it today, so the 'trigger' socket keeps its position.
#
# Trigger KT-1: a real shoe with a flat face, a short toe hook and a blunt tip, on a narrower blade (not a crescent).
TRIGGER_SHOE_WIDTH = 7.8      # G19 / P320 class shoe (7.6-8 mm; the K-09 and K-57 already 7.8)
TRIGGER_BLADE_WIDTH = 6.0     # the blade above the shoe, in a 6.8 mm frame slot (0.4 clear each side)
TRIGGER_TAPER_Z = (1.0, 3.0)  # blade -> shoe width taper between these heights above F
TRIGGER_SHOE_CHAMFER = 0.5    # crisp 45-degree breaks on the shoe's face and sole edges
TRIGGER_BLADE_CHAMFER = 0.4
TRIGGER_SLOT_CLEAR = 0.4
TRIGGER_PIVOT = (-3.0, 16.0)  # pin centre from F (x, z): 3 behind the face, 6 inside the frame above the opening top
TRIGGER_PIVOT_Z_MIN_ABOVE_OPENING = 4.0   # a gun whose frame edge is higher than the opening top raises its pivot
TRIGGER_PULL_DEG = 12.0       # full pull: +12 degrees about +Y through the pivot (the shoe swings aft); reset is the reverse
TRIGGER_PIN_DIAMETER = 3.6
# Side outline (x, z, fillet radius) in mm from F, clockwise as drawn (face down, sole aft, rear edge up); see
# trigger_outline() for the filleted counter-clockwise loop. The face is flat and square to the bore from the blade down to
# 5 below F; the toe ramps forward-down on the family 22 degrees to a 3.5 mm toe ledge; the tip is a blunt R1.8; the sole
# is flat; the rear edge rises parallel to the grip (22 degrees) to the knee, then the blade runs straight up.
TRIGGER_SHOE = [(0.0, None, 2.0), (0.0, -5.0, 3.0), (3.5, -5.0 - 3.5 * math.tan(math.radians(22.0)), 1.5),
                (3.5, -11.0, 1.8), (-3.5, -11.0, 2.0),
                (-7.8, -11.0 + 4.3 / math.tan(math.radians(22.0)), 3.6), (-7.8, None, 2.0)]

# Guard KG-T: inner opening and bar, from F.
GUARD_OPENING_TOP = 10.0      # opening top (the frame edge the blade leaves) above F
GUARD_OPENING_BOTTOM = -13.0  # inner face of the bar: 23.0 high (G19 about 23; K-09 22.8, K-24 23.0, K-86 22.0 now)
GUARD_OPENING_FRONT = 24.0    # front inner wall ahead of F (gloved finger room); square to the bore
GUARD_OPENING_REAR = -22.0    # rear inner wall behind F, at F's height: 46.0 long at F (G19 about 40; K-24 50 now). On
                              # the K-09 this wall is the front strap continued upward (its F->strap is 22.0), as on a G19
GUARD_WALL_RAKE_DEG = GRIP_RAKE_DEG   # the rear wall is parallel to the grip axis
GUARD_FRONT_RAKE_DEG = 0.0    # the front inner wall and the outer front face are square to the bore
GUARD_OPENING_RADII = (2.0, 4.0, 5.0, 5.0)   # top-front, top-rear, bottom-rear, bottom-front (side view)
GUARD_OPENING_EDGE = 0.8      # 45-degree break round the opening on both flanks
GUARD_BAR = (16.0, 6.0)       # bar width (G19 16.2) and minimum thickness below the opening (bottom at F - 19.0)
GUARD_BAR_BOTTOM_ROUND = 3.0  # section: bottom corners
GUARD_FRONT_FLAT = 12.5       # flat front face across (R1.85 side rounds), square to the bore, GUARD_BAR[1] ahead of the wall
GUARD_FRONT_BOTTOM_R = 4.0    # side-view round where the front face meets the underside

# Magazine release KMR-1: a true-circle button on a recessed land; function, position and handedness stay per gun.
MAG_RELEASE_DIAMETER = 10.0   # AR-15 button about 0.45 in (11.4); G19 square button about 9 -> 10.0
MAG_RELEASE_PROUD = 1.5       # face above its land (the land is 0.6 below the flank: 0.9 above the flank, subtle)
MAG_RELEASE_FACE_CHAMFER = 0.4
MAG_RELEASE_LAND = (14.0, 0.6)    # land diameter and depth into the flank
MAG_RELEASE_TRAVEL = 2.0      # press stroke along the flank normal
MAG_RELEASE_FENCE = (13.0, 2.0, 1.2)  # round fence (inner diameter, wall, proud): only where the gun has one today (K-24)

# Other recurring controls.
PIN_HEAD = (3.6, 0.3, 0.3)            # fixed cross-pin heads: diameter, proud, edge break (K-86 3.6 today)
TAKEDOWN_PIN = (8.5, 0.6, 6.3, 1.0)   # push-pin: domed head diameter, proud (left); flush end diameter, detent groove (right)
INDICATOR_LENS = (12.0, 2.2, 0.15)    # status lens: full pill length, width (r 1.1), inset below its face
QD_CUP = (13.0, 11.2, 9.5, 7.0)       # flush QD socket: flange, ring, bore (0.375 in stud), depth
SLING_SLOT = (32.0, 7.0)              # webbing slot (1.25 in webbing), a pill
KNOB_FLUTES = (60.0, 44.0, 16.0, 0.8) # round knobs: flute pitch, flute and land arcs (degrees), end-face chamfer


def _fillet_loop(points, radii, segs_per_90=6):
    """Closed polygon with exact circular fillets: points [(x, z)], radii per corner (0 = sharp)."""
    out, n = [], len(points)
    for i in range(n):
        a, p, b = points[i - 1], points[i], points[(i + 1) % n]
        r = radii[i]
        if r <= 0:
            out.append(p)
            continue
        d1 = ((p[0] - a[0]), (p[1] - a[1]))
        d2 = ((b[0] - p[0]), (b[1] - p[1]))
        l1, l2 = math.hypot(*d1), math.hypot(*d2)
        d1, d2 = (d1[0] / l1, d1[1] / l1), (d2[0] / l2, d2[1] / l2)
        turn = math.acos(max(-1.0, min(1.0, d1[0] * d2[0] + d1[1] * d2[1])))
        if turn < 1e-9:
            out.append(p)
            continue
        t = r * math.tan(turn / 2)
        if t > min(l1, l2) + 1e-9:
            raise ValueError(f"fillet R{r} does not fit at corner {i}")
        s1 = (p[0] - d1[0] * t, p[1] - d1[1] * t)
        left = d1[0] * d2[1] - d1[1] * d2[0] > 0
        nrm = (-d1[1], d1[0]) if left else (d1[1], -d1[0])
        c = (s1[0] + nrm[0] * r, s1[1] + nrm[1] * r)
        a0 = math.atan2(s1[1] - c[1], s1[0] - c[0])
        sweep = turn if left else -turn
        k = max(2, math.ceil(segs_per_90 * turn / (math.pi / 2)))
        out += [(c[0] + r * math.cos(a0 + sweep * j / k), c[1] + r * math.sin(a0 + sweep * j / k)) for j in range(k + 1)]
    return out


def trigger_pivot(pivot_z=None):
    """Pivot (x, z) from F; pivot_z overrides the standard 16.0 for a gun whose frame edge is high (K-57)."""
    return TRIGGER_PIVOT[0], TRIGGER_PIVOT[1] if pivot_z is None else pivot_z


def trigger_outline(pivot_z=None, segs_per_90=6):
    """KT-1 side outline from F, (x, z) mm, counter-clockwise, filleted. The blade runs up to 4 above the pivot (hidden
    in the frame slot). Extrude with trigger_half_width(z) and the chamfers above."""
    top = trigger_pivot(pivot_z)[1] + 4.0
    pts = [(x, top if z is None else z) for x, z, _ in TRIGGER_SHOE]
    radii = [r for _, _, r in TRIGGER_SHOE]
    loop = _fillet_loop(pts[::-1], radii[::-1], segs_per_90)
    return loop if _area(loop) > 0 else loop[::-1]


def trigger_half_width(z):
    """Half width (|y| mm) at height z above F: 3.9 on the shoe, 3.0 on the blade, linear across TRIGGER_TAPER_Z."""
    z0, z1 = TRIGGER_TAPER_Z
    w0, w1 = TRIGGER_SHOE_WIDTH / 2, TRIGGER_BLADE_WIDTH / 2
    if z <= z0:
        return w0
    if z >= z1:
        return w1
    return w0 + (w1 - w0) * (z - z0) / (z1 - z0)


def trigger_pose(point, angle_deg, pivot_z=None):
    """A point (x, z) from F after the trigger turns angle_deg (0 rest, TRIGGER_PULL_DEG full pull) about +Y."""
    px, pz = trigger_pivot(pivot_z)
    a = math.radians(angle_deg)
    dx, dz = point[0] - px, point[1] - pz
    return px + dx * math.cos(a) + dz * math.sin(a), pz - dx * math.sin(a) + dz * math.cos(a)


def trigger_socket(f):
    """The item.json 'trigger' attachment for F = (x, z) mm: the shoe face at F, pulled toward -X (unchanged)."""
    return {"position": [round(f[0] / 1000, 6) + 0.0, 0.0, round(f[1] / 1000, 6) + 0.0], "direction": [-1.0, 0.0, 0.0]}


def trigger_node(f, pivot_z=None):
    """Moving-part record for the trigger: node origin on the pivot (metres, centre plane), rotation axis +Y, full-pull
    angle, and the face's travel at F (mm). Reset returns along the same arc."""
    px, pz = trigger_pivot(pivot_z)
    fx, fz = trigger_pose((0.0, 0.0), TRIGGER_PULL_DEG, pivot_z)
    return {"origin": [round((f[0] + px) / 1000, 6) + 0.0, 0.0, round((f[1] + pz) / 1000, 6) + 0.0],
            "axis": [0.0, 1.0, 0.0], "pull_deg": TRIGGER_PULL_DEG, "reset_deg": 0.0,
            "face_travel_mm": round(math.hypot(fx, fz), 2)}


def _guard_wall_x(x_at_f, z, rake_deg=GUARD_WALL_RAKE_DEG):
    return x_at_f + z * math.tan(math.radians(rake_deg))


def guard_front_x(z, outer=False):
    """x from F of the front inner wall (or the outer front face) at height z."""
    return _guard_wall_x(GUARD_OPENING_FRONT + (GUARD_BAR[1] if outer else 0.0), z, GUARD_FRONT_RAKE_DEG)


def guard_opening(segs_per_90=6, filleted=True):
    """Inner opening of the trigger guard from F, (x, z) mm, counter-clockwise: front wall square to the bore, rear wall
    parallel to the grip axis, top on the frame edge, bottom on the bar, GUARD_OPENING_RADII corners."""
    t, b = GUARD_OPENING_TOP, GUARD_OPENING_BOTTOM
    pts = [(_guard_wall_x(GUARD_OPENING_REAR, b), b), (guard_front_x(b), b),
           (guard_front_x(t), t), (_guard_wall_x(GUARD_OPENING_REAR, t), t)]
    tf, tr, br, bf = GUARD_OPENING_RADII
    return _fillet_loop(pts, [br, bf, tf, tr], segs_per_90) if filleted else pts


def guard_outline_points():
    """Key side-view lines of the guard from F (mm): bar bottom z, the outer front face (x at F height, along the 22-degree
    rake), and the opening corners before fillets."""
    return {"bar_bottom_z": GUARD_OPENING_BOTTOM - GUARD_BAR[1],
            "front_face_x_at_f": guard_front_x(0.0, outer=True),
            "opening": guard_opening(filleted=False)}


def mag_release_loops(cx, cy, segs=32):
    """Button and land circles (counter-clockwise, (x, z) or the flank's 2D frame) for a release centred at (cx, cy)."""
    circ = lambda r: [(cx + r * math.cos(math.tau * k / segs), cy + r * math.sin(math.tau * k / segs)) for k in range(segs)]
    return {"button": circ(MAG_RELEASE_DIAMETER / 2), "land": circ(MAG_RELEASE_LAND[0] / 2)}


# Per-gun trigger face points F (x, z) mm, as shipped (the reach datum) and the pivot heights.
TRIGGER_F = {"k09": (10.543, -29.698), "k24": (-0.25, -49.225), "k57": (-4.0, -15.0), "k86": (-8.163, -19.366)}
TRIGGER_PIVOT_Z = {"k09": 16.0, "k24": 16.0, "k57": 16.0, "k86": 16.0}


# ------------------------------------------------------------------------------------------------------- pill slots
def pill_outline(cx, cy, length, width, angle_deg=90.0, end_segments=8, side_segments=1, max_len=None, vector=True):
    """Stadium ('pill') loop, counter-clockwise, no repeated closing point: straight sides with full semicircular ends,
    end radius width / 2. (cx, cy) is the centre in the caller's 2D frame; length is overall (tip to tip) along the
    axis at angle_deg from the frame's +first axis (90 = upright, the default for slots square to a horizontal datum).
    end_segments chords per semicircle; side_segments pieces per straight side; max_len further densifies the sides
    (for helpers that want short edges, like K-57/K-86 densify). Returns mathutils Vectors (vector=True) or tuples."""
    r = width / 2.0
    half = max(0.0, length / 2.0 - r)
    a = math.radians(angle_deg)
    ax, ay = math.cos(a), math.sin(a)          # along the pill
    nx, ny = -ay, ax                           # across (left of the axis)
    pts = []
    for c_sign, t0 in ((1.0, -90.0), (-1.0, 90.0)):
        ccx, ccy = cx + ax * half * c_sign, cy + ay * half * c_sign
        for k in range(end_segments + 1):
            t = math.radians(t0 + 180.0 * k / end_segments)
            pts.append((ccx + (ax * math.cos(t) + nx * math.sin(t)) * r, ccy + (ay * math.cos(t) + ny * math.sin(t)) * r))
        if half > 0.0:
            end = pts[-1]
            o_sign = -c_sign
            ocx, ocy = cx + ax * half * o_sign, cy + ay * half * o_sign
            # next semicircle starts at the other centre, offset to the same side as `end`
            side = 1.0 if c_sign > 0 else -1.0
            target = (ocx + nx * r * side, ocy + ny * r * side)
            pieces = max(side_segments, math.ceil(2 * half / max_len) if max_len else 1)
            pts += [(end[0] + (target[0] - end[0]) * k / pieces, end[1] + (target[1] - end[1]) * k / pieces)
                    for k in range(1, pieces)]
    out = []
    for p in pts:
        if not out or math.dist(p, out[-1]) > 1e-9:
            out.append(p)
    if len(out) > 2 and math.dist(out[0], out[-1]) <= 1e-9:
        out.pop()
    if _area(out) < 0:
        out.reverse()
    if vector:
        from mathutils import Vector
        return [Vector(p) for p in out]
    return out


def pill_for_slot(width, height):
    """(length, width) of the upright pill that replaces a width x height slot (a slanted parallelogram or a rounded
    rectangle measured across and along its walls) with the same open area: length = height + (4 - pi) / 4 * width."""
    return height + (4.0 - math.pi) / 4.0 * width, width


def pill_area(length, width):
    return length * width - (4.0 - math.pi) * (width / 2.0) ** 2


# ---------------------------------------------------------------------------------------------------- variant switch
VARIANTS = ("standard", "y2k")


def variant_from_argv(argv=None):
    """'standard' or 'y2k' from `-- <outdir> [--variant y2k]` (Blender passes the script's arguments after '--')."""
    argv = sys.argv if argv is None else argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    variant = "standard"
    if "--variant" in args:
        k = args.index("--variant")
        if k + 1 >= len(args):
            raise SystemExit("klali_family: --variant needs a value: " + ", ".join(VARIANTS))
        variant = args[k + 1]
    if variant not in VARIANTS:
        raise SystemExit(f"klali_family: unknown variant {variant!r}; expected one of {', '.join(VARIANTS)}")
    return variant


def out_dir_from_argv(argv=None):
    """The first argument after '--' (the existing scripts' output directory convention)."""
    argv = sys.argv if argv is None else argv
    return argv[argv.index("--") + 1]


def output_stem(base, variant):
    """'k09' -> 'k09' (standard) or 'k09-y2k'."""
    return base if variant == "standard" else f"{base}-{variant}"


def writes_blend(variant):
    """The Y2K variant skips the .blend (the editable source is the standard build plus this switch)."""
    return variant == "standard"


# ---------------------------------------------------------------------------------------------------- Y2K constants
# Round radii (mm) for the Y2K variant. 'was' is the standard build's edge treatment; controls stay crisp.
Y2K_ROUNDS = {
    "k09": {"upper top long edges": (3.0, "2.0 x 1.4 chamfer"), "upper rear top edge": (3.0, "REAR_CHAMFER 2.7 x 3.0"),
            "upper bottom long edges": (1.5, "1.0 x 1.6 step"), "upper end faces": (2.0, "END_BREAK 0.8"),
            "frame dust-cover / guard edges": (2.5, "molded 2.0")},
    "k24": {"upper top long edges": (4.0, "TOP_BREAK 3.0 x 2.8"), "upper bottom long edges": (2.0, "BOTTOM_BREAK 1.5"),
            "upper end faces": (2.5, "END_BREAK 0.8"), "lower molded edges": (2.5, "EDGE_MOLDED 2.0"),
            "stock perimeter": (3.0, "about 2")},
    "k57": {"upper band / rear block side faces": (2.5, "Plate ch 1.5 chamfer"),
            "upper side-profile corners": (3.0, "sharp (corner_loop r 0)"), "collar / bridge": (1.5, "ch 1.0"),
            "lower molded edges": (2.5, "R2")},
    "k86": {"spine top long edges": (4.0, "TOP_BREAK 3.0 x 2.8"), "spine bottom long edges": (2.0, "BOTTOM_BREAK 1.5"),
            "spine end faces": (2.5, "END_BREAK 0.8"), "nose plan-chamfer edges": (2.0, "sharp"),
            "lower molded edges": (2.5, "R2")},
    "k03": {"blade spine and ricasso": (1.0, "SPINE_BREAK 0.5 chamfer"), "handle perimeter": (1.5, "G_ROUND 1.0")},
}
CONTROL_BREAK = (0.3, 0.5)    # controls, triggers, levers, buttons: unchanged crisp breaks

# Molded white for the light-grey slot. sRGB hex for item parameters; linear for slot tints.
Y2K_WHITE_HEX = "#ecebe6"
Y2K_WHITE = {"tint": "#ecebe6", "roughness": 0.4, "metalness": 0.0, "edgePolish": 0.1, "stipple": 0.12}
Y2K_CERAMIC_EDGE = {"tint_linear": [0.88, 0.875, 0.85], "roughness": 0.3, "metalness": 0.0, "edgePolish": 0.15}
Y2K_LIGHT_GREY_SLOT = {"k09": ("material/2", "upperColor"), "k24": ("material/2", "upperColor"),
                       "k57": ("material/2", "upperColor"), "k86": ("material/2", "upperColor"),
                       "k03": ("material/2", "bladeColor")}


def srgb_to_linear(hex_color):
    h = hex_color.lstrip("#")
    out = []
    for k in range(3):
        c = int(h[2 * k:2 * k + 2], 16) / 255.0
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return out


# ------------------------------------------------------------------------------------------------------------ self test
def _self_test():
    import json
    # frame round trip and axis
    g0 = (-20.0, -40.0)
    x, z = grip_world(g0, 23.5, 41.0)
    n, s = grip_local(g0, x, z)
    assert abs(n - 23.5) < 1e-9 and abs(s - 41.0) < 1e-9
    assert abs(math.degrees(math.atan2(-GRIP_DOWN[0], -GRIP_DOWN[1])) - GRIP_RAKE_DEG) < 1e-9
    # the reach from F to the web point is exact
    f = (0.0, 0.0)
    g = grip_datum(f, -20.0)
    assert abs(g[1] + 20.0) < 1e-12 and abs(math.dist(f, web_point(g)) - TRIGGER_REACH) < 1e-9
    assert web_point(g)[0] < f[0] and trigger_to_strap(f, g) > 0
    # section: width, depth, girth
    sec = grip_section(segs=24)
    ns, ys = [p[0] for p in sec], [p[1] for p in sec]
    assert abs(max(ns) - min(ns) - GRIP_DEPTH) < 1e-9 and abs(max(ys) - min(ys) - GRIP_WIDTH) < 1e-9
    girth = sum(math.dist(a, b) for a, b in zip(sec, sec[1:] + sec[:1]))
    assert abs(girth - grip_girth()) < 0.1, (girth, grip_girth())
    cap = grip_section(segs=24, grow=CAP_GROW)
    assert abs(max(p[0] for p in cap) - min(p[0] for p in cap) - (GRIP_DEPTH + 2 * CAP_GROW)) < 1e-9
    assert _area(sec) > 0 and _area(cap) > 0
    # pill: closed CCW stadium, exact extents and area at any angle
    for ang in (0.0, 90.0, 22.0):
        p = pill_outline(5.0, -3.0, 12.0, 3.0, ang, end_segments=64, side_segments=3, vector=False)
        assert _area(p) > 0
        a = math.radians(ang)
        along = [(q[0] - 5.0) * math.cos(a) + (q[1] + 3.0) * math.sin(a) for q in p]
        across = [-(q[0] - 5.0) * math.sin(a) + (q[1] + 3.0) * math.cos(a) for q in p]
        assert abs(max(along) - 6.0) < 1e-6 and abs(min(along) + 6.0) < 1e-6, (ang, max(along))
        assert abs(max(across) - 1.5) < 1e-3 and abs(min(across) + 1.5) < 1e-3
        assert abs(_area(p) - pill_area(12.0, 3.0)) < 0.01, (_area(p), pill_area(12.0, 3.0))
        assert len({(round(q[0], 9), round(q[1], 9)) for q in p}) == len(p)
    circ = pill_outline(0, 0, 4.0, 4.0, vector=False)              # length == width: a circle, no straight run
    assert all(abs(math.hypot(*q) - 2.0) < 1e-9 for q in circ)
    dense = pill_outline(0, 0, 40.0, 4.0, 0.0, max_len=2.0, vector=False)
    assert max(math.dist(a, b) for a, b in zip(dense, dense[1:] + dense[:1])) <= 2.0 + 1e-9
    length, width = pill_for_slot(10.3, 28.7)
    assert abs(pill_area(length, width) - 10.3 * 28.7) < 1e-9
    # variant switch
    assert variant_from_argv(["blender", "--", "out"]) == "standard"
    assert variant_from_argv(["blender", "--", "out", "--variant", "y2k"]) == "y2k"
    assert out_dir_from_argv(["blender", "--", "out", "--variant", "y2k"]) == "out"
    try:
        variant_from_argv(["blender", "--", "out", "--variant", "pink"])
        raise AssertionError("unknown variant accepted")
    except SystemExit:
        pass
    assert output_stem("k09", "y2k") == "k09-y2k" and output_stem("k09", "standard") == "k09"
    # layout numbers the README quotes
    assert panel_corners("rifle")[0] == (6.0, 10.0) and panel_corners("rifle")[2] == (40.0, 74.0)
    assert panel_corners("pistol")[2] == (40.0, 44.0)
    assert groove_stations("rifle") == [74.0, 67.0, 60.0, 53.0, 46.0, 39.0]
    assert groove_stations("pistol") == [44.0, 37.0, 30.0, 23.0, 16.0, 9.0]
    assert abs(TRIGGER_REACH - 70.0) < 1e-12
    sock = hand_socket((0.0, 0.0), "rifle")
    assert sock["direction"] == [-0.374607, 0.0, -0.927184], sock
    # controls: trigger shape, widths, clearances at rest and at full pull, guard, sockets
    trig = trigger_outline()
    assert _area(trig) > 0
    xs, zs = [p[0] for p in trig], [p[1] for p in trig]
    assert abs(max(xs) - 3.5) < 1e-9 and abs(min(zs) + 11.0) < 1e-9 and abs(min(xs) + 7.8) < 1e-9
    face = [p for p in trig if abs(p[0]) < 1e-9]
    assert min(p[1] for p in face) <= -2.0 + 1e-9 and max(p[1] for p in face) >= 10.0   # flat face spans F
    assert trigger_half_width(0.0) == 3.9 and trigger_half_width(5.0) == 3.0 and trigger_half_width(2.0) == 3.45
    opening = guard_opening(filleted=False)
    assert abs(opening[2][1] - opening[0][1] - 23.0) < 1e-9
    assert abs(GUARD_OPENING_FRONT - GUARD_OPENING_REAR - 46.0) < 1e-9
    for ang in (0.0, TRIGGER_PULL_DEG):
        for pz in (16.0, 18.0):
            moved = [trigger_pose(p, ang, pz) for p in trig if p[1] < GUARD_OPENING_TOP]
            low = min(p[1] for p in moved)
            assert low - GUARD_OPENING_BOTTOM >= 1.0, (ang, pz, low)              # tip clears the bar by 1.0 or more
            for x, z in moved:                                                     # shoe stays inside the walls
                assert _guard_wall_x(GUARD_OPENING_REAR, z) + 2.0 < x < guard_front_x(z) - 2.0
    node = trigger_node((0.0, 0.0))
    assert node["axis"] == [0.0, 1.0, 0.0] and 2.5 < node["face_travel_mm"] < 4.5, node
    fx, fz = trigger_pose((0.0, 0.0), TRIGGER_PULL_DEG)
    assert fx < -2.5 and abs(fz) < 1.0                                             # the face moves aft, nearly level
    assert trigger_socket(TRIGGER_F["k09"])["position"] == [0.010543, 0.0, -0.029698]
    rel = mag_release_loops(0.0, 0.0)
    assert abs(max(p[0] for p in rel["button"]) - MAG_RELEASE_DIAMETER / 2) < 1e-9
    assert MAG_RELEASE_PROUD - MAG_RELEASE_LAND[1] < 1.0                          # subtle above the flank
    lin = srgb_to_linear(Y2K_WHITE_HEX)
    report = {"girth": round(girth, 2), "white_linear": [round(c, 4) for c in lin],
              "rifle_socket_from_g0": sock, "pistol_socket_from_g0": hand_socket((0.0, 0.0), "pistol"),
              "pill_for_family_groove": [round(length, 2), width],
              "trigger_nodes": {g: trigger_node(f, TRIGGER_PIVOT_Z[g]) for g, f in TRIGGER_F.items()}}
    print("klali_family self-test OK " + json.dumps(report))
    return report


if __name__ == "__main__":
    _self_test()
