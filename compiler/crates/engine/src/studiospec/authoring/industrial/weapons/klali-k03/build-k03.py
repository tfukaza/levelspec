"""Build the Klali K-03 knife (concept Option C, clip-point bayonet) as an ItemSpec display prop in Blender 4.5.

blender --background --factory-startup --threads 1 --python build-k03.py -- <output-dir> [--variant y2k]

Writes <output-dir>/k03.blend, k03.glb, k03-build-report.json and k03-tangent-check.json. With --variant y2k
(the Tokyo Y2K variant of the family standard, ../README.md section 3) it writes k03-y2k.glb,
k03-y2k-build-report.json and k03-y2k-tangent-check.json and no .blend: the blade spine and ricasso bottom get an
R1.0 round instead of the 0.5 chamfer, the handle grooves become upright pills and the jimping notches pill-ended.

Governing source: concept/option-c.svg, generated from concept/src/options.mjs optionC(). Its side-view
geometry is in millimetres with x from the point (x = 0) toward the butt and y down from the spine
datum (y = 0). The outline points, radii and family constants used here are copied from that file
(and from concept/src/family.mjs and geometry.mjs); nothing is read from the concept at run time.

World: metres, Z up, point toward +X, the left flank (the concept's drawn side) toward +Y.
Origin: the index-finger position just behind the guard on the handle axis, concept (x 185, y 17),
on the centre plane. So X = (185 - x) mm, Z = (17 - y) mm, Y = half-width (mm) on the left flank.

Construction (the K-09/K-24 family methods):
- Blade, handle and butt cap are two-sided slabs: a constrained Delaunay triangulation (CDT) of the
  side outline, a half-thickness from an analytic field, both flanks plus a perimeter wall. The
  crossguard and ring are a slab in the front view with the thickness along X.
- The blade's half-thickness is the minimum of named planar or ruled fields (flat with a distal
  taper, sharpened swedge, primary saber grind, edge band, plunge, spine and ricasso chamfers). The
  creases where one field takes over are traced from the fields and become CDT constraints, so every
  crease is a mesh edge and every flat face is triangulated from its outline only.
- Edge breaks are per-vertex rounds or chamfers in the fields; shading normals are the analytic
  gradient of each face's own field (crisp creases, smooth rounds); walls carry their outline normal.
- UVs: one set, metric (0.25 m per tile), U along each part's long axis; each blade region has its
  own exact planar chart, the handle and cap a cylindrical chart around their section.
- Contacts are cut, not buried: the guard faces, the cap front face and the hardware seats are cut
  exactly where the blade, handle and hardware stand on them.
- Tangents are recomputed in the build (deterministic, UV-area weighted) and compared with the
  exporter's MikkTSpace (k03-tangent-check.json).

Revision r01 (first build, reviews/r01-coordinator-brief.md). Interpretations of the drawing, all recorded
in reviews/r01-builder-ledger.json:
- The drawn swedge is one ground plane per side that runs onto the spine (the spine flat narrows to the
  clip junction); along the clip its angle follows the drawn distal taper (0.6 mm at the point).
- The edge is a 2.6 mm (side view) band at 18 degrees a side above a 7.5-degree saber grind; the apex is
  where the two bands meet (no thinner micro-bevel). The plunge is a 45-degree face round the drawn r5 corner.
- The fuller is the drawn stepped recess with 45-degree walls (0.35 step, 0.6 floor, a uniform 0.7 land).
- Snapped to datums: the guard's lower front chamfer to the family angle; the fuller's step to a uniform
  margin; the clip/spine junction to a sharp corner (the drawn r4 blend deviates 0.19 mm).
"""

import json
import math
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import delaunay_2d_cdt

sys.dont_write_bytecode = True                       # no __pycache__ in the catalog library
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import klali_family as kf                            # noqa: E402  (the shared family standard)

VARIANT = "standard"                                 # set once in main(): "standard" or "y2k"


def y2k():
    return VARIANT == "y2k"


MM = 0.001
UV_TILE_MM = 250.0
X0, Y0 = 185.0, 17.0                 # concept (x, y) of the world origin
LEAN = 13.0 / 35.0                   # family.mjs LEAN: 20.38 degrees from vertical, top toward the point
BIG = 1.0e6

# GLB material slots (finish-oriented). Blender colours are for modeling review only.
FINISHES = (
    ("polymer-handle", (0.075, 0.076, 0.079), 0.00, 0.72),
    ("grip-panel", (0.040, 0.041, 0.043), 0.00, 0.82),
    ("blade-satin", (0.46, 0.465, 0.47), 0.90, 0.36),
    ("controls", (0.045, 0.046, 0.049), 0.30, 0.55),
    ("guard-metal", (0.105, 0.107, 0.111), 0.85, 0.42),
    ("markings-blade", (0.17, 0.172, 0.178), 0.60, 0.62),
    ("edge-band", (0.66, 0.665, 0.67), 0.95, 0.26),
    ("recess-shadow", (0.012, 0.012, 0.013), 0.00, 0.85),
    ("butt-cap", (0.088, 0.090, 0.094), 0.70, 0.50),
    ("emblem-inlay", (0.21, 0.214, 0.224), 0.10, 0.56),
)
POLY, PANEL, BLADE, CTRL, GUARD, MARK, EDGE, SHADOW, CAP, EMBLEM = range(len(FINISHES))


def finishes():
    """The review palette. Y2K: the blade reads as white ceramic and the edge band as the ceramic edge (the item's
    finish governs the delivered look; slot names and order are the same in both variants)."""
    if not y2k():
        return FINISHES
    out = list(FINISHES)
    out[BLADE] = (FINISHES[BLADE][0], tuple(kf.srgb_to_linear(kf.Y2K_WHITE_HEX)), 0.0, 0.35)
    edge = kf.Y2K_CERAMIC_EDGE
    out[EDGE] = (FINISHES[EDGE][0], tuple(edge["tint_linear"]), edge["metalness"], edge["roughness"])
    return tuple(out)


def v2(x, y):
    return Vector((float(x), float(y)))


def cross2(a, b):
    return a.x * b.y - a.y * b.x


def clamp(t, lo=0.0, hi=1.0):
    return lo if t < lo else hi if t > hi else t


# ---------------------------------------------------------------- frames

class Frame:
    """2D slab coordinates (mm) plus an offset s along the slab axis C, to world millimetres."""

    def __init__(self, origin, a, b, c):
        self.o, self.a, self.b, self.c = Vector(origin), Vector(a), Vector(b), Vector(c)

    def mm(self, p, s):
        return self.o + self.a * p[0] + self.b * p[1] + self.c * s

    def normal(self, sigma, sx, sy):
        """Outward normal of the surface s = sigma * f(p) with gradient (sx, sy) (any orthonormal frame)."""
        n = self.c * sigma - self.a * sx - self.b * sy
        return n.normalized()

    def in_plane(self, d2):
        return (self.a * d2[0] + self.b * d2[1]).normalized()


SIDE = Frame((X0, 0.0, Y0), (-1, 0, 0), (0, 0, -1), (0, 1, 0))      # side view (x, y); s toward +Y
FRONT = Frame((5.0, 0.0, Y0), (0, 1, 0), (0, 0, -1), (1, 0, 0))     # guard front view (z, y); s toward +X from x 180


# ---------------------------------------------------------------- mesh assembly

class Mesh:
    """Triangles with welded vertices, explicit corner UVs (mm) and corner normals."""

    recess = None        # r02 (topology F10): every recess-shadow triangle goes to this one node

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.cache = {}
        self.corner_uv = {}
        self.corner_n = {}
        self.features = {}
        self.dropped = 0
        self.flips = 0

    WELD = 2e-7          # metres: positions closer than this are one vertex (float32 coordinates differ by ~3e-8)

    def vert(self, co):
        """Weld by distance (not by a rounding key, which splits values straddling a cell edge)."""
        cell = (math.floor(co.x * 1e6), math.floor(co.y * 1e6), math.floor(co.z * 1e6))
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for dk in (-1, 0, 1):
                    for v in self.cache.get((cell[0] + di, cell[1] + dj, cell[2] + dk), ()):
                        if (v.co - co).length <= self.WELD:
                            return v
        found = self.bm.verts.new(co)
        self.cache.setdefault(cell, []).append(found)
        return found

    def tri(self, cos, mat, uvs, normals, feature, facing=None):
        """facing: the side the triangle must face (a slab flank's side axis, a wall's normal); otherwise the
        corner normals decide, which is ambiguous where shading normals turn far from the face."""
        if mat == SHADOW and Mesh.recess is not None and self is not Mesh.recess:
            return Mesh.recess.tri(cos, mat, uvs, normals, f"{self.name[4:]}: {feature}", facing)
        a, b, c = cos
        n = (b - a).cross(c - a)
        if n.length < 2e-12:                         # doubled area (m^2) under twice the importer's limit
            self.dropped += 1
            return None
        if n.dot(facing if facing is not None else normals[0] + normals[1] + normals[2]) < 0:
            cos, uvs, normals = [a, c, b], [uvs[0], uvs[2], uvs[1]], [normals[0], normals[2], normals[1]]
        verts = [self.vert(co) for co in cos]
        if len(set(verts)) < 3:
            self.dropped += 1
            return None
        try:
            face = self.bm.faces.new(verts)
        except ValueError:
            self.dropped += 1
            return None
        face.material_index = mat
        self.corner_uv[face] = [v2(u[0], u[1]) for u in uvs]
        self.corner_n[face] = [Vector(n).normalized() for n in normals]
        self.features[feature] = self.features.get(feature, 0) + 1
        return face

    def quad(self, cos, mat, uvs, normals, feature, facing=None):
        """Two triangles along the shorter diagonal."""
        d02 = (cos[2] - cos[0]).length
        d13 = (cos[3] - cos[1]).length
        order = ((0, 1, 2), (0, 2, 3)) if d02 <= d13 else ((0, 1, 3), (1, 2, 3))
        for t in order:
            self.tri([cos[i] for i in t], mat, [uvs[i] for i in t], [normals[i] for i in t], feature, facing)

    def margin(self, face):
        """Smallest cosine between the face's geometric normal and its corner (shading) normals."""
        n = face.normal
        return min(n.dot(c) for c in self.corner_n[face])

    def repair_folds(self, rounds=6):
        """r02 (topology F4/F5, new fold gate): a triangle whose geometric normal is more than 90 degrees from one of
        its corner normals is re-triangulated by flipping the diagonal it shares with a same-material neighbour, when
        both corners of that diagonal carry the same UV and normal on both sides and the flip leaves both new
        triangles unfolded in space and in UV."""
        bm = self.bm
        bm.normal_update()
        for _ in range(rounds):
            bad = sorted((f for f in bm.faces if self.margin(f) < 0.0), key=lambda f: tuple(f.calc_center_median()))
            if not bad:
                break
            for f in bad:
                if not f.is_valid or self.margin(f) >= 0.0:
                    continue
                best = None
                for e in sorted(f.edges, key=lambda e: tuple(e.verts[0].co) + tuple(e.verts[1].co)):
                    if len(e.link_faces) != 2:
                        continue
                    g = e.link_faces[0] if e.link_faces[1] == f else e.link_faces[1]
                    if g.material_index != f.material_index:
                        continue
                    cand = self._flip(f, g, e)
                    if cand is not None and (best is None or cand[0] > best[0]):
                        best = cand
                if best is not None and best[0] > 0.1 and best[0] > min(self.margin(f), self.margin(best[1])) + 1e-6:
                    self._apply_flip(f, *best[1:])

    def _corners(self, face):
        return {loop.vert: (uv, n) for loop, uv, n in zip(face.loops, self.corner_uv[face], self.corner_n[face])}

    def _flip(self, f, g, e):
        cf, cg = self._corners(f), self._corners(g)
        loop = next(lp for lp in f.loops if lp.edge == e)
        v0, v1 = loop.vert, loop.link_loop_next.vert
        v2 = loop.link_loop_next.link_loop_next.vert
        w = next(v for v in g.verts if v not in (v0, v1))
        for v in (v0, v1):
            if (cf[v][0] - cg[v][0]).length > 1e-6 or cf[v][1].dot(cg[v][1]) < 0.99999:
                return None
        data = dict(cf)
        data[w] = cg[w]
        side = f.normal + g.normal
        uv_area = lambda a, b, c: cross2(data[b][0] - data[a][0], data[c][0] - data[a][0])
        sign = uv_area(*[lp.vert for lp in f.loops])
        worst = 1.0
        for tri in ((v0, w, v2), (w, v1, v2)):
            n = (tri[1].co - tri[0].co).cross(tri[2].co - tri[0].co)
            if n.length < 2e-12 or n.dot(side) <= 0.0 or uv_area(*tri) * sign <= 0.0:
                return None
            n = n.normalized()
            worst = min(worst, min(n.dot(data[v][1]) for v in tri))
        return worst, g, e, (v0, w, v2), (w, v1, v2), data

    def _apply_flip(self, f, g, e, t1, t2, data):
        mat = f.material_index
        for face in (f, g):
            self.corner_uv.pop(face)
            self.corner_n.pop(face)
            self.bm.faces.remove(face)
        if e.is_valid and not e.link_faces:
            self.bm.edges.remove(e)
        for tri in (t1, t2):
            face = self.bm.faces.new(tri)
            face.material_index = mat
            face.normal_update()
            self.corner_uv[face] = [data[v][0] for v in tri]
            self.corner_n[face] = [data[v][1] for v in tri]
        self.flips += 1

    def finish(self, collection, palette):
        self.repair_folds()
        bm = self.bm
        open_edges = sum(1 for e in bm.edges if len(e.link_faces) == 1)
        nonmanifold = sum(1 for e in bm.edges if len(e.link_faces) > 2)
        layer = bm.loops.layers.uv.new("Lengthwise finish")
        normals = []
        for face in bm.faces:
            face.smooth = True
            for loop, uv, n in zip(face.loops, self.corner_uv[face], self.corner_n[face]):
                loop[layer].uv = (0.5 + uv.x / UV_TILE_MM, 0.5 + uv.y / UV_TILE_MM)
                normals.append(n)
        used = sorted({f.material_index for f in bm.faces})
        for f in bm.faces:
            f.material_index = used.index(f.material_index)
        data = bpy.data.meshes.new(self.name)
        bm.to_mesh(data)
        bm.free()
        data.normals_split_custom_set(normals)
        for index in used:
            data.materials.append(palette[index])
        obj = bpy.data.objects.new(self.name, data)
        collection.objects.link(obj)
        obj["k03_open_edges"] = open_edges
        obj["k03_nonmanifold_edges"] = nonmanifold
        obj["k03_features"] = json.dumps(dict(sorted(self.features.items())))
        obj["k03_fold_flips"] = self.flips
        return obj


# ---------------------------------------------------------------- 2D geometry

def signed_area(loop):
    return 0.5 * sum(a.x * b.y - b.x * a.y for a, b in zip(loop, loop[1:] + loop[:1]))


def contains(p, loop):
    inside = False
    n = len(loop)
    for i in range(n):
        a, b = loop[i], loop[(i + 1) % n]
        if (a.y > p.y) != (b.y > p.y) and p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y):
            inside = not inside
    return inside


def dedupe(points, closed=True, tol=1e-6):
    out = []
    for p in points:
        if not out or (p - out[-1]).length > tol:
            out.append(p)
    if closed and len(out) > 2 and (out[0] - out[-1]).length <= tol:
        out.pop()
    return out


def bezier3(p0, p1, p2, p3, n):
    p0, p1, p2, p3 = (v2(*q) for q in (p0, p1, p2, p3))
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1.0 - t
        pts.append(p0 * (u * u * u) + p1 * (3 * u * u * t) + p2 * (3 * u * t * t) + p3 * (t * t * t))
    return pts


# r02 (topology F9): every arc vertex remembers its circle, so a wall or round that meets a flat tangentially takes
# the exact radial normal at the tangent point instead of the average of the flat's and the first chord's normals
# (which tilted flat faces by a quarter of the arc step). SHARP_POINTS are outline corners that must stay split.
ARC_REG = {}
SHARP_POINTS = set()


def _reg_key(p):
    return (round(p.x, 5), round(p.y, 5))


def _bucket(x, y):
    return (math.floor(x * 1000.0), math.floor(y * 1000.0))


def register_arc_point(p, c, r):
    """Points are found again within 2e-4 mm (outline points come back from the CDT as float32 neighbours)."""
    ARC_REG.setdefault(_bucket(p.x, p.y), []).append((float(p.x), float(p.y), float(c[0]), float(c[1]), float(r)))


def arc_entries(p):
    bx, by = _bucket(p.x, p.y)
    out = []
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            for px, py, cx, cy, r in ARC_REG.get((bx + i, by + j), ()):
                if abs(px - p.x) < 2e-4 and abs(py - p.y) < 2e-4 and (cx, cy, r) not in out:
                    out.append((cx, cy, r))
    return out


def register_mirror(points):
    """Register the x-mirror of already registered points (a mirrored outline half)."""
    for q in points:
        mirrored = v2(-q.x, q.y)
        for cx, cy, r in arc_entries(q):
            if (float(-cx), float(cy), float(r)) not in arc_entries(mirrored):   # points on the axis mirror onto themselves
                register_arc_point(mirrored, (-cx, cy), r)


def arc_normal(p, neighbours):
    """Radial unit vector of an arc registered at p, or None. The neighbours may be CDT crossings on a chord rather
    than arc points, so they only choose between circles: the one whose radial lies closest to the neighbours' own
    average segment normal (tangent circles share it anyway)."""
    found = arc_entries(p)
    if not found:
        return None
    a, b = neighbours
    t = (b - a)
    ref = v2(t.y, -t.x).normalized() if t.length > 1e-12 else None
    best = None
    for cx, cy, r in found:
        n = (p - v2(cx, cy)) / r
        score = abs(n.dot(ref)) if ref is not None else 1.0
        if best is None or score > best[0]:
            best = (score, n)
    return best[1]


def arc(c, r, a0, a1, step_deg=10.0):
    """Circular arc (degrees, y-down frame), both ends included."""
    n = max(1, math.ceil(abs(a1 - a0) / step_deg - 1e-9))
    pts = [v2(c[0] + r * math.cos(math.radians(a0 + (a1 - a0) * k / n)),
              c[1] + r * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]
    for q in pts:
        register_arc_point(q, c, r)
    return pts


def corner_arc(p, d1, d2, t, step_deg=10.0, radius=None):
    """Arc replacing the corner at p between incoming direction d1 and outgoing d2, with tangent length t
    (as concept rp()) or a given radius."""
    turn = math.atan2(cross2(d1, d2), d1.dot(d2))
    if abs(turn) < 1e-7:
        return [p.copy()]
    if radius is not None:
        t = radius * math.tan(abs(turn) / 2)
    r = t / math.tan(abs(turn) / 2)
    s = p - d1 * t
    left = v2(-d1.y, d1.x)
    c = s + left * (r if turn > 0 else -r)
    a0 = math.degrees(math.atan2(s.y - c.y, s.x - c.x))
    return arc(c, r, a0, a0 + math.degrees(turn), step_deg)


def fillet(points, closed=True, step_deg=10.0, use_radius=False):
    """Polygon with circular-arc corners; points are (x, y[, t]) where t is the corner's tangent length
    (concept rp() convention) or, with use_radius, its radius."""
    pts = [(v2(p[0], p[1]), (p[2] if len(p) > 2 else 0.0)) for p in points]
    n = len(pts)
    out = []
    for i, (p, t) in enumerate(pts):
        if t <= 0 or (not closed and (i == 0 or i == n - 1)):
            out.append(p.copy())
            continue
        a, b = pts[i - 1][0], pts[(i + 1) % n][0]
        d1, d2 = (p - a), (b - p)
        la, lb = d1.length, d2.length
        d1.normalize()
        d2.normalize()
        if use_radius:
            out.extend(corner_arc(p, d1, d2, 0.0, step_deg, radius=t))
        else:
            out.extend(corner_arc(p, d1, d2, min(t, la / 2, lb / 2), step_deg))
    return dedupe(out, closed)


def resample(points, max_len, closed=False):
    """Subdivide segments longer than max_len(midpoint) (a number or a function)."""
    f = max_len if callable(max_len) else (lambda m, L=max_len: L)
    out = []
    n = len(points)
    m = n if closed else n - 1
    for i in range(m):
        a, b = points[i], points[(i + 1) % n]
        k = max(1, math.ceil((b - a).length / f((a + b) / 2) - 1e-9))
        out.extend(a.lerp(b, j / k) for j in range(k))
    if not closed:
        out.append(points[-1].copy())
    return out


def offset_loop(loop, dist):
    """Miter offset of a closed loop; positive distances move inward."""
    ccw = signed_area(loop) > 0
    n = len(loop)
    dists = dist if isinstance(dist, (list, tuple)) else [dist] * n
    out = []
    for i, p in enumerate(loop):
        normals = []
        for a, b in ((loop[i - 1], p), (p, loop[(i + 1) % n])):
            t = (b - a).normalized()
            normals.append(v2(-t.y, t.x) if ccw else v2(t.y, -t.x))
        m = normals[0] + normals[1]
        m = m.normalized() if m.length > 1e-9 else normals[0]
        out.append(p + m * (dists[i] / max(0.3, m.dot(normals[0]))))
    return out


def obround(cx, cy, w, h, seg=12):
    """Obround (stadium) with semicircular ends, long axis along x."""
    r = h / 2
    pts = arc((cx + w / 2 - r, cy), r, -90, 90, 180 / seg) + arc((cx - w / 2 + r, cy), r, 90, 270, 180 / seg)
    return dedupe(pts)


def hexagon(cx, cy, r):
    """Flat-topped hexagon (vertices on the x axis): flats parallel to the handle axis."""
    return [v2(cx + r * math.cos(math.pi / 3 * k), cy + r * math.sin(math.pi / 3 * k)) for k in range(6)]


def circle(c, r, count, phase=0.0):
    return [v2(c[0] + r * math.cos(phase + math.tau * k / count), c[1] + r * math.sin(phase + math.tau * k / count))
            for k in range(count)]


def arc_length(points):
    return sum((b - a).length for a, b in zip(points, points[1:]))


def point_at_length(points, s):
    acc = 0.0
    for a, b in zip(points, points[1:]):
        L = (b - a).length
        if acc + L >= s:
            return a.lerp(b, (s - acc) / L if L > 0 else 0.0)
        acc += L
    return points[-1].copy()


def simplify_dp(points, tol):
    if len(points) < 3:
        return list(points)
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        a, b = points[i], points[j]
        d = b - a
        L = d.length
        best, idx = -1.0, -1
        for k in range(i + 1, j):
            q = points[k] - a
            dist = abs(cross2(d, q)) / L if L > 1e-12 else q.length
            if dist > best:
                best, idx = dist, k
        if idx >= 0 and best > tol:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [p for p, k in zip(points, keep) if k]


class SegIndex:
    """Nearest-segment queries over polylines (mm), with signed distance (positive on the left)."""

    def __init__(self, polylines, cell=2.0):
        self.cell = cell
        self.segs = []
        self.grid = {}
        for pts, closed in polylines:
            n = len(pts)
            m = n if closed else n - 1
            first = len(self.segs)
            for k in range(m):
                a, b = pts[k], pts[(k + 1) % n]
                d = b - a
                L2 = d.length_squared
                if L2 < 1e-18:
                    continue
                self.segs.append([a, d, 1.0 / L2, v2(-d.y, d.x) / math.sqrt(L2), None, None])
            last = len(self.segs) - 1
            for k in range(first, last + 1):
                self.segs[k][4] = k - 1 if k > first else (last if closed else None)
                self.segs[k][5] = k + 1 if k < last else (first if closed else None)
        lo = [1e18, 1e18]
        hi = [-1e18, -1e18]
        for idx, (a, d, _, _, _, _) in enumerate(self.segs):
            x0, x1 = sorted((a.x, a.x + d.x))
            y0, y1 = sorted((a.y, a.y + d.y))
            lo = [min(lo[0], x0), min(lo[1], y0)]
            hi = [max(hi[0], x1), max(hi[1], y1)]
            for i in range(int(math.floor(x0 / cell)), int(math.floor(x1 / cell)) + 1):
                for j in range(int(math.floor(y0 / cell)), int(math.floor(y1 / cell)) + 1):
                    self.grid.setdefault((i, j), []).append(idx)
        self.lo, self.hi = lo, hi

    def query(self, p):
        ci, cj = int(math.floor(p.x / self.cell)), int(math.floor(p.y / self.cell))
        best = (1e36, -1, 0.0)
        span = int(max(abs(p.x - self.lo[0]), abs(p.x - self.hi[0]), abs(p.y - self.lo[1]),
                       abs(p.y - self.hi[1])) / self.cell) + 2
        r = 0
        while r <= span:
            if r == 0:
                cells = [(ci, cj)]
            else:
                cells = [(ci + i, cj - r) for i in range(-r, r + 1)] + [(ci + i, cj + r) for i in range(-r, r + 1)]
                cells += [(ci - r, cj + j) for j in range(-r + 1, r)] + [(ci + r, cj + j) for j in range(-r + 1, r)]
            for cell in cells:
                for s in self.grid.get(cell, ()):
                    a, d, inv = self.segs[s][0], self.segs[s][1], self.segs[s][2]
                    t = (p - a).dot(d) * inv
                    t = 0.0 if t < 0.0 else 1.0 if t > 1.0 else t
                    q = (p - a - d * t).length_squared
                    if q < best[0]:
                        best = (q, s, t)
            if best[1] >= 0 and math.sqrt(best[0]) <= r * self.cell:
                break
            r += 1
        return math.sqrt(best[0]), best[1], best[2]

    def foot(self, p):
        d, s, t = self.query(p)
        a, dd = self.segs[s][0], self.segs[s][1]
        return d, a + dd * t, s, t

    def normal_at(self, s, t):
        seg = self.segs[s]
        n = seg[3]
        other = None
        if t <= 1e-9 and seg[4] is not None:
            other = self.segs[seg[4]]
            p, nbrs = seg[0], (other[0], seg[0] + seg[1])
        elif t >= 1 - 1e-9 and seg[5] is not None:
            other = self.segs[seg[5]]
            p, nbrs = seg[0] + seg[1], (seg[0], other[0] + other[1])
        if other is not None:
            avg = (n + other[3]).normalized()
            radial = arc_normal(p, nbrs)
            n = avg if radial is None else (radial if radial.dot(avg) > 0 else -radial)
        return n

    def signed(self, p):
        d, foot, s, t = self.foot(p)
        n = self.normal_at(s, t)
        return d if (p - foot).dot(n) >= 0 else -d


def cdt(outer, holes=(), constraints=(), steiner=(), eps=1e-4):
    """Constrained triangulation of a region; CCW triangles (x, y) of the kept points."""
    positions, edges, faces = [], [], []
    for loop in [outer, *holes]:
        if signed_area(loop) < 0:
            loop = loop[::-1]
        start = len(positions)
        positions.extend(v2(p.x, p.y) for p in loop)
        idx = list(range(start, len(positions)))
        faces.append(idx)
        edges.extend((idx[k], idx[(k + 1) % len(idx)]) for k in range(len(idx)))
    for line, closed in constraints:
        if len(line) < 2:
            continue
        start = len(positions)
        positions.extend(v2(p.x, p.y) for p in line)
        n = len(line)
        edges.extend((start + k, start + (k + 1) % n) for k in range(n if closed else n - 1))
    positions.extend(v2(p.x, p.y) for p in steiner)
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 1, eps, True)
    hole_ids = set(range(1, 1 + len(holes)))
    kept = [tuple(t) for t, src in zip(tris, origins) if 0 in src and not (hole_ids & set(src))]
    used = sorted({i for t in kept for i in t})
    remap = {i: k for k, i in enumerate(used)}
    pts = [v2(points[i][0], points[i][1]) for i in used]
    out = []
    for t in kept:
        a, b, c = (remap[i] for i in t)
        if cross2(pts[b] - pts[a], pts[c] - pts[a]) < 0:
            b, c = c, b
        out.append((a, b, c))
    return pts, out


def boundary_loops(tris):
    """Ordered boundary loops of CCW triangles (interior on the left)."""
    directed = {}
    for t in tris:
        for a, b in zip(t, t[1:] + t[:1]):
            if (b, a) in directed:
                del directed[(b, a)]
            else:
                directed[(a, b)] = True
    nxt = {}
    for a, b in directed:
        nxt.setdefault(a, []).append(b)
    loops = []
    for start in sorted(nxt):
        while nxt.get(start):
            loop = [start]
            cur = nxt[start].pop()
            while cur != start:
                loop.append(cur)
                cur = nxt[cur].pop()
            loops.append(loop)
    return loops


# ---------------------------------------------------------------- slab builder

def outline_normals(pts, smooth_deg):
    """Per-segment outward normals of a CCW-interior loop (interior on the left) and smoothed vertex normals."""
    n = len(pts)
    seg_n = []
    for k in range(n):
        d = (pts[(k + 1) % n] - pts[k]).normalized()
        seg_n.append(v2(d.y, -d.x))
    limit = math.cos(math.radians(smooth_deg))
    vert = []
    for k in range(n):
        a, b = seg_n[k - 1], seg_n[k]
        if a.dot(b) <= limit or any((pts[k] - v2(*q)).length < 2e-4 for q in SHARP_POINTS):
            vert.append(None)
            continue
        avg = (a + b).normalized()
        radial = arc_normal(pts[k], (pts[k - 1], pts[(k + 1) % n]))
        vert.append(avg if radial is None else (radial if radial.dot(avg) > 0 else -radial))
    return seg_n, vert


def build_slab(mesh, frame, outer, holes, shared, sides, wall_spec, feature, smooth_deg=25.0, eps=2e-3):
    """Two-sided slab. Each side dict: sigma, value(p) -> offset (mm), label(p), normal(p, label, centroid),
    uv(p, label, P_mm), material(centroid, label, pocket) -> slot or None (cutout), constraints, pockets
    (outer to inner: loop, depth, wall, wall_feature). wall_spec(a, b) -> None (open) or a dict with mat,
    feature and optional gap(p) and uv(p, s, half, arclen, P_mm). Returns the outline loops (2D)."""
    result = {}
    for side in sides:
        sigma = side["sigma"]
        cons = list(shared) + list(side.get("constraints", ()))
        pts, tris = cdt(outer, holes, cons, side.get("steiner", ()), eps)
        result[sigma] = (pts, tris)
        values = [side["value"](p) for p in pts]
        pockets = side.get("pockets", ())
        inside_sets = [set() for _ in pockets]
        depth_of = []
        for ti, t in enumerate(tris):
            c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
            depth, pocket = 0.0, None
            for k, pk in enumerate(pockets):
                if contains(c, pk["loop"]):
                    depth += pk["depth"]
                    pocket = pk
                    inside_sets[k].add(ti)
            depth_of.append(depth)
            lab = side["label"](c)
            mat = side["material"](c, lab, pocket)
            if mat is None:
                continue
            cos, uvs, nrm = [], [], []
            for i in t:
                P = frame.mm(pts[i], sigma * (values[i] - depth))
                cos.append(P * MM)
                nrm.append(side["normal"](pts[i], lab, c))
                uvs.append(side["uv"](pts[i], lab, P))
            mesh.tri(cos, mat, uvs, nrm, side.get("feature_of", lambda c, l, pk: feature)(c, lab, pocket), facing=frame.c * sigma)
        # pocket walls: along the boundary of each pocket's triangles, facing into the pocket
        for k, pk in enumerate(pockets):
            members = [tris[ti] for ti in sorted(inside_sets[k])]
            outer_depth = sum(q["depth"] for q in pockets[:k] if q.get("parent_of") and k in q["parent_of"])
            for loop in boundary_loops(members):
                lp = [pts[i] for i in loop]
                seg_n, vert_n = outline_normals(lp, smooth_deg)
                n = len(lp)
                acc = [0.0]
                for j in range(n):
                    acc.append(acc[-1] + (lp[(j + 1) % n] - lp[j]).length)
                for j in range(n):
                    ia, ib = loop[j], loop[(j + 1) % n]
                    a, b = lp[j], lp[(j + 1) % n]
                    na = vert_n[j] if vert_n[j] is not None else seg_n[j]
                    nb = vert_n[(j + 1) % n] if vert_n[(j + 1) % n] is not None else seg_n[j]
                    # inward (into the pocket) = minus the region's outward normal
                    wa, wb = frame.in_plane(-na), frame.in_plane(-nb)
                    sa, sb = values[ia] - outer_depth, values[ib] - outer_depth
                    d = pk["depth"]
                    cos = [frame.mm(a, sigma * sa), frame.mm(b, sigma * sb), frame.mm(b, sigma * (sb - d)),
                           frame.mm(a, sigma * (sa - d))]
                    uvs = [(acc[j], 0.0), (acc[j + 1], 0.0), (acc[j + 1], -d), (acc[j], -d)]
                    mesh.quad([q * MM for q in cos], pk["wall"], uvs, [wa, wb, wb, wa], pk.get("wall_feature", feature), facing=wa + wb)
    # outline walls from the first side's triangulation (both sides share the outline)
    pts, tris = result[sides[0]["sigma"]]
    loops = boundary_loops(tris)
    other = result[sides[-1]["sigma"]]
    key = lambda q: (round(q.x * 1e5), round(q.y * 1e5))
    mine = sorted(key(pts[i]) for lp in loops for i in lp)
    theirs = sorted(key(other[0][i]) for lp in boundary_loops(other[1]) for i in lp)
    if mine != theirs:
        raise ValueError(f"{mesh.name}: the two sides' outlines differ ({len(mine)} vs {len(theirs)} vertices)")
    by_sigma = {side["sigma"]: side for side in sides}
    out_loops = []
    for loop in loops:
        lp = [pts[i] for i in loop]
        out_loops.append(lp)
        seg_n, vert_n = outline_normals(lp, smooth_deg)
        n = len(lp)
        acc = [0.0]
        for j in range(n):
            acc.append(acc[-1] + (lp[(j + 1) % n] - lp[j]).length)
        for j in range(n):
            a, b = lp[j], lp[(j + 1) % n]
            spec = wall_spec(a, b)
            if spec is None:
                continue
            na = vert_n[j] if vert_n[j] is not None else seg_n[j]
            nb = vert_n[(j + 1) % n] if vert_n[(j + 1) % n] is not None else seg_n[j]
            wa, wb = frame.in_plane(na), frame.in_plane(nb)
            tangent = frame.in_plane(b - a)
            k_sign = 1.0 if tangent.cross(frame.c).dot(wa) > 0 else -1.0
            gap = spec.get("gap", lambda p: 0.0)
            for sigma in (1, -1):
                side = by_sigma.get(sigma, sides[0])
                ha, hb = side["value"](a), side["value"](b)
                ga, gb = gap(a), gap(b)
                if ha <= ga + 1e-9 and hb <= gb + 1e-9:
                    continue
                ha, hb = max(ha, ga), max(hb, gb)
                rim = spec.get("min_rim", 0.0)             # no sliver rim: under this the part closes on its gap edge
                if ha - ga < rim and hb - gb < rim:
                    continue
                ha = ga if ha - ga < rim else ha
                hb = gb if hb - gb < rim else hb
                # each end's column: the gap edge, split heights at that vertex (where a neighbouring part
                # meets it, so no T-junction), the rim; the two columns are joined as a ladder of triangles
                cuts = spec.get("splits_at", lambda p: ())
                col_a = [ga] + [s for s in sorted(cuts(a)) if ga + 1e-9 < s < ha - 1e-9] + ([ha] if ha > ga + 1e-9 else [])
                col_b = [gb] + [s for s in sorted(cuts(b)) if gb + 1e-9 < s < hb - 1e-9] + ([hb] if hb > gb + 1e-9 else [])

                def corner(p, s, i):
                    P = frame.mm(p, sigma * s)
                    uv = spec["uv"](p, sigma * s, sigma, acc[i], P) if "uv" in spec else (acc[i], k_sign * sigma * s)
                    return P * MM, uv

                ia = ib = 0
                fa = lambda i: (col_a[i] - ga) / max(1e-12, ha - ga)
                fb = lambda i: (col_b[i] - gb) / max(1e-12, hb - gb)
                while ia < len(col_a) - 1 or ib < len(col_b) - 1:
                    step_a = ib == len(col_b) - 1 or (ia < len(col_a) - 1 and fa(ia + 1) <= fb(ib + 1))
                    if step_a:
                        pts3 = [corner(a, col_a[ia], j), corner(b, col_b[ib], j + 1), corner(a, col_a[ia + 1], j)]
                        nrm = [wa, wb, wa]
                        ia += 1
                    else:
                        pts3 = [corner(a, col_a[ia], j), corner(b, col_b[ib], j + 1), corner(b, col_b[ib + 1], j + 1)]
                        nrm = [wa, wb, wb]
                        ib += 1
                    mesh.tri([q[0] for q in pts3], spec["mat"], [q[1] for q in pts3], nrm, spec.get("feature", feature), facing=wa + wb)
    return out_loops


# ---------------------------------------------------------------- crease tracing

def trace_creases(label_at, outline, x0, x1, y0, y1, step=0.2, margin=0.6, junction_fields=None):
    """Polylines where the argmin field label changes, found on a grid and refined by bisection."""
    nx = int(math.ceil((x1 - x0) / step)) + 1
    ny = int(math.ceil((y1 - y0) / step)) + 1
    xs = [x0 + (i + 0.371) * step for i in range(nx)]
    ys = [y0 + (j + 0.529) * step for j in range(ny)]
    inside = [[False] * nx for _ in range(ny)]
    segs = list(zip(outline, outline[1:] + outline[:1]))
    for j, y in enumerate(ys):
        cuts = sorted(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y) for a, b in segs if (a.y > y) != (b.y > y))
        for k in range(0, len(cuts) - 1, 2):
            i0 = max(0, int(math.ceil((cuts[k] - x0) / step - 0.371)))
            i1 = min(nx - 1, int(math.floor((cuts[k + 1] - x0) / step - 0.371)))
            for i in range(i0, i1 + 1):
                inside[j][i] = True
    r = int(math.ceil(margin / step))
    rows = [[any(row[max(0, i - r):i + r + 1]) for i in range(nx)] for row in inside]
    active = [[any(rows[jj][i] for jj in range(max(0, j - r), min(ny, j + r + 1))) for i in range(nx)] for j in range(ny)]
    labels = [[label_at(v2(xs[i], ys[j])) if active[j][i] else None for i in range(nx)] for j in range(ny)]
    cache = {}

    def crossing(key, p, q, la):
        found = cache.get(key)
        if found is None:
            lo, hi = 0.0, 1.0
            for _ in range(24):
                mid = 0.5 * (lo + hi)
                if label_at(p.lerp(q, mid)) == la:
                    lo = mid
                else:
                    hi = mid
            found = p.lerp(q, 0.5 * (lo + hi))
            cache[key] = found
        return found

    segments = []
    for j in range(ny - 1):
        for i in range(nx - 1):
            corners = ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))
            labs = [labels[cj][ci] for ci, cj in corners]
            if None in labs or (labs[0] == labs[1] == labs[2] == labs[3]):
                continue
            pts = [v2(xs[ci], ys[cj]) for ci, cj in corners]
            keys = (("h", i, j), ("v", i + 1, j), ("h", i, j + 1), ("v", i, j))
            found = []
            for e in range(4):
                a, b = e, (e + 1) % 4
                if labs[a] != labs[b]:
                    if e < 2:
                        found.append(crossing(keys[e], pts[a], pts[b], labs[a]))
                    else:                          # shared edges are keyed in a fixed direction
                        found.append(crossing(keys[e], pts[b], pts[a], labs[b]))
            distinct = sorted(set(labs))
            if len(found) == 2:
                segments.append((found[0], found[1]))
            elif len(found) >= 3 and len(distinct) >= 3 and junction_fields is not None:
                c = sum(pts, v2(0, 0)) / 4
                f = junction_fields
                la, lb, lc = distinct[:3]
                p = c.copy()
                for _ in range(10):
                    h = 1e-4
                    F = lambda q: (f(la, q) - f(lb, q), f(la, q) - f(lc, q))
                    f0 = F(p)
                    fx = F(p + v2(h, 0))
                    fy = F(p + v2(0, h))
                    j11, j12 = (fx[0] - f0[0]) / h, (fy[0] - f0[0]) / h
                    j21, j22 = (fx[1] - f0[1]) / h, (fy[1] - f0[1]) / h
                    det = j11 * j22 - j12 * j21
                    if abs(det) < 1e-12:
                        break
                    p = p - v2((j22 * f0[0] - j12 * f0[1]) / det, (-j21 * f0[0] + j11 * f0[1]) / det)
                if (p - c).length > 2 * step:
                    p = sum(found, v2(0, 0)) / len(found)
                for q in found:
                    segments.append((q, p))
            elif len(found) >= 2:
                segments.append((found[0], found[1]))
                if len(found) == 4:
                    segments.append((found[2], found[3]))
    # chain
    key = lambda q: (round(q.x * 1e6), round(q.y * 1e6))
    adj, pos = {}, {}
    for a, b in segments:
        ka, kb = key(a), key(b)
        if ka == kb:
            continue
        pos[ka], pos[kb] = a, b
        adj.setdefault(ka, []).append(kb)
        adj.setdefault(kb, []).append(ka)
    seen = set()
    chains = []

    def walk(s, nb):
        chain = [s]
        prev, cur = s, nb
        seen.add((min(s, nb), max(s, nb)))
        while True:
            chain.append(cur)
            if len(adj[cur]) != 2:
                break
            nxt = adj[cur][0] if adj[cur][0] != prev else adj[cur][1]
            e = (min(cur, nxt), max(cur, nxt))
            if e in seen:
                break
            seen.add(e)
            prev, cur = cur, nxt
        return [pos[k] for k in chain]

    for s in sorted(k for k, v in adj.items() if len(v) != 2):
        for nb in adj[s]:
            if (min(s, nb), max(s, nb)) not in seen:
                chains.append(walk(s, nb))
    for s in sorted(adj):
        for nb in adj[s]:
            if (min(s, nb), max(s, nb)) not in seen:
                chains.append(walk(s, nb))
    return chains


# ================================================================ the blade

T_FULL, T_TIP, TAPER_X = 2.75, 0.6, 62.0       # 5.5 mm stock; concept spine view: 0.6 at the point, full from x 62
SHOULDER, BAND = 0.85, 2.6                      # edge-band top (half-thickness) and the concept's 2.6 mm band
BAND_SLOPE = SHOULDER / BAND
GRIND_Y, EDGE_Y = 17.0, 34.0                    # concept grind line 17 mm below the spine; edge 34 mm
SPINE_BREAK = 0.5                               # 45-degree spine and ricasso-bottom chamfers (concept highlight at y 0.4)
PLUNGE_X, PLUNGE_R, PLUNGE_BAND = 157.0, 5.0, 1.0   # drawn plunge line x 157 with its r5 corner; r02: a 1 mm band
CLIP_A, CLIP_B = v2(0.0, 12.0), v2(62.0, 0.0)   # straight 11-degree clip
SHARP_POINTS.add(_reg_key(CLIP_B))              # D3: the clip meets the spine on a crease (topology F9)
CLIP_DIR = (CLIP_B - CLIP_A).normalized()
CLIP_N = v2(-CLIP_DIR.y, CLIP_DIR.x)            # into the blade
SWEDGE_W = (v2(0.6, 15.14) - CLIP_A).dot(CLIP_N)   # concept swedge band, perpendicular to the clip (3.197 mm)
JIMPING = (150.0, 6, 3.0, 1.2, 1.5)             # x0, count, pitch, depth, width (concept jimping(150, 6))
GRIND_SLOPE = (T_FULL - SHOULDER) / (EDGE_Y - BAND - GRIND_Y)
FULLER_OUT = (73.0, 5.8, 148.5, 13.7)           # concept rr(73, 5.8, 75.5, 7.9, 3.95)
FULLER_STEP = 0.7                               # uniform step land (concept inner rr: 1.0 / 0.5 at the ends, 0.7 at the sides)
FULLER_DEPTHS = (0.35, 0.60)                    # step, then floor: 0.95 mm a side, 3.6 mm web

BELLY = bezier3((58, 34), (22, 34), (5, 27), (0, 12), 120)           # concept belly bez([58,34],[22,34],[5,27],tip)
GRIND_TIP = bezier3((40, 17), (20, 17), (6, 15), (-1, 12), 80)        # concept grind line toward the point
EDGE_POLY = [v2(260, 34), v2(58, 34)] + BELLY[1:]
GRIND_POLY = GRIND_TIP[::-1] + [v2(260, 17)]
EDGE_IDX = SegIndex([(EDGE_POLY, False)], cell=4.0)
GRIND_IDX = SegIndex([(GRIND_POLY, False)], cell=4.0)
PLUNGE_C = v2(PLUNGE_X - PLUNGE_R, 17.0 + PLUNGE_R)        # centre of the drawn r5 corner (152, 22)
PLUNGE_RI = PLUNGE_R - PLUNGE_BAND                          # the crease: x 156 below y 22, an r4 arc above


def plunge_param(p):
    """(t, q, along): t = 0 on the crease (x 156 / r4 arc) and 1 on the drawn plunge line (x 157 / r5 arc), q the
    crease point the ruled line through p starts from, along = distance up the crease from the edge (y 34)."""
    if p.y >= PLUNGE_C.y:
        return p.x - (PLUNGE_X - PLUNGE_BAND), v2(PLUNGE_X - PLUNGE_BAND, p.y), EDGE_Y - p.y
    d = p - PLUNGE_C
    r = max(d.length, 1e-9)
    ang = math.atan2(-d.y, d.x)
    return r - PLUNGE_RI, PLUNGE_C + d * (PLUNGE_RI / r), (EDGE_Y - PLUNGE_C.y) + (PLUNGE_R - PLUNGE_BAND / 2) * ang


def plunge_field(p):
    """Mechanism F2: the plunge is ruled between the crease, where it meets the grind or edge band, and the drawn
    plunge line at full thickness, so its side-view width is a constant 1.0 mm (slope ~32 deg at y 22, 70 deg at
    the apex). Above the corner's centre it fades: the ruled lines there lie in the grind plane."""
    t, q, _ = plunge_param(p)
    de = EDGE_IDX.query(q)[0]
    hq = max(0.0, min(grind_value(q, T_FULL, de), BAND_SLOPE * de))
    return hq + t * (T_FULL - hq) / PLUNGE_BAND


def plunge_active(p):
    return (p.y >= PLUNGE_C.y or p.x >= PLUNGE_C.x) and plunge_param(p)[0] >= 0.0


def taper(x):
    if x >= TAPER_X:
        return T_FULL
    u = (TAPER_X - x) / TAPER_X
    return T_FULL - (T_FULL - T_TIP) * u * u


# Y2K (family README section 3): the 0.5 spine and ricasso-bottom chamfers become a true R1.0 round. The round is
# split into SPINE_ROUND_ROWS bands at equal angles ("chamfer", "chamfer~1", ...), so the crease tracer puts a mesh
# row on each band line and every row vertex lies on the circle; the shading normal is the round's own gradient.
SPINE_ROUND = kf.Y2K_ROUNDS["k03"]["blade spine and ricasso"][0]
SPINE_ROUND_ROWS = 3                                # 30-degree rows, as the handle's rounds use 15 on R8 / R9


def spine_round(d):
    """Y2K half-thickness at distance d (mm) in from the spine (or the ricasso bottom): a quarter circle of radius
    SPINE_ROUND tangent to the flat at d = R, vertical at d = 0; above the flat beyond R so it never wins there."""
    R = SPINE_ROUND
    d = max(d, 0.0)
    if d >= R:
        return T_FULL + (d - R)
    return T_FULL - R + math.sqrt(max(0.0, R * R - (R - d) ** 2))


def spine_round_label(base, d):
    """Band label of the round at distance d: base for the outermost band, base~k further in."""
    for k in range(1, SPINE_ROUND_ROWS):
        if d < SPINE_ROUND * (1.0 - math.cos(math.radians(90.0 * k / SPINE_ROUND_ROWS))):
            return base if k == 1 else f"{base}~{k - 1}"
    return base if SPINE_ROUND_ROWS == 1 else f"{base}~{SPINE_ROUND_ROWS - 1}"


def blade_chart(label):
    """BLADE_CHARTS entry; a Y2K round band charts on the round's tangent plane at the band's mid angle."""
    if label in BLADE_CHARTS:
        return BLADE_CHARTS[label]
    base, _, k = label.partition("~")
    theta = math.radians(90.0 * (int(k or 0) + 0.5) / SPINE_ROUND_ROWS)
    slope = math.cos(theta) / math.sin(theta)
    return ((0.0, slope if base == "chamfer" else -slope), (1.0, 0.0))


def blade_field(label, p):
    T = taper(p.x)
    if y2k() and label.startswith("chamfer"):
        return spine_round(p.y if label.partition("~")[0] == "chamfer" else EDGE_Y - p.y)
    if label == "flat":
        return T
    if label == "swedge":
        return T * (p - CLIP_A).dot(CLIP_N) / SWEDGE_W
    if label == "chamfer":
        return T_FULL - SPINE_BREAK + p.y
    if label == "chamfer_b":
        return T_FULL - SPINE_BREAK + EDGE_Y - p.y
    if label == "band":
        return BAND_SLOPE * EDGE_IDX.query(p)[0]
    if label == "plunge":
        return plunge_field(p)
    if label == "grind":
        return grind_value(p, T, EDGE_IDX.query(p)[0])
    if label in FULLER_LABELS:
        return T - fuller_depth(label, fuller_sdf(p))
    raise KeyError(label)


# The fuller: the concept's stepped recess as two 45-degree walls around the drawn outer and inner outlines
# (rr(73, 5.8, 75.5, 7.9, 3.95) and the same grown in by the uniform 0.7 mm step), on the full-thickness flat.
FULLER_C = v2((FULLER_OUT[0] + FULLER_OUT[2]) / 2, (FULLER_OUT[1] + FULLER_OUT[3]) / 2)
FULLER_R = (FULLER_OUT[3] - FULLER_OUT[1]) / 2
FULLER_A = (FULLER_OUT[2] - FULLER_OUT[0]) / 2 - FULLER_R
FULLER_STATIONS = (0.0, FULLER_DEPTHS[0], FULLER_STEP, FULLER_STEP + FULLER_DEPTHS[1])   # inset of each crease
FULLER_LABELS = ("fuller_wall", "fuller_step", "fuller_wall2", "fuller_floor")


def fuller_sdf(p):
    """Inset distance into the fuller's outer stadium (positive inside)."""
    qx = abs(p.x - FULLER_C.x) - FULLER_A
    qy = abs(p.y - FULLER_C.y)
    if qx <= 0:
        return FULLER_R - qy
    return FULLER_R - math.hypot(qx, qy)


def fuller_depth(label, d):
    d1, d2 = FULLER_DEPTHS
    if label == "fuller_wall":
        return d
    if label == "fuller_step":
        return d1
    if label == "fuller_wall2":
        return d1 + (d - FULLER_STEP)
    return d1 + d2


def fuller_label(d):
    s = FULLER_STATIONS
    return "fuller_wall" if d < s[1] else "fuller_step" if d < s[2] else "fuller_wall2" if d < s[3] else "fuller_floor"


def fuller_loops():
    """The four crease loops of the fuller (stadiums inset 0, 0.35, 0.7 and 1.3 mm)."""
    out = []
    for inset in FULLER_STATIONS:
        r = FULLER_R - inset
        loop = obround(FULLER_C.x, FULLER_C.y, 2 * (FULLER_A + r), 2 * r, 12)
        out.append(dedupe(resample(loop, 6.0, True)))
    return out


def grind_value(p, T, de):
    """Primary saber grind: ruled between the band line (SHOULDER) and the grind line (T), so both drawn
    lines stay exact along the belly; extended above the grind line with its slope there."""
    dg = GRIND_IDX.signed(p)
    w = de - BAND
    if dg >= 0.0:
        den = w + dg
        return BIG if den < 0.4 else SHOULDER + (T - SHOULDER) * w / den
    return BIG if w < 0.4 else T + abs(T - SHOULDER) / w * (-dg)


def blade_eval(p):
    """(half-thickness, label): min(flat, swedge, chamfers, max(min(grind, band), plunge))."""
    T = taper(p.x)
    best, lab = T, "flat"
    if y2k():
        breaks = (("chamfer", spine_round(p.y)), ("chamfer_b", spine_round(EDGE_Y - p.y)))
    else:
        breaks = (("chamfer", T_FULL - SPINE_BREAK + p.y), ("chamfer_b", T_FULL - SPINE_BREAK + EDGE_Y - p.y))
    for name, v in (("swedge", T * (p - CLIP_A).dot(CLIP_N) / SWEDGE_W),) + breaks:
        if v < best:
            best, lab = v, name
    if lab in ("chamfer", "chamfer_b") and y2k():
        lab = spine_round_label(lab, p.y if lab == "chamfer" else EDGE_Y - p.y)
    if p.y > 9.0:                                  # the lower fields cannot win above y 9 (grind line >= 12)
        de = EDGE_IDX.query(p)[0]
        g, b = grind_value(p, T, de), BAND_SLOPE * de
        m, ml = (g, "grind") if g <= b else (b, "band")
        pl = plunge_field(p) if p.x > PLUNGE_C.x - 1.0 and plunge_active(p) else -BIG
        if pl > m:
            m, ml = pl, "plunge"
        if m < best:
            best, lab = m, ml
    if lab == "flat":
        d = fuller_sdf(p)
        if d > 0.0:
            lab = fuller_label(d)
            best = T - fuller_depth(lab, d)
    return max(best, 0.0), lab


BLADE_CHARTS = {   # label: (reference gradient (dh/dx, dh/dy), grain direction (x, y)) of its planar chart
    "flat": ((0.0, 0.0), (1.0, 0.0)),
    "fuller_wall": ((0.0, 0.0), (1.0, 0.0)),
    "fuller_step": ((0.0, 0.0), (1.0, 0.0)),
    "fuller_wall2": ((0.0, 0.0), (1.0, 0.0)),
    "fuller_floor": ((0.0, 0.0), (1.0, 0.0)),
    "chamfer": ((0.0, 1.0), (1.0, 0.0)),
    "chamfer_b": ((0.0, -1.0), (1.0, 0.0)),
    "grind": ((0.0, -GRIND_SLOPE), (1.0, 0.0)),
    "band": ((0.0, -BAND_SLOPE), (1.0, 0.0)),
    "swedge": ((T_FULL / SWEDGE_W * CLIP_N.x, T_FULL / SWEDGE_W * CLIP_N.y), (CLIP_DIR.x, CLIP_DIR.y)),
}


def chart_basis(frame, grad, grain, sigma):
    """Isometric planar chart (U along the grain) of a surface s = sigma * h with gradient grad; never mirrored."""
    gx, gy = grad
    qx, qy = grain
    t = frame.a * qx + frame.b * qy + frame.c * (sigma * (gx * qx + gy * qy))
    n = frame.normal(sigma, gx, gy)
    u = (t - n * t.dot(n)).normalized()
    if abs(qx) > 0.5 and sigma * u.dot(frame.a) < 0:
        u = -u
    return u, n.cross(u)


def grad2(f, p, h=1e-3):
    return ((f(p + v2(h, 0)) - f(p - v2(h, 0))) / (2 * h), (f(p + v2(0, h)) - f(p - v2(0, h))) / (2 * h))


def jimping_depth():
    """Notch depth below the spine. Y2K: the slanted notch becomes an upright U (half a pill) of the same width,
    open area and centroid x, so it runs (4 - pi) / 8 * width deeper."""
    _, _, _, depth, width = JIMPING
    return depth + (4.0 - math.pi) / 8.0 * width if y2k() else depth


def jimping_notch_y2k(x):
    """Y2K notch starting at the slanted notch's x: upright walls square to the spine and a semicircular floor."""
    _, _, _, depth, width = JIMPING
    r = width / 2.0
    cx = x + width / 2.0 + depth * LEAN / 2.0         # the slanted notch's centroid x
    floor_c = (cx, jimping_depth() - r)
    return [v2(cx - r, 0.0)] + arc(floor_c, r, 180.0, 0.0, 22.5) + [v2(cx + r, 0.0)]


def blade_outline():
    """Concept steelPts with the dense belly; jimping notches from concept jimping(150, 6)."""
    x0, count, pitch, depth, width = JIMPING
    pts = [v2(62, 0)]
    for k in range(count):
        x = x0 + k * pitch
        if y2k():
            pts += jimping_notch_y2k(x)
            continue
        pts += [v2(x, 0), v2(x + depth * LEAN, depth), v2(x + depth * LEAN + width, depth), v2(x + width, 0)]
    pts += [v2(175, 0), v2(175, 34), v2(58, 34)]
    belly = BELLY[1:]
    # the tip: concept r0.6 corner (tangent length 0.6) between the belly and the clip
    to_tip = [0.0] * len(belly)
    for i in range(len(belly) - 2, -1, -1):
        to_tip[i] = to_tip[i + 1] + (belly[i + 1] - belly[i]).length
    cut = [q for q, s in zip(belly, to_tip) if s > 0.6 + 1e-6]
    pb = point_at_length(belly, to_tip[0] - 0.6)
    d1 = (CLIP_A - pb).normalized()
    tip = corner_arc(CLIP_A, d1, CLIP_DIR, 0.6, 15.0)
    pts += cut + tip
    pts = dedupe(pts)
    seg = lambda m: 3.0 if m.x < 70 else 6.0
    return dedupe(resample(pts, seg, closed=True))


def build_blade(collection, palette, marks):
    outline = blade_outline()
    # the fuller's creases are exact stadium loops; the tracer finds every other crease from the fields
    label_at = lambda p: (lambda lab: "flat" if lab in FULLER_LABELS else lab)(blade_eval(p)[1])
    chains = trace_creases(label_at, outline, -0.6, 175.6, -0.6, 34.6, 0.2, 0.6, junction_fields=blade_field)
    creases = []
    for ch in chains:
        ch = simplify_dp(ch, 0.002)
        if arc_length(ch) < 0.05:
            continue
        creases.append((resample(ch, lambda m: 3.0 if m.x < 70 else 6.0), False))
    creases += [(loop, True) for loop in fuller_loops()]
    # Interior points where the surfaces are curved (the distal taper, the ruled swedge, the belly's grind and
    # band, all ahead of x 62) so the shading normals interpolate smoothly; none near a crease or the outline.
    near = SegIndex([(outline, True)] + creases, cell=2.0)
    steiner = []
    for i in range(30):
        for j in range(13):
            p = v2(1.0 + 2.0 * i + (j % 2), 9.0 + 2.0 * j)
            if (p.x < TAPER_X and contains(p, outline) and blade_eval(p)[1] in ("flat", "swedge", "grind", "band")
                    and near.query(p)[0] > 0.5):
                steiner.append(p)
    mesh = Mesh("K03 blade")
    bases = {}

    def side(sigma):
        mk = marks[sigma]
        cons = [(lp, True) for lp in mk["loops"]]

        def value(p):
            return blade_eval(p)[0]

        def label(c):
            return blade_eval(c)[1]

        def normal(p, lab, c):
            q = p
            if lab == "band" and blade_eval(p)[0] < 0.02:
                q = p + (c - p).normalized() * 0.02
            gx, gy = grad2(lambda r: blade_field(lab, r), q)
            return SIDE.normal(sigma, gx, gy)

        def uv(p, lab, P):
            if lab == "plunge":                      # its own unfolded chart: U up the crease, V across the band
                t, q, along = plunge_param(p)
                de = EDGE_IDX.query(q)[0]
                hq = max(0.0, min(grind_value(q, T_FULL, de), BAND_SLOPE * de))
                return (along, -sigma * t * math.hypot(1.0, (T_FULL - hq) / PLUNGE_BAND))
            key = (lab, sigma)
            if key not in bases:
                grad, grain = blade_chart(lab)
                bases[key] = chart_basis(SIDE, grad, grain, sigma)
            u, v = bases[key]
            return (P.dot(u), P.dot(v))

        def material(c, lab, pocket):
            if mk["inside"](c):
                return MARK
            return EDGE if lab in ("swedge", "band") else BLADE

        def feature_of(c, lab, pocket):
            if mk["inside"](c):
                return "blade markings"
            if lab in FULLER_LABELS:
                return "fuller"
            return {"swedge": "swedge band", "band": "edge band", "plunge": "plunge"}.get(lab, "blade flanks")

        return {"sigma": sigma, "value": value, "label": label, "normal": normal, "uv": uv, "material": material,
                "constraints": cons, "feature_of": feature_of, "steiner": steiner}

    x0, count, pitch, _, width = JIMPING
    depth = jimping_depth()

    def wall(a, b):
        if a.x > 174.999 and b.x > 174.999:
            return None                              # seated in the guard: open
        m = (a + b) / 2
        # the notches only (mechanism F3: unbounded in y it also caught the ricasso's bottom flat)
        if x0 - 0.1 < m.x < x0 + (count - 1) * pitch + width + depth * LEAN + 0.1 and 0.01 < m.y < depth + 0.1:
            return {"mat": SHADOW, "feature": "jimping"}
        return {"mat": BLADE, "feature": "spine and ricasso"}

    loops = build_slab(mesh, SIDE, outline, [], creases, [side(1), side(-1)], wall, "blade flanks")
    obj = mesh.finish(collection, palette)
    # the open end at the guard (x 175): its section for the guard's front cutout
    end = sorted({(round(p.y, 6), p.y) for lp in loops for p in lp if p.x > 174.999})
    section = [(y, blade_eval(v2(175.0, y))[0]) for _, y in end]
    return obj, section, creases


# ================================================================ markings (K-24 stroke method)

def glyph_arc(cx, cy, rx, ry, a0, a1, n=6):
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * k / n)),
             cy + ry * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]


STROKE_GLYPHS = {   # centrelines in cap units (x right, y up): (width, strokes)
    "K": (0.56, [[(0, 0), (0, 1)], [(0.56, 1), (0.0, 0.42)], [(0.0, 0.42), (0.58, 0)]]),   # r02: arm and leg meet the stem
    "-": (0.36, [[(0, 0.45), (0.36, 0.45)]]),
    "0": (0.54, [glyph_arc(0.27, 0.73, 0.27, 0.27, 0, 180, 6) + glyph_arc(0.27, 0.27, 0.27, 0.27, 180, 360, 6) + [(0.54, 0.73)]]),
    "3": (0.55, [glyph_arc(0.26, 0.75, 0.27, 0.25, 135, -90) + [(0.18, 0.5)], glyph_arc(0.26, 0.26, 0.29, 0.26, 90, -135)]),   # r02: open bays
    "B": (0.56, [[(0, 0), (0, 1)], [(0, 1), (0.24, 1)] + glyph_arc(0.24, 0.755, 0.245, 0.245, 90, -90)[1:] + [(0.0, 0.51)],   # r02: no
                 [(0.0, 0.51), (0.27, 0.51)] + glyph_arc(0.27, 0.255, 0.255, 0.255, 90, -90)[1:] + [(0.0, 0.0)]]),         # self-overlap
    "/": (0.54, [[(0, 0), (0.54, 1)]]),
    "Q": (0.58, [glyph_arc(0.29, 0.71, 0.29, 0.29, 0, 180, 6) + glyph_arc(0.29, 0.29, 0.29, 0.29, 180, 360, 6) + [(0.58, 0.71)], [(0.36, 0.24), (0.62, -0.06)]]),
    "C": (0.55, [glyph_arc(0.27, 0.73, 0.27, 0.27, 35, 180, 5) + glyph_arc(0.27, 0.27, 0.27, 0.27, 180, 325, 5)]),
    "L": (0.46, [[(0, 1), (0, 0), (0.46, 0)]]),
    "A": (0.58, [[(0, 0), (0.29, 1), (0.58, 0)], [(0.12, 0.36), (0.46, 0.36)]]),
    "A2": (0.76, [[(0, 0), (0.24, 1), (0.52, 1), (0.76, 0)], [(0.07, 0.30), (0.69, 0.30)]]),   # r02: flat-top A
    "I": (0.0, [[(0, 0), (0, 1)]]),
    " ": (0.30, []),
}


def stroke_outline(points, radius, cap_steps=3, join_step=math.radians(80)):
    """Outline loops of a monoline stroke: mitred inner joins, round outer joins and caps (K-24)."""
    pts = [v2(*q) for q in points]
    closed = (pts[0] - pts[-1]).length < 1e-9
    if closed:
        pts.pop()
    left = lambda d: v2(-d.y, d.x)

    def arcp(centre, a0, sweep, steps):
        return [centre + v2(math.cos(a0 + sweep * k / steps), math.sin(a0 + sweep * k / steps)) * radius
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
                out.extend([p + n_in * radius, *arcp(p, a0, sweep, steps), p + n_out * radius])
            else:
                out.append(p + n_in * radius)
        return out

    if closed:
        return [offset_side(pts), offset_side(pts[::-1])]
    loop = offset_side(pts)
    for seq in (pts, pts[::-1]):
        d = (seq[-1] - seq[-2]).normalized()
        n = left(d)
        loop += arcp(seq[-1], math.atan2(n.y, n.x), -math.pi, cap_steps)
        if seq is pts:
            loop += offset_side(pts[::-1])
    return [loop]


def boundary_walk(tris):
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


def union_region(shapes, eps=1.5e-3):
    """Union of planar shapes [(outer, holes)] as points and CCW triangles (K-24)."""
    positions, edges, faces, role = [], [], [], []
    for index, (outer, holes) in enumerate(shapes):
        for hole, loop in [(False, outer)] + [(True, h) for h in holes]:
            if signed_area(loop) < 0:
                loop = loop[::-1]
            start = len(positions)
            positions.extend(v2(q.x, q.y) for q in loop)
            idx = list(range(start, len(positions)))
            faces.append(idx)
            edges.extend((idx[k], idx[(k + 1) % len(idx)]) for k in range(len(idx)))
            role.append((index, hole))
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 0, eps, True)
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
    positions = [v2(points[i][0], points[i][1]) for i in ids]
    faces = [[index[i] for i in loop] for loop in loops]
    faces = [f if signed_area([positions[i] for i in f]) > 0 else f[::-1] for f in faces]
    edges = [(f[k], f[(k + 1) % len(f)]) for f in faces for k in range(len(f))]
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 0, eps, True)
    kept = [tuple(t) for t, src in zip(tris, origins) if len(src) % 2 == 1]
    used = sorted({i for t in kept for i in t})
    remap = {i: n for n, i in enumerate(used)}
    return [v2(points[i][0], points[i][1]) for i in used], [tuple(remap[i] for i in t) for t in kept]


def simplify_pts(points, step):
    out = [points[0]]
    for q in points[1:-1]:
        if math.dist(q, out[-1]) >= step:
            out.append(q)
    if len(out) > 1 and math.dist(points[-1], out[-1]) < 0.5 * step:
        out.pop()                                   # no near-duplicate before the end (a closed glyph's join)
    out.append(points[-1])
    return out


def text_width(text, cap, stroke, gap, tracking=0.0, glyphs=None):
    """Outer width of stroke_text's line (first glyph's left edge to the last glyph's right edge)."""
    names = glyphs or list(text)
    return sum(STROKE_GLYPHS[ch][0] * (cap - stroke) + stroke for ch in names) + (len(names) - 1) * (gap + tracking)


def stroke_text(text, x, y, cap, stroke, gap, tracking=0.0, mirror=False, caps=2, glyphs=None):
    """Monoline lettering in concept mm; (x, y) is the outer bottom-left of the first glyph (y down).
    glyphs: optional glyph names per character (an alternate form such as "A2")."""
    radius = stroke / 2
    height = cap - stroke
    shapes = []
    xx = radius
    for ch in (glyphs or list(text)):
        width, strokes = STROKE_GLYPHS[ch]
        for st in strokes:
            mm = simplify_pts([(xx + gx * height, radius + gy * height) for gx, gy in st], max(0.3, 0.2 * cap))
            loops = [[v2(x + q.x, y - q.y) for q in loop]
                     for loop in stroke_outline(mm, radius, cap_steps=caps, join_step=math.radians(90))]
            loops.sort(key=lambda loop: -abs(signed_area(loop)))
            shapes.append((loops[0], loops[1:]))
        xx += width * height + stroke + gap + tracking
    if mirror:
        mid = x + (xx - gap - tracking) / 2
        shapes = [([v2(2 * mid - q.x, q.y) for q in outer][::-1],
                   [[v2(2 * mid - q.x, q.y) for q in h][::-1] for h in holes]) for outer, holes in shapes]
    return shapes


def stroke_lines(paths, width, closed=False):
    shapes = []
    for path in paths:
        loops = stroke_outline([(q[0], q[1]) for q in path], width / 2, cap_steps=2)
        loops = [[v2(q.x, q.y) for q in lp] for lp in loops]
        loops.sort(key=lambda loop: -abs(signed_area(loop)))
        shapes.append((loops[0], loops[1:]))
    return shapes


def crotch_fills(shapes, radius=0.2, max_deg=70.0):
    """r02 (topology F3): fill each acute crotch of the union (a notch narrower than 70 degrees, where two strokes
    meet) up to a radius-0.2 round, so every notch is at least 0.4 mm across where it reads, as small type is
    filled at its crotches. Returns the fill shapes (to be unioned with the strokes)."""
    region = Region(shapes, fill=False)
    fills = []
    for loop in region.loops:
        n = len(loop)
        for k in range(n):
            P, V, N = loop[k - 1], loop[k], loop[(k + 1) % n]
            if cross2(V - P, N - V) >= 0.0:            # interior on the left: only right turns are notches
                continue
            e1, e2 = (P - V).normalized(), (N - V).normalized()
            alpha = math.acos(clamp(e1.dot(e2), -1.0, 1.0))
            if alpha >= math.radians(max_deg) or alpha < math.radians(5.0):
                continue
            t = radius / math.tan(alpha / 2)
            if t > (P - V).length + 1e-9 or t > (N - V).length + 1e-9:
                t = min((P - V).length, (N - V).length)
            r = t * math.tan(alpha / 2)
            bis = (e1 + e2).normalized()
            c = V + bis * (r / math.sin(alpha / 2))
            t1, t2 = V + e1 * t, V + e2 * t
            a1 = math.atan2(t1.y - c.y, t1.x - c.x)
            a2 = math.atan2(t2.y - c.y, t2.x - c.x)
            sweep = (a2 - a1 + math.pi) % math.tau - math.pi   # the short arc: the side that faces V
            steps = max(2, math.ceil(abs(sweep) / math.radians(15.0)))
            arcpts = [c + v2(math.cos(a1 + sweep * j / steps), math.sin(a1 + sweep * j / steps)) * r
                      for j in range(1, steps)]
            poly = [V, t1] + arcpts + [t2]
            if signed_area(poly) < 0:
                poly = poly[::-1]
            fills.append((poly, []))
    return fills


class Region:
    """A marking region: boundary loops for CDT constraints and an exact inside test."""

    def __init__(self, shapes, fill=True):
        if fill and shapes:
            # each fill joins the union only if the union grows by no more than the fill itself (a fill whose CDT
            # goes wrong is dropped rather than flooding the region); fills under 0.003 mm^2 are not worth a seam
            area = lambda sh: sum(abs(cross2(pts[b] - pts[a], pts[c] - pts[a])) / 2
                                  for pts, tris in [union_region(sh)] for a, b, c in tris)
            kept, base = list(shapes), area(shapes)
            for f in crotch_fills(shapes):
                fa = abs(signed_area(f[0]))
                if fa < 0.003:
                    continue
                grown = area(kept + [f])
                if base - 1e-4 <= grown <= base + fa + 1e-4:
                    kept.append(f)
                    base = grown
            shapes = kept
        self.points, self.tris = union_region(shapes) if shapes else ([], [])
        self.loops = [[self.points[i] for i in lp] for lp in boundary_walk(self.tris)] if self.tris else []
        self.boxes = []
        for t in self.tris:
            a, b, c = (self.points[i] for i in t)
            self.boxes.append((min(a.x, b.x, c.x), max(a.x, b.x, c.x), min(a.y, b.y, c.y), max(a.y, b.y, c.y), a, b, c))
        self.area = sum(abs(cross2(b - a, c - a)) / 2 for _, _, _, _, a, b, c in self.boxes)

    def inside(self, p):
        for x0, x1, y0, y1, a, b, c in self.boxes:
            if x0 <= p.x <= x1 and y0 <= p.y <= y1:
                d1, d2, d3 = cross2(b - a, p - a), cross2(c - b, p - b), cross2(a - c, p - c)
                if (d1 >= 0 and d2 >= 0 and d3 >= 0) or (d1 <= 0 and d2 <= 0 and d3 <= 0):
                    return True
        return False


def blade_marks():
    """Left flank (concept): K-03 identifier with its bracket and serial on the ricasso, inspection ticks,
    the QC diamond and QC 03 on the grind. Right flank (addition): KLALI, laid out to read from the right."""
    left = []
    left += stroke_text("K-03", 153.5, 8.6, 3.0, 0.55, 0.6)
    left += stroke_lines([[(151.9, 5.6), (150.8, 5.6), (150.8, 8.9)]], 0.45)
    # r02 (topology F3, conflict C2): the serial and QC 03 at 2.6 mm cap height (were 2.0 and 1.8), glyphs at least
    # 1.6 mm wide, counters at least 0.4; the serial keeps its right edge (x 167.8), clear of the fuller (x 148.5)
    serial = ("B3 / 0303", 2.6, 0.45, 0.5)
    left += stroke_text(serial[0], 167.8 - text_width(*serial), 12.6, *serial[1:], caps=1)
    tick_y = 16.0
    left += stroke_lines([[(141.0, tick_y), (146.4, tick_y)], [(141.5, tick_y), (141.5, tick_y - 1.4)],
                          [(142.86, tick_y), (142.86, tick_y - 0.8)], [(144.22, tick_y), (144.22, tick_y - 0.8)],
                          [(145.58, tick_y), (145.58, tick_y - 1.4)]], 0.40)
    dia = [(108.0, 26.3), (108.7, 27.0), (108.0, 27.7), (107.3, 27.0), (108.0, 26.3)]
    left += stroke_lines([dia], 0.42)
    left += stroke_text("QC 03", 109.9, 28.3, 2.6, 0.45, 0.5, caps=1)
    right = stroke_text("KLALI", 157.5, 9.6, 2.6, 0.50, 0.55, mirror=True, caps=1, glyphs=["K", "L", "A2", "L", "I"])
    out = {}
    for sigma, shapes in ((1, left), (-1, right)):
        region = Region(shapes)
        out[sigma] = {"loops": region.loops, "inside": region.inside, "region": region}
    return out


# ================================================================ the handle

H_X0, H_X1 = 185.0, 285.0
H_HALF, H_TOP_R, H_BOT_R = 13.0, 8.0, 9.0       # concept section 26 x 34, corners r8 (top) and r9 (bottom)
H_TOP_FLAT, H_BOT_FLAT = H_HALF - H_TOP_R, H_HALF - H_BOT_R
H_FRONT_R = 4.0                                  # concept top view: front corners r4
H_GUARD_GAP = 6.0                                # the guard's flat rear face (|z| <= 7 - its 1 mm round)
FINGER_FILLET = 3.0                              # blends the finger groove into the straight bottom
PANEL_PTS = [(192, 5, 2), (211, 5, 2), (211 + 23 * LEAN, 28, 2), (192 + 23 * LEAN, 28, 2)]   # concept panel, r2 corners
PANEL_DEPTH = 0.4
GROOVES = (224.0, 11.3, 6, 21 * 0.272, 3.0, 11.42, 0.8, 1.0)   # x0, y0, count, pitch (K-09 21 units), width, height, corner r, depth
PILL = (272.0, 17.0, 10.0, 5.0)                  # concept pill(272, 17, 10, 5)
PILL_LAND = 1.1                                  # concept land: the pill outline grown by 1.1 mm all round
PILL_POCKET, PILL_PROUD = 1.0, 1.0           # r02 (mechanism F4): 1.0 proud = the crossbolt's 1.0 stroke
EMBLEM_A = ((429, 225), (452, 200), (522, 200), (511, 212), (457, 212), (445, 225))
EMBLEM_B = ((475, 234), (484, 224), (528, 224), (549, 201), (565, 201), (535, 234))
EMBLEM_AT = (197.5, 12.6, 13.5)                  # concept emblem(197.5, 12.6, 13.5)


class Profile:
    """y(x) along an x-monotonic polyline, with a central-difference slope."""

    def __init__(self, pts):
        pts = sorted(pts, key=lambda q: q.x)
        self.x = [q.x for q in pts]
        self.y = [q.y for q in pts]

    def __call__(self, x):
        xs = self.x
        if x <= xs[0]:
            return self.y[0]
        if x >= xs[-1]:
            return self.y[-1]
        lo, hi = 0, len(xs) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if xs[mid] <= x:
                lo = mid
            else:
                hi = mid
        t = (x - xs[lo]) / (xs[hi] - xs[lo])
        return self.y[lo] + (self.y[hi] - self.y[lo]) * t

    def slope(self, x, h=0.05):
        return (self(x + h) - self(x - h)) / (2 * h)


def handle_bottom(n=120):
    """Bottom outline from x 285 to 185: straight, the concept finger groove bez([211,34],[205,31.3],
    [193,31.3],[187,34]) with r3 end blends, straight."""
    groove = bezier3((211, 34), (205, 31.3), (193, 31.3), (187, 34), n)
    out = [v2(285, 34)]
    d_in = v2(-1, 0)
    d_g = (groove[1] - groove[0]).normalized()
    t = FINGER_FILLET * math.tan(abs(math.atan2(cross2(d_in, d_g), d_in.dot(d_g))) / 2)
    start_arc = corner_arc(groove[0], d_in, (point_at_length(groove, t) - groove[0]).normalized(), t, 4.0)
    d_g2 = (groove[-1] - groove[-2]).normalized()
    t2 = FINGER_FILLET * math.tan(abs(math.atan2(cross2(d_g2, d_in), d_g2.dot(d_in))) / 2)
    rev = groove[::-1]
    g_end = point_at_length(rev, t2)
    end_arc = corner_arc(groove[-1], (groove[-1] - g_end).normalized(), d_in, t2, 4.0)
    s_total = arc_length(groove)
    middle = [q for i, q in enumerate(groove) if t < arc_length(groove[:i + 1]) < s_total - t2]
    out += [v2(q.x, q.y) for q in resample([v2(285, 34), start_arc[0]], 10.0)[1:-1]]
    out += start_arc + middle + end_arc + [v2(185, 34)]
    return dedupe(out, closed=False)


H_BOTTOM = handle_bottom(24)                      # the outline: 1 mm chords on the finger groove
H_YBOT = Profile(handle_bottom(120))              # the section bottom y(x): dense, for smooth normals


def front_round(x):
    """Plan-view front corner round (concept top view r4): (shrink, d shrink / dx, unfold extra, psi)."""
    s = x - H_X0
    if s >= H_FRONT_R:
        return 0.0, 0.0, 0.0
    q = H_FRONT_R - s
    root = math.sqrt(max(1e-12, H_FRONT_R * H_FRONT_R - q * q))
    psi = math.asin(clamp(q / H_FRONT_R))
    return H_FRONT_R - root, -q / root, H_FRONT_R * psi - q


def section_half(y, y_top, y_bot, top_flat, bot_flat, rt, rb):
    """Rounded-rectangle section (top flat +-top_flat, bottom flat +-bot_flat, corner radii rt and rb, sides at
    top_flat + rt = bot_flat + rb) at height y: (half-width, d/dy, d/dy_top, d/dy_bot, d/d(radius shrink),
    lateral normal weight, perimeter arc length from the top centre line). A plan-view end round shrinks both
    radii and the sides together, so the top and bottom flats keep their width to the end of the part."""
    yt, yb = y_top + rt, y_bot - rb
    if y < yt:
        c = yt - y
        root = math.sqrt(max(1e-12, rt * rt - c * c))
        theta = math.acos(clamp(c / rt))
        return top_flat + root, c / root, -c / root, 0.0, -(rt - c) / root, math.sin(theta), top_flat + rt * theta
    if y > yb:
        c = y - yb
        root = math.sqrt(max(1e-12, rb * rb - c * c))
        phi = math.asin(clamp(c / rb))
        return (bot_flat + root, -c / root, 0.0, c / root, -(rb - c) / root, math.cos(phi),
                top_flat + rt * math.pi / 2 + (yb - yt) + rb * phi)
    return top_flat + rt, 0.0, 0.0, 0.0, -1.0, 1.0, top_flat + rt * math.pi / 2 + (y - yt)


def handle_section(p):
    yb = H_YBOT(p.x)
    shrink, dshrink, extra = front_round(p.x)
    y = min(max(p.y, 0.0), yb)
    return section_half(y, 0.0, yb, H_TOP_FLAT, H_BOT_FLAT, H_TOP_R - shrink, H_BOT_R - shrink), dshrink, extra, yb


def handle_h(p):
    return handle_section(p)[0][0]


def handle_grad(p):
    (h, hy, hyt, hyb, hsh, w, s), dshrink, extra, yb = handle_section(p)
    return hyb * H_YBOT.slope(p.x) + hsh * dshrink, hy


def handle_uv(p, sigma, z=None):
    """Cylindrical chart: U = x - 185 along the handle (unfolded over the front round on the sides), V = arc
    length around the section from the top centre line (negative on the left), seam on the bottom centre."""
    (h, hy, hyt, hyb, hsh, w, s), dshrink, extra, yb = handle_section(p)
    return (p.x - H_X0) - extra, -sigma * s          # U unfolded over the plan round for every y: no fold


def handle_wall_uv(p, s, sigma, arclen, P):
    if p.y < 1e-4:                                   # top flat
        return p.x - H_X0, -s
    (h, hy, hyt, hyb, hsh, w, per), dshrink, extra, yb = handle_section(v2(p.x, H_YBOT(p.x)))
    total = per + H_BOT_FLAT                         # the bottom centre line
    return p.x - H_X0, -sigma * (total - abs(s))


def solve_y(f, target, lo, hi):
    """y in [lo, hi] where the monotonic f(y) reaches target (bisection)."""
    flo = f(lo) - target
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        fm = f(mid) - target
        if (fm < 0) == (flo < 0):
            lo, flo = mid, fm
        else:
            hi = mid
    return 0.5 * (lo + hi)


def panel_loop():
    return dedupe(resample(fillet(PANEL_PTS, step_deg=15.0), 6.0, True))


def groove_loops():
    x0, y0, count, pitch, width, height, r, _ = GROOVES
    loops = []
    for k in range(count):
        x = x0 + k * pitch
        if y2k():
            # upright pill square to the handle axis: same width, open area and centre as the slanted groove
            length, w = kf.pill_for_slot(width, height)
            cx, cy = x + width / 2 + height * LEAN / 2, y0 + height / 2
            loop = kf.pill_outline(cx, cy, length, w, 90.0, end_segments=8)
            ends = [(cx, cy + s * (length / 2 - w / 2)) for s in (1.0, -1.0)]
            for q in loop:                           # radial wall normals on the pill ends, as arc() registers them
                for c in ends:
                    if abs(math.dist((q.x, q.y), c) - w / 2) < 1e-9:
                        register_arc_point(q, c, w / 2)
            loops.append(dedupe(loop))
            continue
        pts =[(x, y0, r), (x + width, y0, r), (x + width + height * LEAN, y0 + height, r), (x + height * LEAN, y0 + height, r)]
        loops.append(fillet(pts, step_deg=30.0, use_radius=True))
    return loops


def pill_loops():
    cx, cy, w, h = PILL
    return obround(cx, cy, w, h, 12), obround(cx, cy, w + 2 * PILL_LAND, h + 2 * PILL_LAND, 12)


def emblem_shapes(mirror=False):
    x, y, w = EMBLEM_AT
    k = w / 136.0
    shapes = []
    for poly in (EMBLEM_A, EMBLEM_B):
        loop = [v2(x + (px - 429) * k, y + (py - 200) * k) for px, py in poly]
        if mirror:
            mid = x + w / 2
            loop = [v2(2 * mid - q.x, q.y) for q in loop][::-1]
        shapes.append((loop, []))
    return shapes


def handle_outline():
    """The side outline, with front-face vertices where the handle's half-width reaches the guard's flat rear
    face (|z| 6), so the visible front-face strips start and end on outline vertices."""
    f = lambda y: handle_h(v2(H_X0, y))
    y_top_cross = solve_y(f, H_GUARD_GAP, 0.0, H_TOP_R - H_FRONT_R)
    y_bot_cross = solve_y(f, H_GUARD_GAP, 34.0 - (H_BOT_R - H_FRONT_R), 34.0)
    top = resample([v2(H_X0, 0), v2(H_X1, 0)], 10.0)
    pts = top + [v2(H_X1, 34)] + H_BOTTOM[1:] + [v2(H_X0, y_bot_cross), v2(H_X0, y_top_cross)]
    return dedupe(pts), (y_top_cross, y_bot_cross)


def handle_rows():
    rows = []
    for k in range(1, 7):                            # top round, 15-degree steps (theta 15 .. 90)
        y = H_TOP_R - H_TOP_R * math.cos(math.radians(15 * k))
        rows.append(([v2(H_X0 - 0.5, y), v2(H_X1 + 0.5, y)], False))
    xs = sorted({round(q.x, 6) for q in H_BOTTOM} | {round(H_X0 - 0.5 + k * 2.0, 6) for k in range(52)})
    xs = [x for x in xs if H_X0 - 0.5 <= x <= H_X1 + 0.5]
    # dense through the finger groove, then every 10 mm and on to the seated rear end (the lower round must run
    # the whole grip, or the r9 corner collapses to a chord behind the groove)
    keep = [x for x in xs if 183 <= x <= 214] + [float(x) for x in range(220, int(H_X1) + 1, 10)] + [H_X1 + 0.5]
    for k in range(1, 7):                            # bottom round, following the finger groove
        c = H_BOT_R - H_BOT_R * math.cos(math.radians(15 * k))
        line = [v2(x, H_YBOT(x) - c) for x in sorted(set(keep))]
        rows.append((dedupe(simplify_dp(line, 0.002), closed=False), False))
    for k in range(0, 6):                            # the front round: psi 0 .. 75 degrees
        x = H_X0 + H_FRONT_R - H_FRONT_R * math.sin(math.radians(15 * k))
        rows.append(([v2(x, -0.5), v2(x, 34.5)], False))
    return rows


def build_handle(collection, palette):
    outline, crossings = handle_outline()
    panel = panel_loop()
    grooves = groove_loops()
    pill, land = pill_loops()
    mesh = Mesh("K03 handle")
    rows = handle_rows()
    sides = []
    emblems = {}
    for sigma in (1, -1):
        em = Region(emblem_shapes(mirror=sigma < 0))
        emblems[sigma] = em
        pk_panel = {"loop": panel, "depth": PANEL_DEPTH, "wall": POLY, "wall_feature": "grip panel walls", "floor": PANEL}
        pk_grooves = [{"loop": g, "depth": GROOVES[7], "wall": POLY, "wall_feature": "groove cluster", "floor": SHADOW}
                      for g in grooves]
        pk_pill = {"loop": land, "depth": PILL_POCKET, "wall": POLY, "wall_feature": "release pocket", "floor": SHADOW}
        pockets = [pk_panel] + pk_grooves + [pk_pill]
        cons = [(panel, True), (land, True), (pill, True)] + [(g, True) for g in grooves] + [(lp, True) for lp in em.loops]

        def material(c, lab, pocket, em=em, pk_panel=pk_panel, pk_pill=pk_pill):
            if pocket is pk_pill and contains(c, pill):
                return None                           # the release pill stands here
            if pocket is pk_panel and em.inside(c):
                return EMBLEM
            if pocket is not None:
                return pocket["floor"]
            return POLY

        def feature_of(c, lab, pocket, em=em, pk_panel=pk_panel, pk_pill=pk_pill):
            if pocket is pk_panel:
                return "emblem inlay" if em.inside(c) else "grip panel"
            if pocket is pk_pill:
                return "release pocket"
            if pocket is not None:
                return "groove cluster"
            return "handle body"

        def normal(p, lab, c, sigma=sigma):
            if p.y < 1e-4:
                return Vector((0, 0, 1))
            # r02 (topology F5, fold gate): on the front edge x 185 the plan round's tangent is vertical, so the
            # analytic normal is the guard-facing limit, 90 degrees from the triangles beside it; take the normal
            # 0.02 mm inside the triangle instead (a split normal at that corner, where the surface has a crease)
            q = p + (c - p).normalized() * 0.02 if p.x < H_X0 + 1e-3 else p
            gx, gy = handle_grad(q)
            return SIDE.normal(sigma, gx, gy)

        sides.append({"sigma": sigma, "value": lambda p: max(0.0, handle_h(p)), "label": lambda c: "body",
                      "normal": normal, "uv": (lambda p, lab, P, sigma=sigma: handle_uv(p, sigma)),
                      "material": material, "constraints": cons, "pockets": pockets, "feature_of": feature_of})

    def wall(a, b):
        if a.x > H_X1 - 1e-4 and b.x > H_X1 - 1e-4:
            return None                               # seated in the butt cap
        if a.x < H_X0 + 1e-4 and b.x < H_X0 + 1e-4:
            return {"mat": POLY, "feature": "handle front face", "gap": lambda p: H_GUARD_GAP}
        return {"mat": POLY, "feature": "handle body", "uv": handle_wall_uv}

    loops = build_slab(mesh, SIDE, outline, [], rows, sides, wall, "handle body")
    obj = mesh.finish(collection, palette)
    front = sorted({(round(p.y, 6), p.y) for lp in loops for p in lp if p.x < H_X0 + 1e-4})
    rear = sorted({(round(p.y, 6), p.y) for lp in loops for p in lp if p.x > H_X1 - 1e-4})
    front_open = [(y, min(H_GUARD_GAP, handle_h(v2(H_X0, y)))) for _, y in front]
    rear_open = [(y, handle_h(v2(H_X1, y))) for _, y in rear]
    return obj, front_open, rear_open, {"panel": panel, "grooves": grooves, "pill": pill, "land": land}


# ================================================================ the crossguard and muzzle ring

G_HALF = 7.0                                    # concept front view rr(-7, -4, 14, 48, 2.5)
G_BOTTOM, G_BOT_R = 44.0, 2.5
RING_C, RING_RO, RING_RI = v2(0.0, -18.0), 14.0, 11.0     # 28 mm OD, 22 mm bore
NECK_R = 2.0
G_ROUND = 1.0                                   # perimeter edge round (concept highlights 0.9-1 mm in)
G_BOTTOM_ZONE = 42.5                            # the bottom's side-profile rounds start here (rear r1.5 tangent)
BORE_CH = 0.6


def guard_outline_half():
    """Right half (z >= 0) of the front-view outline, from the bottom centre to the ring top."""
    pts = [v2(0.0, G_BOTTOM)]
    pts += arc((G_HALF - G_BOT_R, G_BOTTOM - G_BOT_R), G_BOT_R, 90, 0, 15)
    fc = v2(G_HALF + NECK_R, RING_C.y + math.sqrt((RING_RO + NECK_R) ** 2 - (G_HALF + NECK_R) ** 2))
    side = resample([v2(G_HALF, G_BOTTOM - G_BOT_R), v2(G_HALF, fc.y)], 4.0)
    pts += side[1:]
    ang = math.degrees(math.atan2(RING_C.y - fc.y, RING_C.x - fc.x))
    pts += arc(fc, NECK_R, 180, 360 + ang if ang < 0 else ang, 10)[1:]
    a0 = math.degrees(math.atan2(fc.y - RING_C.y, fc.x - RING_C.x))
    pts += arc(RING_C, RING_RO, a0, -90, 5)[1:]
    return pts


def guard_outline():
    half = guard_outline_half()
    register_mirror(half)
    mirror = [v2(-q.x, q.y) for q in half[1:-1]][::-1]
    return dedupe(half + mirror)


class SideProfile:
    """x(y) of a y-monotonic side-view profile made of lines and arcs (exact value and slope)."""

    def __init__(self, pts):
        self.pts = pts

    def at(self, y):
        pts = self.pts
        if y <= pts[0].y:
            return pts[0].x, 0.0
        for a, b in zip(pts, pts[1:]):
            if a.y <= y <= b.y and b.y - a.y > 1e-12:
                t = (y - a.y) / (b.y - a.y)
                return a.x + (b.x - a.x) * t, (b.x - a.x) / (b.y - a.y)
        return pts[-1].x, 0.0


# Side-view profiles of the guard's front and rear faces: x 175 to the concept r1.2 corner at (175, 38), the lower
# front chamfer on the family angle to (175 + 6 LEAN, 44); x 185 at the rear. The bottom corners' tangents (1.5)
# plus the uniform 1 mm perimeter round put the bottom's flat at the concept's r2.5 tangent points (x 179.7-182.5).
G_FRONT_POINTS = [(175.0, -40.0), (175.0, 38.0, 1.2), (175.0 + 6.0 * LEAN, 44.0, 1.5), (195.0, 44.0)]
G_REAR_POINTS = [(185.0, -40.0), (185.0, 44.0, 1.5), (165.0, 44.0)]


def guard_profiles():
    """The profiles sampled at 1 degree (their slope is exact to 1 degree)."""
    front = fillet(G_FRONT_POINTS, closed=False, step_deg=1.0)
    rear = fillet(G_REAR_POINTS, closed=False, step_deg=1.0)
    f = [q for q in front if q.y < 44.0 - 1e-9] + [next(q for q in front if q.y >= 44.0 - 1e-9)]
    r = [q for q in rear if q.y < 44.0 - 1e-9] + [next(q for q in rear if q.y >= 44.0 - 1e-9)]
    return SideProfile(f), SideProfile(r), front, rear


G_FRONT, G_REAR, G_FRONT_PTS, G_REAR_PTS = guard_profiles()


def guard_profile(sigma, y):
    """Recession of the front (sigma 1) or rear face from x 175 / 185 and its y-slope."""
    if sigma > 0:
        x, dx = G_FRONT.at(y)
        return x - 175.0, dx
    x, dx = G_REAR.at(y)
    return 185.0 - x, -dx


def build_guard(collection, palette, blade_section, handle_front):
    outer = guard_outline()
    bore = circle(RING_C, RING_RI, 72, 0.0)
    out_idx = SegIndex([(outer, True)], cell=2.0)
    bore_idx = SegIndex([(bore, True)], cell=2.0)
    ccw = signed_area(outer) > 0

    def round_r(foot):
        """A uniform 1 mm round (a radius varying along the outline jumps across the corner arcs' centres)."""
        return G_ROUND

    def round_terms(p):
        d, foot, s, t = out_idx.foot(p)
        R = round_r(foot)
        if R <= 1e-9 or d >= R:
            return 0.0, d, R, s, t
        return R - math.sqrt(max(0.0, R * R - (R - d) ** 2)), d, R, s, t

    def field(label, p, sigma):
        prof = guard_profile(sigma, p.y)[0]
        e = round_terms(p)[0]
        s = 5.0 - prof - e
        if label == "bore":
            s -= BORE_CH - bore_idx.query(p)[0]
        return s

    def label(p):
        # r02 (topology F6): the perimeter round and the lower bar's bottom get their own unfolded charts
        if bore_idx.query(p)[0] < BORE_CH:
            return "bore"
        if p.y > G_BOTTOM_ZONE:
            return "bottom" if abs(p.x) <= G_HALF - G_BOT_R else "corner"
        return "round" if out_idx.query(p)[0] < G_ROUND else "face"

    def value(p, sigma):
        return field(label(p), p, sigma)

    def unfold(p, sigma):
        """Extra UV length over the perimeter round and the bore chamfer, outward."""
        e, d, R, s, t = round_terms(p)
        du = v2(0.0, 0.0)
        if R > 1e-9 and d < R:
            phi = math.asin(clamp(1.0 - d / R))
            n = out_idx.normal_at(s, t)
            outward = -n if ccw else n                # SegIndex normals point left of the CCW outline: inward
            du += outward * (R * phi - (R - d))
        db, foot, sb, tb = bore_idx.foot(p)
        if db < BORE_CH:
            toward = (foot - p).normalized() if db > 1e-9 else (RING_C - p).normalized()
            du += toward * ((BORE_CH - db) * (math.sqrt(2.0) - 1.0))
        return du

    def bottom_arc(p, sigma, steps=48):
        """Arc length of the face s(z, y) along y at fixed z from y 42.5 to p (polyline, clustered at the end)."""
        if p.y <= G_BOTTOM_ZONE:
            return 0.0
        total, prev = 0.0, None
        for k in range(steps + 1):
            u = k / steps
            y = G_BOTTOM_ZONE + (p.y - G_BOTTOM_ZONE) * (1.0 - (1.0 - u) ** 2)
            q = v2(p.x, y)
            cur = (y, value(q, sigma))
            if prev is not None:
                total += math.hypot(cur[0] - prev[0], cur[1] - prev[1])
            prev = cur
        return total

    # side-profile unfold along y (the long axis on the faces)
    tables = {}
    for sigma in (1, -1):
        ys = [36.0 + 0.01 * k for k in range(801)]
        acc, last = [0.0], guard_profile(sigma, 36.0)[0]
        for y0, y1 in zip(ys, ys[1:]):
            x1 = guard_profile(sigma, y1)[0]
            acc.append(acc[-1] + math.hypot(0.01, x1 - last) - 0.01)
            last = x1
        tables[sigma] = acc

    def profile_extra(sigma, y):
        if y <= 36.0:
            return 0.0
        k = min(799, int((y - 36.0) / 0.01))
        t = (y - 36.0) / 0.01 - k
        acc = tables[sigma]
        return acc[k] + (acc[k + 1] - acc[k]) * t

    # shared constraints: side-profile rows (10-degree facets of its rounds), the perimeter-round runs
    # (30-degree facets: inset at 0.134, 0.5 and 1.0 of the local radius) and the bore chamfer's edge
    rows = []
    coarse = fillet(G_FRONT_POINTS, closed=False, step_deg=10.0) + fillet(G_REAR_POINTS, closed=False, step_deg=10.0)
    for y in sorted({round(q.y, 6) for q in coarse if 36.5 <= q.y < G_BOTTOM - 1e-6}):
        rows.append(([v2(-G_HALF - 0.5, y), v2(G_HALF + 0.5, y)], False))
    radii = [round_r(q) for q in outer]
    for frac in (0.134, 0.5, 1.0):
        rows.append((dedupe(offset_loop(outer, [frac * R for R in radii]), tol=1e-3), True))
    rows.append((circle(RING_C, RING_RI + BORE_CH, 72, 0.0), True))
    # front cutout: the blade's open end; rear cutout: the handle's front opening
    blade_loop = [v2(h, y) for y, h in blade_section] + [v2(-h, y) for y, h in reversed(blade_section)]
    blade_loop = dedupe(blade_loop)
    handle_loop = [v2(h, y) for y, h in handle_front] + [v2(-h, y) for y, h in reversed(handle_front)]
    handle_loop = dedupe(handle_loop)
    mesh = Mesh("K03 crossguard")
    sides = []
    for sigma, cut in ((1, blade_loop), (-1, handle_loop)):
        def normal(p, lab, c, sigma=sigma):
            d = out_idx.query(p)[0]
            if d < 1e-4 and round_terms(p)[2] > 0.05:
                n2 = out_idx.normal_at(*out_idx.query(p)[1:])
                return FRONT.in_plane(-n2 if ccw else n2)
            q = p + (c - p).normalized() * 0.01 if d < 0.02 or lab == "bore" else p
            gx, gy = grad2(lambda r: field(lab, r, sigma), q)
            return FRONT.normal(sigma, gx, gy)

        def uv(p, lab, P, sigma=sigma):
            # U down the face with the side profile unfolded, V across: monotone in (z, y), so fold-free
            if lab in ("face", "corner"):
                return (p.y + profile_extra(sigma, p.y), sigma * p.x)
            du = unfold(p, sigma)
            if lab == "bottom":
                # U across the bar (world Y) with the corner rounds unfolded; V the surface's own arc length down the
                # bottom's side-profile round and perimeter round (one chart from y 42.5 to the bottom wall)
                return (sigma * (p.x + du.x), -bottom_arc(p, sigma))
            return (p.y + du.y + profile_extra(sigma, p.y), sigma * (p.x + du.x))

        def material(c, lab, pocket, cut=cut):
            return None if contains(c, cut) else GUARD

        sides.append({"sigma": sigma, "value": (lambda p, sigma=sigma: value(p, sigma)), "label": label,
                      "normal": normal, "uv": uv, "material": material, "constraints": [(cut, True)]})

    def wall(a, b):
        return {"mat": GUARD, "feature": "crossguard and ring"}

    build_slab(mesh, FRONT, outer, [bore], rows, sides, wall, "crossguard and ring")
    return mesh.finish(collection, palette)


# ================================================================ the butt cap

C_X0, C_X1 = 285.0, 300.0
C_HALF, C_TOP_R, C_BOT_R = 13.5, 8.5, 9.5       # concept top view 27 wide; the handle's section grown to the cap
C_TOP_Y = -1.5
C_REAR_R = 3.0                                  # concept top view: rear corners r3
SLOT = (291.0, 2.2, 6.2, 2.0)                   # concept T-slot: back x, ceiling y, floor y, corner (a 4 mm milled end)
NECK = (293.0, 2.2, 1.5)                        # top channel of the T: front x, half-width (concept 4.4), plan corner r
LANYARD = (293.0, 28.4, 6.5, 4.2, 0.9)          # concept lanyard(293, 28.4, 6.5, 4.2) and its 0.9 mm rim
HEX_AT, HEX_R, HEX_DEPTH = (293.0, 16.5), 2.6, 1.2
HEAD_R, HEAD_SUNK, HEAD_CHAMFER, SOCKET_R, SOCKET_DEPTH = 2.05, 0.3, 0.2, 1.0, 0.8
# r02 (mechanism F6): window and tooth 1.0 forward (aft land 1.6); the window runs 3.5 deep, to the lever's
# underside, so its 0.2 running clearance round the tooth reads as an opening into the lever channel, not a floor.
TOOTH = (296.0, 298.2, 2.0, 4.6, 296.8, 6.0)    # latch tooth: x0, x1, half-width, top y, ramp start x, ramp foot y
# r03 (verify S1): the tooth turns with the lever about its pivot pin (schematics/k03-mechanism.svg), so its rear face
# and the window's aft wall are arcs about the pivot, 0.2 apart: the tooth's upper rear corner keeps its radius as
# it drops instead of swinging 0.59 into a straight wall. The lever's rear foot ends at y 9.3 (was 9.7) so the
# released lever clears the y 11.8 channel floor by 0.2.
LATCH_PIVOT = v2(280.2, 12.0)
TOOTH_R = (v2(TOOTH[1], TOOTH[5]) - LATCH_PIVOT).length        # 18.974: the ramp foot's radius
WINDOW_R = TOOTH_R + 0.2
LATCH_FOOT_Y = 9.3


def pivot_arc_x(radius, y):
    return LATCH_PIVOT.x + math.sqrt(max(0.0, radius * radius - (y - LATCH_PIVOT.y) ** 2))


WINDOW = (295.8, pivot_arc_x(WINDOW_R, 6.2), 2.2, LATCH_FOOT_Y - 6.2)   # x0, x1 at the slot floor, half-width, depth

CAP_POLY = fillet([(C_X0, C_TOP_Y), (C_X1, C_TOP_Y, 1.5), (C_X1, SLOT[1]), (SLOT[0], SLOT[1], SLOT[3]),
                   (SLOT[0], SLOT[2], SLOT[3]), (C_X1, SLOT[2]), (C_X1, 37.0, 2.5), (288.0, 37.0, 2.0), (C_X0, 34.0)],
                  step_deg=10.0)
_CAP_BOT = fillet([(C_X0, 34.0), (288.0, 37.0, 2.0), (C_X1, 37.0, 2.5), (C_X1, 20.0)], closed=False, step_deg=10.0)
CAP_YBOT = Profile([q for q in _CAP_BOT if q.y >= 34.0 - 1e-9])


def cap_ytop(x):
    if x <= C_X1 - 1.5:
        return C_TOP_Y
    c = x - (C_X1 - 1.5)
    return C_TOP_Y + 1.5 - math.sqrt(max(0.0, 2.25 - c * c))


def cap_ytop_slope(x):
    if x <= C_X1 - 1.5:
        return 0.0
    c = x - (C_X1 - 1.5)
    return c / math.sqrt(max(1e-12, 2.25 - c * c))


def cap_rear_round(x):
    """Plan-view rear corner round r3: (shrink, d shrink / dx, unfold extra)."""
    q = x - (C_X1 - C_REAR_R)
    if q <= 0:
        return 0.0, 0.0, 0.0
    root = math.sqrt(max(1e-12, C_REAR_R * C_REAR_R - q * q))
    return C_REAR_R - root, q / root, C_REAR_R * math.asin(clamp(q / C_REAR_R)) - q


def cap_section(p):
    yt, yb = cap_ytop(p.x), CAP_YBOT(p.x)
    rear = cap_rear_round(p.x)
    return (section_half(clamp(p.y, yt, yb), yt, yb, C_HALF - C_TOP_R, C_HALF - C_BOT_R, C_TOP_R - rear[0],
                         C_BOT_R - rear[0]), rear)


CAP_U_FROM = 296.0                              # ahead of every rear round (r3 plan from 297, r2.5 from 297.5)


def cap_u(p, steps=64):
    """Arc length of the cap flank along x at fixed y, from the front face (polyline, clustered toward p)."""
    if p.x <= CAP_U_FROM:
        return p.x - X0
    total, prev = 0.0, None
    for k in range(steps + 1):
        u = k / steps
        x = CAP_U_FROM + (p.x - CAP_U_FROM) * (1.0 - (1.0 - u) ** 2)
        cur = (x, cap_section(v2(x, p.y))[0][0])
        if prev is not None:
            total += math.hypot(cur[0] - prev[0], cur[1] - prev[1])
        prev = cur
    return CAP_U_FROM - X0 + total


def neck_half(x):
    nx0, nhalf, nr = NECK
    if x < nx0 - 1e-9:
        return 0.0
    if x >= nx0 + nr:
        return nhalf
    return nhalf - nr + math.sqrt(max(0.0, nr * nr - (nx0 + nr - x) ** 2))


def cap_outline(handle_rear):
    nx0, _, nr = NECK
    neck_x = [nx0 + nr - nr * math.cos(math.radians(15 * k)) for k in range(7)]
    arc_x = [q.x for q in CAP_POLY if q.y < 0.0 - 1e-4 and q.x > C_X1 - 1.5 + 1e-4]
    front_y = sorted({y for y, _ in handle_rear} | {0.0})
    pts = []
    n = len(CAP_POLY)
    for i in range(n):
        a, b = CAP_POLY[i], CAP_POLY[(i + 1) % n]
        pts.append(a)
        lo_x, hi_x, lo_y, hi_y = min(a.x, b.x) + 1e-4, max(a.x, b.x) - 1e-4, min(a.y, b.y) + 1e-4, max(a.y, b.y) - 1e-4
        if abs(a.x - C_X0) < 1e-4 and abs(b.x - C_X0) < 1e-4:
            extra = [v2(C_X0, y) for y in front_y if lo_y < y < hi_y]
        elif abs(a.y - b.y) < 1e-4 and abs(a.y - C_TOP_Y) < 1e-4:
            extra = [v2(x, a.y) for x in neck_x if lo_x < x < hi_x]
        elif abs(a.y - b.y) < 1e-4 and abs(a.y - SLOT[1]) < 1e-4:
            extra = [v2(x, a.y) for x in neck_x + arc_x if lo_x < x < hi_x]
        elif abs(a.y - b.y) < 1e-4 and abs(a.y - SLOT[2]) < 1e-4:
            extra = [v2(x, a.y) for x in WINDOW[:2] if lo_x < x < hi_x]
        else:
            extra = []
        extra.sort(key=lambda q: (q - a).length)
        pts += extra
    return dedupe(resample(dedupe(pts), 5.0, True)), neck_x, arc_x


def build_cap(collection, palette, handle_rear):
    outline, neck_x, arc_x = cap_outline(handle_rear)
    lx, ly, lw, lh, lrim = LANYARD
    lanyard = obround(lx, ly, lw, lh, 12)
    lanyard_rim = obround(lx, ly, lw + 2 * lrim, lh + 2 * lrim, 12)
    lan_idx = SegIndex([(lanyard, True)], cell=1.0)
    hexloop = hexagon(*HEX_AT, HEX_R)
    head = hexagon(*HEX_AT, HEAD_R)

    def label(p):
        return "lanyard" if lan_idx.query(p)[0] < lrim else "body"    # by distance: hole-outline vertices too

    def field(lab, p):
        sec, rear = cap_section(p)
        h = sec[0]
        if lab == "lanyard":
            h -= lrim - lan_idx.query(p)[0]
        return h

    def grad(p, lab):
        (h, hy, hyt, hyb, hsh, w, s), (shrink, dshrink, extra) = cap_section(p)
        gx = hyt * cap_ytop_slope(p.x) + hyb * CAP_YBOT.slope(p.x) + hsh * dshrink
        gy = hy
        if lab == "lanyard":
            dx, dy = grad2(lambda r: lan_idx.query(r)[0], p, 1e-4)
            gx += dx
            gy += dy
        return gx, gy

    def uv(p, sigma):
        # r02 (topology F1): U is the surface's own arc length along x at fixed y, so it unfolds the plan r3 rear
        # round and the side-view r1.5 / r2.5 rear corners the way the handle's front round is unfolded; the chart
        # ends on their tangent lines with the rear face (an outline wall with its own chart)
        # V: section arc length from the handle axis (y 17), not from the top centre line, so the flat sides stay
        # V = y - 17 while the plan round shrinks the section's corner radii
        (h, hy, hyt, hyb, hsh, w, s), (shrink, dshrink, extra) = cap_section(p)
        s17 = cap_section(v2(p.x, 17.0))[0][6]
        return cap_u(p), -sigma * (s - s17)

    # A grid of straight rows (the section rounds' 15-degree stations) and columns (the plan round's, and the
    # side-view lip and corner arcs' stations): straight constraints leave no near-collinear ears on the flanks.
    rows = []
    # r03 (verify N1, N2, N7): the section-round rows follow the true 15-degree stations where the section's top or
    # bottom moves (the lip x 285-290, the rear rounds x > 297), and stay straight between, so no lip or corner
    # triangle spans a round diagonally
    plan_x = {round(C_X1 - C_REAR_R + C_REAR_R * math.sin(math.radians(15 * k)), 6) for k in range(6)}
    top_x = {round(q.x, 6) for q in CAP_POLY if q.y < 0.0 and q.x > C_X1 - 1.5 + 1e-4}
    bot_x = {round(q.x, 6) for q in CAP_POLY if q.y > 34.0 + 1e-4 and C_X0 + 1e-4 < q.x < C_X1 - 1e-4 and abs(q.y - 37.0) > 1e-4}
    # the rows' vertices sit on the column stations (the outline's own arc stations), so a row never puts a vertex a
    # hair from a column or the lanyard rim
    xs_top = sorted({C_X0 - 0.5, 297.0, C_X1} | plan_x | top_x)          # ends on the rear face: no crossing at the corner
    xs_bot = sorted({C_X0 - 0.5, C_X0, 290.0, 297.0, C_X1 + 0.5} | plan_x | bot_x)
    for k in range(1, 7):
        f = 1.0 - math.cos(math.radians(15 * k))
        top = [v2(x, cap_ytop(min(x, C_X1)) + (C_TOP_R - cap_rear_round(min(x, C_X1))[0]) * f) for x in xs_top]
        bot = [v2(x, CAP_YBOT(max(C_X0, min(x, C_X1))) - (C_BOT_R - cap_rear_round(min(x, C_X1))[0]) * f) for x in xs_bot]
        rows.append((dedupe(simplify_dp(top, 0.002), closed=False), False))
        rows.append((dedupe(simplify_dp(bot, 0.002), closed=False), False))
    # r02 (topology F4): the r1.5 top-rear stations run only above the handle axis and the r2.5 bottom-rear ones only
    # below it; a plan r3 station within 0.1 mm of an arc station gives way to it (no sliver pairs, no fold)
    near = lambda x, xs: any(abs(x - q) < 0.1 for q in xs)
    for x in sorted(plan_x):
        y0 = 17.0 if near(x, top_x) else -2.0
        y1 = 17.0 if near(x, bot_x) else 38.0
        if y1 > y0:
            rows.append(([v2(x, y0), v2(x, y1)], False))
    for x in sorted(top_x):
        rows.append(([v2(x, -2.0), v2(x, 17.0)], False))
    for x in sorted(bot_x):
        rows.append(([v2(x, 17.0), v2(x, 38.0)], False))
    rows.append((lanyard_rim, True))
    # r02 (topology F2): where the lip rises (x 285-290) the bottom round starts at CAP_YBOT(x) - 9.5, not at the
    # straight row y 27.5; a row on that true start keeps the flat flank's normals exactly lateral. It stops at
    # x 288.85, the front of the lanyard rim.
    # (r02's separate lip row on the bottom round's true start is now the k = 6 row above)
    mesh = Mesh("K03 butt cap")
    sides = []
    for sigma in (1, -1):
        pockets = [{"loop": hexloop, "depth": HEX_DEPTH, "wall": CAP, "wall_feature": "hex counterbore"}]

        def material(c, lab, pocket):
            if pocket is not None:
                return None if contains(c, head) else SHADOW
            return CAP

        def feature_of(c, lab, pocket):
            if pocket is not None:
                return "hex counterbore"
            return "lanyard chamfer" if lab == "lanyard" else "butt cap body"

        def normal(p, lab, c, sigma=sigma):
            q = p + (c - p).normalized() * 0.02 if p.x > C_X1 - 1e-3 else p
            gx, gy = grad(q, lab)
            return SIDE.normal(sigma, gx, gy)

        sides.append({"sigma": sigma, "value": lambda p: max(0.0, field(label(p), p)), "label": label,
                      "normal": normal, "uv": (lambda p, lab, P, sigma=sigma: uv(p, sigma)), "material": material,
                      "constraints": [(hexloop, True), (head, True)], "pockets": pockets, "feature_of": feature_of})
    rear_poly = list(handle_rear)

    def handle_gap(p):
        for (y0, h0), (y1, h1) in zip(rear_poly, rear_poly[1:]):
            if y0 - 1e-4 <= p.y <= y1 + 1e-4:
                t = 0.0 if y1 - y0 < 1e-12 else (p.y - y0) / (y1 - y0)
                return h0 + (h1 - h0) * t
        return 0.0

    neck_gap = lambda p: neck_half(p.x)
    # wall columns split where a neighbouring surface meets a vertex: the neck's front wall on the top and
    # on the slot, the latch window's ends on the slot floor, the handle's top edge on the front face
    split_points = (((NECK[0], C_TOP_Y), [neck_half(NECK[0])]), ((NECK[0], SLOT[1]), [neck_half(NECK[0])]),
                    ((WINDOW[0], SLOT[2]), [WINDOW[2]]), ((WINDOW[1], SLOT[2]), [WINDOW[2]]),
                    ((C_X0, 0.0), [H_TOP_FLAT]))

    def splits_at(p):
        for (x, y), s in split_points:
            if abs(p.x - x) < 1e-4 and abs(p.y - y) < 1e-4:
                return s
        return ()

    def wall(a, b):
        m = (a + b) / 2
        spec = {"mat": CAP, "feature": "butt cap body", "splits_at": splits_at}
        if (m - v2(lx, ly)).length < 4.5:
            spec.update(mat=SHADOW, feature="lanyard bore")
        elif a.x < C_X0 + 1e-4 and b.x < C_X0 + 1e-4:
            spec["feature"] = "butt cap front face"
            if m.y > 0.0:
                spec["gap"] = handle_gap
                spec["min_rim"] = 0.05              # topology F2a: no front rim where it is under 0.05 mm
        elif SLOT[0] - 1e-4 < m.x < C_X1 - 1e-4 and SLOT[1] - 1e-4 < m.y < SLOT[2] + 1e-4:
            spec["feature"] = "T-slot"
            if abs(a.y - SLOT[2]) < 1e-4 and abs(b.y - SLOT[2]) < 1e-4 and WINDOW[0] < m.x < WINDOW[1]:
                spec["gap"] = lambda p: WINDOW[2]
            elif abs(a.y - SLOT[1]) < 1e-4 and abs(b.y - SLOT[1]) < 1e-4 and m.x > NECK[0]:
                spec["gap"] = neck_gap
        elif m.y < SLOT[1] and m.x > NECK[0]:
            spec["gap"] = neck_gap
        return spec

    loops = build_slab(mesh, SIDE, outline, [lanyard], rows, sides, wall, "butt cap body")
    # The neck of the T-slot: a U in plan (x, z) from the top surface down to the slot ceiling, built as a
    # ladder between the top's and the ceiling's actual outline stations (no T-junctions).
    outer = max(loops, key=lambda lp: abs(signed_area(lp)))
    nx0, nhalf, nr = NECK
    xs = nx0 + nr
    n_out = len(outer)
    i_top = next(i for i, q in enumerate(outer) if abs(q.x - xs) < 1e-4 and abs(q.y - C_TOP_Y) < 1e-4)
    i_bot = next(i for i, q in enumerate(outer) if abs(q.x - xs) < 1e-4 and abs(q.y - SLOT[1]) < 1e-4)
    chain = []
    for step in (1, -1):                            # the chain from the top station around the rear to the slot
        i, c = i_top, [outer[i_top]]
        while i != i_bot:
            i = (i + step) % n_out
            c.append(outer[i])
        if max(q.x for q in c) > C_X1 - 1e-4 and min(q.x for q in c) > xs - 1e-4:
            chain = c
            break
    world = lambda p, y: Vector((X0 - p.x, p.y, Y0 - y)) * MM
    pts, tris = cdt(chain)                          # the side walls: planar polygons at z = +-2.2
    for z, ny in ((nhalf, -1.0), (-nhalf, 1.0)):
        for t in tris:
            mesh.tri([world(v2(pts[i].x, z), pts[i].y) for i in t], SHADOW, [(pts[i].x - X0, -pts[i].y) for i in t],
                     [Vector((0.0, ny, 0.0))] * 3, "T-slot neck")
    # the U front: two quarter arcs and the flat front, same stations on the top and on the slot
    stations = ([v2(x, neck_half(x)) for x in sorted(neck_x, reverse=True)] + [v2(nx0, 0.0)] +
                [v2(x, -neck_half(x)) for x in sorted(neck_x)])

    def plan_normal(p):
        if p.x >= xs - 1e-4:
            return v2(0.0, -1.0 if p.y > 0 else 1.0)
        if abs(p.y) <= nhalf - nr + 1e-4:
            return v2(1.0, 0.0)
        c = v2(xs, (nhalf - nr) * (1 if p.y > 0 else -1))
        return (c - p).normalized()

    acc = 0.0
    for a, b in zip(stations, stations[1:]):
        L = (b - a).length
        na, nb = plan_normal(a), plan_normal(b)
        wa, wb = Vector((-na.x, na.y, 0.0)), Vector((-nb.x, nb.y, 0.0))
        mesh.quad([world(a, C_TOP_Y), world(b, C_TOP_Y), world(b, SLOT[1]), world(a, SLOT[1])], SHADOW,
                  [(acc, -C_TOP_Y), (acc + L, -C_TOP_Y), (acc + L, -SLOT[1]), (acc, -SLOT[1])], [wa, wb, wb, wa],
                  "T-slot neck")
        acc += L
    # The latch window under the tooth: a vertical front wall, an aft wall on the pivot arc (r03, verify S1), two
    # planar side walls and a floor at the lever's foot round the tooth's footprint.
    wx0, wx1, wh, wd = WINDOW
    y0, y1 = SLOT[2], SLOT[2] + wd
    xs = sorted({q.x for q in outer if abs(q.y - SLOT[2]) < 1e-4 and wx0 - 1e-4 <= q.x <= wx1 + 1e-4})
    ys = [y0 + (y1 - y0) * k / 8 for k in range(9)]
    aft = [v2(pivot_arc_x(WINDOW_R, y), y) for y in ys]
    aft[0] = v2(xs[-1], y0)
    wpt = lambda x, z, y: Vector((X0 - x, z, Y0 - y)) * MM
    for z0, z1 in ((wh, 0.0), (0.0, -wh)):           # front wall, vertical, facing aft (+x into the window)
        mesh.quad([wpt(xs[0], z0, y0), wpt(xs[0], z1, y0), wpt(xs[0], z1, y1), wpt(xs[0], z0, y1)], SHADOW,
                  [(z0, -y0), (z1, -y0), (z1, -y1), (z0, -y1)], [Vector((-1.0, 0.0, 0.0))] * 4, "latch window")
    acc = 0.0
    for a, b in zip(aft, aft[1:]):                   # aft wall on the arc, facing the pivot
        na, nb = (LATCH_PIVOT - a).normalized(), (LATCH_PIVOT - b).normalized()
        wa, wb = Vector((-na.x, 0.0, -na.y)), Vector((-nb.x, 0.0, -nb.y))
        L = (b - a).length
        for z0, z1 in ((-wh, 0.0), (0.0, wh)):
            mesh.quad([wpt(a.x, z0, a.y), wpt(a.x, z1, a.y), wpt(b.x, z1, b.y), wpt(b.x, z0, b.y)], SHADOW,
                      [(z0, -acc), (z1, -acc), (z1, -acc - L), (z0, -acc - L)], [wa, wa, wb, wb], "latch window")
        acc += L
    side = [v2(x, y0) for x in xs] + aft[1:] + [v2(xs[0], y1)]
    sp, st = cdt(side)                               # side walls: planar, at z = +-2.2, facing the window's middle
    for z, nz in ((wh, -1.0), (-wh, 1.0)):
        for t in st:
            mesh.tri([wpt(sp[i].x, z, sp[i].y) for i in t], SHADOW, [(sp[i].x - X0, -sp[i].y) for i in t],
                     [Vector((0.0, nz, 0.0))] * 3, "latch window", facing=Vector((0.0, nz, 0.0)))
    xb = aft[-1].x
    rect = [v2(xs[0], -wh), v2(xb, -wh), v2(xb, 0.0), v2(xb, wh), v2(xs[0], wh), v2(xs[0], 0.0)]
    tx0, th = TOOTH[0], TOOTH[2]
    tb = pivot_arc_x(TOOTH_R, y1)
    foot = [v2(tx0, -th), v2(tb, -th), v2(tb, th), v2(tx0, th)]
    pts, tris = cdt(rect, [foot])
    for t in tris:
        cos = [Vector((X0 - pts[i].x, pts[i].y, Y0 - y1)) * MM for i in t]
        mesh.tri(cos, SHADOW, [(pts[i].x - X0, pts[i].y) for i in t], [Vector((0, 0, 1))] * 3, "latch window")
    return mesh.finish(collection, palette)


# ================================================================ hardware (controls slot)

def prism(mesh, frame, loop, sigma, s0, s1, mat, feature, chamfer=0.0, top_holes=(), smooth_deg=30.0):
    """A part standing on a host face along the slab axis (side sigma), from s0 to s1, open at its seat."""
    if signed_area(loop) < 0:
        loop = loop[::-1]
    n = len(loop)
    seg_n = []
    for k in range(n):
        d = (loop[(k + 1) % n] - loop[k]).normalized()
        seg_n.append(v2(d.y, -d.x))                 # CCW loop: outward on the right
    vert_n = outline_normals(loop, smooth_deg)[1]   # r03 (verify M2): exact radial normals at arc tangent points
    top = offset_loop(loop, chamfer) if chamfer > 0 else loop
    sw = s1 - chamfer
    acc = [0.0]
    for k in range(n):
        acc.append(acc[-1] + (loop[(k + 1) % n] - loop[k]).length)
    up = frame.c * sigma
    for k in range(n):
        j = (k + 1) % n
        na = vert_n[k] if vert_n[k] is not None else seg_n[k]
        nb = vert_n[j] if vert_n[j] is not None else seg_n[k]
        wa, wb = frame.in_plane(na), frame.in_plane(nb)
        cos = [frame.mm(loop[k], sigma * s0), frame.mm(loop[j], sigma * s0), frame.mm(loop[j], sigma * sw),
               frame.mm(loop[k], sigma * sw)]
        mesh.quad([c * MM for c in cos], mat, [(acc[k], s0), (acc[k + 1], s0), (acc[k + 1], sw), (acc[k], sw)],
                  [wa, wb, wb, wa], feature)
        if chamfer > 0:
            ca, cb = (wa + up).normalized(), (wb + up).normalized()
            cos = [frame.mm(loop[k], sigma * sw), frame.mm(loop[j], sigma * sw), frame.mm(top[j], sigma * s1),
                   frame.mm(top[k], sigma * s1)]
            r = chamfer * math.sqrt(2.0)
            mesh.quad([c * MM for c in cos], mat,
                      [(acc[k], sw), (acc[k + 1], sw), (acc[k + 1], sw + r), (acc[k], sw + r)], [ca, cb, cb, ca], feature)
    u, v = chart_basis(frame, (0.0, 0.0), (1.0, 0.0), sigma)
    pts, tris = cdt(top, list(top_holes))
    for t in tris:
        cos = [frame.mm(pts[i], sigma * s1) for i in t]
        mesh.tri([c * MM for c in cos], mat, [(c.dot(u), c.dot(v)) for c in cos], [up] * 3, feature)


def socket(mesh, frame, loop, sigma, s_top, depth, mat, feature):
    """A pocket into a part's top face: inward walls and a floor."""
    if signed_area(loop) < 0:
        loop = loop[::-1]
    n = len(loop)
    up = frame.c * sigma
    acc = 0.0
    for k in range(n):
        a, b = loop[k], loop[(k + 1) % n]
        d = (b - a).normalized()
        inward = frame.in_plane(v2(-d.y, d.x))
        L = (b - a).length
        cos = [frame.mm(a, sigma * s_top), frame.mm(b, sigma * s_top), frame.mm(b, sigma * (s_top - depth)),
               frame.mm(a, sigma * (s_top - depth))]
        mesh.quad([c * MM for c in cos], mat, [(acc, 0.0), (acc + L, 0.0), (acc + L, -depth), (acc, -depth)],
                  [inward] * 4, feature)
        acc += L
    u, v = chart_basis(frame, (0.0, 0.0), (1.0, 0.0), sigma)
    pts, tris = cdt(loop)
    for t in tris:
        cos = [frame.mm(pts[i], sigma * (s_top - depth)) for i in t]
        mesh.tri([c * MM for c in cos], mat, [(c.dot(u), c.dot(v)) for c in cos], [up] * 3, feature)


def build_hardware(collection, palette):
    mesh = Mesh("K03 hardware")
    cx, cy, w, h = PILL
    pill = pill_loops()[0]                          # the same outline as its seat in the handle
    ridges = [obround(cx, cy + dy, w - 4.4, 0.6, 6) for dy in (-0.9, 0.9)]     # two 0.6 mm grip ridges, 0.3 high
    base = H_HALF - PILL_POCKET
    top = H_HALF + PILL_PROUD
    for sigma in (1, -1):
        prism(mesh, SIDE, pill, sigma, base, top, CTRL, "release pill", chamfer=0.3, top_holes=ridges)
        for r in ridges:
            prism(mesh, SIDE, r, sigma, top, top + 0.3, CTRL, "release pill ridges")
        head = hexagon(*HEX_AT, HEAD_R)
        sock = hexagon(*HEX_AT, SOCKET_R)
        s1 = C_HALF - HEAD_SUNK
        prism(mesh, SIDE, head, sigma, C_HALF - HEX_DEPTH, s1, CTRL, "hex screw", chamfer=HEAD_CHAMFER, top_holes=[sock])
        socket(mesh, SIDE, sock, sigma, s1, SOCKET_DEPTH, SHADOW, "hex screw socket")
    # latch tooth: its side profile extruded across the slot, seated in the window (open at its foot)
    tx0, tx1, th, ty, rx, ry = TOOTH
    yf = SLOT[2] + WINDOW[3]
    rear = [v2(pivot_arc_x(TOOTH_R, ry + (yf - ry) * k / 8), ry + (yf - ry) * k / 8) for k in range(9)]
    rear[0] = v2(tx1, ry)
    prof = [v2(tx0, yf), v2(tx0, ty), v2(rx, ty)] + rear
    on_arc = set(range(3, len(prof)))
    world = lambda q, z: Vector((X0 - q.x, z, Y0 - q.y))
    acc = 0.0
    for i, (a, b) in enumerate(zip(prof, prof[1:])):
        d = (b - a).normalized()
        nn = v2(d.y, -d.x)                          # front -> top -> ramp -> back: the outside is on the right (x, y-down)
        n3 = Vector((-nn.x, 0.0, -nn.y))
        if i in on_arc and i + 1 in on_arc:          # the rear face: radial normals about the pivot (r03)
            ra, rb = (a - LATCH_PIVOT).normalized(), (b - LATCH_PIVOT).normalized()
            na_, nb_ = Vector((-ra.x, 0.0, -ra.y)), Vector((-rb.x, 0.0, -rb.y))
        else:
            na_ = nb_ = n3
        L = (b - a).length
        cos = [world(a, -th), world(b, -th), world(b, th), world(a, th)]
        mesh.quad([c * MM for c in cos], CTRL, [(acc, -th), (acc + L, -th), (acc + L, th), (acc, th)], [na_, nb_, nb_, na_],
                  "latch tooth", facing=n3)
        acc += L
    pts, tris = cdt(prof)
    for z in (-th, th):
        for t in tris:
            cos = [world(pts[i], z) * MM for i in t]
            mesh.tri(cos, CTRL, [(pts[i].x - X0, -pts[i].y) for i in t], [Vector((0, 1 if z > 0 else -1, 0))] * 3,
                     "latch tooth")
    return mesh.finish(collection, palette)


# ================================================================ export

def material(name, color, metallic, roughness):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1.0)
    result.metallic = metallic
    result.roughness = roughness
    result.use_backface_culling = True
    return result


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


PLANAR_ANGLE = 0.02      # K-09 H4: faces within this many degrees of one plane form a planar region
PLANAR_NORMAL = 0.25     # ... when every corner normal is within this many degrees of the plane normal


def outline_planar(obj):
    """K-09 H4 (hygiene): re-triangulate planar regions with flat shading normals from their outlines alone.
    A region is a connected set of faces with one material, coplanar within PLANAR_ANGLE, every corner normal
    within PLANAR_NORMAL of the plane normal and one affine UV map. Returns (regions, triangles removed)."""
    me = obj.data
    polys = me.polygons
    if not me.uv_layers:
        return 0, 0
    cn = [Vector(c.vector) for c in me.corner_normals]
    uvd = me.uv_layers.active.data
    co = [v.co.copy() for v in me.vertices]
    edge_faces = {}
    for p in polys:
        for k in p.edge_keys:
            edge_faces.setdefault(k, []).append(p.index)
    limit_a, limit_c = math.radians(PLANAR_ANGLE), math.cos(math.radians(PLANAR_NORMAL))
    loop_uv = {}
    for p in polys:
        for li in p.loop_indices:
            loop_uv[(p.index, me.loops[li].vertex_index)] = Vector(uvd[li].uv)
    flat = [all(cn[li].dot(p.normal) > limit_c for li in p.loop_indices) for p in polys]
    seen, regions = set(), []
    for seed in polys:
        if seed.index in seen or not flat[seed.index]:
            continue
        n0, c0, mat = seed.normal.copy(), seed.center.copy(), seed.material_index
        region, stack = [seed.index], [seed.index]
        seen.add(seed.index)
        while stack:
            f = polys[stack.pop()]
            for k in f.edge_keys:
                for g in edge_faces[k]:
                    if g in seen or not flat[g]:
                        continue
                    q = polys[g]
                    if q.material_index != mat or q.normal.angle(n0, 0.0) > limit_a or abs((q.center - c0).dot(n0)) > 2e-7:
                        continue
                    if any((loop_uv[(f.index, v)] - loop_uv[(g, v)]).length > 1e-7 for v in k):
                        continue
                    if not all(cn[li].dot(n0) > limit_c for li in q.loop_indices):
                        continue
                    seen.add(g)
                    region.append(g)
                    stack.append(g)
        if len(region) > 1:
            regions.append((region, n0, c0, mat))
    plans = []
    for region, n0, c0, mat in regions:
        count = {}
        for f in region:
            for k in polys[f].edge_keys:
                count[k] = count.get(k, 0) + 1
        boundary = [k for k, c in count.items() if c == 1]
        verts = {v for f in region for v in polys[f].vertices}
        on_boundary = {v for k in boundary for v in k}
        adj = {}
        for a, b in boundary:
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
        if any(len(x) != 2 for x in adj.values()):
            continue
        loops, used = [], set()
        for start in sorted(adj):
            if start in used:
                continue
            loop, prev, cur = [start], None, start
            used.add(start)
            while True:
                nxt = [x for x in adj[cur] if x != prev]
                nxt = nxt[0] if nxt else None
                if nxt is None or nxt == start:
                    break
                loop.append(nxt)
                used.add(nxt)
                prev, cur = cur, nxt
            loops.append(loop)
        tri_old = sum(len(polys[f].vertices) - 2 for f in region)
        tri_new = len(on_boundary) + 2 * (len(loops) - 1) - 2
        if tri_new >= tri_old:
            continue
        ax = (Vector((1, 0, 0)) if abs(n0.x) < 0.9 else Vector((0, 1, 0))).cross(n0).normalized()
        ay = n0.cross(ax)
        to2 = {v: Vector(((co[v] - c0).dot(ax) * 1000.0, (co[v] - c0).dot(ay) * 1000.0)) for v in verts}
        samples = [(to2[v], loop_uv[(f, v)]) for f in region for v in polys[f].vertices]
        sx = sum(p.x for p, _ in samples) / len(samples)
        sy = sum(p.y for p, _ in samples) / len(samples)
        su = sum((uv for _, uv in samples), Vector((0.0, 0.0))) / len(samples)
        a11 = sum((p.x - sx) ** 2 for p, _ in samples)
        a12 = sum((p.x - sx) * (p.y - sy) for p, _ in samples)
        a22 = sum((p.y - sy) ** 2 for p, _ in samples)
        det = a11 * a22 - a12 * a12
        if abs(det) < 1e-18:
            continue
        bx = sum(((uv - su) * (p.x - sx) for p, uv in samples), Vector((0.0, 0.0)))
        by = sum(((uv - su) * (p.y - sy) for p, uv in samples), Vector((0.0, 0.0)))
        gx = (bx * a22 - by * a12) / det
        gy = (by * a11 - bx * a12) / det
        if max((su + gx * (p.x - sx) + gy * (p.y - sy) - uv).length for p, uv in samples) > 1e-5:
            continue
        loops.sort(key=lambda lp: -abs(signed_area([to2[v] for v in lp])))
        pts2, edges, faces, index_of = [], [], [], []
        for lp in loops:
            if signed_area([to2[v] for v in lp]) < 0:
                lp = lp[::-1]
            start = len(pts2)
            pts2.extend(to2[v] for v in lp)
            index_of.extend(lp)
            ids = list(range(start, len(pts2)))
            faces.append(ids)
            edges.extend((ids[k], ids[(k + 1) % len(ids)]) for k in range(len(ids)))
        out_pts, _, tris, orig_verts, _, origins = delaunay_2d_cdt(pts2, edges, faces, 1, 1e-7, True)
        if len(out_pts) != len(pts2) or any(len(ov) != 1 for ov in orig_verts):
            continue
        holes = set(range(1, len(loops)))
        new = []
        for t, src in zip(tris, origins):
            if 0 in src and not (holes & set(src)):
                ids = [index_of[orig_verts[i][0]] for i in t]
                a, b, c = (co[i] for i in ids)
                if (b - a).cross(c - a).length < 2e-12:
                    new = None
                    break
                new.append(ids)
        if not new or len(new) != tri_new:
            continue
        plans.append((set(region), new, n0, mat, {v: loop_uv[(f, v)] for f in region for v in polys[f].vertices}))
    if not plans:
        return 0, 0

    def vkey(p):
        return (round(p.x * 1e8), round(p.y * 1e8), round(p.z * 1e8))

    keep = {}
    changed = set().union(*(p[0] for p in plans))
    for p in polys:
        if p.index in changed:
            continue
        fk = frozenset(vkey(co[v]) for v in p.vertices)
        for li in p.loop_indices:
            keep[(fk, vkey(co[me.loops[li].vertex_index]))] = cn[li]
    removed = sum(sum(len(polys[f].vertices) - 2 for f in rset) - len(new) for rset, new, _, _, _ in plans)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    bm.verts.ensure_lookup_table()
    layer = bm.loops.layers.uv.active
    smooth = {i: bm.faces[i].smooth for i in changed}
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in sorted(changed)], context="FACES_ONLY")
    flat_normals = {}
    for rset, new, n0, mat, uvs in plans:
        flag = smooth[min(rset)]
        for ids in new:
            face = bm.faces.new([bm.verts[i] for i in ids])
            face.material_index = mat
            face.smooth = flag
            face.normal_update()
            if face.normal.dot(n0) < 0:
                face.normal_flip()
            for loop in face.loops:
                loop[layer].uv = uvs[loop.vert.index]
            flat_normals[frozenset(vkey(v.co) for v in face.verts)] = n0
    bmesh.ops.delete(bm, geom=[e for e in bm.edges if not e.link_faces], context="EDGES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.to_mesh(me)
    bm.free()
    co = [v.co.copy() for v in me.vertices]
    normals = []
    for p in me.polygons:
        fk = frozenset(vkey(co[v]) for v in p.vertices)
        n_flat = flat_normals.get(fk)
        for li in p.loop_indices:
            normals.append(n_flat if n_flat is not None else keep[(fk, vkey(co[me.loops[li].vertex_index]))])
    me.normals_split_custom_set(normals)
    return len(plans), removed


def clean_exported_triangles(gltf, binary):
    """Drop triangles that collapse after float32 conversion (K-09/K-24)."""
    views, accessors = gltf["bufferViews"], gltf["accessors"]
    dropped = 0
    for model in gltf["meshes"]:
        for primitive in model["primitives"]:
            points = accessors[primitive["attributes"]["POSITION"]]
            index = accessors[primitive["indices"]]
            pv, iv = views[points["bufferView"]], views[index["bufferView"]]
            start = 8 + pv.get("byteOffset", 0) + points.get("byteOffset", 0)
            stride = pv.get("byteStride", 12)
            verts = [struct.unpack_from("<3f", binary, start + i * stride) for i in range(points["count"])]
            start = 8 + iv.get("byteOffset", 0) + index.get("byteOffset", 0)
            fmt = {5121: "B", 5123: "H", 5125: "I"}[index["componentType"]]
            indices = struct.unpack_from(f"<{index['count']}{fmt}", binary, start)
            kept = []
            for o in range(0, len(indices), 3):
                tri = indices[o:o + 3]
                a, b, c = (verts[i] for i in tri)
                ab = [b[i] - a[i] for i in range(3)]
                ac = [c[i] - a[i] for i in range(3)]
                cr = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
                if math.hypot(*cr) >= 1e-12:
                    kept.extend(tri)
            if len(kept) != len(indices):
                dropped += (len(indices) - len(kept)) // 3
                index["count"] = len(kept)
                struct.pack_into(f"<{len(kept)}{fmt}", binary, start, *kept)
                index["min"], index["max"] = [min(kept)], [max(kept)]
    return dropped


def _read_floats(gltf, binary, index, width):
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    start = 8 + view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = view.get("byteStride", 4 * width)
    return [struct.unpack_from(f"<{width}f", binary, start + i * stride) for i in range(acc["count"])], start, stride


def recompute_tangents(gltf, binary):
    """Deterministic tangents (after K-24 r04): per-vertex sums of the UV-area-weighted dP/du and dP/dv in index order,
    against the normal; w from the glTF (V-down) handedness. Compared with the exporter's MikkTSpace values."""
    accessors = gltf["accessors"]
    angles, flips, total, worst = [], 0, 0, []
    for model in gltf["meshes"]:
        for primitive in model["primitives"]:
            attributes = primitive["attributes"]
            if "TANGENT" not in attributes:
                continue
            pos, _, _ = _read_floats(gltf, binary, attributes["POSITION"], 3)
            nor, _, _ = _read_floats(gltf, binary, attributes["NORMAL"], 3)
            uvs, _, _ = _read_floats(gltf, binary, attributes["TEXCOORD_0"], 2)
            old, t_start, t_stride = _read_floats(gltf, binary, attributes["TANGENT"], 4)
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
                g = 1.0 if r > 0 else -1.0          # area-weighted dP/du, dP/dv (dP/du * |r|): slivers count little
                s = [(e1[k] * dv2 - e2[k] * dv1) * g for k in range(3)]
                t = [(e2[k] * du1 - e1[k] * du2) * g for k in range(3)]
                for i in (i0, i1, i2):
                    a, b = su[i], sv[i]
                    a[0] += s[0]
                    a[1] += s[1]
                    a[2] += s[2]
                    b[0] += t[0]
                    b[1] += t[1]
                    b[2] += t[2]
            for i, (n, s, t) in enumerate(zip(nor, su, sv)):
                d = s[0] * n[0] + s[1] * n[1] + s[2] * n[2]
                tx, ty, tz = s[0] - n[0] * d, s[1] - n[1] * d, s[2] - n[2] * d
                length = math.sqrt(tx * tx + ty * ty + tz * tz)
                if length < 1e-12:
                    ax = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
                    d = ax[0] * n[0] + ax[1] * n[1] + ax[2] * n[2]
                    tx, ty, tz = ax[0] - n[0] * d, ax[1] - n[1] * d, ax[2] - n[2] * d
                    length = math.sqrt(tx * tx + ty * ty + tz * tz)
                tx, ty, tz = tx / length, ty / length, tz / length
                bx, by, bz = n[1] * tz - n[2] * ty, n[2] * tx - n[0] * tz, n[0] * ty - n[1] * tx
                w = -1.0 if bx * t[0] + by * t[1] + bz * t[2] > 0 else 1.0
                o = old[i]
                ol = math.sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2])
                ang = None
                if ol > 1e-9:
                    cosang = max(-1.0, min(1.0, (o[0] * tx + o[1] * ty + o[2] * tz) / ol))
                    ang = math.degrees(math.acos(cosang))
                    angles.append(ang)
                flip = (o[3] < 0) != (w < 0)
                flips += flip
                if flip or (ang is not None and ang > 5.0):
                    p = pos[i]
                    worst.append({"mesh": model["name"], "material": gltf["materials"][primitive["material"]]["name"],
                                  "conceptMm": [round(185.0 - p[0] * 1000, 2), round(17.0 - p[1] * 1000, 2), round(-p[2] * 1000, 2)],
                                  "angleDeg": None if ang is None else round(ang, 1), "handednessFlip": flip})
                total += 1
                struct.pack_into("<4f", binary, t_start + i * t_stride, tx, ty, tz, w)
    angles.sort()
    pct = lambda q: round(angles[min(len(angles) - 1, int(q * (len(angles) - 1)))], 2) if angles else None
    worst.sort(key=lambda e: (-(e["angleDeg"] or 0.0), e["conceptMm"]))
    return {"reference": "Blender 4.5 glTF exporter MikkTSpace tangents of the same export, before replacement",
            "vertices": total, "handednessMismatches": flips,
            "angleDeg": {"p50": pct(0.5), "p95": pct(0.95), "p99": pct(0.99), "max": pct(1.0)},
            "over5DegOrFlipped": len(worst), "handednessCases": [c for c in worst if c["handednessFlip"]],
            "largestAngleCases": worst[:40]}


def post_process(path):
    payload = path.read_bytes()
    size = struct.unpack_from("<I", payload, 12)[0]
    end = 20 + size
    gltf = json.loads(payload[20:end])
    binary = bytearray(payload[end:])
    dropped = clean_exported_triangles(gltf, binary)
    check = recompute_tangents(gltf, binary)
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
    return dropped, check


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
    data = bpy.data.cameras.new("K-03 review camera")
    data.type = "ORTHO"
    data.clip_start = 0.001
    data.clip_end = 5.0
    scene.camera = bpy.data.objects.new("K-03 review camera", data)
    scene.collection.objects.link(scene.camera)
    target = Vector((0.035, 0.0, 0.005))
    scene.camera.location = target + 0.8 * Vector((0.65, 1.0, 0.45)).normalized()
    scene.camera.rotation_euler = (target - scene.camera.location).to_track_quat("-Z", "Y").to_euler()
    data.ortho_scale = 0.36


def main(out):
    global VARIANT
    VARIANT = kf.variant_from_argv()
    stem = kf.output_stem("k03", VARIANT)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    out.mkdir(parents=True, exist_ok=True)
    palette = [material(*finish) for finish in finishes()]
    cols = [collection(name) for name in ("01 Blade", "02 Crossguard and muzzle ring", "03 Handle",
                                          "04 Butt cap", "05 Hardware", "06 Recess shadow")]
    Mesh.recess = Mesh("K03 recess-shadow")
    stage = lambda name: print(f"K-03 stage: {name}", flush=True)
    marks = blade_marks()
    stage("markings")
    blade, blade_section, creases = build_blade(cols[0], palette, marks)
    stage("blade")
    handle, handle_front, handle_rear, _ = build_handle(cols[2], palette)
    stage("handle")
    guard = build_guard(cols[1], palette, blade_section, handle_front)
    stage("crossguard")
    cap = build_cap(cols[3], palette, handle_rear)
    stage("butt cap")
    hardware = build_hardware(cols[4], palette)
    stage("hardware")
    recess, Mesh.recess = Mesh.recess, None
    recess = recess.finish(cols[5], palette)
    meshes = [blade, guard, handle, cap, hardware, recess]
    planar = {}
    for obj in meshes:
        regions, removed = outline_planar(obj)
        planar[obj.name] = {"regions": regions, "trianglesRemoved": removed}
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    prepare_display(bpy.context.scene)
    if kf.writes_blend(VARIANT):
        bpy.ops.wm.save_as_mainfile(filepath=str(out / "k03.blend"))
    destination = out / f"{stem}.glb"
    bpy.ops.export_scene.gltf(filepath=str(destination), export_format="GLB", use_selection=True,
                              export_apply=True, export_yup=True, export_tangents=True,
                              export_animations=False, export_skins=False, export_cameras=False,
                              export_lights=False)
    dropped, check = post_process(destination)
    report = {"objects": {}, "outlinePlanar": planar, "exportCollapsedTrianglesDropped": dropped,
              "creaseConstraints": len(creases), "markingAreaMm2": {str(k): round(v["region"].area, 3) for k, v in marks.items()}}
    total = 0
    primitives = 0
    for obj in meshes:
        data = obj.data
        data.calc_loop_triangles()
        tris = len(data.loop_triangles)
        total += tris
        per_slot = {}
        for t in data.loop_triangles:
            name = data.materials[t.material_index].name
            per_slot[name] = per_slot.get(name, 0) + 1
        primitives += len(per_slot)
        report["objects"][obj.name] = {"triangles": tris, "vertices": len(data.vertices), "perSlot": per_slot,
                                       "features": json.loads(obj["k03_features"]),
                                       "openEdges": obj["k03_open_edges"], "nonManifoldEdges": obj["k03_nonmanifold_edges"],
                                       "foldFlips": obj["k03_fold_flips"]}
    report["triangles"] = total
    report["primitives"] = primitives
    (out / f"{stem}-build-report.json").write_text(json.dumps(report, indent=1, sort_keys=True))
    (out / f"{stem}-tangent-check.json").write_text(json.dumps(check, indent=1, sort_keys=True))
    print(f"K-03 build ({VARIANT}): {len(meshes)} objects, {primitives} primitives, {total} triangles -> {destination}")


if __name__ == "__main__":
    main(Path(sys.argv[sys.argv.index("--") + 1]).resolve())
