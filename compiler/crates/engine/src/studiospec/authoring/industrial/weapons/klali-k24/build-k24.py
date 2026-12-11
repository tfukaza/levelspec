"""Build the original K-24 rifle exterior display prop in Blender 4.5.

blender --background --factory-startup --threads 1 --python build-k24.py -- <output-dir> [--variant y2k] [--blockout]

The governing source is the orthographic left-side concept side-v02.svg
(../klali-chatter/generated/scifi-rifle-svg/). Its paths are copied below in
concept viewBox units, prop-local (before the drawing's translate(17 5)); the
magazine group's translate(64.4 0) scale(.9 1) is applied to its paths here.
Blender authoring uses metres, Z up, muzzle toward +X and the rifle's left flank
on +Y. The origin is the trigger face (x), the upper/lower parting line (z) and
the centre plane (y). --blockout writes the r01 proportion study without detail.

Scale (0.70 mm per unit) and widths follow the real-rifle reference packet
(../references/real-rifle-components.md, ../schematics/width-plans.json). The left
silhouette follows the concept except the user-approved "match real guns" corrections
(grip, guard and trigger, barrel and muzzle cap, magazine), recorded in project.json.

Construction (same family of methods as the K-09):
- Molded parts (lower with guard and grip, stock, butt pad, magazine, baseplate,
  trigger) are two-sided slabs: a constrained Delaunay triangulation of the side
  outline, half-width from an analytic field, per-vertex edge breaks, a perimeter
  wall, and shading normals from the field gradient. Straight wall runs can be
  planar panels with real recesses (accessory slots, sling sockets, magazine well).
- The upper is a lofted near-rectangular section with planar side/top/end panels
  holding real recess loops.
- UVs are per-vertex metric charts, 0.25 m per tile, one set per primitive.

r07 (clean industrial design): every touched part sits on a datum (bore axis z +25, parting plane,
centre plane, grip axis 30.0 deg, the magazine body's 13.166-degree end plane) with its faces square
to its actuation or fastening axis; see the "r07 (P..)" notes and reviews/r07-builder-ledger.json.

v0.2 (the Klali family standard, ../README.md and ../klali_family.py): the grip below its datum G0 is the KG-22 rifle
module (22.0-degree axis, 47 x 30 flat-flank section with R8 / R6 corners, 88 to the heel cap's bottom, a 6.0 cap square
to the axis, reach 70) and the trigger, guard opening, magazine release, pins, lens and sling slot follow the controls
standard KC-1. `--variant y2k` writes k24-y2k.glb (no .blend): pill-shaped grooves, vents, notches and M-LOK slots, the
housing's R4 / R2 / R2.5 rounds, R2.5 molded lower edges and an R3 stock perimeter; the slots and their order are the
standard's, so one finish serves both.
"""

import sys
sys.dont_write_bytecode = True                       # no __pycache__ in the catalog library (set before any import)

import bisect  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import re  # noqa: E402
import struct  # noqa: E402
from pathlib import Path  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import klali_family as kf                            # noqa: E402  (the family's KG-22 grip and Y2K variant)

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import delaunay_2d_cdt


S = 0.70               # millimetres per concept unit (reference packet: one uniform scale)
U0, V0 = 796.0, 291.0  # concept point at the world origin: (corrected) trigger face, parting line
MM = 0.001
UV_TILE_MM = 250.0     # 0.25 m per UV tile
ROUND_HEAD_SEGS = 32   # v0.3 ("make it all round"): heads, nuts, pin ends, buttons and screws are 32-segment circles
HEAD_POCKET = 1.0      # v0.3: hosts take a head in a pocket of its own outline this deep, so no host face lies under it
BLOCKOUT = "--blockout" in sys.argv
# v0.2: the family's variant switch (-- <outdir> [--variant y2k]); set once in main, read by the builders
VARIANT = kf.variant_from_argv() if "--" in sys.argv else "standard"
Y2K = VARIANT == "y2k"

# GLB material slot order (finish-oriented). Blender colours are only for modeling review.
FINISHES = (
    ("polymer-lower", (0.074, 0.075, 0.077), 0.00, 0.72),
    ("grip-panel", (0.034, 0.035, 0.036), 0.00, 0.82),
    ("upper-housing", (0.175, 0.177, 0.180), 0.10, 0.58),
    ("controls", (0.050, 0.051, 0.053), 0.00, 0.62),
    ("metal", (0.090, 0.092, 0.095), 0.85, 0.40),
    ("markings-upper", (0.430, 0.432, 0.436), 0.00, 0.62),
    ("indicator", (0.120, 0.290, 0.275), 0.00, 0.50),
    ("recess-shadow", (0.012, 0.012, 0.013), 0.00, 0.85),
    ("polymer-band", (0.050, 0.051, 0.052), 0.00, 0.74),
    ("markings-polymer", (0.110, 0.111, 0.113), 0.00, 0.70),   # r03: quieter (grip logo toned down)
    ("heel-cap", (0.135, 0.136, 0.139), 0.00, 0.70),          # r10: slot 10 is the heel cap (K-09 slot 10; r03-r09 grip body)
    ("stock-body", (0.082, 0.083, 0.085), 0.00, 0.72),
    ("butt-pad", (0.030, 0.030, 0.031), 0.00, 0.90),
    ("magazine", (0.064, 0.065, 0.066), 0.00, 0.70),
    ("magazine-baseplate", (0.044, 0.045, 0.046), 0.00, 0.72),
    ("graphic-upper", (0.280, 0.282, 0.286), 0.05, 0.56),     # r03: flush emblem inlays (K-09 slot 11)
    ("magazine-panel", (0.064, 0.065, 0.066), 0.00, 0.70),    # r08 (B): MAG-06 floor, the magazine's value (dots by the finish)
    ("cartridge-case", (0.560, 0.420, 0.180), 0.90, 0.35),    # r12 (M1): the magazine's top round, the K-09's (r11) slots
    ("cartridge-bullet", (0.520, 0.300, 0.200), 0.85, 0.40),
)
(POLY, GRIP, UPPER, CTRL, METAL, MARK_UPPER, LED, SHADOW, BAND, MARK_POLY,
 HEEL, STOCK, PAD, MAG, MAG_BASE, GRAPHIC, MAG_PANEL_MAT, BRASS, BULLET) = range(len(FINISHES))
X_AXIS = Vector((1.0, 0.0, 0.0))
Z_AXIS = Vector((0.0, 0.0, 1.0))


def world(u, v, y):
    """Concept (u, v) plus a half-width y in millimetres to Blender metres."""
    return Vector(((U0 - u) * S * MM, y * MM, (V0 - v) * S * MM))


def xz(x_mm, y_mm, z_mm):
    return Vector((x_mm * MM, y_mm * MM, z_mm * MM))


def ease(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def smoother(t):
    """Smootherstep: zero slope and curvature at both ends of a ramp."""
    t = max(0.0, min(1.0, t))
    return t * t * t * (t * (6 * t - 15) + 10)


def clamp01(t):
    return max(0.0, min(1.0, t))


def to_concept(co):
    return Vector((U0 - co.x / (S * MM), V0 - co.z / (S * MM)))


# ---------------------------------------------------------------- mesh assembly

class Mesh:
    """Collects faces with welded vertices so separately built panels share edges.

    Faces may carry explicit UVs in millimetres (per corner); the rest get a
    planar projection with U along the part's long axis. Every face is smooth
    shaded and edges sharper than 30 degrees are split.
    """

    def __init__(self, name, axis=None):
        self.name = name
        self.bm = bmesh.new()
        self.cache = {}
        self.uvs = {}
        self.sharp = set()
        self.axis = axis or (lambda c: X_AXIS)

    @staticmethod
    def key(co):
        return (round(co[0] * 2e7), round(co[1] * 2e7), round(co[2] * 2e7))

    def vert(self, co):
        key = self.key(co)
        found = self.cache.get(key)
        if found is None:
            found = self.bm.verts.new(co)
            self.cache[key] = found
        return found

    def mark_sharp(self, a, b):
        """Split normals along the edge between two positions (if that edge exists)."""
        self.sharp.add(frozenset((self.key(a), self.key(b))))

    def face(self, cos, mat=0, uvs=None):
        verts, corner_uvs = [], []
        for index, co in enumerate(cos):
            vert = self.vert(co)
            if not verts or verts[-1] is not vert:
                verts.append(vert)
                corner_uvs.append(uvs[index] if uvs else None)
        if len(verts) > 2 and verts[0] is verts[-1]:
            verts.pop()
            corner_uvs.pop()
        if len(verts) < 3 or len(set(verts)) != len(verts):
            return None
        try:
            face = self.bm.faces.new(verts)
        except ValueError:
            return None
        face.material_index = mat
        if uvs:
            self.uvs[face] = {v: Vector(uv) for v, uv in zip(verts, corner_uvs)}
        return face

    def finish(self, collection, materials, closed=True, sharp_angle=30.0, sharp_test=None):
        bm = self.bm
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if closed:
            bad = [e for e in bm.edges if not e.is_manifold]
            if bad:
                where = [tuple((round(to_concept(v.co).x, 2), round(to_concept(v.co).y, 2),
                                round(v.co.y / MM, 3)) for v in e.verts) + (len(e.link_faces),) for e in bad[:12]]
                raise ValueError(f"{self.name}: {len(bad)} non-manifold edges (concept u, v, y mm; faces): {where}")
        limit = math.cos(math.radians(sharp_angle))
        for face in bm.faces:
            face.smooth = True
        for edge in bm.edges:
            faces = edge.link_faces
            edge.smooth = len(faces) == 2 and faces[0].normal.dot(faces[1].normal) > limit
            if edge.smooth and sharp_test and sharp_test(edge.verts[0].co, edge.verts[1].co):
                edge.smooth = False
            if edge.smooth and self.sharp and frozenset((self.key(edge.verts[0].co),
                                                          self.key(edge.verts[1].co))) in self.sharp:
                edge.smooth = False
        layer = bm.loops.layers.uv.new("Lengthwise finish")
        for face in bm.faces:
            explicit = self.uvs.get(face)
            if explicit:
                for loop in face.loops:
                    uv = explicit[loop.vert]
                    loop[layer].uv = (0.5 + uv.x / UV_TILE_MM, 0.5 + uv.y / UV_TILE_MM)
                continue
            normal = face.normal
            u_axis = None
            for axis in (self.axis(face.calc_center_median()), Vector((0, 1, 0)), Vector((0, 0, 1))):
                candidate = axis - normal * normal.dot(axis)
                if candidate.length_squared > 0.10:
                    u_axis = candidate.normalized()
                    break
            v_axis = normal.cross(u_axis)
            for loop in face.loops:
                co = loop.vert.co
                loop[layer].uv = (0.5 + co.dot(u_axis) * 1000 / UV_TILE_MM,
                                  0.5 + co.dot(v_axis) * 1000 / UV_TILE_MM)
        used = sorted({face.material_index for face in bm.faces})
        for face in bm.faces:
            face.material_index = used.index(face.material_index)
        data = bpy.data.meshes.new(self.name)
        bm.to_mesh(data)
        bm.free()
        for index in used:
            data.materials.append(materials[index])
        obj = bpy.data.objects.new(self.name, data)
        collection.objects.link(obj)
        return obj


# ------------------------------------------------------------ 2D path utilities

def parse_path(text, spacing=6.0, max_straight=14.0, transform=None):
    """Sample an absolute M/L/H/V/Q/Z SVG path (implicit repeats allowed).

    Z closes back to the subpath start as a straight, subdivided segment, so a
    long closing edge never becomes a sliver fan.
    """
    tokens = []
    number = ""
    for ch in text.replace(",", " "):
        if ch.isalpha():
            if number.strip():
                tokens.append(float(number))
            number = ""
            tokens.append(ch)
        elif ch in " \n\t":
            if number.strip():
                tokens.append(float(number))
            number = ""
        elif ch == "-" and number.strip() and number[-1] not in "eE":
            tokens.append(float(number))
            number = ch
        else:
            number += ch
    if number.strip():
        tokens.append(float(number))
    points = []
    cmd = None
    i = 0
    cur = Vector((0, 0))
    start = Vector((0, 0))

    def take(n):
        nonlocal i
        values = tokens[i:i + n]
        i += n
        return values

    def straight(a, b):
        count = max(1, math.ceil((b - a).length / max_straight))
        points.extend(a.lerp(b, k / count) for k in range(1, count + 1))

    while i < len(tokens):
        if isinstance(tokens[i], str):
            cmd = tokens[i]
            i += 1
            if cmd in "Zz":
                straight(cur, start)
                cur = start.copy()
                continue
        if cmd == "M":
            cur = Vector(take(2))
            start = cur.copy()
            points.append(cur.copy())
            cmd = "L"
        elif cmd in "LHV":
            if cmd == "L":
                end = Vector(take(2))
            elif cmd == "H":
                end = Vector((take(1)[0], cur.y))
            else:
                end = Vector((cur.x, take(1)[0]))
            straight(cur, end)
            cur = end
        elif cmd == "Q":
            c = Vector(take(2))
            end = Vector(take(2))
            length = (c - cur).length + (end - c).length
            count = max(2, math.ceil(length / spacing))
            for k in range(1, count + 1):
                t = k / count
                points.append(cur.lerp(c, t).lerp(c.lerp(end, t), t))
            cur = end
        else:
            raise ValueError(f"Unsupported path command {cmd}")
    cleaned = []
    for p in points:
        if not cleaned or (p - cleaned[-1]).length > 1e-4:
            cleaned.append(p)
    if len(cleaned) > 2 and (cleaned[0] - cleaned[-1]).length < 1e-4:
        cleaned.pop()
    if transform:
        cleaned = [transform(p) for p in cleaned]
    return cleaned


def signed_area(loop):
    return 0.5 * sum(a.x * b.y - b.x * a.y for a, b in zip(loop, loop[1:] + loop[:1]))


def inward_normals(loop, closed=True, ccw=None):
    """Unit bisector normals pointing into a closed loop (miter scale included)."""
    ccw = signed_area(loop) > 0 if ccw is None else ccw
    count = len(loop)
    result = []
    for i, p in enumerate(loop):
        prev = loop[i - 1] if (closed or i > 0) else None
        nxt = loop[(i + 1) % count] if (closed or i < count - 1) else None
        normals = []
        for a, b in ((prev, p), (p, nxt)):
            if a is None or b is None:
                continue
            t = (b - a).normalized()
            normals.append(Vector((-t.y, t.x)) if ccw else Vector((t.y, -t.x)))
        n = (normals[0] + normals[-1])
        n = n.normalized() if n.length > 1e-9 else normals[0]
        scale = 1.0 / max(0.35, n.dot(normals[0]))
        result.append(n * scale)
    return result


def offset(loop, distance, closed=True, ccw=None):
    """Miter offset; positive distances move into a closed loop."""
    distances = distance if isinstance(distance, (list, tuple)) else [distance] * len(loop)
    return [p + n * d for p, n, d in zip(loop, inward_normals(loop, closed, ccw), distances)]


def contains(point, loop):
    u, v = point
    inside = False
    for index, a in enumerate(loop):
        b = loop[(index + 1) % len(loop)]
        if (a.y > v) != (b.y > v) and u < a.x + (b.x - a.x) * (v - a.y) / (b.y - a.y):
            inside = not inside
    return inside


def segments(points, closed=True):
    pairs = zip(points, points[1:] + points[:1]) if closed else zip(points, points[1:])
    result = []
    for a, b in pairs:
        d = b - a
        if d.length_squared > 1e-12:
            result.append((a, d, 1.0 / d.length_squared))
    return result


def nearest(p, segs):
    """Distance and (segment index, t) of the nearest point on segments."""
    best = (1e18, 0, 0.0)
    for index, (a, d, inv) in enumerate(segs):
        t = max(0.0, min(1.0, (p - a).dot(d) * inv))
        q = (p - a - d * t).length_squared
        if q < best[0]:
            best = (q, index, t)
    return math.sqrt(best[0]), best[1], best[2]


def signed_distance(p, loop, segs=None):
    """Positive inside a closed loop."""
    d = nearest(p, segs or segments(loop))[0]
    return d if contains(p, loop) else -d


def rounded_rect(u0, v0, u1, v1, r, corner=5):
    """A rounded rectangle; with r half its short side it is a full pill (v0.2: coincident arc ends are merged)."""
    pts = []
    for cu, cv, start in ((u1 - r, v0 + r, -90), (u1 - r, v1 - r, 0), (u0 + r, v1 - r, 90), (u0 + r, v0 + r, 180)):
        for k in range(corner + 1):
            a = math.radians(start + 90 * k / corner)
            q = Vector((cu + r * math.cos(a), cv + r * math.sin(a)))
            if not pts or (q - pts[-1]).length > 1e-9:
                pts.append(q)
    if len(pts) > 2 and (pts[0] - pts[-1]).length <= 1e-9:
        pts.pop()
    return pts


def circle(cu, cv, r, count, phase=0.0):
    return [Vector((cu + r * math.cos(phase + k * math.tau / count), cv + r * math.sin(phase + k * math.tau / count)))
            for k in range(count)]


def arc_lengths(loop, scale=1.0, closed=True):
    """Cumulative edge lengths; closed loops get the full perimeter as a last entry."""
    acc = [0.0]
    pairs = zip(loop, loop[1:] + loop[:1]) if closed else zip(loop, loop[1:])
    for a, b in pairs:
        acc.append(acc[-1] + (b - a).length * scale)
    return acc


def cdt(outer, holes=(), constraints=(), steiner=()):
    """Constrained triangulation of a planar region. Returns points and triangles."""
    positions, edges, faces = [], [], []
    for loop in [outer, *holes]:
        if signed_area(loop) < 0:  # delaunay_2d_cdt face membership expects CCW loops
            loop = loop[::-1]
        start = len(positions)
        positions.extend(Vector((p.x, p.y)) for p in loop)
        idx = list(range(start, len(positions)))
        faces.append(idx)
        edges.extend((idx[k], idx[(k + 1) % len(idx)]) for k in range(len(idx)))
    for line, closed in constraints:
        start = len(positions)
        positions.extend(Vector((p.x, p.y)) for p in line)
        count = len(line)
        edges.extend((start + k, start + (k + 1) % count) for k in range(count if closed else count - 1))
    positions.extend(Vector((p.x, p.y)) for p in steiner)
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 1, 1e-4, True)
    hole_ids = set(range(1, 1 + len(holes)))
    kept = [tuple(t) for t, src in zip(tris, origins) if 0 in src and not (hole_ids & set(src))]
    used = sorted({i for t in kept for i in t})
    remap = {i: n for n, i in enumerate(used)}
    return [Vector(points[i]) for i in used], [tuple(remap[i] for i in t) for t in kept]


def boundary_loops(tris):
    """Ordered boundary loops (as vertex index lists) of a triangulated region."""
    directed = {}
    for t in tris:
        for a, b in zip(t, t[1:] + t[:1]):
            if (b, a) in directed:
                del directed[(b, a)]
            else:
                directed[(a, b)] = True
    nxt = {a: b for a, b in directed}
    loops = []
    while nxt:
        start = min(nxt)
        loop = [start]
        cur = nxt.pop(start)
        while cur != start:
            loop.append(cur)
            cur = nxt.pop(cur)
        loops.append(loop)
    return loops


class SegmentGrid:
    """Spatial hash of segments for fast clearance queries (concept units)."""

    def __init__(self, polylines, cell=8.0):
        self.cell = cell
        self.cells = {}
        for line, closed in polylines:
            for a, d, inv in segments(line, closed):
                lo = Vector((min(a.x, a.x + d.x), min(a.y, a.y + d.y)))
                hi = Vector((max(a.x, a.x + d.x), max(a.y, a.y + d.y)))
                for i in range(int(lo.x // cell), int(hi.x // cell) + 1):
                    for j in range(int(lo.y // cell), int(hi.y // cell) + 1):
                        self.cells.setdefault((i, j), []).append((a, d, inv))

    def clearance(self, p, limit):
        i0, j0 = int(p.x // self.cell), int(p.y // self.cell)
        reach = int(limit // self.cell) + 1
        found = []
        for i in range(i0 - reach, i0 + reach + 1):
            for j in range(j0 - reach, j0 + reach + 1):
                found.extend(self.cells.get((i, j), ()))
        return nearest(p, found)[0] if found else 1e9


class Polyline:
    """Distance and arc position along an open polyline (concept units)."""

    def __init__(self, points):
        self.points = points
        self.segs = segments(points, False)
        self.acc = [0.0]
        for _, d, _ in self.segs:
            self.acc.append(self.acc[-1] + d.length)
        self.length = self.acc[-1]

    def along(self, p):
        d, index, t = nearest(p, self.segs)
        return d, self.acc[index] + t * self.segs[index][1].length


# ------------------------------------------------------- molded slab construction

ROUND_ROWS = (0.2, 0.55)       # extra sample rows (fractions of the extent) under rounded edges


def edge_profile(t, shape):
    """Width-loss fraction at t = distance / extent: linear chamfer blended with a quarter round."""
    t = max(0.0, min(1.0, t))
    return (1.0 - shape) * (1.0 - t) + shape * (1.0 - math.sqrt(max(0.0, 1.0 - (1.0 - t) ** 2)))


_ARC_TABLES = {}
# r09: these tables (and FrameDesign's egg tables) are cached by rounded arguments, so each holds the exact arguments of
# whichever call reached its key first, and parts built after the frame reuse the frame's tables. r09's re-triangulated
# frame reaches some keys first at other points than r08 did (by under 0.01 mm). The keys that later parts share are
# seeded with r08's first arguments, so those parts keep r08's bytes: the stock this 2.5 mm round's table (unseeded,
# 10 stock UVs moved by one float32 step), the heel cap one egg table (_EGG_SEEDS).
_ARC_SEEDS = {(2.5, 2.5, 1.0): (2.499938487806624, 2.499938487806624)}
_EGG_SEEDS = {(75.6, 4.0): (75.59802204745242, 4.0)}


def profile_extra(t, run_mm, rise_mm, shape=None):
    """Metric correction for a planar chart over a 1D ramp: 3D arc length minus planar length
    between parameter t and the ramp's flat end (t = 1), in millimetres."""
    key = (round(run_mm, 3), round(rise_mm, 3), None if shape is None else round(shape, 2))
    table = _ARC_TABLES.get(key)
    if table is None:
        run_mm, rise_mm = _ARC_SEEDS.get(key, (run_mm, rise_mm))
        if shape is None:
            profile = lambda x: math.sqrt(max(0.0, 1.0 - x * x))
        else:
            profile = lambda x: edge_profile(x, key[2])
        n = 64
        pts = [(k / n * run_mm, rise_mm * profile(k / n)) for k in range(n + 1)]
        tail = [0.0] * (n + 1)
        for k in range(n - 1, -1, -1):
            tail[k] = tail[k + 1] + math.dist(pts[k], pts[k + 1])
        table = [tail[k] - (1 - k / n) * run_mm for k in range(n + 1)]
        _ARC_TABLES[key] = table
    x = max(0.0, min(1.0, t)) * (len(table) - 1)
    i = min(int(x), len(table) - 2)
    return table[i] + (table[i + 1] - table[i]) * (x - i)


def safe_offset(loop, dists, keep=None):
    """Offset constraint rows of a closed loop (positive distances inward). Points that fold
    past a corner tighter than their distance, or that keep() rejects, are dropped, so the
    rows never cross themselves; the result is a list of (polyline, closed)."""
    segs = segments(loop)
    pts = offset(loop, dists)
    ok = [(keep is None or keep(i)) and (abs(d) < 1e-6 or nearest(p, segs)[0] >= 0.85 * abs(d))
          for i, (p, d) in enumerate(zip(pts, dists))]
    if all(ok):
        return [(pts, True)]
    n = len(pts)
    start = next((i for i in range(n) if not ok[i]), 0)
    rows, run = [], []
    for k in range(1, n + 1):
        i = (start + k) % n
        if ok[i]:
            run.append(pts[i])
        else:
            if len(run) > 1:
                rows.append((run, False))
            run = []
    if len(run) > 1:
        rows.append((run, False))
    return rows


def round_rows(loop, params, hole=False, hand_zone=None, fractions=ROUND_ROWS, skip=None, big_mm=3.0):
    """Open constraint rows sampling the rounded parts of an edge break: two rows for rounds of
    3 mm or more, one for smaller ones (r03: K-09-scale breaks need fewer samples). r10: none at loop points skip()
    accepts (the grip's groove band has its own rows)."""
    sign = -1.0 if hole else 1.0
    rows = []
    free = (lambda i: True) if skip is None else (lambda i: not skip(loop[i]))
    big = lambda i: len(params[i]) > 2 and params[i][2] > 0.3 and params[i][0] * S >= big_mm and free(i)
    small = lambda i: len(params[i]) > 2 and params[i][2] > 0.3 and params[i][0] * S < big_mm and free(i)
    hand = lambda i: (hand_zone is not None and hand_zone(loop[i]) and len(params[i]) > 2 and params[i][2] > 0.3
                      and params[i][1] > 0.5)
    for fraction in fractions:
        rows += safe_offset(loop, [sign * fraction * prm[0] for prm in params], keep=big)
    rows += safe_offset(loop, [sign * 0.4 * prm[0] for prm in params], keep=small)
    # r04 (B1): the beavertail's hand-contact round gets two more rows (4 facets, under 23 degrees each).
    for fraction in (0.12, 0.75):
        rows += safe_offset(loop, [sign * fraction * prm[0] for prm in params], keep=hand)
    return rows


class EdgeTreatment:
    """Per-vertex edge break along outline loops: (side extent in units, width loss in mm[,
    round weight]). Weight 0 is a straight chamfer, 1 a quarter round tangent to the wall."""

    CELL = 8.0

    def __init__(self, loops, params, combine="nearest"):
        self.combine = combine
        self.segs = []
        for index, (loop, prm) in enumerate(zip(loops, params)):
            count = len(loop)
            flip = (signed_area(loop) > 0) == (index == 0)
            for i, a in enumerate(loop):
                d = loop[(i + 1) % count] - a
                if d.length_squared > 1e-12:
                    left = Vector((-d.y, d.x)).normalized()
                    self.segs.append((a, d, 1.0 / d.length_squared, prm[i], prm[(i + 1) % count],
                                      -left if flip else left))
        self.reach = max(max(pr[0] for pr in prm) for prm in params) + 1.0
        self.cells = {}
        for seg in self.segs:
            a, d = seg[0], seg[1]
            lo = (min(a.x, a.x + d.x), min(a.y, a.y + d.y))
            hi = (max(a.x, a.x + d.x), max(a.y, a.y + d.y))
            for i in range(int(lo[0] // self.CELL), int(hi[0] // self.CELL) + 1):
                for j in range(int(lo[1] // self.CELL), int(hi[1] // self.CELL) + 1):
                    self.cells.setdefault((i, j), []).append(seg)

    def _nearest(self, p, reach):
        i0, j0 = int(p.x // self.CELL), int(p.y // self.CELL)
        n = int(reach // self.CELL) + 1
        cand = []
        for i in range(i0 - n, i0 + n + 1):
            for j in range(j0 - n, j0 + n + 1):
                cand.extend(self.cells.get((i, j), ()))
        best = (1e18, None, None, 0.0)
        for a, d, inv, pa, pb, _ in cand or self.segs:
            t = max(0.0, min(1.0, (p - a).dot(d) * inv))
            q = (p - a - d * t).length_squared
            if q < best[0]:
                best = (q, pa, pb, t)
        return best

    def param(self, p):
        _, pa, pb, t = self._nearest(p, self.reach)
        return tuple(a + (b - a) * t for a, b in zip(pa, pb))

    def round_offset(self, p, centre, sigma=2.0):
        """(extra mm, outward unit direction) unfolding a rounded break's planar chart, or None."""
        i0, j0 = int(p.x // self.CELL), int(p.y // self.CELL)
        n = int(self.reach // self.CELL) + 1
        cands = []
        for i in range(i0 - n, i0 + n + 1):
            for j in range(j0 - n, j0 + n + 1):
                for a, d, inv, pa, pb, away in self.cells.get((i, j), ()):
                    if len(pa) < 3:
                        continue
                    t = max(0.0, min(1.0, (p - a).dot(d) * inv))
                    foot = a + d * t
                    cands.append(((p - foot).length, foot, away, t, pa, pb))
        if not cands:
            return None
        d_min = min(c[0] for c in cands)
        total, weight_sum = Vector((0.0, 0.0)), 0.0
        for dist, foot, away, t, pa, pb in cands:
            if dist > d_min + 3 * sigma:
                continue
            w = math.exp(-((dist - d_min) / sigma) ** 2)
            weight_sum += w
            cs, cy, shape = (x + (y - x) * t for x, y in zip(pa, pb))
            if dist >= cs or shape <= 0:
                continue
            out = (foot - p).normalized() if dist > 0.05 * cs else away
            total += out * (w * ease(shape / 0.3) * profile_extra(dist / cs, cs * S, cy, shape))
        if weight_sum <= 0 or total.length < 1e-9:
            return None
        total /= weight_sum
        return total.length, total.normalized()

    def reduction(self, p):
        if self.combine == "max":
            # r04: at a corner between two broken edges the deeper break wins (the nearest-edge rule
            # dropped the crowned top's round beside the stock's short split edge, A6).
            i0, j0 = int(p.x // self.CELL), int(p.y // self.CELL)
            n = int(self.reach // self.CELL) + 1
            best = 0.0
            for i in range(i0 - n, i0 + n + 1):
                for j in range(j0 - n, j0 + n + 1):
                    for a, d, inv, pa, pb, _ in self.cells.get((i, j), ()):
                        t = max(0.0, min(1.0, (p - a).dot(d) * inv))
                        dist = (p - a - d * t).length
                        cs = pa[0] + (pb[0] - pa[0]) * t
                        if dist < cs:
                            cy = pa[1] + (pb[1] - pa[1]) * t
                            shape = (pa[2] + (pb[2] - pa[2]) * t) if len(pa) > 2 else 0.0
                            best = max(best, cy * edge_profile(dist / cs, shape))
            return best
        q, pa, pb, t = self._nearest(p, self.reach)
        if pa is None:
            return 0.0
        dist = math.sqrt(q)
        cs = pa[0] + (pb[0] - pa[0]) * t
        cy = pa[1] + (pb[1] - pa[1]) * t
        shape = (pa[2] + (pb[2] - pa[2]) * t) if len(pa) > 2 else 0.0
        return cy * edge_profile(dist / cs, shape) if dist < cs else 0.0


def smooth_params(params, passes=2):
    """Blend per-vertex edge parameters so treatments change gradually."""
    for _ in range(passes):
        n = len(params)
        params = [tuple((params[i - 1][k] + 2 * params[i][k] + params[(i + 1) % n][k]) / 4
                        for k in range(len(params[i]))) for i in range(n)]
    return params


def axis_flank_uv(axis):
    """Planar side projection (snapped to +/-Y) with U along a world axis in XZ."""
    a = Vector((axis.x, axis.z)).normalized()

    def uv(p, side, centre=None):
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        return (a.x * x + a.y * z, side * (a.y * x - a.x * z))
    return uv


def world_dir(d2):
    """World (x, z) direction of a concept-space vector."""
    return Vector((-d2.x, -d2.y))


def set_field_normals(obj, flank_faces, width, step=0.2, push=0.35, rim_normal=None, keep=None, wall_normals=None):
    """Shading normals of the molded flanks from the design field's gradient.

    Each smooth fan of corners around a flank vertex (fans are separated by sharp
    edges) gets normalize((w_u / S, side, w_v / S)), evaluated at the vertex or,
    beside a crease, a short way into the fan so the stencil stays on its side.
    Corners of vertices that touch the perimeter wall keep Blender's normals, except
    where rim_normal(p) gives the analytic normal of a quarter-round edge break (the
    wall's own normal, which the round meets tangentially): then every corner of that
    vertex gets it, so the round runs into the wall without a shading kink.
    """
    data = obj.data
    attr = data.attributes.get("sharp_edge")
    sharp = [bool(v.value) for v in attr.data] if attr else [False] * len(data.edges)
    edge_index = {tuple(sorted(e.vertices)): e.index for e in data.edges}
    normals = [tuple(c.vector) for c in data.corner_normals]
    around = {}
    for poly in data.polygons:
        vs, loops = list(poly.vertices), list(poly.loop_indices)
        n = len(vs)
        for i in range(n):
            around.setdefault(vs[i], []).append((poly.index, loops[i], vs[i - 1], vs[(i + 1) % n]))

    centres = [to_concept(poly.center) for poly in data.polygons]
    dx, dz = Vector((step, 0)), Vector((0, step))

    def gradient_normal(q, side, h=None):
        h = step if h is None else h
        ex, ez = Vector((h, 0)), Vector((0, h))
        wu = (width(q + ex) - width(q - ex)) / (2 * h)
        wv = (width(q + ez) - width(q - ez)) / (2 * h)
        return Vector((wu / S, side, wv / S)).normalized()

    for v, corners in around.items():
        if keep is not None and keep(to_concept(data.vertices[v].co)):
            continue                     # r14: these vertices keep Blender's own (per-fan, so faceted) normals
        if any(c[0] >= flank_faces for c in corners):
            if rim_normal is not None and any(c[0] < flank_faces for c in corners):
                co = data.vertices[v].co
                n = rim_normal(to_concept(co), co.y)
                if n is not None:
                    for c in corners:
                        normals[c[1]] = tuple(n)
            continue
        co = data.vertices[v].co
        side = 1 if co.y > 0 else -1
        pv = to_concept(co)
        parent = {c[0]: c[0] for c in corners}

        def find(a):
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        by_edge = {}
        for poly_index, _, a, b in corners:
            for w in (a, b):
                by_edge.setdefault(w, []).append(poly_index)
        for w, polys in by_edge.items():
            e = edge_index.get(tuple(sorted((v, w))))
            if e is not None and not sharp[e] and len(polys) == 2:
                parent[find(polys[0])] = find(polys[1])
        groups = {}
        for c in corners:
            groups.setdefault(find(c[0]), []).append(c)
        for members in groups.values():
            if len(groups) > 1:
                # Beside a crease: average short, tight stencils stepped toward each member face's
                # centre, so thin fans along the crease never sample the other side's ramp.
                total = Vector((0.0, 0.0, 0.0))
                for c in members:
                    d = centres[c[0]] - pv
                    q = pv + d * min(1.0, push / d.length) if d.length > 1e-6 else pv
                    total += gradient_normal(q, side, 0.06)
                n = tuple(total.normalized())
            else:
                n = tuple(gradient_normal(pv, side))
            for c in members:
                normals[c[1]] = n
    table = wall_normals() if wall_normals is not None else None
    if table:
        # r15: designed flats on the magazine well's walls (well_wall_normals); set in this one call, so no other
        # vertex's normal is encoded twice
        limit = math.cos(math.radians(30.0))
        for v, corners in around.items():
            cands = table.get(Mesh.key(data.vertices[v].co))
            if not cands:
                continue
            for c in corners:
                fn = data.polygons[c[0]].normal
                for cand in cands:
                    if fn.dot(cand) > limit:
                        normals[c[1]] = tuple(cand)
                        break
    data.normals_split_custom_set(normals)


def recess(mesh, stages, to3d, floor_mat, holes=(), floor_uv=None, scale=1.0, floor=True, skip=None):
    """Connect offset loops at increasing depth; stages = [(loop, depth, material)].

    Walls carry UVs of loop arc length (mm) by depth; flat ledges and floors use
    floor_uv(p) when given, else the mesh's planar projection. floor=False leaves the last loop open (r11: the port,
    open through the wall). r14: skip(k, i) leaves out the wall quad from loop point k between stages i and i + 1 (a
    window cut through the wall, closed by the caller).
    """
    s = arc_lengths(stages[0][0], scale)
    for i, ((la, da, ma), (lb, db, _)) in enumerate(zip(stages, stages[1:])):
        n = len(la)
        for k in range(n):
            if skip is not None and skip(k, i):
                continue
            j = (k + 1) % n
            if abs(da - db) < 1e-9:
                uvs = [floor_uv(q) for q in (la[k], la[j], lb[j], lb[k])] if floor_uv else None
            else:
                uvs = [(s[k], da), (s[k + 1], da), (s[k + 1], db), (s[k], db)]
            mesh.face([to3d(la[k], da), to3d(la[j], da), to3d(lb[j], db), to3d(lb[k], db)], ma, uvs)
    if not floor:
        return
    loop, depth, _ = stages[-1]
    pts, tris = cdt(loop, holes)
    for t in tris:
        mesh.face([to3d(pts[i], depth) for i in t], floor_mat, [floor_uv(pts[i]) for i in t] if floor_uv else None)


def flat_pocket(mesh, spec, surface, side, floor_uv):
    """r09: a pocket cut into a flank down to a flat floor at a constant half-width (spec["floor_width"], mm), so its
    walls are as deep as the flank stands above that level; spec["floor_hole"] is a loop left open in the floor (a
    part standing in the pocket). Walls carry UVs of loop arc length (mm) by depth (mm)."""
    loop, floor_w, mat = spec["loop"], spec["floor_width"], spec["floor"]
    top = lambda q: world(q.x, q.y, side * surface(q))
    bottom = lambda q: world(q.x, q.y, side * floor_w)
    s = arc_lengths(loop, S)
    n = len(loop)
    for k in range(n):
        j = (k + 1) % n
        a, b = loop[k], loop[j]
        mesh.face([top(a), top(b), bottom(b), bottom(a)], mat,
                  [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], surface(b) - floor_w), (s[k], surface(a) - floor_w)])
    pts, tris = cdt(loop, [spec["floor_hole"]] if spec.get("floor_hole") else [])
    for t in tris:
        mesh.face([bottom(pts[i]) for i in t], spec["floor"], [floor_uv(pts[i]) for i in t])


def wall_panel(mesh, panel, pv, wv, s0, sign, inward, base_mat):
    """Planar CDT wall on a straight run of a slab's perimeter, with real recesses.

    Panel coordinates are millimetres: q.x along the run from panel['run'][0], q.y
    the half-width coordinate. Centreline vertices are kept at both run ends so the
    panel welds to the neighbouring split wall strips.
    """
    a0, a1 = panel["run"]
    t = (a1 - a0).normalized()
    n = inward
    su = [(p - a0).dot(t) * S for p in pv]
    def exact(q):
        """Boundary points keep their exact outline coordinates (so they weld to the flanks)."""
        for p, s_, w_ in zip(pv, su, wv):
            if abs(s_ - q.x) < 1e-4 and (abs(abs(q.y) - w_) < 1e-4 or abs(q.y) < 1e-6):
                return p, (math.copysign(w_, q.y) if abs(q.y) > 1e-6 else 0.0)
        return None, q.y

    def to3d(q, depth):
        p, y = exact(q) if depth == 0.0 else (None, q.y)
        c = p if p is not None else a0 + t * (q.x / S) + n * (depth / S)
        return world(c.x, c.y, y)

    sm0 = su[0]
    along = 1.0 if su[-1] >= su[0] else -1.0     # loop arc length runs with or against the run

    def uv(q):
        return (s0 + along * (q.x - sm0), sign * q.y)

    outer = ([Vector((su[i], wv[i])) for i in range(len(pv))] + [Vector((su[-1], 0.0))]
             + [Vector((su[i], -wv[i])) for i in reversed(range(len(pv)))] + [Vector((su[0], 0.0))])
    specs = panel["holes"](min(wv))
    pts, tris = cdt(outer, [spec["loop"] for spec in specs])
    mat = panel.get("material", base_mat)
    for tri in tris:
        mesh.face([to3d(pts[i], 0.0) for i in tri], mat, [uv(pts[i]) for i in tri])
    for spec in specs:
        # r14: a stage's inset may be a loop of its own (same point count; the magazine's undercut cavity)
        stages = [(inset if isinstance(inset, list) else (offset(spec["loop"], inset) if inset else spec["loop"]), depth, m)
                  for inset, depth, m in spec["stages"]]
        floor_uv = (lambda q: (-uv(q)[1], uv(q)[0])) if spec.get("floor_uv_across") else uv
        recess(mesh, stages, to3d, spec["floor"], floor_uv=spec.get("floor_uv", floor_uv), skip=spec.get("skip"),
               floor=not spec.get("open", False))
        if "extra" in spec:
            spec["extra"](mesh, to3d, stages)          # r14: faces closing a window the skip left (the catch tip's pocket)


def fill_points(outer, holes, lines, step, top=None):
    """Sparse hexagonal Steiner fill for open flank areas, clear of every constraint line, so a
    CDT between distant boundaries does not fan into slivers. top: r12, the row lattice's anchor (default the outline's
    top); rows continue above it with the same parity, so an outline grown upward keeps every fill point below it."""
    grid = SegmentGrid(lines + [(outer, True)] + [(h, True) for h in holes], cell=max(8.0, step))
    xs, ys = [p.x for p in outer], [p.y for p in outer]
    points = []
    y0 = min(ys) if top is None else top

    def fill_row(y, row):
        x = min(xs) + step * (0.5 + 0.5 * (row % 2))
        while x < max(xs):
            q = Vector((x, y))
            if contains(q, outer) and not any(contains(q, h) for h in holes) and grid.clearance(q, 0.6 * step) >= 0.6 * step:
                points.append(q)
            x += step
    for row in range(-math.ceil(max(0.0, y0 - min(ys)) / (step * 0.866)), 0):
        fill_row(y0 + step * 0.5 + row * step * 0.866, row)
    row = 0
    y = y0 + step * 0.5
    while y < max(ys):
        fill_row(y, row)
        y += step * 0.866
        row += 1
    return points


def groove_channel(mesh, outer, inner, depth, to3d, mat):
    """r06 (STK-06): a groove between a closed loop and its offset (same point count) on a flank: two
    walls and a floor of quads, all with U the arc length (mm) along the outer loop, V the depth or
    the distance across the floor."""
    acc = arc_lengths(outer, S)
    width = (inner[0] - outer[0]).length * S
    n = len(outer)
    for k in range(n):
        j = (k + 1) % n
        u0, u1 = acc[k], acc[k + 1]
        mesh.face([to3d(outer[k], 0.0), to3d(outer[j], 0.0), to3d(outer[j], depth), to3d(outer[k], depth)], mat,
                  [(u0, 0.0), (u1, 0.0), (u1, depth), (u0, depth)])
        mesh.face([to3d(inner[j], 0.0), to3d(inner[k], 0.0), to3d(inner[k], depth), to3d(inner[j], depth)], mat,
                  [(u1, 0.0), (u0, 0.0), (u0, depth), (u1, depth)])
        mesh.face([to3d(outer[k], depth), to3d(outer[j], depth), to3d(inner[j], depth), to3d(inner[k], depth)], mat,
                  [(u0, depth), (u1, depth), (u1, depth + width), (u0, depth + width)])


def slab(name, outer, holes, edge_params, field, constraints, collection, materials,
         side_material, wall_material, flank_uv, steiner=(), axis=None, field_normals=True,
         panels=(), sharp_test=None, flank_recesses=(), fill=None, sharp_lines=(), strap_holes=False,
         round_fractions=ROUND_ROWS, combine="nearest", skip_wall=None, keep_inset=None, extra=None,
         closed=None, hard_rim=None, cross_sharp=None, wall_chart=None, skip_rows=None,
         round_big_mm=3.0, straps=True, arc_fix=None, metric_uv=None, fill_top=None, keep_normals=None,
         wall_normals=None):
    """Two-sided molded part from a side outline.

    field(p) -> half width in mm before edge breaks. Each outline loop gets an
    inset constraint loop at its local edge-break extent so the breaks follow the
    contour. The perimeter wall runs straight across (split on the centreline);
    straight runs listed in panels become planar panels with real recesses.

    UVs: flanks use flank_uv(p, side, face_centre), unfolded across rounded edge
    breaks. Walls behind a chamfer use outline arc length by width; walls continuing
    a field-rounded strap unfold the flank chart across the wall from each side
    (arc length where that unfold would run along U).
    flank_recesses: [{loop, stages [(inset units, depth mm, material)], floor}] cut into
    both flanks with real walls and floors (sling cups); they do not pass through.
    cross_sharp(p): outline points where a hard rim run ends on a flat wall; r09: the wall's cross edges there (rim to
    centre line, both halves) are split too, so the crease runs on across the wall and meets its mirror instead of
    ending mid-surface.
    wall_chart(mid): r10, for wall segments that belong to a flank chart wrapping over the wall (the K-24 backstrap
    strip, as the K-09's), a function (point, y) -> UV; otherwise None.
    skip_rows(p): r10, outline points that get no round rows (with keep_inset, the K-24 grip's groove band, whose own
    grid carries the edge break's rows). round_big_mm: rounds from this size get round_fractions' rows, smaller ones
    one row at 0.4 (r10: the heel cap gives all its rounds one structure, so radius transitions keep their rows).
    straps: False keeps every wall on its own outline chart (r10: the heel cap, whose walls are not field-rounded straps).
    arc_fix(pts, s): r11, the outer loop's arc lengths (the default wall charts' U) corrected by the design.
    metric_uv(centre): r11, faces whose chart already measures the surface's own arc (no edge-break unfold added).
    """
    loops = [outer, *holes]
    edges = EdgeTreatment(loops, edge_params, combine)
    # skip_wall(p, q): outline segments with no wall; keep_inset(p): outline points that get an
    # inset row (r05: the lower's hidden top drops both away from its ends).
    insets = safe_offset(outer, [prm[0] for prm in edge_params[0]],
                         keep=None if keep_inset is None else (lambda i: keep_inset(outer[i])))
    for h, params in zip(holes, edge_params[1:]):
        insets += safe_offset(h, [-prm[0] for prm in params])
    rows = round_rows(outer, edge_params[0], fractions=round_fractions, skip=skip_rows, big_mm=round_big_mm)
    for h, params in zip(holes, edge_params[1:]):
        rows += round_rows(h, params, hole=True)
    # Recesses cut into both flanks are CDT holes; one-sided ones ("sides": (1,) or (-1,)) are
    # closed constraints, and only the recessed side drops the flank triangles inside them.
    both = [r for r in flank_recesses if len(r.get("sides", (1, -1))) == 2]
    single = [r for r in flank_recesses if len(r.get("sides", (1, -1))) == 1]
    recess_loops = [r["loop"] for r in both]
    lines = (list(constraints) + insets + rows + [(r["loop"], True) for r in single]
             + [(r["inner"], True) for r in single if "inner" in r])
    if fill:
        # r09: a recess marked "fill_transparent" leaves the sparse fill as it was without it (the fill keeps 0.6 of a
        # step clear of every line, so a new loop would otherwise drop fill points up to 10 mm away and re-triangulate
        # the flank round it on both sides); only fill points inside it or within a unit of it are dropped.
        clear = [r["loop"] for r in single if r.get("fill_transparent")]
        fill_lines = [ln for ln in lines if not any(ln[0] is loop for loop in clear)]
        extra_fill = fill_points(outer, list(holes) + recess_loops + [r["loop"] for r in single if not r.get("fill_transparent")],
                                 fill_lines + [([q, q + Vector((0.01, 0.0))], False) for q in steiner], fill, top=fill_top)
        extra_fill = [q for q in extra_fill if not any(contains(q, loop) or nearest(q, segments(loop))[0] < 1.0 for loop in clear)]
        steiner = list(steiner) + extra_fill
    points, tris = cdt(outer, list(holes) + recess_loops, lines, steiner)
    widths = [field(p) - edges.reduction(p) for p in points]
    mesh = Mesh(name, axis)
    flank_faces = 0
    planar_uv = flank_uv

    # Hard normal splits: the flank/wall boundary and the inset line of every edge break
    # with a chamfer component (a real crease), so flat flanks keep flat normals.
    crease_lines = []
    for loop, params, is_hole in [(outer, edge_params[0], False)] + [(h, p, True) for h, p in zip(holes, edge_params[1:])]:
        keep = [len(prm) < 3 or prm[2] < 0.95 for prm in params]
        rows_ = safe_offset(loop, [(-1 if is_hole else 1) * prm[0] for prm in params],
                            keep=lambda i, keep=keep, params=params: keep[i] and params[i][1] > 0.05)
        crease_lines += rows_
    crease_lines += list(sharp_lines)
    crease_grid = SegmentGrid(crease_lines, cell=6.0) if crease_lines else None
    rim_grid = SegmentGrid([(loop, True) for loop in loops], cell=6.0)
    outer_grid = SegmentGrid([(outer, True)], cell=6.0)
    on_line = lambda grid, q: grid is not None and grid.clearance(q, 0.01) < 2e-3
    sharp_pairs = []
    seen = set()
    for t in tris:
        for a, b in zip(t, t[1:] + t[:1]):
            k = (min(a, b), max(a, b))
            if k in seen:
                continue
            seen.add(k)
            pa, pb = points[a], points[b]
            mid = (pa + pb) / 2
            if on_line(crease_grid, pa) and on_line(crease_grid, pb) and on_line(crease_grid, mid):
                sharp_pairs.append((a, b))
            elif on_line(rim_grid, pa) and on_line(rim_grid, pb) and on_line(rim_grid, mid):
                prm = edges.param(mid)
                if prm[1] > 0.05 and (len(prm) < 3 or prm[2] < 0.95):
                    sharp_pairs.append((a, b))
                elif hard_rim is not None and prm[1] > 0.005 and hard_rim(mid, not on_line(outer_grid, mid)):
                    # r06 (N6): this round's rim carries a chart seam whose stroke turn no planar chart
                    # avoids, so its normals split there (a hard edge) instead of a smooth seam.
                    sharp_pairs.append((a, b))
    for side in (1, -1):
        for a, b in sharp_pairs:
            mesh.mark_sharp(world(*points[a], side * widths[a]), world(*points[b], side * widths[b]))

    rim_points = []
    for loop_index, loop in enumerate(loops):
        for q, n in zip(loop, inward_normals(loop)):
            out = -n.normalized() if loop_index == 0 else n.normalized()
            d = world_dir(out)
            rim_points.append((q, Vector((d.x, 0.0, d.y)).normalized(), loop_index > 0))
    rim_cells = {}
    for q, n, is_hole in rim_points:
        rim_cells.setdefault((int(q.x // 4), int(q.y // 4)), []).append((q, n, is_hole))

    def rim_normal(p, y):
        """Analytic normal at the outline of a quarter-round edge break: the wall normal."""
        prm = edges.param(p)
        if prm[1] <= 0.05 or len(prm) < 3 or prm[2] < 0.95:
            return None
        i0, j0 = int(p.x // 4), int(p.y // 4)
        for i in (i0 - 1, i0, i0 + 1):
            for j in (j0 - 1, j0, j0 + 1):
                for q, n, is_hole in rim_cells.get((i, j), ()):
                    if (q - p).length_squared < 1e-6:
                        return None if hard_rim is not None and hard_rim(q, is_hole) else n
        return None

    single_loops = {1: [(r["loop"], r.get("inner")) for r in single if 1 in r["sides"]],
                    -1: [(r["loop"], r.get("inner")) for r in single if -1 in r["sides"]]}
    cut = lambda c, side: any(contains(c, loop) and not (inner is not None and contains(c, inner))
                              for loop, inner in single_loops[side])

    def flank_uv(p, side, centre=None):
        """The flank chart, unfolded across rounded edge breaks so they keep texel density."""
        uv = planar_uv(p, side, centre)
        if metric_uv is not None and metric_uv(centre if centre is not None else p):
            return uv
        corr = edges.round_offset(p, centre if centre is not None else p)
        if corr is None:
            return uv
        extra, out = corr
        a = Vector(uv)
        j = Vector(planar_uv(p + out * 0.05, side, centre)) - a
        return tuple(a + j.normalized() * extra) if j.length > 1e-9 else uv

    for side in (1, -1):
        for t in tris:
            centre = sum((points[i] for i in t), Vector((0, 0))) / 3
            if single_loops[side] and cut(centre, side):
                continue
            if mesh.face([world(*points[i], side * widths[i]) for i in t], side_material(centre),
                         [flank_uv(points[i], side, centre) for i in t]):
                flank_faces += 1
    surface = lambda q: field(q) - edges.reduction(q)
    for side in (1, -1):
        for spec in flank_recesses:
            if side not in spec.get("sides", (1, -1)):
                continue
            to3d = lambda q, d, side=side: world(q.x, q.y, side * (surface(q) - d))
            if "inner" in spec:
                groove_channel(mesh, spec["loop"], spec["inner"], spec["depth"], to3d, spec["floor"])
                continue
            if "floor_width" in spec:
                flat_pocket(mesh, spec, surface, side, lambda q, side=side: planar_uv(q, side))
                continue
            stages = [(offset(spec["loop"], inset) if inset else spec["loop"], depth, m)
                      for inset, depth, m in spec["stages"]]
            recess(mesh, stages, to3d, spec["floor"], floor_uv=spec.get("floor_uv", lambda q, side=side: planar_uv(q, side)),
                   scale=S)
    for loop in boundary_loops(tris):
        pts = [points[i] for i in loop]
        # r06: a recess's own boundary (every point on its loop); r05 tested the loop's centroid, which
        # falls outside a bent slot such as the stock's riser split
        if recess_loops and any(all(nearest(q, segments(r))[0] < 1e-3 for q in pts) for r in recess_loops):
            continue
        is_outer = abs(signed_area(pts)) > 0.5 * abs(signed_area(outer))
        first = min(range(len(loop)), key=lambda k: (round(pts[k].y, 4), pts[k].x))
        loop, pts = loop[first:] + loop[:first], pts[first:] + pts[:first]
        normals = inward_normals(pts) if is_outer else [-n for n in inward_normals(pts)]
        count = len(loop)
        s = arc_lengths(pts, S)
        if arc_fix is not None and is_outer:
            s = arc_fix(pts, s)
        longest = max(range(count), key=lambda k: (pts[(k + 1) % count] - pts[k]).length)
        tw = world_dir(pts[(longest + 1) % count] - pts[longest]).normalized()
        nw = Vector((normals[longest].x, normals[longest].y))
        sign = 1.0 if nw.y * tw.x - nw.x * tw.y >= 0 else -1.0
        unfold = {}
        rounded = []
        for k, p in enumerate(pts):
            ok = straps and edges.param(p)[1] < 0.05
            if ok or (strap_holes and not is_outer):
                inward = normals[k].normalized()
                inside = p + inward * 3.0
                for half in (1, -1):
                    a = Vector(flank_uv(p, half, inside))
                    b = Vector(flank_uv(p - inward * 0.5, half, inside))
                    unfold[(k, half)] = (a, (b - a).normalized())
                ok = abs(unfold[(k, 1)][1].x) < 0.707 or (strap_holes and not is_outer)
            rounded.append(ok)

        def strap_uv(k, y, half):
            base, direction = unfold[(k, half)]
            w = widths[loop[k]]
            return tuple(base + direction * (w - abs(y)))

        seg_panel = [-1] * count
        if is_outer:
            for index, panel in enumerate(panels):
                run = panel["run"]
                for k in range(count):
                    kb = (k + 1) % count
                    if all(run_param(q, run, 0.05) is not None for q in (pts[k], pts[kb], (pts[k] + pts[kb]) / 2)):
                        seg_panel[k] = index

        for k in range(count):
            if seg_panel[k] >= 0:
                continue
            a, b = loop[k], loop[(k + 1) % count]
            pa, pb = points[a], points[b]
            if skip_wall is not None and skip_wall(pa, pb):
                continue
            kb = (k + 1) % count
            mid = (pa + pb) / 2
            mat = wall_material(mid)
            wa, wb = widths[a], widths[b]
            if cross_sharp is not None:
                for p_, w_ in ((pa, wa), (pb, wb)):
                    if cross_sharp(p_):
                        ys = sorted({w_, 0.0, -w_})
                        for y0, y1 in zip(ys, ys[1:]):
                            mesh.mark_sharp(world(*p_, y0), world(*p_, y1))
            strap = rounded[k] and rounded[kb]
            if strap:
                # A strap wall continues one flank chart; where the chart changes between its ends
                # (grip / body boundary) the quad falls back to arc length by width.
                jump = (unfold[(k, 1)][0] - unfold[(kb, 1)][0]).length
                strap = jump < 2.0 * (pa - pb).length * S + 1.0

            chart = wall_chart(mid) if wall_chart is not None else None

            def corner_uv(kk, y, half):
                if chart is not None:
                    return chart(pa if kk == k else pb, y)
                if strap:
                    return strap_uv(kk, y, half)
                return (s[k] if kk == k else s[k + 1], sign * y)

            col_a = [wa, 0.0, -wa]
            col_b = [wb, 0.0, -wb]
            for i in range(2):
                corners = [(k, col_a[i]), (kb, col_b[i]), (kb, col_b[i + 1]), (k, col_a[i + 1])]
                half = 1 if i == 0 else -1
                mesh.face([world(*(pa if kk == k else pb), y) for kk, y in corners], mat,
                          [corner_uv(kk, y, half) for kk, y in corners])
        for index, panel in enumerate(panels):
            ks = [k for k in range(count) if seg_panel[k] == index]
            if not ks:
                continue
            start = next(k for k in ks if seg_panel[(k - 1) % count] != index)
            verts, k = [start], start
            while seg_panel[k] == index:
                k = (k + 1) % count
                verts.append(k)
            # r13: a panel may name its inward direction (concept units); a one-segment run's middle vertex is a corner,
            # whose averaged normal tilted the magazine top's mouth 45 deg (r12)
            inward = Vector(panel["inward"]).normalized() if "inward" in panel else normals[verts[len(verts) // 2]].normalized()
            wall_panel(mesh, panel, [pts[i] for i in verts], [widths[loop[i]] for i in verts],
                       s[verts[0]], sign, inward, wall_material((pts[verts[0]] + pts[verts[-1]]) / 2))
    if extra is not None:
        extra(mesh, points, widths)
    obj = mesh.finish(collection, materials, sharp_test=sharp_test, closed=(skip_wall is None) if closed is None else closed)
    if field_normals:
        set_field_normals(obj, flank_faces, lambda p: field(p) - edges.reduction(p), rim_normal=rim_normal,
                          keep=keep_normals, wall_normals=wall_normals)
    return obj, points, widths


def insert_on_outline(loop, points):
    """Insert points that lie on the loop's segments (r04: they pin where edge treatments change)."""
    out = list(loop)
    for q in points:
        for i in range(len(out)):
            a, b = out[i], out[(i + 1) % len(out)]
            d = b - a
            if d.length_squared < 1e-12:
                continue
            t = (q - a).dot(d) / d.length_squared
            if 1e-4 < t < 1 - 1e-4 and (a + d * t - q).length < 1e-4:
                out.insert(i + 1, Vector(q))
                break
    return out


def run_param(p, run, tolerance=0.35):
    """Arc position of p along a straight polyline run, or None."""
    s = 0.0
    for a, b in zip(run, run[1:]):
        d = b - a
        t = (p - a).dot(d) / d.length_squared
        if -1e-6 <= t <= 1 + 1e-6 and (a + d * t - p).length <= tolerance:
            return s + t * d.length
        s += d.length
    return None


def contour(src, d, closed=False, ccw=None):
    """Offset runs of a polyline at distance d, dropping folded points."""
    segs = segments(src, closed)
    pts = offset(src, d, closed, ccw)
    runs, run = [], []
    for p in pts:
        if nearest(p, segs)[0] >= abs(d) * 0.9:
            run.append(p)
        elif len(run) > 1:
            runs.append(run)
            run = []
        else:
            run = []
    if len(run) > 1:
        runs.append(run)
    return [(r, closed and len(r) == len(pts)) for r in runs]


def prune(lines, grid, limit):
    """Split polylines where they crowd another constraint family."""
    result = []
    for line, closed in lines:
        run = []
        for p in line:
            if grid.clearance(p, limit) >= limit:
                run.append(p)
            else:
                if len(run) > 1:
                    result.append((run, False))
                run = []
        if len(run) > 1:
            result.append((run, closed and len(run) == len(line)))
    return result


def prune_spans(lines, grid, limit, step=0.5):
    """r10: prune() tests a polyline's points only, so a long span between two clear points can still cross another
    family (the egg rows' 7 mm spans across the grip panel's loops and the wrap strip's edge, meeting them beside their
    own points). Each such span is cut back to where it comes within limit; the clear head and tail stay."""
    out = []
    for line, closed in lines:
        pts = line + [line[0]] if closed else list(line)
        run, broke = [pts[0]], False
        for a, b in zip(pts, pts[1:]):
            k = max(1, math.ceil((b - a).length / step))
            samples = [a.lerp(b, i / k) for i in range(1, k)]
            bad = [grid.clearance(q, limit) < limit for q in samples]
            if not any(bad):
                run.append(b)
                continue
            first, last = bad.index(True), len(bad) - 1 - bad[::-1].index(True)
            if first > 0:
                run.append(samples[first - 1])
            if len(run) > 1:
                out.append((run, False))
            broke = True
            run = ([samples[last + 1]] if last + 1 < len(samples) else []) + [b]
        if len(run) > 1:
            out.append((run[:-1], True) if closed and not broke else (run, False))
    return out


def clip_lines(lines, keep):
    out = []
    for line, _ in lines:
        run = []
        for q in line + [None]:
            if q is not None and keep(q):
                run.append(q)
            else:
                if len(run) > 1:
                    out.append((run, False))
                run = []
    return out


def fillet(poly, radius, segs=8):
    """Round every corner of a closed polygon (radius reduced where edges are short); radius
    may be a per-corner list, where 0 keeps the corner."""
    out = []
    n = len(poly)
    for i in range(n):
        a, p, b = poly[i - 1], poly[i], poly[(i + 1) % n]
        d1, d2 = p - a, b - p
        l1, l2 = d1.length, d2.length
        d1, d2 = d1 / l1, d2 / l2
        turn = math.acos(max(-1.0, min(1.0, d1.dot(d2))))
        r_i = radius[i] if isinstance(radius, (list, tuple)) else radius
        if turn < 1e-3 or r_i <= 0:
            out.append(p)
            continue
        tangent = min(r_i * math.tan(turn / 2), 0.45 * min(l1, l2))
        r = tangent / math.tan(turn / 2)
        s1 = p - d1 * tangent
        left = d1.x * d2.y - d1.y * d2.x > 0
        normal = Vector((-d1.y, d1.x)) if left else Vector((d1.y, -d1.x))
        centre = s1 + normal * r
        a0 = math.atan2(s1.y - centre.y, s1.x - centre.x)
        sweep = turn if left else -turn
        for k in range(segs + 1):
            ang = a0 + sweep * k / segs
            out.append(centre + Vector((math.cos(ang), math.sin(ang))) * r)
    return out


def densify(points, max_len, closed=True):
    """Subdivide long straight edges so nearby Steiner points form well-shaped triangles."""
    out = []
    n = len(points)
    for i in range(n if closed else n - 1):
        a, b = points[i], points[(i + 1) % n]
        count = max(1, math.ceil((b - a).length / max_len))
        out.extend(a.lerp(b, k / count) for k in range(count))
    if not closed:
        out.append(points[-1])
    return out


def quarter_round(d, span, loss):
    """Width loss of a quarter-ellipse round (span in units, loss in mm) at distance d from the edge."""
    if d >= span:
        return 0.0
    t = 1.0 - d / span
    return loss * (1.0 - math.sqrt(max(0.0, 1.0 - t * t)))


def plane_fit(points, values):
    """Least-squares plane through (point, value) samples, solved in centred double precision
    (mathutils matrices are single precision and lose the fit at concept coordinates ~700)."""
    n = len(points)
    cu, cv, cw = sum(q.x for q in points) / n, sum(q.y for q in points) / n, sum(values) / n
    du = [q.x - cu for q in points]
    dv = [q.y - cv for q in points]
    dw = [w - cw for w in values]
    suu, svv, suv = sum(x * x for x in du), sum(y * y for y in dv), sum(x * y for x, y in zip(du, dv))
    suw, svw = sum(x * w for x, w in zip(du, dw)), sum(y * w for y, w in zip(dv, dw))
    det = suu * svv - suv * suv
    ka = (suw * svv - svw * suv) / det
    kb = (svw * suu - suw * suv) / det
    return lambda p: cw + ka * (p.x - cu) + kb * (p.y - cv)


# ------------------------------------------------------------ the molded lower

# v0.2 (the Klali family's KG-22 grip, ../README.md section 2): below its datum G0 the grip is the family's rifle module,
# built from klali_family's numbers: a 22.0-degree axis (front strap and backstrap parallel), 47.0 deep and 30.0 wide
# with flat flanks and R8 / R6 corners, 88.0 from G0 to the heel cap's bottom face (the 6.0 cap square to the axis at
# s 82-88), and the web point W0 70.0 from the trigger face F. G0 slides fore and aft at the guard junction's height
# until that reach is exact (kf.grip_datum); the front strap moves about 25 mm back from r15's 30-degree grip and the
# guard bar runs back to it with the R8 side-view fillet. r01-r15's affine concept fit (grip_fit), the 13.166-degree
# chevron bottom and the egg section are gone.
# Grip frame (n, s) mm, as kf: s down the front strap from G0, n back across the grip.
TRIGGER_F = (-0.25, -49.225)                  # the trigger face point F (x, z mm): the item's `trigger` attachment
Z_G0 = -81.2                                  # the guard junction's height (the family README, section 1)
G0_MM = kf.grip_datum(TRIGGER_F, Z_G0)        # (-25.18, -81.2)
GRIP_A = Vector((math.sin(math.radians(kf.GRIP_RAKE_DEG)), math.cos(math.radians(kf.GRIP_RAKE_DEG))))   # down the strap
GRIP_O = Vector((U0 - G0_MM[0] / S, V0 - G0_MM[1] / S))      # G0 in concept units
GRIP_N = Vector((GRIP_A.y, -GRIP_A.x))       # across the grip, front strap -> backstrap
GRIP_D = kf.GRIP_DEPTH
GRIP_SPLIT_S = kf.GRIP_LENGTH["rifle"] - kf.CAP_HEIGHT       # 82.0: the heel cap's split, square to the axis
GRIP_BOTTOM_S = kf.GRIP_LENGTH["rifle"]                      # 88.0: the cap's bottom face
STRAP_RUN_OUT = (-2.0, 8.0)                    # the bar's R3 edge runs out down the strap fillet over these s (mm)
WEB_FILLET = 10.0                             # the backstrap's concave side-view round into the beavertail (>= kf.WEB_FILLET_MIN)
BACK_ROUND_IN = (-12.0, 10.0)                 # above W0 the R6 back corners come in over s -12..-2 (the tang stays full width)
FRONT_ROUND_IN = (-4.0, 10.0)                 # the R8 front corners come in over s -4..6, round the strap fillet (the post behind the opening
                                              # stays full width; the guard region's saddle carries the bar into it)


def grip_local(p):
    """(n, s) concept units: n behind the front-strap line, s down the grip from G0."""
    d = p - GRIP_O
    return d.dot(GRIP_N), d.dot(GRIP_A)


def _pt(p):
    return f"{p.x:.3f} {p.y:.3f}"


def _path(text, fit):
    """Re-emit an absolute M/L/H/V/Q/Z path with every point mapped through fit."""
    tokens = re.findall(r"[MLHVQZ]|-?\d*\.?\d+", text)
    out, cur, cmd, i = [], Vector((0, 0)), None, 0
    num = lambda k: float(tokens[k])
    while i < len(tokens):
        tok = tokens[i]
        if tok in "MLHVQZ":
            cmd = tok
            i += 1
            if cmd == "Z":
                out.append("Z")
            continue
        if cmd in ("M", "L"):
            cur = Vector((num(i), num(i + 1)))
            out.append(cmd + _pt(fit(cur)))
            cmd = "L"
            i += 2
        elif cmd == "Q":
            c, cur = Vector((num(i), num(i + 1))), Vector((num(i + 2), num(i + 3)))
            out.append(f"Q{_pt(fit(c))} {_pt(fit(cur))}")
            i += 4
        elif cmd == "H":
            cur = Vector((num(i), cur.y))
            out.append("L" + _pt(fit(cur)))
            i += 1
        else:
            cur = Vector((cur.x, num(i)))
            out.append("L" + _pt(fit(cur)))
            i += 1
    return "".join(out)


def ns_pt(n, s):
    """Concept point of grip-frame coordinates (n, s) in mm."""
    return GRIP_O + GRIP_N * (n / S) + GRIP_A * (s / S)


def to_ns(q):
    n, s = grip_local(q)
    return Vector((n * S, s * S))


def section_half_width(n, face=None, back=1.0, front=1.0):
    """KG-22 section half-width (mm) at depth n (mm): flat flanks at kf.GRIP_WIDTH / 2, an R8 front corner from the front
    strap's flat face (half-width `face`, the module's 7.0 unless the guard bar blends in above G0) and an R6 back corner
    to the backstrap's 18 mm face; `back` and `front` scale the corners in (0 above the module: the tang and the
    post behind the guard opening keep the full width)."""
    hw, rf, rb = kf.GRIP_WIDTH / 2, kf.GRIP_R_FRONT, kf.GRIP_R_BACK
    face = hw - rf if face is None else face
    if n < rf:
        e = math.sqrt(max(0.0, 1.0 - ((rf - max(0.0, n)) / rf) ** 2))
        return hw + (face + (hw - face) * e - hw) * front
    if n > GRIP_D - rb:
        t = min(n, GRIP_D) - (GRIP_D - rb)
        sec = hw - rb + rb * math.sqrt(max(0.0, 1.0 - (t / rb) ** 2))
        return hw + (sec - hw) * back
    return hw


def _section_excess():
    """3D-minus-planar arc length (mm) round the section's upper half from the front-strap face to depth n, sampled every
    0.05 mm (the grip chart's V)."""
    step = 0.05
    ns_ = [k * step for k in range(int(GRIP_D / step) + 1)]
    acc = [0.0]
    for a, b in zip(ns_, ns_[1:]):
        acc.append(acc[-1] + math.hypot(b - a, section_half_width(b) - section_half_width(a)) - (b - a))
    return step, acc


SECTION_EXCESS = _section_excess()


def section_excess(n):
    step, acc = SECTION_EXCESS
    x = max(0.0, min(GRIP_D, n)) / step
    j = min(int(x), len(acc) - 2)
    return acc[j] + (acc[j + 1] - acc[j]) * (x - j)


def _arc(a, corner, b, radius, segs):
    """A circular side-view fillet (radius in concept units) at `corner` between the lines a -> corner -> b: its points
    from the tangent on the first line to the tangent on the second."""
    d1, d2 = (corner - a).normalized(), (b - corner).normalized()
    turn = math.acos(max(-1.0, min(1.0, d1.dot(d2))))
    t = radius * math.tan(turn / 2)
    s1 = corner - d1 * t
    left = d1.x * d2.y - d1.y * d2.x > 0
    nrm = Vector((-d1.y, d1.x)) if left else Vector((d1.y, -d1.x))
    c = s1 + nrm * radius
    a0 = math.atan2(s1.y - c.y, s1.x - c.x)
    sweep = turn if left else -turn
    return [c + Vector((math.cos(a0 + sweep * k / segs), math.sin(a0 + sweep * k / segs))) * radius for k in range(segs + 1)]


BEAVERTAIL_FOOT = Vector((936.0, 350.0))      # where the beavertail's underside turns down into the web (r15's notch start)


def _web_arc():
    """The web: the beavertail's underside runs straight from its foot to a corner on the backstrap line above W0, placed
    so the WEB_FILLET round's tangent on the backstrap is W0 itself (s 0): the backstrap is straight over the module."""
    lo, hi = -30.0, 0.0
    for _ in range(80):
        sc = (lo + hi) / 2
        c = ns_pt(GRIP_D, sc)
        d1 = (c - BEAVERTAIL_FOOT).normalized()
        turn = math.acos(max(-1.0, min(1.0, d1.dot(GRIP_A))))
        lo, hi = (sc, hi) if -sc > WEB_FILLET * math.tan(turn / 2) else (lo, sc)
    c = ns_pt(GRIP_D, (lo + hi) / 2)
    return _arc(BEAVERTAIL_FOOT, c, c + GRIP_A * 20.0, WEB_FILLET / S, 8)


WEB_ARC = _web_arc()
# the heel cap's split (b0 rear, b1 front), square to the axis: the outline is cut there and the cap takes over
GRIP_BOTTOM = (ns_pt(GRIP_D, GRIP_BOTTOM_S), ns_pt(0.0, GRIP_BOTTOM_S))

# r03 guard (A3, F1, F3): the real through-opening 50 x 23 mm with its top at v 355 and the
# rear wall at u 824 at mid-height (30 deg slant), so the trigger has room behind it; a 12 mm
# bar (bottom z -79.8 mm, v 405) on the concept's flat underside, swept into the front strap by
# one R8 side-view fillet; the guard's front face follows the concept's slope (u 707-719).
# v0.2 (the family's controls standard KC-1, kf.guard_opening): the opening is placed from F, 23.0 high (top F + 10.0,
# bottom F - 13.0) and 46.0 long at F's height, its front wall square to the bore at F + 24.0 and its rear wall parallel
# to the 22-degree grip axis through F - 22.0 (r03-r15: 50 x 23, top v 355, rear wall 30 deg). It rises 5.6 mm; the bar
# below it keeps the lower's own underside (v 405) back to G0, so it is 17.6 thick.
_F_U, _F_V = U0 - TRIGGER_F[0] / S, V0 - TRIGGER_F[1] / S
OPENING_TOP = _F_V - kf.GUARD_OPENING_TOP / S
OPENING_BOTTOM = _F_V - kf.GUARD_OPENING_BOTTOM / S
OPENING_FRONT = _F_U - kf.guard_front_x(0.0) / S
OPENING_REAR = tuple(_F_U - kf._guard_wall_x(kf.GUARD_OPENING_REAR, z) / S
                     for z in (kf.GUARD_OPENING_TOP, kf.GUARD_OPENING_BOTTOM))   # rear wall at the top and bottom (22 deg)
OPENING_RADII = tuple(r / S for r in kf.GUARD_OPENING_RADII)   # top-front, top-rear, bottom-rear, bottom-front
BAR_BOTTOM, STRAP_FILLET = 405.0, 8.0 / S
FRAME_TOP = V0 - 0.4 / S                     # hidden top 0.4 mm inside the housing (r02: 1.0 mm)


def _strap_fillet():
    """v0.2: the guard bar's flat underside (v 405) runs back to the KG-22 front strap and turns down it with one R8
    side-view fillet (kf.STRAP_TOP_FILLET). The bar's underside sits 1.4 mm above G0's height, so the fillet's corner
    is 1.5 mm up the strap line from G0 and its tangent on the strap 3.9 mm below G0 (G0 stays the module's datum)."""
    t0 = (GRIP_O.y - BAR_BOTTOM) / GRIP_A.y
    corner = GRIP_O - GRIP_A * t0
    arc = _arc(corner + GRIP_A * 30.0, corner, corner - Vector((30.0, 0.0)), STRAP_FILLET, 8)
    return arc, corner


STRAP_ARC, STRAP_CORNER = _strap_fillet()
STRAP_END, BAR_END = STRAP_ARC[0], STRAP_ARC[-1]
BAR_RUN = (BAR_END, Vector((742.0, 405.0)))      # r06 (LOW-06): the guard bar's flat underside
LIP_FILLET = 4.0                             # concave corner where the underside meets the lip block
GUARD_FRONT_DEG = 30.0                        # r07 (P7)'s guard-front plane, kept at 30.0 deg (the guard is unchanged in v0.2)


def _guard_front():
    """r07 (P7): the straight guard front turned 0.26 deg about the paddle's station (7.5 mm down it from
    its bottom end) to 30.0 deg from vertical (r07-r15: parallel to the 30-degree front strap)."""
    a0, a1 = Vector((719.0, 392.0)), Vector((707.0, 371.0))
    t = (a1 - a0).normalized()
    pivot = a0 + t * (7.5 / S)
    d = Vector((-math.sin(math.radians(GUARD_FRONT_DEG)), -math.cos(math.radians(GUARD_FRONT_DEG))))
    return pivot - d * (7.5 / S), pivot + d * ((a1 - a0).length - 7.5 / S)


GUARD_FRONT = _guard_front()
# v0.2: the grip part of the side outline is the KG-22 module (the web round, the straight backstrap to the cap's bottom,
# the cap's bottom square to the axis, the straight front strap and the strap fillet into the bar); the outline is cut
# at the cap's split (FrameDesign) and the separate heel cap takes over below it.
FRAME_PATH = (f"M220 {FRAME_TOP:.3f}H1008V321Q1008 334 995 338L959 342Q945 344 936 350"
              + "".join(f"L{_pt(q)}" for q in WEB_ARC[1:])
              + f"L{_pt(GRIP_BOTTOM[0])}L{_pt(GRIP_BOTTOM[1])}"
              + "".join(f"L{_pt(q)}" for q in STRAP_ARC)
              + f"H742Q725 405 {_pt(GUARD_FRONT[0])}L{_pt(GUARD_FRONT[1])}Q703 359 698.5 359H584"
              f"L575 346H451Q429 346 413 335L390 320Q382 315 372 315H241Q229 315 224 307L218 298"
              f"Q216 291 220 {FRAME_TOP:.3f}Z")
# r10 (grip family): the concept's grip field (GRIP_FIELD_PATH through grip_fit, r01-r09) is replaced by the K-09-language
# panel on the grip's datums (family_panel below; reviews/grip-family-design.md, user-approved).
# The concept's dark top band (v 287-297 behind u 451, 295 ahead of u 430).
BAND_PATH = "M200 280L200 295H430Q440 297 451 297H1020V280Z"
# A10: the concept's fore-frame crease, a 0.5 mm step (45-degree bevel) below the line.
CREASE_PATH = "M214 308H368Q384 308 393 315L421 332Q434 340 454 340H571"
CREASE_STEP, CREASE_BEVEL, CREASE_FADE = 0.5, 0.5 / S, (553.0, 571.0)
# Guard narrowing (A3, A4): one region (the bar under the opening, its rear root and a slanted
# front edge across the guard's front block) with a single signed-distance ramp, so the 36 mm
# front root tapers to the 15 mm bar along designed contour loops.
# v0.2: the region's rear edge runs from inside the opening down to the KG-22 front strap below the bar (r03-r15: to the
# 30-degree strap 25 mm further forward), so the 15 mm bar runs back under the opening's rear post to G0 and its saddle
# into the grip sits round the strap fillet, as before.
def _strap_u(v):
    return GRIP_O.x + (v - GRIP_O.y) * GRIP_A.x / GRIP_A.y


# v0.2 (KC-1): the top edge stays 11.8 units above the opening's bottom (r15's v 376 for 387.8), inside the opening, and
# its rear end 8 units ahead of the rear wall (as r15's), so the rear edge crosses the opening's bottom ahead of its corner.
_REGION_TOP_V = OPENING_BOTTOM - 11.8
_REGION_REAR_U = OPENING_REAR[0] + (OPENING_REAR[1] - OPENING_REAR[0]) * (_REGION_TOP_V - OPENING_TOP) / (OPENING_BOTTOM - OPENING_TOP) - 8.0
GUARD_REGION = [Vector(p) for p in ((OPENING_FRONT - 6.0, _REGION_TOP_V), (_REGION_REAR_U, _REGION_TOP_V),
                                    (_strap_u(414.0), 414.0), (_strap_u(440.0) - 26.0, 440.0), (721.0, 432.0))]
GUARD_RAMP = 7.0
# r05 (R2): the bar-to-grip saddle's ramp is 14 units each side (r04: 7), so its concave foot and
# convex shoulder are about R5 instead of R2 and the highlight spreads; the ramp keeps r04's 7 units
# within 8 units of the region's top edge (the opening's rear wall), blending over the next 6.
GUARD_RAMP_SADDLE = 14.0


def guard_ramp(p):
    a, b = GUARD_REGION[0], GUARD_REGION[1]
    t = clamp01((p.x - a.x) / (b.x - a.x))
    d_top = (p - Vector((a.x + (b.x - a.x) * t, a.y))).length
    return GUARD_RAMP + (GUARD_RAMP_SADDLE - GUARD_RAMP) * smoother((d_top - 8.0) / 6.0)


# r05 (R1): ahead of the opening (u <= 752) the 36 -> 15 mm taper is its own field instead of the
# region's ramp, so it finishes ahead of the opening's front edge: the bar width holds below the
# opening's bottom-front corner (z <= -62.76) and behind x 37 (4 mm of flat flank ahead of the
# edge break), and the full width returns 19 mm away from that quarter plane (a 16 mm linear run
# plus 3 mm cosine blends: at most 1/16 of the 10.3 mm drop per mm, 33 deg on the flank). Along the
# opening's front wall the taper rises straight up the wall (iso-lines square to it), so that edge
# keeps one constant break. r04's region ramp crossed the edge at a glancing angle (topology N1).
# Rows: four through each blend (facet steps under 15 degrees) and two across the linear run (a
# plane below the corner, a cone around it), so its triangles stay short enough that the shading
# shows no radial lines along the cone's 22.5-degree rulings.
OPENING_FRONT_X = (U0 - OPENING_FRONT) * S   # v0.2: 23.75 (r03-r15: 30.8); the taper keeps r05's 6.2 mm ahead of it
TAPER_X, TAPER_Z, TAPER_L, TAPER_B = OPENING_FRONT_X + 6.2, (V0 - (OPENING_BOTTOM - OPENING_RADII[3])) * S, 19.0, 3.0
TAPER_ROWS = (0.0, 0.75, 1.5, 2.25, 3.0, 7.33, 11.67, 16.0, 16.75, 17.5, 18.25, 19.0)


def taper_fraction(d):
    """Bar-width fraction at distance d (mm) from the taper's bar quarter plane."""
    L, b = TAPER_L, TAPER_B
    s = 1.0 / (L - b)
    if d <= 0.0:
        return 1.0
    if d >= L:
        return 0.0
    if d <= b:
        done = s * (d / 2 - b / (2 * math.pi) * math.sin(math.pi * d / b))
    elif d <= L - b:
        done = s * (b / 2 + d - b)
    else:
        y = L - d
        done = 1.0 - s * (y / 2 - b / (2 * math.pi) * math.sin(math.pi * y / b))
    return 1.0 - done


def taper_distance(p):
    x, z = (U0 - p.x) * S, (V0 - p.y) * S
    return math.hypot(max(0.0, x - TAPER_X), max(0.0, z - TAPER_Z))


def taper_rows():
    """Iso-distance rows of the taper (concept units): up the bar's front, a quarter arc in four
    22.5-degree steps, then square across to the opening's front wall."""
    rows = []
    to_uv = lambda x, z: Vector((U0 - x / S, V0 - z / S))
    for d in TAPER_ROWS:
        pts = [to_uv(TAPER_X + d, z) for z in (-86.0, -80.0, -74.0, -68.0)]
        pts += [to_uv(TAPER_X + d * math.cos(math.radians(a)), TAPER_Z + d * math.sin(math.radians(a)))
                for a in ((0.0, 22.5, 45.0, 67.5, 90.0) if d > 0 else (0.0,))]
        pts += [to_uv(x, TAPER_Z + d) for x in (TAPER_X - 3.0, OPENING_FRONT_X - 1.8)]
        rows.append(densify(pts, 6.0, closed=False))
    return rows


# v0.2 (KG-22): the grip's parting line is square to the axis at s 7 (kf: 3 above the panel's top edge), across the whole
# module from the front strap to the backstrap (r10-r15: s 8.37 to SEAM_B on the beavertail notch).
GRIP_PARTING_S = kf.PANEL_TOP_S["rifle"] - 3.0
SEAM_A, SEAM_B = ns_pt(0.0, GRIP_PARTING_S), ns_pt(GRIP_D, GRIP_PARTING_S)     # ends of the grip parting line
# The grip zone (the grip's width field takes over inside it, H_GRIP ramp): r15's zone moved back with the front strap
# behind the opening's rear post, its top on r15's heights under the bolt release's fence.
GRIP_ZONE_PATH = (f"M{_strap_u(401.0) - 43.0:.3f} 441.7L{_strap_u(401.0):.3f} 401.0L845.0 401.9L860.0 376.6L868.0 375.7"
                  f"L{_pt(SEAM_B)}L990 395L990 640L{_strap_u(401.0) - 43.0:.3f} 640Z")
GRIP_FRONT_PATH = f"M{_pt(STRAP_END)}L{_pt(ns_pt(0.0, GRIP_SPLIT_S))}"
GRIP_BACK_PATH = f"M{_pt(ns_pt(GRIP_D, 0.0))}L{_pt(ns_pt(GRIP_D, GRIP_SPLIT_S))}"   # W0 to the split: straight


# r10 (grip family): the K-09 grip language; v0.2: on the KG-22 module's own datums (kf.panel_corners("rifle"), the strip
# at kf.strip_line_n(), the emblem at kf.emblem_origin("rifle")), in the grip frame (n, s) mm.
PANEL_RADII = kf.PANEL_RADII                 # P1 top-front, P2 shoulder, P3 rear-bottom, P4 and P5 the clip's ends
PANEL_WALL = kf.PANEL_WALL_RUN               # recess wall run (mm): 45 deg for the 0.8 depth
STRIP_GAP = kf.STRIP_GAP                     # flush polymer rib between the panel's recess edge and the wrap strip (mm)
EMBLEM_LENGTH = kf.EMBLEM[0]                 # GRIP_MARK at a uniform scale, its origin kf.emblem_origin("rifle")


def _meet(p, d, q, e):
    den = d.x * e.y - d.y * e.x
    return p + d * (((q - p).x * e.y - (q - p).y * e.x) / den)


def grip_datums():
    """(n, s) mm lines: the backstrap (point, unit direction down it), the heel-cap split (point, unit direction rearward)
    and its unit normal toward the grip (up). v0.2: all square to or along the KG-22 axis."""
    return ((Vector((GRIP_D, 0.0)), Vector((0.0, 1.0))), (Vector((GRIP_D, GRIP_SPLIT_S)), Vector((1.0, 0.0))),
            Vector((0.0, -1.0)))


def family_panel_corners():
    """P1-P5 (n, s mm) of the dotted panel's recess edge before the fillets: kf.panel_corners("rifle")."""
    return [Vector(q) for q in kf.panel_corners("rifle")]


def fillet_mm(poly, radii, segs, edge_parts):
    """Exact circular fillets on a closed (n, s) mm polygon: corner i an arc of radius radii[i] in segs[i] pieces, and the
    straight run after it in edge_parts[i] equal pieces (so a loop and its inset share one point structure)."""
    arcs = []
    n = len(poly)
    for i in range(n):
        a, p, b = poly[i - 1], poly[i], poly[(i + 1) % n]
        d1, d2 = (p - a).normalized(), (b - p).normalized()
        turn = math.acos(max(-1.0, min(1.0, d1.dot(d2))))
        r = radii[i]
        tangent = r * math.tan(turn / 2)
        s1 = p - d1 * tangent
        left = d1.x * d2.y - d1.y * d2.x > 0
        normal = Vector((-d1.y, d1.x)) if left else Vector((d1.y, -d1.x))
        centre = s1 + normal * r
        a0 = math.atan2(s1.y - centre.y, s1.x - centre.x)
        sweep = turn if left else -turn
        arcs.append([centre + Vector((math.cos(a0 + sweep * k / segs[i]), math.sin(a0 + sweep * k / segs[i]))) * r
                     for k in range(segs[i] + 1)])
    out = []
    for i in range(n):
        out += arcs[i]
        a, b = arcs[i][-1], arcs[(i + 1) % n][0]
        out += [a.lerp(b, k / edge_parts[i]) for k in range(1, edge_parts[i])]
    return out


def panel_structure(corners, radii):
    """Arc pieces (chords about 1.2 mm, at least 2) and straight-run pieces (at most 2.5 mm, so the 0.8 mm wall follows the
    egg's curvature: r10 b4's 6.3 mm runs left 0.25 mm chord sags that kinked its highlight) of the outer panel loop."""
    n = len(corners)
    segs, parts, tangents = [], [], []
    for i in range(n):
        a, p, b = corners[i - 1], corners[i], corners[(i + 1) % n]
        turn = math.acos(max(-1.0, min(1.0, (p - a).normalized().dot((b - p).normalized()))))
        segs.append(max(2, math.ceil(radii[i] * turn / 1.2)))
        tangents.append(radii[i] * math.tan(turn / 2))
    for i in range(n):
        run = (corners[(i + 1) % n] - corners[i]).length - tangents[i] - tangents[(i + 1) % n]
        parts.append(max(1, math.ceil(run / 2.5)))
    return segs, parts


def inset_mm(poly, d):
    """Exact parallel inset of a convex (n, s) polygon: every edge line moved d inward, consecutive lines intersected."""
    n = len(poly)
    ccw = sum(poly[i].x * poly[(i + 1) % n].y - poly[(i + 1) % n].x * poly[i].y for i in range(n)) > 0
    lines = []
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        t = (b - a).normalized()
        inward = Vector((-t.y, t.x)) if ccw else Vector((t.y, -t.x))
        lines.append((a + inward * d, t))
    return [_meet(*lines[i - 1], *lines[i]) for i in range(n)]


def family_panel(inner=False):
    """The panel's recess edge (or, inner, its floor edge PANEL_WALL inside) as a closed concept-unit loop; both loops have
    the same point structure, so the recess wall between them is a strip of quads."""
    corners = family_panel_corners()
    segs, parts = panel_structure(corners, PANEL_RADII)
    radii = list(PANEL_RADII)
    if inner:
        corners = inset_mm(corners, PANEL_WALL)
        radii = [r - PANEL_WALL for r in radii]
    loop = [ns_pt(q.x, q.y) for q in fillet_mm(corners, radii, segs, parts)]
    return [q for i, q in enumerate(loop) if (q - loop[i - 1]).length > 1e-6]


def family_strip_line():
    """The wrap strip's edge (n, s mm): parallel to the backstrap at kf.strip_line_n() (STRIP_GAP behind the panel's rear
    edge), from the parting line to the heel-cap split."""
    n = kf.strip_line_n()
    return Vector((n, GRIP_PARTING_S)), Vector((n, GRIP_SPLIT_S))
MOUTH_PATH = "M575 346L584 359H698.5"
UNDER_RUN = (Vector((372, 315)), Vector((241, 315)))        # straight underside of the lower front
MID_RUN = (Vector((575 - LIP_FILLET * 0.525, 346)), Vector((451, 346)))   # underside behind the S-step
MOUTH_RUN = (Vector((698.5, 359)), Vector((584, 359)))      # magazine-well mouth
GUARD_FRONT_RUN = GUARD_FRONT             # r04 (A4): straight guard front, holds the paddle pocket
PADDLE_POCKET = (2.0, 13.0, 7.0, 2.0)                       # along the run (mm), half-width, depth
QC_MARK = (388.0, 303.5)

# Half-widths (mm) from the reference packet: frame 36 at the magazine well and front, 32 at the
# grip top, lip flaring to 41; guard 15; grip egg 31.6 outside the panels, 30 across them.
# v0.2 (KC-1): the bar is 16.0 wide (r03-r15: 15.0)
W_FRONT, W_REAR, W_BAND_STEP, W_GUARD, FLARE = 18.0, 16.0, 0.8, kf.GUARD_BAR[0] / 2, 2.5
# v0.2 (KG-22): the grip's section is section_half_width (flat flanks at 15.0, R8 / R6 corners; r05-r15: the egg,
# W_GRIP 15.8 with 4.0 / 3.5 strap faces).
# r06 (GRP-02): backstrap grooves, K-09 language: count, width and pitch along the grip axis (mm),
# depth below the strap (mm) and the land (mm) left at each side of the strap.
# v0.2 (KG-22, kf.GROOVES): 6 grooves, 2.0 wide, 1.0 deep at a 7.0 pitch, square to the backstrap at kf.groove_stations
# ("rifle") (r10-r15: 5 at 8.0). Each is a notch in the side outline with the field shifted in by its depth, so it
# crosses the 18 mm flat backstrap face whole and runs out over GROOVE_WRAP[1] on the R6 corners.
BACKSTRAP_GROOVES = (kf.GROOVES["count"], kf.GROOVES["width"], kf.GROOVES["pitch"], kf.GROOVES["depth"], 0.0)
GROOVE_FLOOR = 0.55            # half-width of the grooves' floor (mm); the walls run from 0.55 to 1.0 (66 deg)
GROOVE_WRAP = (kf.GROOVES["half_span"], 1.0)   # the family's half-span (|y| mm; met at the face's edge) and end run-out (mm)
GROOVE_BAND = (2.0, 1.0, 0.6)  # the grooves' grid: land beyond the end grooves, column spacing on lands, row arc step (mm)
# r06 (LOW-06): transverse grip ribs under the guard bar: centres (mm along the bar from its rear end),
# width, proud, half-length (mm).
BAR_RIBS, BAR_RIB = (10.75, 16.75, 22.75), (1.5, 0.6, 4.2)
FLARE_SPAN = (13.0, 9.0)       # lip flare height (units) at the front and rear of the well
H_GRIP = 12.0                  # grip ramp half-width (units)
PANEL_DEPTH = kf.PANEL_RECESS
GRIP_CHART_AXIS = Vector((GRIP_A.x, 0.0, GRIP_A.y)).normalized()   # world, up the straight front strap
GRIP_CAP_H = kf.CAP_HEIGHT     # GRP-01 heel cap height (mm), along the axis
# r10 (grip family): the F7 front strip (STRIP_WIDTH, STRIP_LENGTH, r03-r09) and its edge groove are gone; the whole grip
# shell is frame polymer (slot 0) with a K-09-language dotted panel and wrap strip (slot 1).
PARTING = (0.6, 0.5)           # grip parting-line groove half-width and depth (mm)
# Y2K (kf.Y2K_ROUNDS["k24"], "lower molded edges"): the molded R2.0 goes to R2.5
# KC-1: the bar's section has R3 bottom corners (r03-r15: R2.5 on the guard front and bar)
EDGE_MOLDED = (2.5 / S, 2.5, 1.0) if Y2K else (2.0 / S, 2.0, 1.0)
EDGE_GUARD = (kf.GUARD_BAR_BOTTOM_ROUND / S, kf.GUARD_BAR_BOTTOM_ROUND, 1.0)
EDGE_LIP, EDGE_HAND = (1.5 / S, 1.5, 1.0), (2.0 / S, 2.0, 1.0)   # r04: R2 hand edges (r03 R3)
EDGE_GRIP_PERIMETER = (1.0, 0.0, 1.0)        # the grip's perimeter: the egg field supplies the round (extent in units)
OPENING_EDGE = (kf.GUARD_OPENING_EDGE / S, kf.GUARD_OPENING_EDGE, 0.0)   # KC-1: 0.8 x 45 deg (r03-r15: R2)
# well opening half-span (mm) and depth (units): 0.5 mm side gap round the 26 mm magazine. r12 (M1): the pocket runs on up
# as a dark shaft on the same walls to z -0.6, 1.0 mm under the lower's hidden top (z 0.4) (r02-r11: 7 mm, its floor at
# z -40.6), so the magazine's body rises inside the well to its feed lips
MAG_POCKET = (13.5, 47.0 / S)  # the lip (MOUTH_PATH, v 359: z -47.6) to z -0.6
# r13 (the r13 brief's addendum, generated/r13/design/magazine-r13-drawing view G): the empty well reads as a molded well,
# not a box. Its opening is 0.5 mm larger all round with a 0.8 x 45 deg chamfer down to the walls where r12 had them
# (0.3 mm inside r12's opening, so the magazine's 0.2 / 0.4 / 0.5 mm clearances stay), polymer walls for 15 mm, then
# r12's dark shaft to z -0.6. In the left wall, the magazine catch's tip (x 75.5-83.5, z -38.6..-35.6, in line with the
# magazine's notch) stands 0.1 mm proud in a dark 10 x 5 mm window; at the rear left top, under the shaft's roof, the bolt
# catch's lower leg (r05 mechanism 8: the catch on the left at the well's rear top, pivot along X at z -6, its internal
# tab lifted by the follower): x 70.5-80.5, |y| 11.0 to the wall, z -2.6 to the roof, a 1.0 mm chamfer on its front toe,
# 0.9 mm or more above the magazine's top edge round at rest (the lips keep 2.1 mm off it).
WELL_FLARE = (0.5, 0.8)
# r15 (the r15 brief, the K-86 r05 F3 treatment; it supersedes the r13 review's accepted dark shaft for family consistency):
# the polymer walls run from the mouth 47 mm up to z -0.6 (r13-r14: 15 mm, then a dark shaft to a dark roof there), a
# 0.6 mm recess-shadow band above them is the parting line under the upper housing, and the shaft runs on without a roof
# through the lower's hidden top to z +0.3, inside the housing (WELL_TOP), so the housing's underside (z 0, its own finish)
# closes the shaft round a feed window up into the receiver (FEED_WINDOW), where the bolt carrier's underside stands
WELL_POLY, WELL_TOP = MAG_POCKET[1] * S, 47.9          # depths above the lip (z -47.6): polymer to z -0.6, the top z +0.3
CATCH_TIP = (75.5, 83.5, -38.6, -35.6, 0.1)            # x, z extents, proud of the wall
# r14 (F5): the tip stands in a dark pocket 1.2 mm deep in the wall, 0.5 mm clear round it (r13: a dark frame 0.05 mm proud
# of the wall); its face stays at |y| 13.1, so the magazine keeps its 0.10 mm
CATCH_WINDOW = (75.0, 84.0, -39.1, -35.1, 1.2)          # x, z extents, depth into the wall
BOLT_CATCH_LEG = (70.5, 80.5, -2.6, 11.0, 1.0)         # x, bottom z, inner |y|, toe chamfer
# r08 (N7): one 32 x 7 mm M-LOK slot on the underside and the right flank, centres x +356.5 / +316.5 on both
# (r01-r07: 30 mm underside slots and 32 mm right slots, centres 1 mm apart).
MLOK = tuple((U0 - (xc + 16.0) / S, U0 - (xc - 16.0) / S) for xc in (356.5, 316.5))    # u extents
MID_MLOK = ((6.3, 38.3), (46.3, 78.3))     # UND-01: two more 32 mm slots on the underside behind the step (mm)
# r07 (LOW-03, option c): the slot nearest the magazine well becomes the support-hand panel: 30 x 26 mm
# (along x by across y), 0.5 mm deep, centred on the slot's station and the centre plane, its floor a
# grip-panel (slot 1) stipple field inside a 1.5 mm smooth border; the other slot keeps its 40 mm pitch.
MID_PANEL = (22.3, 30.0, 26.0, 0.5, 1.5, 2.0)    # station (mm along the run), length, width, depth, border, corner R
RIGHT_MLOK = (MLOK[0], MLOK[1], (297.0, 307.0))   # RLO-01: right flank pair (u ranges, v range)
MLOK_HALF, MLOK_DEPTH = 3.5, 3.5
MLOK_R = MLOK_HALF if Y2K else 2.38          # Y2K: full pill ends (r01-r15: R2.38)
QD_FRONT_U = 252.5
QD_FLANGE_R, QD_RING_R, QD_HOLE_R, QD_DEPTH = 6.5, 5.6, 4.75, 7.0   # 13 mm cup for a 9.5 mm stud
FENCE_IN, FENCE_OUT, FENCE_H = -0.9, -3.4, 1.3    # raised fence round the bolt-release button


def qd_cup():
    """Sling socket stages: a steel cup with a flat ring, a chamfered rim and a dark bore."""
    ring, edge = QD_FLANGE_R - QD_RING_R, QD_FLANGE_R - QD_HOLE_R
    return [(0.0, 0.0, METAL), (ring, 0.0, METAL), (edge, 0.6, METAL), (edge, 2.2, SHADOW), (edge, QD_DEPTH, SHADOW)]


def qd_socket(centre_mm):
    loop = [Vector((centre_mm.x + QD_FLANGE_R * math.cos(k * math.tau / ROUND_HEAD_SEGS),
                    centre_mm.y + QD_FLANGE_R * math.sin(k * math.tau / ROUND_HEAD_SEGS))) for k in range(ROUND_HEAD_SEGS)]
    return {"loop": loop, "stages": qd_cup(), "floor": SHADOW}


def well_wall_normals(stages, to3d):
    """r15 (flat-face hygiene, the K-86 r05 F5 treatment): analytic shading normals of the magazine well's walls and its
    mouth chamfer, keyed on their vertices (Mesh.key). On a straight run of the wall loop a vertex takes the run's own
    normal (the corner rounds' tangent vertices included), so the wall flats carry no bleed from the rounds; the rounds'
    inner wall vertices keep Blender's normals (their 30 deg facet edges stay split, as in r14). The chamfer's normals
    lean 45 deg down from the wall's, a round's inner vertices on the bisector (its radius). Each vertex gets a list of
    candidate normals; set_field_normals gives a corner the candidate within 30 deg of its face."""
    wall = stages[2][0]
    ccw = signed_area(wall) > 0
    n = len(wall)
    ex = (to3d(Vector((10.0, 0.0)), 1.0) - to3d(Vector((0.0, 0.0)), 1.0)).normalized()
    ey = (to3d(Vector((0.0, 10.0)), 1.0) - to3d(Vector((0.0, 0.0)), 1.0)).normalized()
    ez = (to3d(Vector((0.0, 0.0)), 11.0) - to3d(Vector((0.0, 0.0)), 1.0)).normalized()   # up into the receiver

    def seg_normal(a, b):
        t = (b - a).normalized()
        return Vector((-t.y, t.x)) if ccw else Vector((t.y, -t.x))

    def straight(a, b):
        d = b - a
        return abs(d.x) < 1e-5 * d.length or abs(d.y) < 1e-5 * d.length

    flat, chamfer = [], []
    for k in range(n):
        a, p, b = wall[k - 1], wall[k], wall[(k + 1) % n]
        if straight(a, p):
            q = seg_normal(a, p)
        elif straight(p, b):
            q = seg_normal(p, b)
        else:
            q = None
        w = (ex * q.x + ey * q.y).normalized() if q is not None else None
        flat.append(w)
        if w is None:
            m = seg_normal(a, p) + seg_normal(p, b)
            w = (ex * m.x + ey * m.y).normalized()
        chamfer.append((w - ez).normalized())
    table = {}
    for i, (loop, depth, _) in enumerate(stages):
        if len(loop) != n:
            raise ValueError("well stages must share one point count")
        for k, q in enumerate(loop):
            cands = ([chamfer[k]] if i <= 1 else []) + ([flat[k]] if i >= 1 and flat[k] is not None else [])
            if cands:
                table.setdefault(Mesh.key(to3d(q, depth)), cands)
    return table


def slot_spec(s0, s1, half, depth, rim=0.3, mat=SHADOW, rim_mat=None, radius=1.2, corner=3, spacing=4.0):
    loop = densify(rounded_rect(s0, -half, s1, half, radius, corner=corner), spacing)
    return {"loop": loop, "stages": [(0.0, 0.0, rim_mat if rim_mat is not None else mat), (rim, rim, mat),
                                     (rim, depth, mat)], "floor": mat}


# r07 (P13, clean industrial design): the bolt release is a symmetric elongated hexagon, 21.0 x 12.4 mm,
# long axis level (parallel to the parting plane, the guard top and the squared selector), 60-degree end
# facets, centre (-47.9, -44.3) mm (r01-r06: the concept's irregular hexagon, no pair of opposite sides
# parallel, its long axis about 11.7 deg). The fence stays a uniform offset of the button.
# r08 (A): centre (-46.0, -46.3), on the selector hub's vertical and 2.0 mm lower, so the lever clears the
# fence by at least 1.5 mm at its 210-degree station (r07: (-47.9, -44.3), the concept's centre).
# v0.3 ("make it all round"): a true-circle button, D12.4 (the hex's height across its flats) on the same centre, 2.7
# proud as before; its fence (FENCE_IN / FENCE_OUT, offsets of the button) becomes a round ring with it.
BOLT_RELEASE_CENTRE, BOLT_RELEASE_HALF = (-46.0, -46.3), (10.5, 6.2)
BOLT_RELEASE_R = BOLT_RELEASE_HALF[1]


def _bolt_release_path():
    (cx, cz), r, n = BOLT_RELEASE_CENTRE, BOLT_RELEASE_R, 48
    pts = [(cx + r * math.cos(math.tau * k / n), cz + r * math.sin(math.tau * k / n)) for k in range(n)]
    return "M" + "L".join(f"{U0 - x / S:.4f} {V0 - z / S:.4f}" for x, z in pts) + "Z"


BOLT_RELEASE_PATH = _bolt_release_path()


def clip_halfplane(poly, origin, normal, keep_above):
    """Sutherland-Hodgman clip of a closed polygon by the line (q - origin).normal = 0."""
    side = lambda q: (q - origin).dot(normal) * (1 if keep_above else -1)
    out = []
    n = len(poly)
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        sa, sb = side(a), side(b)
        if sa >= 0:
            out.append(a)
        if (sa >= 0) != (sb >= 0):
            out.append(a.lerp(b, sa / (sa - sb)))
    return out


class FrameDesign:
    """Width field, constraints and charts of the molded lower (body, guard and grip)."""

    def __init__(self, detail):
        self.detail = detail
        full = parse_path(FRAME_PATH, spacing=4.5, max_straight=9.0)
        # Concave corner where the fore-end underside meets the magazine-well lip block.
        k = min(range(len(full)), key=lambda i: (full[i] - Vector((575, 346))).length)
        round_ = fillet([full[k - 1], full[k], full[k + 1]], [0, LIP_FILLET, 0], segs=4)
        full = full[:k] + round_[1:-1] + full[k + 1:]
        # The hidden top inside the housing keeps every third point (about 18.8 mm apart). r03's
        # filter (round(u) % 30) kept only two points between u 240 and 985, so edges up to 357 mm
        # long fanned 175 mm slivers across the band below them (topology T4).
        top_ids = [i for i, q in enumerate(full) if abs(q.y - FRAME_TOP) < 1e-2 and 240 < q.x < 985]
        drop = set(top_ids) - set(top_ids[::3])
        full = [q for i, q in enumerate(full) if i not in drop]
        # GRP-01: the grip ends 6 mm above its concept bottom, where the separate heel cap takes over.
        b0, b1 = GRIP_BOTTOM
        along = (b1 - b0).normalized()
        up = Vector((along.y, -along.x))
        if up.y > 0:
            up = -up
        self.cap_origin, self.cap_up = b0, up
        self.cap_cut = GRIP_CAP_H / S
        self.grip_outline_full = full
        clipped = clip_halfplane(full, b0 + up * self.cap_cut, up, True)
        # Subdivide only the new cut edge; the hidden top keeps its 60-unit spacing.
        self.outline = []
        for a, b in zip(clipped, clipped[1:] + clipped[:1]):
            on_top = abs(a.y - FRAME_TOP) < 1e-2 and abs(b.y - FRAME_TOP) < 1e-2
            self.outline += [a] if on_top else densify([a, b], 9.0, closed=False)[:-1]
        # r11 (B1): the strip's rim outside the straight backstrap (the notch's turn above it, the rear-bottom round below
        # it), for strip_foot; taken before the grooves notch the outline
        on_cut = lambda q: abs((q - self.cap_origin).dot(self.cap_up) - self.cap_cut) < 1e-3
        self._strip_rim = [(a_, b_) for a_, b_ in zip(self.outline, self.outline[1:] + self.outline[:1])
                           if min(to_ns(a_).x, to_ns(b_).x) > 30.0 and min(to_ns(a_).y, to_ns(b_).y) > -15.0
                           and not (on_cut(a_) and on_cut(b_))]
        self.groove_centres_mm = [(lo + hi) / 2 * S for lo, hi in self.backstrap_intervals()[0]]
        if detail:
            self.outline = self.backstrap_cuts(self.outline)
        self.ccw = signed_area(self.outline) > 0
        self.opening = self.opening_loop()
        self.grip_zone = fillet(parse_path(GRIP_ZONE_PATH, max_straight=1e9), 10.0)
        self.band = parse_path(BAND_PATH, spacing=4.0, max_straight=5.0)
        self.band_inner = offset(self.band, 1.2)
        self.panel = family_panel()
        self.panel_inner = family_panel(inner=True)            # r10: exact 0.8 mm parallel inset (r01-r09: offset 1.6 units)
        bolt = parse_path(BOLT_RELEASE_PATH, max_straight=4.0)
        self.fence_in, self.fence_out = offset(bolt, FENCE_IN), offset(bolt, FENCE_OUT)
        self.fence_rings = [self.fence_in, offset(bolt, FENCE_IN - 0.6), self.fence_out, offset(bolt, FENCE_OUT + 0.6)]
        self.crease = parse_path(CREASE_PATH, spacing=4.0, max_straight=6.0)
        self.crease_line = Polyline(self.crease)
        self.mouth = Polyline(parse_path(MOUTH_PATH, max_straight=4.0))
        self.region = GUARD_REGION
        self.segs = {name: segments(getattr(self, name)) for name in
                     ("grip_zone", "band", "panel", "fence_in", "fence_out", "region")}
        sa, sb = family_strip_line()
        self.strip_ns = (sa, sb)
        self.island, self.seam_lines = self.grip_island()
        self.groove_lines = [Polyline(self.seam_lines[0])]
        b0, b1 = self.backstrap_run()
        self.back_line = (b0, (b1 - b0).normalized())
        self.back_length = (b1 - b0).length * S
        self._outline_grid = SegmentGrid([(self.outline, True)])
        # r11 (B2): smoothed as r09 smoothed them (no chamfer); the chamfer zone is set after (below)
        self.outline_params = smooth_params([self.edge_param(p, chamfer=False) for p in self.outline], passes=4)
        # r10 (P2): the beavertail chamfer keeps its exact 2.0 x 45 deg over u 945-995 and its blend over u 936-945 (the
        # smoothing above spread the R2 hand edge's round weight 0.15-0.36 into the chamfer's ends). r11 (B2): and the
        # smoothing no longer sees the chamfer, so the R2 edge outside u 936-995 keeps r09's parameters exactly.
        self.outline_params = [self.edge_param(p) if 936.0 <= p.x <= 995.0 and 330.0 <= p.y <= 352.0 else prm
                               for p, prm in zip(self.outline, self.outline_params)]
        self.hole_params = [OPENING_EDGE] * len(self.opening)
        self.edges = EdgeTreatment([self.outline, self.opening], [self.outline_params, self.hole_params])
        self._region = {}
        # v0.2 (KG-22): the grooves keep their full depth over the notch's own depth (r10-r15: out to where the egg's round
        # reached |y| GROOVE_WRAP[0]); the 18 mm backstrap face is flat, so they cross it whole and run out on the R6 corners
        self.groove_reach = BACKSTRAP_GROOVES[3]

    def backstrap_run(self):
        back = parse_path(GRIP_BACK_PATH, max_straight=1e9)
        return [back[0], back[-1]]

    def backstrap_intervals(self):
        """GRP-02, v0.2 (KG-22): six grooves at an exact 7.0 mm pitch, square to the backstrap, at kf.groove_stations
        ("rifle") (bottom-up from the panel's bottom edge). The backstrap runs from W0 (s 0) parallel to the axis, so a
        station's distance along it is its s. Returns run intervals (concept units along the backstrap line, ascending)
        and the grooves' grip-axis stations (mm)."""
        b0, _ = self.backstrap_run()
        s0 = to_ns(b0).y
        stations = sorted(kf.groove_stations("rifle"))
        half = BACKSTRAP_GROOVES[1] / 2
        return [((t - s0 - half) / S, (t - s0 + half) / S) for t in stations], stations

    def backstrap_cuts(self, outline):
        """r10: each groove is a notch in the side outline, 1.0 deep square to the backstrap, with a 1.1 mm floor and
        walls running 0.45 mm (66 deg); the field shifts the egg by the same amount (groove_shift), so the wall in the
        notch keeps the strap's width and the groove carries on round both rounds (r06-r09: pockets in the wall only).
        Over the grooves' band (band_columns) the outline's points are the band grid's own feet, so the grid's columns
        start on outline vertices; the run's other points there and within 0.6 mm of the band's ends go."""
        b0, b1 = self.backstrap_run()
        d = (b1 - b0).normalized()
        cols, lo, hi = self.band_columns()
        on_run = lambda q: run_param(q, [b0, b1], 1e-3) is not None
        t_mm = lambda q: (q - b0).dot(d) * S
        kept = [q for q in outline if not (on_run(q) and lo - 0.6 < t_mm(q) < hi + 0.6)]
        feet = [self.band_point(t, self.shift_at(t, 0.0)) for t in cols]
        n = len(kept)
        for i in range(n):
            q, nxt = kept[i], kept[(i + 1) % n]
            if on_run(q) and on_run(nxt) and min(t_mm(q), t_mm(nxt)) < lo and max(t_mm(q), t_mm(nxt)) > hi:
                return kept[:i + 1] + (feet if t_mm(nxt) > t_mm(q) else feet[::-1]) + kept[i + 1:]
        raise RuntimeError("backstrap run: no outline segment spans the grooves' band")

    def band_columns(self):
        """r10: the grooves' band columns (mm along the backstrap from its top end): each groove's wall edges (+-1.0),
        floor edges (+-0.55) and centre, the lands between at GROOVE_BAND[1] at most, and GROOVE_BAND[0] of land beyond
        the end grooves. Returns (columns, first, last)."""
        intervals, _ = self.backstrap_intervals()
        cs = [(i0 + i1) / 2 * S for i0, i1 in intervals]
        a = BACKSTRAP_GROOVES[1] / 2
        end, step = GROOVE_BAND[0], GROOVE_BAND[1]
        parts = max(1, math.ceil(end / step - 1e-9))
        cols = [cs[0] - a - end + end * k / parts for k in range(parts)]
        for i, c in enumerate(cs):
            cols += [c - a, c - GROOVE_FLOOR, c, c + GROOVE_FLOOR, c + a]
            land = (cs[i + 1] - a - (c + a)) if i + 1 < len(cs) else end
            k_land = max(1, math.ceil(land / step - 1e-9))
            cols += [c + a + land * k / k_land for k in range(1, k_land + (0 if i + 1 < len(cs) else 1))]
        return cols, cols[0], cols[-1]

    def band_point(self, t, dn):
        b0, b1 = self.backstrap_run()
        return b0 + (b1 - b0).normalized() * (t / S) + self.back_inward() * (dn / S)

    def band_arc_fix(self, pts, s):
        """r11 (B3, T-03): the outline's arc length (mm) measured along the un-notched backstrap over the grooves' band, so
        the default wall charts after it keep r09's U (r10 added the five notches' extra path, 6.47 mm)."""
        b0, b1 = self.backstrap_run()
        d = (b1 - b0).normalized()
        _, lo, hi = self.band_columns()
        t_mm = lambda q: (q - b0).dot(d) * S
        inside = [k for k, q in enumerate(pts) if lo - 1e-6 <= t_mm(q) <= hi + 1e-6
                  and -0.01 < (q - b0).dot(self.back_inward()) * S < BACKSTRAP_GROOVES[3] + 0.01]
        if not inside:
            return s
        k0, k1 = min(inside), max(inside)
        if k1 - k0 + 1 != len(inside):
            raise RuntimeError("the grooves' band is not one run of the outline loop")
        excess = (s[k1] - s[k0]) - abs(t_mm(pts[k1]) - t_mm(pts[k0]))
        out = list(s)
        for k in range(k0 + 1, k1 + 1):
            out[k] = s[k0] + abs(t_mm(pts[k]) - t_mm(pts[k0]))
        for k in range(k1 + 1, len(s)):
            out[k] = s[k] - excess
        return out

    def in_band(self, q):
        """True for outline points strictly inside the grooves' band (the run between its end columns, notches included)."""
        b0, b1 = self.backstrap_run()
        _, lo, hi = self.band_columns()
        rel = q - b0
        t, dn = rel.dot((b1 - b0).normalized()) * S, rel.dot(self.back_inward()) * S
        return lo + 1e-3 < t < hi - 1e-3 and -0.01 < dn < BACKSTRAP_GROOVES[3] + 0.01

    def back_inward(self):
        b0, b1 = self.backstrap_run()
        d = (b1 - b0).normalized()
        n_in = Vector((d.y, -d.x))
        return n_in if n_in.dot(GRIP_N) < 0 else -n_in          # into the grip, square to the backstrap

    def shift_at(self, t, dn):
        """r10: how far (mm) a backstrap groove pushes the egg into the grip at (t along the backstrap, dn into the grip,
        mm): the depth across the groove's floor, falling to 0 over its walls (piecewise linear, as the outline's notch),
        full out to where the unshifted round reaches |y| GROOVE_WRAP[0] and running out over GROOVE_WRAP[1] beyond."""
        reach = getattr(self, "groove_reach", None)
        if dn < -0.5 or (reach is not None and dn > reach + GROOVE_WRAP[1] + 0.5):
            return 0.0
        best = 0.0
        a = BACKSTRAP_GROOVES[1] / 2
        for c in self.groove_centres_mm:
            x = abs(t - c)
            if x >= a:
                continue
            across = 1.0 if x <= GROOVE_FLOOR else (a - x) / (a - GROOVE_FLOOR)
            along = 1.0 if reach is None else 1.0 - smoother((dn - reach) / GROOVE_WRAP[1])
            best = max(best, BACKSTRAP_GROOVES[3] * across * along)
        return best

    def groove_shift(self, p):
        b0, d = self.back_line
        rel = p - b0
        return self.shift_at(rel.dot(d) * S, rel.dot(self.back_inward()) * S)

    def groove_band_lines(self, snap=()):
        """r10: the wrap grooves' structured grid. Its rows are levels of the unshifted egg: the rim's two rows (0.4 and
        1.0 of the grip perimeter's edge-break extent), then equal steps of the round's arc (GROOVE_BAND[2] at most) out to
        the run-out's end; each row point sits where the field's shift puts that level, so the rows follow the groove's
        floor and walls and the egg's round between. Rows and columns share their points exactly (the rim rows' ends are
        snapped onto the end columns)."""
        cols, lo, hi = self.band_columns()
        e = EDGE_GRIP_PERIMETER[0] * S
        end = self.groove_reach + GROOVE_WRAP[1]
        mid = self.groove_centres_mm[len(self.groove_centres_mm) // 2] + BACKSTRAP_GROOVES[2] / 2   # a land's middle
        prof = [(e + (end - e) * k / 400, self.grip_width(self.band_point(mid, e + (end - e) * k / 400))) for k in range(401)]
        acc = [0.0]
        for (x0, y0), (x1, y1) in zip(prof, prof[1:]):
            acc.append(acc[-1] + math.hypot(x1 - x0, y1 - y0))
        m = max(2, math.ceil(acc[-1] / GROOVE_BAND[2]))
        levels = [0.0, 0.4 * e, e]
        for k in range(1, m):
            target = acc[-1] * k / m
            j = next(i for i in range(1, len(acc)) if acc[i] >= target)
            f = (target - acc[j - 1]) / max(acc[j] - acc[j - 1], 1e-12)
            levels.append(prof[j - 1][0] + (prof[j][0] - prof[j - 1][0]) * f)
        levels.append(end)

        def solve(t, dn0):
            lo_, hi_ = dn0, dn0 + BACKSTRAP_GROOVES[3]
            if self.shift_at(t, dn0) <= 0.0:
                return dn0
            for _ in range(60):
                mid_ = (lo_ + hi_) / 2
                lo_, hi_ = (mid_, hi_) if mid_ - dn0 - self.shift_at(t, mid_) < 0 else (lo_, mid_)
            return (lo_ + hi_) / 2
        grid = [[self.band_point(t, self.shift_at(t, 0.0))] + [self.band_point(t, solve(t, dn0)) for dn0 in levels[1:]]
                for t in cols]                         # the feet are backstrap_cuts' outline points
        for i in (0, len(cols) - 1):
            for j in range(1, len(levels)):
                near = [q for q in snap if (q - grid[i][j]).length < 0.05]
                if near:
                    grid[i][j] = Vector(min(near, key=lambda q: (q - grid[i][j]).length))
        self.band_levels = levels
        self._band_lines = ([(list(column), False) for column in grid]
                            + [([grid[i][j] for i in range(len(cols))], False) for j in range(1, len(levels))])
        return self._band_lines

    def backstrap_uv(self, p, side):
        """r10 (K-09 backstrap_uv): one metric chart over the wrap strip and the backstrap wall. U up the backstrap (mm,
        minus the position along it, so U runs up the grip as on the grip chart), V the signed arc length round the
        section from the centreline (wall V = y), so the tangent handedness matches the frame (r04 A1). The arc runs over
        the egg without the grooves' shift (b9: across a groove's side the shifted arc jumped), to the point's own level
        of that egg (r11, B1: a groove floor is the egg moved in by the shift, so its rows keep their arc; r10 measured to
        the point itself and stretched the floors 2.6-3.6x on the rounds), from the strip's rim (strip_foot)."""
        b0, d = self.back_line
        rel = p - b0
        shift = self.shift_at(rel.dot(d) * S, rel.dot(self.back_inward()) * S) if self.detail else 0.0
        target = p - self.back_inward() * (shift / S)
        foot = self.strip_foot(target)
        w0 = self.frame_width(foot, False)
        arc, last_q, last_w = 0.0, foot, w0
        for k in range(1, 7):
            q = foot.lerp(target, k / 6)
            w = self.frame_width(q, False)
            arc += math.hypot((q - last_q).length * S, w - last_w)
            last_q, last_w = q, w
        return (-self.strip_u(p), side * (w0 + arc))

    def metric_chart(self, c):
        """r11 (B1): the strip and groove-wall charts measure the arc round the section on the surface itself (its edge
        breaks included), so the slab adds no unfold to them (r10: round SEAM_B's R2 hand edge it added the round's
        excess again, 0.7-0.95 mm at the rim, and stretched three triangles a side 2.2x)."""
        return self.groove_wall_of(c) is not None or self.region_of(c) == "strip"

    def strip_foot(self, q):
        """r11 (B1): the strip's rim behind q: on the straight backstrap the line's own point (the grooves' notches are left
        out, as the egg they shift); above and below it, where the line through q square to the backstrap meets the
        outline (r10 projected onto the rear run with its ends extended, so round SEAM_B the foot left the outline and
        three triangles a side folded up to 67x in V)."""
        b0, d = self.back_line
        t = (q - b0).dot(d) * S
        if 0.0 <= t <= self.back_length:
            return self.band_point(t, 0.0)
        out = -self.back_inward()
        best = None
        for a, b in self._strip_rim:
            e = b - a
            den = out.x * e.y - out.y * e.x
            if abs(den) < 1e-12:
                continue
            w = a - q
            lam = (w.x * e.y - w.y * e.x) / den
            mu = (w.x * out.y - w.y * out.x) / den
            if lam >= -1e-9 and -1e-9 <= mu <= 1 + 1e-9 and (best is None or lam < best):
                best = lam
        return q + out * best if best is not None else self.band_point(t, 0.0)

    def strip_u(self, p):
        """r11 (B1): the strip chart's U, mm along the straight backstrap from its top end (r10: the arc along the outline's
        rear run, which turns 30 deg into the notch at its top and collapsed the U of the triangles round SEAM_B up to 67x).
        """
        b0, d = self.back_line
        return (p - b0).dot(d) * S

    def wall_chart(self, mid):
        """r10: the backstrap wall in the wrap strip continues the strip's chart. The hidden face on the heel-cap split is
        left out (its two segments behind the strip line run across the run's end, where every point projects to about
        the same U: 4 folded UV triangles in b10). r11 (B1): a groove's notch walls in the strap face take that wall's
        own chart (groove_wall_u, with V = y across the face as the strip's wall), continuing it round both rounds."""
        above_cut = (mid - self.cap_origin).dot(self.cap_up) > self.cap_cut + 1e-3
        wall = self.groove_wall_of(mid)
        if wall is not None:
            k, sgn = wall
            return lambda q, y: (self.groove_wall_u(q, k, sgn), y)
        if self.detail and above_cut and contains(mid, self.island) and self.in_wrap(mid):
            return lambda q, y: (-self.strip_u(q), y)
        return None

    def groove_wall_of(self, c):
        """r11 (B1): (groove index, which side of its centre) where c lies on one of a groove's two walls (between its floor
        edge at +-0.55 and its land edge at +-1.0 along the backstrap, out to the run-out's end), else None."""
        if not self.detail:
            return None
        b0, d = self.back_line
        rel = c - b0
        t, dn = rel.dot(d) * S, rel.dot(self.back_inward()) * S
        if dn < -0.01 or dn > self.groove_reach + GROOVE_WRAP[1] + 0.01:
            return None
        for k, cc in enumerate(self.groove_centres_mm):
            x = t - cc
            if GROOVE_FLOOR < abs(x) < BACKSTRAP_GROOVES[1] / 2:
                return k, (1 if x > 0 else -1)
        return None

    def groove_wall_u(self, p, k, sgn):
        """r11 (B1, T-01): a groove wall's U (mm): the floor edge's station along the backstrap plus the distance up the
        wall's profile from it (minus, as the strip's U), so the wall unfolds flat from the floor. Points on one level of
        the unshifted egg lie in one plane square to the egg's row, so the profile distance is the run along the backstrap
        and the change of shift between them. It meets the floor's U on the floor edge and differs from the land's by the
        wall's extra slope length on the land edge (a hard edge); where the groove runs out (no depth) it is the strip's U."""
        b0, d = self.back_line
        rel = p - b0
        t, dn = rel.dot(d) * S, rel.dot(self.back_inward()) * S
        c = self.groove_centres_mm[k]
        shift = self.shift_at(t, dn)
        level, t_floor = dn - shift, c + sgn * GROOVE_FLOOR
        lo, hi = level, level + BACKSTRAP_GROOVES[3]          # the floor edge's point on the same level (as the band's rows)
        for _ in range(60):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if mid - level - self.shift_at(t_floor, mid) < 0 else (lo, mid)
        floor = self.shift_at(t_floor, (lo + hi) / 2)
        profile = math.hypot(max(abs(t - c) - GROOVE_FLOOR, 0.0), max(floor - shift, 0.0))
        return -(c + sgn * (GROOVE_FLOOR + profile))

    def groove_wall_uv(self, p, side, k, sgn):
        """r11 (B1, T-01): a groove wall's own metric chart, unfolded down its profile (U, groove_wall_u) and round the
        section (V, the strip's arc at the point's level of the unshifted egg), so its strokes keep the strip's direction
        and it changes the strip's chart only in scale, across the wall's hard edges (r10: the strip chart on the walls,
        stretched 2.4-18x and sheared). The brief's 'U along the groove' would turn the strokes 90 deg at the run-out's end,
        where the wall's edges are no longer hard: a smooth seam that design check 6 forbids; this is T-01's proposed fix."""
        return (self.groove_wall_u(p, k, sgn), self.backstrap_uv(p, side)[1])

    def in_wrap(self, c):
        """r10: behind the wrap strip's edge (parallel to the backstrap) and below the parting line."""
        sa, sb = self.strip_ns
        q = to_ns(c)
        d = sb - sa
        return (d.x * (q.y - sa.y) - d.y * (q.x - sa.x)) < 0.0 and q.y >= GRIP_PARTING_S - 1e-6

    def opening_loop(self):
        """v0.2 (KC-1): the opening's corners and fillets from kf.guard_opening() at F, in r15's loop direction."""
        poly = [Vector((OPENING_FRONT, OPENING_TOP)), Vector((OPENING_REAR[0], OPENING_TOP)),
                Vector((OPENING_REAR[1], OPENING_BOTTOM)), Vector((OPENING_FRONT, OPENING_BOTTOM))]
        loop = [Vector((_F_U - x / S, _F_V - z / S)) for x, z in kf.guard_opening(segs_per_90=5)]
        loop = [q for i, q in enumerate(loop) if (q - loop[i - 1]).length > 1e-6]
        if (signed_area(loop) > 0) != (signed_area(poly) > 0):
            loop.reverse()
        return densify(loop, 4.0)

    # ---------------------------------------------------------------- shape field

    def strap_width(self, s):
        """Front-strap half-width (mm) at s (units): the bar's 7.5 mm above, the KG-22 strap face's 7.0 from G0 down."""
        face = kf.GRIP_WIDTH / 2 - kf.GRIP_R_FRONT
        return face + (W_GUARD - face) * (1.0 - smoother((s + 15.0) / 15.0))

    def grip_width(self, p):
        """v0.2 (KG-22): the module's section (section_half_width: flat flanks at 15.0, an R8 front corner from the strap's
        flat face, an R6 back corner to the 18 mm backstrap face), constant down the axis. Above W0 the back corner comes
        in over BACK_ROUND_IN, so the beavertail's tang keeps the full width and its R2 hand edges (r05-r15: the egg)."""
        n, s = grip_local(p)
        back = smoother((s * S - BACK_ROUND_IN[0]) / BACK_ROUND_IN[1])
        front = smoother((s * S - FRONT_ROUND_IN[0]) / FRONT_ROUND_IN[1])
        return section_half_width(n * S, self.strap_width(s), back, front)

    def weights(self, p):
        ramp = guard_ramp(p)
        eg = smoother((signed_distance(p, self.region, self.segs["region"]) + ramp) / (2 * ramp))
        # r05 (R1): ahead of the opening's front wall the taper field takes over; the hand-over
        # (u 752-760) only crosses the bar (both 1) and the receiver above the opening (both 0).
        k = smoother((p.x - OPENING_FRONT) / 8.0)
        if k < 1.0:
            eg = taper_fraction(taper_distance(p)) * (1.0 - k) + eg * k
        eq = smoother((signed_distance(p, self.grip_zone, self.segs["grip_zone"]) + H_GRIP) / (2 * H_GRIP))
        return eg, eq

    def flare(self, p):
        """Lip flare (r04, A3): measured straight up from the lip bottom (v 359), so it stays in
        the bottom 9.1 mm of the lip and runs forward into the 45-degree chamfer instead of
        climbing the flank above it (r03 measured the distance to the mouth path, whose chamfer
        segment pulled a 25 mm horn up the front of the well)."""
        if p.y < 340 or p.x > 705 or p.x < 560:
            return 0.0
        d = max(0.0, 359.0 - p.y)
        span = FLARE_SPAN[0] + (FLARE_SPAN[1] - FLARE_SPAN[0]) * clamp01((p.x - 584.0) / 114.5)
        return FLARE * (1.0 - smoother(d / span)) * smoother((700.0 - p.x) / 18.0)

    def host(self, p):
        w = W_FRONT + (W_REAR - W_FRONT) * smoother((p.x - 705.0) / 60.0)
        return w + self.flare(p)

    def base(self, p):
        """Receiver, blended into the grip by the grip-zone ramp; the guard region then takes
        over with one ramp of its own (bar -> receiver and bar -> grip front strap)."""
        eg, eq = self.weights(p)
        w = self.host(p)
        if eq > 0:
            w += (self.grip_width(p) - w) * eq
        return w + (W_GUARD - w) * eg

    def groove(self, p):
        """Grip parting line: a 1.2 x 0.5 mm rounded groove. r10: one straight line square to the grip axis at s 8.37,
        from the front strap to SEAM_B on the beavertail notch, running out before the front strap (r04-r09: along
        the concept panel's top border, plus the F7 strip edge)."""
        best = 0.0
        for line in self.groove_lines:
            d, s = line.along(p)
            d *= S
            if d < PARTING[0]:
                depth = PARTING[1] * (1.0 - smoother((d - 0.15) / (PARTING[0] - 0.15)))
                depth *= smoother((s - 3.0) / 5.0)            # runs out before the front strap
                best = max(best, depth)
        return best

    def below_crease(self, p):
        pts = self.crease
        if p.x <= pts[0].x:
            return p.y > pts[0].y
        for a, b in zip(pts, pts[1:]):
            if a.x <= p.x <= b.x:
                t = (p.x - a.x) / max(b.x - a.x, 1e-9)
                return p.y > a.y + (b.y - a.y) * t
        return p.y > pts[-1].y

    def crease_step(self, p):
        """A10: 0.5 mm step below the fore-frame crease line with a 45-degree bevel, fading out
        over its last 18 units before the magazine-well lip."""
        if p.x > CREASE_FADE[1] + 2 or not self.below_crease(p):
            return 0.0
        d = self.crease_line.along(p)[0]
        fade = 1.0 - smoother((p.x - CREASE_FADE[0]) / (CREASE_FADE[1] - CREASE_FADE[0]))
        return CREASE_STEP * clamp01(d / CREASE_BEVEL) * fade

    def field(self, p, grooves=True):
        if not self.detail:
            return self.base(p)
        shift = self.groove_shift(p) if grooves and p.x > 880 and p.y > 400 else 0.0
        w = self.base(p + self.back_inward() * (-shift / S)) if shift > 0.0 else self.base(p)
        w -= W_BAND_STEP * clamp01(signed_distance(p, self.band, self.segs["band"]) / 1.2)
        w -= PANEL_DEPTH * clamp01(signed_distance(p, self.panel, self.segs["panel"]) / (PANEL_WALL / S))
        sd_out = signed_distance(p, self.fence_out, self.segs["fence_out"])
        if sd_out > 0:
            sd_in = signed_distance(p, self.fence_in, self.segs["fence_in"])
            w += FENCE_H * clamp01(sd_out / 0.6) * clamp01(-sd_in / 0.6)
        if p.x < 600 and p.y < 352:
            w -= self.crease_step(p)
        if p.x > 780 and p.y > 375:
            w -= self.groove(p)
        return w

    def frame_width(self, p, grooves=True):
        return self.field(p, grooves) - self.edges.reduction(p)

    def edge_param(self, p, chamfer=True):
        u, v = p
        h = (p - self.cap_origin).dot(self.cap_up)
        if v < FRAME_TOP + 0.5:
            return (0.6, 0.0, 0.0)             # hidden top inside the upper: no break, no crease
        if u < 223:
            return EDGE_LIP                    # front face
        if u > 1004 and v < 330:
            return EDGE_LIP                    # rear face
        if chamfer and 936.0 <= u <= 995.0 and 330.0 <= v <= 352.0:
            # r10 (grip family, P2): the beavertail's straight underside gets the K-09's broad 2.0 x 45 deg chamfer, its
            # inner edge a hard split (a light band), blending in from the R2 hand edge over u 936-945
            return (2.0 / S, 2.0, 1.0 - smoother((u - 936.0) / 9.0))
        n_mm, s_mm = to_ns(p)
        on_back = s_mm >= -6.0 and 20.0 < n_mm <= GRIP_D + 2.5     # the backstrap and the web round's lower end
        if u > 870 and 330 <= v < 405.0 and not on_back:
            return EDGE_HAND                   # beavertail and the web round above W0: hand contact (v0.2: to s -6)
        if abs(h - self.cap_cut) < 0.3:
            return (0.4 / S, 0.4, 0.0)         # grip bottom: split-line chamfer onto the heel cap
        if u >= BAR_END.x - 0.5 and v >= BAR_END.y - 0.5 and n_mm < 3.0 and s_mm < STRAP_RUN_OUT[1]:
            # v0.2: down the strap fillet and the strap's top the bar's R3 runs out as the section's R8 front corners come
            # in (both at once folded the fillet)
            k = 1.0 - smoother((s_mm - STRAP_RUN_OUT[0]) / (STRAP_RUN_OUT[1] - STRAP_RUN_OUT[0]))
            return (EDGE_GUARD[0], EDGE_GUARD[1] * k, 1.0) if k > 0.02 else EDGE_GRIP_PERIMETER
        if on_back or (u >= STRAP_END.x - 0.5 and v >= STRAP_END.y - 0.5):
            return EDGE_GRIP_PERIMETER         # grip perimeter: the KG-22 section supplies the round
        if 565 < u < 707 and v <= 362:
            return EDGE_LIP                    # magazine-well lip and mouth
        if 705 <= u and v >= 362:
            return EDGE_GUARD                  # guard front and bar
        return EDGE_MOLDED                     # lower front: molded R2

    # ------------------------------------------------------------ triangulation

    def grip_island(self):
        """Grip chart region below the parting line. v0.2 (KG-22): one straight line square to the grip axis at s 7, from
        the front strap (A) to the backstrap (SEAM_B). Lines: the parting line (stopping 2 units short of the outline,
        where the steep straps would otherwise fold slivers) and the wrap strip's edge, from the parting line to the
        heel-cap split."""
        a, b = SEAM_A, SEAM_B
        polygon = [a, b, Vector((1000, b.y)), Vector((1000, 700)), Vector((760, 700)), Vector((760, a.y + 30.0))]
        d = (b - a).normalized()
        sa, sb = self.strip_ns
        strip = densify([ns_pt(sa.x, sa.y), ns_pt(sb.x, sb.y)], 6.0, False)
        return polygon, [densify([a + d * 2.0, b - d * 2.0], 3.0, False), strip]

    def feature_lines(self):
        lines = []
        if self.detail:
            for loop in [self.band, self.band_inner, self.panel, self.panel_inner] + self.fence_rings:
                lines.append((loop, True))
            lines += self.crease_rows()
            # Groove rows stay at least 1 unit inside the outline: rows that met the egg's steep
            # front strap at a shallow angle folded slivers there (r03 front-strap fold, T5a).
            keep = lambda q: contains(q, self.outline) and self._outline_grid.clearance(q, 1.0) >= 1.0
            grooved = []
            for line in (self.seam_lines[0],):
                grooved.append((line, False))
                for d in (0.15, PARTING[0]):
                    for sgn in (1, -1):
                        grooved += contour(line, sgn * d / S, False)
            lines += clip_lines(grooved, keep) + [(self.seam_lines[1], False)]
            lines += self.groove_band_lines(getattr(self, "_band_snap", ()))
        else:
            lines += [(line, False) for line in self.seam_lines]
        return lines

    def crease_rows(self, limit=None):
        hi = limit if limit is not None else CREASE_FADE[1] + 1.0
        inside = lambda q: 219.0 < q.x < hi
        crease = [q for q in self.crease if inside(q)]
        below = [run for run in contour(crease, CREASE_BEVEL, False) + contour(crease, -CREASE_BEVEL, False)
                 if sum(q.y for q in run[0]) / len(run[0]) > sum(q.y for q in crease) / len(crease)]
        return [(crease, False)] + clip_lines(below[:1], inside)

    def sharp_lines(self):
        if not self.detail:
            return []
        lines = [(loop, True) for loop in [self.band, self.band_inner, self.panel, self.panel_inner] + self.fence_rings]
        return lines + self.crease_rows(CREASE_FADE[0])

    def round_contours(self):
        """Designed loops: the guard ramp, the grip-zone ramp, the egg's rows from both straps
        and the well-mouth flare, each a contour of its own distance field."""
        inside = lambda q: contains(q, self.outline) and not contains(q, self.opening)
        rows = []
        region, zone = densify(self.region, 2.5), densify(self.grip_zone, 6.0)
        behind = lambda q: inside(q) and q.x > OPENING_FRONT + 2.0      # r05: the taper rows take over ahead
        for d in (-0.55, 0.0, 0.55):
            rows += clip_lines(contour(region, d * GUARD_RAMP, True), behind)
        # r05 (R2): rows across the wider saddle ramp (where it is wider than 10 units)
        saddle = lambda q: behind(q) and guard_ramp(q) > 10.0
        for d in (-0.75, -0.4, 0.4, 0.75):
            rows += clip_lines(contour(region, d * GUARD_RAMP_SADDLE, True), saddle)
        # r04 (B1): the grip-zone ramp gets evenly spaced contour rows (r03: three rows plus a
        # 2-unit Steiner lattice, 40-55 triangles per cm2 at the grip root and front strap).
        zone_rows = []
        for d in (-0.8, -0.4, 0.0, 0.4, 0.8):
            zone_rows += clip_lines(contour(zone, d * H_GRIP, True), inside)
        # Where they meet the guard ramp's rows at a shallow angle they stop 0.8 units short (r04: crossings
        # there left clusters of points 0.02-0.06 mm apart, flagged as coincident slivers).
        rows += prune(zone_rows, SegmentGrid(rows), 0.8)
        # Offsets of the zone's R10 fillets bunch points within 0.4 units on the inner side: keep at
        # least 1 unit between row points (r04: such a bunch left 86 coincident sliver pairs).
        rows = [([Vector(q) for q in simplify(line, 1.0)], closed) for line, closed in rows if len(line) > 1]
        # v0.2 (KG-22): rows down the grip parallel to the axis at the section's corner rounds, 11.25-degree steps of the
        # R8 front and R6 back corners (8 facets a quarter), and two across the flat flank (r03-r15: the egg's rows)
        levels = ([kf.GRIP_R_FRONT * (1.0 - math.cos(math.radians(11.25 * k))) for k in range(2, 9)] + [18.0, 29.0]
                  + [GRIP_D - kf.GRIP_R_BACK * (1.0 - math.cos(math.radians(11.25 * k))) for k in range(2, 9)])
        for n_ in levels:
            row = [ns_pt(n_, GRIP_PARTING_S - 3.0 + 3.0 * i) for i in range(30)]
            run = [q for q in row if self.weights(q)[1] > 0.3 and contains(q, self.island)]
            if len(run) > 1:
                rows += clip_lines([(run, False)], inside)
        for d in (2.5, 5.5, 9.0, 12.5):          # level rows along the well-mouth flare ramp
            row = [Vector((560.0 + 3.0 * k, 359.0 - d)) for k in range(49)]
            rows += clip_lines([(row, False)], inside)
        return rows

    def constraints(self):
        # r10: the rim rows stop at the grooves' band (its grid carries them across), and the band's end columns take
        # the rim rows' end points
        skip = self.in_band if self.detail else None
        insets = (safe_offset(self.outline, [prm[0] for prm in self.outline_params],
                              keep=None if skip is None else (lambda i: not skip(self.outline[i])))
                  + safe_offset(self.opening, [-prm[0] for prm in self.hole_params]))
        hand = lambda q: q.x > 878.0 and 328.0 <= q.y < 408.0          # beavertail and its notch
        rows = (round_rows(self.outline, self.outline_params, hand_zone=hand, skip=skip)
                + round_rows(self.opening, self.hole_params, True))
        rim = insets + rows + [(self.outline, True), (self.opening, True)]
        self._band_snap = [q for line, closed in insets + rows if not closed for q in (line[0], line[-1])]
        features = self.feature_lines()
        rounds = prune(self.round_contours(), SegmentGrid(features + rim), 1.4)
        if self.detail:
            # r10: and no egg-row span crosses the family's new lines (panel loops, parting line, wrap strip edge, band)
            fresh = ([(self.panel, True), (self.panel_inner, True)] + [(line, False) for line in self.seam_lines]
                     + self._band_lines)
            rounds = prune_spans(rounds, SegmentGrid(fresh), 1.4)
        # r07: under the beavertail one round row ends 0.36 units from the next (a sliver along it folded 38.7 deg
        # once the grip axis was 30.0 deg; r06: 29.9 deg); such an end point is dropped there.
        corner = lambda q: 865.0 < q.x < 895.0 and 380.0 < q.y < 405.0
        for k, (line, closed) in enumerate(rounds):
            others = SegmentGrid([r for j, r in enumerate(rounds) if j != k])
            while len(line) > 2 and corner(line[-1]) and others.clearance(line[-1], 1.0) < 1.0:
                line = line[:-1]
            while len(line) > 2 and corner(line[0]) and others.clearance(line[0], 1.0) < 1.0:
                line = line[1:]
            rounds[k] = (line, closed)
        # r05 (R1): the taper rows run on to 0.6 units short of the edge breaks' rows (the 1.4-unit
        # rule cut their last 3 mm away at the guard's front face, leaving one 31-degree facet pair).
        inside = lambda q: contains(q, self.outline) and not contains(q, self.opening)
        taper = clip_lines([(row, False) for row in taper_rows()], inside)
        rounds += prune(taper, SegmentGrid(features + rim + rounds), 0.6)
        # r05 (R1, R2): the guard's front-bottom round, the opening's front edge and its rear-bottom
        # corner get two more rows (0.12 and 0.75 of the break beside slab's 0.4): four facets under
        # 30 degrees each (r04: two 37-42 degree facets, smooth-shaded across the fold).
        # r09 (2): from the magazine-well mouth's corner (698.5, 359), so the guard front's whole hard run has one profile
        # (r05-r08: from u 705, so the top round's last 4.4 mm kept 2 facets, a 26.5-deg first facet against 14.2 below)
        guard = lambda q: GUARD_FRONT_HARD[0][0] <= q.x < 765.0 and q.y >= GUARD_FRONT_HARD[0][1]
        # r08 (N7): and the whole bar top (r05-r07 left x 1.2-17.6 at 2 facets, 6 elsewhere: steps in the hard rim's highlight)
        front = lambda q: q.x < 770.0 or q.y > 378.0
        extra = []
        for loop, params, sign, zone in ((self.outline, self.outline_params, 1.0, guard),
                                         (self.opening, self.hole_params, -1.0, front)):
            keep = lambda i, loop=loop, params=params, zone=zone: zone(loop[i]) and params[i][1] > 0.5
            for fraction in (0.12, 0.75):
                extra += safe_offset(loop, [sign * fraction * prm[0] for prm in params], keep=keep)
        # r06 (N2): where the opening's rear-bottom corner meets the steep saddle, two more rows (0.25
        # and 0.55) halve the 30-32 degree folds between its edge-break facets.
        corner = lambda i: self.opening[i].x > 806.0 and self.opening[i].y > 380.0
        for fraction in (0.25, 0.55):
            extra += safe_offset(self.opening, [-fraction * prm[0] for prm in self.hole_params], keep=corner)
        self._feature_grid = SegmentGrid(features + rounds + extra)
        self._rim_grid = SegmentGrid(rim + extra)
        return features + rounds + extra

    def lattice(self):
        """Steiner points on a ~2 mm grip-axis lattice over the guard ramp and the grip junction,
        so interpolated geometry follows the field there."""
        a = Vector((GRIP_A.x, GRIP_A.y))
        b = Vector((-a.y, a.x))
        step = 2.0 / S
        origin = Vector((840, 400))
        points = []
        for i in range(-60, 61):
            for j in range(-60, 61):
                p = origin + a * (i * step) + b * ((j + 0.5 * (i % 2)) * step)
                if not (700 < p.x < 960 and 330 < p.y < 470):
                    continue
                if not contains(p, self.outline) or contains(p, self.opening):
                    continue
                # r05: none ahead of the opening (the taper has rows) nor on the wider saddle ramp (R2 rows)
                near_guard = (abs(signed_distance(p, self.region, self.segs["region"])) < guard_ramp(p) + step
                              and p.x > OPENING_FRONT + 2.0 and guard_ramp(p) < 10.0)
                if not near_guard:          # r04: the grip-zone ramp uses contour rows instead
                    continue
                if self._feature_grid.clearance(p, 1.0) < 1.0 or self._rim_grid.clearance(p, 1.1) < 1.1:
                    continue
                points.append(p)
        return points

    # ---------------------------------------------------------------------- UVs

    def body_uv(self, p, side):
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        return (x, -side * z)

    def grip_uv(self, p, side):
        """Grip chart (A6, T2): U along the grip's long axis; V the arc length round the section
        section from the front-strap centre (strap half-width + depth + the egg's 3D excess),
        mirrored on the right, so the chart is continuous across the front strap and its only
        seam is the backstrap centreline. r04 (A1): V runs toward the front strap on the left
        (r03: toward the backstrap), so the grip charts have the frame's tangent handedness."""
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        u = GRIP_CHART_AXIS.x * x + GRIP_CHART_AXIS.z * z
        n, s = grip_local(p)
        v = self.strap_width(s) + n * S + section_excess(n * S)      # v0.2: round the KG-22 section (r04-r15: the egg)
        return (u, -side * v)

    def region_of(self, c):
        key = (round(c.x, 3), round(c.y, 3))
        found = self._region.get(key)
        if found is None:
            if not contains(c, self.island):
                found = "body"
            else:
                found = "strip" if self.detail and self.in_wrap(c) else "grip"
            self._region[key] = found
        return found

    def flank_uv(self, p, side, centre=None):
        c = centre if centre is not None else p
        wall = self.groove_wall_of(c)
        if wall is not None:
            return self.groove_wall_uv(p, side, *wall)
        region = self.region_of(c)
        if region == "strip":
            return self.backstrap_uv(p, side)
        if region == "grip":
            return self.grip_uv(p, side)
        return self.body_uv(p, side)

    def side_material(self, c):
        """r10: the grip shell is frame polymer (slot 0); the panel floor and the wrap strip behind its edge are the dotted
        finish (slot 1) (r03-r09: a slot-10 grip body with an F7 frame-coloured front strip)."""
        if self.detail and contains(c, self.panel_inner):
            return GRIP
        if contains(c, self.island):
            return GRIP if self.detail and self.in_wrap(c) else POLY
        if self.detail and contains(c, self.band_inner):
            return BAND
        return POLY

    def wall_material(self, mid):
        if contains(mid, self.island):
            return GRIP if self.detail and self.in_wrap(mid) else POLY
        return POLY

    def panels(self):
        if not self.detail:
            return ()

        def under_holes(_):
            specs = [qd_socket(Vector(((UNDER_RUN[0].x - QD_FRONT_U) * S, 0.0)))]
            for u0, u1 in MLOK:
                specs.append(slot_spec((UNDER_RUN[0].x - u1) * S, (UNDER_RUN[0].x - u0) * S, MLOK_HALF, MLOK_DEPTH,
                                       rim=0.35, rim_mat=POLY, radius=MLOK_R, spacing=7.0))
            return specs

        def mid_holes(_):
            sc, length, width, depth, border, radius = MID_PANEL
            panel = {"loop": densify(rounded_rect(sc - length / 2, -width / 2, sc + length / 2, width / 2, radius, corner=3),
                                     4.0),
                     "stages": [(0.0, 0.0, POLY), (0.0, depth, POLY), (border, depth, POLY)], "floor": GRIP}
            return [panel] + [slot_spec(s0, s1, MLOK_HALF, MLOK_DEPTH, rim=0.35, rim_mat=POLY, radius=MLOK_R, spacing=7.0)
                              for s0, s1 in MID_MLOK[1:]]

        def mouth_holes(_):
            # Magazine at the mouth: x 70.0-143.0 (rear gap 0.4 mm, front 0.5 mm).
            s0, s1 = 70.0 - 0.4 - (U0 - MOUTH_RUN[0].x) * S, 143.0 + 0.5 - (U0 - MOUTH_RUN[0].x) * S
            # r04: pocket corners R4.45 follow the magazine's R4 corners at the 0.45 mm gap (r03's
            # R2 corners left a dark crescent at the front corner, topology r02 T8 residual).
            grow, chamfer = WELL_FLARE
            spec = slot_spec(s0, s1, MAG_POCKET[0], MAG_POCKET[1] * S, rim=0.3, rim_mat=POLY, radius=4.45)
            loop = offset(spec["loop"], -grow)                               # r13: the opening 0.5 mm out from r12's,
            # r14 (F5): the catch window's ends on the left wall's run (loop points within 1 mm of them dropped)
            run0 = (U0 - MOUTH_RUN[0].x) * S
            w0, w1, z0, z1, pocket = CATCH_WINDOW
            ends = (w0 - run0, w1 - run0)
            y_side = MAG_POCKET[0] + grow
            on_side = lambda q: abs(q.y - y_side) < 1e-4
            keep = [q for q in loop if not (on_side(q) and ends[0] - 1.0 < q.x < ends[1] + 1.0)]
            i = next(i for i in range(len(keep)) if on_side(keep[i]) and on_side(keep[(i + 1) % len(keep)])
                     and min(keep[i].x, keep[(i + 1) % len(keep)].x) < ends[0] < max(keep[i].x, keep[(i + 1) % len(keep)].x))
            y_w = keep[i].y
            pair = [Vector((e, y_w)) for e in (ends if keep[i].x < keep[(i + 1) % len(keep)].x else ends[::-1])]
            keep[i + 1:i + 1] = pair
            spec["loop"] = keep
            k_hole = i + 1                                                    # the window: loop points k_hole, k_hole + 1
            d0, d1 = z0 - MAG_LIP_Z, z1 - MAG_LIP_Z
            # r15: the chamfered mouth, polymer walls to z -0.6, the 0.6 mm parting-line shadow and no roof: the shaft
            # stays open at z +0.3 (WELL_TOP), welded into the lower's top cap (build_frame), inside the upper housing
            spec["stages"] = [(0.0, 0.0, POLY), (chamfer, chamfer, POLY), (chamfer, d0, POLY), (chamfer, d1, POLY),
                              (chamfer, WELL_POLY, SHADOW), (chamfer, WELL_TOP, SHADOW)]
            spec["open"] = True
            spec["skip"] = lambda k, i: k == k_hole and i == 2                # the catch window cut

            def pocket_faces(mesh, to3d, stages):
                """r14 (F5): the window's dark pocket into the wall (its four sides and floor)."""
                wall_loop = stages[2][0]
                a, b = wall_loop[k_hole], wall_loop[(k_hole + 1) % len(wall_loop)]
                out = Vector((0.0, pocket))
                ap, bp = a + out, b + out
                for quad in ((a, d0, b, d0, bp, d0, ap, d0), (a, d1, ap, d1, bp, d1, b, d1), (a, d0, ap, d0, ap, d1, a, d1),
                             (b, d0, b, d1, bp, d1, bp, d0), (ap, d0, bp, d0, bp, d1, ap, d1)):
                    pts = [to3d(quad[2 * m], quad[2 * m + 1]) for m in range(4)]
                    mesh.face(pts, SHADOW)
                self.well_top = [to3d(q, WELL_TOP) for q in stages[-1][0]]
                self.well_normals = well_wall_normals(stages, to3d)
            spec["extra"] = pocket_faces
            return [spec]

        def paddle_holes(_):
            a, b, half, depth = PADDLE_POCKET
            return [slot_spec(a, b, half, depth, rim=0.3, rim_mat=POLY, radius=1.5)]

        def bar_ribs(_):
            # r06 (LOW-06): three raised ribs square to the bar (across y) at an exact 6 mm pitch, welded
            # into the bar's flat underside, with a 0.15 mm chamfer round their tops; U along each rib.
            w, proud, half = BAR_RIB
            specs = []
            for c in BAR_RIBS:
                loop = rounded_rect(c - w / 2, -half, c + w / 2, half, 0.5, corner=2)
                specs.append({"loop": loop, "stages": [(0.0, 0.0, POLY), (0.0, -(proud - 0.15), POLY), (0.2, -proud, POLY)],
                              "floor": POLY, "floor_uv": lambda q: (q.y, q.x)})
            return specs

        return ({"run": UNDER_RUN, "holes": under_holes}, {"run": MID_RUN, "holes": mid_holes},
                {"run": MOUTH_RUN, "holes": mouth_holes}, {"run": GUARD_FRONT_RUN, "holes": paddle_holes},
                {"run": BAR_RUN, "holes": bar_ribs})

    def recesses(self):
        if not self.detail:
            return ()
        specs = []
        (a0, a1), (b0, b1), (v0, v1) = RIGHT_MLOK
        for u0, u1 in ((a0, a1), (b0, b1)):
            loop = densify(rounded_rect(u0, v0, u1, v1, MLOK_R / S, corner=3), 7.0)
            specs.append({"loop": loop, "sides": (-1,), "floor": SHADOW,
                          "stages": [(0.0, 0.0, POLY), (0.35 / S, 0.35, SHADOW), (0.35 / S, MLOK_DEPTH, SHADOW)]})
        # r09 (1): the magazine release's flat land, a pocket in the right flank with its floor at MAG_LAND_Y; the
        # fence stands in its middle, so the floor is a ring round the fence's outer circle
        _, _, outer, land = mag_release_loops()
        specs.append({"loop": land, "sides": (-1,), "floor": POLY, "floor_width": MAG_LAND_Y, "floor_hole": outer,
                      "stages": [(0.0, 0.0, POLY)], "fill_transparent": True})
        # v0.3: the flanks take the pin heads that stand within 0.4 mm of them in pockets of their outlines (the trigger and
        # hammer heads, 0.3 proud, both sides; the takedown pins' flush right ends, 0.2), so no flank face lies under a head
        for u, v in PINS:
            specs.append({"loop": pin_ring(u, v), "stages": [(0.0, 0.0, POLY), (0.0, HEAD_POCKET, POLY)], "floor": POLY})
        for u, v in TAKEDOWN_PINS:
            specs.append({"loop": takedown_end_ring(u, v), "sides": (-1,), "stages": [(0.0, 0.0, POLY), (0.0, HEAD_POCKET, POLY)],
                          "floor": POLY, "fill_transparent": True})
        return specs


# r06 (N6): the trigger opening's rim, the guard's sloped front face and the top of the backstrap
# (where the beavertail's hand round runs out) turn the flank's strokes by 30-90 deg on to their
# walls; their rims are hard edges (normals split), so those chart seams lie on a crease instead of
# a smooth surface.
# r08 (N7): the guard front's hard run covers its straight run and both rounds whole, ending where the flat runs start
# (the magazine-well mouth at (698.5, 359) and the bar's flat bottom at (742, 405)), not mid-round (r06-r07: a box
# that stopped inside the top round, a 26.5-degree step at (63.7, +-15.9, -52.3)).
GUARD_FRONT_HARD = ((698.5 - 1e-3, 359.0 - 1e-3), (742.0 + 1e-3, 405.0 + 1e-3))
GUARD_HARD_RIM = lambda q, is_hole: (is_hole or (GUARD_FRONT_HARD[0][0] <= q.x <= GUARD_FRONT_HARD[1][0]
                                                 and GUARD_FRONT_HARD[0][1] <= q.y <= GUARD_FRONT_HARD[1][1]))


# r09 (3): the backstrap's hard run (the grip-web crease) ends at outline point (897.68, 417.12), (-71.2, +-4.6, -88.3),
# where the backstrap top is flat across; its split runs on across the wall to the centre line there (r06-r08: it ended
# mid-surface, a 15-degree normal split pinched to nothing at that vertex).
# v0.2 (KG-22): the web is one R10 side-view round into the straight backstrap, with no crease (r06-r15: a hard run on the
# notch's backstrap top, and GUARD_HARD_RIM's box there)
WEB_SPLIT_END = lambda q: False


def build_frame(design, collection, palette):
    # r05 (R7, topology N3): the top inside the upper housing (z +0.4 mm) is a separate low-density
    # cap (12 triangles) instead of r04's wall strips and inset row under every top outline segment
    # (266 buried triangles); the flank's hidden top edge is left open inside the housing.
    on_top = lambda q: abs(q.y - FRAME_TOP) < 1e-3
    tops = [q for q in design.outline if on_top(q)]
    a, b = min(tops, key=lambda q: q.x), max(tops, key=lambda q: q.x)

    def top_cap(mesh, points, widths):
        # Six spans (under 100 mm), each two quads tented 0.05 mm about the centre line, so the
        # bmesh normal recalculation faces the open strip up (a flat strip came out facing down).
        n = 6
        drop = Vector((0.0, 0.05 / S))
        xs = [a.lerp(b, k / n) for k in range(n + 1)]
        ws = [design.frame_width(q) for q in xs]
        hole = getattr(design, "well_top", None) if design.detail else None
        span = None
        if hole:
            # r15: the spans over the well's open shaft (its top loop at z +0.3, welded in) become one holed cap
            hx = [co.x / MM for co in hole]
            X = [(U0 - q.x) * S for q in xs]
            over = [k for k in range(n) if min(X[k], X[k + 1]) < max(hx) + 1.0 and max(X[k], X[k + 1]) > min(hx) - 1.0]
            span = (min(over), max(over) + 1)
            k0, k1 = span
            ring = ([(Vector((X[k0], 0.0)), world(xs[k0].x, xs[k0].y, 0.0))]
                    + [(Vector((X[k], -ws[k])), world((xs[k] + drop).x, (xs[k] + drop).y, -ws[k])) for k in range(k0, k1 + 1)]
                    + [(Vector((X[k1], 0.0)), world(xs[k1].x, xs[k1].y, 0.0))]
                    + [(Vector((X[k], ws[k])), world((xs[k] + drop).x, (xs[k] + drop).y, ws[k])) for k in range(k1, k0 - 1, -1)])
            inner = [(Vector((co.x / MM, co.y / MM)), co) for co in hole]
            pts, tris = cdt([p for p, _ in ring], [[p for p, _ in inner]])
            known = ring + inner

            def lift(p):
                best = min(known, key=lambda item: (item[0] - p).length_squared)
                if (best[0] - p).length > 1e-3:
                    raise ValueError(f"top cap: unexpected CDT point {tuple(p)}")
                return best[1]
            for t in tris:
                mesh.face([lift(pts[i]) for i in t], POLY, [(pts[i].x, pts[i].y) for i in t])
            # its end stations' edges split the normals, so the spans either side keep r14's
            for k in (k0, k1):
                for side in (1, -1):
                    mesh.mark_sharp(world(xs[k].x, xs[k].y, 0.0), world((xs[k] + drop).x, (xs[k] + drop).y, side * ws[k]))
        for k, (q0, q1, w0, w1) in enumerate(zip(xs, xs[1:], ws, ws[1:])):
            if span and span[0] <= k < span[1]:
                continue
            for side in (1, -1):
                quad = [(q0, 0.0), (q1, 0.0), (q1 + drop, side * w1), (q0 + drop, side * w0)]
                if side < 0:
                    quad = quad[::-1]
                mesh.face([world(q.x, q.y, y) for q, y in quad], POLY, [((U0 - q.x) * S, y) for q, y in quad])

    lines = design.constraints()
    steiner = design.lattice()
    print(f"Frame lattice: {len(steiner)} Steiner points, {len(lines)} constraint lines")
    obj, _, _ = slab("Lower receiver, trigger guard and grip · continuous molded polymer", design.outline,
                     [design.opening], [design.outline_params, design.hole_params], design.field,
                     lines, collection, palette, design.side_material, design.wall_material,
                     design.flank_uv, steiner,
                     axis=lambda c: GRIP_CHART_AXIS if (c.x < -0.002 and c.z < -0.055) else X_AXIS,
                     panels=design.panels(), fill=24.0, flank_recesses=design.recesses(),
                     sharp_lines=design.sharp_lines(), skip_wall=lambda p, q: on_top(p) and on_top(q),
                     keep_inset=lambda q: not (on_top(q) and a.x + 30.0 < q.x < b.x - 30.0
                                               or design.detail and design.in_band(q)), extra=top_cap,
                     hard_rim=GUARD_HARD_RIM, cross_sharp=WEB_SPLIT_END,
                     wall_chart=design.wall_chart, skip_rows=design.in_band if design.detail else None,
                     arc_fix=design.band_arc_fix if design.detail else None,
                     metric_uv=design.metric_chart if design.detail else None,
                     wall_normals=lambda: getattr(design, "well_normals", None) if design.detail else None)
    return obj


# v0.2 (the family's KG-22 heel cap; r06-r15: the egg's cap on the 13.166-degree chevron plane with flat lip lands, a front
# release notch and the K-09 r11 / r12 land construction): a separate plate (slot 10), 6.0 along the grip axis from the
# split (s 82) to its bottom face (s 88), both square to the axis. Its plan is the grip's section grown 1.0 all round
# (32 x 49, kf.grip_section(grow=CAP_GROW)), its front 0.2 further forward so the finger lip stands 1.2 proud of the front
# strap, blended back to the 1.0 land round the front corners over CAP_LIP_BLEND of depth. The split edge has a 0.4 x 45
# deg break, the bottom perimeter an R1.5 round in eight 11.25-deg facets; the flanks run straight between. Its top sits
# 0.1 mm under the grip's cut (no doubled faces), so the split reads as a fine line.
CAP_SEGS = 8                                  # section corner facets (11.25 deg)
CAP_LIP = kf.CAP_FRONT_LIP[0] - kf.CAP_GROW   # the lip's extra 0.2 forward of the 1.0 land
CAP_LIP_BLEND = kf.CAP_FRONT_LIP[1]           # over the first 5.0 mm of depth behind the strap


def cap_loop(grow):
    """The cap's plan at a level: the KG-22 section grown by `grow`, (n, y) mm, counter-clockwise, its front pushed CAP_LIP
    forward (fading out over CAP_LIP_BLEND of depth). Every level has the same point structure."""
    base = kf.grip_section(segs=CAP_SEGS, grow=kf.CAP_GROW)
    loop = kf.grip_section(segs=CAP_SEGS, grow=grow)
    return [Vector((n - CAP_LIP * (1.0 - smoother((n0 + kf.CAP_GROW) / CAP_LIP_BLEND)), y))
            for (n, y), (n0, _) in zip(loop, base)]


def build_heel_cap(design, collection, palette):
    """The KG-22 heel cap: lofted plan levels (the split's 0.4 break, the straight flanks, the bottom's R1.5 round) and
    flat top and bottom faces; UVs metric, U round the perimeter on the walls."""
    mesh = Mesh("Grip heel cap", axis=lambda c: GRIP_CHART_AXIS)
    s_top = GRIP_SPLIT_S + 0.1
    brk, r_b = kf.CAP_SPLIT_CHAMFER, kf.CAP_BOTTOM_ROUND
    g = kf.CAP_GROW
    levels = [(s_top, g - brk), (s_top + brk, g)]
    for k in range(CAP_SEGS + 1):
        a = math.radians(90.0 * k / CAP_SEGS)
        levels.append((GRIP_BOTTOM_S - r_b + r_b * math.sin(a), g - r_b * (1.0 - math.cos(a))))
    to3d = lambda q, s: world(*ns_pt(q.x, s), q.y)
    loops = [cap_loop(grow) for _, grow in levels]
    # walls: U the perimeter's arc (mm) at the full plan, V the distance down the axis
    full = loops[1]
    arc = [0.0]
    for a_, b_ in zip(full, full[1:] + full[:1]):
        arc.append(arc[-1] + (b_ - a_).length)
    m = len(full)
    for (s0, _), (s1, _), l0, l1 in zip(levels, levels[1:], loops, loops[1:]):
        for k in range(m):
            j = (k + 1) % m
            mesh.face([to3d(l0[k], s0), to3d(l0[j], s0), to3d(l1[j], s1), to3d(l1[k], s1)], HEEL,
                      [(arc[k], s0), (arc[k + 1], s0), (arc[k + 1], s1), (arc[k], s1)])
    for loop, s in ((loops[0], s_top), (loops[-1], GRIP_BOTTOM_S)):
        pts, tris = cdt(loop)
        for t in tris:
            mesh.face([to3d(pts[i], s) for i in t], HEEL, [(pts[i].x, pts[i].y) for i in t])
    return mesh.finish(collection, palette)


def build_well_parts(collection, palette):
    """r13: the magazine catch's tip in its dark window in the well's left wall and the bolt catch's lower leg (closed
    shells, Lower hardware). The well's walls stand at |y| 13.2 (MAG_POCKET 13.5 less the r12 rim's 0.3). r15: the leg
    hangs from z -0.2, 0.2 mm under the housing's underside (r14: 0.4 mm into the well's roof, now open), against the
    polymer wall."""
    mesh = Mesh("Magwell catch tip and bolt-catch leg")
    wall = MAG_POCKET[0] - 0.3
    on_wall = lambda q, d: xz(q.x, wall - d, q.y)          # d: out of the wall into the well
    x0, x1, z0, z1, proud = CATCH_TIP
    tip = densify(rounded_rect(x0, z0, x1, z1, 0.6, corner=2), 3.0)
    # r14 (F5): from 0.3 mm into its pocket's floor (CATCH_WINDOW, cut in the Lower receiver's wall) to r13's face
    # r15: the dark controls finish kept (slot 3, one of the brief's two options): against the now polymer-lit wall,
    # framed by its dark pocket, it reads as a part; the metal finish (slot 4, the K-86 r05 F3) was tried and read darker
    # (the K-24's dark steel reflects the well's inside; reviews/r15-builder-ledger.json)
    prism(mesh, tip, on_wall, -(CATCH_WINDOW[4] + 0.3), proud, CTRL, scale=1.0, cap_uv=lambda q: (q.x, q.y))
    x0, x1, zb, y_in, toe = BOLT_CATCH_LEG
    roof = MAG_LIP_Z + MAG_POCKET[1] * S                    # the shaft's roof (z -0.6)
    leg = [Vector(q) for q in ((x0, zb), (x1 - toe, zb), (x1, zb + toe), (x1, roof + 0.4), (x0, roof + 0.4))]
    prism(mesh, leg, on_wall, -0.4, wall - y_in, CTRL, chamfer=(0.3, 0.3), scale=1.0, cap_uv=lambda q: (q.x, q.y))
    return mesh.finish(collection, palette, closed=True)


def build_paddle(design, collection, palette):
    """LOW-04: ambidextrous magazine-release paddle, 16 mm wide. r04 (A4): it sits in a 2 mm pocket
    in the guard's straight front face, its face 1.4 mm down and three 0.9 mm ribs at 2.5 mm pitch
    rising to 0.1 mm below the guard face, so nothing stands out of the side profile (r03: 2.4 mm
    proud with 1 mm teeth)."""
    mesh = Mesh("Magazine release paddle")
    a0, a1 = GUARD_FRONT_RUN
    t = (a1 - a0).normalized()
    n = Vector((t.y, -t.x)) if t.y * 1.0 - t.x * 0.0 < 0 else Vector((-t.y, t.x))
    if n.x < 0:
        n = -n                                   # into the guard (larger u)
    to3d = lambda q, d: world(*(a0 + t * (q.x / S) + n * (-d / S)), q.y)
    a, b, half, _ = PADDLE_POCKET
    body = densify(rounded_rect(a + 0.6, -half + 0.6, b - 0.6, half - 0.6, 1.2, corner=2), 6.0)   # 0.3 mm clear of the pocket walls
    ribs = [[Vector(q) for q in ((c - 0.45, -half + 1.2), (c + 0.45, -half + 1.2), (c + 0.45, half - 1.2), (c - 0.45, half - 1.2))]
            for c in (5.0, 7.5, 10.0)]
    prism(mesh, body, to3d, -(PADDLE_POCKET[3] + 0.3), -1.4, CTRL, chamfer=(0.3, 0.2), scale=1.0,
          cap_uv=lambda p: (p.x, p.y), base_cap=False, top_holes=ribs)
    for rib in ribs:
        prism(mesh, rib, to3d, -1.4, -0.1, CTRL, chamfer=(0.2, 0.2), scale=1.0, cap_uv=lambda p: (p.x, p.y),
              base_cap=False)
    return mesh.finish(collection, palette, closed=False)


# ------------------------------------------------------------- the upper housing

U_FRONT, U_REAR, V_TOP = 212.0, 1016.0, 210.0
X_FRONT, X_REAR = (U0 - U_FRONT) * S, (U0 - U_REAR) * S
H_UPPER = (V0 - V_TOP) * S
# Packet: 42 mm housing, flat sides. r03 edge breaks at the K-09's physical scale: crisp
# 3.0 x 2.8 mm top shoulder chamfers (the concept's 2.8 mm top band; 36 mm flat top, both
# chamfer edges hard-split), 1.5 mm bottom chamfers, 0.8 mm end breaks.
W_UPPER = 21.0
TOP_BREAK, BOTTOM_BREAK, END_BREAK = (3.0, 2.8), (1.5, 1.5), 0.8
# Y2K (kf.Y2K_ROUNDS["k24"]): the top chamfers become R4.0 rounds, the bottom ones R2.0 and the end breaks R2.5, in
# UPPER_ARC facets (15 / 22.5 deg); the section keeps its corner points (PROFILE_CORNERS) so every band and panel finds them.
UPPER_R_TOP = kf.Y2K_ROUNDS["k24"]["upper top long edges"][0]
UPPER_R_BOTTOM = kf.Y2K_ROUNDS["k24"]["upper bottom long edges"][0]
UPPER_ARC, UPPER_END_STEPS = (6, 4), 4
if Y2K:
    END_BREAK = kf.Y2K_ROUNDS["k24"]["upper end faces"][0]
SEAM_U, SEAM_WIDTH, SEAM_DEPTH = 426.0, 1.2, 0.8        # fore-end seam: the concept's dark wrap-around line
# TOP-01: flush MIL-STD-1913 recoil grooves across a 21.2 mm band of the top flat; 45-degree
# groove ends, dark floors. r04 (A1): 14 slots over the rear receiver only (x -85 to +50); the
# rest of the top is plain with one K-09-style sight channel, 6.5 x 0.6 mm with hard-split edges,
# from 3 mm ahead of the last slot to the front sight base (stopping 1 mm short of the seam).
RAIL_HALF, RAIL_GROOVE, RAIL_PITCH, RAIL_DEPTH, RAIL_RIM = 10.6, 5.23, 10.01, 2.5, 0.35
RAIL_FROM, RAIL_TO = 50.0, -90.0
CHANNEL_HALF, CHANNEL_DEPTH, CHANNEL_X = 3.25, 0.6, (53.0, 340.6)
RAIL_SKIP = ((337.5, 375.0), (256.0, 262.0), (-138.0, -93.0))   # front sight, seam, rear sight (x mm)
# UPR-01: housing end split slots 2.1 mm inside both ends (the concept's light end lines).
SPLIT_X, SPLIT_WIDTH, SPLIT_DEPTH = ((U0 - 215.0) * S, (U0 - 1013.0) * S), 1.2, 0.5   # slot centres (x mm)
if Y2K:     # 1.3 mm past the R2.5 end rounds, as they stand 1.3 past the 0.8 breaks (2.1 inside the ends)
    SPLIT_X = ((U0 - U_FRONT) * S - END_BREAK - 1.3, (U0 - U_REAR) * S + END_BREAK + 1.3)
# FRT-01 / REAR-01: end-plate split groove and socket-head screws (y, z mm).
FRONT_SPLIT = (-18.0, 2.6, 18.0, 54.0, 3.0)
FRONT_SCREWS = ((-12.0, 48.9), (12.0, 48.9))
REAR_SPLIT = ((-19.3, 1.7, 19.3, 55.0, 3.0), (-18.1, 2.9, 18.1, 53.8, 1.8))   # REAR-01: outer and inner loops
# r04: the rear screws sit inside the rear end-plate split line (REAR-01), above the stock collar (its top z 48.3). v0.3: D4
# centred in that band, 0.75 clear of the collar and the split (r04-v0.2: D5 at z 51, 0.2 over the collar, 0.3 to the split)
REAR_SCREWS, SCREW_R_REAR = ((-13.0, 51.05), (13.0, 51.05)), 2.0
INDICATOR_DROP = 0.0
if Y2K:
    # the R2.5 end rounds take 2.5 off each end plate's edge: both split lines keep 1.0 of land inside the round (v0.3;
    # v0.2: 0.7), the rear one 1.8 in at the sides and 1.8 / 1.7 at the top and bottom; the screws and the indicator drop
    # with the plates' top lines (front screws 0.65 clear of the split, the indicator 0.5). The rear plate keeps 3.7 mm
    # between the collar and the split: D3 screws centred there, 0.35 clear of both (v0.2: D5 sunk 1.4 into the collar)
    FRONT_SPLIT = (-17.5, 3.5, 17.5, 53.2, 3.0)
    FRONT_SCREWS = ((-12.0, 48.6), (12.0, 48.6))
    REAR_SPLIT = ((-17.5, 3.5, 17.5, 53.2, 3.0), (-16.3, 4.7, 16.3, 52.0, 1.8))
    REAR_SCREWS, SCREW_R_REAR = ((-13.0, 50.15), (13.0, 50.15)), 1.5
    INDICATOR_DROP = 1.3
SCREW_R_FRONT = 2.75
# v0.3: the end-plate screws sit in pockets this deep, short of the stock collar 0.4 mm inside the rear face
END_SCREW_SEAT = 0.35
# A12 / RUP-04: flush emblem inlays (own slot) on both receiver flanks.
LEFT_EMBLEM = (671.0, 238.0, 0.95, 0.93)
RIGHT_EMBLEM = (681.7 + 18.0 / S, 239.6, 0.7203, 0.7203)    # r07 (P1): 18 mm aft (x 2-62), clear of the deflector
# RUP-02: the charging slot gets an L lock notch (9 x 9 mm) down from its rear end.
CHARGE_NOTCH = 9.0 / S              # notch depth below the slot (units)
CHARGE_NOTCH_W = 12.84 / S          # r07 (P3): 12.0 mm between its inner walls (x 158.6-170.6; r01-r06: 8.2), the 10 mm stem
                                    # enters it with 1 mm each side; 12.84 mm at the flank edge
GROOVE_PATH = "M0 0H9Q11 0 12 2L25 33Q26 35 24 37L20 41H15Q13 41 12 38L-2 3Q-3 0 0 0Z"
GROOVE_AXIS = Vector((13.5, 33.0))
FRONT_GROOVES = (264, 286, 308, 330, 352)
REAR_GROOVES = (841, 863, 885, 907, 929, 951)
GROOVE_Y = 235
GROOVE_DEPTH, GROOVE_RIM = 2.4, 0.35
CENTRAL_RECESS = (580, 240, 644, 263, 6.0)
# r07 (P1): the right port opening is x 84-134, z 17-34 mm (50 x 17, the packet's 45-55 x 15-18) round the
# bolt face at battery (x 131.5) on the bore (z 25); its outer edge is 3.5 mm outside the opening and the
# frame step face (y -20.4) 2.8 mm (r01-r06: x 102.9-145.6, z 23.8-33.6, 19 mm ahead of the bolt face).
PORT_OPENING = (84.0, 17.0, 134.0, 34.0)
EJECTION_PORT = (U0 - (PORT_OPENING[2] + 3.5) / S, V0 - (PORT_OPENING[3] + 3.5) / S,
                 U0 - (PORT_OPENING[0] - 3.5) / S, V0 - (PORT_OPENING[1] - 3.5) / S, 6.5)
DEFLECTOR = (66.0, 18.0, 80.0, 40.0)            # r07 (P1): the case-deflector boss 19 mm aft with the port
UPPER_GRAPHIC = ("M0 21L20 0H83L74 10H24L14 21Z", "M43 29L52 20H87L105 1H119L93 29Z")
GRAPHIC_DEPTH = 0.3
UPPER_BAYS = (238, 400, 436, 575, 660, 800, 830, 985)
BARREL_Z = (V0 - 255.25) * S
# r11 (C): the moving parts, each its own object under Klali's node name (gunparts.mjs NODE_ORDER: magazine, action,
# trigger; Klali adds dust_cover and charger), its origin on its pivot (gunholds.mjs: the magazine's seat, the trigger's
# top, the action's box centre; the dust cover's hinge axis, the charger's rest point). The r05 mechanism drawing
# (generated/r05-review-mechanism/schematics/k24-mechanism-layout.json; mech x = world x + 6.3, z the same) places the
# bolt face at battery at x 133.7 (mech +140), the carrier, 175 long, over x -31.3..143.7 (mech -25..+150; the op-rod at
# z 43.5 strikes its key's front face), the stroke 85 to the bolt face at x 48.7 (mech +55), the hold-open at x 67.2
# (mech +73.5) and the barrel extension from x 121.7 (mech +128).
BOLT_FACE_X, CARRIER_X = 133.7, (-31.3, 143.7)
ACTION_TRAVEL, ACTION_HOLD_OPEN = 85.0, 66.5
# r12 (M3): the charger drives the carrier through a hidden link and hook (CHARGE_HOOK) whose rear face stands CHARGE_DEAD
# ahead of the key's front face at rest; with the charger down in its notch the carrier sits at its hold-open. So the
# knob's travel to the notch is ACTION_HOLD_OPEN + CHARGE_DEAD = 69.8 mm: the slot's rear end and its L notch stand 6.38 mm
# further forward (u 560.886, the notch's inner walls x 164.98-176.98; r07-r11: u 570, 76.18 mm of travel, which held
# the carrier at 72.9, past its 66.5 hold-open). The r05 drawing's charging stroke of at least 66 mm on the carrier
# holds (66.5). 452.0 is CHARGE_AXIS's u, the knob's rest station.
CHARGE_DEAD = 3.3
CHARGE_SLOT = (440, 219, 452.0 + CHARGE_NOTCH_W / 2 + (ACTION_HOLD_OPEN + CHARGE_DEAD) / S, 232, 5.5)
# r12 (M3, the r11 mechanism review's M3): the hook (x, y, z extents at rest, mm): its rear face CHARGE_DEAD ahead of the
# key, 0.5 mm behind the cavity's front wall, 0.5 mm under its roof; it reaches across the right wall (y -16) to y -3.0,
# 2.0 mm over the key's right edge, and over z 43.0-50.5 bears on the key's face (z 38.5-48) by 5.0 mm, and still by
# 3.05 mm once dropped 8.95 mm into the notch. The link plate (y, z) runs inside the receiver's right wall from the hook
# forward to 0.05 mm short of the charger strip's rear end (the strip's 43.75-47.95 band, its foot raised to 44.5 so it
# stays 0.85 mm over the port's top wall once dropped). The cavity's right wall carries the hidden slot both run in
# (charge_hook_slot); its front end face and the solid beyond hold the link's front part, inside the wall, by design.
CHARGE_HOOK = (CARRIER_X[1] + CHARGE_DEAD, CARRIER_X[1] + CHARGE_DEAD + 2.5, -18.4, -3.0, 43.0, 50.5)
CHARGE_LINK = (-17.4, -16.7, 44.5, 47.95)   # v0.3: 0.7 thick, 0.6 behind the slot floor and 0.7 inside the cavity wall (r12-v0.2: 1.5, 0.1 / 0.4)
CARRIER_R, CARRIER_FRONT_X, CARRIER_FLAT_Y, CARRIER_CHAMFER = 12.5, 118.7, -11.25, 0.8   # AR carrier 0.985 in
# the top rib (the recoil guide's seat) and the key: half-width, its foot (above the bore axis), the rib's top, the key's
# underside (over the barrel extension) and top, the key's and the rib's ramp stations (x)
CARRIER_RIB = (5.0, 11.0, 45.5, 38.5, 48.0, 104.0, 96.0)
BOLT_R, LUG_R, LUG_X, BOLT_TAIL_X, EXTRACTOR_X = 6.7, 9.5, 129.8, 116.7, 119.2   # AR bolt 0.528 in, lugs 0.750 in
FACE_RECESS, FIRING_PIN_R = (4.85, 1.1), 1.0      # the case-head counterbore 9.7 x 1.1
SERRATIONS = (86.0, 8, 1.8, 0.9, 0.7, 4.0)        # forward-assist notches on the right flat: x, count, pitch, width, depth, half-height
# gas vents on the right flat (x, radius, depth). r12 (T-13): the x 110 vent ends 4.0 deep (floor y -7.25), 0.4 mm outside
# the bolt bore (r11: 6.0 deep, through the bore's wall, so its back faces showed through the open port); the x 104 vent
# lies behind the bore's floor and keeps 6.0
VENTS = ((104.0, 1.5, 6.0), (110.0, 1.5, 4.0))
CAVITY_HALF, CAVITY_X, CAVITY_Z = 16.0, (-125.0, 150.0), (4.0, 51.0)    # the receiver's inside (5 mm walls)
BARREL_EXT = (121.7, 12.75, 9.75, 4.8)            # its rear face (x), outer, bolt-bore and chamber radii
# r15 (the r15 brief, shaft top): the feed window through the housing's underside over the magazine well, the receiver's
# floor (z 0 to CAVITY_Z[0]) cut as a 45-degree chamfered (mitred) octagon 18 mm across, x 75-129 at z 0; its front wall is
# a 45-degree feed ramp rising through the floor to x 133 at z 4, under the chamber mouth (BOLT_FACE_X + 0.2) and ahead of
# the top round's nose. Up the well the view ends on the bolt carrier's underside (z 12.5), the bolt and the barrel
# extension's rear; the housing's underside round the window (4.2-14.5 mm wide inside the well's walls) closes the shaft.
FEED_WINDOW = (75.0, 129.0, 9.0, 2.0)            # rear and front x at z 0, half-width, corner chamfer (mm)


def feed_window_loops():
    """(x, y) mm loops of the feed window at the housing's underside (z 0) and at the cavity's floor (z CAVITY_Z[0]):
    the same octagon, its front edge moved forward by the floor's thickness (the 45-degree ramp)."""
    x0, x1, h, c = FEED_WINDOW
    run = CAVITY_Z[0]

    def loop(front):
        return [Vector(q) for q in ((x0 + c, -h), (front - c, -h), (front, -h + c), (front, h - c), (front - c, h),
                                    (x0 + c, h), (x0, h - c), (x0, -h + c))]
    return loop(x1), loop(x1 + run)
DUST_HINGE = (-(W_UPPER - 1.0), PORT_OPENING[1] + 0.5)     # (y, z): the cover plate's outer lower edge
# r12 (T-12): the hinge-rod stubs are 1.5 mm (r 0.75, 12 segments: 0.39 mm facets), 0.25 mm inside the flank on the r11
# axis (r11: r 0.35, 10 segments, 80 slivers; a real AR ejection-port cover pin is 2.3-2.4 mm)
DUST_ROD_R, DUST_ROD_SEGS, DUST_OPEN_DEG = 0.75, 12, 150.0
# v0.2 (KT-1): 12 deg about its pin, which is the node's pivot (r11-r15: 10 deg about its top, 7 about the true pin)
TRIGGER_PULL_DEG, TRIGGER_PIN_DEG = kf.TRIGGER_PULL_DEG, kf.TRIGGER_PULL_DEG
EJECT_DIR = Vector((-0.40, -0.85, 0.35)).normalized()      # up, to the right and rearward
SUPPORT_X = 296.0                                 # the fore-end's underside, midway from the lower's nose to its front
SUPPORT_Z = -16.8          # r12 (M2): on the fore-end's underside there (r11: z 0, the parting plane inside the fore-end)
GRIP_HAND_S = kf.HAND_S_FRACTION * GRIP_SPLIT_S    # v0.2 (KG-22): 41.0, half way from G0 to the split, at mid-depth (r12-r15: 44)
POCKET_R, POCKET_DEPTH = 10.6, 6.6
# r06 (UPR-02): fore-end retention cross bolt, axis along Y (square to both flanks) at x 252, z 8 just
# behind the fore-end seam: a 7 mm head (v0.3: D7 round; r06-v0.2: a hex, flats parallel to the parting plane) 0.8 mm proud on the
# right, a flush 6 mm round end in a 7 mm bore on the left.
# r08 (N8): x 248 (r06-r07 252), 6.4 mm of land from the head to the fore-end seam groove.
CROSS_BOLT, CROSS_BOLT_HEX, CROSS_BOLT_END = Vector((248.0, 8.0)), (7.0, 0.8), (3.0, 3.5, 1.5)
# r06 (FRT-02): two vent slots on the fore-end face plate below the barrel pocket, mirrored about the
# centre plane at the K-series 22-degree slant (tops outward), 4 mm wide, 3 mm deep below the plate,
# 11 mm long: the longest that keeps 1.2 mm lands to the plate edge and the pocket (spec 12 mm).
FRONT_VENTS = (10.06, 13.7, 4.0, 11.0, 3.0)
# r06 (TOP-03): rail slot numbers on the right top shoulder, every 5th slot counted from the front.
RAIL_NUMBERS = (5, 10)
RAIL_NUMBER_SIZE = (2.5, 0.45, 0.5, 0.12)      # cap height, stroke, gap, raise (mm)


def rail_number_stations():
    """x (mm) of shared vertices on the right top shoulder's edges, 5 mm either side of each number,
    so the shoulder panel's triangles round the numbers stay short (one long panel fanned slivers to
    its corners) and the neighbouring flank and top panels keep matching edges."""
    grooves = rail_grooves()
    return sorted(0.5 * sum(grooves[n - 1]) + d for n in RAIL_NUMBERS for d in (-5.0, 5.0))
FRONT_RECESS = (-15.0, 7.0, 15.0, 43.0, 4.0)
INDICATOR_SLOT = (-6.0, 50.6 - INDICATOR_DROP, 6.0, 52.8 - INDICATOR_DROP, kf.INDICATOR_LENS[1] / 2)   # v0.2 (KC-1): a
# 12.0 x 2.2 full pill (r01-r15: R1.0)


def profile(inset=0.0):
    """Upper cross-section (y, z) in mm: broad top break, smaller bottom break. Y2K: R4 top and R2 bottom rounds; with an
    inset, the rounded rectangle moved in by it (radii reduced, at least 0.1), so the end rounds' rings share one point
    structure."""
    w, h = W_UPPER, H_UPPER
    if Y2K:
        d = inset
        rt, rb = max(UPPER_R_TOP - d, 0.1), max(UPPER_R_BOTTOM - d, 0.1)
        nt, nb = UPPER_ARC
        w, z0, z1 = w - d, d, h - d
        arc = lambda cy, cz, r, a0, n: [Vector((cy + r * math.cos(math.radians(a0 + 90.0 * k / n)),
                                                cz + r * math.sin(math.radians(a0 + 90.0 * k / n)))) for k in range(1, n)]
        return ([Vector((-w + rb, z0)), Vector((w - rb, z0))] + arc(w - rb, z0 + rb, rb, -90.0, nb)
                + [Vector((w, z0 + rb)), Vector((w, z1 - rt))] + arc(w - rt, z1 - rt, rt, 0.0, nt)
                + [Vector((w - rt, z1)), Vector((-w + rt, z1))] + arc(-w + rt, z1 - rt, rt, 90.0, nt)
                + [Vector((-w, z1 - rt)), Vector((-w, z0 + rb))] + arc(-w + rb, z0 + rb, rb, 180.0, nb))
    (ty, tz), (by, bz) = TOP_BREAK, BOTTOM_BREAK
    ring = [Vector(p) for p in ((-w + by, 0), (w - by, 0), (w, bz), (w, h - tz),
                                (w - ty, h), (-w + ty, h), (-w, h - tz), (-w, bz))]
    return offset(ring, inset) if inset else ring


def _profile_corners():
    if not Y2K:
        return tuple(range(8))
    nt, nb = UPPER_ARC
    return (0, 1, 1 + nb, 2 + nb, 2 + nb + nt, 3 + nb + nt, 3 + nb + 2 * nt, 4 + nb + 2 * nt)


PROFILE_CORNERS = _profile_corners()     # the section's eight corner points (the faces between them: 0 bottom, 1 the
                                         # bottom-right break, 2 the right flank, 3 its top break, 4 the top, 5-7 the left)


def profile_segments(faces):
    """Segment indices of the section's logical faces (one each, or a round's facets)."""
    m = len(profile())
    c = list(PROFILE_CORNERS) + [m]
    return [k for f in faces for k in range(c[f], c[f + 1])]


def concept_xz(points):
    return [Vector(((U0 - p.x) * S, (V0 - p.y) * S)) for p in points]


def shrink(loop, inset, axis):
    """Affine inset of a convex slot along and across its axis (keeps one-to-one points)."""
    a = axis.normalized()
    n = Vector((-a.y, a.x))
    c = sum(loop, Vector((0, 0))) / len(loop)
    half_a = max(abs((p - c).dot(a)) for p in loop)
    half_n = max(abs((p - c).dot(n)) for p in loop)
    ka, kn = (half_a - inset) / half_a, (half_n - inset) / half_n
    return [c + a * ((p - c).dot(a) * ka) + n * ((p - c).dot(n) * kn) for p in loop]


def _groove_pill():
    """Y2K: the slanted groove's upright pill (concept units): its wall-to-wall width square to GROOVE_AXIS, and the
    length that keeps its open area (kf.pill_for_slot), about the outline's area centroid."""
    pts = parse_path(GROOVE_PATH, spacing=0.5, max_straight=0.5)
    area = signed_area(pts)
    cx = sum((a.x + b.x) * (a.x * b.y - b.x * a.y) for a, b in zip(pts, pts[1:] + pts[:1])) / (6 * area)
    cy = sum((a.y + b.y) * (a.x * b.y - b.x * a.y) for a, b in zip(pts, pts[1:] + pts[:1])) / (6 * area)
    a = GROOVE_AXIS.normalized()
    nrm = Vector((-a.y, a.x))
    width = abs((Vector((12.0, 2.0)) - Vector((-2.0, 3.0))).dot(nrm) + (Vector((25.0, 33.0)) - Vector((12.0, 38.0))).dot(nrm)) / 2
    length, width = kf.pill_for_slot(width, abs(area) / width)
    return Vector((cx, cy)), length, width


GROOVE_PILL = _groove_pill()


def groove(x0):
    if Y2K:
        c, length, width = GROOVE_PILL
        return [q + Vector((x0, GROOVE_Y)) for q in kf.pill_outline(c.x, c.y, length, width, 90.0, end_segments=8,
                                                                       side_segments=6)]
    pts = parse_path(GROOVE_PATH, spacing=3.5)
    return [Vector((p.x + x0, p.y + GROOVE_Y)) for p in pts]


def panel(mesh, outer, holes, to3d, mat, lines=(), uv=None):
    """Planar CDT face; optional bay lines keep triangles following the feature layout."""
    pts, tris = cdt(outer, holes, [(line, False) for line in lines])
    for t in tris:
        mesh.face([to3d(pts[i], 0.0) for i in t], mat, [uv(pts[i]) for i in t] if uv else None)


def rail_grooves():
    """(x0, x1) spans of the flush recoil grooves, front to rear."""
    spans = []
    x1 = RAIL_FROM
    while x1 - RAIL_GROOVE >= RAIL_TO:
        x0 = x1 - RAIL_GROOVE
        if not any(a - 1.0 < x1 and x0 < b + 1.0 for a, b in RAIL_SKIP):
            spans.append((x0, x1))
        x1 -= RAIL_PITCH
    return spans


def channel(mesh, outer, inner, depth, to3d, mat, floor_uv=None):
    """Annular groove between two loops with the same point count: walls and a flat floor."""
    for loop, flip in ((outer, False), (inner, True)):
        s = arc_lengths(loop)
        n = len(loop)
        for k in range(n):
            j = (k + 1) % n
            quad = [to3d(loop[k], 0.0), to3d(loop[j], 0.0), to3d(loop[j], depth), to3d(loop[k], depth)]
            uvs = [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], depth), (s[k], depth)]
            mesh.face(quad[::-1] if flip else quad, mat, uvs[::-1] if flip else uvs)
    pts, tris = cdt(outer, [inner])
    for t in tris:
        mesh.face([to3d(pts[i], depth) for i in t], mat, [floor_uv(pts[i]) for i in t] if floor_uv else None)


def screw_ring(centre, radius, segs=ROUND_HEAD_SEGS):
    """The head's outline; v0.3: its host leaves exactly this loop open, so no host face lies under the head."""
    return circle(centre.x, centre.y, radius, segs, phase=math.pi / segs)


def socket_screw(mesh, centre, radius, proud, embed, to3d, segs=ROUND_HEAD_SEGS, socket=0.45, mat=CTRL, base_cap=True,
                 seated=False):
    """Socket-head cap screw on a flat face: a short cylinder with a 0.3 mm top chamfer and a
    hex socket (across flats = socket * head diameter) 1.2 mm deep with a dark floor. v0.3: a 32-segment head (r04-v0.2:
    an open octagon) standing in a pocket of the same outline (screw_ring) in its host, so no host face lies under the
    head (v0.2: the socket floor 0.05 mm over the host's hidden face). Closed (base_cap) with its socket floor 0.15 over its
    base, or seated: open at its base on the pocket's floor at depth embed, its socket running down to that floor (the
    host's dark pocket floor is the socket's)."""
    ring = screw_ring(centre, radius, segs)
    top = circle(centre.x, centre.y, radius - 0.3, segs, phase=math.pi / segs)
    hexagon = socket_hexagon(centre, radius, socket)
    s = arc_lengths(ring)
    for k in range(segs):
        j = (k + 1) % segs
        mesh.face([to3d(ring[k], -embed), to3d(ring[j], -embed), to3d(ring[j], proud - 0.3), to3d(ring[k], proud - 0.3)],
                  mat, [(s[k], -embed), (s[k + 1], -embed), (s[k + 1], proud - 0.3), (s[k], proud - 0.3)])
        mesh.face([to3d(ring[k], proud - 0.3), to3d(ring[j], proud - 0.3), to3d(top[j], proud), to3d(top[k], proud)], mat,
                  [(s[k], proud - 0.3), (s[k + 1], proud - 0.3), (s[k + 1], proud + 0.12), (s[k], proud + 0.12)])
    if base_cap and not seated:
        pts, tris = cdt(ring)
        for t in tris:
            mesh.face([to3d(pts[i], -embed) for i in t], mat)
    pts, tris = cdt(top, [hexagon])
    for t in tris:
        mesh.face([to3d(pts[i], proud) for i in t], mat)
    # r04: the socket is the screw's own finish (hardware shares one primitive per object); its
    # depth reads by shape.
    depth = proud + embed if seated else min(1.2, proud + embed - 0.15)     # socket floor clear of the embedded base
    recess(mesh, [(hexagon, -proud, mat), (hexagon, -proud + depth, mat)], lambda p, d: to3d(p, -d), mat, floor=not seated)


def socket_hexagon(centre, radius, socket=0.45):
    """The socket's outline (socket_screw's hexagon)."""
    return circle(centre.x, centre.y, socket * radius / math.cos(math.pi / 6), 6, phase=math.pi / 6)


def build_upper(collection, palette, detail):
    mesh = Mesh("Upper housing · fore-end and receiver shell")
    full = profile()
    x_hi, x_lo = X_FRONT - END_BREAK, X_REAR + END_BREAK
    xs_a = (U0 - SEAM_U) * S + SEAM_WIDTH / 2     # seam front wall
    xs_b = xs_a - SEAM_WIDTH                       # seam rear wall
    w, h = W_UPPER, H_UPPER
    pc = PROFILE_CORNERS
    bot_y, top_y = full[pc[1]].x, full[pc[4]].x         # the bottom and top flats' half-widths
    m_ring = len(full)

    def ring3d(ring, x):
        return [xz(x, p.x, p.y) for p in ring]

    def band(ra, xa, rb, xb, faces=range(8)):
        a, b = ring3d(ra, xa), ring3d(rb, xb)
        for k in profile_segments(faces):
            j = (k + 1) % m_ring
            mesh.face([a[k], a[j], b[j], b[k]], UPPER)

    if Y2K:
        # the R2.5 end rounds: UPPER_END_STEPS rings of the inset section round each end
        steps = [math.radians(90.0 * k / UPPER_END_STEPS) for k in range(UPPER_END_STEPS + 1)]
        rings = [(profile(END_BREAK * (1.0 - math.sin(a))), END_BREAK * (1.0 - math.cos(a))) for a in steps]
        for (ra, da), (rb, db) in zip(rings, rings[1:]):
            band(ra, X_FRONT - da, rb, X_FRONT - db)
            band(rb, X_REAR + db, ra, X_REAR + da)
    else:
        band(profile(END_BREAK), X_FRONT, full, x_hi)
        band(full, x_lo, profile(END_BREAK), X_REAR)
    if detail:
        band(full, x_hi, full, xs_a, faces=(0, 1, 3, 5, 7))
        # r15: the underside behind the seam is a panel round the feed window (r14: band face 0, one quad); its corners
        # keep the band's exact coordinates, and the window's walls and ramp rise to the cavity's floor (receiver_cavity)
        under = [Vector(p) for p in ((x_lo, -bot_y), (xs_b, -bot_y), (xs_b, bot_y), (x_lo, bot_y))]
        exact_under = {(round(p.x, 3), round(p.y, 3)): xz(xx, yy, 0.0) for p, (xx, yy) in
                       zip(under, ((x_lo, -bot_y), (xs_b, -bot_y), (xs_b, bot_y), (x_lo, bot_y)))}

        def to_under(q, d):
            hit = exact_under.get((round(q.x, 3), round(q.y, 3))) if d == 0.0 else None
            return hit if hit is not None else xz(q.x, q.y, d)
        win_lo, win_hi = feed_window_loops()
        panel(mesh, under, [win_lo], to_under, UPPER)
        recess(mesh, [(win_lo, 0.0, UPPER), (win_hi, CAVITY_Z[0], UPPER)], to_under, UPPER, floor=False)
        if Y2K:     # the right top round (face 5) is a band; its rail numbers move to the top flat (rail_numbers_top)
            band(full, xs_b, full, x_lo, faces=(1, 3, 5, 7))
        else:
            band(full, xs_b, full, x_lo, faces=(1, 3, 7))
            rail_number_shoulder(mesh, x_lo, xs_b)
        band(full, xs_a, full, xs_b, faces=(0, 1, 7))
        # Wrap-around seam groove over the sides and top (the parting face stays whole). r04 (B5):
        # it stops 1 mm above the lower chamfer (r03 ran it into the chamfer, leaving a 0.27-0.5 mm
        # knife edge), with a 1 mm strip of flank below each end.
        z_end = full[pc[2]].y + 1.0
        upper_ring = [Vector((w, z_end))] + full[pc[3]:pc[6] + 1] + [Vector((-w, z_end))]
        inner = offset(upper_ring, SEAM_DEPTH, closed=False, ccw=signed_area(full) > 0)
        inner[0] = Vector((w - SEAM_DEPTH, z_end))
        inner[-1] = Vector((-w + SEAM_DEPTH, z_end))
        for yy in (w, -w):
            strip = [xz(xs_a, yy, full[pc[2]].y), xz(xs_b, yy, full[pc[2]].y), xz(xs_b, yy, z_end), xz(xs_a, yy, z_end)]
            mesh.face(strip, UPPER)
        for xa_, xb_, flip in ((xs_a, xs_a, False), (xs_b, xs_b, True)):
            for k in range(len(upper_ring) - 1):
                quad = [xz(xa_, *upper_ring[k]), xz(xa_, *upper_ring[k + 1]), xz(xa_, *inner[k + 1]), xz(xa_, *inner[k])]
                mesh.face(quad[::-1] if flip else quad, UPPER)
        for k in range(len(upper_ring) - 1):
            mesh.face([xz(xs_a, *inner[k]), xz(xs_a, *inner[k + 1]), xz(xs_b, *inner[k + 1]), xz(xs_b, *inner[k])], SHADOW)
        for outer_pt, inner_pt in ((upper_ring[0], inner[0]), (upper_ring[-1], inner[-1])):
            mesh.face([xz(xs_a, *outer_pt), xz(xs_b, *outer_pt), xz(xs_b, *inner_pt), xz(xs_a, *inner_pt)], UPPER)
        spans = [(xs_a, x_hi), (x_lo, xs_b)]
    else:
        band(full, x_hi, full, x_lo, faces=(0, 1, 3, 5, 7))
        spans = [(x_lo, x_hi)]
    z_lo, z_hi = full[pc[2]].y, full[pc[3]].y

    def emblem(u0, v0, ku, kv, mirror):
        loops = []
        for path in UPPER_GRAPHIC:
            loop = [Vector((u0 + ku * ((119.0 - q.x) if mirror else q.x), v0 + kv * q.y))
                    for q in parse_path(path, max_straight=1e9)]
            loops.append(concept_xz(loop[::-1] if mirror else loop))
        return loops

    for side in (1, -1):
        def to_side(p, depth, side=side):
            return xz(p.x, side * (W_UPPER - depth), p.y)
        holes = []
        if detail:
            if side > 0:
                # r06 (UPR-02): the cross bolt's flush round end sits in a dark 1.5 mm bore (Upper hardware).
                bore = circle(CROSS_BOLT.x, CROSS_BOLT.y, CROSS_BOLT_END[1], ROUND_HEAD_SEGS)
                holes.append(bore)
                recess(mesh, [(bore, 0.0, SHADOW), (bore, CROSS_BOLT_END[2], SHADOW)], to_side, SHADOW)
            for x0 in FRONT_GROOVES + REAR_GROOVES:
                outline = groove(x0)
                axis = Vector((0.0, 1.0)) if Y2K else GROOVE_AXIS
                rim = shrink(outline, GROOVE_RIM / S, axis)
                floor = shrink(outline, (GROOVE_RIM + 0.2) / S, axis)
                o = concept_xz(outline)
                holes.append(o)
                recess(mesh, [(o, 0.0, UPPER), (concept_xz(rim), GROOVE_RIM, SHADOW),
                              (concept_xz(floor), GROOVE_DEPTH, SHADOW)], to_side, SHADOW)
            for xc in SPLIT_X:
                slot = rounded_rect(xc - SPLIT_WIDTH / 2, z_lo + 1.2, xc + SPLIT_WIDTH / 2, z_hi - 1.2, 0.6, corner=3)
                holes.append(slot)
                recess(mesh, [(slot, 0.0, SHADOW), (slot, SPLIT_DEPTH, SHADOW)], to_side, SHADOW)
            # A12 / RUP-04: the paired-slash emblem is a flush inlay in its own finish (no walls).
            for loop in emblem(*(LEFT_EMBLEM if side > 0 else RIGHT_EMBLEM), mirror=side < 0):
                holes.append(loop)
                pts, tris = cdt(loop)
                for t in tris:
                    mesh.face([to_side(pts[i], 0.0) for i in t], GRAPHIC)
            if side > 0:
                cut = rounded_rect(*CENTRAL_RECESS, corner=4)
                stages = [(concept_xz(cut), 0.0, UPPER), (concept_xz(offset(cut, 1.0)), 0.6, UPPER),
                          (concept_xz(offset(cut, 4.2)), 0.6, SHADOW), (concept_xz(offset(cut, 5.0)), 3.5, SHADOW)]
                holes.append(stages[0][0])
                recess(mesh, stages, to_side, SHADOW)
                for points, tris, height in upper_marks(1):
                    weld_mark(mesh, points, tris, height, to_side, holes)
            else:
                for points, tris, height in upper_marks(-1):
                    weld_mark(mesh, points, tris, height, to_side, holes)
                # RUP-01 brass deflector, r04: a boss welded into the flank (r03: a separate part
                # sunk 0.4 mm into it), 5 mm proud at its rear, running out toward the port.
                deflector = densify(rounded_rect(*DEFLECTOR, 2.5, corner=3), 6.0)
                holes.append(deflector)
                proud = lambda p: 0.6 + 4.4 * smoother((DEFLECTOR[2] - p.x) / 12.0)
                prism(mesh, deflector, lambda p, d: xz(p.x, -d, p.y), W_UPPER, lambda p: W_UPPER + proud(p), UPPER,
                      chamfer=(0.8, 0.6), scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=False)
                port = rounded_rect(*EJECTION_PORT, corner=5)
                stages = [(concept_xz(port), 0.0, UPPER), (concept_xz(offset(port, 1.0)), 0.6, UPPER),
                          (concept_xz(offset(port, 4.0)), 0.6, SHADOW), (concept_xz(offset(port, 5.0)), 4.0, SHADOW)]
                holes.append(stages[0][0])
                # r11 (C3): the port opens through the wall into the receiver's cavity, where the bolt carrier stands
                # behind it (r03-r10: a dark floor 4.0 deep)
                stages.append((stages[-1][0], W_UPPER - CAVITY_HALF, SHADOW))
                recess(mesh, stages, to_side, SHADOW, floor=False)
                receiver_cavity(mesh, stages[-1][0])
                slot = charge_slot_outline()
                stages = [(concept_xz(slot), 0.0, UPPER), (concept_xz(offset(slot, 0.5)), 0.35, UPPER),
                          (concept_xz(offset(slot, 0.6)), 3.0, SHADOW)]
                holes.append(stages[0][0])
                recess(mesh, stages, to_side, SHADOW)
        for x0, x1 in spans:
            rect = [Vector(p) for p in ((x0, z_lo), (x1, z_lo), (x1, z_hi), (x0, z_hi))]
            if detail and side < 0 and not Y2K:     # r06 (TOP-03): the shoulder's stations on the flank's top edge
                rect[3:3] = [Vector((x, z_hi)) for x in reversed(rail_number_stations()) if x0 < x < x1]
            if detail:     # weld points for the seam groove's raised ends
                if abs(x0 - xs_a) < 1e-6:
                    rect.append(Vector((x0, z_lo + 1.0)))
                if abs(x1 - xs_b) < 1e-6:
                    rect.insert(2, Vector((x1, z_lo + 1.0)))
            mine = [hole for hole in holes if x0 < hole[0].x < x1]
            hole_spans = [(min(q.x for q in hl) - 0.6, max(q.x for q in hl) + 0.6) for hl in mine]
            bays = [[Vector(((U0 - u) * S, z_lo + 0.8)), Vector(((U0 - u) * S, z_hi - 0.8))]
                    for u in UPPER_BAYS if x0 + 1 < (U0 - u) * S < x1 - 1
                    and not any(a < (U0 - u) * S < b for a, b in hole_spans)] if detail else []
            panel(mesh, rect, mine, to_side, UPPER, bays)

    # Top flat: the flush recoil-groove band (TOP-01).
    def to_top(p, depth):
        return xz(p.x, p.y, H_UPPER - depth)
    grooves = rail_grooves() if detail else []
    for x0, x1 in spans:
        rect = [Vector(p) for p in ((x0, -top_y), (x1, -top_y), (x1, top_y), (x0, top_y))]
        if detail and not Y2K:          # r06 (TOP-03): the shoulder's stations on the top's right edge
            rect[1:1] = [Vector((x, -top_y)) for x in rail_number_stations() if x0 < x < x1]
        holes = []
        if detail and Y2K and abs(x0 - x_lo) < 1e-6:
            holes += rail_numbers_top(mesh)
        c0, c1 = max(CHANNEL_X[0], x0 + 1.0), min(CHANNEL_X[1], x1 - 1.0)
        if detail and c1 > c0:
            o = densify([Vector(q) for q in ((c0, -CHANNEL_HALF), (c1, -CHANNEL_HALF), (c1, CHANNEL_HALF),
                                             (c0, CHANNEL_HALF))], 20.0)
            holes.append(o)
            recess(mesh, [(o, 0.0, UPPER), (o, CHANNEL_DEPTH, UPPER)], to_top, UPPER,
                   floor_uv=lambda q: (q.x, q.y))
        for g0, g1 in grooves:
            if x0 + 0.5 < g0 and g1 < x1 - 0.5:
                o = [Vector(p) for p in ((g0, -RAIL_HALF), (g1, -RAIL_HALF), (g1, RAIL_HALF), (g0, RAIL_HALF))]
                rim = [Vector(p) for p in ((g0 + RAIL_RIM, -RAIL_HALF + RAIL_RIM), (g1 - RAIL_RIM, -RAIL_HALF + RAIL_RIM),
                                           (g1 - RAIL_RIM, RAIL_HALF - RAIL_RIM), (g0 + RAIL_RIM, RAIL_HALF - RAIL_RIM))]
                end = RAIL_HALF - RAIL_DEPTH + RAIL_RIM
                floor = [Vector(p) for p in ((g0 + RAIL_RIM, -end), (g1 - RAIL_RIM, -end), (g1 - RAIL_RIM, end),
                                             (g0 + RAIL_RIM, end))]
                holes.append(o)
                recess(mesh, [(o, 0.0, UPPER), (rim, RAIL_RIM, UPPER), (floor, RAIL_DEPTH, SHADOW)], to_top, SHADOW)
        panel(mesh, rect, holes, to_top, UPPER)

    # Fore-end face: an end plate inside a split groove, holding the barrel-pocket recess and
    # two socket-head screws (FRT-01).
    def to_front(p, depth):
        return xz(X_FRONT - depth, p.x, p.y)
    front_holes = []
    if detail:
        split = rounded_rect(*FRONT_SPLIT, corner=4)
        split_in = offset(split, SPLIT_WIDTH)
        channel(mesh, split, split_in, SPLIT_DEPTH, to_front, SHADOW)
        front_holes.append(split)
        face = rounded_rect(*FRONT_RECESS, corner=5)
        pocket = circle(0.0, BARREL_Z, POCKET_R, 32, phase=-math.pi / 2)
        vents = front_vents()
        recess(mesh, [(face, 0.0, UPPER), (offset(face, 0.5), 0.6, UPPER)], to_front, UPPER, holes=[pocket] + vents)
        for vent in vents:
            recess(mesh, [(vent, 0.6, UPPER), (offset(vent, 0.35), 0.95, SHADOW), (offset(vent, 0.5), 0.6 + FRONT_VENTS[4], SHADOW)],
                   to_front, SHADOW)
        recess(mesh, [(pocket, 0.6, SHADOW), (pocket, POCKET_DEPTH, SHADOW)], to_front, SHADOW)
        heads = [screw_ring(Vector(c), SCREW_R_FRONT) for c in FRONT_SCREWS]
        panel(mesh, split_in, [face] + heads, to_front, UPPER)
        for ring in heads:     # v0.3: each screw head is seated in a pocket of its own outline, its dark floor the socket's
            recess(mesh, [(ring, 0.0, UPPER), (ring, END_SCREW_SEAT, UPPER)], to_front, SHADOW)
    else:
        pocket = circle(0.0, BARREL_Z, POCKET_R, 32, phase=-math.pi / 2)
        front_holes.append(pocket)
        recess(mesh, [(pocket, 0.0, UPPER), (pocket, POCKET_DEPTH, SHADOW)], to_front, SHADOW)
    panel(mesh, profile(END_BREAK), front_holes, to_front, UPPER)

    # Rear face: the stock and its end-plate collar enter below; the status-indicator slot sits
    # above them between two socket-head screws (REAR-01).
    def to_rear(p, depth):
        return xz(X_REAR + depth, p.x, p.y)
    rear_holes = []
    if detail:
        # REAR-01 (r04): the rear end plate inside a 1.2 x 0.5 mm split groove 0.9 mm inside the
        # face edge; the indicator slot and two screws sit on the plate.
        split = rounded_rect(*REAR_SPLIT[0], corner=4)
        split_in = rounded_rect(*REAR_SPLIT[1], corner=4)
        channel(mesh, split, split_in, SPLIT_DEPTH, to_rear, SHADOW)
        rear_holes.append(split)
        slot = rounded_rect(*INDICATOR_SLOT, corner=4)
        recess(mesh, [(slot, 0.0, UPPER), (offset(slot, 0.2), 0.2, UPPER), (offset(slot, 0.2), 1.4, SHADOW)],
               to_rear, SHADOW)
        heads = [screw_ring(Vector(c), SCREW_R_REAR) for c in REAR_SCREWS]
        panel(mesh, split_in, [slot] + heads, to_rear, UPPER)
        for ring in heads:
            recess(mesh, [(ring, 0.0, UPPER), (ring, END_SCREW_SEAT, UPPER)], to_rear, SHADOW)
    panel(mesh, profile(END_BREAK), rear_holes, to_rear, UPPER)
    return mesh.finish(collection, palette)


def front_vents():
    """FRT-02 slot outlines on the face plate (y, z mm), right then left."""
    yc, zc, w, length, _ = FRONT_VENTS
    out = []
    for side in (-1, 1):
        a = Vector((side * math.sin(math.radians(22.0)), math.cos(math.radians(22.0))))     # up the slot, top outward
        b = Vector((a.y, -a.x))
        # Y2K: full pill ends (r = w / 2); the vents keep their 22-degree axis, which keeps them clear of the barrel pocket
        local = rounded_rect(-length / 2, -w / 2, length / 2, w / 2, w / 2 if Y2K else 1.2, corner=3)
        loop = [Vector((side * yc, zc)) + a * q.x + b * q.y for q in local]
        out.append(loop if signed_area(loop) > 0 else loop[::-1])
    return out


def rail_numbers_top(mesh):
    """Y2K: the rail slot numbers (as rail_number_shoulder's) on the top flat's right margin between the recoil grooves and
    the R4 round, reading from the right as before. Returns their outlines as holes in the top panel (x, y mm)."""
    cap, stroke, gap, raise_ = RAIL_NUMBER_SIZE
    lc = 2.0 * cap
    y0 = -0.5 * (RAIL_HALF + W_UPPER - UPPER_R_TOP) - lc / 2      # the strip's right edge: the numbers centred on y
    to_strip = lambda p, depth: xz(p.x, y0 + p.y, H_UPPER - depth)
    holes = []
    grooves = rail_grooves()
    for number in RAIL_NUMBERS:
        g0, g1 = grooves[number - 1]
        points, tris = stroke_text(str(number), 0.0, V0 - (lc - cap) / 2 / S, cap, stroke, gap, mirror=True, caps=1)
        shift = (U0 - 0.5 * (g0 + g1) / S) - 0.5 * (min(q.x for q in points) + max(q.x for q in points))
        weld_mark(mesh, [Vector((q.x + shift, q.y)) for q in points], tris, raise_, to_strip, holes)
    return [[Vector((q.x, y0 + q.y)) for q in hole] for hole in holes]


def rail_number_shoulder(mesh, x0, x1):
    """r06 (TOP-03): the right top shoulder chamfer of the receiver as a planar panel holding raised
    slot numbers (2.5 mm tall, 0.45 mm strokes, 0.12 mm raised) centred on every 5th recoil groove;
    they read from the right side and stand square to the chamfer."""
    (ty, tz), w, h = TOP_BREAK, W_UPPER, H_UPPER
    lc = math.hypot(ty, tz)
    dy, dz = ty / lc, tz / lc                      # up the chamfer
    ny, nz = -tz / lc, ty / lc                     # outward normal
    to_ch = lambda p, depth: xz(p.x, -w + dy * p.y - ny * depth, (h - tz) + dz * p.y - nz * depth)
    holes = []
    cap, stroke, gap, raise_ = RAIL_NUMBER_SIZE
    grooves = rail_grooves()
    for number in RAIL_NUMBERS:
        g0, g1 = grooves[number - 1]
        points, tris = stroke_text(str(number), 0.0, V0 - (lc - cap) / 2 / S, cap, stroke, gap, mirror=True, caps=1)
        shift = (U0 - 0.5 * (g0 + g1) / S) - 0.5 * (min(q.x for q in points) + max(q.x for q in points))
        weld_mark(mesh, [Vector((q.x + shift, q.y)) for q in points], tris, raise_, to_ch, holes)
    stations = [x for x in rail_number_stations() if x0 < x < x1]
    outline = ([Vector((x0, 0.0))] + [Vector((x, 0.0)) for x in stations] + [Vector((x1, 0.0)), Vector((x1, lc))]
               + [Vector((x, lc)) for x in reversed(stations)] + [Vector((x0, lc))])
    panel(mesh, outline, holes, to_ch, UPPER)


def charge_slot_outline():
    """Right-side charging slot with the L lock notch running down from its rear end."""
    u0, v0, u1, v1, _ = CHARGE_SLOT
    poly = [Vector(p) for p in ((u0, v0), (u1, v0), (u1, v1 + CHARGE_NOTCH), (u1 - CHARGE_NOTCH_W, v1 + CHARGE_NOTCH),
                                (u1 - CHARGE_NOTCH_W, v1), (u0, v1))]
    return densify(fillet(poly, 2.6, segs=3), 8.0)


def charge_hook_slot():
    """r12 (M3): the hidden slot in the cavity's right wall (x, z mm) the hook and link run in: along the top (the rest
    and the pull, z 42.5-50.75 to 0.3 mm ahead of the hook), down at its rear end for the drop into the notch (the hook
    to z 33.55, the link to 35.05, 1.05 mm over the port's top wall at z 34), 0.5 mm clear of both; 2.9 mm deep (y -18.9)."""
    travel, drop = charge_path()
    hx0, hx1, _, _, hz0, hz1 = CHARGE_HOOK
    lx1 = charge_strip_rear() - 0.05
    pts = ((hx0 - travel - 0.5, hz0 - drop - 0.5), (hx1 - travel + 0.5, hz0 - drop - 0.5),
           (hx1 - travel + 0.5, CHARGE_LINK[2] - drop - 0.5), (lx1 - travel + 0.5, CHARGE_LINK[2] - drop - 0.5),
           (lx1 - travel + 0.5, hz0 - 0.5), (hx1 + 0.3, hz0 - 0.5), (hx1 + 0.3, hz1 + 0.25), (hx0 - travel - 0.5, hz1 + 0.25))
    return densify([Vector(q) for q in pts], 12.0)


def receiver_cavity(mesh, opening):
    """r11 (C3): the receiver's inside, seen through the right port once the dust cover opens: an inward-facing dark box
    (slot 7) over x CAVITY_X, |y| <= CAVITY_HALF, z CAVITY_Z, round the carrier's whole stroke, with the port opening
    welded into its right wall; at its front the barrel extension's rear (BARREL_EXT: a dark 25.5 mm ring round the
    bolt's 19.5 mm bore, the 9.6 mm chamber 0.2 ahead of the bolt face). Opening (x, z mm) is the port's last loop.
    r15: its floor is open over the magazine well (feed_window_loops), welded to the feed window's walls."""
    h = CAVITY_HALF
    (x0, x1), (z0, z1) = CAVITY_X, CAVITY_Z
    zb = BARREL_Z
    ex, r_out, r_bore, r_ch = BARREL_EXT
    segs = LATHE_SEGS
    angle = lambda k: -math.pi / 2 + k * math.tau / segs
    to_ext = lambda r, a, d: xz(d, r * math.cos(a), zb + r * math.sin(a))
    rect_xz = densify([Vector(q) for q in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))], 15.0)
    rect_xy = densify([Vector(q) for q in ((x0, -h), (x1, -h), (x1, h), (x0, h))], 15.0)
    rect_yz = densify([Vector(q) for q in ((-h, z0), (h, z0), (h, z1), (-h, z1))], 15.0)
    ring = [Vector((r_out * math.cos(angle(k)), zb + r_out * math.sin(angle(k)))) for k in range(segs)]
    hook_slot = charge_hook_slot()
    walls = ((rect_xz, [opening, hook_slot], lambda q: xz(q.x, -h, q.y)), (rect_xz, [], lambda q: xz(q.x, h, q.y)),
             (rect_xy, [feed_window_loops()[1]], lambda q: xz(q.x, q.y, z0)), (rect_xy, [], lambda q: xz(q.x, q.y, z1)),
             (rect_yz, [], lambda q: xz(x0, q.x, q.y)), (rect_yz, [ring], lambda q: xz(x1, q.x, q.y)))
    for loop, holes, to3d in walls:
        pts, tris = cdt(loop, holes)
        for t in tris:
            mesh.face([to3d(pts[i]) for i in t], SHADOW, [(pts[i].x, pts[i].y) for i in t])
    lathe(mesh, [(r_out, x1, SHADOW), (r_out, ex, SHADOW), (r_bore, ex, SHADOW), (r_bore, BOLT_FACE_X + 0.2, SHADOW),
                 (r_ch, BOLT_FACE_X + 0.2, SHADOW), (r_ch, x1, SHADOW), (0.0, x1, SHADOW)], to_ext, segs, r_out)
    recess(mesh, [(hook_slot, 0.0, SHADOW), (hook_slot, -CHARGE_HOOK[2] - h + 0.5, SHADOW)],
           lambda q, d: xz(q.x, -h - d, q.y), SHADOW, floor_uv=lambda q: (q.x, q.y))


def build_upper_hardware(collection, palette):
    """End-plate screws (front and rear faces), the brass deflector and the dust cover."""
    parts = []
    mesh = Mesh("Housing end-plate screws", axis=lambda c: Vector((0, 1, 0)))
    for y, z in FRONT_SCREWS:
        socket_screw(mesh, Vector((y, z)), SCREW_R_FRONT, 0.9, END_SCREW_SEAT, lambda p, d: xz(X_FRONT + d, p.x, p.y), seated=True)
    for y, z in REAR_SCREWS:
        socket_screw(mesh, Vector((y, z)), SCREW_R_REAR, 0.9, END_SCREW_SEAT, lambda p, d: xz(X_REAR - d, p.x, p.y), seated=True)
    parts.append(mesh.finish(collection, palette, closed=False))
    # r06 (UPR-02): the cross bolt's head (right, 0.4 mm into the flank; v0.3: a D7 round head, r06-v0.2 a 7 mm hex) and
    # its flush round end (left, 0.05 mm under the flank in its bore, seated 0.1 mm into the bore floor).
    mesh = Mesh("Fore-end cross bolt", axis=lambda c: Vector((0, 1, 0)))
    across, proud = CROSS_BOLT_HEX
    head = circle(CROSS_BOLT.x, CROSS_BOLT.y, across / 2, ROUND_HEAD_SEGS)
    prism(mesh, head, lambda p, d: xz(p.x, -d, p.y), W_UPPER - 0.4, W_UPPER + proud, CTRL,
          chamfer=(0.4, 0.3), scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=False)
    r_end, _, bore = CROSS_BOLT_END
    end = circle(CROSS_BOLT.x, CROSS_BOLT.y, r_end, ROUND_HEAD_SEGS)
    prism(mesh, end, lambda p, d: xz(p.x, d, p.y), W_UPPER - bore - 0.1, W_UPPER - 0.05, CTRL,
          chamfer=(0.3, 0.2), scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=False)
    parts.append(mesh.finish(collection, palette, closed=False))
    # RUP-03: dust cover set 1.0 mm into the right port's dark pocket, with a stiffening rib, a
    # detent bump and its hinge rod showing at both ends. r04: one part; the rib and bump are
    # welded into the cover's face and the rod shows as two stubs 0.05 mm clear of the cover's
    # ends (r03: three parts, the rib sunk into the cover and the rod through it).
    # r11 (C4): the cover is its own part, Klali's 'dust_cover', hinged AR-style at its lower edge: the axis runs parallel
    # to X along the plate's outer lower edge (DUST_HINGE), so the plate swings out and down clear of the port's lower
    # wall; the hinge rod (now in Upper hardware) lies on that axis, 0.7 mm thick, its ends under the port's step face
    # (r04-r10: a 3.2 mm rod 1.4 mm behind the plate's face, about which the plate would cut the port's wall past 35 deg).
    mesh = Mesh("dust_cover")
    # r07 (P1): 0.5 mm inside the opening all round, the hinge axis parallel to X at z 17.8.
    x0, z0, x1, z1 = PORT_OPENING[0] + 0.5, PORT_OPENING[1] + 0.5, PORT_OPENING[2] - 0.5, PORT_OPENING[3] - 0.5
    plate = densify(rounded_rect(x0, z0, x1, z1, 1.2, corner=2), 8.0)
    face_y = W_UPPER - 1.0
    rib = densify(rounded_rect(x0 + 3.5, z1 - 3.2, x1 - 3.5, z1 - 1.2, 0.8, corner=2), 9.0)
    bump = circle(x1 - 6.0, (z0 + z1) / 2 - 1.0, 1.75, 24)            # v0.3: 24 segments (r04-v0.2: 10)
    to_cover = lambda p, d: xz(p.x, -d, p.y)
    # r05 (R6): the plate is a closed 1.2 mm shell (r04: open at its back, the rim 0.75-1.25 mm
    # off the port pocket's walls).
    prism(mesh, plate, to_cover, face_y - 1.2, face_y, CTRL, chamfer=(0.3, 0.2), scale=1.0,
          cap_uv=lambda p: (p.x, p.y), base_cap=True, top_holes=[rib, bump])
    prism(mesh, rib, to_cover, face_y, face_y + 0.8, CTRL, chamfer=(0.25, 0.2), scale=1.0,
          cap_uv=lambda p: (p.x, p.y), base_cap=False)
    prism(mesh, bump, to_cover, face_y, face_y + 0.6, CTRL, chamfer=(0.4, 0.3), scale=1.0,
          cap_uv=lambda p: (p.x, p.y), base_cap=False)
    parts.append(mesh.finish(collection, palette, closed=False))
    mesh = Mesh("Ejection-port hinge rod")
    hy, hz = DUST_HINGE
    for start in (x0 - 2.5, x1 + 0.05):
        to3d = lambda r, a, d, start=start: xz(start + d, hy + r * math.cos(a), hz + r * math.sin(a))
        lathe(mesh, [(0.0, 0.0, CTRL), (DUST_ROD_R, 0.0, CTRL), (DUST_ROD_R, 2.45, CTRL), (0.0, 2.45, CTRL)], to3d,
              DUST_ROD_SEGS, DUST_ROD_R)
    parts.append(mesh.finish(collection, palette, closed=False))
    return parts


# ------------------------------------------------------------ separate parts

def prism(mesh, loop, to3d, d0, d1, mat, chamfer=(0.0, 0.0), cap_mat=None, scale=S, cap_uv=None, base_cap=True,
          top_holes=()):
    """Closed prism between depth functions d0 (embedded end) and d1 (exposed face).

    Walls get UVs of outline arc length (mm) by depth. The exposed face and its
    chamfer ring share one planar chart (cap_uv).
    """
    f0 = d0 if callable(d0) else (lambda p, c=d0: c)
    f1 = d1 if callable(d1) else (lambda p, c=d1: c)
    cap_uv = cap_uv or (lambda p: (-p.x * scale, -p.y * scale))
    inset, drop = chamfer
    s = arc_lengths(loop, scale)
    n = len(loop)
    base = [to3d(p, f0(p)) for p in loop]
    rim = [to3d(p, f1(p) - drop) for p in loop]
    for k in range(n):
        j = (k + 1) % n
        mesh.face([base[k], base[j], rim[j], rim[k]], mat,
                  [(s[k], f0(loop[k])), (s[k + 1], f0(loop[j])), (s[k + 1], f1(loop[j]) - drop), (s[k], f1(loop[k]) - drop)])
    face_loop = loop
    if inset:
        face_loop = offset(loop, inset)
        top = [to3d(p, f1(p)) for p in face_loop]
        for k in range(n):
            j = (k + 1) % n
            mesh.face([rim[k], rim[j], top[j], top[k]], cap_mat if cap_mat is not None else mat,
                      [cap_uv(loop[k]), cap_uv(loop[j]), cap_uv(face_loop[j]), cap_uv(face_loop[k])])
    if base_cap:
        pts, tris = cdt(loop)
        for t in tris:
            mesh.face([to3d(pts[i], f0(pts[i])) for i in t], mat, [cap_uv(pts[i]) for i in t])
    pts, tris = cdt(face_loop, top_holes)
    for t in tris:
        mesh.face([to3d(pts[i], f1(pts[i])) for i in t], cap_mat if cap_mat is not None else mat,
                  [cap_uv(pts[i]) for i in t])


def side_map(side):
    return lambda p, d: world(p.x, p.y, side * d)


def lathe(mesh, prof, to3d, segs, r_ref, arc0=0.0, ports=None, skip=()):
    """Revolve [(radius, axial, material)] about an axis; to3d(radius, angle, axial).

    UVs: U = profile arc length (mm, along the long axis), V = r_ref * angle, so the
    whole lathe is one fold-free chart with its seam on the underside. ports maps a
    profile segment index to (depth, port angle ranges) for radial windows in that band; the segments in skip
    are left out (their UVs and the rest of the profile unchanged).
    """
    arc = [arc0]
    for (ra, da, _), (rb, db, _) in zip(prof, prof[1:]):
        arc.append(arc[-1] + math.hypot(ra - rb, da - db))
    angle = lambda k: -math.pi / 2 + k * math.tau / segs
    vv = lambda k: r_ref * k * math.tau / segs
    in_port = lambda port, kk: any(lo <= kk % segs < hi for lo, hi in port[1])
    for i, ((ra, da, ma), (rb, db, _)) in enumerate(zip(prof, prof[1:])):
        if i in skip:
            continue
        port = (ports or {}).get(i)
        for k in range(segs):
            a0, a1 = angle(k), angle(k + 1)
            rr = 0.5 * (ra + rb)
            if rr < 0.6 * r_ref:                  # bore and crown: own circumference scale (sharp-edged band)
                uvs = [(arc[i], rr * k * math.tau / segs), (arc[i], rr * (k + 1) * math.tau / segs),
                       (arc[i + 1], rr * (k + 1) * math.tau / segs), (arc[i + 1], rr * k * math.tau / segs)]
            else:
                uvs = [(arc[i], vv(k)), (arc[i], vv(k + 1)), (arc[i + 1], vv(k + 1)), (arc[i + 1], vv(k))]
            inside = port and in_port(port, k)
            if not inside:
                radial = abs(rb - ra) > 2.0 * abs(db - da)     # discs and steep rings: planar chart
                mesh.face([to3d(ra, a0, da), to3d(ra, a1, da), to3d(rb, a1, db), to3d(rb, a0, db)], ma,
                          None if radial else uvs)
                continue
            depth, _, mat_in = port
            r_in = ra - depth
            fa, fb = to3d(r_in, a0, da), to3d(r_in, a1, da)
            ga, gb = to3d(r_in, a1, db), to3d(r_in, a0, db)
            mesh.face([fa, fb, ga, gb], mat_in, uvs)                                   # port floor
            mesh.face([to3d(ra, a0, da), to3d(ra, a1, da), fb, fa], mat_in,
                      [(arc[i], vv(k)), (arc[i], vv(k + 1)), (arc[i] + depth, vv(k + 1)), (arc[i] + depth, vv(k))])
            mesh.face([to3d(rb, a1, db), to3d(rb, a0, db), gb, ga], mat_in,
                      [(arc[i + 1], vv(k + 1)), (arc[i + 1], vv(k)), (arc[i + 1] - depth, vv(k)), (arc[i + 1] - depth, vv(k + 1))])
            for neighbour, edge_a in ((k - 1, a0), (k + 1, a1)):
                if not in_port(port, neighbour):
                    outer_a, outer_b = to3d(ra, edge_a, da), to3d(rb, edge_a, db)
                    inner_a, inner_b = to3d(r_in, edge_a, da), to3d(r_in, edge_a, db)
                    quad = [outer_a, outer_b, inner_b, inner_a]
                    mesh.face(quad, mat_in, [(arc[i], 0.0), (arc[i + 1], 0.0), (arc[i + 1], depth), (arc[i], depth)])


CAP_FACE_U, NOSE_U, BAND_U, CAP_REAR_U, BARREL_U = 118.0, 129.0, (153.0, 165.0), 171.0, 180.0
# Match real guns: muzzle device 24 mm (concept 26; SCAR about 24) and barrel 19 mm (concept 21;
# real 17-19 at the muzzle); device length 37 mm and the axis stay on the concept.
R_CAP, R_FACE, R_BARREL = 12.0, 5.5, 9.5
BORE_R, CROWN_R = 2.9, 3.6
LATHE_SEGS = 32               # r03: 32 radial segments on the device, nut and barrel (r02: 36)
PORT_DEPTH = 2.8
# MUZ-01: flat crown with an R3 front corner; stepped counterbore 12 x 3, then 8 x 4, then the
# 5.8 mm bore; two top ports at about +/-34 deg from 12 o'clock; wrench flats (19 mm across) at
# 3 and 9 o'clock; a 23 x 4 mm jam nut with four spanner notches behind the device.
CROWN_CORNER = 3.0
TOP_PORTS = (7.0, 16.0, 3.0)          # axial band (mm behind the crown) and depth
FLATS = (17.5, 21.5, 9.5)             # clamped band (1 mm run-outs either side) and half across flats
# r04 (B5): the flats end 2 mm ahead of the window band (r03: they ran out into the windows,
# leaving a 0.36 mm wedge).
NUT_R, NUT_LENGTH, NUT_NOTCH = 11.5, 4.0, 1.5
# r06 (MUZ-02): 1.2 x 0.6 mm thread relief 1.2 mm behind the jam nut; 21 mm shoulder ring 2 mm proud of
# the fore-end face plate, concentric with the bore, entering the 21.2 mm pocket.
THREAD_RELIEF, RING = (1.2, 1.2, 0.6), (10.5, 2.0)


def build_muzzle(collection, palette, detail):
    """Muzzle device, jam nut and barrel as one 32-segment lathe."""
    mesh = Mesh("Muzzle device, jam nut and barrel")
    x_face = (U0 - CAP_FACE_U) * S
    ax = lambda u: (u - CAP_FACE_U) * S
    f0, f1, half_flat = FLATS

    def to3d(r, a, d):
        y = r * math.cos(a)
        if detail and f0 - 1e-6 <= d <= f1 + 1e-6:
            y = max(-half_flat, min(half_flat, y))
        return xz(x_face - d, y, BARREL_Z + r * math.sin(a))
    barrel_end = x_face - (X_FRONT - POCKET_DEPTH - 1.0)
    cap_rear = ax(CAP_REAR_U)
    # r04 (T3): the crown corner has 2 facets (r03: 3) and the 5.8 mm bore step is folded into the
    # 8 mm counterbore's dark floor (the deep bore read only as black).
    corner = [(R_CAP - CROWN_CORNER + CROWN_CORNER * math.sin(math.radians(t)),
               CROWN_CORNER - CROWN_CORNER * math.cos(math.radians(t)), METAL) for t in (45, 90)]
    if detail:
        prof = [(0.0, 7.0, SHADOW), (4.0, 7.0, SHADOW),
                (4.0, 3.0, SHADOW), (6.0, 3.0, METAL), (6.0, 0.6, METAL), (6.6, 0.0, METAL),
                (R_CAP - CROWN_CORNER, 0.0, METAL)] + corner
        prof.append((R_CAP, TOP_PORTS[0], METAL))
        port_index = len(prof) - 1
        prof += [(R_CAP, TOP_PORTS[1], METAL), (R_CAP, f0 - 1.0, METAL), (R_CAP, f0, METAL), (R_CAP, f1, METAL),
                 (R_CAP, f1 + 1.0, METAL), (R_CAP, ax(BAND_U[0]), METAL)]
        band_index = len(prof) - 1
        prof += [(R_CAP, ax(BAND_U[1]), METAL), (R_CAP, cap_rear - 1.0, METAL), (R_CAP - 1.0, cap_rear, METAL),
                 (NUT_R, cap_rear, METAL), (NUT_R, cap_rear + 1.0, METAL)]
        nut_index = len(prof) - 1            # r04: notches start 1 mm behind the nut's front face (r03: 0.5 mm land)
        # r04 (B4): the notches end 1 mm before the nut's rear face too; r03's ran to the rear face,
        # so their end walls lay on it back to back (4 intersecting pairs, one doubled face).
        nut_end = cap_rear + NUT_LENGTH
        land, width, depth = THREAD_RELIEF
        ring_front = x_face - (X_FRONT - 0.6 + RING[1])
        prof += [(NUT_R, nut_end - 1.0, METAL), (NUT_R, nut_end, METAL), (R_BARREL, nut_end, METAL),
                 # r06 (MUZ-02): thread-relief groove behind the jam nut, then the barrel shoulder ring
                 # standing 2 mm proud of the face plate and running on into the housing pocket.
                 (R_BARREL, nut_end + land, METAL), (R_BARREL - depth, nut_end + land, METAL),
                 (R_BARREL - depth, nut_end + land + width, METAL), (R_BARREL, nut_end + land + width, METAL),
                 (R_BARREL, ring_front, METAL), (RING[0] - 0.3, ring_front, METAL), (RING[0], ring_front + 0.3, METAL),
                 (RING[0], barrel_end, METAL)]
        seg = math.tau / LATHE_SEGS
        start = lambda deg, width: int(round(math.radians(deg + 90.0) / seg - width / 2)) % LATHE_SEGS
        windows = [(start(c, 3), start(c, 3) + 3) for c in range(0, 360, 60)]          # 0 deg = left flank
        ports = [(start(90 - 34, 2), start(90 - 34, 2) + 2), (start(90 + 34, 2), start(90 + 34, 2) + 2)]
        notches = [(start(c, 1), start(c, 1) + 1) for c in (45, 135, 225, 315)]
        ports_map = {band_index: (PORT_DEPTH, windows, SHADOW), port_index: (TOP_PORTS[2], ports, SHADOW),
                     nut_index: (NUT_NOTCH, notches, METAL)}
    else:
        prof = [(0.0, 4.0, SHADOW), (BORE_R, 4.0, SHADOW), (BORE_R, 0.0, METAL), (R_CAP - CROWN_CORNER, 0.0, METAL)]
        prof += corner + [(R_CAP, cap_rear, METAL), (R_BARREL, ax(BARREL_U), METAL),
                          (R_BARREL, barrel_end, METAL), (0.0, barrel_end, METAL)]
        ports_map = None
    lathe(mesh, prof, to3d, LATHE_SEGS, R_CAP, ports=ports_map)
    return mesh.finish(collection, palette, closed=not detail)     # r04: no end disc inside the barrel pocket


def sight_loft(mesh, path, half, notch=None, mat=CTRL, base=None):
    """Loft a sight along x: section width from the plan, height from the side profile."""
    stations = parse_path(path, spacing=4.0, max_straight=6.0)
    stations = sorted({round(p.x, 4): p for p in stations}.values(), key=lambda p: p.x)
    zb = H_UPPER - SIGHT_EMBED if base is None else base
    # v0.3: the loft starts and ends where the side profile meets the top flat (r03-v0.2 clamped the ends 0.05 mm over it,
    # a flat strip on the flat that flickered); the end rings stand inside the housing below the flat
    raw = [(p, (V0 - p.y) * S) for p in stations]
    above = [i for i, (_, z) in enumerate(raw) if z > H_UPPER + 1e-6]
    i0, i1 = above[0], above[-1]

    def meet(a, b):
        t = (H_UPPER - a[1]) / (b[1] - a[1])
        return (a[0].lerp(b[0], t), H_UPPER)
    raw = ([meet(raw[i0 - 1], raw[i0])] if i0 > 0 else []) + raw[i0:i1 + 1] + \
          ([meet(raw[i1 + 1], raw[i1])] if i1 < len(raw) - 1 else [])
    rings = []
    for p, zt in raw:
        x = (U0 - p.x) * S
        c = min(0.8, (zt - zb) * 0.3)
        if notch:
            nh, nd = notch
            zn = max(zb + 0.08, zt - nd)
            c2 = min(0.4, (zt - zn) * 0.3)
            sec = [(-half, zb), (half, zb), (half, zt - c), (half - c, zt), (nh + c2, zt), (nh, zt - c2),
                   (nh, zn), (-nh, zn), (-nh, zt - c2), (-nh - c2, zt), (-half + c, zt), (-half, zt - c)]
        else:
            sec = [(-half, zb), (half, zb), (half, zt - c), (half - c, zt), (-half + c, zt), (-half, zt - c)]
        rings.append((x, [Vector(s) for s in sec]))
    n = len(rings[0][1])
    # U: arc length along the station's top line, one value per station; V: -y on the level strips.
    # r05 (R7): r04 used each vertex track's own arc length for U and the section's arc length for
    # V, both of which vary with the ear height, so the strips' charts were sheared and their
    # tangents twisted across flat faces (alignment up to 76 deg).
    top = [max(v.y for v in ring) for _, ring in rings]
    common = [0.0]
    for (xa, _), (xb, _), za, zb_ in zip(rings, rings[1:], top, top[1:]):
        common.append(common[-1] + math.hypot(xb - xa, zb_ - za))
    track = [[c] * n for c in common]
    for i, ((xa, ra), (xb, rb)) in enumerate(zip(rings, rings[1:])):
        ta, tb = track[i], track[i + 1]
        for k in range(1, n):          # r04: no strip along the base (it lay inside the housing)
            j = (k + 1) % n
            # Only the top (and notch floor) strips follow the track; walls and chamfers are planar.
            # r04 (A1): U runs with the track, so these strips have the planar charts' handedness.
            wall = abs(ra[k].x - ra[j].x) < 1e-6 or abs(ra[k].y - ra[j].y) > 1e-6
            mesh.face([xz(xa, *ra[k]), xz(xa, *ra[j]), xz(xb, *rb[j]), xz(xb, *rb[k])], mat,
                      None if wall else [(ta[k], -ra[k].x), (ta[j], -ra[j].x), (tb[j], -rb[j].x), (tb[k], -rb[k].x)])
    for x, ring in (rings[0], rings[-1]):
        pts, tris = cdt(ring)
        for t in tris:
            mesh.face([xz(x, *pts[i]) for i in t], mat)


FRONT_SIGHT_PATH = "M266 216L272 202 279 194H296Q300 194 303 199L308 216"
REAR_SIGHT_PATH = "M934 215L943 202 955 198 961 190H979Q984 191 986 196L988 215"
# Folded backup sights (Magpul MBUS: 13-14 mm stowed, 35 mm wide): 30 and 34 mm wide, inside the housing.
# r05 (R5): the rear notch is 3.8 mm deep (r04: 3.5) for the thicker peep ring.
FRONT_SIGHT_HALF, FRONT_EAR_GAP, REAR_SIGHT_HALF, REAR_NOTCH = 15.0, 4.0, 17.0, (2.1, 3.8)
SIGHT_EMBED = 1.0             # r03: sight bases sit 1.0 mm into the top flat (r02: 2.2 mm buried)
POST_HALF = (1.6, 1.65)       # F5: 3.2 x 3.3 mm protected post (r02: 2.2 mm wide)
PEEP = (0.85, 1.9, 2.0)       # r05 (R5): 1.7 mm aperture, 3.8 mm ring (wall 1.01 mm across the 12-gon's flats)
FRONT_NOTCH_DEPTH = 9.0


# v0.2 (the family's controls standard KC-1, trigger KT-1; r13-r15: r12's concave AR face on a solid 8 mm shoe, hung from
# its top): a real shoe with a flat face square to the bore, a short 22-degree toe hook to a 3.5 mm ledge, a blunt R1.8
# tip, a flat sole, a rear edge parallel to the grip axis and a 6.0 blade above, all from kf.trigger_outline() placed at F
# (the item's `trigger` attachment, unchanged). The shoe is 7.8 wide with 0.5 x 45 deg breaks, the blade 6.0 with 0.4.
# It turns 12 deg about +Y through its pin, the pivot F + (-3, 16), 6 mm inside the frame above the opening; the node's
# origin is the pivot. The blade runs up to 1.5 mm inside the frame (the rest of kf's blade is hidden in the slot).
TRIGGER_PIVOT_MM = (TRIGGER_F[0] + kf.TRIGGER_PIVOT[0], TRIGGER_F[1] + kf.TRIGGER_PIVOT[1])     # (-3.25, -33.225)
TRIGGER_AXIS = Vector((0.0, 0.0, -1.0))       # the blade's long axis (UV U)
TRIGGER_TOP_M = tuple(kf.trigger_node(TRIGGER_F)["origin"])       # the node origin: the pivot (m)
TRIGGER_STUB = 1.5                            # the blade's top inside the frame, above the opening's top (mm)


def _trigger_path():
    """KT-1's side outline in concept units as an absolute path (the finger point and the build read it)."""
    pts = [(U0 - (TRIGGER_F[0] + x) / S, V0 - (TRIGGER_F[1] + z) / S) for x, z in kf.trigger_outline(segs_per_90=6)]
    return "M" + "L".join(f"{u:.4f} {v:.4f}" for u, v in pts) + "Z"


TRIGGER_PATH = _trigger_path()


def build_sights(collection, palette, detail):
    mesh = Mesh("Front sight post and folded ears")
    sight_loft(mesh, FRONT_SIGHT_PATH, FRONT_SIGHT_HALF, notch=(FRONT_EAR_GAP, FRONT_NOTCH_DEPTH) if detail else None)
    if detail:
        # The protected post, open at its foot, starts 0.3 mm inside the floor between the ears
        # (r05, R6; r04: 0.05 mm clear of the floor, its open rim visible).
        xm = (U0 - 287.0) * S
        zt = (V0 - 194.0) * S - 1.2
        zn = (V0 - 194.0) * S - FRONT_NOTCH_DEPTH
        hx, hy = POST_HALF
        post = densify(rounded_rect(xm - hx, -hy, xm + hx, hy, 0.5, corner=2), 9.0)
        prism(mesh, post, lambda p, d: xz(p.x, p.y, d), zn - 0.3, zt, CTRL, chamfer=(0.4, 0.4), scale=1.0,
              base_cap=False)
    parts = [mesh.finish(collection, palette, closed=False)]
    mesh = Mesh("Rear sight · folded, notch and peep")
    sight_loft(mesh, REAR_SIGHT_PATH, REAR_SIGHT_HALF, notch=REAR_NOTCH if detail else None)
    if detail:
        # TOP-02: the peep aperture ring in the rear notch, its lowest edge 0.02 mm above the notch
        # floor (r04: 0.05 mm) and its top 0.02 mm above the ears.
        xm = (U0 - 970.0) * S
        zf = (V0 - 190.0) * S - REAR_NOTCH[1]
        zc = zf + 0.02 + PEEP[1]
        to3d = lambda r, a, d: xz(xm + PEEP[2] / 2 - d, r * math.cos(a), zc + r * math.sin(a))
        lathe(mesh, [(PEEP[0], 0.0, CTRL), (PEEP[1], 0.0, CTRL), (PEEP[1], PEEP[2], CTRL), (PEEP[0], PEEP[2], CTRL),
                     (PEEP[0], 0.0, CTRL)], to3d, 24, PEEP[1])       # v0.3: 24 segments (r05-v0.2: 12)
    parts.append(mesh.finish(collection, palette, closed=False))
    if detail:
        parts.append(build_sight_hardware(collection, palette))
    return parts


def build_sight_hardware(collection, palette):
    """TOP-02: clamp hardware on the sight bases (D9 round nut on the right, D6 round head on the
    left of each base). r05 (R4): the four socket caps on the ear tops are gone. r05 (R6): the
    heads start 1.0 mm inside the base (r04: 0.1 mm, which left the rear nut's rim 0.42-0.45 mm
    off the base's top chamfer), and the rear sight's pair sits under its flat top (x -121.5;
    r04's x -112 put the nut's top flat above the sloped front of the ears)."""
    mesh = Mesh("Sight hardware", axis=lambda c: Vector((0, 1, 0)))
    for x, half in ((356.0, FRONT_SIGHT_HALF), (-121.5, REAR_SIGHT_HALF)):
        z = H_UPPER + 5.0
        for side, across, proud in ((-1, 9.0, 2.0), (1, 6.0, 1.5)):
            head = circle(x, z, across / 2, ROUND_HEAD_SEGS)      # v0.3: round heads, D = r05's across-flats
            prism(mesh, head, lambda p, d, side=side: xz(p.x, side * d, p.y), half - 1.0, half + proud, CTRL,
                  chamfer=(0.4, 0.3), scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=False)
    return mesh.finish(collection, palette, closed=False)


def build_trigger(collection, palette):
    """v0.2 (KC-1, KT-1): the shoe and blade, clipped TRIGGER_STUB inside the frame above the opening; the half-width is
    kf.trigger_half_width (7.8 shoe, 6.0 blade, tapered over F + 1..3); 0.5 x 45 deg breaks on the shoe, 0.4 on the
    blade. Authored at rest; its node turns about the pivot."""
    outline = parse_path(TRIGGER_PATH, spacing=1.0, max_straight=1.5)
    top = OPENING_TOP - TRIGGER_STUB / S
    outline = clip_halfplane(outline, Vector((0.0, top)), Vector((0.0, 1.0)), True)
    outline = [q for i, q in enumerate(outline) if (q - outline[i - 1]).length > 1e-4]
    outline = densify(outline, 2.0)
    z_of = lambda p: (V0 - p.y) * S - TRIGGER_F[1]
    shoe_top = kf.TRIGGER_TAPER_Z[0]
    chamfer = lambda p: kf.TRIGGER_SHOE_CHAMFER if z_of(p) <= shoe_top else kf.TRIGGER_BLADE_CHAMFER
    edge = [[(chamfer(q) / S, chamfer(q), 0.0) for q in outline]]
    inside = lambda q: contains(q, outline)
    rows = []
    for z in (kf.TRIGGER_TAPER_Z[0], 0.5 * sum(kf.TRIGGER_TAPER_Z), kf.TRIGGER_TAPER_Z[1]):
        v = V0 - (TRIGGER_F[1] + z) / S
        rows += clip_lines([([Vector((min(q.x for q in outline) + 0.05 * k, v)) for k in
                              range(int((max(q.x for q in outline) - min(q.x for q in outline)) / 0.05) + 1)], False)],
                           inside)
    rows = [([Vector(q) for q in simplify(line, 1.0)], closed) for line, closed in rows if len(line) > 1]
    uv = axis_flank_uv(TRIGGER_AXIS)
    # r11 (C2): Klali's 'trigger'
    return slab("trigger", outline, [], edge, lambda p: kf.trigger_half_width(z_of(p)), rows, collection, palette,
                lambda c: CTRL, lambda m: CTRL, uv, axis=lambda c: TRIGGER_AXIS)[0]


# ------------------------------------------------------------------ magazine

# r03 (MAG-01, A5): STANAG-style dogleg. Straight (perpendicular to the bore) through the well to
# 20 mm below the lip, then one constant-radius forward sweep: rear spine R450 convex, front
# spine R377 concave, concentric; 26 x 73 mm section constant to the bottom. The centre sits at
# x 520 (detail plan: 514) so the straight section stays in the r02 well (x 70-143).
# r11 (addition 1, audit C3, user-approved): the magazine hangs 15 mm less below the well lip (about 119 mm, a 30-round
# STANAG / PMAG's 105-120; r03-r10: 134, the concept's lowest point), taken out of the straight run below the well: the
# curve centre rises 15 mm, the radii and the 13.166-deg sweep stay, so the dogleg (straight below the well, then the
# concentric forward sweep) and the base pad (a constant plate square to the body) only move up.
MAG_SHORTEN = 15.0
MAG_C = Vector((520.0, -67.6 + MAG_SHORTEN))   # curve centre (x, z mm)
MAG_R_REAR, MAG_R_FRONT = 450.0, 377.0
MAG_TOP_Z, MAG_LIP_Z = -3.0, -47.6       # r12 (M1): the body's top (r02-r11: z -41.0, a hidden cap in a 7 mm pocket)
# r12 (M1): r11's hidden top. The straight run keeps its r11 sampling below it, the flank fill its r11 lattice and the arc
# chart its r11 U origin, so the magazine below the well lip is r11's
MAG_R11_TOP_Z = -41.0
# r12 (M1, the r11 mechanism review's M1): the body runs straight up inside the well to z -3.0 on the same section. Its top
# is a 7.7 mm-half-wide dark mouth 8 mm deep holding one 5.56 x 45 round (case head 9.6 mm, 57.4 mm long, head at x 72.5,
# 2.1 mm left of centre for the double stack, its top at z -1.0), under two AR-type feed lips: 0.8 mm walls on the top's
# flat beside the mouth, turned in at z -1.8..-1.0 to 0.35 mm off the round, x 71.5-112 (the rear 40 mm). The lips stop at
# z -1.0, under the receiver's floor (the cavity's z 4), so the magazine never enters the carrier's space; a real
# magazine's lips rise further, to the bolt's path (the r05 drawing's +16.5). Deliberate (r12 brief).
MAG_MOUTH = (1.3, 63.5, 7.7, 18.0)       # x from the rear spine (mm), half-width, depth (r13: 18, r12: 8; r14: MAG_CAVITY)
# r13 (the user's note "the mags seem too simple; inner parts that may become visible need details too", the r13 brief's
# addendum; generated/r13/design/magazine-r13-drawing): the feed lips are thickened polymer rails (STANAG / PMAG: the walls
# rise into lips that turn in over the top round's shoulder; r12: 0.8 mm walls and flanges). Seated 0.3 mm into the top's
# flat inside its R4 edge (outer |y| 8.9), 3.8 mm across the top at z -1.0 (r12's top: the seat is unchanged), a 0.5 mm
# chamfer outside, a crisp inner edge at |y| 5.1 with a 0.3 mm break, the underside on an arc about the top round's centre
# 0.6 mm off it, then square down to the seat; the rear ends square at x 71.0 (against the rear wall); over their front
# 4 mm the inner edge opens to |y| 6.4 and the top dips 0.8 mm (the release point), the front ends square at x 112.5.
MAG_LIP = (71.0, 112.5, 4.0, 8.9, 5.1, 6.4, -1.0, -1.8, 0.3)   # x0, x1, taper, outer |y|, inner |y| (front), top z (front), seat
ROUND_HEAD, ROUND_Y, ROUND_TOP = 72.5, 2.1, -1.0


def _ogive(r0=2.85, x0=48.0, length=9.4, n=6):
    """r13: the bullet's tangent ogive (SS109 class: 9.4 mm from the bearing band to its point), n rings, the last one
    the point."""
    rho = (r0 * r0 + length * length) / (2.0 * r0)
    return [(max(0.0, math.sqrt(max(0.0, rho * rho - x * x)) + r0 - rho), x0 + x, BULLET)
            for x in (length * k / n for k in range(1, n + 1))]


# 5.56 x 45 (SS109 class), (radius, axial from the head, finish): rim, extractor groove, case body, shoulder, neck, bullet
# (r13: a sampled tangent ogive; r12: three straight runs)
_OGIVE = _ogive()
ROUND_PROFILE = ((0.0, 0.0, BRASS), (4.5, 0.0, BRASS), (4.8, 0.3, BRASS), (4.8, 0.9, BRASS), (4.2, 1.3, BRASS),
                 (4.2, 1.8, BRASS), (4.75, 2.4, BRASS), (4.5, 36.0, BRASS), (3.2, 39.6, BRASS), (3.2, 44.7, BRASS),
                 (2.85, 44.7, BULLET), (2.85, 48.0, BULLET)) + tuple(_OGIVE[:-1]) + ((0.0, _OGIVE[-1][1], BULLET),)
ROUND_SEGS = 16                          # r13 (r12: 12)
# r13: the double stack under the lips (r05: columns +-4.15, 4.8 mm per round; the top round pushed in to |y| 2.1): the
# top three rounds (y, centre z), heads at ROUND_HEAD; below them the stack runs on at the same pitch round the arc
STACK_COLUMN, STACK_D = 4.15, 9.6


def stack_rounds(count=3):
    out = [(ROUND_Y, ROUND_TOP - 4.8)]
    y2 = -STACK_COLUMN
    out.append((y2, out[0][1] - math.sqrt(STACK_D ** 2 - (out[0][0] - y2) ** 2)))
    pitch = math.sqrt(STACK_D ** 2 - (2 * STACK_COLUMN) ** 2)
    while len(out) < count:
        out.append((-out[-1][0], out[-1][1] - pitch))
    return out


# r13: the witness windows go through the wall (a 0.35 mm polymer rim, the wall's polymer to 3.5 mm, then dark to |y| 4.0),
# and the case bodies of the stack's near column stand in them: frustums r 4.69 -> 4.56 between R437 and R419 (SS109's body
# 10-28 mm from the head), radial to the curve centre, at the stack's pitch continued round the head arc (R447)
WINDOW_STAGES = (0.35, 3.5, 9.0)
CASE_BODY = (4.69, 4.45, 437.0, 419.0, 447.0)   # v0.3: r 4.45 at R419 (r13-v0.2: 4.56, wider than the 9.04 mm pitch there)
# r13: the hidden upper body carries the exterior's language (drawing view A): the side flutes run on inside the well
# (R441 rear to z -31, clear of the catch notch; R386 front to z -44; both from z -10, 0.8 deep, faded over 8 units at both
# ends, so they start and stop inside the well and the visible flank below the lip is r12's); five spine grooves at the
# spine ribs' 5.5 mm pitch and 15.2 mm span (2.0 wide, 0.5 deep: the well leaves 0.4 / 0.5 mm, no room for proud ribs) on
# both spines; a dust-cover groove round the flanks 5.5 mm under the top and the cover's retention notches on both spines.
MAG_UPPER_FLUTES = ((441.0, -10.0, -31.0), (386.0, -10.0, -44.0))
MAG_SPINE_GROOVES = (tuple(-14.0 - 5.5 * k for k in range(5)), 2.0, 7.6, 0.5)    # z centres, width, half-span, depth
MAG_DUST_GROOVE = (-8.5, 1.5, 0.5, 76.0, 137.0)       # z centre, width, depth, x range (the flanks' flat)
MAG_RETENTION = (-7.25, 2.5, 4.0, 0.8)                # z centre, height, half-width, depth (both spines)
# r14 (F2, inherited from r12, seen on every reload since r13): the top's edges along the R4 round's tangent line (|y| 9.0)
# are split and its corner vertices keep the top's own normal (r12-r13: the corners took the 45-deg bisector of the top and
# the spine, so the 1.3 mm land's long fan triangles from the corners shaded with 45 deg of spread), and the long round's
# first row over the top (z -3.8, 31.6 deg between its facets) is a hard edge: its two end vertices keep Blender's per-fan
# normals instead of the field's (r12-r13: shared, 0.2 deg apart). No vertex moves or is added: stations along the top or
# one more row in the round re-run the body's triangulation, and Blender's normals then shift (measured: up to 0.03 deg on
# 19 visible body triangles, 0.25 deg on the pad) outside the brief's regions.
MAG_TOP_ROUND_ROW = 0.8                                # the long round's first row (inset mm: ROUND_ROWS 0.2 x R4)
# r14 (F4): the mouth opens under its rim to |y| 9.1 (r13: 7.4 down to the floor, so rounds 2 and 3 ran 1.25 mm into its
# walls), a 1.0 mm top over the undercut (0.35 mm under the rim at the ends, 0.45 mm clear of the rear retention notch) and a 3.9 mm wall to the flank; 20.5 mm deep so
# the third round clears its floor
MAG_CAVITY = (9.1, 1.0, 20.5)                         # half-width, top thickness, depth
# r12 (M1): the catch notch, 10 x 5 mm on the left wall at the catch axis (z -37.1). The r05 drawing's AR-pattern catch is a
# lever on a cross shaft behind the well's rear wall whose lug lies along the magazine's left wall 14-24 mm ahead of the
# shaft (r05 source notes 7: shaft x +72, lug x +86..+96). The built shaft is at x 53.9 (r05 P6), so that reach lands on
# x 67.9-77.9; the left wall's flat starts at x 74 (x 70-74 is the rear spine's R4), so the notch is x 74.5-84.5, the lug
# 20.6-30.6 mm ahead of the shaft (the drawing's 14-24 plus 6.6 mm). 2.0 mm deep with a 0.3 mm rim, dark inside.
MAG_CATCH_NOTCH = (74.5, 84.5, -37.1, 5.0, 2.0)
# r13: cut cleanly with a lip: a 0.4 mm chamfered rim, the wall to 1.0 mm, a 0.6 mm ledge (the lip the catch tip bears on),
# then the dark core to 2.0 mm
MAG_CATCH_LIP = (0.4, 1.0, 0.6)
W_MAG, W_MAG_BASE = 13.0, 15.25          # 26 mm body, 30.5 mm base pad
MAG_EDGE = (4.0 / S, 4.0, 1.0)           # R4 long edges
FLUTE_R, FLUTE_HALF, FLUTE_DEPTH = (441.0, 386.0), 1.5, 0.8
FLUTE_TOP, FLUTE_END = MAG_LIP_Z - 6.0, 12.0     # 6 mm below the lip to 12 mm above the pad
# r08 (N6): the windows run 18 deg to the local magazine axis, the housing grooves' slant (r04-r07: 22 deg).
WINDOW_R, WINDOW_STATIONS, WINDOW_SIZE, WINDOW_SLANT = 428.0, (25.0, 50.0, 75.0), (4.0, 11.0), math.radians(18.0)
# r04 base pad (brief A2): square to the body's end, 10.5 mm at the rear and 13.5 mm at the front,
# 2.25 mm flare at the sides, rear and front, one forward-leaning front pull lip 3.5 mm beyond the
# body (r03: 14/21 mm wedge with a stepped toe); 1.0 mm chamfers, an 8 x 5 x 1.5 mm release notch
# at the heel and three slanted grip slots. The body is lengthened (the sweep solved below) so the
# lowest point stays at the concept's v 549 (z -180.6 mm; r11: 15 mm higher, MAG_SHORTEN); it runs PAD_EMBED into the pad so its R4
# edges stay constant to the end (r03 faded them out at the top and bottom, T2).
# v0.3: the body runs 7.5 mm into the pad, its hidden end 1.3 behind the release-tab dimple's floor (r04-v0.2: 8.5, 0.3)
PAD_REAR, PAD_FRONT, PAD_FLARE, PAD_LIP, PAD_EMBED = 10.5, 13.5, 2.25, 3.5, 7.5
PAD_SLOTS, PAD_SLOT_SIZE = (-1.0, 0.0, 1.0), (2.4, 6.0, 1.0)     # slot stations (mm from the pad centre), size
# r13: the base pad's underside, on the centre line (r04-r12: an 8 x 5 mm heel notch): the release-tab dimple (D6 x 2.0 at
# 6.5 mm from the heel) with the locking plate's retainer tab (D3.4, 1.2 mm up from its floor, the body's polymer), and the
# pull-loop slot (3 x 14 x 3.0 mm, its front wall 6.0 mm behind the toe's front face) with a D1.6 molded anchor bar across it
PAD_DIMPLE = (6.5, 3.0, 2.0, 1.7, 1.2)        # s from the heel, radius, depth, tab radius, tab height
PAD_LOOP = (6.0, 3.0, 7.0, 3.0, 0.8, 1.7)     # front wall from the toe end, width, half-span, depth, bar radius, bar depth
LOWEST_Z = (V0 - 549.0) * S
# r07 (P11, clean industrial design): the base pad is a constant-thickness plate square to the body's
# end (the 13.17-degree end plane), like STANAG / PMAG floorplates (r04-r06: a 10.5 / 13.5 mm wedge
# with a forward-leaning lip, 2.26 and 6 degrees off the plate). 11.5 mm over its 1 mm chamfers, so
# the flat side face is 9.5 mm (the review's outline points); rear and front faces square to the
# plate 2.25 mm beyond the body, and a 3.5 mm pull toe stepped forward over the bottom 5 mm (3.0 mm
# of flat face). The body keeps r06's sweep (solved against the r04-r06 profile).
PLATE_T, PLATE_TOE, PLATE_TOE_H = 11.5, 3.5, 5.0
# r06 (MAG-03): six radial grip ribs on each spine, 2.0 mm wide (along the arc), 0.8 mm proud, at an
# exact 5.5 mm arc pitch from 4 mm above the base pad (the lowest 33 mm, below the well's sight line);
# they span 15.2 mm of the spine's 18 mm flat (1.4 mm lands to the R4 rounds) and sit 0.3 mm into it.
SPINE_RIBS, SPINE_RIB = tuple(4.0 + 5.5 * k for k in range(6)), (2.0, 0.8, 7.6, 0.3)
# r06 (MAG-05): over-insertion stop across the front spine: a ledge 5 mm tall, 2.5 mm proud, its stop
# face level (parallel to the parting plane) 2 mm under the well lip.
MAG_STOP = (MAG_LIP_Z - 2.0, 5.0, 2.5)
# r06 (MAG-06): dot-matrix paint panel on the lower front of each flank: 14 mm (radial) x 20 mm (along
# the arc), 0.4 mm deep, floor in the grip-panel finish (its stipple), centred at R 397, 15 mm above
# the base pad, square to the arc there.
MAG_PANEL = (397.0, 15.0, 14.0, 20.0, 0.4)


def pad_profile(depth):
    """r04-r06 base-pad side outline in the pad frame (s along the body end from the heel, t down):
    it still fixes the body's sweep, so the magazine body is unchanged."""
    f = PAD_FLARE
    return [(-f, 0.0), (depth + f, 0.0), (depth + PAD_LIP, PAD_FRONT - 1.5), (depth + PAD_LIP - 1.5, PAD_FRONT),
            (-f + 1.0, PAD_REAR), (-f, PAD_REAR - 1.0)]


def plate_profile(depth):
    """r07 (P11): the plate's side outline in the pad frame: top on the body's end, bottom parallel to
    it, rear and front faces square to both, and the pull toe on the same datum."""
    f, t, toe, h = PAD_FLARE, PLATE_T, PLATE_TOE, PLATE_TOE_H
    return [(-f, 0.0), (depth + f, 0.0), (depth + f, t - h), (depth + f + toe, t - h), (depth + f + toe, t), (-f, t)]


def _solve_sweep():
    for k in range(3000):
        sweep = math.radians(12.0 + 0.001 * k)
        heel = Vector((MAG_C.x - MAG_R_REAR * math.cos(sweep), MAG_C.y - MAG_R_REAR * math.sin(sweep)))
        front = Vector((MAG_C.x - MAG_R_FRONT * math.cos(sweep), MAG_C.y - MAG_R_FRONT * math.sin(sweep)))
        e = (front - heel).normalized()
        n = Vector((e.y, -e.x))
        if n.y > 0:
            n = -n
        if min((heel + e * a + n * b).y for a, b in pad_profile((front - heel).length)) <= LOWEST_Z + MAG_SHORTEN:
            return sweep
    raise ValueError("no sweep reaches the concept's lowest point")


MAG_SWEEP = _solve_sweep()
assert abs(math.degrees(MAG_SWEEP) - 13.166) < 1e-9     # r07: the base pad's end plane (v0.2: the KG-22 heel cap is square to the grip axis)
MAG_AXIS = Vector((0.0, 0.0, -1.0))


def mmc(x, z):
    """Concept point from (x, z) millimetres."""
    return Vector((U0 - x / S, V0 - z / S))


def mag_point(r, phi):
    return Vector((MAG_C.x - r * math.cos(phi), MAG_C.y - r * math.sin(phi)))


def _spine_point(r, phi, y):
    q = mag_point(r, phi)
    return xz(q.x, y, q.y)


def mag_spine(r, z_top, phi_end, step=5.0):
    """Points (x, z mm) down one spine: straight from z_top to the curve start, then the arc. r11: a z_top below the
    curve start starts on the arc there (the flutes' top, 6 mm under the lip, is now 1 mm down the sweep)."""
    if z_top <= MAG_C.y:
        phi0 = math.asin(min(1.0, (MAG_C.y - z_top) / r))
        m = max(2, math.ceil(r * (phi_end - phi0) / step))
        return [mag_point(r, phi0 + (phi_end - phi0) * k / m) for k in range(m + 1)]
    pts = []
    n = max(1, math.ceil((z_top - MAG_C.y) / step))
    pts += [Vector((MAG_C.x - r, z_top + (MAG_C.y - z_top) * k / n)) for k in range(n)]
    m = max(2, math.ceil(r * phi_end / step))
    pts += [mag_point(r, phi_end * k / m) for k in range(m + 1)]
    return pts


def mag_uv(p, side, centre=None):
    """Arc chart: U = arc length down the magazine at each radius, V = radius (both mm)."""
    x, z = (U0 - p.x) * S, (V0 - p.y) * S
    dx, dz = MAG_C.x - x, MAG_C.y - z
    r = math.hypot(dx, dz)
    if z >= MAG_C.y:
        u, r = MAG_R11_TOP_Z - z, dx
    else:
        u = (MAG_R11_TOP_Z - MAG_C.y) + r * math.atan2(dz, dx)
    return (u, side * (r - 0.5 * (MAG_R_REAR + MAG_R_FRONT)))


def pad_frame():
    heel, front = mag_point(MAG_R_REAR, MAG_SWEEP), mag_point(MAG_R_FRONT, MAG_SWEEP)
    e = (front - heel).normalized()
    n = Vector((e.y, -e.x))
    if n.y > 0:
        n = -n
    return heel, e, n, (front - heel).length


def build_magazine(collection, palette, detail):
    end = MAG_SWEEP + PAD_EMBED / (0.5 * (MAG_R_REAR + MAG_R_FRONT))
    def spine(r):
        # r04 (T2): extra points 2 mm below the hidden top and 4 mm above the hidden end, so the
        # R4 edges run at full size between them and change only where the well and pad hide it.
        pts = mag_spine(r, MAG_R11_TOP_Z, end)
        pts.insert(1, Vector((MAG_C.x - r, MAG_R11_TOP_Z - 2.0)))
        # r12 (M1): the straight run on up to the new top, about 6 mm apart (r11's points below z -41 unchanged)
        n_up = 6
        pts = [Vector((MAG_C.x - r, MAG_TOP_Z + (MAG_R11_TOP_Z - MAG_TOP_Z) * k / n_up)) for k in range(n_up)] + pts
        # 2.5 mm spacing over the last 16 mm, so the rows under the R4 edge reach the pad evenly
        cut = end - 16.0 / r
        pts = [q for q in pts if math.atan2(MAG_C.y - q.y, MAG_C.x - q.x) < cut - 1e-6]
        pts += [mag_point(r, cut + (end - 4.0 / r - cut) * k / 5) for k in range(6)] + [mag_point(r, end)]
        return pts
    rear, front = spine(MAG_R_REAR), spine(MAG_R_FRONT)
    bottom = [rear[-1].lerp(front[-1], k / 6) for k in range(1, 6)]
    outline_mm = rear + bottom + front[::-1]
    outline = [mmc(*q) for q in outline_mm]
    heel, e, n, depth = pad_frame()

    def edge(p):
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        # r12 (M1): the R4 long edges run to the top (r02-r11: a 0.56 mm break on the hidden top in the well pocket)
        if (Vector((x, z)) - heel).dot(n) > 1.5:
            # end inside the base pad. r05 (R7): only from 1.5 mm inside it (r04: from 1 mm above
            # it, so the R4 edge's run-out crossed the pad top at the heel: two 31.5-degree faces).
            return (0.6, 0.1, 0.0)
        return MAG_EDGE
    params = [edge(p) for p in outline]     # r04: no smoothing (it spread the transitions into view)
    flutes = []
    for r in FLUTE_R:
        phi_end = MAG_SWEEP - FLUTE_END / r
        flutes.append([mmc(*q) for q in mag_spine(r, FLUTE_TOP, phi_end, step=8.0)])
    # r13: the upper flutes, inside the well (MAG_UPPER_FLUTES)
    if detail:
        for r, z0, z1 in MAG_UPPER_FLUTES:
            m = max(2, math.ceil((z0 - z1) / 8.0))
            flutes.append([mmc(MAG_C.x - r, z0 + (z1 - z0) * k / m) for k in range(m + 1)])
    flute_lines = [Polyline(f) for f in flutes]

    def field(p):
        w = W_MAG
        if detail:
            for line in flute_lines:
                d, s = line.along(p)
                d *= S
                if d < FLUTE_HALF:
                    # r04: the flutes run out over 8 units at both ends (r03 ended them in a steep
                    # round cap whose triangles shaded 45-80 degrees off).
                    fade = smoother(s / 8.0) * smoother((line.length - s) / 8.0)
                    w -= FLUTE_DEPTH * fade * (1.0 - smoother((d - 0.6) / (FLUTE_HALF - 0.6)))
        return w
    # r04 (T2): level rows across the flank at the lip and just below it, and an arc row 2 mm above
    # the pad, so no triangle spans the body between the hidden ends and the visible flank.
    xr, xf = MAG_C.x - MAG_R_REAR + 6.0, MAG_C.x - MAG_R_FRONT - 6.0
    lines = [(densify([mmc(xr, z), mmc(xf, z)], 8.0, False), False) for z in (MAG_LIP_Z, MAG_LIP_Z - 3.5)]

    r_mid = 0.5 * (MAG_R_REAR + MAG_R_FRONT)
    for phi in (MAG_SWEEP - 2.0 / r_mid,):
        lines.append(([mmc(*mag_point(r, phi)) for r in (MAG_R_REAR - 8.0 - 8.0 * k for k in range(9))
                       if r > MAG_R_FRONT + 8.0], False))
    recesses = []
    if detail:
        for f in flutes:
            lines.append((f, False))
            for d in (0.6, FLUTE_HALF):
                for sgn in (1, -1):
                    lines += contour(f, sgn * d / S, False)
        for station in WINDOW_STATIONS:
            arc = station - (MAG_LIP_Z - MAG_C.y)
            phi = arc / WINDOW_R
            c = mag_point(WINDOW_R, phi)
            t = Vector((math.sin(phi), -math.cos(phi)))        # down the magazine
            rad = Vector((-math.cos(phi), -math.sin(phi)))     # toward the rear spine
            a = t * math.cos(WINDOW_SLANT) + rad * math.sin(WINDOW_SLANT)
            b = Vector((-a.y, a.x))
            hw, hl = WINDOW_SIZE[0] / 2, WINDOW_SIZE[1] / 2
            local = rounded_rect(-hl, -hw, hl, hw, 1.2, corner=2)
            loop = [mmc(*(c + a * q.x + b * q.y)) for q in local]
            rim, wall, deep = WINDOW_STAGES
            recesses.append({"loop": loop, "stages": [(0.0, 0.0, MAG), (rim / S, rim, MAG), (rim / S, wall, SHADOW),
                                                      (rim / S, deep, SHADOW)], "floor": SHADOW})
        r_p, above, width, length, depth = MAG_PANEL
        phi = MAG_SWEEP - above / r_p
        c = mag_point(r_p, phi)
        t = Vector((math.sin(phi), -math.cos(phi)))            # down the magazine
        rad = Vector((-math.cos(phi), -math.sin(phi)))         # toward the rear spine
        local = rounded_rect(-length / 2, -width / 2, length / 2, width / 2, 1.5, corner=3)
        loop = [mmc(*(c + t * q.x + rad * q.y)) for q in local]
        recesses.append({"loop": loop, "stages": [(0.0, 0.0, MAG), (0.0, depth, MAG)], "floor": MAG_PANEL_MAT})
        # r12 (M1): the catch notch on the left wall; r13: with its lip (MAG_CATCH_LIP)
        x0, x1, zc, tall, deep = MAG_CATCH_NOTCH
        rim, ledge_d, ledge_w = MAG_CATCH_LIP
        loop = [mmc(q.x, q.y) for q in densify(rounded_rect(x0, zc - tall / 2, x1, zc + tall / 2, 1.0, corner=2), 4.0)]
        recesses.append({"loop": loop, "sides": (1,), "floor": SHADOW,
                         "stages": [(0.0, 0.0, MAG), (rim / S, rim, MAG), (rim / S, ledge_d, MAG),
                                    ((rim + ledge_w) / S, ledge_d, SHADOW), ((rim + ledge_w) / S, deep, SHADOW)]})
        # r13: the dust-cover groove round both flanks
        zg, wg, dg, gx0, gx1 = MAG_DUST_GROOVE
        loop = [mmc(q.x, q.y) for q in densify(rounded_rect(gx0, zg - wg / 2, gx1, zg + wg / 2, 0.6, corner=1), 4.0)]
        recesses.append({"loop": loop, "floor": MAG, "stages": [(0.0, 0.0, MAG), (0.3 / S, 0.3, MAG), (0.3 / S, dg, MAG)]})
    panels = ()
    if detail:
        # r12 (M1): the top is a planar panel with the dark mouth the top round lies in
        x_rear, x_front = MAG_C.x - MAG_R_REAR, MAG_C.x - MAG_R_FRONT
        s0, s1, half, depth = MAG_MOUTH
        def mouth(_):
            # r14 (F4): the rim as r13's, then a 1.0 mm top over a cavity opened to |y| MAG_CAVITY[0]
            cav_half, cav_top, cav_depth = MAG_CAVITY
            spec = slot_spec(s0, s1, half, cav_depth, rim=0.3, rim_mat=MAG, radius=2.0, spacing=4.0)
            rim = offset(spec["loop"], 0.3)
            # the cavity: the rim loop scaled out to |y| cav_half and 0.35 mm further at both ends (so the ledge under the
            # rim is a real strip all round, not a zero-width one at the ends)
            xs = [q.x for q in rim]
            xc, hx = 0.5 * (min(xs) + max(xs)), 0.5 * (max(xs) - min(xs))
            cavity = [Vector((xc + (q.x - xc) * (hx + 0.35) / hx, q.y * cav_half / (half - 0.3))) for q in rim]
            spec["stages"] = [(0.0, 0.0, MAG), (0.3, 0.3, SHADOW), (0.3, cav_top, SHADOW), (cavity, cav_top, SHADOW),
                              (cavity, cav_depth, SHADOW)]
            return [spec]
        panels = ({"run": (mmc(x_rear, MAG_TOP_Z), mmc(x_front, MAG_TOP_Z)), "inward": (0.0, 1.0), "holes": mouth},)

        # r13: both spines' hidden straight runs (z -3 to -41) as panels: the dust cover's retention notch and five grooves
        def spine_holes(_):
            zs, gw, gh, gd = MAG_SPINE_GROOVES
            zr, hr, wr, dr = MAG_RETENTION
            specs = [slot_spec(MAG_TOP_Z - zr - hr / 2, MAG_TOP_Z - zr + hr / 2, wr, dr, rim=0.3, mat=MAG, rim_mat=MAG,
                               radius=0.6, corner=1, spacing=2.0)]
            specs += [slot_spec(MAG_TOP_Z - z - gw / 2, MAG_TOP_Z - z + gw / 2, gh, gd, rim=0.3, mat=MAG, rim_mat=MAG,
                                radius=0.5, corner=1, spacing=3.0) for z in zs]      # one chord per corner (no slivers)
            return specs
        panels += tuple({"run": (mmc(x, MAG_TOP_Z), mmc(x, MAG_R11_TOP_Z)), "inward": (sign, 0.0), "holes": spine_holes}
                        for x, sign in ((x_rear, -1.0), (x_front, 1.0)))

    def lip_section(y_in, top):
        """r13: the left lip's section (|y|, z) for an inner edge |y| and a top z (MAG_LIP)."""
        _, _, _, y_out, _, _, _, _, seat = MAG_LIP
        cy, cz = ROUND_Y, ROUND_TOP - 4.8
        z_seat = MAG_TOP_Z - seat
        e = Vector((y_in, top - 0.3))
        r_u = (e - Vector((cy, cz))).length
        th0, th1 = math.atan2(e.x - cy, e.y - cz), math.acos((MAG_TOP_Z + 0.4 - cz) / r_u)
        pts = [Vector((y_out, z_seat)), Vector((y_out, top - 0.5)), Vector((y_out - 0.5, top)), Vector((y_in + 0.3, top)), e]
        pts += [Vector((cy + r_u * math.sin(th0 + (th1 - th0) * k / 4), cz + r_u * math.cos(th0 + (th1 - th0) * k / 4)))
                for k in range(1, 5)]
        pts.append(Vector((pts[-1].x, z_seat)))
        return pts

    def top_parts(mesh):
        """r12 (M1): the feed lips and the top round; r13: thick lofted lips (closed, seated MAG_LIP's 0.3 mm into the top's
        flat) and the top three rounds of the stack."""
        x0, x1, taper, _, y_in, y_in_f, top, top_f, _ = MAG_LIP
        stations = [(x0, lip_section(y_in, top)), (x1 - taper, lip_section(y_in, top)), (x1, lip_section(y_in_f, top_f))]
        for side in (1.0, -1.0):
            secs = [(x, [Vector((side * q.x, q.y)) for q in sec]) for x, sec in stations]
            n = len(secs[0][1])
            arc = arc_lengths(secs[1][1], 1.0)
            for (xa, sa), (xb, sb) in zip(secs, secs[1:]):
                for k in range(n):
                    j = (k + 1) % n
                    mesh.face([xz(xa, sa[k].x, sa[k].y), xz(xa, sa[j].x, sa[j].y), xz(xb, sb[j].x, sb[j].y), xz(xb, sb[k].x, sb[k].y)],
                              MAG, [(xa, arc[k]), (xa, arc[k + 1]), (xb, arc[k + 1]), (xb, arc[k])])
            for x, sec in (secs[0], secs[-1]):
                pts, tris = cdt(sec)
                for t in tris:
                    mesh.face([xz(x, pts[i].x, pts[i].y) for i in t], MAG, [(pts[i].x, pts[i].y) for i in t])
        r_head = max(r for r, _, _ in ROUND_PROFILE)
        for y, zc in stack_rounds(3):
            lathe(mesh, ROUND_PROFILE, lambda r, a, d, y=y, zc=zc: xz(ROUND_HEAD + d, y + r * math.cos(a), zc + r * math.sin(a)),
                  ROUND_SEGS, r_head)

    def window_cases(mesh):
        """r13: the case bodies of the stack's near column behind each witness window (closed frustums, BRASS)."""
        r_a, r_b, big, small, head = CASE_BODY
        top = stack_rounds(3)
        pitch = math.sqrt(STACK_D ** 2 - (2 * STACK_COLUMN) ** 2)
        z_last, y_last = top[-1][1], top[-1][0]
        stack = []                                             # (angle on the arc, y) of the rounds below the straight run
        for i in range(60):
            z = z_last - pitch * (i + 1)
            y = y_last if i % 2 else -y_last
            if z < MAG_C.y:
                stack.append(((MAG_C.y - z) / head, y))
        prof = [(0.0, 0.0, BRASS), (r_a, 0.0, BRASS), (r_b, big - small, BRASS), (0.0, big - small, BRASS)]
        for station in WINDOW_STATIONS:
            phi_w = (station - (MAG_LIP_Z - MAG_C.y)) / WINDOW_R
            for phi, y in stack:
                if abs(phi - phi_w) * WINDOW_R > 12.0:
                    continue
                for side in (1.0, -1.0):
                    if y * side < 0:
                        continue
                    o = mag_point(big, phi)
                    ax, az = math.cos(phi), math.sin(phi)              # toward the curve centre
                    tx, tz = math.sin(phi), -math.cos(phi)             # down the magazine
                    lathe(mesh, prof, lambda r, a, d, o=o, ax=ax, az=az, tx=tx, tz=tz, y=y:
                          xz(o.x + ax * d + tx * r * math.sin(a), y + r * math.cos(a), o.y + az * d + tz * r * math.sin(a)),
                          16, r_a)

    def spine_parts(mesh, points, widths):
        # r06 (MAG-03, MAG-05): ribs and the stop are open shells seated 0.3 mm into the spine walls;
        # their faces carry U along their long axis (across the spine).
        if not detail:
            return
        w, proud, half, seat = SPINE_RIB
        # r08 (H2): square-ended with one bevel, 18 triangles (r06-r07: R0.6 round ends, 58)
        rib = [Vector(q) for q in ((-w / 2, -half), (w / 2, -half), (w / 2, half), (-w / 2, half))]
        for r, out in ((MAG_R_REAR, 1.0), (MAG_R_FRONT, -1.0)):
            for a in SPINE_RIBS:
                phi = MAG_SWEEP - a / r
                to3d = lambda q, d, r=r, out=out, phi=phi: _spine_point(r + out * d, phi + q.x / r, q.y)
                prism(mesh, rib, to3d, -seat, proud, MAG, chamfer=(0.25, 0.2), scale=1.0,
                      cap_uv=lambda q: (q.y, q.x), base_cap=True)         # r13: capped inside the spine (closed shells)
        z_top, tall, proud_s = MAG_STOP
        stop = [Vector(q) for q in ((z_top - tall, -half), (z_top, -half), (z_top, half), (z_top - tall, half))]
        x_front = MAG_C.x - MAG_R_FRONT
        prism(mesh, stop, lambda q, d: xz(x_front + d, q.y, q.x), -seat, proud_s, MAG, chamfer=(0.3, 0.3), scale=1.0,
              cap_uv=lambda q: (q.y, q.x), base_cap=True)
        top_parts(mesh)
        window_cases(mesh)
    body = slab("Magazine body · dogleg polymer, 26 mm", outline, [], [params], field, lines, collection, palette,
                lambda c: MAG, lambda m: MAG, mag_uv, axis=lambda c: MAG_AXIS, fill=16.0, flank_recesses=recesses,
                extra=spine_parts, closed=True, panels=panels, fill_top=V0 - MAG_R11_TOP_Z / S,
                hard_rim=(lambda q, is_hole: detail and not is_hole and abs(q.y - (V0 - MAG_TOP_Z / S)) < 1e-3),
                keep_normals=(lambda q: detail and abs(q.y - (V0 - (MAG_TOP_Z - MAG_TOP_ROUND_ROW) / S)) < 1e-3
                              and U0 - (MAG_C.x - MAG_R_FRONT) / S - 1e-3 < q.x < U0 - (MAG_C.x - MAG_R_REAR) / S + 1e-3),
                sharp_lines=[([mmc(MAG_C.x - MAG_R_REAR, MAG_TOP_Z - MAG_TOP_ROUND_ROW),
                               mmc(MAG_C.x - MAG_R_FRONT, MAG_TOP_Z - MAG_TOP_ROUND_ROW)], False)] if detail else ())[0]
    plate = build_base_pad(collection, palette, detail)
    return [body, plate]


def build_base_pad(collection, palette, detail):
    heel, e, n, depth = pad_frame()
    st = plate_profile(depth)
    to_mm = lambda s, t: heel + e * s + n * t
    poly = [mmc(*to_mm(s, t)) for s, t in st]
    outline = fillet(poly, 1.2 / S, segs=2)
    bottom_a, bottom_b = mmc(*to_mm(*st[4])), mmc(*to_mm(*st[5]))
    line = (bottom_b, bottom_a)
    on_bottom = [q for q in outline if run_param(q, line, 1e-4) is not None]
    run = (max(on_bottom, key=lambda q: (q - bottom_a).length), min(on_bottom, key=lambda q: (q - bottom_a).length))
    outline = densify(outline, 9.0)
    params = [(1.0 / S, 1.0, 0.0)] * len(outline)        # floorplate: crisp 1.0 mm chamfers (split normals)
    panels = ()
    recesses = []
    run_len = (run[1] - run[0]).length * S
    s_dim, r_dim, d_dim, r_tab, h_tab = PAD_DIMPLE
    f_loop, w_loop, h_loop, d_loop, r_bar, d_bar = PAD_LOOP
    s_loop = run_len - f_loop - w_loop / 2                     # the loop slot's centre (mm from the heel end of the run)
    if detail:
        def notch(_):
            # r13: the release-tab dimple and the pull-loop slot (PAD_DIMPLE, PAD_LOOP; r04-r12: the heel notch)
            ring = [Vector((s_dim + r_dim * math.cos(k * math.tau / 24), r_dim * math.sin(k * math.tau / 24))) for k in range(24)]
            dimple = {"loop": ring, "stages": [(0.0, 0.0, MAG_BASE), (0.4, 0.4, MAG_BASE), (0.4, d_dim, SHADOW)], "floor": MAG}
            loop = slot_spec(s_loop - w_loop / 2, s_loop + w_loop / 2, h_loop, d_loop, rim=0.3, mat=SHADOW,
                             rim_mat=MAG_BASE, radius=1.0, corner=2, spacing=3.0)
            return [dimple, loop]
        panels = ({"run": run, "holes": notch},)

    def pad_parts(mesh, points, widths):
        """r13: the retainer tab in the dimple and the loop slot's anchor bar (closed shells standing on their floors)."""
        if not detail:
            return
        a0 = run[0]
        t = (run[1] - run[0]).normalized()
        nn = Vector((-t.y, t.x))
        if (mmc(*to_mm(depth / 2, PLATE_T / 2)) - a0).dot(nn) < 0:
            nn = -nn                                           # into the plate
        at = lambda sa, d, y: world(*(a0 + t * (sa / S) + nn * (d / S)), y)
        disk = [Vector((r_tab * math.cos(k * math.tau / 16), r_tab * math.sin(k * math.tau / 16))) for k in range(16)]
        prism(mesh, disk, lambda q, d: at(s_dim + q.x, -d, q.y), -(d_dim + 0.3), -(d_dim - h_tab), MAG, chamfer=(0.3, 0.3),
              scale=1.0, cap_uv=lambda q: (q.x, q.y), base_cap=True)
        lathe(mesh, [(0.0, -h_loop - 0.3, MAG_BASE), (r_bar, -h_loop - 0.3, MAG_BASE), (r_bar, h_loop + 0.3, MAG_BASE),
                     (0.0, h_loop + 0.3, MAG_BASE)],
              lambda r, a, d: at(s_loop + r * math.cos(a), d_bar + r * math.sin(a), d), 12, r_bar)
    if detail:
        # r07 (P11): the three grip slots run square to the plate (across its thickness, r04-r06: 22 deg),
        # centred on its mid-plane at the r04 stations (7 mm pitch). r14 (F1): back in the recess list before slab()
        # (r13 moved them into pad_parts(), which runs after slab() has used the list, so they were lost)
        w, l, dpt = PAD_SLOT_SIZE
        a = n
        b = Vector((-a.y, a.x))
        for k in PAD_SLOTS:
            s = 0.68 * depth + 7.0 * k
            c = to_mm(s, 0.5 * PLATE_T)
            local = rounded_rect(-l / 2, -w / 2, l / 2, w / 2, 1.0, corner=2)
            loop = [mmc(*(c + a * q.x + b * q.y)) for q in local]
            recesses.append({"loop": loop, "stages": [(0.0, 0.0, MAG_BASE), (0.25 / S, 0.25, MAG_BASE),
                                                      (0.25 / S, dpt, SHADOW)], "floor": SHADOW})
    axis = Vector((e.x, 0.0, e.y))
    return slab("Magazine base pad · 9.5 mm plate", outline, [], [params], lambda p: W_MAG_BASE, [], collection, palette,
                lambda c: MAG_BASE, lambda m: MAG_BASE, axis_flank_uv(axis), axis=lambda c: axis,
                panels=panels, flank_recesses=recesses, extra=pad_parts)[0]


# --------------------------------------------------------------------- stock

# r04 (A6): the end-plate collar is flush with the stock: the first 8 mm of the stock's own section
# (same field and edge breaks) behind a 1.2 mm split line (two 0.6 mm chamfers) and 0.1 mm gap.
# v0.3: the stock ends on the butt pad's hard base (r04-v0.2: 0.4 mm inside it, A7).
COLLAR_U = (round(1016.0 - 0.4 / S, 3), round(1016.0 - 0.4 / S + 8.0 / S, 3))   # 8 mm collar from the housing rear face
STOCK_U0 = round(COLLAR_U[1] + 0.1 / S, 3)
SPLIT_CHAMFER = (0.6 / S, 0.6, 0.0)
STOCK_Y2K_EDGE = (kf.Y2K_ROUNDS["k24"]["stock perimeter"][0] / S, kf.Y2K_ROUNDS["k24"]["stock perimeter"][0], 1.0)
STOCK_ROUND_ROWS = ROUND_ROWS
PAD_U0, PAD_SPLIT, PAD_U1 = 1268.0, round(1268.0 + 3.0 / S, 3), 1291.0
STOCK_U1 = PAD_U0           # v0.3: the stock ends on the base's front face (r04-v0.2: 0.4 mm inside it, the top walls coincident)
COMB_SLOPE = 5.8 / 14.0
STOCK_PATH = (f"M{STOCK_U0:.3f} 222H1247L1265 229.8L{STOCK_U1:.3f} {229.8 + (STOCK_U1 - 1265) * COMB_SLOPE:.3f}"
              f"V391H1222Q1206 390 1196 380L1091 299Q1077 287 1062 285H{STOCK_U0:.3f}Z")
CHEEK_PATH = "M1000 263H1088L1104 251Q1114 243 1134 243H1290"
STOCK_PANEL_PATH = "M1179 354L1247 335Q1253 333 1253 340V371H1227Q1218 371 1212 366Z"
# Butt pad: hard 3 mm base plus the rubber pad behind a 0.8 mm split line (STK-02); heel and
# rollover toe from the concept's rounded corners (the bottom 18 mm curves 3 mm forward).
PAD_TOP = lambda u: 229.8 + (u - 1265.0) * COMB_SLOPE
PAD_BASE_PATH = (f"M{PAD_U0:.3f} {PAD_TOP(PAD_U0):.3f}L{PAD_SPLIT:.3f} {PAD_TOP(PAD_SPLIT):.3f}"
                 f"V394H{PAD_U0 + 1.0:.3f}Q{PAD_U0:.3f} 394 {PAD_U0:.3f} 392Z")
# v0.3: the rubber starts on the base's rear face (r04-v0.2: 0.3 mm inside the base, its top and bottom walls coincident
# with the base's)
PAD_RUBBER_PATH = (f"M{PAD_SPLIT:.3f} {PAD_TOP(PAD_SPLIT):.3f}L1287 238Q1291 240 1291 247V366"
                   f"Q1291 380 1288.6 386Q1285.6 394 1277 394H{PAD_SPLIT:.3f}Z")
BEAM_RUN = (Vector((1062, 285)), Vector((STOCK_U0, 285)))
SLING_RUN = (Vector((STOCK_U1, 391)), Vector((1222, 391)))
PAD_RUN = (Vector((1291, 247)), Vector((1291, 366)))
LATCH_U = (1033.0, 1057.0)
LATCH_HALF, LATCH_DEPTH = 6.0, 4.0
LATCH_FACE_Z = 4.6
PAD_RIBS = (10, 4.5, 8.0, 17.5)          # r06 (STK-07): grooves, groove width, pitch, half-span (mm)
SLING_SLOT = (4.0, 11.0, 16.0, 10.0)        # STK-03: 32 x 7 mm webbing slot 4 mm ahead of the pad, 10 mm deep (v0.2: a pill)
# Packet: stock body 40 mm, pad 44 x 116 x 18 mm, crowned cheek rest 33 mm, sling cups
# 13 mm in a 20 mm boss 1.5 mm proud, one per side 50 mm ahead of the pad.
W_STOCK_FRONT, W_STOCK_REAR, W_PAD = 19.0, 20.0, 22.0
CHEEK_LOSS = 3.5
STOCK_PANEL_DEPTH = 0.7
BOSS_CENTRE, BOSS_R, BOSS_H = Vector((1196.0, 298.0)), 10.0 / S, 1.5
COLLAR_SCREW_R, COLLAR_SCREW_Z = 3.0, (14.0, 37.0)
# r06 (STK-04): front QD sockets, the rear cup's 13 mm cup in a 20 mm boss, both sides, on the
# beam's flat band under the cheek crease: the nearest place to the collar where the boss keeps
# 1.2 mm lands to the riser groove and clears the beam's edge breaks (54.7 mm behind the collar;
# spec 25 mm, where the band under the crease is only 15.4 mm tall).
FRONT_BOSS_CENTRE = Vector((1105.0, V0 - 14.0 / S))   # r08 (N2): z +14.0, the collar screws' row (r06-r07 12.95)
# r06 (STK-05): cheek-riser split, a 1.0 x 0.5 mm slot along the concept's crease (square walls, dark
# floor, round ends), and a D7 round (v0.3; r06-v0.2: 7 mm hex) release button 1.2 mm proud on the right under the riser, on the same row
# as the front QD boss (z 12.95, parallel to the bore axis).
RISER_GROOVE = (0.5, 0.35, 0.5)                # half-width, floor half-width, depth (mm)
RISER_BUTTON = (Vector((1055.0, V0 - 14.0 / S)), 7.0, 1.2)   # r08 (N2): z +14.0 (r06-r07 12.95)
NOSE_BOLT_END = (3.0, 3.5, 1.5)        # r08 (N4): its flush round end on the left, as the fore-end cross bolt's
# r06 (STK-06): storage-door outline on the right flank: a 35 x 55 mm (x by z) R4 rounded rectangle
# (outer edge of its 1.0 x 0.5 mm groove), edges parallel to the bore axis, 1.2 mm below the riser
# groove and behind the rear QD boss; an 8 x 3 mm latch notch (1.0 mm deep) inside its bottom edge.
# r08 (N3): 33 x 55 mm, its front edge 3.0 mm behind the rear QD boss's 20 mm footprint and its top 3.0 mm below
# the riser split (r06-r07: 35 x 55, 2.0 mm from the boss, 1.2 mm under the split).
STORAGE_DOOR = (U0 - ((U0 - BOSS_CENTRE.x) * S - 13.0) / S, 243.0 + (RISER_GROOVE[0] + 3.0) / S, 33.0, 55.0, 4.0, 1.0, 0.5)
LATCH_NOTCH = (8.0, 3.0, 1.0)


class StockDesign:
    def __init__(self, detail):
        self.detail = detail
        self.outline = parse_path(STOCK_PATH, spacing=5.0, max_straight=9.0)
        # r04 (A6): the split chamfer hands over to the crowned top and beam underside within 0.9 units
        near = [STOCK_U0 + d for d in (0.9, 2.5, 4.5, 7.0)]
        self.outline = insert_on_outline(self.outline, [Vector((u, 222.0)) for u in near] + [Vector((u, 285.0)) for u in near]
                                         + [Vector((STOCK_U0, 222.0 + 4.5 * k)) for k in range(1, 14)])
        self.cheek = parse_path(CHEEK_PATH, spacing=3.0, max_straight=4.0)
        self.cheek_segs = segments(self.cheek, False)
        self.panel = parse_path(STOCK_PANEL_PATH, spacing=3.0, max_straight=5.0)
        self.panel_segs = segments(self.panel)
        self.boss = circle(BOSS_CENTRE.x, BOSS_CENTRE.y, BOSS_R, 32)
        self.boss_segs = segments(self.boss)
        self.boss2 = circle(FRONT_BOSS_CENTRE.x, FRONT_BOSS_CENTRE.y, BOSS_R, 32)
        self.boss2_segs = segments(self.boss2)
        raw = [self.edge_param(p) for p in self.outline]
        smooth = smooth_params(raw, passes=3)
        # r04 (A6): unsmoothed next to the collar, exactly as the collar's own edges, so the two
        # sections match across the split line.
        self.params = [r if p.x < STOCK_U0 + 14.0 else q for p, r, q in zip(self.outline, raw, smooth)]

    def cheek_v(self, u):
        pts = self.cheek
        for a, b in zip(pts, pts[1:]):
            if a.x <= u <= b.x:
                t = (u - a.x) / max(b.x - a.x, 1e-9)
                return a.y + (b.y - a.y) * t
        return pts[0].y if u < pts[0].x else pts[-1].y

    def base_width(self, p):
        return W_STOCK_FRONT + (W_STOCK_REAR - W_STOCK_FRONT) * smoother((p.x - 1060.0) / 180.0)

    def field(self, p):
        w = self.base_width(p)
        line = self.cheek_v(p.x)
        if p.y < line:
            w -= CHEEK_LOSS * (line - p.y) / max(line - 222.0, 1.0)
        if self.detail:
            w -= STOCK_PANEL_DEPTH * clamp01(signed_distance(p, self.panel, self.panel_segs) / 1.2)
            # r08 (N5): flat boss faces (0.0 deg yaw), the base width at the boss centre plus 1.5 mm (r06-r07 followed
            # the flank's taper, 0.3-0.6 deg)
            for loop, segs, c in ((self.boss, self.boss_segs, BOSS_CENTRE), (self.boss2, self.boss2_segs, FRONT_BOSS_CENTRE)):
                k = clamp01(signed_distance(p, loop, segs) / 1.0)
                if k > 0.0:
                    w += (self.base_width(c) + BOSS_H - w) * k
        return w

    def riser_slot(self):
        """STK-05: the riser split as a slot centred on the concept's crease, with round ends 0.5 mm behind
        the front split chamfer and 1.0 mm ahead of the butt pad's base."""
        half = RISER_GROOVE[0] / S
        land = 1.2 / S
        u_a, u_b = STOCK_U0 + SPLIT_CHAMFER[0] + land + half, PAD_U0 - land - half
        line = Polyline(self.cheek)
        pts = [q for q in self.cheek if u_a < q.x < u_b]
        at = lambda u: Vector((u, self.cheek_v(u)))
        pts = densify([at(u_a)] + pts + [at(u_b)], 4.0, closed=False)
        loop = [Vector(q) for q in stroke_outline([(q.x, q.y) for q in pts], half, cap_steps=4)[0]]
        clean = [loop[0]]                    # nearly straight joins give point pairs 1e-4 apart: keep one
        for q in loop[1:]:
            if (q - clean[-1]).length > 0.05:
                clean.append(q)
        return clean if (clean[0] - clean[-1]).length > 0.05 else clean[:-1]

    def edge_param(self, p):
        u, v = p
        if u < STOCK_U0 + 0.3:
            return SPLIT_CHAMFER               # front: the collar split line
        if u > STOCK_U1 - 0.8:
            return (0.6, 0.0, 0.0)             # rear face, butted on the pad base: no break (r04-v0.2: 0.1, inside it)
        if v < 224.5 or (u > 1245 and v < 247):
            return (5.5, 3.0, 1.0)             # crowned comb and the heel (concept)
        if Y2K:
            return STOCK_Y2K_EDGE              # Y2K (kf.Y2K_ROUNDS["k24"]["stock perimeter"]): R3 round the rest
        if v > 386:
            return (2.5 / S, 2.5, 1.0)         # toe ledge: R2.5
        if v < 289 and u < 1066:
            return (1.5 / S, 1.5, 1.0)         # beam underside: R1.5
        return (7.0, 3.0, 0.0)                 # long underside: the concept's dark chamfer plane

    def on_cheek(self, co):
        p = to_concept(co)
        return abs(co.y) > 0.002 and nearest(p, self.cheek_segs)[0] < 0.02

    def panels(self):
        if not self.detail:
            return ()

        def beam_holes(_):
            s0, s1 = (BEAM_RUN[0].x - LATCH_U[1]) * S, (BEAM_RUN[0].x - LATCH_U[0]) * S
            return [slot_spec(s0, s1, LATCH_HALF, LATCH_DEPTH, rim=0.3, rim_mat=STOCK, radius=2.0)]

        def sling_holes(_):
            s0, s1, half, depth = SLING_SLOT
            return [slot_spec(s0, s1, half, depth, rim=0.4, rim_mat=STOCK, radius=(s1 - s0) / 2)]   # KC-1: full pill ends
        return ({"run": BEAM_RUN, "holes": beam_holes}, {"run": SLING_RUN, "holes": sling_holes})

    def recesses(self):
        if not self.detail:
            return ()
        specs = [{"loop": self.riser_slot(), "stages": [(0.0, 0.0, SHADOW), (0.0, RISER_GROOVE[2], SHADOW)], "floor": SHADOW}]
        # r08 (N4): the stock-nose bolt's left end sits flush in a dark 7 mm bore, 1.5 mm deep
        bore = circle(RISER_BUTTON[0].x, RISER_BUTTON[0].y, NOSE_BOLT_END[1] / S, ROUND_HEAD_SEGS)
        specs.append({"loop": bore, "sides": (1,), "stages": [(0.0, 0.0, SHADOW), (0.0, NOSE_BOLT_END[2], SHADOW)], "floor": SHADOW})
        for centre in (BOSS_CENTRE, FRONT_BOSS_CENTRE):
            cup = circle(centre.x, centre.y, QD_FLANGE_R / S, ROUND_HEAD_SEGS)
            specs.append({"loop": cup, "stages": [(inset / S, depth, m) for inset, depth, m in qd_cup()], "floor": SHADOW})
        u0, v0, wx, hz, r, groove, depth = STORAGE_DOOR
        outer = densify(rounded_rect(u0, v0, u0 + wx / S, v0 + hz / S, r / S, corner=4), 6.0)
        specs.append({"loop": outer, "inner": offset(outer, groove / S), "sides": (-1,), "depth": depth, "floor": SHADOW})
        lw, lh, ld = LATCH_NOTCH
        uc, v_bot = u0 + wx / S / 2, v0 + hz / S - (groove + 1.2) / S
        latch = rounded_rect(uc - lw / 2 / S, v_bot - lh / S, uc + lw / 2 / S, v_bot, 1.0 / S, corner=3)
        specs.append({"loop": latch, "sides": (-1,), "floor": SHADOW,
                      "stages": [(0.0, 0.0, STOCK), (0.3 / S, 0.3, SHADOW), (0.3 / S, ld, SHADOW)]})
        return tuple(specs)


def build_stock(collection, palette, detail):
    design = StockDesign(detail)
    lines = [(design.cheek, False)]
    if detail:
        lines += [(design.panel, True), (offset(design.panel, 1.2), True),
                  (design.boss, True), (offset(design.boss, 1.0), True),
                  (design.boss2, True), (offset(design.boss2, 1.0), True)]
    panel_floor = offset(design.panel, 1.2)
    side_mat = (lambda c: GRIP if contains(c, panel_floor) else STOCK) if detail else (lambda c: STOCK)
    stock = slab("Stock · fixed polymer with crowned cheek rest", design.outline, [], [design.params], design.field,
                 lines, collection, palette, side_mat, lambda m: STOCK, axis_flank_uv(X_AXIS),
                 panels=design.panels(), sharp_test=lambda a, b: design.on_cheek(a) and design.on_cheek(b),
                 flank_recesses=design.recesses(), fill=16.0, round_fractions=STOCK_ROUND_ROWS, combine="max")[0]
    parts = [stock]
    base = parse_path(PAD_BASE_PATH, spacing=3.0, max_straight=9.0)

    def base_edge(p):
        if p.x > PAD_SPLIT - 0.5:
            return (0.5 / S, 0.5, 0.0)         # split-line chamfer
        return (0.6 / S, 0.6, 0.0)
    parts.append(slab("Butt pad hard base", base, [], [[base_edge(p) for p in base]], lambda p: W_PAD, [], collection,
                      palette, lambda c: STOCK, lambda m: STOCK, axis_flank_uv(Z_AXIS), axis=lambda c: Z_AXIS)[0])
    pad_outline = parse_path(PAD_RUBBER_PATH, spacing=7.0, max_straight=16.0)   # r04: coarser (never seen in first person)

    def pad_edge(p):
        if p.x < PAD_SPLIT + 0.2:
            return (0.7 / S, 0.7, 0.0)         # split-line chamfer
        return (2.0 / S, 2.0, 1.0)
    pad_params = smooth_params([pad_edge(p) for p in pad_outline], passes=1)
    panels = ()
    if detail:
        def pad_holes(_):
            # r06 (STK-07): ribbed rear face, 3.5 mm ribs between 4.5 x 1.0 mm grooves at an exact 8 mm
            # pitch across 35 mm of the pad, centred on the face's straight run (r02-r05: six 2.4 mm
            # grooves at 11 mm).
            count, width, pitch, half = PAD_RIBS
            length = (PAD_RUN[1] - PAD_RUN[0]).length * S
            s0 = (length - (count - 1) * pitch - width) / 2
            # r08 (UV1): the groove floors' U runs along the ribs (across the pad), the chart turned 90 deg
            return [dict(slot_spec(s0 + pitch * k, s0 + pitch * k + width, half, 1.0, rim=0.25, mat=PAD, radius=1.0, corner=1,
                                   spacing=12.0), floor_uv_across=True) for k in range(count)]
        panels = ({"run": PAD_RUN, "holes": pad_holes},)
    pad = slab("Butt pad · rubber", pad_outline, [], [pad_params], lambda p: W_PAD, [], collection, palette,
               lambda c: PAD, lambda m: PAD, axis_flank_uv(Z_AXIS), axis=lambda c: Z_AXIS, panels=panels)[0]
    parts.append(pad)
    if detail:
        parts += build_collar(design, collection, palette)
        # Thumb lever in its underside pocket. r07 (P8, P15): a flat press face at z 4.6, parallel to the
        # pocket floor and 0.1 mm inside the pocket rim (r01-r06: ramped 6 deg, 0.2 mm recessed at the
        # rear, 1.4 mm at the front); a flush push button, so no pivot pin is shown.
        mesh = Mesh("Stock release latch")
        s0, s1 = LATCH_U[0] + 1.0, LATCH_U[1] - 1.0
        z_under = (V0 - 285.0) * S
        loop = [Vector(((U0 - q.x) * S, q.y)) for q in
                densify(rounded_rect(s0, -LATCH_HALF + 0.6, s1, LATCH_HALF - 0.6, 1.4, corner=3), 4.0)]
        face = lambda p: -LATCH_FACE_Z
        prism(mesh, loop, lambda p, d: xz(p.x, p.y, -d), -(z_under + LATCH_DEPTH + 0.5), face, CTRL,
              chamfer=(0.5, 0.3), scale=1.0)
        parts.append(mesh.finish(collection, palette))
        # r06 (STK-05): the stock-nose bolt's head (v0.3: D7 round; r06-v0.2: a hex) square to the flank, seated
        # 0.4 mm into it on a plane fitted to the flank; r08 (N4): its flush round end on the left, a 6 mm disc 0.05 mm
        # under the 19 mm flank in its bore, seated 0.1 mm into the bore floor (as the fore-end cross bolt).
        mesh = Mesh("Stock-nose cross bolt", axis=lambda c: Vector((0, 1, 0)))
        centre, across, proud = RISER_BUTTON
        cx, cz = (U0 - centre.x) * S, (V0 - centre.y) * S
        ring = [Vector((cx + 5.0 * math.cos(k * math.tau / 8), cz + 5.0 * math.sin(k * math.tau / 8))) for k in range(8)]
        plane = plane_fit(ring, [design.field(mmc(q.x, q.y)) for q in ring])
        head = circle(cx, cz, across / 2, ROUND_HEAD_SEGS)     # v0.3: a D7 round head (r06-v0.2: a 7 mm hex)
        prism(mesh, head, lambda p, d: xz(p.x, -(plane(p) + d), p.y), -0.4, proud, CTRL, chamfer=(0.4, 0.3),
              scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=False)
        r_end, _, bore = NOSE_BOLT_END
        flank = W_STOCK_FRONT
        prism(mesh, circle(cx, cz, r_end, ROUND_HEAD_SEGS), lambda p, d: xz(p.x, d, p.y), flank - bore - 0.1, flank - 0.05, CTRL,
              chamfer=(0.3, 0.2), scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=False)
        parts.append(mesh.finish(collection, palette, closed=False))
    return parts


def build_collar(design, collection, palette):
    """STK-01: end-plate collar where the stock meets the housing's rear face. r04 (A6): flush with
    the stock (its own section and edge breaks; r03 stood 1.5 mm proud), behind a 1.2 mm split
    line, with two 6 mm socket-head screws per side on planes fitted to the flank."""
    u0, u1 = COLLAR_U
    outline = [Vector(p) for p in ((u0, 222.0), (u1, 222.0), (u1, 285.0), (u0, 285.0))]
    outline = insert_on_outline(densify(outline, 5.0), [Vector((u1 - 0.9, 222.0)), Vector((u1 - 0.9, 285.0)),
                                                        Vector((u0 + 0.9, 222.0)), Vector((u0 + 0.9, 285.0))])

    def edge(p):
        if p.x < u0 + 0.3:
            return (0.6, 0.1, 0.0)             # inside the housing
        if p.x > u1 - 0.3:
            return SPLIT_CHAMFER
        return design.edge_param(Vector((STOCK_U0 + 1.0, p.y)))
    xc = (U0 - 0.5 * (u0 + u1)) * S
    # v0.3: both flanks take the screw heads in pockets of their outline (screw_ring), so no flank face lies under them
    holes = [{"loop": [Vector((U0 - q.x / S, V0 - q.y / S)) for q in screw_ring(Vector((xc, z)), COLLAR_SCREW_R)],
              "stages": [(0.0, 0.0, STOCK), (0.0, HEAD_POCKET, STOCK)], "floor": STOCK} for z in COLLAR_SCREW_Z]
    collar = slab("Stock end-plate collar", outline, [], [[edge(p) for p in outline]], design.field, [(design.cheek, False)],
                  collection, palette, lambda c: STOCK, lambda m: STOCK, axis_flank_uv(X_AXIS),
                  sharp_test=lambda a, b: design.on_cheek(a) and design.on_cheek(b), round_fractions=STOCK_ROUND_ROWS,
                  combine="max", flank_recesses=holes)[0]
    mesh = Mesh("Stock collar screws", axis=lambda c: Vector((0, 1, 0)))
    for z in COLLAR_SCREW_Z:
        ring = [Vector((xc + 4.0 * math.cos(k * math.tau / 8), z + 4.0 * math.sin(k * math.tau / 8))) for k in range(8)]
        plane = plane_fit(ring, [design.field(mmc(q.x, q.y)) for q in ring])
        for side in (1, -1):
            socket_screw(mesh, Vector((xc, z)), COLLAR_SCREW_R, 0.8, 0.4,
                         lambda p, d, side=side, plane=plane: xz(p.x, side * (plane(p) + d), p.y))
    return [collar, mesh.finish(collection, palette, closed=False)]


# ------------------------------------------------------------------ controls

# r07 (P2, P12, clean industrial design): the fire selector turns on a hub axis parallel to Y through
# (-46.0, -23.0) mm. The plate is symmetric about its level centre line z -23.0: top and bottom faces
# at +/-8.2 deg (through the review's (-51.5, -16.5) / (-51.5, -29.5) face corners), 45-degree rear
# facets to the safe-pointer apex (face apex x -74.4), +/-20-degree front facets tangent to an R6 nose
# concentric with the hub (silhouette; the flat face R5.5 inside the 0.5 mm chamfer). The raised pad
# is a uniform 2.0 mm inset of the face, its front edge square to the centre line 1.5 mm behind the
# hub. A 13 mm hub ring 0.5 mm proud of the frame is concentric with the hub (r01-r06: the concept's
# outline, bisector 2.3 deg, the pad not an offset of the plate).
SELECTOR_HUB = Vector((-46.0, -23.0))
SELECTOR_EDGE, SELECTOR_FACET, SELECTOR_NOSE_R, SELECTOR_CHAMFER = 8.2, 20.0, 6.0, 0.5
SELECTOR_FACE_CORNER, SELECTOR_FACE_APEX, SELECTOR_PAD_INSET, SELECTOR_PAD_FRONT = (-51.5, -16.5), -74.4, 2.0, -47.5
HUB_RING_R, HUB_RING_PROUD = 8.0, 0.5      # r08 (A, H3): Ø16, a 2 mm land beyond the R6 nose (r07 Ø13)


def hub_ring_region(plate_mm):
    """r08 (H3): the part of the Ø16 hub ring outside the lever: the R8 arc between the two points where it meets
    the lever's silhouette, closed along the silhouette 0.05 mm inside the lever's walls (the covered part of the
    ring is not built). Returns (arc points, closing points) in concept units, arc first."""
    hub, r = SELECTOR_HUB, HUB_RING_R
    loop = [Vector(q) for q in plate_mm]
    inner = [Vector(q) for q in offset([mmc(q.x, q.y) for q in loop], 0.05 / S)]
    inner = [Vector(((U0 - q.x) * S, (V0 - q.y) * S)) for q in inner]
    hits = []
    n = len(inner)
    for i in range(n):
        a, b = inner[i], inner[(i + 1) % n]
        da, db = (a - hub).length - r, (b - hub).length - r
        if (da < 0) != (db < 0):
            t = da / (da - db)
            hits.append((i, a.lerp(b, t)))
    (i_top, p_top), (i_bot, p_bot) = sorted(hits, key=lambda h: -h[1].y)[:2]
    ang = lambda q: math.atan2(q.y - hub.y, q.x - hub.x)
    a0, a1 = ang(p_top), ang(p_bot)               # top crossing (behind the hub, upper) to the bottom one, through 0 deg
    if a1 > a0:
        a1 -= math.tau
    k = max(8, math.ceil((a0 - a1) / math.radians(7.5)))
    arc = [hub + Vector((math.cos(a0 + (a1 - a0) * j / k), math.sin(a0 + (a1 - a0) * j / k))) * r for j in range(k + 1)]
    # back along the silhouette (inside the circle) from the bottom crossing to the top one
    close = []
    step = 1 if (inner[(i_bot + 1) % n] - hub).length < r else -1
    j = (i_bot + 1) % n if step == 1 else i_bot
    while (inner[j] - hub).length < r:
        close.append(inner[j])
        j = (j + step) % n
    to_c = lambda q: Vector((U0 - q.x / S, V0 - q.y / S))
    return [to_c(q) for q in arc], [to_c(q) for q in close]


def hub_ring_part(mesh, region, base, top, to3d):
    """The visible hub ring: its top face and its outer wall (0.15 mm chamfer); the edge along the lever stays
    open 0.05 mm inside the lever's walls."""
    arc, close = region
    loop = arc + close
    pts, tris = cdt(loop)
    cap_uv = lambda p: ((U0 - p.x) * S, (V0 - p.y) * S)
    for t in tris:
        mesh.face([to3d(pts[i], top(pts[i])) for i in t], CTRL, [cap_uv(pts[i]) for i in t])
    s = arc_lengths(arc, S, closed=False)
    for k in range(len(arc) - 1):
        a, b = arc[k], arc[k + 1]
        mesh.face([to3d(a, base(a)), to3d(b, base(b)), to3d(b, top(b)), to3d(a, top(a))], CTRL,
                  [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], 1.0), (s[k], 1.0)])


def _line_meet(n1, c1, n2, c2):
    det = n1.x * n2.y - n1.y * n2.x
    return Vector(((c1 * n2.y - n1.y * c2) / det, (n1.x * c2 - c1 * n2.x) / det))


def selector_outlines():
    """Plate silhouette and raised pad as (x, z) mm loops, in the r01-r06 path order (from the front
    of the top edge rearward)."""
    hub = SELECTOR_HUB
    e, f = math.radians(SELECTOR_EDGE), math.radians(SELECTOR_FACET)
    n_top = Vector((-math.sin(e), math.cos(e)))
    n_rear = Vector((-math.sqrt(0.5), math.sqrt(0.5)))
    n_front = Vector((math.sin(f), math.cos(f)))
    corner = Vector(SELECTOR_FACE_CORNER)
    apex = Vector((SELECTOR_FACE_APEX, hub.y))
    face_c = {"top": n_top.dot(corner), "rear": n_rear.dot(apex), "front": n_front.dot(hub) + SELECTOR_NOSE_R - SELECTOR_CHAMFER}

    def loop(grow, clip_x=None):
        c = {k: v + grow for k, v in face_c.items()}
        mirror = lambda q: Vector((q.x, 2.0 * hub.y - q.y))
        top_rear = _line_meet(n_top, c["top"], n_rear, c["rear"])
        top_front = _line_meet(n_top, c["top"], n_front, c["front"])
        tip = Vector(((c["rear"] - n_rear.y * hub.y) / n_rear.x, hub.y))
        if clip_x is None:
            r = c["front"] - n_front.dot(hub)
            arc = [hub + Vector((math.cos(a), math.sin(a))) * r
                   for a in (math.radians(90.0 - SELECTOR_FACET - 10.0 * k) for k in range(15))]
            upper = [top_front, top_rear]
            return [arc[0]] + upper + [tip] + [mirror(q) for q in upper[::-1]] + arc[::-1][:-1]
        front_top = Vector((clip_x, (c["front"] - n_front.x * clip_x) / n_front.y))
        upper = [front_top, top_front, top_rear]
        return upper + [tip] + [mirror(q) for q in upper[::-1]]
    plate = loop(SELECTOR_CHAMFER)
    pad = loop(-SELECTOR_PAD_INSET, clip_x=SELECTOR_PAD_FRONT)
    return plate, pad


# r07 (P5): trigger pin T, hammer pin H ahead of it, level. v0.2 (KC-1): T is the KT-1 pivot (F + (-3, 16)) and H stays
# 22 mm ahead on its row (r07-r15: v 338, T at x +0.7); heads 3.6 round, 0.3 proud with a 0.3 break (r07-r15: 4.5, 0.45).
PINS = ((U0 - TRIGGER_PIVOT_MM[0] / S, V0 - TRIGGER_PIVOT_MM[1] / S), (U0 - 22.0 / S, V0 - TRIGGER_PIVOT_MM[1] / S))
PIN_R, PIN_PROUD, PIN_BREAK = kf.PIN_HEAD[0] / 2, kf.PIN_HEAD[1], kf.PIN_HEAD[2]
# v0.2 (KC-1, KMR-1): a true-circle 10.0 button standing 1.5 over a 14.0 seat recessed 0.6 into the flank (0.9 over the
# flank), a 0.4 face break, in a round fence (13.0 inner, 2.0 wall, 1.2 proud of the flank); r01-r15: an 11 mm button
# 2.6 proud on a seat 0.6 over the flank, in a hexagonal fence
MAG_RELEASE = (719.0, 344.0, kf.MAG_RELEASE_DIAMETER / 2)   # right side, concept centre (u, v) and radius (mm)
SELECTOR_PROUD, SELECTOR_STEP, BOLT_PROUD, MAG_RELEASE_PROUD = 4.5, 1.0, 2.7, kf.MAG_RELEASE_PROUD
MAG_FLANK_Y = W_FRONT                         # the flank's half-width round the release (mm)
# LOW-01: front pivot pin and rear takedown pin: domed 8.5 mm heads 0.6 mm proud on the left, flush 6.3 mm ends
# with a 1 mm detent groove on the right. r07 (P4): the front pin at x 165; r08 (B): both on z -12.0 (rear r01-r07 -14).
TAKEDOWN_PINS = ((U0 - 165.0 / S, V0 + 12.0 / S), (U0 + 100.0 / S, V0 + 12.0 / S))
TAKEDOWN_END_R = 3.15                         # the flush right end's radius (mm)


def pin_ring(u, v):
    """A trigger or hammer pin head's outline (concept units); the frame's flanks leave it open (v0.3)."""
    return circle(u, v, PIN_R / S, ROUND_HEAD_SEGS)


def takedown_end_ring(u, v):
    """The takedown pins' flush right end's outline, the points pin_head's lathe puts there (concept units)."""
    angles = [-math.pi / 2 + k * math.tau / ROUND_HEAD_SEGS for k in range(ROUND_HEAD_SEGS)]
    return [Vector((u + TAKEDOWN_END_R * math.cos(a) / S, v - TAKEDOWN_END_R * math.sin(a) / S)) for a in angles]
# LOW-05: raised hexagonal fence (2 mm wide, 1.2 mm proud) round the right magazine release.
FENCE_INNER, FENCE_WIDTH, FENCE_PROUD = kf.MAG_RELEASE_FENCE[0] / 2, kf.MAG_RELEASE_FENCE[1], kf.MAG_RELEASE_FENCE[2]
# r09 (1): the fence turned 90 deg, flats parallel to the parting line like the bolt-release hex (r01-r08: vertex up,
# phase 30 deg), on a flat hexagonal land MAG_LAND_OFFSET outside it, cut into the yawed flank at MAG_LAND_Y (half-width,
# mm) so the fence's outer wall is one height all round (r08: it grew out of the flank, 2.7 mm at the rear, 1.8 at the
# front). The land is the flank's lowest level under it: the turned fence's rear vertex reaches back to where the
# flank is 17.03 mm, so the brief's 17.1 would stand 0.07 mm proud there; at 17.0 it is a pocket all round.
# v0.3: the land 16.5, a pocket at least 0.5 deep all round (r09-v0.2: 17.0, 0.03 deep at its rear edge)
MAG_FENCE_PHASE, MAG_LAND_Y, MAG_LAND_OFFSET = 0.0, 16.5, 0.8


def mag_release_loops():
    """The right magazine release's loops (concept units): button circle, the fence's inner and outer circles and the
    land round them (v0.2, KMR-1: true circles, one point structure; r09-r15: hexagons)."""
    u, v, r = MAG_RELEASE
    ring = circle(u, v, r / S, 32)
    inner, outer = circle(u, v, FENCE_INNER / S, 32), circle(u, v, (FENCE_INNER + FENCE_WIDTH) / S, 32)
    land = circle(u, v, (FENCE_INNER + FENCE_WIDTH + MAG_LAND_OFFSET) / S, 32)
    return ring, inner, outer, land
# r07 (P6): the release and its fence stand square to the catch cross-shaft (parallel to Y, r01-r06: a plane
# fitted to the ramp, 2.6 deg yaw); r08 (B): without r07's 22 mm round spot face, the seat a flat face inside the fence.
SPOT_FACE_Y = MAG_FLANK_Y - kf.MAG_RELEASE_LAND[1]   # v0.2 (KMR-1): the seat 0.6 into the flank (r08-r15: 18.6)
CHARGE_AXIS = (452.0, 225.5)                 # knob axis on the right flank, at the front of its slot
# r05 (R6): the stem starts 0.3 mm inside the slot floor (r04: 0.05 mm off it); r13: its end capped there (hidden), so the
# charger is closed shells at every pose.
# r07 (P3, P14): the knob's axis is the slot normal (-Y, 0 deg yaw) for stem and grip together, so the
# rings and end face are square to it (r01-r06: canted 10 deg, 6.5 / 9.9 deg yaw). The stem is
# 10.0 x 7.6 mm (z 42.1-49.7), 0.4 mm clear of the 8.4 mm slot (r01-r06: 10 x 10, wider than the slot).
CHARGE_STATIONS = ((-3.3, 5.0, 3.8), (6.0, 5.0, 3.8))       # the stem: (t out from the flank, x and z semi-axes) mm
# r13 (user request: "the bolt should be a circle, not an oval"; r01-r12: RUP-02's 16 x 12 mm oval cap, three ring
# grooves). Non-reciprocating side-charger knobs (HK416 / MR556 side-charger kits, SCAR, MCX) and MRAD-style bolt knobs
# are round, about 14-19 mm across and 15-22 mm long, on a short neck. Here: D16 (the oval's long axis, so the knob's
# fore-and-aft size and its 20 mm reach from the flank are r12's) x 11.6 mm, on a D12 x 2.0 mm collar off the stem (0.3 mm
# chamfer at its rim), a 0.4 mm chamfer into the shoulder and a crisp 0.8 x 45 deg chamfer round the flat end face. Six
# scalloped flutes on the family pitch (the Widowmaker's knob: 60 deg, 44 deg flute to 16 deg land), straight along the
# axis (the Widowmaker's 22 deg slant belongs to a lifted bolt knob), centred on the fore-and-aft datum so lands sit on the
# vertical datum (top and bottom); each a 6.01 mm cutter arc 0.8 mm below the 44-deg chord (1.38 mm under the OD at its
# centre), broken into the lands by a 0.55 mm radius held as one 0.5 mm facet with split normals on both its edges (a
# crisp 0.5 mm edge break), over a band 0.8 mm in from the shoulder and end chamfers; each flute ends in a 45-deg ramp
# swept from its section along the flute's centre direction (planar quads), its top edge a curve on the D16 cylinder and
# split there and at its foot (crisp end edges; a rolled ball end tore its highlight, a ramp square to the axis twisted). Every section segment and row spacing stays 0.4 mm or more,
# the collar and the flat faces have their own even sampling (no slivers); the axis is r12's.
CHARGE_KNOB = (8.0, 6.0, 8.0, 20.0, 0.4, 0.8, 0.3)    # radius, collar radius, shoulder t, end t, shoulder / end / collar chamfer
CHARGE_FLUTES = (6, 22.0, 0.8, 0.55, (9.2, 18.4))     # count, edge half-angle (deg), sagitta under the chord, break, band (t)
CHARGE_COLLAR_SEGS = 48


def charge_path():
    """The knob's travel back along the slot to its notch and its drop into it (mm): r12 69.8 and 8.95."""
    cu, cv = CHARGE_AXIS
    knob_x, knob_z = (U0 - cu) * S, (V0 - cv) * S
    notch_x = (U0 - (CHARGE_SLOT[2] - CHARGE_NOTCH_W / 2)) * S
    notch_floor = (V0 - (CHARGE_SLOT[3] + CHARGE_NOTCH)) * S
    stem_bottom = knob_z - CHARGE_STATIONS[0][2]
    return knob_x - notch_x, stem_bottom - (notch_floor + 0.8)          # 0.8 above the notch's floor


def charge_strip_rear():
    """x (mm) of the charger strip's rear end at rest."""
    return (U0 - (CHARGE_SLOT[2] - CHARGE_NOTCH_W - 3.0)) * S


def charge_knob_section():
    """r13: the fluted knob's section seen along its axis, one closed loop of (angle rad, radius mm, depth weight) from the
    bottom land's centre (-90 deg) round through +X (front). Lands at R, scallops between them; depth weight 1 on the
    scallop and its break (scaled by the run-out), 0 on the lands."""
    R = CHARGE_KNOB[0]
    count, half_deg, sag, rho, _ = CHARGE_FLUTES
    half = math.radians(half_deg)
    b = R * math.sin(half)
    rc = (b * b + sag * sag) / (2.0 * sag)
    cx = R * math.cos(half) - sag + rc                        # cutter centre on the flute's centre line
    fx = ((R - rho) ** 2 - (rc + rho) ** 2 + cx * cx) / (2.0 * cx)
    fy = math.sqrt((R - rho) ** 2 - fx * fx)                  # the break's centre
    t_land = math.atan2(fy, fx)                               # where the break meets the land
    tcx, tcy = cx + (fx - cx) * rc / (rc + rho), fy * rc / (rc + rho)    # where it meets the scallop
    a_c = math.atan2(tcy, tcx - cx)                           # the scallop's angle there about the cutter centre
    m = 4                                                     # scallop facets per half (7 deg of the cutter each)
    th0, th1 = math.tau - a_c, a_c                            # the scallop's ends about the cutter centre
    one = [(-t_land, R), (-math.atan2(tcy, tcx), math.hypot(tcx, tcy))]
    for k in range(1, 2 * m):
        th = th0 + (th1 - th0) * k / (2 * m)
        qx, qy = cx + rc * math.cos(th), rc * math.sin(th)
        one.append((math.atan2(qy, qx), math.hypot(qx, qy)))
    one += [(math.atan2(tcy, tcx), math.hypot(tcx, tcy)), (t_land, R)]
    pitch = math.tau / count
    loop = []
    for f in range(count):
        centre = -math.pi / 2 + pitch / 2 + f * pitch        # flute centres at -60, 0, 60 ... deg; lands at -90, -30 ...
        loop.append((centre - pitch / 2, R, 0.0))             # the land's centre
        for k, (a, r) in enumerate(one):
            w = 0.0 if k in (0, len(one) - 1) else 1.0
            loop.append((centre + a, r, w))
    return loop


def surface_plane(design, loop, ring=-3.0):
    pts = offset(loop, ring)
    return plane_fit(pts, [design.frame_width(q) for q in pts])


def bordered_control(mesh, outer, face, base, top, to3d, step, chamfer=0.5, mat=CTRL):
    """Control lever with a flat face standing 'step' above a border ring: walls from the
    embedded base to the border, a chamfer onto the border, a step wall and the face."""
    rim = offset(outer, chamfer / S)
    border = lambda p: top(p) - step
    s = arc_lengths(outer, S)
    n = len(outer)
    cap_uv = lambda p: ((U0 - p.x) * S, (V0 - p.y) * S)
    for k in range(n):
        j = (k + 1) % n
        mesh.face([to3d(outer[k], base(outer[k])), to3d(outer[j], base(outer[j])),
                   to3d(outer[j], border(outer[j]) - chamfer), to3d(outer[k], border(outer[k]) - chamfer)], mat,
                  [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], 4.0), (s[k], 4.0)])
        mesh.face([to3d(outer[k], border(outer[k]) - chamfer), to3d(outer[j], border(outer[j]) - chamfer),
                   to3d(rim[j], border(rim[j])), to3d(rim[k], border(rim[k]))], mat,
                  [cap_uv(outer[k]), cap_uv(outer[j]), cap_uv(rim[j]), cap_uv(rim[k])])
    pts, tris = cdt(rim, [face])
    for t in tris:
        mesh.face([to3d(pts[i], border(pts[i])) for i in t], mat, [cap_uv(pts[i]) for i in t])
    sf = arc_lengths(face, S)
    m = len(face)
    for k in range(m):
        j = (k + 1) % m
        mesh.face([to3d(face[k], border(face[k])), to3d(face[j], border(face[j])),
                   to3d(face[j], top(face[j])), to3d(face[k], top(face[k]))], mat,
                  [(sf[k], 0.0), (sf[k + 1], 0.0), (sf[k + 1], step), (sf[k], step)])
    pts, tris = cdt(face)
    for t in tris:
        mesh.face([to3d(pts[i], top(pts[i])) for i in t], mat, [cap_uv(pts[i]) for i in t])


def ring_prism(mesh, outer, inner, base, top, to3d, mat, chamfer=0.3, base_cap=True):
    """Closed raised ring between two loops with matching counts (concept units)."""
    o_rim, i_rim = offset(outer, chamfer / S), offset(inner, -chamfer / S)
    cap_uv = lambda p: ((U0 - p.x) * S, (V0 - p.y) * S)
    for loop, rim, flip in ((outer, o_rim, False), (inner, i_rim, True)):
        s = arc_lengths(loop, S)
        n = len(loop)
        for k in range(n):
            j = (k + 1) % n
            faces = [([to3d(loop[k], base(loop[k])), to3d(loop[j], base(loop[j])), to3d(loop[j], top(loop[j]) - chamfer),
                       to3d(loop[k], top(loop[k]) - chamfer)], [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], 2.0), (s[k], 2.0)]),
                     ([to3d(loop[k], top(loop[k]) - chamfer), to3d(loop[j], top(loop[j]) - chamfer),
                       to3d(rim[j], top(rim[j])), to3d(rim[k], top(rim[k]))],
                      [cap_uv(loop[k]), cap_uv(loop[j]), cap_uv(rim[j]), cap_uv(rim[k])])]
            for quad, uvs in faces:
                mesh.face(quad[::-1] if flip else quad, mat, uvs[::-1] if flip else uvs)
    for loop_a, loop_b, height in ([(outer, inner, base)] if base_cap else []) + [(o_rim, i_rim, top)]:
        pts, tris = cdt(loop_a, [loop_b])
        for t in tris:
            mesh.face([to3d(pts[i], height(pts[i])) for i in t], mat, [cap_uv(pts[i]) for i in t])


def pin_head(mesh, design, centre, side, prof, segs, skip=()):
    """Lathe-turned pin end on the frame flank: prof = [(radius mm, height above the fitted
    frame plane mm, material)]; skip lists profile segments left out."""
    cu, cv = centre
    ring = circle(cu, cv, prof[0][0] / S + 1.0, 12)
    plane = surface_plane(design, ring, 0.0)

    def to3d(r, a, d):
        q = Vector((cu + r * math.cos(a) / S, cv - r * math.sin(a) / S))
        return world(q.x, q.y, side * (plane(q) + d))
    lathe(mesh, prof, to3d, segs, max(r for r, _, _ in prof), skip=skip)


def build_controls(design, collection, palette):
    parts = []
    plate_mm, pad_mm = selector_outlines()
    selector = densify([mmc(q.x, q.y) for q in plate_mm], 4.0)
    face = densify([mmc(q.x, q.y) for q in pad_mm], 4.0)
    bolt = parse_path(BOLT_RELEASE_PATH, spacing=2.5, max_straight=4.0)
    sel_plane = surface_plane(design, selector)
    hub = mmc(*SELECTOR_HUB)
    hub_ring = hub_ring_region(plate_mm)
    for side, label in ((1, "left"), (-1, "right")):
        mesh = Mesh(f"Fire selector · {label}")
        bordered_control(mesh, selector, face, lambda p: design.frame_width(p) - 0.4,
                         lambda p: sel_plane(p) + SELECTOR_PROUD, side_map(side), SELECTOR_STEP)
        parts.append(mesh.finish(collection, palette, closed=False))
        mesh = Mesh(f"Selector hub ring · {label}")
        hub_ring_part(mesh, hub_ring, lambda p: design.frame_width(p) - 0.4, lambda p: sel_plane(p) + HUB_RING_PROUD,
                      side_map(side))
        parts.append(mesh.finish(collection, palette, closed=False))
        mesh = Mesh(f"Bolt release · {label}")
        # r08: its face on the frame's 16 mm flat (r07: a plane fitted to the flank round it; the same plane there).
        prism(mesh, bolt, side_map(side), lambda p: design.frame_width(p) - 0.4,
              lambda p: W_REAR + BOLT_PROUD, CTRL, chamfer=(0.8 / S, 0.6), base_cap=False)
        parts.append(mesh.finish(collection, palette, closed=False))
        mesh = Mesh(f"Trigger and hammer pin heads · {label}")
        # r07 (P5): both heads on one plane, the frame's 16 mm flat (r01-r06: a plane fitted per head).
        for u, v in PINS:
            ring = pin_ring(u, v)
            prism(mesh, ring, side_map(side), lambda p: design.frame_width(p) - 0.4,
                  lambda p: W_REAR + PIN_PROUD, CTRL, chamfer=(PIN_BREAK / S, PIN_BREAK), base_cap=False)
        parts.append(mesh.finish(collection, palette, closed=False))
        mesh = Mesh(f"Pivot and takedown pins · {label}")
        for centre in TAKEDOWN_PINS:
            # r04 (T3): the heads start inside the frame (r05: 0.4 mm), open (r03: 0.5 mm shanks with
            # end discs); the detent groove takes the pin's own finish (one primitive per object).
            if side > 0:
                prof = [(4.25, -0.4, CTRL), (4.25, 0.12, CTRL), (3.6, 0.42, CTRL), (2.2, 0.6, CTRL), (0.0, 0.64, CTRL)]
                pin_head(mesh, design, centre, side, prof[::-1], ROUND_HEAD_SEGS)
            else:
                # r04-r07 profile with its detent groove; v0.3: the flank is open under the end (takedown_end_ring),
                # so the groove floor (r 1.5-2.5 at -0.2) is built again (r08-v0.2 left it out under the flank)
                r_end = TAKEDOWN_END_R
                prof = [(r_end, -0.4, CTRL), (r_end, 0.1, CTRL), (2.85, 0.2, CTRL), (2.5, 0.2, CTRL),
                        (2.5, -0.2, CTRL), (1.5, -0.2, CTRL), (1.5, 0.2, CTRL), (0.0, 0.2, CTRL)]
                pin_head(mesh, design, centre, side, prof[::-1], ROUND_HEAD_SEGS)
        parts.append(mesh.finish(collection, palette, closed=False))
    # r07 (P6), r08 (B): one welded part, square to the catch shaft (0 deg yaw): the round fence (v0.2; r07-v0.1 hexagonal) rises from the
    # frame (seated 0.4 mm into it) to a flat top at y -19.8; inside it a flat seat at y -18.6 carries the button
    # (r07: a 22 mm round spot face under the fence; r05-r06: on a plane fitted to the ramp).
    mesh = Mesh("Magazine release · right")
    u, v, r = MAG_RELEASE
    ring, inner, outer, _ = mag_release_loops()
    to_right = side_map(-1)
    pts, tris = cdt(inner, [ring])
    for t in tris:
        mesh.face([to_right(pts[i], SPOT_FACE_Y) for i in t], POLY, [(-pts[i].x * S, -pts[i].y * S) for i in t])
    centre = Vector((u, v))
    # r09 (1): the outer wall starts 0.4 mm under the land (r08: 0.4 mm under the yawed flank)
    seat = lambda p: SPOT_FACE_Y if (p - centre).length < (FENCE_INNER + 0.5 * FENCE_WIDTH) / S else MAG_LAND_Y - 0.4
    ring_prism(mesh, outer, inner, seat, lambda p: MAG_FLANK_Y + FENCE_PROUD, to_right, POLY, base_cap=False)
    brk = kf.MAG_RELEASE_FACE_CHAMFER
    prism(mesh, ring, to_right, SPOT_FACE_Y, SPOT_FACE_Y + MAG_RELEASE_PROUD, CTRL, chamfer=(brk / S, brk),
          base_cap=False)
    parts.append(mesh.finish(collection, palette, closed=False))
    parts += build_charging_handle(collection, palette)
    return parts


def build_charging_handle(collection, palette):
    """RUP-02: knob on a stem at the front of the right slot and a raised carrier strip along the slot floor; r13: the
    knob round (CHARGE_KNOB), every shell closed."""
    # r11 (C5): Klali's 'charger', the knob with the carrier strip it rides on (non-reciprocating: it runs back along the
    # slot to the hold-open notch and down into it; the strip runs on into its channel behind the slot's rear end).
    mesh = Mesh("charger", axis=lambda c: Vector((0, 1, 0)))
    cu, cv = CHARGE_AXIS
    xc, zc = (U0 - cu) * S, (V0 - cv) * S
    # the stem (r07, unchanged): 16 segments on its 10.0 x 7.6 mm oval, its hidden end capped (r13)
    segs = 16
    (t0, ax0, az0), (t1, ax1, az1) = CHARGE_STATIONS
    oval = lambda t, ax, az: [xz(xc + ax * math.cos(k * math.tau / segs), -(W_UPPER + t), zc + az * math.sin(k * math.tau / segs))
                              for k in range(segs)]
    ra, rb = oval(t0, ax0, az0), oval(t1, ax1, az1)
    r_ref = 6.5
    for k in range(segs):
        j = (k + 1) % segs
        mesh.face([ra[k], ra[j], rb[j], rb[k]], CTRL,
                  [(0.0, -r_ref * k * math.tau / segs), (0.0, -r_ref * (k + 1) * math.tau / segs),
                   (t1 - t0, -r_ref * (k + 1) * math.tau / segs), (t1 - t0, -r_ref * k * math.tau / segs)])
    flat = [Vector((p.x, p.z)) for p in ra]
    pts, tris = cdt(flat)
    for t in tris:
        mesh.face([xz(pts[i].x * 1000, ra[0].y * 1000, pts[i].y * 1000) for i in t[::-1]], CTRL,
                  [(pts[i].x * 1000, pts[i].y * 1000) for i in t[::-1]])
    # r13: the round knob (CHARGE_KNOB, CHARGE_FLUTES): rings share one angular sampling (the fluted section's)
    R, rcol, t_sh, t_end, ch_sh, ch_end, ch_col = CHARGE_KNOB
    sec = charge_knob_section()
    n = len(sec)
    band0, band1 = CHARGE_FLUTES[4]

    def ring(t, radius=None, depth=0.0):
        """Points at station t: a plain circle (radius) or the fluted section at a depth fraction."""
        out = []
        for a, r, w in sec:
            rr = radius if radius is not None else (R if w == 0.0 else R - (R - r) * depth)
            out.append(xz(xc + rr * math.cos(a), -(W_UPPER + t), zc + rr * math.sin(a)))
        return out
    planar = lambda q: (q.x * 1000, q.z * 1000)
    ang = [a - sec[0][0] for a, _, _ in sec] + [math.tau]

    def band(ra_, rb_, ua, ub, mat=CTRL, chart="cyl"):
        for k in range(n):
            j = (k + 1) % n
            quad = [ra_[k], ra_[j], rb_[j], rb_[k]]
            if chart == "planar":
                uvs = [planar(q) for q in quad]
            else:
                uvs = [(ua, -R * ang[k]), (ua, -R * ang[k + 1]), (ub, -R * ang[k + 1]), (ub, -R * ang[k])]
            mesh.face(quad, mat, uvs)
    def flat_face(outer_ring, hole_ring, t, steiner_r):
        """A flat face square to the axis at t: CDT (in metres, so its boundary keeps the rings' exact vertices) of a
        ring and a hole ring, with Steiner rings at steiner_r (mm, about 1.4 mm apart round each) so no triangle fans
        across it. UVs: the planar chart (x, z mm)."""
        outer = [Vector((q.x, q.z)) for q in outer_ring]
        holes = [[Vector((q.x, q.z)) for q in hole_ring]] if hole_ring else []
        steiner = [Vector((xc * MM, zc * MM))] if not hole_ring else []
        for i, rs in enumerate(steiner_r):
            m = max(6, round(math.tau * rs / 1.4))
            steiner += [Vector(((xc + rs * math.cos(math.tau * (k + 0.5 * (i % 2)) / m)) * MM,
                                (zc + rs * math.sin(math.tau * (k + 0.5 * (i % 2)) / m)) * MM)) for k in range(m)]
        pts, tris = cdt(outer, holes, (), steiner)
        y = outer_ring[0].y
        for tri in tris:
            mesh.face([Vector((pts[i].x, y, pts[i].y)) for i in tri], CTRL,
                      [(pts[i].x * 1000, pts[i].y * 1000) for i in tri])
    # the collar (its own even 48-segment sampling): back face round the stem, 0.3 mm chamfer, D12 x 1.7 mm
    cseg = CHARGE_COLLAR_SEGS
    cring = lambda t, r: [xz(xc + r * math.cos(-math.pi / 2 + k * math.tau / cseg), -(W_UPPER + t),
                             zc + r * math.sin(-math.pi / 2 + k * math.tau / cseg)) for k in range(cseg)]
    col_in, col_a, col_b = cring(t1, rcol - ch_col), cring(t1 + ch_col, rcol), cring(t_sh, rcol)
    flat_face(col_in, rb, t1, ())
    for k in range(cseg):
        j = (k + 1) % cseg
        mesh.face([col_in[k], col_in[j], col_a[j], col_a[k]], CTRL, [planar(q) for q in (col_in[k], col_in[j], col_a[j], col_a[k])])
        mesh.face([col_a[k], col_a[j], col_b[j], col_b[k]], CTRL,
                  [(t1 + ch_col, -rcol * math.tau * k / cseg), (t1 + ch_col, -rcol * math.tau * (k + 1) / cseg),
                   (t_sh, -rcol * math.tau * (k + 1) / cseg), (t_sh, -rcol * math.tau * k / cseg)])
    sh_in, sh_out = ring(t_sh, R - ch_sh), ring(t_sh + ch_sh, R)
    flat_face(sh_in, col_b, t_sh, (0.5 * (rcol + R - ch_sh),))   # the shoulder's flat annulus
    band(sh_in, sh_out, 0.0, 0.0, chart="planar")             # its 0.4 mm chamfer
    # the fluted band. Each flute ends in a 45-deg ramp swept from its full-depth section outward along the flute's centre
    # direction (every ramp quad a parallelogram, so planar): its top edge is where that sweep meets the D16 cylinder,
    # level with the band's end at the flute's centre and curving to the full-depth row at its edges
    per = len(sec) // CHARGE_FLUTES[0]
    pitch = math.tau / CHARGE_FLUTES[0]
    depth_c = R - min(r for _, r, _ in sec)

    def ramp_top(t_full, sign):
        """The ramp's top edge (one point per section column) for the full-depth row at t_full; sign +1: the ramp runs
        toward smaller t (the shoulder end), -1: toward larger t (the end face)."""
        out = []
        for idx, (a_, r_, w_) in enumerate(sec):
            c = -math.pi / 2 + pitch / 2 + (idx // per) * pitch
            px, pz = r_ * math.cos(a_), r_ * math.sin(a_)
            lam = 0.0
            if w_ > 0.0 and idx % per not in (2, per - 2):     # the scallop (the break's own columns stay on its foot)
                ux, uz = math.cos(c), math.sin(c)
                pu = px * ux + pz * uz
                lam = -pu + math.sqrt(max(0.0, pu * pu - (px * px + pz * pz) + R * R))
                px, pz = px + lam * ux, pz + lam * uz
            out.append((xz(xc + px, -(W_UPPER + t_full - sign * lam), zc + pz), t_full - sign * lam))
        return out
    t_full0, t_full1 = band0 + depth_c, band1 - depth_c
    mid = 0.5 * (t_full0 + t_full1)
    top0, top1 = ramp_top(t_full0, 1.0), ramp_top(t_full1, -1.0)
    plain0, plain1 = ring(t_sh + ch_sh, R), ring(t_end - ch_end, R)
    full0, fullm, full1 = ring(t_full0, None, 1.0), ring(mid, None, 1.0), ring(t_full1, None, 1.0)
    seq = [(plain0, [t_sh + ch_sh] * n), ([q for q, _ in top0], [t for _, t in top0]), (full0, [t_full0] * n),
           (fullm, [mid] * n), (full1, [t_full1] * n), ([q for q, _ in top1], [t for _, t in top1]),
           (plain1, [t_end - ch_end] * n)]
    for (A, ta), (B, tb) in zip(seq, seq[1:]):
        for k in range(n):
            j = (k + 1) % n
            mesh.face([A[k], A[j], B[j], B[k]], CTRL,
                      [(ta[k], -R * ang[k]), (ta[j], -R * ang[k + 1]), (tb[j], -R * ang[k + 1]), (tb[k], -R * ang[k])])
    # crisp edges: each ramp's top and foot across its flute, and the break facet's two edges along the full depth
    for f in range(CHARGE_FLUTES[0]):
        base = f * per
        for ring_ in (seq[1][0], seq[2][0], seq[4][0], seq[5][0]):
            for k in range(base + 1, base + per - 1):
                mesh.mark_sharp(ring_[k], ring_[(k + 1) % n])
        for k in (base + 1, base + 2, base + per - 2, base + per - 1):
            for A, B in ((seq[2][0], seq[3][0]), (seq[3][0], seq[4][0])):
                mesh.mark_sharp(A[k], B[k])
    rings = [plain1]
    tip = ring(t_end, R - ch_end)
    band(rings[-1], tip, 0.0, 0.0, chart="planar")            # the end chamfer
    flat_face(tip, None, t_end, (1.4, 2.8, 4.2, 5.6))          # the end face
    # The carrier strip runs from just behind the stem (r04: no longer through it) along the slot.
    u0, v0, u1, v1, _ = CHARGE_SLOT
    strip = [Vector(((U0 - q.x) * S, (V0 - q.y) * S)) for q in
             densify(rounded_rect(cu + 8.7, v0 + 3.5, u1 - CHARGE_NOTCH_W - 3.0, v1 - 3.5, 1.5, corner=2), 12.0)]
    prism(mesh, strip, lambda p, d: xz(p.x, -d, p.y), W_UPPER - 3.3, W_UPPER - 2.0, CTRL, chamfer=(0.3, 0.2),
          scale=1.0, cap_uv=lambda p: (p.x, p.y), base_cap=True)     # r13: its hidden base capped (closed shells)
    # r12 (M3): the hidden hook and link plate, one closed shell (the link welded into the hook's front face)
    hx0, hx1, hy0, hy1, hz0, hz1 = CHARGE_HOOK
    ly0, ly1, lz0, lz1 = CHARGE_LINK
    lx1 = charge_strip_rear() - 0.05
    quad = lambda a, b, c, d, uv: mesh.face([xz(*a), xz(*b), xz(*c), xz(*d)], CTRL, uv)
    # hook: rear, top, bottom, inner (y hy1), outer (y hy0)
    quad((hx0, hy0, hz0), (hx0, hy1, hz0), (hx0, hy1, hz1), (hx0, hy0, hz1), [(hy0, hz0), (hy1, hz0), (hy1, hz1), (hy0, hz1)])
    quad((hx0, hy0, hz1), (hx0, hy1, hz1), (hx1, hy1, hz1), (hx1, hy0, hz1), [(hy0, hx0), (hy1, hx0), (hy1, hx1), (hy0, hx1)])
    quad((hx0, hy0, hz0), (hx1, hy0, hz0), (hx1, hy1, hz0), (hx0, hy1, hz0), [(hy0, hx0), (hy0, hx1), (hy1, hx1), (hy1, hx0)])
    quad((hx0, hy1, hz0), (hx1, hy1, hz0), (hx1, hy1, hz1), (hx0, hy1, hz1), [(hx0, hz0), (hx1, hz0), (hx1, hz1), (hx0, hz1)])
    quad((hx0, hy0, hz0), (hx0, hy0, hz1), (hx1, hy0, hz1), (hx1, hy0, hz0), [(hx0, hz0), (hx0, hz1), (hx1, hz1), (hx1, hz0)])
    # the hook's front face with the link's section as a hole
    face = [Vector(q) for q in ((hy0, hz0), (hy1, hz0), (hy1, hz1), (hy0, hz1))]
    hole = [Vector(q) for q in ((ly0, lz0), (ly0, lz1), (ly1, lz1), (ly1, lz0))]
    pts, tris = cdt(face, [hole])
    for t in tris:
        mesh.face([xz(hx1, pts[i].x, pts[i].y) for i in t], CTRL, [(pts[i].x, pts[i].y) for i in t])
    # link: four sides and its front end
    quad((hx1, ly0, lz0), (lx1, ly0, lz0), (lx1, ly1, lz0), (hx1, ly1, lz0), [(ly0, hx1), (ly0, lx1), (ly1, lx1), (ly1, hx1)])
    quad((hx1, ly0, lz1), (hx1, ly1, lz1), (lx1, ly1, lz1), (lx1, ly0, lz1), [(ly0, hx1), (ly1, hx1), (ly1, lx1), (ly0, lx1)])
    quad((hx1, ly0, lz0), (hx1, ly0, lz1), (lx1, ly0, lz1), (lx1, ly0, lz0), [(hx1, lz0), (hx1, lz1), (lx1, lz1), (lx1, lz0)])
    quad((hx1, ly1, lz0), (lx1, ly1, lz0), (lx1, ly1, lz1), (hx1, ly1, lz1), [(hx1, lz0), (lx1, lz0), (lx1, lz1), (hx1, lz1)])
    quad((lx1, ly0, lz0), (lx1, ly0, lz1), (lx1, ly1, lz1), (lx1, ly1, lz0), [(ly0, lz0), (ly0, lz1), (ly1, lz1), (ly1, lz0)])
    return [mesh.finish(collection, palette, closed=True)]


def build_action(collection, palette):
    """r11 (C3): the bolt carrier group, Klali's 'action' (it travels -X), AR-15 / HK416 class, placed by the r05
    mechanism drawing (BOLT_FACE_X, CARRIER_X). The carrier: a 25.0 mm body on the bore axis with a flat on its right
    side (the face seen through the port) holding eight forward-assist notches and two gas vents, 0.8 mm end chamfers and
    a 13.7 mm bore in its front face for the bolt; on top a 10 mm rib (the recoil guide's seat) rising at its front into
    the key, whose front face the op-rod strikes (z 38.5-48.0, over the barrel extension). The bolt: 13.4 mm, seven
    19.0 mm lugs and the extractor (its claw in the 9.7 x 1.1 case-head counterbore), the firing-pin hole. Slot 4
    (metal); the bore, the vents and the firing-pin hole slot 7 (shadow inside)."""
    mesh = Mesh("action")
    zb = BARREL_Z
    R_, fy, c = CARRIER_R, CARRIER_FLAT_Y, CARRIER_CHAMFER
    x_r, x_f = CARRIER_X[0], CARRIER_FRONT_X
    segs = 28

    def section(r, f):
        end = math.acos(f / r)
        return [Vector((r * math.cos(-end + 2 * end * k / segs), zb + r * math.sin(-end + 2 * end * k / segs)))
                for k in range(segs + 1)]
    main_sec, end_sec = section(R_, fy), section(R_ - c, fy + c)
    arc_v = [0.0]
    for a, b in zip(main_sec, main_sec[1:]):
        arc_v.append(arc_v[-1] + (b - a).length)
    count = max(2, math.ceil((x_f - x_r - 2 * c) / 14.0))
    mids = [x_r + c + (x_f - x_r - 2 * c) * k / count for k in range(count + 1)]
    stations = [(x_r, end_sec)] + [(x, main_sec) for x in mids] + [(x_f, end_sec)]
    at = lambda x, q: xz(x, q.x, q.y)
    for (xa, sa), (xb, sb) in zip(stations, stations[1:]):
        for k in range(segs):
            mesh.face([at(xa, sa[k]), at(xa, sa[k + 1]), at(xb, sb[k + 1]), at(xb, sb[k])], METAL,
                      [(xa, arc_v[k]), (xa, arc_v[k + 1]), (xb, arc_v[k + 1]), (xb, arc_v[k])])
        if sa is end_sec or sb is end_sec:          # the flat's chamfers
            mesh.face([at(xa, sa[segs]), at(xa, sa[0]), at(xb, sb[0]), at(xb, sb[segs])], METAL,
                      [(xa, sa[segs].y), (xa, sa[0].y), (xb, sb[0].y), (xb, sb[segs].y)])
    for xa, xb in zip(mids, mids[1:]):              # the flat's long edges: crisp
        for q in (main_sec[0], main_sec[segs]):
            mesh.mark_sharp(at(xa, q), at(xb, q))
    # the right flat: forward-assist notches and gas vents
    z_lo, z_hi = main_sec[0].y, main_sec[segs].y
    boundary = [Vector((x, z_lo)) for x in mids] + [Vector((x, z_hi)) for x in reversed(mids)]
    first, n_notch, pitch, width, depth, hh = SERRATIONS
    if Y2K:     # upright pills of the notch's width and height (r = width / 2)
        notches = [kf.pill_outline(x0 + width / 2, zb, 2 * hh, width, 90.0, end_segments=4)
                   for x0 in (first + pitch * i for i in range(n_notch))]
    else:
        notches = [[Vector(q) for q in ((x0, zb - hh), (x0 + width, zb - hh), (x0 + width, zb + hh), (x0, zb + hh))]
                   for x0 in (first + pitch * i for i in range(n_notch))]
    vents = [circle(x, zb, r, 12) for x, r, _ in VENTS]
    to_flat = lambda q, d: xz(q.x, fy + d, q.y)
    pts, tris = cdt(boundary, notches + vents)
    for t in tris:
        mesh.face([to_flat(pts[i], 0.0) for i in t], METAL, [(pts[i].x, pts[i].y) for i in t])
    for loop in notches:
        recess(mesh, [(loop, 0.0, METAL), (loop, depth, METAL)], to_flat, METAL, floor_uv=lambda q: (q.x, q.y))
    for loop, (_, _, depth) in zip(vents, VENTS):
        recess(mesh, [(loop, 0.0, SHADOW), (loop, depth, SHADOW)], to_flat, SHADOW, floor_uv=lambda q: (q.x, q.y))
    # end faces; the bolt's bore in the front one
    bore_r, bsegs = BOLT_R + 0.15, 24
    ang = lambda k, n: -math.pi / 2 + k * math.tau / n
    bore = [Vector((bore_r * math.cos(ang(k, bsegs)), zb + bore_r * math.sin(ang(k, bsegs)))) for k in range(bsegs)]
    for x, holes in ((x_r, []), (x_f, [bore])):
        pts, tris = cdt(end_sec, holes)
        for t in tris:
            mesh.face([at(x, pts[i]) for i in t], METAL, [(pts[i].x, pts[i].y) for i in t])
    to_axis = lambda r, a, d: xz(d, r * math.cos(a), zb + r * math.sin(a))
    lathe(mesh, [(bore_r, x_f, SHADOW), (bore_r, x_f - 10.0, SHADOW), (0.0, x_f - 10.0, SHADOW)], to_axis, bsegs, bore_r)
    # the top rib and the key, as two halves welded on the centre plane (each with its own chamfer)
    half, foot, rib_top, key_under, key_top, key_x, ramp_x = CARRIER_RIB
    rib = [Vector(q) for q in ((x_r + c, zb + foot), (x_f + 0.5, zb + foot), (x_f + 0.5, key_under),
                               (CARRIER_X[1], key_under), (CARRIER_X[1], key_top), (key_x, key_top), (ramp_x, rib_top),
                               (x_r + c, rib_top))]
    rib = densify(fillet(rib, [0.0, 0.0, 0.6, 1.2, 1.2, 2.0, 2.0, 1.2], segs=3), 10.0)   # convex radii past the 0.6 chamfer
    for sign in (1.0, -1.0):         # the right half mirrored: its loop reversed and its face chart flipped (UV handedness)
        prism(mesh, rib if sign > 0 else rib[::-1], lambda q, d, sign=sign: xz(q.x, sign * d, q.y), 0.0, half, METAL,
              chamfer=(0.6, 0.6), scale=1.0, cap_uv=lambda q, sign=sign: (sign * q.x, q.y), base_cap=False)
    # the bolt: body, case-head counterbore, firing-pin hole
    fx = BOLT_FACE_X
    rec_r, rec_d = FACE_RECESS
    n = 48
    lathe(mesh, [(BOLT_R, BOLT_TAIL_X, METAL), (BOLT_R, EXTRACTOR_X, METAL), (BOLT_R, LUG_X, METAL), (BOLT_R, fx, METAL),
                 (rec_r, fx, METAL), (rec_r, fx - rec_d, METAL), (FIRING_PIN_R, fx - rec_d, SHADOW),
                 (FIRING_PIN_R, fx - rec_d - 3.0, SHADOW), (0.0, fx - rec_d - 3.0, SHADOW)], to_axis, n, BOLT_R)

    def sector(a0, a1, r0, r1, xa, xb, steps, inner=False):
        angs = [a0 + (a1 - a0) * k / steps for k in range(steps + 1)]
        oa, ob = [to_axis(r1, a, xa) for a in angs], [to_axis(r1, a, xb) for a in angs]
        ia, ib = [to_axis(r0, a, xa) for a in angs], [to_axis(r0, a, xb) for a in angs]
        for k in range(steps):
            v0, v1 = r1 * (angs[k] - a0), r1 * (angs[k + 1] - a0)
            mesh.face([oa[k], oa[k + 1], ob[k + 1], ob[k]], METAL, [(xa, v0), (xa, v1), (xb, v1), (xb, v0)])
            mesh.face([oa[k + 1], oa[k], ia[k], ia[k + 1]], METAL)
            mesh.face([ob[k], ob[k + 1], ib[k + 1], ib[k]], METAL)
            if inner:
                mesh.face([ia[k + 1], ia[k], ib[k], ib[k + 1]], METAL)
        for j in (0, steps):
            mesh.face([oa[j], ob[j], ib[j], ia[j]], METAL)
    step = math.tau / n
    for m in range(8):
        a_c = -math.pi / 2 + m * math.pi / 4
        if m == 6:                                   # the right side (3 o'clock): the extractor in the 8th place
            sector(a_c - 2 * step, a_c + 2 * step, BOLT_R, LUG_R - 0.3, EXTRACTOR_X, fx - 0.2, 4)
            # the claw stands on the counterbore's wall (v0.3; r11-v0.2: 0.35 into the bolt, its face 0.1 under the bolt face)
            sector(a_c - step, a_c + step, rec_r - 0.55, rec_r, fx - rec_d + 0.1, fx - 0.1, 2, inner=True)
            continue
        sector(a_c - 2 * step, a_c + 2 * step, BOLT_R, LUG_R, LUG_X, fx, 4)
    return mesh.finish(collection, palette, closed=False)


def build_indicator(collection, palette):
    mesh = Mesh("Status indicator lens")
    lens = offset(rounded_rect(*INDICATOR_SLOT, corner=4), 0.32)
    prism(mesh, lens, lambda p, d: xz(X_REAR + d, p.x, p.y), 1.55, 0.45, LED, scale=1.0)
    return mesh.finish(collection, palette)


# ------------------------------------------------------------------ markings

BRACKET = "M453 241H449V253"
TICKS = ("M793 267H811", "M795 267V262", "M800 267V264", "M805 267V264", "M810 267V262")
GRIP_MARK = ("M0 21L20 0H83L74 10H24L14 21Z", "M43 29L52 20H87L105 1H119L93 29Z")
MARK_MIN_WIDTH = 0.45 / S
MARK_RELIEF = 0.45      # v0.3: the polymer marks stand 0.45 mm with walls (r03-v0.2: 0.12-0.15, close enough to the flank to flicker)


def glyph_arc(cx, cy, rx, ry, a0, a1, n=6):
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * k / n)),
             cy + ry * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]


# Glyph centrelines in cap units (x right, y up, 0..1 between stroke centres): (width, strokes).
STROKE_GLYPHS = {
    "K": (0.56, [[(0, 0), (0, 1)], [(0.56, 1), (0.0, 0.36)], [(0.19, 0.57), (0.58, 0)]]),
    "-": (0.36, [[(0, 0.45), (0.36, 0.45)]]),
    "2": (0.56, [glyph_arc(0.28, 0.72, 0.28, 0.28, 160, -35) + [(0, 0), (0.56, 0)]]),
    "4": (0.60, [[(0.44, 0), (0.44, 1)], [(0.40, 0.94), (0, 0.30), (0.60, 0.30)]]),
    "R": (0.54, [[(0, 0), (0, 1)], [(0.06, 1), (0.28, 1)] + glyph_arc(0.28, 0.75, 0.25, 0.25, 90, -90)[1:] + [(0.06, 0.5)],
                 [(0.26, 0.5), (0.54, 0)]]),
    "/": (0.42, [[(0, 0), (0.42, 1)]]),
    "0": (0.54, [glyph_arc(0.27, 0.5, 0.27, 0.5, 90, 450, 14)]),
    "3": (0.55, [glyph_arc(0.26, 0.75, 0.27, 0.25, 155, -90) + [(0.12, 0.5)],
                 glyph_arc(0.26, 0.26, 0.29, 0.26, 90, -155)]),
    "1": (0.24, [[(0, 0.80), (0.24, 1), (0.24, 0)]]),
    "6": (0.54, [glyph_arc(0.30, 0.66, 0.26, 0.34, 55, 175, 5), glyph_arc(0.27, 0.29, 0.27, 0.29, 90, 450, 14)]),
    "Q": (0.58, [glyph_arc(0.29, 0.5, 0.29, 0.5, 90, 450, 14)], ),
    "C": (0.50, [glyph_arc(0.29, 0.5, 0.29, 0.5, 50, 310, 10)]),
    "8": (0.52, [glyph_arc(0.26, 0.76, 0.22, 0.24, -90, 270, 12), glyph_arc(0.26, 0.26, 0.26, 0.26, 90, 450, 12)]),
    " ": (0.30, []),
}
STROKE_GLYPHS["Q"] = (0.58, [glyph_arc(0.29, 0.5, 0.29, 0.5, 90, 450, 14), [(0.36, 0.24), (0.62, -0.06)]])
STROKE_GLYPHS.update({
    "L": (0.46, [[(0, 1), (0, 0), (0.46, 0)]]),
    "A": (0.58, [[(0, 0), (0.29, 1), (0.58, 0)], [(0.12, 0.36), (0.46, 0.36)]]),
    "I": (0.0, [[(0, 0), (0, 1)]]),
    # r11 (addition 2, the K-03 knife r02's letterforms, its review S2): the family's KLALI wordmark, strokes and
    # counters at least 0.4 mm at 2.6 mm: a flat-top A, and a K whose arm and leg meet the stem
    # (klali-knife/generated/r02/frozen-source/build-knife.py STROKE_GLYPHS "K" and "A2", copied)
    "K2": (0.56, [[(0, 0), (0, 1)], [(0.56, 1), (0.0, 0.42)], [(0.0, 0.42), (0.58, 0)]]),
    "A2": (0.76, [[(0, 0), (0.24, 1), (0.52, 1), (0.76, 0)], [(0.07, 0.30), (0.69, 0.30)]]),
    # r11: an open 4 for the roll mark (its closed 4 left a 0.16 mm counter at 2.6 mm): the stem stops 0.55 up.
    # r12 (T-11): the stem moves from x 0.50 to 0.62 and the crossbar runs to 0.70 (r11 left a 0.32 mm inscribed counter
    # and a 0.26 mm mouth, since the diagonal leans toward the stem as it rises)
    "4o": (0.70, [[(0.62, 0), (0.62, 0.55)], [(0.32, 1.0), (0, 0.30), (0.70, 0.30)]]),
    "5": (0.54, [[(0.50, 1), (0.07, 1), (0.04, 0.56)] + glyph_arc(0.26, 0.31, 0.28, 0.31, 125, -145, 6)]),
    "X": (0.54, [[(0, 0), (0.54, 1)], [(0, 1), (0.54, 0)]]),
    # r12 (T-14): the point a 0.2-unit stroke, 0.45 x 0.41 mm at 2.5 mm caps (r06-r11: 0.04 units, a 0.08 mm stroke the
    # region's 0.14 mm point cleaning removed, so 'CAL 5.56X45' read 'CAL 5 56X45')
    ".": (0.0, [[(0, 0), (0, 0.2)]]),
    # r12 (T-14, coordinator decision): the magwell block's family set, every stroke, gap and counter at least 0.4 mm at
    # 2.5 mm caps. An opened 5 (the bowl's tail ends at -135 deg, r06-r11 -145 deg: 0.42 mm from the stem's foot); an
    # opened 6, one stroke from the hook down the left side and round the bowl, the bowl stopping short of the stem as the
    # opened 4's stem stops short of its diagonal (r06-r11: a separate hook ended 0.05 mm above a closed bowl); a 3 whose
    # middle bar and tails stop short (r06-r11 mouths 0.32 mm)
    "5o": (0.54, [[(0.50, 1), (0.07, 1), (0.05, 0.57)] + glyph_arc(0.26, 0.31, 0.28, 0.31, 128, -135, 7)]),
    "6o": (0.56, [[(0.50, 0.92), (0.26, 1.0), (0.05, 0.86), (0.0, 0.61), (0.06, 0.37)],
                  [(0.28, 0.54), (0.029, 0.405), (0.029, 0.135), (0.28, 0.0), (0.531, 0.135), (0.531, 0.405), (0.28, 0.54)]]),
    "3o": (0.55, [glyph_arc(0.26, 0.75, 0.27, 0.25, 145, -90) + [(0.22, 0.5)],
                  glyph_arc(0.26, 0.26, 0.29, 0.26, 90, -145)]),
})


def stroke_outline(points, radius, cap_steps=3, join_step=math.radians(80)):
    """Outline loops of a monoline stroke: mitred inner joins, round outer joins and caps."""
    pts = [Vector(q) for q in points]
    closed = (pts[0] - pts[-1]).length < 1e-9
    if closed:
        pts.pop()
    left = lambda d: Vector((-d.y, d.x))

    def arc(centre, a0, sweep, steps):
        return [centre + Vector((math.cos(a0 + sweep * k / steps), math.sin(a0 + sweep * k / steps))) * radius
                for k in range(1, steps)]

    def offset_side(seq):
        out = []
        m = len(seq)
        for k in range(m):
            p = seq[k]
            prev = seq[k - 1] if (closed or k > 0) else None
            nxt = seq[(k + 1) % m] if (closed or k < m - 1) else None
            if prev is None or nxt is None:
                d = (nxt - p) if prev is None else (p - prev)
                out.append(p + left(d.normalized()) * radius)
                continue
            d_in, d_out = (p - prev).normalized(), (nxt - p).normalized()
            n_in, n_out = left(d_in), left(d_out)
            turn = d_in.x * d_out.y - d_in.y * d_out.x
            if turn > 1e-6:
                bis = (n_in + n_out).normalized()
                out.append(p + bis * (radius / max(0.3, bis.dot(n_in))))
            elif turn < -1e-6:
                a0, a1 = math.atan2(n_in.y, n_in.x), math.atan2(n_out.y, n_out.x)
                sweep = (a1 - a0) % (2 * math.pi) - 2 * math.pi
                steps = max(1, math.ceil(-sweep / join_step))
                out.extend([p + n_in * radius, *arc(p, a0, sweep, steps), p + n_out * radius])
            else:
                out.append(p + n_in * radius)
        return out

    if closed:
        return [offset_side(pts), offset_side(pts[::-1])]
    loop = offset_side(pts)
    for seq in (pts, pts[::-1]):
        d = (seq[-1] - seq[-2]).normalized()
        n = left(d)
        loop += arc(seq[-1], math.atan2(n.y, n.x), -math.pi, cap_steps)
        if seq is pts:
            loop += offset_side(pts[::-1])
    return [loop]


def boundary_walk(tris):
    """Boundary loops of a triangulated region; tolerates vertices where loops touch."""
    directed = set()
    for t in tris:
        for a, b in zip(t, t[1:] + t[:1]):
            if (b, a) in directed:
                directed.discard((b, a))
            else:
                directed.add((a, b))
    outgoing = {}
    for a, b in sorted(directed):
        outgoing.setdefault(a, []).append(b)
    loops = []
    while outgoing:
        start = min(outgoing)
        loop, cur = [start], start
        while True:
            nxt = outgoing[cur].pop()
            if not outgoing[cur]:
                del outgoing[cur]
            if nxt == start:
                break
            loop.append(nxt)
            cur = nxt
        loops.append(loop)
    return loops


def union_region(shapes):
    """Union of planar shapes [(outer, holes)] as points and CCW triangles."""
    positions, edges, faces, role = [], [], [], []
    for index, (outer, holes) in enumerate(shapes):
        for hole, loop in [(False, outer)] + [(True, h) for h in holes]:
            if signed_area(loop) < 0:
                loop = loop[::-1]
            start = len(positions)
            positions.extend(Vector((q.x, q.y)) for q in loop)
            idx = list(range(start, len(positions)))
            faces.append(idx)
            edges.extend((idx[k], idx[(k + 1) % len(idx)]) for k in range(len(idx)))
            role.append((index, hole))
    # r04: 2e-3 unit (1.4 micrometre) merge tolerance. Closer outline points survived r03's 1e-5
    # and collapsed in float32 export into the K-24 mark's 2 non-manifold edges (topology T5b).
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 0, 2e-3, True)
    kept = []
    for tri, src in zip(tris, origins):
        state = {}
        for f in src:
            shape, hole = role[f]
            state[shape] = state.get(shape, False) or hole
        if any(not hole for hole in state.values()):
            kept.append(tuple(tri))
    loops = boundary_walk(kept)
    ids = sorted({i for loop in loops for i in loop})
    index = {i: n for n, i in enumerate(ids)}
    positions = [Vector(points[i]) for i in ids]
    faces = [[index[i] for i in loop] for loop in loops]
    faces = [f if signed_area([positions[i] for i in f]) > 0 else f[::-1] for f in faces]
    edges = [(f[k], f[(k + 1) % len(f)]) for f in faces for k in range(len(f))]
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 0, 2e-3, True)
    kept = [tuple(t) for t, src in zip(tris, origins) if len(src) % 2 == 1]
    used = sorted({i for t in kept for i in t})
    remap = {i: n for n, i in enumerate(used)}
    return [Vector(points[i]) for i in used], [tuple(remap[i] for i in t) for t in kept]


def simplify(points, step):
    """Drop centreline points closer than step to the last kept one (ends and closures kept)."""
    out = [points[0]]
    for q in points[1:-1]:
        if math.dist(q, out[-1]) >= step:
            out.append(q)
    out.append(points[-1])
    return out


def stroke_text(text, u, v, cap_mm, stroke_mm, gap_mm, tracking_mm=0.0, mirror=False, caps=2, glyphs=None, step=None):
    """Monoline lettering in concept units; (u, v) is the outer bottom-left of the first glyph.
    mirror=True lays the text out to read from the right flank (mirrored in u about its block).
    glyphs: optional glyph names per character (r11: the family's alternates, "K2", "A2", "4o"); step: the centreline
    simplification (mm; default max(0.45, 0.24 cap), r11's roll mark the knife's max(0.3, 0.2 cap), which keeps the
    flat-top A's 0.59 mm top)."""
    radius = stroke_mm / 2
    height = cap_mm - stroke_mm
    shapes = []
    x = radius
    for char in (glyphs or list(text)):
        width, strokes = STROKE_GLYPHS[char]
        for stroke in strokes:
            mm = simplify([(x + gx * height, radius + gy * height) for gx, gy in stroke],
                          step if step is not None else max(0.45, 0.24 * cap_mm))
            loops = [[Vector((u + q.x / S, v - q.y / S)) for q in loop]
                     for loop in stroke_outline(mm, radius, cap_steps=caps, join_step=math.radians(90))]
            loops.sort(key=lambda loop: -abs(signed_area(loop)))
            shapes.append((loops[0], loops[1:]))
        x += width * height + stroke_mm + gap_mm + tracking_mm
    if mirror:
        mid = u + (x - gap_mm - tracking_mm) / (2 * S)
        shapes = [([Vector((2 * mid - q.x, q.y)) for q in outer][::-1],
                   [[Vector((2 * mid - q.x, q.y)) for q in h][::-1] for h in holes]) for outer, holes in shapes]
    return union_region(shapes)


def stroke_lines(paths, width_units):
    shapes = []
    for path in paths:
        pts = [Vector((q.x, q.y)) for q in parse_path(path, max_straight=1e9)]
        loops = stroke_outline([(q.x, q.y) for q in pts], width_units / 2)
        shapes.append(([Vector(q) for q in loops[0]], []))
    return union_region(shapes)


def blunt_corners(loop, min_angle=50.0, width=MARK_MIN_WIDTH):
    """Cut convex corners sharper than min_angle so their ends are at least width wide."""
    ccw = signed_area(loop) > 0
    out = []
    count = len(loop)
    for k, p in enumerate(loop):
        a, b = loop[k - 1] - p, loop[(k + 1) % count] - p
        angle = math.degrees(a.angle(b))
        convex = ((b.x * a.y - b.y * a.x) > 0) == ccw
        if convex and angle < min_angle:
            # r04: on short edges the cut shrinks to 45 % of the shorter edge instead of being skipped.
            t = min(width / (2 * math.sin(math.radians(angle) / 2)), 0.45 * min(a.length, b.length))
            out += [p + a.normalized() * t, p + b.normalized() * t]
            continue
        out.append(p)
    return out


def blunt_region(points, tris):
    """r06: a triangulated mark region with corners sharper than 45 degrees blunted to a 0.45 mm end
    (as weld_mark does), re-triangulated from its outlines: two walls meeting at a sharper angle fold."""
    loops = []
    for loop in boundary_walk(tris):
        ring = blunt_corners([points[i] for i in loop], min_angle=45.0)
        clean = [ring[0]]
        for q in ring[1:]:
            if (q - clean[-1]).length > 0.2:
                clean.append(q)
        if (clean[0] - clean[-1]).length <= 0.2:
            clean.pop()
        loops.append(clean)
    outers = [l for l in loops if signed_area(l) > 0]
    inners = [l for l in loops if signed_area(l) <= 0]
    out_pts, out_tris = [], []
    for outer in outers:
        pts, tri = cdt(outer, [h for h in inners if contains(h[0], outer)])
        base = len(out_pts)
        out_pts += pts
        out_tris += [tuple(base + i for i in t) for t in tri]
    return out_pts, out_tris


def emboss_region(mesh, points, tris, surface, side, height, mat):
    """Raised mark from a triangulated region: a top cap and walls on its boundary that run
    0.15 mm into the host surface (r05, R6; r04: 0.05 mm, one grip-graphic edge stood 0.057 mm
    off). The embedded bottom is never visible and is omitted, so
    marking meshes are open shells."""
    to3d = side_map(side)
    lo = lambda q: surface(q) - 0.15
    hi = lambda q: surface(q) + height
    cap_uv = lambda q: ((U0 - q.x) * S, -side * (V0 - q.y) * S)
    for loop in boundary_walk(tris):
        ring = [points[i] for i in loop]
        s = arc_lengths(ring, S)
        for k in range(len(ring)):
            j = (k + 1) % len(ring)
            mesh.face([to3d(ring[k], lo(ring[k])), to3d(ring[j], lo(ring[j])),
                       to3d(ring[j], hi(ring[j])), to3d(ring[k], hi(ring[k]))], mat,
                      [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], height + 0.15), (s[k], height + 0.15)])
    for t in tris:
        mesh.face([to3d(points[i], hi(points[i])) for i in t], mat, [cap_uv(points[i]) for i in t])


# LOW-02: selector pictograms (ring = safe, one bar = semi, three bars = auto) on an arc above the
# selector pivot; RUP-04: two-line roll mark on the right receiver below the charging slot.
# r07 (P2): on an R33 arc about the selector hub at the lever's three positions, 180 (safe, the lever
# as modelled points rearward along the bore), 197.5 and 215 deg (r01-r06: R15.75 about the lever's
# narrow tip, at unreachable angles). Angles here are concept-frame (u rearward, v down): 180 - deg.
SELECTOR_PIVOT = Vector((U0 - SELECTOR_HUB.x / S, V0 - SELECTOR_HUB.y / S))
PICTOGRAM_R, PICTOGRAM_ANGLES = 33.0 / S, (0.0, -15.0, -30.0)   # r08 (A): stations 180 / 195 / 210 deg (r07 215)
# r04 (A5): the roll mark is centred at x 195 mm, 34 mm aft of the charging knob's footprint.
# The caliber line is dropped: at 2.6 mm its 0.5 mm strokes left mitre spikes under 0.4 mm (A5).
ROLL_MARK, ROLL_MARK_U = (("KLALI K-24", 246.9),), U0 - 195.0 / S
ROLL_MARK_GLYPHS = ["K2", "L", "A2", "L", "I", " ", "K2", "-", "2", "4o"]   # r11 (addition 2): the family's KLALI
MAGWELL_MARK, MAGWELL_MARK_X = (("CAL 5.56X45", -19.0), ("K24-0316", -23.0)), 106.5
# r12 (T-14, coordinator decision): the roll mark's family glyphs (flat-top A, K2, opened 4, 5, 6 and 3) and its
# centreline step rule, max(0.3, 0.2 cap) (r06-r11: the default glyphs at a 0.6 mm step left 0.12 mm strokes, 0.05 mm
# gaps and 0.11-0.15 mm counters). Same caps, strokes, spacing, centre and baselines.
MAGWELL_MARK_GLYPHS = (["C", "A2", "L", " ", "5o", ".", "5o", "6o", "X", "4o", "5o"],
                       ["K2", "2", "4o", "-", "0", "3o", "1", "6o"])
MAGWELL_MARK_STEP = max(0.3, 0.2 * 2.5)


def pictograms(side):
    """Raised selector index marks, 3 mm tall with 0.5 mm strokes (both sides; the right side
    mirrors the arc so safe stays at the front)."""
    shapes = []
    r_st = 0.25 / S
    for kind, angle in zip(("safe", "semi", "auto"), PICTOGRAM_ANGLES):
        a = math.radians(angle)
        c = SELECTOR_PIVOT + Vector((PICTOGRAM_R * math.cos(a), -PICTOGRAM_R * math.sin(a)))
        if kind == "safe":
            ring = [(c.x + 1.25 / S * math.cos(t * math.tau / 10), c.y + 1.25 / S * math.sin(t * math.tau / 10))
                    for t in range(11)]
            loops = stroke_outline(ring, r_st)
        else:
            loops = []
            bars = (0.0,) if kind == "semi" else (-1.2 / S, 0.0, 1.2 / S)
            for dx in bars:
                for loop in stroke_outline([(c.x + dx, c.y + 1.25 / S), (c.x + dx, c.y - 1.25 / S)], r_st, cap_steps=2):
                    loops.append(loop)
        loops = [[Vector(q) for q in loop] for loop in loops]
        if kind == "safe":
            loops.sort(key=lambda loop: -abs(signed_area(loop)))
            shapes.append((loops[0], loops[1:]))
        else:
            shapes += [(loop, []) for loop in loops]
    return union_region(shapes)


def upper_marks(side):
    """Raised marks on the upper's flanks as (points, triangles, height) in concept units.
    r04: they are welded into the housing (weld_mark), not separate shells sunk into it."""
    if side > 0:
        return [(*stroke_text("K-24", 460.2, 251.0, 7.35, 1.25, 0.85, 0.75), 0.25),
                (*stroke_lines((BRACKET,), 0.88), 0.18),
                (*stroke_text("R2 / 0316", 460.5, 263.6, 3.4, 0.5, 0.5, caps=1), 0.15),
                (*stroke_lines(TICKS, 0.83), 0.15)]
    marks = []
    for text, v in ROLL_MARK:
        points, tris = stroke_text(text, 0.0, v, 2.6, 0.5, 0.6, mirror=True, caps=1, glyphs=ROLL_MARK_GLYPHS,
                                   step=max(0.3, 0.2 * 2.6))
        shift = ROLL_MARK_U - 0.5 * (min(q.x for q in points) + max(q.x for q in points))
        marks.append(([Vector((q.x + shift, q.y)) for q in points], tris, 0.12))
    return marks


def weld_mark(mesh, points, tris, height, to_side, holes):
    """A raised mark built into a flat flank: its outlines become holes in the flank panel,
    glyph counters are filled flush, and walls rise from the flank to the cap (no hidden parts,
    nothing intersecting the host). Corners sharper than 45 degrees are blunted to a 0.45 mm end
    first: two walls meeting at less than 37 degrees count as a fold (topology T5b)."""
    loops = []
    for loop in boundary_walk(tris):
        ring = blunt_corners([points[i] for i in loop], min_angle=45.0)
        clean = [ring[0]]
        for q in ring[1:]:
            if (q - clean[-1]).length > 0.2:      # no edge under 0.14 mm (its wall quad read as coincident)
                clean.append(q)
        if (clean[0] - clean[-1]).length <= 0.2:
            clean.pop()
        loops.append(clean)
    outers = [l for l in loops if signed_area(l) > 0]
    inners = [l for l in loops if signed_area(l) <= 0]
    mm = lambda loop: [Vector(((U0 - q.x) * S, (V0 - q.y) * S)) for q in loop]
    for outer in outers:
        mine = [h for h in inners if contains(h[0], outer)]
        pts, cap = cdt(outer, mine)
        cap_mm = mm(pts)
        for t in cap:
            mesh.face([to_side(cap_mm[i], -height) for i in t], MARK_UPPER)
        holes.append(mm(outer))
    for inner in inners:
        pts, fill = cdt(inner)
        fill_mm = mm(pts)
        for t in fill:
            mesh.face([to_side(fill_mm[i], 0.0) for i in t], UPPER)
    for loop in loops:
        ring = mm(loop)
        for k in range(len(ring)):
            j = (k + 1) % len(ring)
            mesh.face([to_side(ring[k], 0.0), to_side(ring[j], 0.0), to_side(ring[j], -height),
                       to_side(ring[k], -height)], MARK_UPPER)


def build_markings(design, collection, palette):
    """K-24 is the strongest mark (1.25 mm strokes, 0.25 mm raise). r03: every stroke is at
    least 0.47 mm (the K-09's serial stroke) and the small marks are re-sized to the K-09's
    smallest legible serial at the K-24's first-person scale; glyph curves use fewer points.
    The paired-slash emblems are flush inlays in the upper (build_upper)."""
    parts = []
    mesh = Mesh("Marking · QC 08")
    emboss_region(mesh, *stroke_text("QC 08", QC_MARK[0], QC_MARK[1], 3.0, 0.47, 0.5, caps=1), design.frame_width, 1, MARK_RELIEF,
                  MARK_POLY)
    parts.append(mesh.finish(collection, palette, closed=False))
    # r06 (LOW-07): right magwell marking block, two lines (2.5 mm caps, 0.45 mm strokes, raised 0.15),
    # baselines parallel to the parting plane, centred over the magazine well (x 106.5).
    mesh = Mesh("Marking · right magwell block")
    for (text, z_base), glyphs in zip(MAGWELL_MARK, MAGWELL_MARK_GLYPHS):
        points, tris = stroke_text(text, 0.0, V0 - z_base / S, 2.5, 0.45, 0.5, mirror=True, caps=1, glyphs=glyphs,
                                   step=MAGWELL_MARK_STEP)
        shift = (U0 - MAGWELL_MARK_X / S) - 0.5 * (min(q.x for q in points) + max(q.x for q in points))
        points, tris = blunt_region([Vector((q.x + shift, q.y)) for q in points], tris)
        emboss_region(mesh, points, tris, design.frame_width, -1, MARK_RELIEF, MARK_POLY)
    parts.append(mesh.finish(collection, palette, closed=False))
    mesh = Mesh("Marking · selector pictograms")
    for side in (1, -1):
        emboss_region(mesh, *pictograms(side), design.frame_width, side, MARK_RELIEF, MARK_POLY)
    parts.append(mesh.finish(collection, palette, closed=False))
    mesh = Mesh("Marking · grip zig-zag graphic")
    # r10 (grip family): GRIP_MARK at a uniform scale, 17.0 mm long, its baseline parallel to the panel's top edge (path x
    # along +n, path y along +s), 5.0 mm in from the panel's front and top edges; mirrored about its own middle on the
    # right (r03-r09: 0.33 / 0.39 scales, turned -18 deg and skewed by grip_fit, about 23 x 13 mm).
    k = EMBLEM_LENGTH / 119.0
    n0, s0 = kf.emblem_origin("rifle")         # v0.2 (KG-22): (11, 15), 5.0 in from the panel's front and top edges
    n_mid = n0 + EMBLEM_LENGTH / 2
    for side in (1, -1):
        for path in GRIP_MARK:
            pts_ns = [(n0 + k * q.x, s0 + k * q.y) for q in parse_path(path, max_straight=1e9)]
            if side < 0:   # mirrored so it reads correctly from the right side
                pts_ns = [(2 * n_mid - n_, s_) for n_, s_ in pts_ns][::-1]
            loop = blunt_corners([ns_pt(n_, s_) for n_, s_ in pts_ns])
            # r04: interior points every 2 units, so the cap follows the curved grip (r03's open
            # cap triangles sagged onto the grip surface: 13 coincident faces once the egg changed).
            lo_u, hi_u = min(q.x for q in loop), max(q.x for q in loop)
            lo_v, hi_v = min(q.y for q in loop), max(q.y for q in loop)
            fill = [Vector((lo_u + 2.0 * i, lo_v + 2.0 * j)) for i in range(int((hi_u - lo_u) / 2.0) + 1)
                    for j in range(int((hi_v - lo_v) / 2.0) + 1)]
            fill = [q for q in fill if contains(q, loop) and nearest(q, segments(loop))[0] > 0.6]
            pts, tris = cdt(loop, steiner=fill)
            emboss_region(mesh, pts, tris, design.frame_width, side, MARK_RELIEF, MARK_POLY)
    parts.append(mesh.finish(collection, palette, closed=False))
    return parts


# ------------------------------------------------------------------- export

def material(name, color, metallic, roughness):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1.0)
    result.metallic = metallic
    result.roughness = roughness
    result.use_backface_culling = True
    return result


def clean_exported_triangles(gltf, binary):
    """Drop triangles that collapse after glTF float conversion (small lettering)."""
    views, accessors = gltf["bufferViews"], gltf["accessors"]
    for model in gltf["meshes"]:
        for primitive in model["primitives"]:
            points = accessors[primitive["attributes"]["POSITION"]]
            index = accessors[primitive["indices"]]
            pv, iv = views[points["bufferView"]], views[index["bufferView"]]
            start = pv.get("byteOffset", 0) + points.get("byteOffset", 0)
            stride = pv.get("byteStride", 12)
            verts = [struct.unpack_from("<3f", binary, 8 + start + i * stride) for i in range(points["count"])]
            start = iv.get("byteOffset", 0) + index.get("byteOffset", 0)
            fmt = {5121: "B", 5123: "H", 5125: "I"}[index["componentType"]]
            indices = struct.unpack_from(f"<{index['count']}{fmt}", binary, 8 + start)
            kept = []
            for o in range(0, len(indices), 3):
                tri = indices[o:o + 3]
                a, b, c = (verts[i] for i in tri)
                ab = [b[i] - a[i] for i in range(3)]
                ac = [c[i] - a[i] for i in range(3)]
                cross = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
                if math.hypot(*cross) > 1e-12:
                    kept.extend(tri)
            if len(kept) != len(indices):
                print(f"dropped {(len(indices) - len(kept)) // 3} collapsed triangles in {model['name']}")
                index["count"] = len(kept)
                struct.pack_into(f"<{len(kept)}{fmt}", binary, 8 + start, *kept)
                index["min"], index["max"] = [min(kept)], [max(kept)]


def _read_floats(gltf, binary, index, width):
    views, accessors = gltf["bufferViews"], gltf["accessors"]
    acc = accessors[index]
    view = views[acc["bufferView"]]
    start = 8 + view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = view.get("byteStride", 4 * width)
    return [struct.unpack_from(f"<{width}f", binary, start + i * stride) for i in range(acc["count"])], start, stride


def recompute_tangents(gltf, binary):
    """r04: deterministic tangents. The exporter's MikkTSpace tangents differed between clean
    rebuilds by up to 1e-4 (r03's frozen GLB and an r04 rebuild of the same script differ in
    two lower-receiver tangents), so the GLB was not reproducible. Tangents are recomputed here
    in plain double precision in index order: per-vertex sums of the triangle dP/du and dP/dv,
    U orthogonalised against the normal; w from the glTF (V-down) handedness."""
    accessors = gltf["accessors"]
    for model in gltf["meshes"]:
        for primitive in model["primitives"]:
            attributes = primitive["attributes"]
            if "TANGENT" not in attributes:
                continue
            pos, _, _ = _read_floats(gltf, binary, attributes["POSITION"], 3)
            nor, _, _ = _read_floats(gltf, binary, attributes["NORMAL"], 3)
            uvs, _, _ = _read_floats(gltf, binary, attributes["TEXCOORD_0"], 2)
            _, t_start, t_stride = _read_floats(gltf, binary, attributes["TANGENT"], 4)
            index = accessors[primitive["indices"]]
            view = gltf["bufferViews"][index["bufferView"]]
            fmt = {5121: "B", 5123: "H", 5125: "I"}[index["componentType"]]
            istart = 8 + view.get("byteOffset", 0) + index.get("byteOffset", 0)
            indices = struct.unpack_from(f"<{index['count']}{fmt}", binary, istart)
            su = [[0.0, 0.0, 0.0] for _ in pos]
            sv = [[0.0, 0.0, 0.0] for _ in pos]
            for o in range(0, len(indices), 3):
                i0, i1, i2 = indices[o:o + 3]
                p0, p1, p2 = pos[i0], pos[i1], pos[i2]
                e1 = (p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])
                e2 = (p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2])
                du1, dv1 = uvs[i1][0] - uvs[i0][0], uvs[i1][1] - uvs[i0][1]
                du2, dv2 = uvs[i2][0] - uvs[i0][0], uvs[i2][1] - uvs[i0][1]
                r = du1 * dv2 - du2 * dv1
                if abs(r) < 1e-20:
                    continue
                s = [(e1[k] * dv2 - e2[k] * dv1) / r for k in range(3)]
                t = [(e2[k] * du1 - e1[k] * du2) / r for k in range(3)]
                for i in (i0, i1, i2):
                    a, b = su[i], sv[i]
                    a[0] += s[0]; a[1] += s[1]; a[2] += s[2]
                    b[0] += t[0]; b[1] += t[1]; b[2] += t[2]
            for i, (n, s, t) in enumerate(zip(nor, su, sv)):
                d = s[0] * n[0] + s[1] * n[1] + s[2] * n[2]
                tx, ty, tz = s[0] - n[0] * d, s[1] - n[1] * d, s[2] - n[2] * d
                length = math.sqrt(tx * tx + ty * ty + tz * tz)
                if length < 1e-12:
                    # No usable U gradient: any unit vector perpendicular to the normal.
                    ax = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
                    d = ax[0] * n[0] + ax[1] * n[1] + ax[2] * n[2]
                    tx, ty, tz = ax[0] - n[0] * d, ax[1] - n[1] * d, ax[2] - n[2] * d
                    length = math.sqrt(tx * tx + ty * ty + tz * tz)
                tx, ty, tz = tx / length, ty / length, tz / length
                bx, by, bz = n[1] * tz - n[2] * ty, n[2] * tx - n[0] * tz, n[0] * ty - n[1] * tx
                w = -1.0 if bx * t[0] + by * t[1] + bz * t[2] > 0 else 1.0
                struct.pack_into("<4f", binary, t_start + i * t_stride, tx, ty, tz, w)


def order_materials(path):
    payload = path.read_bytes()
    size = struct.unpack_from("<I", payload, 12)[0]
    end = 20 + size
    gltf = json.loads(payload[20:end])
    binary = bytearray(payload[end:])
    clean_exported_triangles(gltf, binary)
    recompute_tangents(gltf, binary)
    source = {entry["name"]: index for index, entry in enumerate(gltf["materials"])}
    order = [source[name] for name, *_ in FINISHES if name in source]
    gltf["materials"] = [gltf["materials"][index] for index in order]
    for model in gltf["meshes"]:
        for part in model["primitives"]:
            part["material"] = order.index(part["material"])
    encoded = json.dumps(gltf, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    header = struct.pack("<4s4I", b"glTF", 2, 20 + len(encoded) + len(payload) - end, len(encoded), 0x4E4F534A)
    path.write_bytes(header + encoded + bytes(binary))


def prepare_display(scene):
    scene.unit_settings.system = "METRIC"
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = (1600, 900)
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.color_type = "MATERIAL"
    shading.show_shadows = False
    shading.show_cavity = True
    shading.cavity_type = "WORLD"
    shading.curvature_ridge_factor = 0.24
    shading.curvature_valley_factor = 0.36
    data = bpy.data.cameras.new("K-24 review camera")
    data.type = "ORTHO"
    data.clip_start = 0.001
    data.clip_end = 10.0
    scene.camera = bpy.data.objects.new("K-24 review camera", data)
    scene.collection.objects.link(scene.camera)
    target = Vector((0.12, 0, -0.03))
    scene.camera.location = target + 1.5 * Vector((0.65, 1.0, 0.32)).normalized()
    scene.camera.rotation_euler = (target - scene.camera.location).to_track_quat("-Z", "Y").to_euler()
    data.ortho_scale = 0.9


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


# r04 (brief C): small hardware that shares a slot is one object per slot and region, so the GLB
# has at most 32 primitives (r03: 58). Parts inside one object never intersect: they are welded
# (bosses built into their host's faces) or kept at least 0.05 mm apart.
MERGES = (
    ("Fire selector · left and right", ("Fire selector · left", "Fire selector · right")),
    ("Markings · polymer (QC 08, selector pictograms, grip graphic, magwell block)",
     ("Marking · QC 08", "Marking · selector pictograms", "Marking · grip zig-zag graphic", "Marking · right magwell block")),
    ("Lower hardware · pins, bolt and mag releases, Grip heel cap",
     ("Grip heel cap", "Bolt release · left", "Bolt release · right", "Trigger and hammer pin heads · left",
      "Trigger and hammer pin heads · right", "Pivot and takedown pins · left", "Pivot and takedown pins · right",
      "Magazine release · right", "Magazine release paddle", "Magwell catch tip and bolt-catch leg",
      "Selector hub ring · left", "Selector hub ring · right")),
    ("Upper hardware · screws, hinge rod, sight clamps, latch",
     ("Housing end-plate screws", "Ejection-port hinge rod", "Sight hardware", "Stock collar screws",
      "Stock release latch", "Fore-end cross bolt", "Stock-nose cross bolt")),
    # r11 (C1): Klali's 'magazine', body, base pad and dot panel together (the body runs PAD_EMBED into the pad)
    ("magazine", ("Magazine body · dogleg polymer, 26 mm", "Magazine base pad · 9.5 mm plate")),
    ("Butt pad hard base and stock end-plate collar", ("Butt pad hard base", "Stock end-plate collar")),
)


# r08 (H1, the amendment's hygiene rule): faces flat to 0.1 deg whose shading normals are flat too are triangulated
# from their outlines only. A region grows across edges that are not sharp, keep the material, the UVs and the shading
# normals on both sides, and join faces within 0.1 deg; every corner normal in it lies within 0.25 deg of the
# region's normal, so the rendered normal changes by at most 0.5 deg anywhere. Its UVs must be affine in position
# (a planar chart), so the outline vertices carry them exactly. Seams, hard edges, material and chart boundaries
# stay outline edges; no vertex is added.
H1_FLAT_DEG, H1_CONE_DEG = 0.1, 0.25


def outline_flat_faces(obj, why=None):
    why = {} if why is None else why
    skip = lambda k: why.__setitem__(k, why.get(k, 0) + 1)
    me = obj.data
    polys = me.polygons
    nf = len(polys)
    if nf < 2:
        return 0
    cos_flat, cos_cone = math.cos(math.radians(H1_FLAT_DEG)), math.cos(math.radians(H1_CONE_DEG))
    co = [Vector(v.co) for v in me.vertices]
    loop_vert = [l.vertex_index for l in me.loops]
    cn = [Vector(c.vector) for c in me.corner_normals]
    uv_layer = me.uv_layers.active
    uv = [Vector(d.uv) for d in uv_layer.data]
    sharp_attr = me.attributes.get("sharp_edge")
    sharp = set()
    if sharp_attr is not None:
        for e, flag in zip(me.edges, sharp_attr.data):
            if flag.value:
                sharp.add(tuple(sorted(e.vertices)))
    pn = [Vector(f.normal) for f in polys]
    loops_of = [list(f.loop_indices) for f in polys]
    mat = [f.material_index for f in polys]
    cand = [all(cn[li].dot(pn[f]) >= cos_cone for li in loops_of[f]) for f in range(nf)]
    corner_at = [{loop_vert[li]: li for li in loops_of[f]} for f in range(nf)]
    edge_faces = {}
    for f in range(nf):
        vs = [loop_vert[li] for li in loops_of[f]]
        for i in range(len(vs)):
            edge_faces.setdefault(tuple(sorted((vs[i], vs[(i + 1) % len(vs)]))), []).append(f)
    parent = list(range(nf))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    same = lambda a, b: (uv[a] - uv[b]).length < 1e-6 and cn[a].dot(cn[b]) > 1.0 - 1e-9
    for key, fs in edge_faces.items():
        if len(fs) != 2 or key in sharp:
            continue
        f, g = fs
        if not (cand[f] and cand[g]) or mat[f] != mat[g] or pn[f].dot(pn[g]) < cos_flat:
            continue
        if abs(pn[f].dot(co[key[0]] - co[loop_vert[loops_of[g][0]]])) > 2e-6:
            continue
        if all(same(corner_at[f][v], corner_at[g][v]) for v in key):
            parent[find(f)] = find(g)
    regions = {}
    for f in range(nf):
        regions.setdefault(find(f), []).append(f)
    vert_faces = {}
    for f in range(nf):
        for li in loops_of[f]:
            vert_faces.setdefault(loop_vert[li], []).append(f)
    # a vertex whose corners in one region differ (a seam or a normal split ending inside it) stays: the faces round
    # it keep their triangulation and the rest of the region splits into parts without it
    work = []
    for faces in regions.values():
        if len(faces) < 2:
            continue
        first = {}
        bad = set()
        for f in faces:
            for li in loops_of[f]:
                v = loop_vert[li]
                if v in first and not same(first[v], li):
                    bad.add(v)
                first.setdefault(v, li)
        if not bad:
            work.append(faces)
            continue
        skip("vertex fan not continuous")
        rest = [f for f in faces if not any(loop_vert[li] in bad for li in loops_of[f])]
        rset = set(rest)
        sub = {f: f for f in rest}

        def root(x):
            while sub[x] != x:
                sub[x] = sub[sub[x]]
                x = sub[x]
            return x
        for f in rest:
            vs = [loop_vert[li] for li in loops_of[f]]
            for i in range(len(vs)):
                for g in edge_faces[tuple(sorted((vs[i], vs[(i + 1) % len(vs)])))]:
                    if g != f and g in rset and find(g) == find(f):
                        sub[root(f)] = root(g)
        parts = {}
        for f in rest:
            parts.setdefault(root(f), []).append(f)
        work += [fs for fs in parts.values() if len(fs) > 1]
    remove, add = set(), []
    for faces in work:
        fset = set(faces)
        normal = sum((pn[f] * polys[f].area for f in faces), Vector()).normalized()
        if any(pn[f].dot(normal) < cos_flat for f in faces):
            skip("drift")
            continue
        corner = {}
        for f in faces:
            for li in loops_of[f]:
                corner.setdefault(loop_vert[li], li)
        count = {}
        for f in faces:
            vs = [loop_vert[li] for li in loops_of[f]]
            for i in range(len(vs)):
                k = tuple(sorted((vs[i], vs[(i + 1) % len(vs)])))
                count[k] = count.get(k, 0) + 1
        boundary = [k for k, c in count.items() if c == 1]
        on_b = {v for k in boundary for v in k}
        interior = [v for v in corner if v not in on_b]
        if any(g not in fset for v in interior for g in vert_faces[v]):
            skip("interior vertex used outside")
            continue
        adj = {}
        for a, b in boundary:
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
        if any(len(n) != 2 for n in adj.values()):
            skip("pinched outline")
            continue
        loops, seen = [], set()
        for start in sorted(adj):
            if start in seen:
                continue
            loop, prev, cur = [start], None, start
            seen.add(start)
            while True:
                nxt = adj[cur][0] if adj[cur][0] != prev else adj[cur][1]
                if nxt == start:
                    break
                loop.append(nxt)
                seen.add(nxt)
                prev, cur = cur, nxt
            loops.append(loop)
        tris_now = sum(len(loops_of[f]) - 2 for f in faces)
        tris_min = len(on_b) + 2 * (len(loops) - 1) - 2
        if tris_now <= tris_min:
            skip("already outline-only")
            continue
        # planar chart: the UVs are affine in position
        A = [[co[v].x, co[v].y, co[v].z, 1.0] for v in corner]
        rows = list(corner)
        import numpy as _np
        M = _np.array(A)
        Y = _np.array([[uv[corner[v]].x, uv[corner[v]].y] for v in rows])
        sol, *_ = _np.linalg.lstsq(M, Y, rcond=None)
        if _np.abs(M @ sol - Y).max() > 2e-6:
            skip("UV not affine")
            continue
        ux = Vector((1.0, 0.0, 0.0)) if abs(normal.x) < 0.9 else Vector((0.0, 1.0, 0.0))
        ux = (ux - normal * normal.dot(ux)).normalized()
        vy = normal.cross(ux)
        flat = lambda v: Vector((co[v].dot(ux) * 1000.0, co[v].dot(vy) * 1000.0))
        area = lambda L: 0.5 * sum(flat(L[i]).x * flat(L[(i + 1) % len(L)]).y - flat(L[(i + 1) % len(L)]).x * flat(L[i]).y
                                   for i in range(len(L)))
        loops.sort(key=lambda L: -abs(area(L)))
        positions, cedges, cfaces, ids = [], [], [], []
        for L in loops:
            if area(L) < 0:                         # delaunay_2d_cdt face membership expects CCW loops (holes too)
                L = L[::-1]
            start = len(positions)
            positions += [flat(v) for v in L]
            ids += L
            idx = list(range(start, len(positions)))
            cfaces.append(idx)
            cedges += [(idx[i], idx[(i + 1) % len(idx)]) for i in range(len(idx))]
        out = delaunay_2d_cdt(positions, cedges, cfaces, 1, 1e-7, True)
        pts, tris, origins, overts = out[0], out[2], out[5], out[3]
        if len(pts) != len(positions):
            skip("CDT added points")
            continue
        keep = [tuple(ids[overts[i][0]] for i in t) for t, src in zip(tris, origins)
                if 0 in src and not (set(range(1, len(loops))) & set(src))]
        if len(keep) >= tris_now:
            skip("no saving")
            continue

        def altitude(t):
            a, b, c = (co[v] for v in t)
            e = max((b - a).length, (c - b).length, (a - c).length)
            return (b - a).cross(c - a).length / max(e, 1e-12)
        old_min = min(altitude([loop_vert[li] for li in loops_of[f]][:3]) for f in faces)
        if min(altitude(t) for t in keep) < min(0.3e-3, old_min):
            skip("would add a sliver under 0.3 mm")      # r08 (H2): no new triangle narrower than 0.3 mm
            continue
        skip("rebuilt")
        new = []
        for t in keep:
            n_t = (co[t[1]] - co[t[0]]).cross(co[t[2]] - co[t[0]])
            new.append((t if n_t.dot(normal) > 0 else t[::-1], mat[faces[0]], {v: corner[v] for v in t}))
        remove |= fset
        add += new
    if not remove:
        return 0
    kept = [f for f in range(nf) if f not in remove]
    faces_out = [[loop_vert[li] for li in loops_of[f]] for f in kept] + [list(t) for t, _, _ in add]
    src_loops = [loops_of[f] for f in kept] + [[cmap[v] for v in t] for t, _, cmap in add]
    mats = [mat[f] for f in kept] + [m for _, m, _ in add]
    used = sorted({v for fv in faces_out for v in fv})
    remap = {v: i for i, v in enumerate(used)}
    new_me = bpy.data.meshes.new(me.name)
    new_me.from_pydata([tuple(co[v]) for v in used], [], [[remap[v] for v in fv] for fv in faces_out])
    for m in me.materials:
        new_me.materials.append(m)
    for poly, m_i in zip(new_me.polygons, mats):
        poly.material_index = m_i
    layer = new_me.uv_layers.new(name=uv_layer.name)
    flat_loops = [li for sl in src_loops for li in sl]
    for d, li in zip(layer.data, flat_loops):
        d.uv = uv[li]
    if sharp:
        attr = new_me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
        for e, a in zip(new_me.edges, attr.data):
            a.value = tuple(sorted((used[e.vertices[0]], used[e.vertices[1]]))) in sharp
    for poly in new_me.polygons:
        poly.use_smooth = True
    new_me.normals_split_custom_set([tuple(cn[li]) for li in flat_loops])
    old = obj.data
    obj.data = new_me
    bpy.data.meshes.remove(old)
    new_me.name = obj.name
    return sum(len(loops_of[f]) - 2 for f in remove) - len(add)


def mesh_mm(obj):
    """World positions (mm) of an object's vertices."""
    return [obj.matrix_world @ v.co / MM for v in obj.data.vertices]


def set_pivot(obj, p_mm):
    """The object's origin moved to p (mm), its mesh unmoved in the world."""
    v = Vector(p_mm) * MM
    obj.data.transform(Matrix.Translation(-v))
    obj.location = v
    obj.data.update()


def write_moving_parts(design, path):
    """r11 (C): every moving part's origin set on its pivot and moving-parts.json written: the nodes (pivot, axis, range,
    rest) and the sockets, in the Blender authoring frame (Klali's): metres, +X muzzle, +Y left, +Z up."""
    by = {o.name: o for o in bpy.context.scene.objects if o.type == "MESH"}
    m3 = lambda v: [round(c * MM, 6) for c in v]
    d3 = lambda v: [round(c, 6) for c in Vector(v).normalized()]
    box = lambda pts: (Vector([min(q[i] for q in pts) for i in range(3)]), Vector([max(q[i] for q in pts) for i in range(3)]))
    # the magazine's seat: the middle of its top end on its insertion axis (the straight run, x 70-143, out along -Z).
    # r12 (M1): the top is the feed lips' and the round's (z -1.0); x the straight run's middle
    mag = mesh_mm(by["magazine"])
    top = max(q.z for q in mag)
    seat = Vector((0.5 * ((MAG_C.x - MAG_R_REAR) + (MAG_C.x - MAG_R_FRONT)), 0.0, top))
    lo_t, hi_t = box(mesh_mm(by["trigger"]))
    trig_top = Vector(TRIGGER_TOP_M) / MM   # v0.2 (KT-1): the pivot (r13-r15: r12's origin at the blade's top)
    pin_u, pin_v = PINS[0]
    pin = Vector(((U0 - pin_u) * S, 0.0, (V0 - pin_v) * S))
    lo_a, hi_a = box(mesh_mm(by["action"]))
    act = (lo_a + hi_a) / 2
    cover = mesh_mm(by["dust_cover"])
    hinge = Vector(((min(q.x for q in cover) + max(q.x for q in cover)) / 2, DUST_HINGE[0], DUST_HINGE[1]))
    cu, cv = CHARGE_AXIS
    knob = Vector(((U0 - cu) * S, -W_UPPER, (V0 - cv) * S))
    charge_travel, charge_drop = charge_path()
    assert abs(charge_travel - CHARGE_DEAD - ACTION_HOLD_OPEN) < 1e-6     # r12 (M3): in its notch it holds the hold-open
    # sockets
    muz = mesh_mm(by["Muzzle device, jam nut and barrel"])
    muzzle = Vector((max(q.x for q in muz), 0.0, BARREL_Z))
    eject = Vector(((PORT_OPENING[0] + PORT_OPENING[2]) / 2, -W_UPPER, (PORT_OPENING[1] + PORT_OPENING[3]) / 2))
    # v0.2 (KG-22): kf.hand_socket's point, mid-depth half way down the shell, down the 22-degree axis
    hand_x, hand_z = kf.grip_world(G0_MM, kf.GRIP_DEPTH / 2, GRIP_HAND_S)
    grip_point = Vector((hand_x, 0.0, hand_z))
    grip_down = Vector((kf.GRIP_DOWN[0], 0.0, kf.GRIP_DOWN[1]))
    # v0.2 (KT-1): the finger point is F, the flat face's datum (the item's `trigger` attachment, unchanged)
    finger = Vector((TRIGGER_F[0], 0.0, TRIGGER_F[1]))
    pad = mesh_mm(by["Butt pad · rubber"])
    back_x = min(q.x for q in pad)
    face = [q for q in pad if q.x < back_x + 0.5]
    butt = Vector((back_x, 0.0, (min(q.z for q in face) + max(q.z for q in face)) / 2))
    sight_rear = Vector(((U0 - 970.0) * S, 0.0, (V0 - 190.0) * S - REAR_NOTCH[1] + 0.02 + PEEP[1]))
    sight_front = Vector(((U0 - 287.0) * S, 0.0, (V0 - 194.0) * S - 1.2))
    for name, p in (("magazine", seat), ("action", act), ("dust_cover", hinge), ("charger", knob)):
        set_pivot(by[name], p)
    # r13: the trigger's origin set to r12's exact floats (metres), so its node is r12's to the bit
    v = Vector(TRIGGER_TOP_M)
    by["trigger"].data.transform(Matrix.Translation(-v))
    by["trigger"].location = v
    by["trigger"].data.update()
    data = {
        "item": f"Klali K-24 rifle (v0.2, {VARIANT})",
        "frame": "Blender authoring frame (Klali's): metres, +X muzzle, +Y left, +Z up; angles in degrees",
        "nodes": [
            {"name": "magazine", "kind": "translate", "pivot": m3(seat), "axis": [0.0, 0.0, -1.0],
             "range": [0.0, 0.17], "rest": 0.0, "clearOfWellAt": round((top - MAG_LIP_Z) * MM, 6),
             "note": "origin at the seat: the middle of the magazine's top end (its feed lips and top round) on its "
                     "insertion axis; out along the axis"},
            {"name": "action", "kind": "translate", "pivot": m3(act), "axis": [-1.0, 0.0, 0.0],
             "range": [0.0, round(ACTION_TRAVEL * MM, 6)], "rest": 0.0, "holdOpen": round(ACTION_HOLD_OPEN * MM, 6),
             "boltFaceAtRest": m3((BOLT_FACE_X, 0.0, BARREL_Z)),
             "note": "bolt carrier group; origin at its box centre (Klali); short-stroke piston, the stroke limited by "
                     "the receiver's buffer (r05 drawing: bolt face x +140 -> +55 mech)"},
            {"name": "trigger", "kind": "rotate", "pivot": m3(trig_top), "axis": [0.0, 1.0, 0.0],
             "range": [0.0, TRIGGER_PULL_DEG], "rest": 0.0,
             "pin": {"point": m3(pin), "axis": [0.0, 1.0, 0.0], "range": [0.0, TRIGGER_PIN_DEG]},
             "note": "KT-1 (the family's controls standard): origin on the pin, the pivot F + (-3, 16) mm; a positive "
                     "angle about +Y pulls the shoe rearward, 12 deg full pull, reset back along the same arc"},
            {"name": "dust_cover", "kind": "rotate", "pivot": m3(hinge), "axis": [1.0, 0.0, 0.0],
             "range": [0.0, DUST_OPEN_DEG], "rest": 0.0, "open": DUST_OPEN_DEG,
             "note": "AR-style, hinged at its lower edge; a positive angle about +X swings its top out (-Y) and down"},
            {"name": "charger", "kind": "translate", "pivot": m3(knob),
             "path": [{"axis": [-1.0, 0.0, 0.0], "travel": round(charge_travel * MM, 6)},
                      {"axis": [0.0, 0.0, -1.0], "travel": round(charge_drop * MM, 6)}], "rest": 0.0,
             "drives": {"node": "action", "deadTravel": round(CHARGE_DEAD * MM, 6), "ratio": 1.0,
                        "heldAt": round((charge_travel - CHARGE_DEAD) * MM, 6)},
             "note": "non-reciprocating; origin at its rest point (the knob axis on the right flank); back along the "
                     "slot, then down into the hold-open notch. Its hidden hook drives the action (the carrier's key) "
                     "after deadTravel along the first path leg, one to one; down in the notch it holds the action at "
                     "heldAt, the action's holdOpen"},
        ],
        # r14 (F6): node origins Klali must take as given (its hold.pivots), not derive from the node's box: the trigger
        # hangs from r12's origin, which r13's shoe moved off the box's top centre
        "pivots": {"trigger": m3(trig_top)},
        "sockets": {
            "muzzle": {"point": m3(muzzle), "dir": [1.0, 0.0, 0.0]},
            "eject": {"point": m3(eject), "dir": d3(EJECT_DIR)},
            "grip": {"point": m3(grip_point), "down": d3(grip_down)},
            "support": {"point": m3((SUPPORT_X, 0.0, SUPPORT_Z)), "normal": [0.0, 0.0, -1.0]},
            "trigger": {"point": m3(finger)},
            "magazine": {"seat": m3(seat), "out": [0.0, 0.0, -1.0]},
            "butt": {"point": m3(butt), "dir": [-1.0, 0.0, 0.0]},
            "sightRear": {"point": m3(sight_rear)},
            "sightFront": {"point": m3(sight_front)},
        },
    }
    path.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")


def merge_objects():
    by_name = {obj.name: obj for obj in bpy.context.scene.objects if obj.type == "MESH"}
    for target, sources in MERGES:
        objs = [by_name.pop(name) for name in sources if name in by_name]
        if not objs:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objs:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        if len(objs) > 1:
            bpy.ops.object.join()
        joined = bpy.context.view_layer.objects.active
        joined.name = target
        joined.data.name = target
        by_name[target] = joined


def main(out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    out.mkdir(parents=True, exist_ok=True)
    detail = not BLOCKOUT
    palette = [material(*finish) for finish in FINISHES]
    lower, upper_group, parts, stock_group, marks = (collection(name) for name in (
        "01 Molded lower, trigger guard and grip", "02 Upper housing, muzzle and sights",
        "03 Separate visible parts", "04 Stock and butt pad", "05 Editable markings"))
    design = FrameDesign(detail)
    build_frame(design, lower, palette)
    build_heel_cap(design, lower, palette)
    build_upper(upper_group, palette, detail)
    build_muzzle(upper_group, palette, detail)
    build_sights(upper_group, palette, detail)
    build_trigger(parts, palette)
    build_magazine(parts, palette, detail)
    build_stock(stock_group, palette, detail)
    if detail:
        build_upper_hardware(upper_group, palette)
        build_controls(design, parts, palette)
        build_paddle(design, parts, palette)
        build_well_parts(parts, palette)
        build_indicator(upper_group, palette)
        build_markings(design, marks, palette)
        build_action(parts, palette)
        merge_objects()
    meshes = sorted((obj for obj in bpy.context.scene.objects if obj.type == "MESH"), key=lambda o: o.name)
    if detail:
        for obj in meshes:
            why = {}
            saved = outline_flat_faces(obj, why)
            print(f"H1 outline-only flat faces: {obj.name[:48]} -{saved} triangles {dict(sorted(why.items()))}")
    if detail:
        write_moving_parts(design, out / f"{kf.output_stem('k24', VARIANT)}-moving-parts.json")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        triangles = obj.modifiers.new("Stable tangent export triangles", "TRIANGULATE")
        triangles.min_vertices = 4
        triangles.quad_method = "BEAUTY"
        triangles.ngon_method = "BEAUTY"
        triangles.keep_custom_normals = True
        obj.select_set(True)
    prepare_display(bpy.context.scene)
    stem = "k24-blockout" if BLOCKOUT else kf.output_stem("k24", VARIANT)
    if kf.writes_blend(VARIANT):
        bpy.ops.wm.save_as_mainfile(filepath=str(out / f"{stem}.blend"))
    destination = out / f"{stem}.glb"
    bpy.ops.export_scene.gltf(filepath=str(destination), export_format="GLB", use_selection=True,
                              export_apply=True, export_yup=True, export_tangents=True,
                              export_animations=False, export_skins=False, export_cameras=False,
                              export_lights=False)
    order_materials(destination)
    graph = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in meshes:
        data = obj.evaluated_get(graph).to_mesh()
        data.calc_loop_triangles()
        total += len(data.loop_triangles)
        obj.evaluated_get(graph).to_mesh_clear()
    print(f"K-24 build: {len(meshes)} mesh objects, {total} triangles -> {destination}")


if __name__ == "__main__":
    main(Path(kf.out_dir_from_argv()).resolve())
