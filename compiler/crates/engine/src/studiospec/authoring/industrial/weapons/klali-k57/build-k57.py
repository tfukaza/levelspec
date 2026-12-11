"""Build the original Klali K-57 "Hailstorm" (Option A "Sleet") armour-piercing SMG prop in Blender 4.5, r01.

blender --background --factory-startup --threads 1 --python build-k57.py -- <output-dir> [--variant y2k]

Writes <output-dir>/k57.blend, <output-dir>/k57.glb, <output-dir>/k57-build-stats.json and
<output-dir>/k57-nodes.json (moving nodes and sockets as built; measure-hailstorm.py adds clearances).
The Tokyo Y2K variant (`--variant y2k`) writes k57-y2k.glb, k57-y2k-build-stats.json and k57-y2k-nodes.json and no
.blend: pill slots, rounded housing edges, the same slots and sockets (../README.md, section 3).

v0.2: the grip bar is the family KG-22 rifle module (../klali_family.py, ../README.md section 2): 22-degree rake, 47 x 30
flat-flank R8 / R6 section, panel, strip, six backstrap grooves, emblem and hand socket from the standard; the thumbhole
re-rakes to 22 degrees at its 51.5 width. Thumbhole loop deviations are recorded at the K-57 layout below.

Governing source: concept Option A "Sleet" (../concept/src/option-a.mjs and skeleton.mjs, 1 SVG unit = 1 mm),
the builder layout ../schematics/k57-mechanism.svg (drawn first, the same numbers), the real-part packet
../references/real-pdw-components.md and the mechanism research recorded in ../reviews/r01-builder-ledger.json.

Frames. Concept: X rearward from the muzzle face, Y to the gun's left, Z up from the bore (mm). Model: metres,
muzzle +X, left flank +Y, Z up; origin x = 0 at the trigger face (concept X 174), z = 0 at the upper/lower
parting plane (concept Z -14), y = 0 on the centre plane: x = 174 - X, y = Y, z = Z + 14 (mm). Bore z +14.

Moving parts are separate objects named with Klali's node names (magazine, action, trigger), each with its
origin at its pivot; everything else is the static body. Methods are the K-09 / K-24 / K-86 family's (the mesh,
CDT, molded-slab, recess, lathe, marking and export helpers below are the K-86 r01 frozen source's, unchanged).
Only the Python standard library, bpy, bmesh and mathutils are used.
"""

import json
import math
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import delaunay_2d_cdt

sys.dont_write_bytecode = True                       # no __pycache__ in the catalog library
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import klali_family as kf                            # noqa: E402  (KG-22 grip standard and the Y2K variant switch)

# v0.2: the build variant ("standard" or "y2k", from `-- <outdir> [--variant y2k]`); main() sets it before building.
VARIANT = "standard"


def y2k():
    return VARIANT == "y2k"

MM = 0.001
UV_TILE_MM = 250.0
X0, Z0 = 174.0, 14.0             # concept point (X, Z) = (174, -14) is the model origin
BORE_Z = 14.0

# GLB material slots: 0-18 keep the family meanings (K-24 / K-86); 19 is new (round cases). Slots that the K-57
# does not use (8, 11, 16, 17) are written as placeholder materials so every index keeps its family meaning.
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
    ("markings-polymer", (0.110, 0.111, 0.113), 0.00, 0.70),
    ("heel-cap", (0.135, 0.136, 0.139), 0.00, 0.60),
    ("stock-body", (0.082, 0.083, 0.085), 0.00, 0.72),
    ("butt-pad", (0.030, 0.030, 0.031), 0.00, 0.90),
    ("magazine", (0.105, 0.098, 0.086), 0.00, 0.45),
    ("magazine-baseplate", (0.044, 0.045, 0.046), 0.00, 0.72),
    ("graphic-upper", (0.280, 0.282, 0.286), 0.05, 0.56),
    ("magazine-panel", (0.064, 0.065, 0.066), 0.00, 0.70),
    ("scope-body", (0.040, 0.041, 0.043), 0.30, 0.50),
    ("sight-glass", (0.020, 0.030, 0.045), 0.60, 0.08),
    ("round-case", (0.420, 0.300, 0.120), 0.90, 0.32),
    ("round-bullet", (0.300, 0.305, 0.315), 0.60, 0.35),
)
UNUSED_SLOTS = ("polymer-band", "stock-body", "magazine-panel", "scope-body")
(POLY, GRIP, UPPER, CTRL, METAL, MARK_UPPER, LED, SHADOW, BAND, MARK_POLY, HEEL, STOCK, PAD, MAG,
 MAG_BASE, GRAPHIC, MAG_PANEL, SCOPE, GLASS, BRASS, BULLET) = range(len(FINISHES))
X_AXIS = Vector((1.0, 0.0, 0.0))
Y_AXIS = Vector((0.0, 1.0, 0.0))
Z_AXIS = Vector((0.0, 0.0, 1.0))


def W(x, y, z):
    """Model millimetres to Blender metres."""
    return Vector((x * MM, y * MM, z * MM))


def S(X, Z):
    """Concept side point (X rearward from the muzzle face, Z up from the bore) to model (x, z) mm."""
    return Vector((X0 - X, Z + Z0))


def P3(X, Y, Z):
    """Concept point to Blender metres."""
    return W(X0 - X, Y, Z + Z0)


def side_point(p, y):
    """2D side-plane point (x, z) plus a lateral y (mm) to Blender metres."""
    return Vector((p[0] * MM, y * MM, p[1] * MM))


def ease(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def smoother(t):
    t = max(0.0, min(1.0, t))
    return t * t * t * (t * (6 * t - 15) + 10)


def lerp(a, b, t):
    return a + (b - a) * t


# ---------------------------------------------------------------- mesh assembly

class Mesh:
    """Faces with welded vertices (so separately built panels share edges), explicit per-corner
    UVs in millimetres, sharp-edge marks. Every face is smooth shaded; edges sharper than the split
    angle and marked edges are split."""

    def __init__(self, name, axis=None):
        assert len(name.encode()) <= 63, name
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

    def finish(self, collection, materials, closed=False, sharp_angle=30.0, recalc=True):
        bm = self.bm
        if recalc:
            bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.normal_update()
        if closed:
            bad = [e for e in bm.edges if not e.is_manifold]
            if bad:
                where = [tuple(tuple(round(c / MM, 2) for c in v.co) for v in e.verts) for e in bad[:8]]
                raise ValueError(f"{self.name}: {len(bad)} non-manifold edges: {where}")
        limit = math.cos(math.radians(sharp_angle))
        for face in bm.faces:
            face.smooth = True
        for edge in bm.edges:
            faces = edge.link_faces
            edge.smooth = len(faces) == 2 and faces[0].normal.dot(faces[1].normal) > limit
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
            for axis in (self.axis(face.calc_center_median()), Y_AXIS, Z_AXIS):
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
    """Sample an absolute M/L/H/V/Q/Z SVG path. Z closes with a subdivided straight segment."""
    tokens, number = [], ""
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
    points, cmd, i = [], None, 0
    cur, start = Vector((0, 0)), Vector((0, 0))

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
            end = Vector(take(2)) if cmd == "L" else (Vector((take(1)[0], cur.y)) if cmd == "H" else Vector((cur.x, take(1)[0])))
            straight(cur, end)
            cur = end
        elif cmd == "Q":
            c = Vector(take(2))
            end = Vector(take(2))
            count = max(2, math.ceil(((c - cur).length + (end - c).length) / spacing))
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


def ccw(loop):
    return loop if signed_area(loop) > 0 else loop[::-1]


def inward_normals(loop, closed=True, is_ccw=None):
    is_ccw = signed_area(loop) > 0 if is_ccw is None else is_ccw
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
            normals.append(Vector((-t.y, t.x)) if is_ccw else Vector((t.y, -t.x)))
        n = normals[0] + normals[-1]
        n = n.normalized() if n.length > 1e-9 else normals[0]
        result.append(n * (1.0 / max(0.35, n.dot(normals[0]))))
    return result


def offset(loop, distance, closed=True, is_ccw=None):
    """Miter offset; positive distances move into a closed loop."""
    distances = distance if isinstance(distance, (list, tuple)) else [distance] * len(loop)
    return [p + n * d for p, n, d in zip(loop, inward_normals(loop, closed, is_ccw), distances)]


def contains(point, loop):
    u, v = point[0], point[1]
    inside = False
    n = len(loop)
    for index in range(n):
        a, b = loop[index], loop[(index + 1) % n]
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
    best = (1e18, 0, 0.0)
    for index, (a, d, inv) in enumerate(segs):
        t = max(0.0, min(1.0, (p - a).dot(d) * inv))
        q = (p - a - d * t).length_squared
        if q < best[0]:
            best = (q, index, t)
    return math.sqrt(best[0]), best[1], best[2]


def rounded_rect(x0, z0, x1, z1, r, corner=4):
    pts = []
    r = min(r, (x1 - x0) / 2, (z1 - z0) / 2)
    for cx, cz, start in ((x1 - r, z0 + r, -90), (x1 - r, z1 - r, 0), (x0 + r, z1 - r, 90), (x0 + r, z0 + r, 180)):
        for k in range(corner + 1):
            a = math.radians(start + 90 * k / corner)
            pts.append(Vector((cx + r * math.cos(a), cz + r * math.sin(a))))
    return dedupe(pts)


def circle(cx, cz, r, count, phase=0.0):
    return [Vector((cx + r * math.cos(phase + k * math.tau / count), cz + r * math.sin(phase + k * math.tau / count)))
            for k in range(count)]


def dedupe(pts, eps=1e-6):
    out = []
    for p in pts:
        if not out or (p - out[-1]).length > eps:
            out.append(p)
    if len(out) > 2 and (out[0] - out[-1]).length <= eps:
        out.pop()
    return out


def arc_lengths(loop, scale=1.0, closed=True):
    acc = [0.0]
    pairs = zip(loop, loop[1:] + loop[:1]) if closed else zip(loop, loop[1:])
    for a, b in pairs:
        acc.append(acc[-1] + (b - a).length * scale)
    return acc


def densify(points, max_len, closed=True):
    out = []
    n = len(points)
    for i in range(n if closed else n - 1):
        a, b = points[i], points[(i + 1) % n]
        count = max(1, math.ceil((b - a).length / max_len))
        out.extend(a.lerp(b, k / count) for k in range(count))
    if not closed:
        out.append(points[-1])
    return out


def fillet(poly, radius, segs=6, radii=None):
    """Round the corners of a polygon (per-corner radii optional); arcs tangent to both edges."""
    out = []
    n = len(poly)
    for i, p in enumerate(poly):
        r = radius if radii is None else radii[i]
        a, b = poly[i - 1], poly[(i + 1) % n]
        u, v = (a - p), (b - p)
        lu, lv = u.length, v.length
        if r <= 1e-9 or lu < 1e-9 or lv < 1e-9:
            out.append(p.copy())
            continue
        u, v = u / lu, v / lv
        cosang = max(-1.0, min(1.0, u.dot(v)))
        ang = math.acos(cosang)
        if ang < 1e-3 or abs(math.pi - ang) < 1e-3:
            out.append(p.copy())
            continue
        d = r / math.tan(ang / 2)
        d = min(d, lu * 0.5, lv * 0.5)
        r_eff = d * math.tan(ang / 2)
        p0, p1 = p + u * d, p + v * d
        bis = (u + v).normalized()
        centre = p + bis * (r_eff / math.sin(ang / 2))
        a0 = math.atan2(p0.y - centre.y, p0.x - centre.x)
        a1 = math.atan2(p1.y - centre.y, p1.x - centre.x)
        da = (a1 - a0 + math.pi) % math.tau - math.pi
        for k in range(segs + 1):
            t = a0 + da * k / segs
            out.append(Vector((centre.x + r_eff * math.cos(t), centre.y + r_eff * math.sin(t))))
    return dedupe(out)


def cdt(outer, holes=(), constraints=(), steiner=()):
    """Constrained triangulation of a planar region. Returns points and triangles (CCW)."""
    positions, edges, faces = [], [], []
    for loop in [outer, *holes]:
        loop = ccw(list(loop))
        start = len(positions)
        positions.extend(Vector((p.x, p.y)) for p in loop)
        idx = list(range(start, len(positions)))
        faces.append(idx)
        edges.extend((idx[k], idx[(k + 1) % len(idx)]) for k in range(len(idx)))
    for line, closed in constraints:
        if len(line) < 2:
            continue
        start = len(positions)
        positions.extend(Vector((p.x, p.y)) for p in line)
        count = len(line)
        edges.extend((start + k, start + (k + 1) % count) for k in range(count if closed else count - 1))
    positions.extend(Vector((p.x, p.y)) for p in steiner)
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 1, 1e-5, True)
    hole_ids = set(range(1, 1 + len(holes)))
    kept = [tuple(t) for t, src in zip(tris, origins) if 0 in src and not (hole_ids & set(src))]
    used = sorted({i for t in kept for i in t})
    remap = {i: n for n, i in enumerate(used)}
    pts = [Vector(points[i]) for i in used]
    out = []
    for t in kept:
        a, b, c = (remap[i] for i in t)
        if (pts[b] - pts[a]).cross(pts[c] - pts[a]) < 0:
            b, c = c, b
        out.append((a, b, c))
    return pts, out


def union_region(loops):
    """Triangulated union of overlapping closed loops (delaunay_2d_cdt 'inside constraints')."""
    positions, edges, faces = [], [], []
    for loop in loops:
        loop = ccw(list(loop))
        start = len(positions)
        positions.extend(Vector((p.x, p.y)) for p in loop)
        idx = list(range(start, len(positions)))
        faces.append(idx)
        edges.extend((idx[k], idx[(k + 1) % len(idx)]) for k in range(len(idx)))
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 1, 1e-5, True)
    pts = [Vector(p) for p in points]
    out = []
    for t, src in zip(tris, origins):
        if not src:
            continue                    # enclosed but inside no input loop: a letter's counter
        a, b, c = t
        area = (pts[b] - pts[a]).cross(pts[c] - pts[a])
        longest = max((pts[b] - pts[a]).length, (pts[c] - pts[b]).length, (pts[a] - pts[c]).length)
        if abs(area) < 1e-4 or abs(area) / max(longest, 1e-9) < 2e-3:
            continue                    # slivers (under 2 microns across) that float32 export could flip
        out.append((a, b, c) if area > 0 else (a, c, b))
    used = sorted({i for t in out for i in t})
    remap = {i: n for n, i in enumerate(used)}
    return [pts[i] for i in used], [tuple(remap[i] for i in t) for t in out]



def clean_loop(lp):
    """Drop repeated points and back-tracking spikes from a boundary loop (they would make reversed walls)."""
    changed = True
    while changed and len(lp) > 3:
        changed = False
        n = len(lp)
        for i in range(n):
            a, b, c = lp[i - 1], lp[i], lp[(i + 1) % n]
            d1, d2 = b - a, c - b
            if d1.length < 1e-5 or d2.length < 1e-5 or d1.normalized().dot(d2.normalized()) < -0.98:
                del lp[i]
                changed = True
                break
    return lp

def boundary_loops(tris):
    """Ordered boundary loops (vertex index lists) of a triangulated region (CCW outer, CW holes)."""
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
    while nxt:
        start = min(nxt)
        loop = [start]
        cur = nxt[start].pop(0)
        if not nxt[start]:
            del nxt[start]
        while cur != start:
            loop.append(cur)
            following = nxt[cur].pop(0)
            if not nxt[cur]:
                del nxt[cur]
            cur = following
        loops.append(loop)
    return loops


class SegmentGrid:
    """Spatial hash of segments for clearance queries (mm)."""

    def __init__(self, polylines, cell=8.0):
        self.cell = cell
        self.cells = {}
        for line, closed in polylines:
            for a, d, inv in segments(line, closed):
                lo = (min(a.x, a.x + d.x), min(a.y, a.y + d.y))
                hi = (max(a.x, a.x + d.x), max(a.y, a.y + d.y))
                for i in range(int(math.floor(lo[0] / cell)), int(math.floor(hi[0] / cell)) + 1):
                    for j in range(int(math.floor(lo[1] / cell)), int(math.floor(hi[1] / cell)) + 1):
                        self.cells.setdefault((i, j), []).append((a, d, inv))

    def clearance(self, p, limit):
        i0, j0 = int(math.floor(p.x / self.cell)), int(math.floor(p.y / self.cell))
        reach = int(limit // self.cell) + 1
        found = []
        for i in range(i0 - reach, i0 + reach + 1):
            for j in range(j0 - reach, j0 + reach + 1):
                found.extend(self.cells.get((i, j), ()))
        return nearest(p, found)[0] if found else 1e9


def clip_line(points, outer, holes, margin, closed=False):
    """Runs of a polyline that stay inside outer, outside holes and at least margin from every
    boundary, as constraint lines [(run, False)]."""
    grid = SegmentGrid([(outer, True)] + [(h, True) for h in holes], cell=6.0)
    ok = [contains(p, outer) and not any(contains(p, h) for h in holes) and grid.clearance(p, margin + 1) >= margin
          for p in points]
    runs, run = [], []
    for p, good in zip(points, ok):
        if good:
            run.append(p)
        else:
            if len(run) > 1:
                runs.append((run, False))
            run = []
    if len(run) > 1:
        runs.append((run, False))
    return runs


def fill_points(outer, holes, lines, step):
    """Sparse hexagonal Steiner fill, clear of every constraint line, against slivers."""
    grid = SegmentGrid(list(lines) + [(outer, True)] + [(h, True) for h in holes], cell=max(6.0, step))
    xs, ys = [p.x for p in outer], [p.y for p in outer]
    points, row = [], 0
    y = min(ys) + step * 0.5
    while y < max(ys):
        x = min(xs) + step * (0.5 + 0.5 * (row % 2))
        while x < max(xs):
            q = Vector((x, y))
            if contains(q, outer) and not any(contains(q, h) for h in holes) and grid.clearance(q, 0.6 * step) >= 0.6 * step:
                points.append(q)
            x += step
        y += step * 0.866
        row += 1
    return points


def newell(points):
    n = Vector((0.0, 0.0, 0.0))
    count = len(points)
    for i in range(count):
        a, b = points[i], points[(i + 1) % count]
        n.x += (a.y - b.y) * (a.z + b.z)
        n.y += (a.z - b.z) * (a.x + b.x)
        n.z += (a.x - b.x) * (a.y + b.y)
    return n


def oface(mesh, cos, mat, uvs=None, out=None):
    """Mesh.face with its winding chosen so the face normal agrees with the expected outward vector."""
    if out is not None and newell(cos).dot(out) < 0:
        cos = cos[::-1]
        uvs = uvs[::-1] if uvs else uvs
    return mesh.face(cos, mat, uvs)


# ------------------------------------------------------- molded slab construction

ROUND_ROWS = (0.06, 0.22, 0.45, 0.72)  # K-57 r02: four rows; quarter-round chord steps stay under 20 degrees
SMALL_ROWS = tuple(round(1.0 - math.cos(math.radians(a)), 5) for a in (22.5, 45.0, 67.5))   # r03: 0.07612, 0.29289, 0.61732


def edge_profile(t, shape):
    """Width-loss fraction at t = distance / extent: chamfer (shape 0) blended with a quarter round (1)."""
    t = max(0.0, min(1.0, t))
    return (1.0 - shape) * (1.0 - t) + shape * (1.0 - math.sqrt(max(0.0, 1.0 - (1.0 - t) ** 2)))


_ARC_TABLES = {}


def profile_extra(t, run_mm, rise_mm, shape):
    """3D arc length minus planar length from parameter t to the ramp's flat end (t = 1), mm."""
    key = (round(run_mm, 3), round(rise_mm, 3), round(shape, 2))
    table = _ARC_TABLES.get(key)
    if table is None:
        n = 64
        pts = [(k / n * key[0], key[1] * edge_profile(k / n, key[2])) for k in range(n + 1)]
        tail = [0.0] * (n + 1)
        for k in range(n - 1, -1, -1):
            tail[k] = tail[k + 1] + math.dist(pts[k], pts[k + 1])
        table = [tail[k] - (1 - k / n) * key[0] for k in range(n + 1)]
        _ARC_TABLES[key] = table
    x = max(0.0, min(1.0, t)) * (len(table) - 1)
    i = min(int(x), len(table) - 2)
    return table[i] + (table[i + 1] - table[i]) * (x - i)


def thin_rows(rows, min_len=0.3):
    """r03 (V3): drop row points closer than min_len to the last kept one. An offset row inside a small corner arc
    (radius minus extent under about 1.5 mm) packs its points far tighter than the flank's other vertices, and the CDT
    then leaves needle triangles against them (doubled area under 1e-9 m2)."""
    out = []
    for pts, closed in rows:
        kept = [pts[0]]
        for p in pts[1:-1]:
            if (p - kept[-1]).length >= min_len:
                kept.append(p)
        if len(pts) > 1:
            if (pts[-1] - kept[-1]).length < min_len and len(kept) > 1:
                kept[-1] = pts[-1]
            else:
                kept.append(pts[-1])
        if closed and len(kept) > 3 and (kept[-1] - kept[0]).length < min_len:
            kept.pop()
        if len(kept) > (2 if closed else 1):
            out.append((kept, closed))
    return out


def safe_offset(loop, dists, keep=None):
    """Offset constraint rows of a closed loop (positive inward), dropping folded points."""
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


class EdgeTreatment:
    """Per-vertex edge break along outline loops: (extent mm, width loss mm, round weight)."""

    CELL = 6.0

    def __init__(self, loops, params):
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
            for i in range(int(math.floor(lo[0] / self.CELL)), int(math.floor(hi[0] / self.CELL)) + 1):
                for j in range(int(math.floor(lo[1] / self.CELL)), int(math.floor(hi[1] / self.CELL)) + 1):
                    self.cells.setdefault((i, j), []).append(seg)

    def _cands(self, p):
        i0, j0 = int(math.floor(p.x / self.CELL)), int(math.floor(p.y / self.CELL))
        n = int(self.reach // self.CELL) + 1
        out = []
        for i in range(i0 - n, i0 + n + 1):
            for j in range(j0 - n, j0 + n + 1):
                out.extend(self.cells.get((i, j), ()))
        return out or self.segs

    def param(self, p):
        best = (1e18, None, None, 0.0)
        for a, d, inv, pa, pb, _ in self._cands(p):
            t = max(0.0, min(1.0, (p - a).dot(d) * inv))
            q = (p - a - d * t).length_squared
            if q < best[0]:
                best = (q, pa, pb, t)
        _, pa, pb, t = best
        return tuple(a + (b - a) * t for a, b in zip(pa, pb))

    def reduction(self, p):
        """The deeper break wins at a corner between two broken edges."""
        best = 0.0
        for a, d, inv, pa, pb, _ in self._cands(p):
            t = max(0.0, min(1.0, (p - a).dot(d) * inv))
            dist = (p - a - d * t).length
            cs = pa[0] + (pb[0] - pa[0]) * t
            if cs > 1e-9 and dist < cs:
                cy = pa[1] + (pb[1] - pa[1]) * t
                shape = pa[2] + (pb[2] - pa[2]) * t
                best = max(best, cy * edge_profile(dist / cs, shape))
        return best

    def round_offset(self, p, sigma=1.5):
        """(extra mm, outward unit direction) unfolding a rounded break's planar chart, or None."""
        cands = []
        for a, d, inv, pa, pb, away in self._cands(p):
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
            if cs <= 1e-9 or dist >= cs or shape <= 0 or cy <= 1e-6:
                continue
            out = (foot - p).normalized() if dist > 0.05 * cs else away
            total += out * (w * ease(shape / 0.3) * profile_extra(dist / cs, cs, cy, shape))
        if weight_sum <= 0 or total.length < 1e-9:
            return None
        total /= weight_sum
        return total.length, total.normalized()


def round_rows(loop, params, hole=False):
    sign = -1.0 if hole else 1.0
    rows = []
    big = lambda i: params[i][2] > 0.3 and params[i][0] >= 3.0 and params[i][1] > 0.05
    small = lambda i: params[i][2] > 0.3 and params[i][0] < 3.0 and params[i][1] > 0.05
    for fraction in ROUND_ROWS:
        rows += safe_offset(loop, [sign * fraction * prm[0] for prm in params], keep=big)
    for fraction in SMALL_ROWS:              # r03 (B4-fix): 22.5-degree steps, the largest step 22.5 (r02: 30.0)
        rows += safe_offset(loop, [sign * fraction * prm[0] for prm in params], keep=small)
    return rows


class Slab:
    """Two-sided molded part from a side outline in world (X, Z) mm.

    field(p) -> half width (mm) before edge breaks. Each outline loop gets an inset row at its
    break extent (hard split where the break has a chamfer component) and round rows. Flanks are
    CDT triangles at y = +/-width; the perimeter wall runs straight across, split on the centre
    line, and continues each side's flank chart (seam on the wall's centre line). Shading normals
    come from the field's gradient.
    """

    def __init__(self, name, outer, holes, params, field, *, side_material, wall_material, flank_uv,
                 rows=(), sharp_lines=(), steiner=(), fill=6.0, skip_wall=None, wall_hook=None, cut_side=None):
        self.name = name
        self.outer, self.holes = list(outer), [list(h) for h in holes]
        loops = [self.outer, *self.holes]
        self.params = params
        self.edges = EdgeTreatment(loops, params)
        self.field = field
        insets = safe_offset(self.outer, [prm[0] for prm in params[0]], keep=lambda i: params[0][i][1] > 0.05)
        for h, prm in zip(self.holes, params[1:]):
            insets += safe_offset(h, [-q[0] for q in prm], keep=lambda i, prm=prm: prm[i][1] > 0.05)
        rws = round_rows(self.outer, params[0])
        for h, prm in zip(self.holes, params[1:]):
            rws += round_rows(h, prm, hole=True)
        insets, rws = thin_rows(insets), thin_rows(rws)     # r03: weld row points closer than 0.3 mm (corner insets)
        lines = list(rows) + list(sharp_lines) + insets + rws
        stein = list(steiner)
        if fill:
            stein += fill_points(self.outer, self.holes, lines, fill)
        self.points, self.tris = cdt(self.outer, self.holes, lines, stein)
        self.widths = [field(p) - self.edges.reduction(p) for p in self.points]
        crease = []
        for loop, prm, hole in [(self.outer, params[0], False)] + [(h, q, True) for h, q in zip(self.holes, params[1:])]:
            crease += safe_offset(loop, [(-1 if hole else 1) * q[0] for q in prm],
                                  keep=lambda i, prm=prm: prm[i][2] < 0.95 and prm[i][1] > 0.05)
        crease += list(sharp_lines)
        self.crease_grid = SegmentGrid(crease, cell=6.0) if crease else None
        self.rim_grid = SegmentGrid([(lp, True) for lp in loops], cell=6.0)
        self.side_material, self.wall_material = side_material, wall_material
        self.planar_uv = flank_uv
        self.skip_wall, self.wall_hook = skip_wall, wall_hook
        self.cut_side = cut_side
        self.flank_count = 0

    def surface(self, p):
        return self.field(p) - self.edges.reduction(p)

    def flank_uv(self, p, side, centre=None):
        c = centre if centre is not None else p
        uv = self.planar_uv(p, side, c)
        corr = self.edges.round_offset(p)
        if corr is None:
            return uv
        extra, out = corr
        a = Vector(uv)
        j = Vector(self.planar_uv(p + out * 0.05, side, c)) - a
        return tuple(a + j.normalized() * extra) if j.length > 1e-9 else uv

    def build(self, mesh):
        pts, tris, widths = self.points, self.tris, self.widths
        on = lambda grid, q: grid is not None and grid.clearance(q, 0.01) < 2e-3
        sharp_pairs, seen = [], set()
        for t in tris:
            for a, b in zip(t, t[1:] + t[:1]):
                k = (min(a, b), max(a, b))
                if k in seen:
                    continue
                seen.add(k)
                pa, pb = pts[a], pts[b]
                mid = (pa + pb) / 2
                if on(self.crease_grid, pa) and on(self.crease_grid, pb) and on(self.crease_grid, mid):
                    sharp_pairs.append(k)
                elif on(self.rim_grid, pa) and on(self.rim_grid, pb) and on(self.rim_grid, mid):
                    prm = self.edges.param(mid)
                    if prm[1] > 0.05 and prm[2] < 0.95:
                        sharp_pairs.append(k)
        for side in (1, -1):
            for a, b in sharp_pairs:
                mesh.mark_sharp(side_point(pts[a], side * widths[a]), side_point(pts[b], side * widths[b]))
        self.flank_count = 0
        for side in (1, -1):
            for t in tris:
                centre = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
                if self.cut_side is not None and self.cut_side(centre, side):
                    continue
                order = t if side < 0 else (t[0], t[2], t[1])
                if mesh.face([side_point(pts[i], side * widths[i]) for i in order], self.side_material(centre, side),
                             [self.flank_uv(pts[i], side, centre) for i in order]):
                    self.flank_count += 1
        for loop in boundary_loops(tris):
            lp = [pts[i] for i in loop]
            count = len(loop)
            outs = []
            for k in range(count):
                a, b, c = lp[k - 1], lp[k], lp[(k + 1) % count]
                n1 = Vector(((b - a).y, -(b - a).x)).normalized()
                n2 = Vector(((c - b).y, -(c - b).x)).normalized()
                o = n1 + n2
                outs.append(o.normalized() if o.length > 1e-9 else n2)

            def unfold(k, half, cm, n_seg):
                """Rim UV (with the round unfold) and the planar chart's direction off the rim along the
                segment's own normal, so both ends of a wall quad unfold in parallel (no twist)."""
                p = lp[k]
                a = Vector(self.flank_uv(p, half, cm))
                a0 = Vector(self.planar_uv(p, half, cm))
                b = a + (Vector(self.planar_uv(p - n_seg * 0.5, half, cm)) - a0)
                return a, (-(b - a).normalized() if (b - a).length > 1e-9 else Vector((0.0, 1.0)))
            for k in range(count):
                kb = (k + 1) % count
                a, b = loop[k], loop[kb]
                pa, pb = pts[a], pts[b]
                if self.skip_wall is not None and self.skip_wall(pa, pb):
                    continue
                wa, wb = widths[a], widths[b]
                if self.wall_hook is not None and self.wall_hook(mesh, pa, pb, wa, wb):
                    continue
                mat = self.wall_material((pa + pb) / 2)
                d = pb - pa
                out3 = Vector((d.y, 0.0, -d.x))
                n_seg = Vector((d.y, -d.x)).normalized()
                cm = (pa + pb) / 2 - n_seg * 0.3
                for half in (1, -1):
                    ua, da_ = unfold(k, half, cm, n_seg)
                    ub, db_ = unfold(kb, half, cm, n_seg)
                    cos = [side_point(pa, half * wa), side_point(pb, half * wb), side_point(pb, 0.0), side_point(pa, 0.0)]
                    uvs = [tuple(ua), tuple(ub), tuple(ub + db_ * wb), tuple(ua + da_ * wa)]
                    oface(mesh, cos, mat, uvs, out3)
        return mesh

    def set_normals(self, obj, step=0.15):
        """Flank corners get the field gradient normal (per smooth fan). Vertices on a quarter-round or
        field-rounded rim get the wall's normal on every corner, so the round runs into the wall."""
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
        centres = [Vector((poly.center.x / MM, poly.center.z / MM)) for poly in data.polygons]
        flank = self.flank_count
        rim_cells = {}
        for li, loop in enumerate([self.outer, *self.holes]):
            for q, n in zip(loop, inward_normals(loop)):
                o = -n.normalized() if li == 0 else n.normalized()
                rim_cells.setdefault((int(math.floor(q.x / 3)), int(math.floor(q.y / 3))), []).append((q, Vector((o.x, 0.0, o.y))))

        def rim_normal(p):
            i0, j0 = int(math.floor(p.x / 3)), int(math.floor(p.y / 3))
            best = None
            for i in (i0 - 1, i0, i0 + 1):
                for j in (j0 - 1, j0, j0 + 1):
                    for q, n in rim_cells.get((i, j), ()):
                        if (q - p).length_squared < 1e-6:
                            best = n
            return best

        def grad(q, side, h=step):
            ex, ez = Vector((h, 0)), Vector((0, h))
            wx = (self.surface(q + ex) - self.surface(q - ex)) / (2 * h)
            wz = (self.surface(q + ez) - self.surface(q - ez)) / (2 * h)
            return Vector((-wx, side, -wz)).normalized()

        def fans(v, corners):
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
            return list(groups.values())

        for v, corners in around.items():
            co = data.vertices[v].co
            pv = Vector((co.x / MM, co.z / MM))
            side = 1 if co.y > 0 else -1
            has_wall = any(c[0] >= flank for c in corners)
            has_flank = any(c[0] < flank for c in corners)
            if has_wall and not has_flank:
                continue
            groups = fans(v, corners)
            for members in groups:
                fl = [c for c in members if c[0] < flank]
                if not fl:
                    continue
                if any(c[0] >= flank for c in members):
                    rn = rim_normal(pv)                    # a smooth rim: the round meets the wall tangentially
                    if rn is not None:
                        for c in members:
                            normals[c[1]] = tuple(rn)
                        continue
                if len(groups) > 1 or has_wall:
                    total = Vector((0.0, 0.0, 0.0))
                    for c in fl:
                        d = centres[c[0]] - pv
                        q = pv + d * min(1.0, 0.3 / d.length) if d.length > 1e-6 else pv
                        total += grad(q, side, 0.05)
                    n = tuple(total.normalized())
                else:
                    n = tuple(grad(pv, side))
                for c in fl:
                    normals[c[1]] = n
        data.normals_split_custom_set(normals)


# ------------------------------------------------------------ separate parts

def recess(mesh, stages, to3d, floor_mat, holes=(), floor_uv=None, wall_scale=1.0, steiner=()):
    """Connect offset loops at increasing depth; stages = [(loop, depth, material)]; to3d(p, depth)
    with depth into the part. Walls: loop arc length (mm) by depth; ledges and floors: floor_uv(p)."""
    s = arc_lengths(stages[0][0], wall_scale)
    first = stages[0][0]
    left_inside = signed_area(first) > 0          # interior on the left of each edge (any shape, convex or not)
    for (la, da, ma), (lb, db, _) in zip(stages, stages[1:]):
        n = len(la)
        for k in range(n):
            j = (k + 1) % n
            cos = [to3d(la[k], da), to3d(la[j], da), to3d(lb[j], db), to3d(lb[k], db)]
            ref = (la[k] + la[j]) / 2
            c3 = to3d(ref, da)
            up = to3d(ref, da - 1.0) - c3
            if abs(da - db) < 1e-9:
                uvs = [floor_uv(q) for q in (la[k], la[j], lb[j], lb[k])] if floor_uv else None
                out = up
            else:
                e = la[j] - la[k]
                into = Vector((-e.y, e.x)).normalized()
                if not left_inside:
                    into = -into
                out = (to3d(ref + into, da) - c3).normalized() + up.normalized() * 0.2
                uvs = [(s[k], da), (s[k + 1], da), (s[k + 1], db), (s[k], db)]
            oface(mesh, cos, ma, uvs, out)
    loop, depth, _ = stages[-1]
    pts, tris = cdt(loop, holes, (), steiner)         # (K-57: optional interior points for a curved floor)
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        out = to3d(c, depth - 1.0) - to3d(c, depth)
        oface(mesh, [to3d(pts[i], depth) for i in t], floor_mat, [floor_uv(pts[i]) for i in t] if floor_uv else None, out)


def panel(mesh, outer, holes, to3d, mat, lines=(), uv=None, steiner=(), mat_fn=None):
    """Planar CDT face; to3d(p, depth) with depth into the part (outward is depth -1)."""
    pts, tris = cdt(outer, holes, [(ln, False) for ln in lines], steiner)
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        out = to3d(c, -1.0) - to3d(c, 0.0)
        oface(mesh, [to3d(pts[i], 0.0) for i in t], mat_fn(c) if mat_fn else mat,
              [uv(pts[i]) for i in t] if uv else None, out)


def prism(mesh, loop, to3d, d0, d1, mat, chamfer=(0.0, 0.0), cap_mat=None, cap_uv=None, base_cap=True,
          top_holes=(), wall_mat=None):
    """Prism between heights d0 (embedded end) and d1 (exposed face); to3d(p, h) with h increasing
    outward. Walls: outline arc length by height; the exposed face and its chamfer ring: cap_uv(p)."""
    f0 = d0 if callable(d0) else (lambda p, c=d0: c)
    f1 = d1 if callable(d1) else (lambda p, c=d1: c)
    cap_uv = cap_uv or (lambda p: (p.x, p.y))
    loop = ccw(list(loop))
    inset, drop = chamfer
    s = arc_lengths(loop)
    n = len(loop)
    outs = [-q for q in inward_normals(loop)]
    wm = mat if wall_mat is None else wall_mat
    cm = mat if cap_mat is None else cap_mat
    for k in range(n):
        j = (k + 1) % n
        ref = (loop[k] + loop[j]) / 2
        e = loop[j] - loop[k]
        o2 = Vector((e.y, -e.x)).normalized()
        hm = (f0(ref) + f1(ref)) / 2
        out = to3d(ref + o2, hm) - to3d(ref, hm)
        oface(mesh, [to3d(loop[k], f0(loop[k])), to3d(loop[j], f0(loop[j])), to3d(loop[j], f1(loop[j]) - drop),
                     to3d(loop[k], f1(loop[k]) - drop)], wm,
              [(s[k], f0(loop[k])), (s[k + 1], f0(loop[j])), (s[k + 1], f1(loop[j]) - drop), (s[k], f1(loop[k]) - drop)], out)
    face_loop = loop
    if inset:
        face_loop = offset(loop, inset)
        for k in range(n):
            j = (k + 1) % n
            ref = (loop[k] + loop[j]) / 2
            e = loop[j] - loop[k]
            o2 = Vector((e.y, -e.x)).normalized()
            h = f1(ref)
            out = (to3d(ref + o2, h) - to3d(ref, h)).normalized() + (to3d(ref, h + 1.0) - to3d(ref, h)).normalized()
            oface(mesh, [to3d(loop[k], f1(loop[k]) - drop), to3d(loop[j], f1(loop[j]) - drop),
                         to3d(face_loop[j], f1(face_loop[j])), to3d(face_loop[k], f1(face_loop[k]))], cm,
                  [cap_uv(loop[k]), cap_uv(loop[j]), cap_uv(face_loop[j]), cap_uv(face_loop[k])], out)
    if base_cap:
        pts, tris = cdt(loop)
        for t in tris:
            c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
            oface(mesh, [to3d(pts[i], f0(pts[i])) for i in t], wm, [cap_uv(pts[i]) for i in t],
                  to3d(c, f0(c) - 1.0) - to3d(c, f0(c)))
    pts, tris = cdt(face_loop, top_holes)
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        oface(mesh, [to3d(pts[i], f1(pts[i])) for i in t], cm, [cap_uv(pts[i]) for i in t],
              to3d(c, f1(c) + 1.0) - to3d(c, f1(c)))


def lathe(mesh, prof, to3d, segs, r_ref, arc0=0.0, windows=None, phase=-math.pi / 2):
    """Revolve a profile [(radius, axial, material)] about an axis; to3d(radius, angle, axial).
    The profile starts on the axis at the front and keeps the material on its inner side
    (outward normal = (d_axial, -d_radius)). UVs: U = profile arc length (mm along the part),
    V = r_ref * angle (seam at the phase angle); discs get a planar chart. windows maps a profile
    segment index to (depth, [(k0, k1)], material): radial pockets in that band."""
    arc = [arc0]
    for (ra, da, _), (rb, db, _) in zip(prof, prof[1:]):
        arc.append(arc[-1] + math.hypot(ra - rb, da - db))
    angle = lambda k: phase + k * math.tau / segs
    vv = lambda k: r_ref * k * math.tau / segs
    for i, ((ra, da, ma), (rb, db, _)) in enumerate(zip(prof, prof[1:])):
        if abs(ra - rb) < 1e-9 and abs(da - db) < 1e-9:
            continue
        nr, na = (db - da), -(rb - ra)
        win = (windows or {}).get(i)
        rr = 0.5 * (ra + rb)
        radial = abs(rb - ra) > 2.0 * abs(db - da)
        scale = rr if rr < 0.6 * r_ref else r_ref
        for k in range(segs):
            a0, a1 = angle(k), angle(k + 1)
            am = 0.5 * (a0 + a1)
            dm = 0.5 * (da + db)
            out = to3d(rr + nr, am, dm + na) - to3d(rr, am, dm)
            if radial:
                uvs = [(r * math.cos(a), r * math.sin(a)) for r, a in ((ra, a0), (ra, a1), (rb, a1), (rb, a0))]
            else:
                uvs = [(arc[i], scale * k * math.tau / segs), (arc[i], scale * (k + 1) * math.tau / segs),
                       (arc[i + 1], scale * (k + 1) * math.tau / segs), (arc[i + 1], scale * k * math.tau / segs)]
            inside = win is not None and any(lo <= k % segs < hi for lo, hi in win[1])
            if not inside:
                oface(mesh, [to3d(ra, a0, da), to3d(ra, a1, da), to3d(rb, a1, db), to3d(rb, a0, db)], ma, uvs, out)
                continue
            depth, ranges, mat_in = win
            ri_a, ri_b = ra - depth, rb - depth
            fa, fb = to3d(ri_a, a0, da), to3d(ri_a, a1, da)
            ga, gb = to3d(ri_b, a1, db), to3d(ri_b, a0, db)
            oface(mesh, [fa, fb, ga, gb], mat_in, uvs, out)
            oface(mesh, [to3d(ra, a0, da), to3d(ra, a1, da), fb, fa], mat_in,
                  [(arc[i], vv(k)), (arc[i], vv(k + 1)), (arc[i] + depth, vv(k + 1)), (arc[i] + depth, vv(k))],
                  to3d(rr, am, db) - to3d(rr, am, da))
            oface(mesh, [to3d(rb, a1, db), to3d(rb, a0, db), gb, ga], mat_in,
                  [(arc[i + 1], vv(k + 1)), (arc[i + 1], vv(k)), (arc[i + 1] - depth, vv(k)), (arc[i + 1] - depth, vv(k + 1))],
                  to3d(rr, am, da) - to3d(rr, am, db))
            for nb, ea in ((k - 1, a0), (k + 1, a1)):
                if not any(lo <= nb % segs < hi for lo, hi in ranges):
                    oface(mesh, [to3d(ra, ea, da), to3d(rb, ea, db), to3d(ri_b, ea, db), to3d(ri_a, ea, da)], mat_in,
                          [(arc[i], 0.0), (arc[i + 1], 0.0), (arc[i + 1], depth), (arc[i], depth)],
                          to3d(rr - depth / 2, am, dm) - to3d(rr - depth / 2, ea, dm))


def loft(mesh, rings, to3d, mat, uv=None, closed=True, out_fn=None, mat_fn=None):
    """Connect consecutive rings (2D section point lists of equal count) at stations s:
    rings = [(s, points)]; to3d(point, s); out_fn(point, s) gives the expected outward vector."""
    for (sa, ra), (sb, rb) in zip(rings, rings[1:]):
        n = len(ra)
        for k in range(n if closed else n - 1):
            j = (k + 1) % n
            cos = [to3d(ra[k], sa), to3d(ra[j], sa), to3d(rb[j], sb), to3d(rb[k], sb)]
            mid = (ra[k] + ra[j] + rb[k] + rb[j]) / 4
            out = out_fn(mid, (sa + sb) / 2) if out_fn else None
            uvs = [uv(ra[k], sa), uv(ra[j], sa), uv(rb[j], sb), uv(rb[k], sb)] if uv else None
            oface(mesh, cos, mat_fn(mid, k) if mat_fn else mat, uvs, out)


def socket_screw(mesh, centre, radius, proud, embed, to3d, segs=10, socket=0.45, mat=CTRL):
    """Socket-head cap screw on a flat face: cylinder with a 0.3 mm top chamfer and a hex socket
    1.2 mm deep. to3d(p, h) with h outward from the host face. Open at its embedded base."""
    ring = circle(centre.x, centre.y, radius, segs, phase=math.pi / segs)
    top = circle(centre.x, centre.y, radius - 0.3, segs, phase=math.pi / segs)
    hex_r = socket * radius / math.cos(math.pi / 6)
    hexagon = circle(centre.x, centre.y, hex_r, 6, phase=math.pi / 6)
    s = arc_lengths(ring)
    for k in range(segs):
        j = (k + 1) % segs
        mid = (ring[k] + ring[j]) / 2
        out = to3d(mid + (mid - centre).normalized(), 0.0) - to3d(mid, 0.0)
        oface(mesh, [to3d(ring[k], -embed), to3d(ring[j], -embed), to3d(ring[j], proud - 0.3), to3d(ring[k], proud - 0.3)],
              mat, [(s[k], -embed), (s[k + 1], -embed), (s[k + 1], proud - 0.3), (s[k], proud - 0.3)], out)
        out2 = out.normalized() + (to3d(mid, 1.0) - to3d(mid, 0.0)).normalized()
        oface(mesh, [to3d(ring[k], proud - 0.3), to3d(ring[j], proud - 0.3), to3d(top[j], proud), to3d(top[k], proud)], mat,
              [(s[k], proud - 0.3), (s[k + 1], proud - 0.3), (s[k + 1], proud + 0.12), (s[k], proud + 0.12)], out2)
    pts, tris = cdt(top, [hexagon])
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        oface(mesh, [to3d(pts[i], proud) for i in t], mat, [(pts[i].x, pts[i].y) for i in t], to3d(c, proud + 1.0) - to3d(c, proud))
    depth = min(1.2, proud + embed - 0.15)
    recess(mesh, [(hexagon, 0.0, mat), (hexagon, depth, mat)], lambda p, d: to3d(p, proud - d), mat,
           floor_uv=lambda p: (p.x, p.y))


def cylinder_skin(mesh, radius, a0, a1, to3d, segs, mat, holes=(), stages_fn=None, axial_step=3.0):
    """Cylinder band of radius r between axial a0 < a1 from an unrolled CDT (s = r * theta, a), so
    slanted recesses can be cut into it. to3d(radius, theta, axial). Holes are loops in (s, a) mm
    inside 0 < s < 2 pi r; stages_fn(hole) -> recess stages [(loop, depth, mat)]."""
    circ = math.tau * radius
    ds = circ / segs
    rows = max(1, math.ceil((a1 - a0) / axial_step))
    outer = ([Vector((k * ds, a0)) for k in range(segs)] + [Vector((circ, a0 + (a1 - a0) * r / rows)) for r in range(rows)]
             + [Vector((circ - k * ds, a1)) for k in range(segs)] + [Vector((0.0, a1 - (a1 - a0) * r / rows)) for r in range(rows)])
    stein = []
    grid = SegmentGrid([(h, True) for h in holes], cell=4.0) if holes else None
    for r in range(1, rows):
        a = a0 + (a1 - a0) * r / rows
        for k in range(1, segs):
            q = Vector((k * ds, a))
            if grid is None or (grid.clearance(q, 1.5) > 1.0 and not any(contains(q, h) for h in holes)):
                stein.append(q)
    pts, tris = cdt(outer, list(holes), [], stein)
    m = lambda p, depth=0.0: to3d(radius - depth, p.x / radius, p.y)
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        oface(mesh, [m(pts[i]) for i in t], mat, [(pts[i].y, pts[i].x) for i in t], m(c, -1.0) - m(c))
    if stages_fn:
        for h in holes:
            stages = stages_fn(h)
            recess(mesh, stages, lambda p, d: m(p, d), stages[-1][2], floor_uv=lambda p: (p.y, p.x),
                   steiner=fill_points(stages[-1][0], [], [], 1.5))


# ------------------------------------------------------------ markings and family features

def ell(cx, cy, rx, ry, a0, a1, n):
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * k / n)), cy + ry * math.sin(math.radians(a0 + (a1 - a0) * k / n)))
            for k in range(n + 1)]


# Stroke glyphs on a unit cap height (x right, y up): (advance width, [(polyline, closed)]).
GLYPHS = {
    "K": (0.62, [([(0, 0), (0, 1)], False), ([(0.6, 1), (0.02, 0.36)], False), ([(0.2, 0.56), (0.62, 0)], False)]),
    "-": (0.46, [([(0.06, 0.44), (0.40, 0.44)], False)]),
    "8": (0.58, [(ell(0.29, 0.76, 0.22, 0.24, 0, 360, 16)[:-1], True), (ell(0.29, 0.27, 0.27, 0.27, 0, 360, 18)[:-1], True)]),
    "6": (0.58, [(ell(0.29, 0.3, 0.27, 0.3, 0, 360, 18)[:-1], True),
                 ([(0.056, 0.45), (0.07, 0.66), (0.15, 0.87), (0.3, 1.0), (0.52, 1.0)], False)]),
    "W": (0.82, [([(0, 1), (0.18, 0), (0.39, 0.72), (0.6, 0), (0.78, 1)], False)]),
    "2": (0.58, [(ell(0.28, 0.72, 0.26, 0.28, 160, -30, 10) + [(0.02, 0.0), (0.58, 0.0)], False)]),
    "/": (0.5, [([(0.02, 0), (0.46, 1)], False)]),
    "0": (0.58, [(ell(0.29, 0.5, 0.27, 0.5, 0, 360, 20)[:-1], True)]),
    "3": (0.58, [(ell(0.27, 0.75, 0.25, 0.25, 150, -90, 10), False), (ell(0.27, 0.27, 0.29, 0.27, 90, -150, 10), False)]),
    "Q": (0.66, [(ell(0.33, 0.5, 0.31, 0.5, 0, 360, 22)[:-1], True), ([(0.4, 0.24), (0.66, -0.04)], False)]),
    "C": (0.6, [(ell(0.33, 0.5, 0.31, 0.5, 45, 315, 16), False)]),
    "1": (0.4, [([(0.04, 0.8), (0.26, 1.0), (0.26, 0.0)], False)]),
    "X": (0.62, [([(0, 0), (0.6, 1)], False), ([(0, 1), (0.6, 0)], False)]),
    "x": (0.5, [([(0, 0), (0.44, 0.62)], False), ([(0, 0.62), (0.44, 0)], False)]),
    "7": (0.58, [([(0.0, 1.0), (0.58, 1.0), (0.16, 0.0)], False)]),
    "4": (0.62, [([(0.44, 0.0), (0.44, 1.0)], False), ([(0.44, 1.0), (0.02, 0.32)], False), ([(0.0, 0.32), (0.62, 0.32)], False)]),
    ".": (0.3, [([(0.1, 0.0), (0.1, 0.12)], False)]),
    " ": (0.36, []),
}


def stroke_polygon(points, hw, caps=True):
    """Outline of a stroked open polyline (miter joins, square caps extended by hw)."""
    pts = [Vector(p) for p in points]
    if caps and len(pts) >= 2:
        pts[0] = pts[0] + (pts[0] - pts[1]).normalized() * hw
        pts[-1] = pts[-1] + (pts[-1] - pts[-2]).normalized() * hw
    left, right = [], []
    n = len(pts)
    for i, p in enumerate(pts):
        ds = []
        if i > 0:
            ds.append((p - pts[i - 1]).normalized())
        if i < n - 1:
            ds.append((pts[i + 1] - p).normalized())
        norms = [Vector((-d.y, d.x)) for d in ds]
        m = norms[0] + norms[-1]
        m = m.normalized() if m.length > 1e-9 else norms[0]
        scale = 1.0 / max(0.8, m.dot(norms[0]))          # K-57 r02: miter limit 1.25 (no spikes)
        left.append(p + m * hw * scale)
        right.append(p - m * hw * scale)
    return dedupe(left + right[::-1])


def text_polygons(text, cap, stroke, tracking, place):
    """Polygons of a stroked string. place(u, v) maps text space (mm, u along, v up) to the host 2D."""
    polys = []
    u0 = 0.0
    hw = stroke / 2
    for ch in text:
        width, strokes = GLYPHS[ch]
        for line, closed in strokes:
            pts = [(u0 + x * cap, y * cap) for x, y in line]
            if closed:
                half = len(pts) // 2
                parts = [pts[:half + 2], pts[half:] + pts[:2]]
            else:
                parts = [pts]
            for part in parts:
                poly = stroke_polygon(part, hw)
                polys.append([place(q.x, q.y) for q in poly])
        u0 += width * cap + tracking
    return polys


def line_polygons(lines, stroke, place):
    return [[place(q.x, q.y) for q in stroke_polygon(line, stroke / 2)] for line in lines]


def emboss(mesh, polys, height, to3d, mat):
    """Raised marking: union of polygons, flat top at height, walls. to3d(p, h) with h outward.
    Returns (outer loops, counter loops) in the host 2D for the host face to cut and refill."""
    pts, tris = union_region(polys)
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        oface(mesh, [to3d(pts[i], height) for i in t], mat, [(pts[i].x, pts[i].y) for i in t], to3d(c, height + 1) - to3d(c, height))
    outers, counters = [], []
    for loop in boundary_loops(tris):
        lp = clean_loop([pts[i] for i in loop])
        s = arc_lengths(lp)
        n = len(lp)
        for k in range(n):
            j = (k + 1) % n
            e = lp[j] - lp[k]
            o2 = Vector((e.y, -e.x))
            mid = (lp[k] + lp[j]) / 2
            out = to3d(mid + o2.normalized(), height / 2) - to3d(mid, height / 2)
            oface(mesh, [to3d(lp[k], 0.0), to3d(lp[j], 0.0), to3d(lp[j], height), to3d(lp[k], height)], mat,
                  [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], height), (s[k], height)], out)
        (outers if signed_area(lp) > 0 else counters).append(lp)
    return outers, counters


def emblem_loops(origin, scale, sense=-1.0):
    """The family paired-slash emblem with every diagonal snapped to one exact slant (tan = 14/14.7,
    the concept's first stroke). Path units: u right, v down from the origin; X = ox + sense * scale * u,
    Z = oz - scale * v."""
    k = 14.0 / 14.7
    a = [(0.0, 14.7), (14.0, 0.0), (58.1, 0.0), (58.1 - 7.0 * k, 7.0), (9.8 + 7.7 * k, 7.0), (9.8, 14.7)]
    b = [(30.1, 20.3), (30.1 + 6.3 * k, 14.0), (60.9, 14.0), (60.9 + 13.3 * k, 0.7), (83.3, 0.7), (83.3 - 19.6 * k, 20.3)]
    ox, oz = origin
    return [ccw([Vector((ox + sense * scale * u, oz - scale * v)) for u, v in path]) for path in (a, b)]
GROOVE_SLANT = math.radians(22.0)      # family groove slant from vertical (top toward the muzzle)
GROOVE_W, GROOVE_H, GROOVE_PITCH, GROOVE_R = 10.3, 28.7, 15.4, 1.4


def groove_outline(xc, zc, w=GROOVE_W, h=GROOVE_H, r=GROOVE_R, slant=GROOVE_SLANT, segs=3):
    """Family slanted groove: a parallelogram (top and bottom horizontal, sides on the slant). Y2K: an upright pill
    of the same width, centre and open area (kf.pill_for_slot)."""
    if y2k():
        return ccw(kf.pill_outline(xc, zc, *kf.pill_for_slot(w, h), angle_deg=90.0, end_segments=8))
    t = math.tan(slant) * h / 2
    poly = [Vector((xc - t - w / 2, zc - h / 2)), Vector((xc - t + w / 2, zc - h / 2)),
            Vector((xc + t + w / 2, zc + h / 2)), Vector((xc + t - w / 2, zc + h / 2))]
    return ccw(fillet(poly, r, segs))


def groove_stages(outline, host_mat=UPPER, depth=2.0, rim=0.35):
    return [(outline, 0.0, host_mat), (offset(outline, rim), rim, SHADOW), (offset(outline, rim + 0.2), depth, SHADOW)]


# ------------------------------------------------------------ K-57 glyphs (added to the family stroke set)

GLYPHS.update({
    "5": (0.58, [([(0.54, 1.0), (0.08, 1.0), (0.06, 0.56)] + ell(0.28, 0.33, 0.28, 0.33, 128, -150, 12)[1:], False)]),
    "S": (0.58, [(ell(0.29, 0.745, 0.25, 0.255, 25, 270, 10) + ell(0.29, 0.255, 0.27, 0.255, 90, -155, 12)[1:], False)]),
    "H": (0.66, [([(0.0, 0.0), (0.0, 1.0)], False), ([(0.56, 0.0), (0.56, 1.0)], False), ([(0.0, 0.5), (0.56, 0.5)], False)]),
    "T": (0.64, [([(0.0, 1.0), (0.6, 1.0)], False), ([(0.3, 1.0), (0.3, 0.0)], False)]),
})


# ------------------------------------------------------------ K-57 generic construction

def corner_loop(corners, max_len=20.0, arc_segs=4):
    """[(Vector, radius)] -> closed CCW loop: fillet arcs, straight edges cut to at most max_len."""
    pts = [c[0] for c in corners]
    loop = fillet(pts, 0.0, arc_segs, radii=[c[1] for c in corners])
    return ccw(densify(loop, max_len))


def rrect(x0, y0, x1, y1, r, corner=3, max_len=20.0):
    return ccw(densify(rounded_rect(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1), r, corner=corner), max_len))


def head_loop(c, r, segs=32):
    """v0.3: a true-circle head outline (replaces the r05 flat-topped hexagons at the same circumscribed size)."""
    return ccw(circle(c.x, c.y, r, segs))


def obround(x0, x1, yc, h, segs=12, max_len=20.0):     # v0.3: 15-degree steps (was 30)
    r = h / 2
    pts = []
    for k in range(segs + 1):
        a = -math.pi / 2 + math.pi * k / segs
        pts.append(Vector((max(x0, x1) - r + r * math.cos(a), yc + r * math.sin(a))))
    for k in range(segs + 1):
        a = math.pi / 2 + math.pi * k / segs
        pts.append(Vector((min(x0, x1) + r + r * math.cos(a), yc + r * math.sin(a))))
    return ccw(densify(dedupe(pts), max_len))


def tunnel(mesh, stages, to3d):
    """Walls only (no floor) between consecutive offset loops at increasing depth: a through-opening."""
    s = arc_lengths(stages[0][0])
    left_inside = signed_area(stages[0][0]) > 0
    for (la, da, ma), (lb, db, _) in zip(stages, stages[1:]):
        n = len(la)
        for k in range(n):
            j = (k + 1) % n
            cos = [to3d(la[k], da), to3d(la[j], da), to3d(lb[j], db), to3d(lb[k], db)]
            ref = (la[k] + la[j]) / 2
            e = la[j] - la[k]
            into = Vector((-e.y, e.x)).normalized()
            if not left_inside:
                into = -into
            out = (to3d(ref + into, (da + db) / 2) - to3d(ref, (da + db) / 2)).normalized()
            oface(mesh, cos, ma, [(s[k], da), (s[k + 1], da), (s[k + 1], db), (s[k], db)], out)


def poly_inside_distance(p, loop, segs):
    d = nearest(p, segs)[0]
    return d if contains(p, loop) else -d


class Plate:
    """A straight-sided prism: a profile loop (2D mm, any orientation) extruded between w0 < w1 along the
    third axis, to3d(p, w) -> Blender point. Both end faces carry a 45-degree chamfer (ch0 at w0, ch1 at w1);
    the perimeter wall is one quad per profile segment (segments at most 20 mm), or, for a run that holds
    features, one planar CDT panel in (arc length, w). Face and run features:
      ("recess", outer, stages)       hole, then recess walls and floor (stages as recess())
      ("bezel", outer, stages, holes) recess whose floor keeps the given holes (an aperture)
      ("hole", outer)                 a hole another part fills (a screw head, the barrel)
      ("region", loop, mat)           flush material region (constraint loop)
      ("emboss", polys, height, mat)  raised marking; its counters are refilled with the face material
    """

    def __init__(self, name, loop, w0, w1, to3d, *, ch0=0.0, ch1=0.0, mat=UPPER, wall_mat=None, planar=False,
                 rounded=False):
        self.name = name
        self.rounded = rounded                   # v0.2 (Y2K): ch0 / ch1 are true quarter-round radii, not 45-degree chamfers
        self.planar = planar                     # r02: no explicit UVs; Mesh.finish projects U along the mesh axis
        self.loop = ccw(list(loop))
        self.w0, self.w1, self.to3d = w0, w1, to3d
        self.ch0, self.ch1 = ch0, ch1
        self.mat = mat
        self.wall_mat = mat if wall_mat is None else wall_mat
        self.s = arc_lengths(self.loop)

    def centre_out(self, p, w):
        return self.to3d(p, w)

    def _face(self, mesh, side, feats):
        w = self.w1 if side > 0 else self.w0
        ch = self.ch1 if side > 0 else self.ch0
        outline = offset(self.loop, ch) if ch > 0 else self.loop
        to_face = lambda p, d, w=w, side=side: self.to3d(p, w - side * d)
        uv = None if self.planar else (lambda p, side=side: (p.x, -side * p.y))
        self._features(mesh, outline, feats, to_face, uv, self.mat,
                       lambda c, side=side: self.to3d(c, w + side) - self.to3d(c, w))
        if ch > 0:
            n = len(self.loop)
            # rows from the wall (inset 0, depth ch) to the face (inset ch, depth 0): one row for a chamfer, a quarter
            # round in 22.5-degree steps (Y2K)
            if self.rounded:
                angles = [math.radians(90.0 - 22.5 * i) for i in range(5)]
                rows = [(ch * (1.0 - math.sin(a)), ch * (1.0 - math.cos(a))) for a in angles]
            else:
                rows = [(0.0, ch), (ch, 0.0)]
            loops = [offset(self.loop, inset) if inset > 0 else self.loop for inset, _ in rows]
            loops[-1] = outline
            for (la, (_, da)), (lb, (_, db)) in zip(zip(loops, rows), zip(loops[1:], rows[1:])):
                for k in range(n):
                    j = (k + 1) % n
                    a, b = self.loop[k], self.loop[j]
                    quad = [self.to3d(la[k], w - side * da), self.to3d(la[j], w - side * da),
                            self.to3d(lb[j], w - side * db), self.to3d(lb[k], w - side * db)]
                    e = b - a
                    o2 = Vector((e.y, -e.x)).normalized()
                    ref = (a + b) / 2
                    out = (self.to3d(ref + o2, w) - self.to3d(ref, w)).normalized() + (self.to3d(ref, w + side) - self.to3d(ref, w)).normalized()
                    oface(mesh, quad, self.wall_mat, None if uv is None else [uv(la[k]), uv(la[j]), uv(lb[j]), uv(lb[k])], out)

    @staticmethod
    def _features(mesh, outline, feats, to_face, uv, mat, outward):
        holes, lines, regions, after = [], [], [], []
        for f in feats:
            kind = f[0]
            if kind in ("recess", "bezel", "hole", "walls"):
                holes.append(f[1])
                after.append(f)
            elif kind == "region":
                lines.append((f[1], True))
                regions.append((f[1], f[2]))
            elif kind == "emboss":
                after.append(f)
        emboss_holes, refill = [], []
        for f in after:
            if f[0] == "emboss":
                outers, counters = emboss(mesh, f[1], f[2], lambda p, h: to_face(p, -h), f[3])
                emboss_holes += outers
                refill += counters
        mat_fn = (lambda c: next((m for lp, m in regions if contains(c, lp)), mat)) if regions else None
        pts, tris = cdt(outline, holes + emboss_holes, lines)
        for t in tris:
            c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
            oface(mesh, [to_face(pts[i], 0.0) for i in t], mat_fn(c) if mat_fn else mat, None if uv is None else [uv(pts[i]) for i in t], outward(c))
        for loop in refill:
            p2, t2 = cdt(loop)
            for t in t2:
                c = (p2[t[0]] + p2[t[1]] + p2[t[2]]) / 3
                oface(mesh, [to_face(p2[i], 0.0) for i in t], mat, None if uv is None else [uv(p2[i]) for i in t], outward(c))
        for f in after:
            if f[0] == "recess":
                recess(mesh, f[2], to_face, f[2][-1][2], floor_uv=uv)
            elif f[0] == "bezel":
                recess(mesh, f[2], to_face, f[2][-1][2], holes=f[3], floor_uv=uv)
            elif f[0] == "walls":
                tunnel(mesh, f[2], to_face)

    def build(self, mesh, faces=None, runs=None, skip_runs=()):
        """faces = {1: feats, -1: feats}; runs = {segment index: feats} (a run = maximal straight chain of
        segments containing that index); skip_runs = segment indices whose wall is hidden by a neighbour."""
        faces = faces or {}
        runs = runs or {}
        for side in (1, -1):
            self._face(mesh, side, faces.get(side, []))
        loop, n = self.loop, len(self.loop)
        lo, hi = self.w0 + self.ch0, self.w1 - self.ch1
        direction = lambda k: (loop[(k + 1) % n] - loop[k]).normalized()
        chains = {}
        for k in runs:
            ks = [k]
            while direction((ks[0] - 1) % n).dot(direction(k)) > 0.99999:
                ks.insert(0, (ks[0] - 1) % n)
            while direction((ks[-1] + 1) % n).dot(direction(k)) > 0.99999:
                ks.append((ks[-1] + 1) % n)
            chains[ks[0]] = (ks, runs[k])
        handled = {k for ks, _ in chains.values() for k in ks}
        for k in range(n):
            if k in handled or k in skip_runs:
                continue
            j = (k + 1) % n
            a, b = loop[k], loop[j]
            e = b - a
            o2 = Vector((e.y, -e.x)).normalized()
            ref = (a + b) / 2
            out = self.to3d(ref + o2, (lo + hi) / 2) - self.to3d(ref, (lo + hi) / 2)
            s0, s1 = self.s[k], self.s[k] + e.length
            oface(mesh, [self.to3d(a, lo), self.to3d(b, lo), self.to3d(b, hi), self.to3d(a, hi)], self.wall_mat,
                  None if self.planar else [(s0, lo), (s1, lo), (s1, hi), (s0, hi)], out)
        for ks, feats in chains.values():
            if ks[0] in skip_runs:
                continue
            a = loop[ks[0]]
            d = direction(ks[0])
            o2 = Vector((d.y, -d.x))
            s0 = self.s[ks[0]]
            stations = [0.0] + [(loop[(k + 1) % n] - a).length for k in ks]
            outline = [Vector((s, lo)) for s in stations] + [Vector((s, hi)) for s in reversed(stations)]
            to_run = lambda q, depth, a=a, d=d, o2=o2: self.to3d(a + d * q.x - o2 * depth, q.y)
            uv = None if self.planar else (lambda q, s0=s0: (s0 + q.x, q.y))
            self._features(mesh, ccw(dedupe(outline)), feats, to_run, uv, self.wall_mat,
                           lambda c, a=a, d=d, o2=o2: self.to3d(a + d * c.x + o2, c.y) - self.to3d(a + d * c.x, c.y))
        return mesh


def ring_loft(mesh, rings, mat, closed=True, uv=None, caps=(True, True), cap_mat=None, out_ref=None, invert=False, planar=False):
    """Loft rings of 3D points (equal counts). Caps: planar CDT of the first / last ring (projected on its own
    best-fit plane). UV: (arc along the first ring, cumulative ring distance) unless uv(k, ri) is given."""
    n = len(rings[0])
    arc = [0.0]
    for k in range(n):
        arc.append(arc[-1] + (rings[0][(k + 1) % n] - rings[0][k]).length / MM)
    dist = [0.0]
    for ra, rb in zip(rings, rings[1:]):
        dist.append(dist[-1] + sum((b - a).length for a, b in zip(ra, rb)) / n / MM)
    centre = sum((sum(r, Vector()) / n for r in rings), Vector()) / len(rings) if out_ref is None else out_ref
    for ri in range(len(rings) - 1):
        a, b = rings[ri], rings[ri + 1]
        for k in range(n if closed else n - 1):
            j = (k + 1) % n
            quad = [a[k], a[j], b[j], b[k]]
            uvs = None if planar else ([uv(k, ri), uv(k + 1, ri), uv(k + 1, ri + 1), uv(k, ri + 1)] if uv else
                                       [(arc[k], dist[ri]), (arc[k + 1], dist[ri]), (arc[k + 1], dist[ri + 1]), (arc[k], dist[ri + 1])])
            mid = sum(quad, Vector()) / 4
            away = mid - (centre(mid) if callable(centre) else centre)
            oface(mesh, quad, mat, uvs, -away if invert else away)
    for ring, use, sign in ((rings[0], caps[0], -1), (rings[-1], caps[1], 1)):
        if not use:
            continue
        nrm = newell(ring).normalized()
        u = (ring[1] - ring[0]).normalized()
        u = (u - nrm * nrm.dot(u)).normalized()
        v = nrm.cross(u)
        flat = [Vector((p.dot(u) / MM, p.dot(v) / MM)) for p in ring]
        pts, tris = cdt(flat)
        o = ring[0]
        to3 = lambda q: o + u * ((q.x - flat[0].x) * MM) + v * ((q.y - flat[0].y) * MM)
        other = rings[1] if sign < 0 else rings[-2]
        away = (sum(ring, Vector()) / n) - (sum(other, Vector()) / n)
        for t in tris:
            oface(mesh, [to3(pts[i]) for i in t], cap_mat if cap_mat is not None else mat, None if planar else [(pts[i].x, pts[i].y) for i in t], away)


def box_solid(mesh, x0, x1, y0, y1, z0, z1, mat, ch=0.0, planar=False):
    """Closed axis-aligned box in model mm (an x-extruded Plate with chamfered ends of ch on the y-z section
    edges when ch > 0)."""
    sec = rrect(y0, z0, y1, z1, 0.0)
    Plate("box", sec, min(x0, x1), max(x0, x1), lambda p, w: W(w, p.x, p.y), ch0=ch, ch1=ch, mat=mat, planar=planar).build(mesh)


def axis_frame(origin, axis):
    """(to3d(r, theta, a)) for a lathe along a unit axis from an origin (both Blender metres / unit)."""
    axis = Vector(axis).normalized()
    ref = Z_AXIS if abs(axis.z) < 0.9 else X_AXIS
    u = ref.cross(axis).normalized()
    v = axis.cross(u)
    return lambda r, th, a: origin + axis * (a * MM) + (u * math.cos(th) + v * math.sin(th)) * (r * MM)


# ------------------------------------------------------------------- export

def material(name, color, metallic, roughness):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1.0)
    result.metallic = metallic
    result.roughness = roughness
    result.use_backface_culling = True
    return result


def _accessor(gltf, binary, index, width, fmt="f"):
    acc = gltf["accessors"][index]
    view = gltf["bufferViews"][acc["bufferView"]]
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    size = struct.calcsize("<" + fmt) * width
    stride = view.get("byteStride", size)
    return [struct.unpack_from(f"<{width}{fmt}", binary, start + i * stride) for i in range(acc["count"])], start, stride


def clean_exported_triangles(gltf, binary):
    """Drop triangles whose doubled area falls under 1e-12 m^2 after float conversion."""
    dropped = 0
    for model in gltf["meshes"]:
        for prim in model["primitives"]:
            verts, _, _ = _accessor(gltf, binary, prim["attributes"]["POSITION"], 3)
            index = gltf["accessors"][prim["indices"]]
            view = gltf["bufferViews"][index["bufferView"]]
            start = view.get("byteOffset", 0) + index.get("byteOffset", 0)
            fmt = {5121: "B", 5123: "H", 5125: "I"}[index["componentType"]]
            indices = struct.unpack_from(f"<{index['count']}{fmt}", binary, start)
            kept = []
            for o in range(0, len(indices), 3):
                tri = indices[o:o + 3]
                a, b, c = (verts[i] for i in tri)
                ab = [b[i] - a[i] for i in range(3)]
                ac = [c[i] - a[i] for i in range(3)]
                cross = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
                if math.sqrt(cross[0] ** 2 + cross[1] ** 2 + cross[2] ** 2) >= 1e-12:
                    kept.extend(tri)
            if len(kept) != len(indices):
                dropped += (len(indices) - len(kept)) // 3
                index["count"] = len(kept)
                struct.pack_into(f"<{len(kept)}{fmt}", binary, start, *kept)
                index["min"], index["max"] = [min(kept)], [max(kept)]
    return dropped


def recompute_tangents(gltf, binary):
    """Deterministic tangents in plain double precision, in index order: per-vertex sums of the
    triangles' dP/du and dP/dv; U orthogonalised against the normal; w from the glTF (V-down)
    handedness. Blender's exported MikkTSpace tangents are not byte-stable between clean builds."""
    for model in gltf["meshes"]:
        for prim in model["primitives"]:
            attrs = prim["attributes"]
            if "TANGENT" not in attrs:
                continue
            pos, _, _ = _accessor(gltf, binary, attrs["POSITION"], 3)
            nor, _, _ = _accessor(gltf, binary, attrs["NORMAL"], 3)
            uvs, _, _ = _accessor(gltf, binary, attrs["TEXCOORD_0"], 2)
            _, t_start, t_stride = _accessor(gltf, binary, attrs["TANGENT"], 4)
            index = gltf["accessors"][prim["indices"]]
            view = gltf["bufferViews"][index["bufferView"]]
            fmt = {5121: "B", 5123: "H", 5125: "I"}[index["componentType"]]
            istart = view.get("byteOffset", 0) + index.get("byteOffset", 0)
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
                if length < 1e-9:
                    ax = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
                    d = ax[0] * n[0] + ax[1] * n[1] + ax[2] * n[2]
                    tx, ty, tz = ax[0] - n[0] * d, ax[1] - n[1] * d, ax[2] - n[2] * d
                    length = math.sqrt(tx * tx + ty * ty + tz * tz)
                tx, ty, tz = tx / length, ty / length, tz / length
                bx, by, bz = n[1] * tz - n[2] * ty, n[2] * tx - n[0] * tz, n[0] * ty - n[1] * tx
                w = -1.0 if bx * t[0] + by * t[1] + bz * t[2] > 0 else 1.0
                struct.pack_into("<4f", binary, t_start + i * t_stride, tx, ty, tz, w)


def postprocess_glb(path):
    payload = path.read_bytes()
    size = struct.unpack_from("<I", payload, 12)[0]
    end = 20 + size
    gltf = json.loads(payload[20:end])
    bin_len = struct.unpack_from("<I", payload, end)[0]
    binary = bytearray(payload[end + 8:end + 8 + bin_len])
    dropped = clean_exported_triangles(gltf, binary)
    recompute_tangents(gltf, binary)
    # every family slot keeps its index: unused slots are written as placeholder materials
    source = {entry["name"]: index for index, entry in enumerate(gltf["materials"])}
    materials = []
    for name, color, metallic, roughness in FINISHES:
        entry = gltf["materials"][source[name]] if name in source else {
            "name": name, "pbrMetallicRoughness": {"baseColorFactor": [*color, 1.0], "metallicFactor": metallic,
                                                   "roughnessFactor": roughness}}
        if name == "sight-glass":
            entry["alphaMode"] = "BLEND"
            entry.setdefault("pbrMetallicRoughness", {})["baseColorFactor"] = [*color, 0.18]
        if name == "indicator":
            entry["emissiveFactor"] = [round(c, 4) for c in color]
        materials.append(entry)
    remap = {source[name]: i for i, (name, *_) in enumerate(FINISHES) if name in source}
    gltf["materials"] = materials
    for model in gltf["meshes"]:
        for part in model["primitives"]:
            part["material"] = remap[part["material"]]
    encoded = json.dumps(gltf, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    binary += b"\0" * (-len(binary) % 4)
    total = 12 + 8 + len(encoded) + 8 + len(binary)
    out = struct.pack("<4sII", b"glTF", 2, total) + struct.pack("<II", len(encoded), 0x4E4F534A) + encoded + \
        struct.pack("<II", len(binary), 0x004E4942) + bytes(binary)
    path.write_bytes(out)
    return dropped


def prepare_display(scene):
    scene.unit_settings.system = "METRIC"
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = (1600, 900)
    scene.render.film_transparent = True
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.color_type = "MATERIAL"
    shading.show_cavity = True
    shading.cavity_type = "WORLD"
    data = bpy.data.cameras.new("K-57 review camera")
    data.type = "ORTHO"
    data.clip_start = 0.001
    data.clip_end = 10.0
    scene.camera = bpy.data.objects.new("K-57 review camera", data)
    scene.collection.objects.link(scene.camera)
    target = Vector((0.05, 0, 0.0))
    scene.camera.location = target + 2.0 * Vector((0.55, 1.0, 0.35)).normalized()
    scene.camera.rotation_euler = (target - scene.camera.location).to_track_quat("-Z", "Y").to_euler()
    data.ortho_scale = 1.4


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


# H1 hygiene: faces flat to 0.1 deg whose shading normals are flat too are re-triangulated from their
# outlines only (the K-24 r08 rule). A region grows across edges that are not sharp and keep the
# material, UVs and normals; its UVs must be affine in position; no vertex is added and no new triangle
# is narrower than 0.3 mm.
H1_FLAT_DEG, H1_CONE_DEG = 0.1, 0.25


def _affine_ok(points3, uvs, normal):
    ux = Vector((1.0, 0.0, 0.0)) if abs(normal.x) < 0.9 else Vector((0.0, 1.0, 0.0))
    ux = (ux - normal * normal.dot(ux)).normalized()
    vy = normal.cross(ux)
    q = [Vector((p.dot(ux), p.dot(vy))) for p in points3]
    a = 0
    b = max(range(len(q)), key=lambda i: (q[i] - q[a]).length)
    c = max(range(len(q)), key=lambda i: abs((q[b] - q[a]).cross(q[i] - q[a])))
    d1, d2 = q[b] - q[a], q[c] - q[a]
    det = d1.x * d2.y - d1.y * d2.x
    if abs(det) < 1e-14:
        return False
    u1, u2 = uvs[b] - uvs[a], uvs[c] - uvs[a]
    for i in range(len(q)):
        r = q[i] - q[a]
        s = (r.x * d2.y - r.y * d2.x) / det
        t = (d1.x * r.y - d1.y * r.x) / det
        pred = uvs[a] + u1 * s + u2 * t
        if (pred - uvs[i]).length > 2e-6:
            return False
    return True


def outline_flat_faces(obj, why):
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
    uv = [Vector(d.uv) for d in me.uv_layers.active.data]
    uv_name = me.uv_layers.active.name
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
    for key in sorted(edge_faces):
        fs = edge_faces[key]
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
    remove, add = set(), []
    for root in sorted(regions):
        faces = regions[root]
        if len(faces) < 2:
            continue
        first, bad = {}, False
        for f in faces:
            for li in loops_of[f]:
                v = loop_vert[li]
                if v in first and not same(first[v], li):
                    bad = True
                first.setdefault(v, li)
        if bad:
            skip("vertex fan not continuous")
            continue
        fset = set(faces)
        normal = sum((pn[f] * polys[f].area for f in faces), Vector()).normalized()
        if any(pn[f].dot(normal) < cos_flat for f in faces):
            skip("drift")
            continue
        count = {}
        for f in faces:
            vs = [loop_vert[li] for li in loops_of[f]]
            for i in range(len(vs)):
                k = tuple(sorted((vs[i], vs[(i + 1) % len(vs)])))
                count[k] = count.get(k, 0) + 1
        boundary = sorted(k for k, c in count.items() if c == 1)
        on_b = {v for k in boundary for v in k}
        interior = [v for v in first if v not in on_b]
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
        verts = sorted(first)
        if not _affine_ok([co[v] for v in verts], [uv[first[v]] for v in verts], normal):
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
            if area(L) < 0:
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
            skip("would add a sliver under 0.3 mm")
            continue
        skip("rebuilt")
        for t in keep:
            n_t = (co[t[1]] - co[t[0]]).cross(co[t[2]] - co[t[0]])
            add.append((t if n_t.dot(normal) > 0 else t[::-1], mat[faces[0]], {v: first[v] for v in t}))
        remove |= fset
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
    layer = new_me.uv_layers.new(name=uv_name)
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


def merge_objects(merges):
    by_name = {obj.name: obj for obj in bpy.context.scene.objects if obj.type == "MESH"}
    for target, sources in merges:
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


def mesh_stats(meshes):
    graph = bpy.context.evaluated_depsgraph_get()
    per_obj, per_slot = {}, {}
    for obj in meshes:
        data = obj.evaluated_get(graph).to_mesh()
        data.calc_loop_triangles()
        per_obj[obj.name] = len(data.loop_triangles)
        for tri in data.loop_triangles:
            name = data.materials[tri.material_index].name
            per_slot[name] = per_slot.get(name, 0) + 1
        obj.evaluated_get(graph).to_mesh_clear()
    return per_obj, per_slot


# ======================================================================= K-57 layout (concept frame, mm)
# Shared with ../schematics/k57-mechanism.mjs. The family scale audit (klali-family-scale/scale-audit.md)
# changes C6-C9 are applied: backstrap g2 242 -> 247, trigger-hole bottom -90 -> -95, trigger tip -50 -> -43,
# grip-bar long edges R6.

D2R = math.pi / 180.0
T14, T22 = math.tan(14 * D2R), math.tan(22 * D2R)
S14, C14 = math.sin(14 * D2R), math.cos(14 * D2R)


S22, C22 = math.sin(22 * D2R), math.cos(22 * D2R)

# v0.2: KG-22 rifle grip (../klali_family.py). G0 = kf.grip_datum(F, z_G0) from the item's trigger point F (model
# (-4, -15)) and the trigger-hole junction z_G0 -11 (concept -25): model (-27.004, -11), concept (201.004, -25), then
# moved 2.65 forward in v0.3 (reach, below).
# The grip bar's front strap (g1) and backstrap (g2) are the 22-degree strap lines through G0, 47 apart square to the
# axis; the thumbhole's rear edge (tx) re-rakes to 22 degrees and keeps the 51.5 hole width square to the axis.
# Thumbhole-loop adaptations (the standard is written for a free-standing grip):
#   - the trigger hole's top-rear corner is the R8 strap-top fillet; on a loop it closes 1 mm below G0's height,
#     so its tangent point sits at concept Z -29 (s 4.3), not at G0;
#   - the heel cap stays a horizontal plate under the loop's continuous bottom rail (a cap square to the axis would
#     cut into the rail); its ends follow the strap lines grown 1.0 square to the axis, its plan corners R9 / R7. Its
#     bottom (concept Z -112) lies at s 93.8 on the front strap, not 88: the rail fixes it;
#   - the case chute moves 10 mm rearward (X 334-370): the re-raked thumbhole's rear-bottom R10 corner reaches X 326,
#     which the old chute (X 324-360) would have broken into. The bolt stroke (X 326-390) still spans it.
#   - reach: on a loop G0 sits 4 above F, so W0 (the web, 47 back square to the axis) is 21.6 above F and the backstrap
#     at F's height lay 75.3 behind F with |F - W0| = 70. The siblings measure 72.66 (K-09, W0 7.6 above F), 66.09
#     (K-86) and 62.70 (K-24) on the same backstrap line at F's height. v0.3 slides the grip forward until it matches
#     the K-09, the only sibling whose web also sits above its trigger: 2.65 mm, |F - W0| = 67.5.
TRIGGER_F_MM = (-4.0, -15.0)                  # model (x, z) of the item's trigger attachment (the shoe face)
BACKSTRAP_AT_F = 72.66                        # backstrap behind F at F's height (the K-09's value)


def backstrap_at_f(g0):
    w = kf.web_point(g0)
    return TRIGGER_F_MM[0] - (w[0] - (w[1] - TRIGGER_F_MM[1]) * T22)


_G0_STD = kf.grip_datum(TRIGGER_F_MM, -11.0)
GRIP_FORWARD = backstrap_at_f(_G0_STD) - BACKSTRAP_AT_F
G0_MM = (_G0_STD[0] + GRIP_FORWARD, _G0_STD[1])    # model (x, z)
G0C = (X0 - G0_MM[0], G0_MM[1] - Z0)          # concept (X, Z)
THUMB_W = 51.5                                # thumbhole width square to the axis (kept from r05)


def g1(z):
    return G0C[0] + (G0C[1] - z) * T22         # grip front strap = trigger-hole rear edge (KG-22, 22 degrees)


def g2(z):
    return g1(z) + kf.GRIP_DEPTH / C22         # backstrap = thumbhole front edge, 47 behind square to the axis


def tx(z):
    return g2(z) + THUMB_W / C22               # thumbhole rear edge, 22 degrees, 51.5 behind square to the axis


def Fx(z):
    return 72.0 + (-24.0 - z) * T22           # support-bar front edge (family 22-degree rake)


def Hx(z):
    return 112.0 + (-24.0 - z) * T22          # trigger-hole front edge


def Rx(z):
    return 370.0 + (-106.0 - z) * T22         # centre of the 30 -> 50 mm width ramp into the butt (v0.2: 22 degrees,
                                              # parallel to the thumbhole's rear edge)


Z_HOLE_TOP, Z_TRIG_BOT, Z_THUMB_BOT, Z_BOT, Z_LIP = -24.0, -95.0, -84.0, -106.0, -114.0
GRIP_D = kf.GRIP_DEPTH                        # grip-bar depth square to the axis (KG-22: 47.0)
RAKE_A, RAKE_B = (466.0, -106.0), (500.0, -106.0 + 34.0 * T22)   # butt toe: 22 deg from horizontal (square to the rake)
# concept sling slot (X0, X1, Z centre, height), through the butt. v0.2 KC-1: a 32 x 7 webbing pill (1.25 in webbing),
# lengthened forward from the r05 rear end (X 476) so it stays 7 clear of the toe rake
SLING = (476.0 - kf.SLING_SLOT[0], 476.0, -95.3, kf.SLING_SLOT[1])
LIP_A = (Fx(-96.0), -96.0)
LIP_B = (LIP_A[0] - 11.0, -96.0)
LIP_C = (LIP_B[0] + 18.0 * T22, Z_LIP)
LIP_D = (150.0 - 8.0 / T22, Z_LIP)
LIP_E = (150.0, Z_BOT)
# heel cap at the bottom (KG-22 slot 10 plate): ends parallel to the grip axis, the strap lines grown CAP_GROW square to it
CAP_X = (g1(Z_BOT) - kf.CAP_GROW / C22, g2(Z_BOT) + kf.CAP_GROW / C22)
CAP_T, CAP_HW, CAP_R = kf.CAP_HEIGHT, kf.GRIP_WIDTH / 2 + kf.CAP_GROW, kf.CAP_BOTTOM_ROUND
CAP_PLAN_R = (kf.GRIP_R_FRONT + kf.CAP_GROW, kf.GRIP_R_BACK + kf.CAP_GROW)     # front, back plan corners (R9, R7)
# v0.3 finger lip: the cap sits under the loop's bottom rail, 11 mm below the front strap's lower end, so the family's
# CAP_FRONT_LIP (1.2 proud of the strap, blended over 5 up it) goes where the strap ends instead: the trigger hole's
# rear-bottom corner. The strap stands 1.2 proud (square to the axis) over its last 0.5 above the R6 corner's tangent
# and blends back into the strap over 5 mm with smootherstep.
STRAP_LIP_CORNER = 6.0


def strap_lip_points():
    """Concept (X, Z) points down the front strap's lip (top first), ending above the R6 rear-bottom corner."""
    proud, blend = kf.CAP_FRONT_LIP
    tangent = STRAP_LIP_CORNER * math.tan(math.radians(34.0))     # the corner turns 68 degrees (112 inside)
    u0 = tangent + 0.5
    pts = []
    for k in range(9):
        u = u0 + blend * (1.0 - k / 8)                              # along the strap above the corner
        z = Z_TRIG_BOT + u * C22
        lip = proud * smoother((u0 + blend - u) / blend)
        pts.append((g1(z) - lip / C22, z))
    return pts
MAGL = {"x0": 106.0, "x1": 360.0, "z0": 18.0, "z1": 44.0, "hw": 26.0, "wall": 2.5}
LUG = (102.0, 33.0)                           # front-lug pivot (rock axis +Y)
MAG_SEAT = ((MAGL["x0"] + MAGL["x1"]) / 2, 0.0, MAGL["z0"])
CARRIER = (326.0, 0.0, 0.0)                   # bolt-carrier centre (action origin)
POCKET = (178.0, -29.0)                       # finger pocket (trigger contact F, on the flat face); item 'trigger' socket
# v0.2: KT-1 trigger (../klali_family.py TRIGGER_*, ../README.md section 6). The r04/r05 shoe-and-blade language on the
# family datums: flat face through F square to the bore down to F - 5 (R3), toe ramp forward-down on 22 degrees to a
# 3.5 toe ledge (R1.5), blunt R1.8 tip at F - 11, flat sole to the heel (R2), rear edge parallel to the grip (22
# degrees) up to the knee (R3.6), then the blade straight up to 4 above the pivot (hidden in the frame slot). Shoe 7.8
# (|Y| 3.9) below F + 1, blade 6.0 (|Y| 3.0) above F + 3, linear taper between; 0.5 x 45 breaks on the shoe, 0.4 on
# the blade. Pull 12 degrees about +Y through the pivot.
# v0.3 pivot: the family's F + (-3, 16) (3.41 mm face travel over the 12-degree pull, as the K-09, K-24 and K-86). The
# lower band under the upper is only 10 tall (hole top 5 above F), so the lower grows a trigger-housing boss: a tab
# X 171-193 up to concept Z -6 that seats in a pocket in the upper's underside: flush with the 30 mm flanks, so no
# gap shows at the seam, and 0.4 clear at the ends and the roof, which the lower covers. The pin (concept (181, -13)) and the blade top run inside it; the pin's heads stay hidden behind the upper's 13 mm
# overhang, so the lower flank carries no trigger-pin head (a head 1 mm above the overhang edge would show as a sliver).
TRIGGER_F_LOCAL_PIVOT_Z = kf.TRIGGER_PIVOT[1]
TRIG_PIVOT = kf.trigger_pivot(TRIGGER_F_LOCAL_PIVOT_Z)                   # (x, z) from F
TRIGGER_PIN = (POCKET[0] - TRIG_PIVOT[0], POCKET[1] + TRIG_PIVOT[1])     # concept (181, -13)
TRIG_BOSS = (171.0, 193.0, -6.0)                                         # lower tab: concept X0, X1, top Z
TRIG_BOSS_CLEAR = 0.4


def trig_c(x, z):
    """KT-1 local (x forward, z up from F, mm) -> concept (X, Z)."""
    return (POCKET[0] - x, POCKET[1] + z)


_TOP = TRIG_PIVOT[1] + 4.0
_SHOE = kf.TRIGGER_SHOE
TRIG_CH_BLADE = (kf.TRIGGER_BLADE_CHAMFER, kf.TRIGGER_BLADE_CHAMFER, 0.0)     # chamfers (extent, loss, chamfer)
TRIG_CH_SHOE = (kf.TRIGGER_SHOE_CHAMFER, kf.TRIGGER_SHOE_CHAMFER, 0.0)
_TZ0, _TZ1 = kf.TRIGGER_TAPER_Z
# kf.TRIGGER_SHOE order: face top, face bottom, toe ledge, tip, heel, knee, rear top. Walked here from the face top
# rearward (concept +X), down the rear edge, forward along the sole, up the toe and the face; the taper heights carry
# explicit vertices front and rear so the blade and shoe breaks switch on the same lines.
TRIGGER_OUTLINE = [
    (trig_c(_SHOE[0][0], _TOP), 0.0, TRIG_CH_BLADE),
    (trig_c(_SHOE[6][0], _TOP), _SHOE[6][2], TRIG_CH_BLADE),
    (trig_c(_SHOE[6][0], _TZ1), 0.0, TRIG_CH_SHOE, TRIG_CH_BLADE),
    (trig_c(_SHOE[6][0], _TZ0), 0.0, TRIG_CH_SHOE, TRIG_CH_SHOE),
    (trig_c(_SHOE[5][0], _SHOE[5][1]), _SHOE[5][2], TRIG_CH_SHOE),
    (trig_c(_SHOE[4][0], _SHOE[4][1]), _SHOE[4][2], TRIG_CH_SHOE),
    (trig_c(_SHOE[3][0], _SHOE[3][1]), _SHOE[3][2], TRIG_CH_SHOE),
    (trig_c(_SHOE[2][0], _SHOE[2][1]), _SHOE[2][2], TRIG_CH_SHOE),
    (trig_c(_SHOE[1][0], _SHOE[1][1]), _SHOE[1][2], TRIG_CH_SHOE),
    (trig_c(_SHOE[0][0], _TZ0), 0.0, TRIG_CH_SHOE, TRIG_CH_SHOE),
    (trig_c(_SHOE[0][0], _TZ1), 0.0, TRIG_CH_BLADE, TRIG_CH_BLADE)]
TRIG_TAPER_LINES = ((trig_c(0.0, _TZ0), trig_c(_SHOE[6][0], _TZ0)), (trig_c(0.0, _TZ1), trig_c(_SHOE[6][0], _TZ1)))

_TAPER = math.atan2((kf.TRIGGER_SHOE_WIDTH - kf.TRIGGER_BLADE_WIDTH) / 2, _TZ1 - _TZ0)
TRIGGER_TAPER_DATUMS = tuple(Vector((0.0, sy * math.cos(_TAPER), sz * math.sin(_TAPER)))
                             for sy in (1.0, -1.0) for sz in (1.0, -1.0))


def trigger_half_width(Z):
    """|Y| at concept height Z: kf.trigger_half_width of the height above F."""
    return kf.trigger_half_width(Z - POCKET[1])


EYE = (305.0, 79.0)
SIGHT_Z = 77.0
WIN = (-15.0, 67.0, 15.0, 87.0, 2.0)          # reflex aperture Y0, Z0, Y1, Z1, r (30 x 20)
BEZEL = (-17.0, 65.0, 17.0, 89.0, 3.0)
ROW_Z = (25.0, 25.0 + 7.95 * math.cos(30 * D2R))
ROUND_PROFILE = [(0.0, 0.0, BRASS), (3.9, 0.0, BRASS), (3.9, 1.14, BRASS), (3.3, 1.6, BRASS), (3.97, 2.4, BRASS),
                 (3.97, 22.5, BRASS), (3.19, 25.2, BRASS), (3.19, 28.9, BULLET), (2.85, 28.9, BULLET), (2.6, 32.5, BULLET),
                 (1.6, 37.5, BULLET), (0.45, 40.3, BULLET), (0.0, 40.5, BULLET)]
CHUTE = (334.0, 370.0, 8.0)                   # X range and half-width of the ejection port (v0.2: 10 mm rearward)
EAR_DZ = 6.0                                  # r02 (mech S2): ears, slot and charging bar raised 6 mm
TURRET = (313.0, 359.0)


def grip_nt(X, Z):
    """Concept (X, Z) -> KG-22 grip frame (n back from the front strap, s down the strap from G0)."""
    return kf.grip_local(G0_MM, X0 - X, Z + Z0)


def grip_pt(n, t):
    """KG-22 grip frame (n, s) -> concept (X, Z)."""
    x, z = kf.grip_world(G0_MM, n, t)
    return (X0 - x, z - Z0)


def to_concept(p):
    return X0 - p.x, p.y - Z0


def SL(points):
    """Concept side points [(X, Z)] -> model (x, z) Vectors."""
    return [S(*q) for q in points]


# ======================================================================= the molded lower

HID, NONE = (0.0, 0.0, 0.0), (0.0, 0.0, 0.0)
R2, R3, R4, R5, R6 = (2.0, 2.0, 1.0), (3.0, 3.0, 1.0), (4.0, 4.0, 1.0), (5.0, 5.0, 1.0), (6.0, 6.0, 1.0)


def round_outline(verts, small_segs=6):
    """The K-86 LowerDesign._round: fillet corners; each point carries the edge params of its run; a radius-0
    vertex takes the smaller of its two runs unless it gives an explicit 4th element."""
    pts = [v[0] for v in verts]
    out, params = [], []
    n = len(pts)
    for i in range(n):
        p, r = pts[i], verts[i][1]
        prev_run, next_run = verts[i - 1][2], verts[i][2]
        if r <= 0:
            out.append(p.copy())
            if len(verts[i]) > 3:
                params.append(verts[i][3])
            else:
                params.append(tuple(min(a, b) for a, b in zip(prev_run, next_run)) if prev_run != next_run else next_run)
            continue
        # r02: finer large corners (10 segments a quarter turn), but proportional to the turn: a shallow corner (the
        # 22-degree butt rake on the bottom) sampled at 0.3 mm folded the round's unfolded UV chart next to the outline
        u, v = (pts[i - 1] - p).normalized(), (pts[(i + 1) % n] - p).normalized()
        turn = math.pi - math.acos(max(-1.0, min(1.0, u.dot(v))))
        base = 10 if r >= 6.0 else small_segs      # r05: the trigger uses 4 (22.5-degree steps; no needle ears)
        arc = fillet([pts[i - 1], p, pts[(i + 1) % n]], r, max(2, min(base, math.ceil(base * turn / (math.pi / 2) - 1e-9))),
                     radii=[0.0, r, 0.0])[1:-1]
        for k, q in enumerate(arc):
            f = k / max(1, len(arc) - 1)
            out.append(q)
            params.append(tuple(a + (b - a) * f for a, b in zip(prev_run, next_run)))
    res, prm = [], []
    for q, pr in zip(out, params):
        if not res or (q - res[-1]).length > 1e-6:
            res.append(q)
            prm.append(pr)
    dense, dprm = [], []
    for i in range(len(res)):
        a, b = res[i], res[(i + 1) % len(res)]
        pa, pb = prm[i], prm[(i + 1) % len(res)]
        count = max(1, math.ceil((b - a).length / 6.0))
        for k in range(count):
            dense.append(a.lerp(b, k / count))
            dprm.append(pa if (pa == pb or k == 0) else tuple(x + (y - x) * k / count for x, y in zip(pa, pb)))
    return dense, dprm


class LowerDesign:
    """Outline, holes, edge breaks and the half-width field of the frame-colour lower (support loop, grip bar,
    thumbhole, lower bar and butt). Half-width 15 in the hand zone (30 mm, the family grip width), 25 in the
    butt (50 mm), joined by a 16 mm smootherstep ramp on a line parallel to the grip axis behind the chute."""

    def __init__(self):
        V = lambda X, Z: S(X, Z)
        cap0, cap1 = CAP_X[0] + 5.0, CAP_X[1] - 5.0
        # the hidden top (under the band) has no break; it carries vertices where the bar round's rows reach it
        top = [(V(Fx(-14.0) + d / math.cos(22 * D2R), -14.0), 0.0, HID, HID) for d in (0.48, 1.8, 3.9, 6.0)]
        outer = [
            (V(Fx(-14.0), -14.0), 0.0, HID, R6),       # top front: the bar's R6 round runs square up into the band
            *top,
            # v0.3: the trigger-housing boss up into the upper's underside pocket (hidden; unbroken)
            (V(TRIG_BOSS[0], -14.0), 0.0, HID, HID), (V(TRIG_BOSS[0], TRIG_BOSS[2]), 0.0, HID, HID),
            (V(TRIG_BOSS[1], TRIG_BOSS[2]), 0.0, HID, HID), (V(TRIG_BOSS[1], -14.0), 0.0, HID, HID),
            (V(500.0, -14.0), 0.0, NONE, NONE),        # butt rear against the pad (closed, unbroken)
            (V(500.0, -86.0), 0.0, R3, NONE),          # below the pad: a short vertical face, then the toe rake
            (V(500.0, -89.0), 0.0, R3, R3),            # r03 (V3): the R3 break grows in over 3 mm (r02 0.5: 54-deg twists)
            (V(*RAKE_B), 4.0, R3),                     # r03 (V3): R4 > the R3 break (an R3 corner's inset collapsed)
            (V(*RAKE_A), 8.0, R3),                     # bottom (one R3 break all along: it ends on the heel cap's land)
            *[(V(Rx(Z_BOT) + k / C22, Z_BOT), 0.0, R3) for k in (8.0, 6.0, 4.0, 2.0, 0.0, -2.0, -4.0, -6.0, -8.0)],   # ramp rows land here
            (V(*LIP_E), 6.0, R3),                      # step down to the handstop
            (V(*LIP_D), 5.0, R3),
            (V(*LIP_C), 4.0, R3),                      # handstop front face (22 degrees)
            (V(*LIP_B), 4.0, R3),                      # handstop top (r03: R4 > the R3 break; an R3 corner's inset collapsed)
            (V(*LIP_A), 4.0, R6),                      # support-bar front edge
        ]
        self.outer, self.outer_params = round_outline(outer)
        # v0.2: the front strap run takes the KG-22 R8 front-corner round and the R8 strap-top fillet (Y2K: the R2 top
        # edge of the trigger hole becomes a molded R2.5)
        r_top = (2.5, 2.5, 1.0) if y2k() else R2
        r_strap = (kf.GRIP_R_FRONT, kf.GRIP_R_FRONT, 1.0)
        trig = [(V(Hx(-24.0), -24.0), 8.0, r_top), (V(g1(-24.0), -24.0), kf.STRAP_TOP_FILLET, r_strap),
                *[(V(*p), 0.0, r_strap) for p in strap_lip_points()],
                (V(g1(Z_TRIG_BOT) - kf.CAP_FRONT_LIP[0] / C22, Z_TRIG_BOT), STRAP_LIP_CORNER, R4),
                (V(Hx(Z_TRIG_BOT), Z_TRIG_BOT), 10.0, R6)]
        thumb = [(V(g2(-24.0), -24.0), 6.0, R3), (V(tx(-24.0), -24.0), 10.0, R4), (V(tx(Z_THUMB_BOT), Z_THUMB_BOT), 10.0, R5),
                 (V(g2(Z_THUMB_BOT), Z_THUMB_BOT), 6.0, R6)]
        tl, tp = round_outline(trig)
        hl, hp = round_outline(thumb)
        sl = ccw(obround(S(SLING[0], 0).x, S(SLING[1], 0).x, S(0, SLING[2]).y, SLING[3], segs=12, max_len=4.0))
        self.sling = sl
        self.holes, self.hole_params = [tl, hl, sl], [tp, hp, [(1.2, 1.2, 0.0)] * len(sl)]   # 1.2 chamfer lip (lit)
        # support-loop island (fid F1): edges parallel to the 22-deg bar front and hole front, 7 mm in (1 mm off the
        # R6 round's tangency row), top and bottom on the bore datum at Z -32 / -82, shoulder R9 top-rear, clipped
        # bottom-front corner, no emblem
        # r03 (V5): top square to the bar axis and bottom parallel to it (grip-family spec, like the grip-bar island),
        # in the bar frame (n across from the front edge, t down the 22-degree axis from (72, -24)); 7 mm borders; the
        # rear corners anchor Z -32 (top) and Z -82 (bottom), so the front corners sit 8.65 lower (Z -40.65 / -88)
        s22, c22 = math.sin(22 * D2R), math.cos(22 * D2R)
        bar = lambda n, t: (Fx(-24.0) + n * c22 + t * s22, -24.0 + n * s22 - t * c22)
        n0, n1 = 7.0, (Hx(-24.0) - Fx(-24.0)) * c22 - 7.0
        t_top, t_bot = (8.0 + n1 * s22) / c22, (58.0 + n1 * s22) / c22
        isl = [(bar(n0, t_top), 3.0), (bar(n1, t_top), 9.0), (bar(n1, t_bot), 3.0), (bar(n0 + 7.0, t_bot), 4.0),
               (bar(n0, t_bot - 7.0), 4.0)]
        self.island = ccw(densify(fillet([S(*p) for p, _ in isl], 0.0, 5, radii=[r for _, r in isl]), 4.0))
        self.island_in = offset(self.island, 0.8)
        ix, iz = [to_concept(p)[0] for p in self.island], [to_concept(p)[1] for p in self.island]
        self.island_box = (min(ix) - 1.0, max(ix) + 1.0, min(iz) - 1.0, max(iz) + 1.0)   # r03: the field's search box
        self.island_segs = segments(self.island)
        # v0.2: the KG-22 dotted panel (kf.panel_corners("rifle") filleted with PANEL_RADII): front edge n 6, top square
        # to the axis at s 10, rear edge n 40, bottom s 74, clipped bottom-front; 0.8 recess on a 45-degree wall
        panel = list(zip(kf.panel_corners("rifle"), kf.PANEL_RADII))
        self.panel = ccw(densify(fillet([S(*grip_pt(n, t)) for (n, t), _ in panel], 0.0, 5, radii=[r for _, r in panel]), 4.0))
        self.panel_in = offset(self.panel, kf.PANEL_WALL_RUN)
        self.panel_segs = segments(self.panel)
        # wrap strip behind n 41 (kf.strip_line_n): from where the backstrap leaves the thumbhole's top-front R6 corner
        # (the hole top meets the backstrap at s 17.8; the 68-degree corner's tangent runs 8.9 further) to 2 below the
        # panel's bottom edge
        self.strip_n = kf.strip_line_n()
        s_hole_top = grip_nt(g2(Z_HOLE_TOP), Z_HOLE_TOP)[1]
        self.strip_t = (s_hole_top + 6.0 / math.tan(math.radians((90.0 - 22.0) / 2)), kf.panel_corners("rifle")[2][1] + 2.0)
        bp = rrect(*S(382.0, -44.0), *S(472.0, -74.0), 3.0)
        self.butt_panel, self.butt_panel_in = bp, offset(bp, 0.6)
        self.butt_segs = segments(bp)
        self.emblems = {1: self._grip_emblem(1), -1: self._grip_emblem(-1)}
        self.controls = control_footprints()

    @staticmethod
    def _grip_emblem(side):
        length = kf.EMBLEM[0]
        scale, k = length / 83.3, 14.0 / 14.7
        on, os_ = kf.emblem_origin("rifle")          # v0.2: (11, 15), 5 in from the panel's front and top edges
        a = [(0.0, 14.7), (14.0, 0.0), (58.1, 0.0), (58.1 - 7.0 * k, 7.0), (9.8 + 7.7 * k, 7.0), (9.8, 14.7)]
        b = [(30.1, 20.3), (30.1 + 6.3 * k, 14.0), (60.9, 14.0), (60.9 + 13.3 * k, 0.7), (83.3, 0.7), (83.3 - 19.6 * k, 20.3)]
        out = []
        for path in (a, b):
            pts = []
            for u, v in path:
                uu = u * scale if side > 0 else length - u * scale
                pts.append(S(*grip_pt(on + uu, os_ + v * scale)))
            out.append(ccw(pts))
        return out

    def in_strip(self, X, Z):
        n, t = grip_nt(X, Z)
        return self.strip_n <= n <= GRIP_D + 0.01 and self.strip_t[0] < t < self.strip_t[1]

    def base(self, p):
        X, Z = to_concept(p)
        d = (X - Rx(Z)) * C22
        return 15.0 + 10.0 * smoother((d + 8.0) / 16.0)

    def field(self, p):
        w = self.base(p)
        X, Z = to_concept(p)
        n, t = grip_nt(X, Z)
        if 0.0 < n < GRIP_D and 5.0 < t < 79.0:
            d = poly_inside_distance(p, self.panel, self.panel_segs)
            if d > 0:
                w -= min(d, kf.PANEL_RECESS)     # r02: straight 45-degree wall (crisp chamfer)
        bx = self.island_box
        if bx[0] < X < bx[1] and bx[2] < Z < bx[3]:
            d = poly_inside_distance(p, self.island, self.island_segs)
            if d > 0:
                w -= min(d, 0.8)
        if 375.0 < X < 480.0 and -80.0 < Z < -38.0:
            d = poly_inside_distance(p, self.butt_panel, self.butt_segs)
            if d > 0:
                w -= min(d, 0.6)
        return w

    def side_material(self, c, side):
        if any(contains(c, e) for e in self.emblems[side]):
            return MARK_POLY
        X, Z = to_concept(c)
        if contains(c, self.panel_in) or contains(c, self.island_in):
            return GRIP
        if self.in_strip(X, Z):
            return GRIP
        return POLY

    def wall_material(self, mid):
        X, Z = to_concept(mid)
        return SHADOW if SLING[0] - 1 < X < SLING[1] + 1 and abs(Z - SLING[2]) < SLING[3] / 2 + 1 else POLY

    def uv(self, p, side, centre=None):
        c = centre if centre is not None else p
        if self.side_material(c, side) in (GRIP,):
            if contains(c, self.island_in):                  # U along the support bar's 22-degree axis
                s22, c22 = math.sin(22 * D2R), math.cos(22 * D2R)
                u, v = Vector((s22, c22)), Vector((-c22, s22))
            else:                                            # U along the 22-degree grip axis (v0.2)
                u, v = Vector((S22, C22)), Vector((-C22, S22))
            return (p.dot(u), -side * p.dot(v))
        return (p.x, -side * p.y)

    def rows(self):
        o, hl = self.outer, self.holes
        rows, sharp = [], []
        for k in (-8.0, -6.0, -4.0, -2.0, 0.0, 2.0, 4.0, 6.0, 8.0):      # ramp support rows (parallel to its line)
            line = [S(Rx(z) + k / C22, z) for z in [-14.0 - 2.0 * i for i in range(47)]]
            rows += clip_line(line, o, hl, 0.4)          # r02: down into the edge rounds (a grid with their rows)
        for t in self.strip_t:                                           # wrap-strip ends (square to the axis)
            span = GRIP_D - self.strip_n
            rows += clip_line([S(*grip_pt(self.strip_n + span / 8 * i, t)) for i in range(9)], o, hl, 0.3)
        sharp += [(SL([(495.0, -86.0), (500.0, -86.0)]), False)]     # r03 (V3): the R3 break starts under the pad on a hard line
        sharp += [(self.panel, True), (self.panel_in, True), (self.butt_panel, True), (self.butt_panel_in, True),
                  (self.island, True), (self.island_in, True)]
        for side in (1, -1):
            rows += [(e, True) for e in self.emblems[side]]
        rows += [(lp, True) for lp in self.controls]
        return rows, sharp


def control_footprints():
    """Lower-flank hardware outlines (model x, z): v0.2 KC-1 round heads, in this order: the hammer pin (fixed
    cross-pin, PIN_HEAD), the front and rear takedowns (push-pins, TAKEDOWN_PIN head), and the
    ambidextrous selector paddle."""
    pin_r, push_r = kf.PIN_HEAD[0] / 2, kf.TAKEDOWN_PIN[0] / 2
    # v0.3: the trigger pin (concept (181, -13)) sits in the hidden trigger-housing boss and shows no head
    return [ccw(circle(*S(372.0, -32.0), pin_r, 24)),
            ccw(circle(*S(90.0, -19.5), push_r, 32)), ccw(circle(*S(478.0, -30.0), push_r, 32)),
            obround(*[S(212.0, 0)[0], S(228.0, 0)[0]], S(0, -18.5)[1], 6.5)]


CONTROL_KINDS = ("pin", "push", "push")     # control_footprints()[:-1]; the last is the selector


BUTT_TEXT = (("50 / 5.7x28", 390.0, -54.5), ("K-57 . 0.07", 390.0, -66.5))


def butt_text_region():
    polys = []
    for text, X, Z in BUTT_TEXT:
        polys += text_polygons(text, 3.2, 0.5, 0.9, lambda u, v, X=X, Z=Z: S(X + u, Z + v))      # T02: tracking = stroke + 0.4
    return union_region(polys)


def wall_panel(mesh, segs, feats, mat):
    """Planar panel replacing a straight run of slab walls (captured by the slab's wall hook)."""
    a0 = segs[0][0]
    d = (segs[0][1] - segs[0][0]).normalized()
    out2 = Vector((d.y, -d.x))
    widths, orig = {}, {}
    for pa, pb, wa, wb in segs:
        for p, w in ((pa, wa), (pb, wb)):
            key = round((p - a0).dot(d), 4)
            widths[key] = w
            orig[key] = p
    ss = sorted(widths)
    # the slab's neighbouring walls are split on the centre line: keep that vertex at both ends (no T-junction)
    outline = [Vector((ss[0], 0.0))] + [Vector((s, -widths[s])) for s in ss] + [Vector((ss[-1], 0.0))] +         [Vector((s, widths[s])) for s in reversed(ss)]

    def to3d(q, depth):
        p = orig.get(round(q.x, 4)) if depth == 0.0 else None
        return side_point(p if p is not None else a0 + d * q.x - out2 * depth, q.y)
    Plate._features(mesh, ccw(dedupe(outline)), feats(lambda X, Z: (S(X, Z) - a0).dot(d)), to3d, lambda q: (q.x, q.y), mat,
                    lambda c: to3d(c, -1.0) - to3d(c, 0.0))


def build_lower(collection, palette):
    design = LowerDesign()
    rows, sharp = design.rows()
    text_pts, text_tris = butt_text_region()
    text_loops = [[text_pts[i] for i in lp] for lp in boundary_loops(text_tris)]
    text_outer = [lp for lp in text_loops if signed_area(lp) > 0]
    text_counter = [lp for lp in text_loops if signed_area(lp) <= 0]
    rows += [(lp, True) for lp in text_loops]
    cap0, cap1 = CAP_X[0] + 0.5, CAP_X[1] - 0.5          # v0.2: inside the cap's top face (0.4 split chamfer)
    top_z = S(0.0, -14.0).y
    bottom_z = S(0.0, Z_BOT).y
    hole_top_z = S(0.0, -24.0).y

    def cut_side(c, side):
        if any(contains(c, lp) for lp in design.controls):
            return True
        return side > 0 and any(contains(c, lp) for lp in text_outer) and not any(contains(c, lp) for lp in text_counter)

    def hidden(pa, pb):
        if abs(pa.y - top_z) < 1e-4 and abs(pb.y - top_z) < 1e-4:
            return True                                    # top: under the upper housing's bottom face
        if abs(pa.y - bottom_z) < 1e-4 and abs(pb.y - bottom_z) < 1e-4:
            xa, xb = to_concept(pa)[0], to_concept(pb)[0]
            if cap0 - 1e-4 <= min(xa, xb) and max(xa, xb) <= cap1 + 1e-4:
                return True                                # bottom under the heel cap's top face
        return False

    captured = {"slot": [], "backstrap": [], "port": []}

    def hook(mesh, pa, pb, wa, wb):
        Xa, Za = to_concept(pa)
        Xb, Zb = to_concept(pb)
        if abs(pa.y - hole_top_z) < 1e-4 and abs(pb.y - hole_top_z) < 1e-4 and 168.0 <= min(Xa, Xb) and max(Xa, Xb) <= 196.0:
            captured["slot"].append((pa.copy(), pb.copy(), wa, wb))
            return True
        na, ta = grip_nt(Xa, Za)
        nb, tb = grip_nt(Xb, Zb)
        if abs(na - GRIP_D) < 1e-3 and abs(nb - GRIP_D) < 1e-3:
            captured["backstrap"].append((pa.copy(), pb.copy(), wa, wb))
            return True
        if abs(pa.y - bottom_z) < 1e-4 and abs(pb.y - bottom_z) < 1e-4 and 316.0 <= min(Xa, Xb) and max(Xa, Xb) <= 368.0:
            captured["port"].append((pa.copy(), pb.copy(), wa, wb))
            return True
        return False

    params = [design.outer_params] + design.hole_params
    name = "body · lower"
    slab = Slab(name, design.outer, design.holes, params, design.field, side_material=design.side_material,
                wall_material=design.wall_material, flank_uv=design.uv, rows=rows, sharp_lines=sharp, fill=0.0,
                skip_wall=hidden, wall_hook=hook, cut_side=cut_side)
    mesh = Mesh(name)
    slab.build(mesh)
    flank_count = slab.flank_count
    # trigger slot in the hole's top face (the trigger root swings in it), dark; v0.2 KC-1: 6.8 between its walls (the
    # 6.0 blade with 0.4 each side) below a 0.2 lip; v0.3: 17 deep, up into the trigger-housing boss (the blade top at
    # F + 20 rises to F + 20.75 at full pull, 1.25 under the slot roof)
    TRIG_SLOT_HW = kf.TRIGGER_BLADE_WIDTH / 2 + kf.TRIGGER_SLOT_CLEAR + 0.2
    slot_depth = TRIG_BOSS[2] - 1.0 - Z_HOLE_TOP
    wall_panel(mesh, captured["slot"], lambda s_of: [("recess", lp, [(lp, 0.0, POLY), (offset(lp, 0.2), 0.2, SHADOW), (offset(lp, 0.2), slot_depth, SHADOW)])
                                                     for lp in [rrect(s_of(174.0, -24.0), -TRIG_SLOT_HW, s_of(191.0, -24.0), TRIG_SLOT_HW, 1.5)]], POLY)
    # backstrap (the thumbhole's front face): dotted wrap strip with the KG-22 grooves, six 2.0 wide, 1.0 deep at 7.0
    # pitch, square to the backstrap at s 74 ... 39 (kf.groove_stations), across to |y| 8 on the 18 mm flat
    def grooves(s_of):
        g = kf.GROOVES
        out = []
        for s in kf.groove_stations("rifle"):
            c = s_of(*grip_pt(GRIP_D, s))
            lp = rrect(c - g["width"] / 2, -g["half_span"], c + g["width"] / 2, g["half_span"], 0.8)
            out.append(("recess", lp, [(lp, 0.0, GRIP), (lp, g["depth"], GRIP)]))
        return out
    wall_panel(mesh, captured["backstrap"], grooves, GRIP)
    # ejection port in the bottom: 36 x 16, the chute shaft 40 deep (dark)
    wall_panel(mesh, captured["port"], lambda s_of: [("recess", lp, [(lp, 0.0, POLY), (offset(lp, 0.3), 0.3, SHADOW), (offset(lp, 0.3), 40.0, SHADOW)])
                                                     for lp in [rrect(s_of(CHUTE[0], Z_BOT), -CHUTE[2], s_of(CHUTE[1], Z_BOT), CHUTE[2], 3.0)]], POLY)
    # raised markings on the butt panel floor (left)
    emboss_faces(mesh, text_pts, text_tris, 0.12, lambda q, hgt: side_point(q, 25.0 - 0.6 + hgt), MARK_POLY)
    obj = mesh.finish(collection, palette, recalc=False)
    slab.flank_count = flank_count
    slab.set_normals(obj)
    top = sorted(((p, w) for p, w in zip(slab.points, slab.widths) if abs(p.y - top_z) < 1e-4), key=lambda q: q[0].x)
    return design, slab, obj, top


def emboss_faces(mesh, pts, tris, height, to3d, mat):
    for t in tris:
        c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
        oface(mesh, [to3d(pts[i], height) for i in t], mat, [(pts[i].x, pts[i].y) for i in t], to3d(c, height + 1) - to3d(c, height))
    for loop in boundary_loops(tris):
        lp = clean_loop([pts[i] for i in loop])
        s = arc_lengths(lp)
        n = len(lp)
        for k in range(n):
            j = (k + 1) % n
            e = lp[j] - lp[k]
            mid = (lp[k] + lp[j]) / 2
            out = to3d(mid + Vector((e.y, -e.x)).normalized(), height / 2) - to3d(mid, height / 2)
            oface(mesh, [to3d(lp[k], 0.0), to3d(lp[j], 0.0), to3d(lp[j], height), to3d(lp[k], height)], mat,
                  [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], height), (s[k], height)], out)


def cap_ring(d, h):
    """Heel-cap plan at depth h below the bottom, inset d: a rounded rectangle (fixed sample counts so every
    ring corresponds), its ends sheared along the 22-degree grip axis (v0.2), plan corners R9 front / R7 back."""
    xa, xb = CAP_X[0] + h * T22 + d, CAP_X[1] + h * T22 - d
    hw, rf, rb = CAP_HW - d, CAP_PLAN_R[0] - d, CAP_PLAN_R[1] - d
    pts = []
    corners = ((xb - rb, hw - rb, 0.0, rb), (xa + rf, hw - rf, 90.0, rf), (xa + rf, -hw + rf, 180.0, rf),
               (xb - rb, -hw + rb, 270.0, rb))
    for i, (cx, cy, a0, r) in enumerate(corners):
        for k in range(5):
            a = math.radians(a0 + 90.0 * k / 4)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
        nx = corners[(i + 1) % 4]
        start, end = pts[-1], (nx[0] + nx[3] * math.cos(math.radians(nx[2])), nx[1] + nx[3] * math.sin(math.radians(nx[2])))
        count = 10 if i % 2 == 0 else 6
        for k in range(1, count):
            pts.append((start[0] + (end[0] - start[0]) * k / count, start[1] + (end[1] - start[1]) * k / count))
    return [P3(X, Y, Z_BOT - h) for X, Y in pts]


def build_heel_cap(collection, palette):
    """Heel cap (slot 10, the family heel-plate language): a separate constant 6 mm plate under the grip, its
    ends parallel to the grip axis; 1 mm side lands proud of the 30 mm bar; 0.4 split chamfer; R1.5 bottom
    perimeter round built from true offsets (rounded-rectangle insets); flat closed bottom."""
    mesh = Mesh("body · heel cap")
    rings = [cap_ring(0.4, 0.0), cap_ring(0.0, 0.4), cap_ring(0.0, CAP_T - CAP_R)]
    for k in range(1, 5):
        th = math.radians(90.0 * k / 4)
        rings.append(cap_ring(CAP_R * (1 - math.cos(th)), CAP_T - CAP_R + CAP_R * math.sin(th)))
    ring_loft(mesh, rings, HEEL, caps=(True, True), out_ref=lambda m: P3((CAP_X[0] + CAP_X[1]) / 2 + 1.5 * T22, 0.0, Z_BOT - 3.0),
              planar=True)
    return mesh.finish(collection, palette)


# ======================================================================= upper housing, collar, bridge, pad

def find_runs(plate, a, b):
    """Indices of the plate loop's segments lying on the straight line through model points a and b."""
    d = (b - a).normalized()
    out = []
    n = len(plate.loop)
    for k in range(n):
        p, q = plate.loop[k], plate.loop[(k + 1) % n]
        if abs((p - a).cross(d)) < 2e-2 and abs((q - a).cross(d)) < 2e-2 and min((p - a).dot(d), (q - a).dot(d)) > -2e-2 \
                and max((p - a).dot(d), (q - a).dot(d)) < (b - a).length + 1e-3:
            out.append(k)
    return out


def ymap(a0, d, o2):
    """Run map of a y-extruded plate: (s, y) at a depth into the part -> Blender point."""
    def f(q, depth):
        v = a0 + d * q.x - o2 * depth
        return W(v.x, q.y, v.y)
    return f


def run_frame(plate, k):
    """(a0, d, o2) of the straight chain holding segment k, exactly as Plate.build chains it."""
    n = len(plate.loop)
    direction = lambda i: (plate.loop[(i + 1) % n] - plate.loop[i]).normalized()
    first = k
    while direction((first - 1) % n).dot(direction(k)) > 0.99999:
        first = (first - 1) % n
    d = direction(first)
    return plate.loop[first], d, Vector((d.y, -d.x))


def upper_markings():
    """Raised left-flank markings of the upper housing (model x, z polygons)."""
    polys = []
    polys += text_polygons("K-57", 7.6, 1.2, 1.6, lambda u, v: S(214.0 + u, 0.0 + v))
    polys += text_polygons("H1 / 0057", 3.5, 0.5, 0.9, lambda u, v: S(214.7 + u, -8.4 + v))
    polys += line_polygons([[(209.8, 7.0), (207.0, 7.0), (207.0, -1.4)]], 0.62, lambda u, v: S(u, v))
    polys += emblem_loops((S(300.0, 0).x, S(0, 8.5).y), 60.0 / 83.3, sense=-1.0)
    polys += line_polygons([[(312.0, -9.0), (324.6, -9.0)], [(313.4, -9.0), (313.4, -5.5)], [(316.9, -9.0), (316.9, -6.9)],
                            [(320.4, -9.0), (320.4, -6.9)], [(323.9, -9.0), (323.9, -5.5)]], 0.6, lambda u, v: S(u, v))
    polys += text_polygons("QC 57", 3.0, 0.45, 0.85, lambda u, v: S(60.0 + u, -8.0 + v))
    polys += text_polygons("T 064", 3.0, 0.45, 0.85, lambda u, v: S(400.0 + u, -6.0 + v))
    return polys


TEXTS = (("K-57", 7.6, 1.2, 1.6), ("H1 / 0057", 3.5, 0.5, 0.9), ("QC 57", 3.0, 0.45, 0.85), ("T 064", 3.0, 0.45, 0.85),
         ("50 / 5.7x28", 3.2, 0.5, 0.9), ("K-57 . 0.07", 3.2, 0.5, 0.9), ("50", 2.2, 0.45, 0.85), ("10", 2.2, 0.45, 0.85),
         ("40", 2.2, 0.45, 0.85), ("30", 2.2, 0.45, 0.85), ("20", 2.2, 0.45, 0.85), ("50 counter", 6.0, 1.0, 1.4))


def _seg_dist(a, b, c, d):
    def pt(p, q, r):
        e = r - q
        t = max(0.0, min(1.0, (p - q).dot(e) / max(e.length_squared, 1e-12)))
        return (p - (q + e * t)).length
    return min(pt(a, c, d), pt(b, c, d), pt(c, a, b), pt(d, a, b))


def glyph_gaps():
    """r02 (topo T02): the smallest outline gap between neighbouring glyphs of every marking, in mm (rigid placement
    keeps text-space distances)."""
    out = {}
    for name, cap, stroke, tracking in TEXTS:
        text = name.split(" counter")[0]
        glyphs, u0 = [], 0.0
        for ch in text:
            width, strokes = GLYPHS[ch]
            polys = []
            for line, closed in strokes:
                pts = [(u0 + x * cap, y * cap) for x, y in line]
                parts = [pts[:len(pts) // 2 + 2], pts[len(pts) // 2:] + pts[:2]] if closed else [pts]
                polys += [stroke_polygon(p, stroke / 2) for p in parts]
            glyphs.append(polys)
            u0 += width * cap + tracking
        gaps = []
        for g1_, g2_ in zip(glyphs, glyphs[1:]):
            if not g1_ or not g2_:
                continue
            gaps.append(min(_seg_dist(a, b, c, d) for p in g1_ for q in g2_ for a, b in zip(p, p[1:] + p[:1]) for c, d in zip(q, q[1:] + q[:1])))
        out[name] = round(min(gaps), 3) if gaps else None
    return out


def seam(X0_, Z0_, X1_, Z1_):
    if y2k():          # a 1.0 line: only its ends become semicircular
        a, b = S(X0_, Z0_), S(X1_, Z1_)
        length, width = abs(b.x - a.x), abs(b.y - a.y)
        horizontal = length >= width
        lp = ccw(kf.pill_outline((a.x + b.x) / 2, (a.y + b.y) / 2, max(length, width), min(length, width),
                                 angle_deg=0.0 if horizontal else 90.0, end_segments=4, max_len=20.0))
        return ("recess", lp, [(lp, 0.0, UPPER), (lp, 0.6, SHADOW)])
    lp = rrect(*S(X0_, Z0_), *S(X1_, Z1_), 0.45)
    return ("recess", lp, [(lp, 0.0, UPPER), (lp, 0.6, SHADOW)])


def build_upper(collection, palette, lower_top):
    mesh = Mesh("upper housing")
    # Y2K: the exposed outer profile corners (raked front top and bottom, rear top chamfer) take R3; the corners hidden
    # by the butt pad, the collar and the lower stay sharp so the parts still close. Side faces: R2.5 rounds (was 1.5 x 45).
    rc = kf.Y2K_ROUNDS["k57"]["upper side-profile corners"][0] if y2k() else 0.0
    prof = corner_loop([(S(40.0, 18.0), rc), (S(52.93, -14.0), rc), (S(500.0, -14.0), 0.0), (S(500.0, 30.0), 0.0),
                        (S(486.0, 44.0), rc), (S(376.0, 44.0), 0.0), (S(376.0, 18.0), 0.0)])
    ch = kf.Y2K_ROUNDS["k57"]["upper band / rear block side faces"][0] if y2k() else 1.5
    plate = Plate("upper", prof, -28.0, 28.0, lambda p, w: W(p.x, w, p.y), ch0=ch, ch1=ch, mat=UPPER, rounded=y2k())
    feats = {}
    for side in (1, -1):
        f = []
        slot = obround(S(92.0, 0).x, S(196.0, 0).x, S(0, EAR_DZ).y, 13.0)
        f.append(("recess", slot, [(slot, 0.0, UPPER), (offset(slot, 0.3), 0.3, SHADOW), (offset(slot, 0.3), 8.0, SHADOW)]))
        for i in range(6):
            g = groove_outline(S(404.0 + 11.55 * i, 0).x, S(0, 23.24).y, 7.73, 21.53, 1.05)
            f.append(("recess", g, groove_stages(g)))
        if y2k():      # rounded rectangles (r < w/2) become concentric horizontal pills of the same open area
            c = S(272.0, 1.0)
            o = ccw(kf.pill_outline(c.x, c.y, *kf.pill_for_slot(16.0, 45.0), angle_deg=0.0, side_segments=2))
            inner = ccw(kf.pill_outline(c.x, c.y, *kf.pill_for_slot(9.0, 36.6), angle_deg=0.0, side_segments=2))
        else:
            o = rrect(*S(249.5, -7.0), *S(294.5, 9.0), 3.5)
            inner = rrect(*S(253.7, -3.5), *S(290.3, 5.5), 1.4)
        f.append(("recess", o, [(o, 0.0, UPPER), (o, 0.6, UPPER), (inner, 0.6, SHADOW), (inner, 2.0, SHADOW)]))
        f += [seam(85.5, -9.0, 86.5, 15.5), seam(375.5, -9.0, 376.5, 15.5), seam(56.0, -11.1, 497.0, -10.1)]
        if side > 0:
            f.append(("emboss", upper_markings(), 0.15, MARK_UPPER))
        feats[side] = f
    runs, skip = {}, set()
    top = find_runs(plate, S(376.0, 18.0), S(40.0, 18.0))
    a0, d, o2 = run_frame(plate, top[0])
    s_of = lambda X: (S(X, 18.0) - a0).dot(d)
    port = rrect(s_of(311.5), -8.0, s_of(360.5), 8.0, 2.0)
    # turret port: down past the turret's lips (Z 11) into the bolt channel; its dark floor stands for the bolt
    runs[top[0]] = [("recess", port, [(port, 0.0, UPPER), (offset(port, 0.3), 0.3, SHADOW), (offset(port, 0.3), 9.0, SHADOW)])]
    front = find_runs(plate, S(40.0, 18.0), S(52.93, -14.0))
    a0, d, o2 = run_frame(plate, front[0])
    segs = 24
    hole = []
    for k in range(segs):
        th = math.tau * k / segs
        zc = -9.0 * math.cos(th)
        hole.append(Vector(((S(40.0 + (18.0 - zc) * T22, zc) - a0).dot(d), 9.0 * math.sin(th))))
    runs[front[0]] = [("hole", ccw(hole))]
    # v0.3: the pocket in the underside that takes the lower's trigger-housing boss: flush with the lower flanks at
    # |y| 15, so the seam shows no gap; 0.4 clear fore, aft and above, all covered by the lower
    bottom = find_runs(plate, S(52.93, -14.0), S(500.0, -14.0)) or find_runs(plate, S(500.0, -14.0), S(52.93, -14.0))
    a0, d, o2 = run_frame(plate, bottom[0])
    s_of = lambda X: (S(X, -14.0) - a0).dot(d)
    c_ = TRIG_BOSS_CLEAR
    sa, sb = sorted((s_of(TRIG_BOSS[0] - c_), s_of(TRIG_BOSS[1] + c_)))
    pocket = rrect(sa, -kf.GRIP_WIDTH / 2, sb, kf.GRIP_WIDTH / 2, 0.4)
    runs[bottom[0]] = [("recess", pocket, [(pocket, 0.0, SHADOW), (pocket, TRIG_BOSS[2] + 14.0 + c_, SHADOW)])]
    rear_top = find_runs(plate, S(486.0, 44.0), S(376.0, 44.0))
    a0, d, o2 = run_frame(plate, rear_top[0])
    scale = 50.0 / 83.3
    k_ = 14.0 / 14.7
    paths = ([(0.0, 14.7), (14.0, 0.0), (58.1, 0.0), (58.1 - 7.0 * k_, 7.0), (9.8 + 7.7 * k_, 7.0), (9.8, 14.7)],
             [(30.1, 20.3), (30.1 + 6.3 * k_, 14.0), (60.9, 14.0), (60.9 + 13.3 * k_, 0.7), (83.3, 0.7), (83.3 - 19.6 * k_, 20.3)])
    em = [ccw([Vector(((S(410.0 + u * scale, 44.0) - a0).dot(d), -6.0 + v * scale)) for u, v in p]) for p in paths]
    runs[rear_top[0]] = [("emboss", em, 0.15, MARK_UPPER)]
    skip.update(find_runs(plate, S(376.0, 44.0), S(376.0, 18.0)))       # covered by the collar's rear face
    plate.build(mesh, feats, runs, skip)
    return mesh.finish(collection, palette), hole, front[0], plate


def collar_plan():
    """Collar round the magazine's back end: outer 26 x 59, inner edge 0.6 off the magazine's R22 back end."""
    c, rad = MAGL["x1"] - 22.0, 22.6
    af = math.acos((350.0 - c) / rad)
    upper = [(c + rad * math.cos(af * (1 - i / 8)), 4.0 + rad * math.sin(af * (1 - i / 8))) for i in range(9)]
    lower = [(x, -y) for x, y in reversed(upper)]
    pts = [(350.0, -29.5), (376.0, -29.5), (376.0, 29.5), (350.0, 29.5)] + upper + lower
    return dedupe([Vector((X0 - X, Y)) for X, Y in pts])


def build_collar(collection, palette):
    mesh = Mesh("collar")
    plate = Plate("collar", densify(collar_plan(), 20.0), MAGL["z0"] + Z0, 46.0 + Z0, lambda p, w: W(p.x, p.y, w), ch0=0.0,
                  ch1=kf.Y2K_ROUNDS["k57"]["collar / bridge"][0] if y2k() else 1.0, rounded=y2k())
    runs = {}
    buttons = []
    for side in (1, -1):
        ks = find_runs(plate, Vector((X0 - 376.0, side * 29.5)), Vector((X0 - 350.0, side * 29.5)))
        if not ks:
            ks = find_runs(plate, Vector((X0 - 350.0, side * 29.5)), Vector((X0 - 376.0, side * 29.5)))
        a0, d, o2 = run_frame(plate, ks[0])
        sc = (Vector((X0 - 363.0, side * 29.5)) - a0).dot(d)
        # v0.2 KMR-1: a true-circle 10.0 button on a 14.0 land recessed 0.6, at the r05 centres (both sides)
        rel = kf.mag_release_loops(sc, 32.0 + Z0)
        seat = ccw([Vector(p) for p in rel["land"]])
        button = ccw([Vector(p) for p in rel["button"]])
        land_depth = kf.MAG_RELEASE_LAND[1]
        runs[ks[0]] = [("bezel", seat, [(seat, 0.0, UPPER), (seat, land_depth, UPPER)], [button])]
        to_run = lambda q, depth, a0=a0, d=d, o2=o2: W(*(a0 + d * q.x - o2 * depth), q.y)
        buttons.append((button, to_run))
    plate.build(mesh, {}, runs)
    return mesh.finish(collection, palette), buttons


def build_bridge(collection, palette):
    """Sight bridge: the front block (reflex window tunnel, status lens, counter, lug socket, inlay) and the two
    side plates arching over the magazine to the rear legs."""
    mesh = Mesh("bridge")
    prof = corner_loop([(S(50.0 + 74.0 * T22, 18.0), 0.0), (S(104.0, 18.0), 0.0), (S(104.0, 92.0), 0.0), (S(50.0, 92.0), 0.0)])
    bch = kf.Y2K_ROUNDS["k57"]["upper band / rear block side faces"][0] if y2k() else 1.5
    block = Plate("block", prof, -32.0, 32.0, lambda p, w: W(p.x, w, p.y), ch0=bch, ch1=bch, rounded=y2k())
    k_ = 14.0 / 14.7
    paths = ([(0.0, 14.7), (14.0, 0.0), (58.1, 0.0), (58.1 - 7.0 * k_, 7.0), (9.8 + 7.7 * k_, 7.0), (9.8, 14.7)],
             [(30.1, 20.3), (30.1 + 6.3 * k_, 14.0), (60.9, 14.0), (60.9 + 13.3 * k_, 0.7), (83.3, 0.7), (83.3 - 19.6 * k_, 20.3)])
    sc = 25.92 / 83.3
    faces = {}
    heads = []
    for side in (1, -1):
        ox = 63.0 + 5.04 if side > 0 else 99.0 - 5.04
        em = [ccw([S(ox + side * u * sc, 81.25 - v * sc) for u, v in p]) for p in paths]
        inlay = rrect(*S(63.0, 71.5), *S(99.0, 84.0), 2.2)
        f = [("region", e, UPPER) for e in em] + [("region", inlay, GRAPHIC)]
        for X, Z in ((90.0, 30.0), (90.0, 52.0)):
            lp = head_loop(S(X, Z), 3.4)
            f.append(("hole", lp))
            heads.append((lp, lambda p, h, side=side: W(p.x, side * (32.0 + h), p.y)))
        faces[side] = f
    runs = {}
    # front raked face: window bezel and aperture, two screws
    fr = find_runs(block, S(50.0, 92.0), S(50.0 + 74.0 * T22, 18.0)) or find_runs(block, S(50.0 + 74.0 * T22, 18.0), S(50.0, 92.0))
    a0, d, o2 = run_frame(block, fr[0])
    on_face = lambda Y, Z, depth: Vector((((S(0, Z).y - a0.y + o2.y * depth) / d.y), Y))
    sect = rrect(WIN[0], WIN[1], WIN[2], WIN[3], WIN[4], corner=3)
    bez = rrect(BEZEL[0], BEZEL[1], BEZEL[2], BEZEL[3], BEZEL[4], corner=3)
    f_bez = ccw([on_face(q.x, q.y, 0.0) for q in bez])
    f_ap = ccw([on_face(q.x, q.y, 1.0) for q in sect])
    feats = [("bezel", f_bez, [(f_bez, 0.0, UPPER), (f_bez, 1.0, CTRL)], [f_ap])]
    for Y in (-24.0, 24.0):
        lp = head_loop(on_face(Y, 40.0, 0.0), 3.2)
        feats.append(("hole", lp))
        heads.append((lp, lambda q, h, a0=a0, d=d, o2=o2: ymap(a0, d, o2)(q, -h)))
    runs[fr[0]] = feats
    front_ring = [ymap(a0, d, o2)(on_face(q.x, q.y, 1.0), 1.0) for q in sect]
    # rear face (to the eye): bezel and aperture, status lens, round counter, magazine lug socket
    rr_ = find_runs(block, S(104.0, 18.0), S(104.0, 92.0)) or find_runs(block, S(104.0, 92.0), S(104.0, 18.0))
    a0, d, o2 = run_frame(block, rr_[0])
    on_rear = lambda Y, Z: Vector(((S(104.0, Z) - a0).dot(d), Y))
    r_bez = ccw([on_rear(q.x, q.y) for q in bez])
    r_ap = ccw([on_rear(q.x, q.y) for q in sect])
    # v0.2 KC-1 status lens: a 12.0 x 2.2 full pill (R1.1), 0.15 below its face, centred where the r02 lens was
    lens_l, lens_w, lens_inset = kf.INDICATOR_LENS
    lens = ccw([on_rear(q.x, q.y) for q in kf.pill_outline(-8.5, 62.5, lens_l, lens_w, angle_deg=0.0, end_segments=8)])
    counter = ccw([on_rear(q.x, q.y) for q in rrect(-16.0, 51.0, -1.0, 60.0, 1.5)])
    digits = text_polygons("50", 6.0, 1.0, 1.4, lambda u, v: on_rear(-4.3 - u, 52.5 + v))
    sock = ccw([on_rear(q.x, q.y) for q in rrect(-9.0, 27.0, 9.0, 39.0, 1.0)])   # lug 16 x 10 (r5): 0.7 clear all round
    runs[rr_[0]] = [("bezel", r_bez, [(r_bez, 0.0, UPPER), (r_bez, 1.0, CTRL)], [r_ap]),
                    ("recess", lens, [(lens, 0.0, CTRL), (lens, lens_inset, LED)]),
                    ("walls", counter, [(counter, 0.0, CTRL), (counter, 1.0, CTRL)]),
                    ("recess", sock, [(sock, 0.0, UPPER), (offset(sock, 0.3), 0.3, SHADOW), (offset(sock, 0.3), 7.5, SHADOW)])]
    to_rear = ymap(a0, d, o2)
    rear_ring = [to_rear(on_rear(q.x, q.y), 1.0) for q in sect]
    # top: two screws on the centre line
    tp = find_runs(block, S(50.0, 92.0), S(104.0, 92.0)) or find_runs(block, S(104.0, 92.0), S(50.0, 92.0))
    a0t, dt, o2t = run_frame(block, tp[0])
    tf = []
    for X in (60.0, 90.0):
        lp = head_loop(Vector(((S(X, 92.0) - a0t).dot(dt), 0.0)), 3.2)
        tf.append(("hole", lp))
        heads.append((lp, lambda q, h, a0=a0t, d=dt, o2=o2t: ymap(a0, d, o2)(q, -h)))
    runs[tp[0]] = tf
    block.build(mesh, faces, runs)
    # the counter's raised digits on its dark floor (restrained face: only the digits are emissive)
    floor = lambda q, h: to_rear(q, 1.0 - h)
    p2, t2 = union_region(digits)
    loops = [clean_loop([p2[i] for i in lp]) for lp in boundary_loops(t2)]
    outers = [lp for lp in loops if signed_area(lp) > 0]
    counters = [lp for lp in loops if signed_area(lp) <= 0]
    for region, holes in [(counter, outers)] + [(c_, []) for c_ in counters]:
        pts, tris = cdt(region, holes)
        for t in tris:
            c = (pts[t[0]] + pts[t[1]] + pts[t[2]]) / 3
            oface(mesh, [floor(pts[i], 0.0) for i in t], CTRL, [(pts[i].x, pts[i].y) for i in t], floor(c, 1.0) - floor(c, 0.0))
    emboss_faces(mesh, p2, t2, 0.15, floor, LED)
    # the window tunnel (dark) and its two glass panes (sheets seated on the tunnel walls)
    ring_loft(mesh, [front_ring, rear_ring], SHADOW, caps=(False, False),
              out_ref=lambda m: Vector((m.x, 0.0, P3(0, 0, SIGHT_Z).z)), invert=True)
    glass = Mesh("glass")
    for X in (62.0, 62.8, 100.2, 101.0):
        pts, tris = cdt(sect)
        facing = Vector((1.0, 0.0, 0.0)) if X in (62.0, 100.2) else Vector((-1.0, 0.0, 0.0))
        for t in tris:
            oface(glass, [P3(X, pts[i].x, pts[i].y) for i in t], GLASS, [(pts[i].x, pts[i].y) for i in t], facing)
    glass.finish(collection, palette, recalc=False)   # each 0.8 mm pane: front sheet faces +x, rear sheet faces the eye
    # side plates (5 mm), arching over the magazine to the rear legs
    plate_prof = corner_loop([(S(104.0, 52.0), 0.0), (S(196.0, 52.0), 7.0), (S(196.0, 18.0), 0.0), (S(226.0, 18.0), 0.0),
                              (S(226.0, 86.0), 0.0), (S(220.0, 92.0), 0.0), (S(104.0, 92.0), 0.0)])
    for side in (1, -1):
        y0, y1 = (27.0, 32.0) if side > 0 else (-32.0, -27.0)
        pch = kf.Y2K_ROUNDS["k57"]["collar / bridge"][0] if y2k() else 1.0
        pl = Plate("plate", plate_prof, y0, y1, lambda p, w: W(p.x, w, p.y), ch0=pch, ch1=pch, rounded=y2k())
        f = []
        for i in range(5):
            g = groove_outline(S(156.0 + 11.55 * i, 0).x, S(0, 77.24).y, 7.73, 21.53, 1.05)
            f.append(("recess", g, groove_stages(g)))
        lp = head_loop(S(211.0, 30.0), 3.4)
        f.append(("hole", lp))
        heads.append((lp, lambda p, h, side=side: W(p.x, side * (32.0 + h), p.y)))
        pl.build(mesh, {side: f}, {})
    return mesh.finish(collection, palette), heads


def build_pad(collection, palette):
    mesh = Mesh("butt pad")
    prof = corner_loop([(S(500.0, -86.0), 0.0), (S(510.0, -86.0), 3.0), (S(510.0, 30.0), 3.0), (S(500.0, 30.0), 0.0)], arc_segs=4)
    pad = Plate("pad", prof, -25.0, 25.0, lambda p, w: W(p.x, w, p.y), ch0=2.0, ch1=2.0, mat=PAD)
    ribs = [20.0 - 18.333 * i for i in range(6)]
    faces = {}
    for side in (1, -1):
        f = []
        for z in ribs:
            if y2k():      # rib ends r 0.7 -> full 0.8 (pill), same length
                c = S(505.0, z)
                lp = ccw(kf.pill_outline(c.x, c.y, 5.0, 1.6, angle_deg=0.0, end_segments=4))
            else:
                lp = rrect(*S(502.5, z - 0.8), *S(507.5, z + 0.8), 0.7)
            f.append(("recess", lp, [(lp, 0.0, PAD), (lp, 0.8, PAD)]))
        faces[side] = f
    rr_ = find_runs(pad, S(510.0, 30.0), S(510.0, -86.0)) or find_runs(pad, S(510.0, -86.0), S(510.0, 30.0))
    a0, d, o2 = run_frame(pad, rr_[0])
    feats = []
    for z in ribs:
        s0, s1 = (S(510.0, z - 0.8) - a0).dot(d), (S(510.0, z + 0.8) - a0).dot(d)
        lp = ccw(kf.pill_outline((s0 + s1) / 2, 0.0, 40.0, abs(s1 - s0), angle_deg=90.0, end_segments=4, max_len=20.0)) \
            if y2k() else rrect(s0, -20.0, s1, 20.0, 0.7)
        feats.append(("recess", lp, [(lp, 0.0, PAD), (lp, 1.0, PAD)]))
    pad.build(mesh, faces, {rr_[0]: feats})
    return mesh.finish(collection, palette)


# ======================================================================= muzzle device and barrel

def device_frame():
    return lambda r, th, a: P3(a, r * math.sin(th), -r * math.cos(th))


def build_device(collection, palette, band_hole_pts):
    """Flash hider: a 22 mm round body (about barrel width) with a crowned, rounded front, three family-slanted
    ports per side (3.5 x 12, 22 degrees), a lock groove and a chamfered rear; and the visible barrel neck to the
    band's raked front face. Phase 0 = bottom, so the UV seam is underneath."""
    mesh = Mesh("muzzle device and barrel")
    to3d = device_frame()
    segs = 24
    front = [(0.0, 8.0, SHADOW), (3.2, 8.0, SHADOW), (3.2, 4.0, METAL), (7.6, 0.5, METAL), (8.4, 0.0, METAL), (9.0, 0.0, METAL)]
    front += [(9.0 + 2.0 * math.sin(math.radians(a)), 2.0 - 2.0 * math.cos(math.radians(a)), METAL) for a in (22.5, 45, 67.5, 90)]
    front += [(11.0, 6.0, METAL)]
    lathe(mesh, front, to3d, segs, 11.0, phase=0.0)
    r = 11.0
    ports = []
    for side, sc in ((1, r * math.pi / 2), (-1, r * 3 * math.pi / 2)):
        for ac in (12.0, 19.5, 27.0):
            sl = -T22 if side > 0 else T22
            if y2k():      # brake port: keep its gas axis, full pill ends, same open area
                length, width = kf.pill_for_slot(3.5 * math.cos(22 * D2R), 12.0 / math.cos(22 * D2R))
                ports.append(ccw(kf.pill_outline(sc, ac, length, width, angle_deg=math.degrees(math.atan(sl)),
                                                 end_segments=8, max_len=1.5)))
                continue
            q = [Vector((sc - 6.0, ac - 1.75 + sl * -6.0)), Vector((sc + 6.0, ac - 1.75 + sl * 6.0)),
                 Vector((sc + 6.0, ac + 1.75 + sl * 6.0)), Vector((sc - 6.0, ac + 1.75 + sl * -6.0))]
            ports.append(ccw(densify(fillet(q, 1.0, 4), 1.5)))
    cylinder_skin(mesh, r, 6.0, 32.0, to3d, segs, METAL, holes=ports,
                  stages_fn=lambda h: [(h, 0.0, METAL), (offset(h, 0.3), 0.3, SHADOW), (offset(h, 0.3), 2.5, SHADOW)], axial_step=4.0)
    rear = [(11.0, 32.0, METAL), (11.0, 33.2, METAL), (10.4, 33.6, METAL), (10.4, 34.4, METAL), (11.0, 34.8, METAL),
            (11.0, 39.2, METAL), (10.2, 40.0, METAL), (9.0, 40.0, METAL)]
    lathe(mesh, rear, to3d, segs, 11.0, arc0=32.0, phase=0.0)
    ring0 = [to3d(9.0, math.tau * k / segs, 40.0) for k in range(segs)]
    ring1 = [to3d(9.0, math.tau * k / segs, 40.0 + (18.0 + 9.0 * math.cos(math.tau * k / segs)) * T22) for k in range(segs)]
    ring_loft(mesh, [ring0, ring1], METAL, caps=(False, False), out_ref=lambda m: Vector((m.x, 0.0, P3(0, 0, 0).z)),
              uv=lambda k, ri: (40.0 + ri * 6.0, 9.0 * math.tau * k / segs))
    return mesh.finish(collection, palette, sharp_angle=25.0)        # lathe steps are at most 22.5 degrees


# ======================================================================= hardware, trigger and the action

def round_head(mesh, loop, to3d, proud=1.1, embed=0.6, r_sock=None):
    """v0.3: a true-circle cap-screw head with a round drive recess (was a hex head with a hex socket)."""
    c = sum(loop, Vector((0.0, 0.0))) / len(loop)
    rad = max((p - c).length for p in loop)
    sock = head_loop(c, (r_sock or rad * 0.42), 16)
    prism(mesh, loop, to3d, -embed, proud, CTRL, chamfer=(0.4, 0.3), top_holes=[sock])
    recess(mesh, [(sock, 0.0, CTRL), (sock, 0.8, SHADOW)], lambda p, d: to3d(p, proud - d), SHADOW, floor_uv=lambda p: (p.x, p.y))


def build_hardware(collection, palette, design, heads, buttons):
    mesh = Mesh("hardware")
    # v0.2 KC-1: fixed cross-pins are round heads (PIN_HEAD 3.6, 0.3 proud, 0.3 break); the takedowns are push-pins
    # (TAKEDOWN_PIN): a domed 8.5 head 0.6 proud on the left, a flush 6.3 end in a 1.0 detent groove on the right
    pin_d, pin_proud, pin_break = kf.PIN_HEAD
    push_d, push_proud, push_end_d, push_groove = kf.TAKEDOWN_PIN
    for lp, kind in zip(design.controls[:-1], CONTROL_KINDS):
        c = sum(lp, Vector((0.0, 0.0))) / len(lp)
        X, Z = to_concept(c)
        hw = 15.0 if X < 340.0 else 25.0
        for side in (1, -1):
            to3d = lambda p, h, side=side, hw=hw: side_point(p, side * (hw + h))
            if kind == "pin":
                prism(mesh, lp, to3d, -0.6, pin_proud, CTRL, chamfer=(pin_break, pin_break))
            elif side > 0:
                prism(mesh, lp, to3d, -0.6, push_proud, CTRL, chamfer=(1.2, 0.4))        # low dome read: wide shallow break
            else:
                depth = push_groove
                recess(mesh, [(lp, 0.0, CTRL), (lp, depth, SHADOW)], lambda p, d, f=to3d: f(p, -d), SHADOW,
                       floor_uv=lambda p: (p.x, p.y))
                end = ccw(circle(c.x, c.y, push_end_d / 2, 24))
                prism(mesh, end, to3d, -depth, 0.0, CTRL, chamfer=(0.3, 0.3), base_cap=False)
    sel = design.controls[-1]
    for side in (1, -1):
        prism(mesh, sel, lambda p, h, side=side: side_point(p, side * (15.0 + h)), -0.6, 1.8, CTRL, chamfer=(0.5, 0.4))
    for lp, to3d in heads:
        round_head(mesh, lp, to3d, proud=1.0, embed=0.5)
    # v0.2 KMR-1 release buttons: flat face MAG_RELEASE_PROUD above the land (0.9 above the collar flank), 0.4 x 45 break
    land = kf.MAG_RELEASE_LAND[1]
    face = kf.MAG_RELEASE_PROUD - land
    brk = kf.MAG_RELEASE_FACE_CHAMFER
    for button, to_run in buttons:
        prism(mesh, button, lambda q, h, f=to_run: f(q, -h), -(land + kf.MAG_RELEASE_TRAVEL + 0.5), face, CTRL,
              chamfer=(brk, brk))
    return mesh.finish(collection, palette)


def build_trigger(collection, palette):
    blade = Vector((0.0, 0.0, 1.0))                  # v0.2 (KT-1): the blade runs straight up to the pivot
    mesh = Mesh("trigger", axis=lambda c: blade)
    # r05: one molded shell (a slab: side outline, a half-width field by height, chamfer breaks along the outline). Rows
    # and hard lines at the taper's top and bottom keep the 6.0 blade flank, the 22-degree taper and the 7.8 shoe flank
    # three exact planes.
    outer, params = round_outline([(S(*v[0]), *v[1:]) for v in TRIGGER_OUTLINE], small_segs=4)
    u_ax, v_ax = Vector((0.0, 1.0)), Vector((1.0, 0.0))
    # each band line joins the face and rear outline vertices at a taper height
    pick = lambda q: min(outer, key=lambda o: (o - S(*q)).length)
    bands = [([pick(a), pick(b)], False) for a, b in TRIG_TAPER_LINES]
    slab = Slab("trigger", outer, [], [params], lambda p: trigger_half_width(to_concept(p)[1]),
                side_material=lambda c, side: CTRL, wall_material=lambda mid: CTRL,
                flank_uv=lambda p, side, c=None: (p.dot(u_ax), -side * p.dot(v_ax)), rows=[], sharp_lines=bands, fill=0.0)
    slab.build(mesh)
    flank_count = slab.flank_count
    obj = mesh.finish(collection, palette, recalc=False)
    slab.flank_count = flank_count
    slab.set_normals(obj)
    return obj


def build_action(collection, palette):
    """Charging bar in both slots and its two ears, fixed to the hidden bolt carrier (the bar runs 66 mm into
    the housing behind the slot so it shows in the slot at every point of the 64 mm stroke)."""
    mesh = Mesh("action")
    e = EAR_DZ
    ear = corner_loop([(S(100.0, -9.0 + e), 3.0), (S(124.0, -9.0 + e), 3.0), (S(124.0, 9.0 + e), 3.0), (S(100.0, 9.0 + e), 3.0)], arc_segs=4)
    for side in (1, -1):
        y = lambda a, b: (a, b) if side > 0 else (-b, -a)
        box_solid(mesh, X0 - 100.0, X0 - 262.0, *y(21.0, 25.0), Z0 - 3.0 + e, Z0 + 3.0 + e, CTRL, ch=0.5, planar=True)
        box_solid(mesh, X0 - 106.0, X0 - 118.0, *y(24.5, 28.7), Z0 - 2.5 + e, Z0 + 2.5 + e, CTRL, planar=True)
        y0, y1 = y(28.5, 37.0)
        f = []
        for xc in (105.9, 112.0, 118.1):
            g = groove_outline(S(xc, 0).x, S(0, EAR_DZ).y, 3.2, 12.0, 0.6)
            f.append(("recess", g, [(g, 0.0, CTRL), (offset(g, 0.25), 0.25, SHADOW), (offset(g, 0.25), 0.8, SHADOW)]))
        Plate("ear", ear, y0, y1, lambda p, w: W(p.x, w, p.y), ch0=0.5 if side > 0 else 1.0, ch1=1.0 if side > 0 else 0.5,
              mat=CTRL).build(mesh, {side: f})
    return mesh.finish(collection, palette)


# ======================================================================= the magazine (node "magazine")

def mag_plan(inset=0.0):
    m = MAGL
    corners = [Vector((m["x0"], -m["hw"])), Vector((m["x1"], -m["hw"])), Vector((m["x1"], m["hw"])), Vector((m["x0"], m["hw"]))]
    loop = fillet(corners, 0.0, 8, radii=[6.0, 22.0, 22.0, 6.0])
    loop = densify(loop, 10.0)
    model = ccw([Vector((X0 - p.x, p.y)) for p in loop])
    return offset(model, inset) if inset else model


def mag_rings():
    base = mag_plan()
    zb, zt = MAGL["z0"] + Z0, MAGL["z1"] + Z0
    rings = []
    for a in (90.0, 67.5, 45.0, 22.5, 0.0):    # bottom round: phi 90 = bottom face edge
        th = math.radians(a)
        rings.append((offset(base, 2.0 * (1 - math.cos(th))), zb + 2.0 - 2.0 * math.sin(th)))
    for a in (0.0, 22.5, 45.0, 67.5, 90.0):
        th = math.radians(a)
        rings.append((offset(base, 2.0 * (1 - math.cos(th))), zt - 2.0 + 2.0 * math.sin(th)))
    return base, rings


def mag_marks(side):
    polys = []
    for i, label in enumerate(("50", "40", "30", "20", "10")):
        Xt = 118.0 + 40.0 * i
        polys += line_polygons([[(Xt, 50.2), (Xt, 53.2)]], 0.6, lambda u, v: Vector((X0 - u, v)))
        if side > 0:
            polys += text_polygons(label, 2.2, 0.45, 0.85, lambda u, v, Xt=Xt: Vector((X0 - (Xt + 1.4 + u), 50.6 + v)))
        else:
            polys += text_polygons(label, 2.2, 0.45, 0.85, lambda u, v, Xt=Xt: Vector((X0 - (Xt - 1.4) + u, 50.6 + v)))
    return polys


def build_magazine(collection, palette):
    """Smoked magazine: opaque body (the slot is meant for a MaterialSpec finish, which replaces the source
    opacity) with framed window openings on both flanks and on top through which the 50 modelled rounds show:
    2 rows of 24 lying across the bore with noses to the gun's left, one turning on the rear turntable and one
    nose-forward in the feed lips under the rear. Front lug (rock hinge), turntable cap, follower, turret."""
    mesh = Mesh("magazine")
    base, rings = mag_rings()
    n = len(base)
    zb, zt = MAGL["z0"] + Z0, MAGL["z1"] + Z0
    xa, xb = X0 - 338.0, X0 - 112.0
    on_flank = [abs(abs(base[k].y) - MAGL["hw"]) < 1e-4 and abs(abs(base[(k + 1) % n].y) - MAGL["hw"]) < 1e-4
                and xa - 1e-3 <= min(base[k].x, base[(k + 1) % n].x) and max(base[k].x, base[(k + 1) % n].x) <= xb + 1e-3
                for k in range(n)]
    xf, xr = P3(112.0, 0, 0).x, P3(338.0, 0, 0).x
    centre = lambda m: Vector((min(xf, max(xr, m.x)), 0.0, P3(0, 0, 31.0).z))
    ring3 = [[W(p.x, p.y, z) for p in loop] for loop, z in rings]
    arc = arc_lengths(base)
    for ri in range(len(ring3) - 1):
        if ri == 4:
            for k in range(n):
                if on_flank[k]:
                    continue
                j = (k + 1) % n
                quad = [ring3[4][k], ring3[4][j], ring3[5][j], ring3[5][k]]
                mid = sum(quad, Vector()) / 4
                oface(mesh, quad, MAG, [(arc[k], zb + 2), (arc[k + 1], zb + 2), (arc[k + 1], zt - 2), (arc[k], zt - 2)], mid - centre(mid))
            continue
        for k in range(n):
            j = (k + 1) % n
            quad = [ring3[ri][k], ring3[ri][j], ring3[ri + 1][j], ring3[ri + 1][k]]
            mid = sum(quad, Vector()) / 4
            za, zb_ = rings[ri][1], rings[ri + 1][1]
            oface(mesh, quad, MAG, [(arc[k], za), (arc[k + 1], za), (arc[k + 1], zb_), (arc[k], zb_)], mid - centre(mid))
    win_side = rrect(X0 - 310.0, 22.0 + Z0, X0 - 114.0, 35.0 + Z0, 2.0)     # to the top of the stacked rows (no see-through strip)
    win_side_out = offset(win_side, -0.6)
    inner = offset(base, MAGL["wall"])
    for side in (1, -1):
        idx = [k for k in range(n) if on_flank[k] and base[k].y * side > 0]
        stations = {}
        for k in idx:
            for p in (base[k], base[(k + 1) % n]):
                stations[round(p.x, 4)] = p.x          # exact loop values, so the panel welds to the round bands
        xs = [stations[key] for key in sorted(stations)]
        outline = ccw([Vector((x, zb + 2.0)) for x in xs] + [Vector((x, zt - 2.0)) for x in reversed(xs)])
        to_face = lambda p, d, side=side: W(p.x, side * (MAGL["hw"] - d), p.y)
        Plate._features(mesh, outline, [("emboss", mag_marks(side), 0.1, MARK_UPPER), ("hole", win_side_out)], to_face,
                        lambda p, side=side: (p.x, -side * p.y), MAG, lambda c, side=side: Vector((0.0, side, 0.0)))
        tunnel(mesh, [(win_side_out, 0.0, MAG), (win_side, 0.6, MAG), (win_side, MAGL["wall"], MAG)], to_face)
        inner_st = {}
        for k in idx:
            for p in (inner[k], inner[(k + 1) % n]):
                inner_st[round(p.x, 4)] = p.x
        ixs = [inner_st[key] for key in sorted(inner_st)]
        in_outline = ccw([Vector((x, zb + MAGL["wall"])) for x in ixs] + [Vector((x, zt - MAGL["wall"])) for x in reversed(ixs)])
        pts, tris = cdt(in_outline, [win_side])
        for t in tris:
            oface(mesh, [W(pts[i].x, side * (MAGL["hw"] - MAGL["wall"]), pts[i].y) for i in t], SHADOW,
                  [(pts[i].x, side * pts[i].y) for i in t], Vector((0.0, -side, 0.0)))
    # inner walls (except the window runs), inner top with the top window, inner bottom
    zi0, zi1 = zb + MAGL["wall"], zt - MAGL["wall"]
    for k in range(n):
        if on_flank[k]:
            continue
        j = (k + 1) % n
        quad = [W(inner[k].x, inner[k].y, zi0), W(inner[j].x, inner[j].y, zi0), W(inner[j].x, inner[j].y, zi1), W(inner[k].x, inner[k].y, zi1)]
        mid = sum(quad, Vector()) / 4
        oface(mesh, quad, SHADOW, [(arc[k], zi0), (arc[k + 1], zi0), (arc[k + 1], zi1), (arc[k], zi1)], centre(mid) - mid)
    win_top = rrect(X0 - 310.0, -18.0, X0 - 114.0, 18.0, 2.0)
    win_top_out = offset(win_top, -0.6)
    cap_c = Vector((X0 - 338.0, 0.0))
    cap_hole = ccw(circle(cap_c.x, cap_c.y, 14.0, 48))     # v0.3: 7.5-degree steps on the R14 turntable cap
    feed_exit = rrect(X0 - 357.0, -4.1, X0 - 314.0, 4.1, 0.0)        # r02 (mech M2): the round leaves through the floor
    tunnel(mesh, [(feed_exit, 0.0, SHADOW), (feed_exit, MAGL["wall"], SHADOW)], lambda p, d: W(p.x, p.y, zb + d))
    for z, outline, holes, mat, up in ((zt, rings[-1][0], [win_top_out, cap_hole], MAG, 1.0), (zb, rings[0][0], [feed_exit], MAG, -1.0),
                                      (zi1, inner, [win_top], SHADOW, -1.0), (zi0, inner, [feed_exit], SHADOW, 1.0)):
        pts, tris = cdt(outline, holes)
        for t in tris:
            oface(mesh, [W(pts[i].x, pts[i].y, z) for i in t], mat, [(pts[i].x, pts[i].y) for i in t], Vector((0.0, 0.0, up)))
    tunnel(mesh, [(win_top_out, 0.0, MAG), (win_top, 0.6, MAG), (win_top, MAGL["wall"], MAG)], lambda p, d: W(p.x, p.y, zt - d))
    # turntable cap and hub (seen from above), front lug, follower
    hub = head_loop(cap_c, 4.2, 32)            # v0.3: a round hub (was a hex)
    prism(mesh, cap_hole, lambda p, h: W(p.x, p.y, zt - 1.2 + h), 0.0, 1.6, MAG_BASE, chamfer=(0.3, 0.3), top_holes=[hub])   # chamfer starts 0.1 above the top face
    prism(mesh, hub, lambda p, h: W(p.x, p.y, zt + 0.1 + h), 0.0, 0.65, CTRL, chamfer=(0.3, 0.3))
    lug = [(0.0, 0.0, MAG_BASE), (5.0, 0.0, MAG_BASE), (5.0, 16.0, MAG_BASE), (0.0, 16.0, MAG_BASE)]
    lathe(mesh, lug, axis_frame(P3(LUG[0], -8.0, LUG[1]), (0.0, 1.0, 0.0)), 16, 5.0)
    box_solid(mesh, X0 - 108.5, X0 - 113.5, -23.5, 23.5, zi0, zi1, MAG_BASE)
    # turret under the rear: two L-section lip rails with rim detents (r02, mech M2: the front stop is deleted)
    for side in (1, -1):
        sec = [(2.6, 25.0), (6.5, 25.0), (6.5, 32.0), (4.1, 32.0), (4.1, 26.0), (2.6, 26.0)]
        sec = ccw([Vector((side * y, z)) for y, z in sec])
        Plate("rail", sec, X0 - TURRET[1], X0 - TURRET[0], lambda p, w: W(w, p.x, p.y), ch0=0.3, ch1=0.3, mat=MAG_BASE).build(mesh)
    # rim detents: a 0.55 mm tooth on each lip wall that sits in the presented round's extractor groove (free between
    # X 354.60 and 355.09 at |Y| 3.55 on the octagonal lathe) and bears on the rim face over |Z| < 0.85; sprung lips
    for side in (1, -1):
        box_solid(mesh, X0 - 354.63, X0 - 355.06, *sorted((side * 3.55, side * 4.2)), Z0 + 15.2 - 1.7, Z0 + 15.2 + 1.7, MAG_BASE)
    # dark septum on the centre plane, hidden in the case bodies; ends 9 mm ahead of the turntable
    # r03 (V1): scalloped top. It dips to Z 31.5 under each upper-row round's crest (hidden in the case body) and stands
    # at Z 35.5 between them (0.5 over the windows' top edge, Z 35), so no ray crosses the magazine between the rounds;
    # the dips' sides lie inside the cases (the octagon is 0.857 wide at Z 35.5 about each crest)
    top = [(114.0, 35.5)]
    for i in range(24):
        Xi = 122.0 + 8.0 * i
        top += [(Xi - 0.8, 35.5), (Xi - 0.6, 31.5), (Xi + 0.6, 31.5), (Xi + 0.8, 35.5)]
    top += [(310.0, 35.5)]
    sept = ccw([Vector((X0 - X, Z0 + Z)) for X, Z in top] + [Vector((X0 - 310.0, zi0)), Vector((X0 - 114.0, zi0))])
    Plate("septum", sept, -0.3, 0.3, lambda p, w: W(p.x, w, p.y), mat=SHADOW).build(mesh)
    # rounds
    segs = 8
    for row, (z, x_first) in enumerate(((ROW_Z[0], 118.0), (ROW_Z[1], 122.0))):
        for i in range(24):
            lathe(mesh, ROUND_PROFILE, axis_frame(P3(x_first + 8.0 * i, -20.25, z), (0.0, 1.0, 0.0)), segs, 3.97)
    axis = Vector((1.0, 1.0, 0.0)).normalized()
    lathe(mesh, ROUND_PROFILE, axis_frame(P3(338.0, 0.0, 28.5) - axis * 20.25 * MM, axis), segs, 3.97)
    lathe(mesh, ROUND_PROFILE, axis_frame(P3(356.5, 0.0, 15.2), (1.0, 0.0, 0.0)), segs, 3.97)
    return mesh.finish(collection, palette)


# ======================================================================= r02 normal pass (topo T03, T04)

AXES = (Vector((1, 0, 0)), Vector((-1, 0, 0)), Vector((0, 1, 0)), Vector((0, -1, 0)), Vector((0, 0, 1)), Vector((0, 0, -1)))
# r03 (T03 residuals, V2, N-b): datum normals = the axes plus the 14- and 22-degree rakes and their squares (normals in
# the x-z plane at 90 k +- 14 and +- 22 degrees): grip front and backstrap, heel-cap ends, support-bar and hole fronts,
# handstop face, butt rake
DATUMS = AXES + tuple(Vector((math.cos(math.radians(90 * k + d)), 0.0, math.sin(math.radians(90 * k + d))))
                      for k in range(4) for d in (14.0, -14.0, 22.0, -22.0))


def normal_pass(obj, flat_min_area=50.0, crease_deg=29.0, extra_datums=()):
    """Designed flats (coplanar regions of at least flat_min_area mm2 square to a datum: an axis or, since r03, a
    14- or 22-degree family rake about y) take their face
    normal exactly, and so does the first row of a tangent round that was smooth with them; every edge whose
    faces meet at more than crease_deg is hard-split, and its vertices' fans get area-weighted face normals.
    Writes custom split normals for every corner (so later joins keep them). Returns counts."""
    me = obj.data
    nf = len(me.polygons)
    co = [Vector(v.co) for v in me.vertices]
    loop_vert = [l.vertex_index for l in me.loops]
    poly_loops = [list(p.loop_indices) for p in me.polygons]
    pn = [Vector(p.normal) for p in me.polygons]
    area = [p.area * 1e6 for p in me.polygons]
    cn = [Vector(c.vector) for c in me.corner_normals]
    attr = me.attributes.get("sharp_edge") or me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
    eidx = {tuple(sorted(e.vertices)): e.index for e in me.edges}
    sharp = [bool(a.value) for a in attr.data]
    edge_faces = {}
    for f in range(nf):
        vs = [loop_vert[li] for li in poly_loops[f]]
        for i in range(len(vs)):
            edge_faces.setdefault(tuple(sorted((vs[i], vs[(i + 1) % len(vs)]))), []).append(f)
    parent = list(range(nf))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    cos_flat = math.cos(math.radians(0.1))
    axis_of = [next((a for a in DATUMS + tuple(extra_datums) if pn[f].dot(a) > cos_flat), None) for f in range(nf)]
    for k in sorted(edge_faces):
        fs = edge_faces[k]
        if len(fs) == 2 and axis_of[fs[0]] is not None and axis_of[fs[0]] == axis_of[fs[1]] and \
                abs(pn[fs[0]].dot(co[k[0]] - co[loop_vert[poly_loops[fs[1]][0]]])) < 2e-6:
            parent[find(fs[0])] = find(fs[1])
    region_area = {}
    for f in range(nf):
        if axis_of[f] is not None:
            region_area[find(f)] = region_area.get(find(f), 0.0) + area[f]
    flat = [axis_of[f] is not None and region_area[find(f)] >= flat_min_area for f in range(nf)]
    new = list(cn)
    crease = math.cos(math.radians(crease_deg))
    split_verts = set()
    added = 0
    for k, fs in edge_faces.items():
        if len(fs) != 2 or k not in eidx:
            continue
        f, g = fs
        hard = pn[f].dot(pn[g]) < crease
        between_flats = flat[f] and flat[g] and find(f) != find(g) and pn[f].dot(pn[g]) < cos_flat
        if (hard or between_flats) and not sharp[eidx[k]]:
            sharp[eidx[k]] = True
            split_verts.update(k)
            added += 1
    corners_of = {}
    for f in range(nf):
        for li in poly_loops[f]:
            corners_of.setdefault(loop_vert[li], []).append((f, li))
    flat_corners = 0
    for v, corners in corners_of.items():
        flats = [(f, li) for f, li in corners if flat[f]]
        if not flats:
            continue
        for f, li in flats:
            for g, lj in corners:
                if not flat[g] and (cn[lj] - cn[li]).length < 1e-3:
                    new[lj] = pn[f].copy()              # the tangent round's first row takes the flat's normal
        for f, li in flats:
            new[li] = pn[f].copy()
            flat_corners += 1
    for v in sorted(split_verts):
        corners = corners_of.get(v, [])
        faces_at = [f for f, _ in corners]
        par = {f: f for f in faces_at}

        def fnd(a):
            while par[a] != a:
                par[a] = par[par[a]]
                a = par[a]
            return a
        for (f, li) in corners:
            vs = [loop_vert[x] for x in poly_loops[f]]
            i = vs.index(v)
            for w in (vs[i - 1], vs[(i + 1) % len(vs)]):
                k = tuple(sorted((v, w)))
                if k in eidx and not sharp[eidx[k]]:
                    for g in edge_faces.get(k, []):
                        if g != f and g in par:
                            par[fnd(f)] = fnd(g)
        fans = {}
        for f, li in corners:
            fans.setdefault(fnd(f), []).append((f, li))
        for members in fans.values():
            if any(flat[f] for f, _ in members):
                continue
            total = Vector((0.0, 0.0, 0.0))
            for f, _ in members:
                total += pn[f] * area[f]
            if total.length > 1e-12:
                for f, li in members:
                    new[li] = total.normalized()
    for a, val in zip(attr.data, sharp):
        a.value = val
    me.normals_split_custom_set([tuple(n) for n in new])
    return {"creases_split": added, "flat_corners": flat_corners}


# ======================================================================= nodes, sockets and moving parts

def model_mm(X, Y, Z):
    return [round(X0 - X, 3), round(Y, 3), round(Z + Z0, 3)]


def nodes_record():
    hand = kf.hand_socket(G0_MM, "rifle")         # v0.2: the KG-22 hand socket (metres)
    return {
        "revision": "v0.3 (r05 + KG-22 grip, KC-1 controls; family pivot, reach, lip, round heads)",
        "variant": VARIANT,
        "frame": "model millimetres: muzzle +x, left flank +y, z up; origin at the trigger face (concept X 174), the parting plane (concept Z -14) and the centre plane; Blender/GLB in metres (GLB is +Y up)",
        "nodes": {
            "magazine": {"origin": model_mm(*MAG_SEAT), "origin_is": "seat: centre of the magazine's bottom (seating) face",
                         "rest": "seated", "out": [0, 0, 1],
                         "path": [
                             {"step": "release", "what": "both round KMR-1 buttons pinched 2 mm inboard together pull the catch back (either alone does not); the pop spring lifts the rear 4 mm", "rotate_deg": 0.9, "pivot": model_mm(LUG[0], 0.0, LUG[1]), "axis": [0, 1, 0]},
                             {"step": "rock", "what": "the hand lifts the rear on the front lug (r02: 10 deg; the free rock stops at about 12 deg on the bridge face)", "rotate_deg": 10.0, "pivot": model_mm(LUG[0], 0.0, LUG[1]), "axis": [0, 1, 0]},
                             {"step": "unhook", "what": "draw back so the lug leaves the bridge socket", "translate_mm": [-8.0, 0.0, 0.0]},
                             {"step": "lift", "what": "straight up between the bridge plates (Klali magazine.out = up)", "translate_mm": [0.0, 0.0, 130.0]}],
                         "rotate_note": "positive rotation about +y (right-handed, x forward) lifts the rear (the -x end)",
                         "klaliHold": "play this authored path (pop, rock 10, draw back 8, lift 130); a straight out: up lift from the seat drives the captive lug up through the bridge's sight tunnel (mech S4, topo T10). out: up stays true for the last and largest motion."},
            "action": {"origin": model_mm(*CARRIER), "origin_is": "bolt-carrier centre (the hidden bolt's centre on the bore axis)",
                       "rest": "forward (in battery)", "axis": [-1, 0, 0], "travel_mm": 64.0, "used": "every shot and charging",
                       "klaliHold": "set hold.travel = 64 explicitly ({slot: 0} would compute 72 on this mesh); the origin is the hidden carrier's centre, 145 mm behind the visible ears (harmless for a translation; Klali's default would be the box centre)",
                       "posture_limit": "the thumb-over-the-band-flank support grip (r10 thumb at Y 39, Z -2) stays inside the ears' path (about 8 mm; mech S2 named it, r02 D6 fixed only the under-band thumb, which clears by 12.6); K02 keeps reciprocating ears (r02 verify N-e, recorded)"},
            "trigger": {**kf.trigger_node(TRIGGER_F_MM, TRIGGER_F_LOCAL_PIVOT_Z),
                        "origin_mm": model_mm(TRIGGER_PIN[0], 0.0, TRIGGER_PIN[1]), "origin_is": "its pivot pin (KT-1 trigger_node); the hidden blade top is 4 mm above it", "face_travel_mm": round(math.hypot(*TRIG_PIVOT) * 2.0 * math.sin(math.radians(kf.TRIGGER_PULL_DEG / 2.0)), 2),
                        "pin": model_mm(TRIGGER_PIN[0], 0.0, TRIGGER_PIN[1]), "pin_diameter_mm": kf.TRIGGER_PIN_DIAMETER, "angle_deg": kf.TRIGGER_PULL_DEG,
                        "rotate_note": "positive rotation about +y moves the shoe back (toward -x)", "rest": "forward",
                        "profile": "v0.2 KT-1 (the r04/r05 shoe and blade on the family datums): flat face X 178 through F down to F - 5, toe ramp on 22 degrees to a 3.5 toe ledge, blunt R1.8 tip at F - 11, flat sole, rear edge on the 22-degree grip rake to the knee (R3.6), blade straight up; shoe 7.8 with 0.5 breaks below F + 1, blade 6.0 with 0.4 breaks above F + 3; pivot F + (-3, 16) as the family (3.41 mm face travel at F over the 12-degree pull); the pin seats in the lower's trigger-housing boss (concept X 171-193 up to Z -6), which rises into a pocket in the upper's underside, so the pin heads are hidden behind the upper's overhang"},
            "latch (recorded, not separate)": {"parts": "two round release buttons (KMR-1: 10.0 on a 14.0 land recessed 0.6) on the collar flanks, part of the body",
                                               "pivot_left": model_mm(363.0, 33.0, 32.0), "pivot_right": model_mm(363.0, -33.0, 32.0),
                                               "axis_left": [0, -1, 0], "axis_right": [0, 1, 0], "travel_mm": 2.0,
                                               "release": "both buttons pinched together (mech S3); no counterbore"},
        },
        "sockets": {
            "muzzle": {"point": model_mm(0.0, 0.0, 0.0), "dir": [1, 0, 0]},
            "eject": {"point": model_mm((CHUTE[0] + CHUTE[1]) / 2, 0.0, Z_BOT), "dir": [0, 0, -1], "note": "chute exit centre taken from the port (X 334-370, v0.2); cases fall straight down. Klali eject {below: magazine} would give the port's rear edge, so tag the port"},
            "feed_note": {"note": "the round strips forward with the magazine seated: the rim detents hold it for 0.25-1.75 mm of push, the bullet tip meets the band port's front wall (X 311.8) at 4.25 mm and the case top would reach the floor exit's front edge (X 314) at 13.0 mm. The path into the chamber is internal and not modelled; a future internal model needs a feed ramp from the port's front wall down to the chamber (about 12 mm over 16 mm). Klali plays no stripping animation."},
            "grip": {"point": [round(v * 1000.0, 3) for v in hand["position"]], "dir": hand["direction"],
                     "g0": [round(v, 3) for v in G0_MM], "grip_forward_mm": round(GRIP_FORWARD, 3),
                     "reach_f_to_w0_mm": round(math.dist(TRIGGER_F_MM, kf.web_point(G0_MM)), 2), "backstrap_at_f_mm": round(backstrap_at_f(G0_MM), 2),
                     "note": "KG-22 hand socket (kf.hand_socket): n 23.5, s 41 from G0, down the 22-degree grip axis"},
            "support": {"point": model_mm((Fx(-60.0) + Hx(-60.0)) / 2, 15.0, -60.0), "dir": [round(-math.sin(22 * D2R), 6), 0.0, round(-math.cos(22 * D2R), 6)], "note": "front loop: on the support bar's left face (y +15), down the 22-degree bar (mech N7)"},
            "trigger": {"point": model_mm(POCKET[0], 0.0, POCKET[1]), "dir": [-1, 0, 0], "note": "finger pocket (contact F); pull is toward -x"},
            "magazine": {"point": model_mm(*MAG_SEAT), "dir": [0, 0, 1]},
            "butt": {"point": model_mm(510.0, 0.0, -28.0), "dir": [-1, 0, 0]},
            "sight": {"window_centre": model_mm(77.0, 0.0, SIGHT_Z), "eye": model_mm(EYE[0], 0.0, EYE[1]), "eye_line_dir": [1, 0, 0],
                      "note": "reflex window 30 x 20 (Y +-15, Z 67-87 concept); the sight axis is z 91 (concept Z 77); the cheek-weld eye is 2 mm above it (usability data, mech N7/N8); the eye line is parallel to the bore. Klali has no aim-down-sights for the Hailstorm: the hip view is the game view"},
        },
    }


# ======================================================================= assembly and export

def finish_moving(obj, origin_mm):
    o = W(*origin_mm)
    obj.data.transform(Matrix.Translation(-o))
    obj.location = o


def main(out, variant="standard"):
    global VARIANT
    VARIANT = variant
    stem = kf.output_stem("k57", variant)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    out.mkdir(parents=True, exist_ok=True)
    palette = [material(*finish) for finish in FINISHES]
    cols = {key: collection(name) for key, name in (
        ("body", "01 Body (static)"), ("moving", "02 Moving parts (Klali nodes)"))}
    design, slab, lower, lower_top = build_lower(cols["body"], palette)
    build_heel_cap(cols["body"], palette)
    build_pad(cols["body"], palette)
    upper, band_hole, _, _ = build_upper(cols["body"], palette, lower_top)
    collar, buttons = build_collar(cols["body"], palette)
    bridge, heads = build_bridge(cols["body"], palette)
    build_device(cols["body"], palette, band_hole)
    build_hardware(cols["body"], palette, design, heads, buttons)
    mag = build_magazine(cols["moving"], palette)
    action = build_action(cols["moving"], palette)
    trig = build_trigger(cols["moving"], palette)
    passes = {}
    for obj in sorted((o for o in bpy.context.scene.objects if o.type == "MESH"), key=lambda o: o.name):
        if obj.name == "trigger":        # r05: its small flats (bottom, rear, top, toe ramp) and the 22-degree width taper
            passes[obj.name] = normal_pass(obj, flat_min_area=3.0, extra_datums=TRIGGER_TAPER_DATUMS)
        else:
            passes[obj.name] = normal_pass(obj)
    merge_objects([("body", ["body · lower", "body · heel cap", "butt pad", "upper housing", "collar", "bridge", "glass",
                             "muzzle device and barrel", "hardware"])])
    finish_moving(bpy.data.objects["magazine"], model_mm(*MAG_SEAT))
    finish_moving(bpy.data.objects["action"], model_mm(*CARRIER))
    finish_moving(bpy.data.objects["trigger"], model_mm(TRIGGER_PIN[0], 0.0, TRIGGER_PIN[1]))
    meshes = sorted((obj for obj in bpy.context.scene.objects if obj.type == "MESH"), key=lambda o: o.name)
    h1 = {}
    for obj in meshes:
        why = {}
        saved = outline_flat_faces(obj, why)
        h1[obj.name] = {"saved": saved, "regions": dict(sorted(why.items()))}
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        tri = obj.modifiers.new("Stable tangent export triangles", "TRIANGULATE")
        tri.min_vertices = 4
        tri.quad_method = "BEAUTY"
        tri.ngon_method = "BEAUTY"
        tri.keep_custom_normals = True
        obj.select_set(True)
    prepare_display(bpy.context.scene)
    if kf.writes_blend(variant):
        bpy.ops.wm.save_as_mainfile(filepath=str(out / f"{stem}.blend"))
    destination = out / f"{stem}.glb"
    bpy.ops.export_scene.gltf(filepath=str(destination), export_format="GLB", use_selection=True,
                              export_apply=True, export_yup=True, export_tangents=True,
                              export_animations=False, export_skins=False, export_cameras=False,
                              export_lights=False)
    dropped = postprocess_glb(destination)
    per_obj, per_slot = mesh_stats(meshes)
    stats = {"objects": len(meshes), "triangles": sum(per_obj.values()), "trianglesPerObject": per_obj,
             "trianglesPerSlot": {name: per_slot.get(name, 0) for name, *_ in FINISHES if name in per_slot},
             "h1OutlineOnly": h1, "droppedCollapsedTriangles": dropped, "normalPass": passes, "glyphGapsMinMm": glyph_gaps()}
    (out / f"{stem}-build-stats.json").write_text(json.dumps(stats, indent=2))
    (out / f"{stem}-nodes.json").write_text(json.dumps(nodes_record(), indent=2))
    print(f"K-57 build ({variant}): {len(meshes)} mesh objects, {stats['triangles']} triangles -> {destination}")


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    main(Path(kf.out_dir_from_argv()).resolve(), kf.variant_from_argv())
