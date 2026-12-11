"""Build the original K-09 exterior display prop in Blender 4.5.

blender --background --factory-startup --threads 1 --python build-k09.py -- <output-dir> [--variant y2k] [--blockout]

r11: run with --threads 1. With several threads Blender's MikkTSpace tangents vary in the last bit between runs,
and the glTF exporter's 4-decimal rounding of tangents can turn that into a different GLB (seen on one frame vertex).

The governing source is the orthographic left-side concept side-v08.svg. Its
paths are copied below in concept viewBox units (prop-local, before the
drawing's translate(35 -5)). One concept unit is 0.272 mm. Blender authoring
uses meters, Z up, muzzle toward +X and the pistol's left flank on +Y; the
origin is the trigger face (x) at the upper/frame parting line (z) on the
centre plane (y). --blockout writes the r01 proportion study without detail.

Revision r04: frame shading normals from the width field's gradient on a
graded lattice, fold-free flank, grip and backstrap charts (unfolded across
rounded breaks), a heel-cap slot, engraved upper graphic and panel lines,
monoline serial lettering, and real-gun widths: a 16.2 mm guard with a flat
front face and rounded edges stepping in from the 22 mm dust cover, a 21.2 mm
rail with 5.2 x 2.7 mm cross-slots, a 30 mm grip with a 32 mm flare, a 7.8 mm
trigger and proud controls.

Revision r05: the 22 mm band meets the 24 mm body along the concept's curved band line as
a soft ledge (no dust-cover step at the guard), the rail widens into the body behind the
rail, the side groove ends round inside the band, the upper graphic is a flush inlay in its
own slot, the heel plate keeps a constant width at its seam, and guard rounds carry the
flank chart over their walls. By user decision ("match real guns") the trigger guard
follows real pistols: a 23.5 x 40.5 mm opening with 5.2 mm and 5.5-6.6 mm bars, the trigger
scaled into it at the same relative position. Elsewhere the left side is the concept's.

Revision r06 (polish): the beavertail underside is the r04 broad chamfer again, with its inner
edge split for shading; the trigger sits like a G19's (face at about 0.54 of the opening, tip
1.0 mm above the bar); the swell corner of the grip zone has a 45-unit fillet so its ramp has no
crease; guard-round walls carry the flank chart over wherever the outline is not tightly concave.

Revision r07 (clean industrial design, datum plan K09-P1..P9 of the mechanism audit): the right
ejection port opens from z +10.8 up through the top-right chamfer (P1); the magazine releases are
parallel-sided 13.6 x 6.0 mm pills on the 22.4-degree grip-panel axis with a flat +/-Y push face, seated
on flat 15 mm spot faces (P3; P2 is a declared side-latch catch, no geometry); trigger pin heads on the
front pin row (P4); slide-lock notches in the slide's lower edges (P5); the rear cover plate and
indicator lens are centred on the striker axis (P6); the frame seam, heel-cap top and grip-panel bottom
edge are parallel to the concept's 13.92-degree heel bottom, so the plate has a constant thickness (P7);
the slide-stop pads step at one line and flare as one 15-degree ramp face (P8); the serration walls are
parallel at 21.2 degrees (P9).

Revision r08 (follow-up to r07): the magazine-release spot face is 13.5 mm across with a steep 0.08 mm
wall, leaving at least 0.5 mm of flank before the guard opening's 1 mm edge chamfer; the trigger pin heads
are identical to the other frame pin heads (3 mm, 0.25 mm proud, same edge chamfer).

Revision r09: the magazine-release button is 13.3 mm long.

Revision r10 (targeted repair, reviews/r10-coordinator-brief.md): H1 the heel cap is rebuilt as a
structured slab whose ends are swept rounds (eight 11.25-degree rows, quads split along their outward
diagonal, analytic normals, flat faces triangulated from their outlines), with a flat front-lip land behind
a 0.3 mm edge round and a crisp rear-lip land, both datum-parallel; H2 the release is a 12.0 x 6.0 mm pill
on an obround 13.5 x 7.5 mm land; H3 edges whose exported triangles fold over 30 degrees are split (the
serrations' lower ends); H4 exactly planar faces with flat shading normals are re-triangulated from their
outlines, and the port window walls carry U along their runs.

Revision r11 (reviews/r11-coordinator-brief.md): C1 grip scale. The backstrap runs, the web, the beavertail, the
rear wrap strips, the backstrap grooves, the grip panel's rear edge and the heel cap's rear move 11 mm rearward
square to the grip axis: every straight backstrap line is offset 11 mm along its own normal and re-intersected,
lines that cross the change (the grip-panel top edge, the 13.92-degree base datum) keep their angle and grow
along themselves, the beavertail tang moves straight back under the slide (its top 0.6 mm below the slide), and
a new web curve joins the moved tang to the offset backstrap. C1b (user-approved during r11): the slide is 9 mm
shorter at the muzzle end; the muzzle face, its recess, the crown and guide-rod face, the front sight, the front
serrations and the upper markings move back with it, and the frame's dust cover and rail end move back by the
same 9 mm (two whole rail slots at the 10 mm pitch). Moving parts: the build writes Klali nodes body, action,
magazine and trigger (empties at their pivots, meshes with their origins there), a G19-class 15-round magazine
inside a magazine well through the frame, and a barrel and guide rod that stay with the body.

Revision r12 (reviews/r12-coordinator-brief.md; shading, UVs and data, no placement change): T1 flat-flank corners
on the dust cover take their face normal where the field normal tilts them (the 15-degree wedge behind the shortened
side groove); T2 the barrel's and guide rod's lathe charts are turned so U runs along X (0.25 m per tile, seam on
the underside); T5 the magazine's flat tube walls take their face normal along the corner rounds' tangent lines,
so the H4 pass triangulates them from their outlines; M11-2 the trigger safety blade's front face runs straight up
inside the frame to just under the shoe top.

Revision r13 (reviews/r13-coordinator-brief.md, sections 1-5): 1 by user decision the tang tip stands 5.0 mm behind
the slide's rear face (r11-r12: 11 mm), its top still 0.6 mm under the slide, the web curve and the backstrap as
before; 2 the FPS-side rear: a cover plate in a 0.4 mm seam with two socket screws on the striker axis and an
engraved K-09 under the lens, top chamfers growing to a real slide's 2.7 x 3.0 mm at the rear end, three anti-glare
V grooves across the top rear, a rear sight with four V grooves on its rear face, a 4.2 x 3.16 mm square notch,
set screws and a dovetail base, and a level 0.25 mm-chamfered tang top with the grip texture on it; 3 the magazine
in detail (spine channel with witness holes and counts, front flutes, catch notches, a 0.3 mm taper, steel liner
with curled feed lips, the top two rounds with rim, extractor groove and primer, a follower with nose and leg) and
the well it leaves (a funnel at the mouth, the catch's end in a window, a dark shaft); 4 the magazine's own
34.6 x 24.0 x 2.8 mm baseplate in a pocket of the frame's molded heel band (0.42 mm gap, flush bottom on the
13.92-degree datum); 5 the trigger's proper shoe (face 1.2 mm forward, fading out at the toe; the safety blade flush
in a slot).

Revision r14 (reviews/r14-coordinator-brief.md, F1-F10b): F1/F9 the empty well reads as a molded well: polymer-band walls
from the mouth up to z -1.5 (recess shadow only under the slide), two 1.0 x 0.3 mm reliefs on its front and rear walls,
the catch's end a static metal "Magazine catch" flush in each side window (0.35 mm to the magazine; the releases no longer
carry it), and the shaft ends on the slide's lit underside with a feed way and a 45-degree ramp; F2 the steel lips turn in
over the top round (edge |y| 6.9, top land z 11.88, under-lip following the round), keeping r13's section at the feed
opening; at the rear the lip ends (its squared end slides down the under-lip round until its top is r13's z 10.4 over
the extractor groove) and the rear corners take that lowest section; 0.44 mm under the ejection port's sill corner
over the whole stroke; the witness counts' strokes 0.42 wide at their flats and their walls split at the channel floor
(no wall under 0.4 mm, no sliver), and the magazine body splits every exported triangle fold over 29 degrees; F3 the rear-sight
notch floor on a land's top edge (z 30.35, 2.56 deep); F4 the cover plate's seam 0.4 mm further out, a flat 0.4 mm land on
its rim; F5/F8 the trigger face's forward shift fades out over 4.0 mm into the toe (no notch), the blade slot ends in a
45-degree run-out above the toe, the rear run is vertical and the bottom horizontal (box, pivot and toe kept); F6 the tang
top's flat keeps a +Z normal (split from its edge round); F7 the magazine's centre-plane section is symmetric about the
recorded axis (a front centre flute matches the spine channel; holes and counts beside the centre plane), so Klali derives
the recorded axis and seat; F10b the witness holes end on brass 0.42 mm clear of the liner's inner face.

Revision r15 (reviews/r15-coordinator-brief.md, F1, F2 and N1-N2): F1 the P1 rocker release: each release pill and its
metal catch tooth are one rigid mesh that rocks 14 degrees about a hidden pin parallel to the magazine axis through
(-15.003, +/-11.0, -29.19) mm (ahead of the well's front wall); at rest the tooth stands in the magazine's catch notch (face
|y| 10.314, 0.35 off the notch floor) with a square holding face on top and a 45-degree lead-in ramp below, and at 14 degrees
it withdraws to |y| >= 11.40. The tooth is cut to what fits under the pill (2.99 x 4.44, its slot 0.45 clear at every
angle and hidden under the pill at rest). The frame's catch window becomes a through-slot in the 0.65 wall, a hidden pocket
under the press pad (floor 0.35 to 1.30 below the land) lets the pad sink, the pill's underside rises to |y| 12.05 and the
pad's base is relieved 0.50 up to |y| 13.05 so its wall clears the pocket edge. The static "Magazine catch" mesh is gone.
F2 the rear lip ends: the cap (top land 0.45 and edge face 0.454, square to each other) slides down the under-lip round as a
rigid pair, turned just enough to keep its outer corner on the 45-degree flank (tangent to the 0.41 circle round the port
sill), down to the rear section (top z 10.4); every section stays >= 0.45 thick. F3 (single feed) was tried and deferred:
centring the top round moves Klali's derived axis (see the r15 ledger). N2 the count "12": the "1" flag closes on its stem.

Revision r16 (v0.2, the Klali family standard in ../README.md and ../klali_family.py): KG-22 grip with the K-09 exception
(22-degree straps from G0 at the 70 mm reach, the 47 x 30 R8 / R6 section, length 58, the panel top at s -4, the well
flare to 32 at the cap split, a separate heel cap square to the axis at s 52-58 with a finger lip, six 7 mm grooves,
the family emblem); the magazine, its well, notches, catch window and tooth turned to 22 degrees about the Klali seat
and moved 3.8 mm back for a 4 mm front wall; KC-1 controls (the KT-1 trigger on its pivot pin, keeping the safety
blade; the 23 x 46 guard whose rear wall is the front strap; a round KMR-1 release button on a recessed land and boss,
2.4 mm aft; 3.6 mm pin heads; the 12 x 2.2 pill lens). `--variant y2k` writes k09-y2k.glb (no .blend): the upper's
rounds (R3.0 top, R1.5 bottom, R2.0 ends), upright pill serrations, a pill cutout, pill-ended anti-glare grooves and
split slots, a full-pill rail groove and R2.5 frame molded edges; the white is the Y2K item's material/2.
"""

import json
import math
import re
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.geometry import delaunay_2d_cdt

sys.dont_write_bytecode = True                       # no __pycache__ in the catalog library
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import klali_family as kf                            # noqa: E402  (the Klali family standard: KG-22 grip, Y2K variant)

VARIANT = kf.variant_from_argv()                     # 'standard' or 'y2k' (-- <outdir> [--variant y2k])
Y2K = VARIANT == "y2k"


S = 0.272              # millimetres per concept unit
U0, V0 = 535.0, 267.0  # concept point placed at the world origin
MM = 0.001
UV_TILE_MM = 250.0     # 0.25 m per UV tile, matching Chatter
BLOCKOUT = "--blockout" in sys.argv

# GLB material slot order. Blender colours are only for modeling review.
FINISHES = (
    ("polymer-frame", (0.105, 0.106, 0.108), 0.00, 0.72),
    ("grip-panel", (0.052, 0.053, 0.055), 0.00, 0.80),
    ("upper-housing", (0.290, 0.292, 0.296), 0.10, 0.58),
    ("controls", (0.040, 0.041, 0.044), 0.00, 0.62),
    ("metal-bore", (0.300, 0.305, 0.315), 0.85, 0.38),
    ("markings-upper", (0.520, 0.522, 0.526), 0.00, 0.62),
    ("indicator", (0.120, 0.290, 0.275), 0.00, 0.50),
    ("recess-shadow", (0.012, 0.012, 0.013), 0.00, 0.85),
    ("polymer-band", (0.068, 0.069, 0.071), 0.00, 0.74),
    ("markings-polymer", (0.090, 0.091, 0.094), 0.00, 0.70),
    ("heel-cap", (0.135, 0.136, 0.139), 0.00, 0.70),
    ("graphic-upper", (0.345, 0.347, 0.352), 0.05, 0.56),
    ("cartridge-case", (0.560, 0.420, 0.180), 0.90, 0.35),     # r11: brass cases of the magazine's rounds
    ("cartridge-bullet", (0.520, 0.300, 0.200), 0.85, 0.40),   # r11: copper-jacketed bullets
)
(POLY, GRIP, UPPER, CTRL, METAL, MARK_UPPER, LED, SHADOW, BAND, MARK_POLY, HEEL, GRAPHIC,
 BRASS, BULLET) = range(len(FINISHES))
X_AXIS = Vector((1.0, 0.0, 0.0))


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


# ---------------------------------------------------------------- mesh assembly

class Mesh:
    """Collects faces with welded vertices so separately built panels share edges.

    Faces may carry explicit UVs in millimetres (per corner); the rest get a
    planar projection with U along the part's long axis. Every face is smooth
    shaded and edges sharper than 30 degrees are split, so curved walls shade
    continuously while true corners stay crisp.
    """

    def __init__(self, name, axis=None):
        self.name = name
        self.bm = bmesh.new()
        self.cache = {}
        self.uvs = {}
        self.axis = axis or (lambda c: X_AXIS)
        self.sharp_test = None        # optional edge -> bool: forced normal splits
        self.normals = {}             # optional explicit corner normals: face -> {vert: normal} (r10)
        self.tags = {}                # optional face -> int tag (r12), listed by polygon index in face_tags
        self.face_tags = []

    def vert(self, co):
        key = (round(co[0] * 2e7), round(co[1] * 2e7), round(co[2] * 2e7))
        found = self.cache.get(key)
        if found is None:
            found = self.bm.verts.new(co)
            self.cache[key] = found
        return found

    def face(self, cos, mat=0, uvs=None, normals=None):
        verts, corner_uvs, corner_normals = [], [], []
        for index, co in enumerate(cos):
            vert = self.vert(co)
            if not verts or verts[-1] is not vert:
                verts.append(vert)
                corner_uvs.append(uvs[index] if uvs else None)
                corner_normals.append(normals[index] if normals else None)
        if len(verts) > 2 and verts[0] is verts[-1]:
            verts.pop()
            corner_uvs.pop()
            corner_normals.pop()
        if len(verts) < 3 or len(set(verts)) != len(verts):
            return None
        try:
            face = self.bm.faces.new(verts)
        except ValueError:
            return None
        face.material_index = mat
        if uvs:
            self.uvs[face] = {v: Vector(uv) for v, uv in zip(verts, corner_uvs)}
        if normals:
            self.normals[face] = {v: Vector(n).normalized() for v, n in zip(verts, corner_normals)}
        return face

    def finish(self, collection, materials, closed=True, sharp_angle=30.0):
        bm = self.bm
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if closed:
            bad = [e for e in bm.edges if not e.is_manifold]
            if bad:
                where = [tuple((round(U0 - v.co.x / (S * MM), 2), round(V0 - v.co.z / (S * MM), 2),
                                round(v.co.y / MM, 3)) for v in e.verts) + (len(e.link_faces),) for e in bad[:12]]
                raise ValueError(f"{self.name}: {len(bad)} non-manifold edges (concept u, v, y mm; faces): {where}")
        limit = math.cos(math.radians(sharp_angle))
        for face in bm.faces:
            face.smooth = True
        for edge in bm.edges:
            faces = edge.link_faces
            edge.smooth = len(faces) == 2 and faces[0].normal.dot(faces[1].normal) > limit
            if edge.smooth and self.sharp_test is not None and self.sharp_test(edge):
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
        corner_normals = None
        if self.normals:
            bm.faces.index_update()
            corner_normals = [self.normals[face][loop.vert] for face in bm.faces for loop in face.loops]
        if self.tags:
            self.face_tags = [self.tags.get(face, 0) for face in bm.faces]
        data = bpy.data.meshes.new(self.name)
        bm.to_mesh(data)
        bm.free()
        if corner_normals is not None:
            data.normals_split_custom_set(corner_normals)
        for index in used:
            data.materials.append(materials[index])
        obj = bpy.data.objects.new(self.name, data)
        collection.objects.link(obj)
        return obj


# ------------------------------------------------------------ 2D path utilities

def parse_path(text, spacing=6.0, max_straight=14.0):
    """Sample an absolute M/L/H/V/Q/Z SVG path (implicit repeats allowed).

    Z closes back to the subpath start as a straight, subdivided segment.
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
    pts = []
    for cu, cv, start in ((u1 - r, v0 + r, -90), (u1 - r, v1 - r, 0), (u0 + r, v1 - r, 90), (u0 + r, v0 + r, 180)):
        for k in range(corner + 1):
            a = math.radians(start + 90 * k / corner)
            pts.append(Vector((cu + r * math.cos(a), cv + r * math.sin(a))))
    return pts


def circle(cu, cv, r, count):
    return [Vector((cu + r * math.cos(k * math.tau / count), cv + r * math.sin(k * math.tau / count)))
            for k in range(count)]


def arc_lengths(loop, scale=1.0, closed=True):
    """Cumulative edge lengths; closed loops get the full perimeter as a last entry."""
    acc = [0.0]
    pairs = zip(loop, loop[1:] + loop[:1]) if closed else zip(loop, loop[1:])
    for a, b in pairs:
        acc.append(acc[-1] + (b - a).length * scale)
    return acc


def cdt(outer, holes=(), constraints=(), steiner=(), fixed=False):
    """Constrained triangulation of a planar region. Returns points and triangles (r17: and with fixed, the set of
    constrained edges as sorted index pairs)."""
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
    points, out_edges, tris, _, edge_origins, origins = delaunay_2d_cdt(positions, edges, faces, 1, 1e-4, True)
    hole_ids = set(range(1, 1 + len(holes)))
    kept = [tuple(t) for t, src in zip(tris, origins) if 0 in src and not (hole_ids & set(src))]
    used = sorted({i for t in kept for i in t})
    remap = {i: n for n, i in enumerate(used)}
    result = [Vector(points[i]) for i in used], [tuple(remap[i] for i in t) for t in kept]
    if not fixed:
        return result
    held = {tuple(sorted((remap[a], remap[b]))) for (a, b), src in zip(out_edges, edge_origins)
            if src and a in remap and b in remap}
    return result + (held,)


FLIP_FOLD_DEG = 6.0   # r17: flank edges folding more than this are flipped when the flip lowers the local fold


def unfold_flips(points, tris, heights, held, scale):
    """r17: flips free (unconstrained) diagonals of a planar triangulation lifted to 3D by heights so the surface
    folds as little as possible: where a CDT sliver skips a broken row its diagonal cuts across the curvature and
    leaves a folded facet (a dark tick in shading). An edge folding more than FLIP_FOLD_DEG is flipped when its quad
    is strictly convex and the largest fold over the quad's five edges drops. Constrained edges (rows, creases,
    insets, pockets) never move, so every crease stays where it was drawn. Deterministic: edges are visited in
    sorted order."""
    tris = [list(t) for t in tris]
    lift = [Vector((p.x * scale, p.y * scale, h)) for p, h in zip(points, heights)]

    def normal(t):
        a, b, c = (lift[i] for i in t)
        n = (b - a).cross(c - a)
        return n.normalized() if n.length > 1e-12 else None

    def area2(a, b, c):
        return (points[b] - points[a]).cross(points[c] - points[a])

    def fold(n0, n1):
        if n0 is None or n1 is None:
            return 180.0
        return math.degrees(n0.angle(n1, 0.0))

    for _ in range(8):
        owners = {}
        for k, t in enumerate(tris):
            for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                owners.setdefault(tuple(sorted((a, b))), []).append(k)
        normals = [normal(t) for t in tris]
        flipped = False
        touched = set()
        for edge in sorted(owners):
            ks = owners[edge]
            if len(ks) != 2 or edge in held or ks[0] in touched or ks[1] in touched:
                continue
            k0, k1 = ks
            here = fold(normals[k0], normals[k1])
            if here <= FLIP_FOLD_DEG:
                continue
            a, b = edge
            c = next(i for i in tris[k0] if i not in edge)
            d = next(i for i in tris[k1] if i not in edge)
            sign = 1.0 if area2(*tris[k0]) > 0 else -1.0
            t0, t1 = [c, d, b], [d, c, a]
            if area2(*t0) * sign <= 0:
                t0, t1 = [d, c, b], [c, d, a]
            if min(area2(*t0) * sign, area2(*t1) * sign) <= 1e-6 * (points[a] - points[b]).length_squared:
                continue                                  # quad not strictly convex
            sides = [tuple(sorted(e)) for e in ((a, c), (c, b), (b, d), (d, a))]

            def outer(e, mine):
                others = [k for k in owners[e] if k not in (k0, k1)]
                return normals[others[0]] if others else mine

            before = max([here] + [fold(normals[k0 if c in e else k1], outer(e, None)) for e in sides
                                   if len(owners[e]) == 2])
            n0, n1 = normal(t0), normal(t1)
            after_parts = [fold(n0, n1)]
            for e in sides:
                if len(owners[e]) != 2:
                    continue
                mine = n0 if set(e) <= set(t0) else n1
                after_parts.append(fold(mine, outer(e, None)))
            if max(after_parts) < before - 0.5:
                tris[k0], tris[k1] = t0, t1
                normals[k0], normals[k1] = n0, n1
                touched.update((k0, k1))
                flipped = True
        if not flipped:
            break
    return [tuple(t) for t in tris]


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
        start = next(iter(nxt))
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


# ------------------------------------------------------- molded slab construction

ROUND_ROWS = (0.15, 0.5)       # extra sample rows (fractions of the extent) under rounded edges: ~30-degree facets


def edge_profile(t, shape):
    """Width-loss fraction at t = distance / extent: linear chamfer blended with a quarter round."""
    t = max(0.0, min(1.0, t))
    return (1.0 - shape) * (1.0 - t) + shape * (1.0 - math.sqrt(max(0.0, 1.0 - (1.0 - t) ** 2)))


_ARC_TABLES = {}


def profile_extra(t, run_mm, rise_mm, shape=None):
    """Metric correction for a planar chart over a 1D ramp: 3D arc length minus planar length
    between parameter t and the ramp's flat end (t = 1), in millimetres. shape: an edge-break
    round weight, or None for the guard-root quarter round."""
    key = (round(run_mm, 3), round(rise_mm, 3), None if shape is None else round(shape, 2))
    table = _ARC_TABLES.get(key)
    if table is None:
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


def round_rows(loop, params, hole=False, fractions=ROUND_ROWS):
    """Open constraint rows sampling the rounded parts of an edge break."""
    sign = -1.0 if hole else 1.0
    rows = []
    for fraction in fractions:
        pts = offset(loop, [sign * fraction * prm[0] for prm in params])
        run = []
        for q, prm in zip(pts + pts[:1], params + params[:1]):
            if len(prm) > 2 and prm[2] > 0.3:
                run.append(q)
            else:
                if len(run) > 1:
                    rows.append((run, False))
                run = []
        if len(run) > 1:
            rows.append((run, False))
    return rows


class EdgeTreatment:
    """Per-vertex edge break along outline loops: (side extent in units, width loss in mm[,
    round weight]). Weight 0 is a straight chamfer, 1 a quarter round tangent to the wall."""

    CELL = 8.0

    def __init__(self, loops, params):
        self.segs = []
        for index, (loop, prm) in enumerate(zip(loops, params)):
            count = len(loop)
            # Unit normal pointing away from the material (loops[0] is the outer outline).
            flip = (signed_area(loop) > 0) == (index == 0)
            for i, a in enumerate(loop):
                d = loop[(i + 1) % count] - a
                if d.length_squared > 1e-12:
                    left = Vector((-d.y, d.x)).normalized()
                    pa, pb = prm[i], prm[(i + 1) % count]
                    m = max(pa[0], pb[0])
                    box = (min(a.x, a.x + d.x) - m, max(a.x, a.x + d.x) + m,
                           min(a.y, a.y + d.y) - m, max(a.y, a.y + d.y) + m)
                    self.segs.append((a, d, 1.0 / d.length_squared, pa, pb, -left if flip else left, box))
        self.reach = max(max(pr[0] for pr in prm) for prm in params) + 1.0
        self._near_cache = {}
        self.cells = {}
        for seg in self.segs:
            a, d = seg[0], seg[1]
            lo = (min(a.x, a.x + d.x), min(a.y, a.y + d.y))
            hi = (max(a.x, a.x + d.x), max(a.y, a.y + d.y))
            for i in range(int(lo[0] // self.CELL), int(hi[0] // self.CELL) + 1):
                for j in range(int(lo[1] // self.CELL), int(hi[1] // self.CELL) + 1):
                    self.cells.setdefault((i, j), []).append(seg)

    def _near(self, p):
        """Segments registered within reach of p's cell, each listed once."""
        key = (int(p.x // self.CELL), int(p.y // self.CELL))
        found = self._near_cache.get(key)
        if found is None:
            n = int(self.reach // self.CELL) + 1
            seen, found = set(), []
            for i in range(key[0] - n, key[0] + n + 1):
                for j in range(key[1] - n, key[1] + n + 1):
                    for seg in self.cells.get((i, j), ()):
                        if id(seg) not in seen:
                            seen.add(id(seg))
                            found.append(seg)
            self._near_cache[key] = found
        return found

    def _nearest(self, p, reach):
        best = (1e18, None, None, 0.0)
        for a, d, inv, pa, pb, _, _ in self._near(p) or self.segs:
            t = max(0.0, min(1.0, (p - a).dot(d) * inv))
            q = (p - a - d * t).length_squared
            if q < best[0]:
                best = (q, pa, pb, t)
        return best

    def param(self, p):
        _, pa, pb, t = self._nearest(p, self.reach)
        return tuple(a + (b - a) * t for a, b in zip(pa, pb))

    def round_offset(self, p, centre, sigma=2.0):
        """(extra mm, outward unit direction) unfolding a rounded break's planar chart, or None.
        Contributions of nearby segments are blended by distance so the direction turns
        smoothly across the bisector of a concave corner (no chart fold there)."""
        cands = []
        for a, d, inv, pa, pb, away, _ in self._near(p):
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
            cs, cy, shape = (x + (y - x) * t for x, y in zip(pa[:3], pb[:3]))
            if dist >= cs or shape <= 0:
                continue
            out = (foot - p).normalized() if dist > 0.05 * cs else away
            total += out * (w * ease(shape / 0.3) * profile_extra(dist / cs, cs * S, cy, shape))
        if weight_sum <= 0 or total.length < 1e-9:
            return None
        total /= weight_sum
        return total.length, total.normalized()

    def reduction(self, p):
        """Largest break of any nearby edge (a union of breaks, so two loops facing each other
        across a thin bar never cut each other's profile off at the bar's middle)."""
        best = 0.0
        x, y = p.x, p.y
        for a, d, inv, pa, pb, _, box in self._near(p):
            if x < box[0] or x > box[1] or y < box[2] or y > box[3]:
                continue
            t = max(0.0, min(1.0, (p - a).dot(d) * inv))
            cs = pa[0] + (pb[0] - pa[0]) * t
            dist = (p - a - d * t).length
            if dist < cs:
                cy = pa[1] + (pb[1] - pa[1]) * t
                shape = (pa[2] + (pb[2] - pa[2]) * t) if len(pa) > 2 else 0.0
                best = max(best, cy * edge_profile(dist / cs, shape))
        return best


def smooth_params(params, passes=2):
    """Blend per-vertex edge parameters so treatments change gradually."""
    for _ in range(passes):
        n = len(params)
        params = [tuple((params[i - 1][k] + 2 * params[i][k] + params[(i + 1) % n][k]) / 4
                        for k in range(len(params[i]))) for i in range(n)]
    return params


def axis_flank_uv(axis):
    """Planar side projection (Chatter-style snapped ±Y) with U along a world axis in XZ."""
    a = Vector((axis.x, axis.z)).normalized()

    def uv(p, side, centre=None):
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        return (a.x * x + a.y * z, side * (a.y * x - a.x * z))
    return uv


def world_dir(d2):
    """World (x, z) direction of a concept-space vector."""
    return Vector((-d2.x, -d2.y))


def set_field_normals(obj, flank_faces, width, step=0.2, push=0.35, keep=None, fold_region=None, flat_region=None):
    """Shading normals of the molded flanks from the design field's gradient.

    Each smooth fan of corners around a flank vertex (fans are separated by sharp
    edges) gets normalize((w_u / S, side, w_v / S)), evaluated at the vertex or,
    beside a crease, a short way into the fan so the stencil stays on its side.
    Corners of vertices that touch the perimeter wall keep Blender's normals, as do
    vertices for which keep(co) is true (walls narrower than the stencil).
    r11: where fold_region(co) is true, a vertex on a split edge whose faces fold more than 30 degrees also keeps
    Blender's per-fan normals, so the field's smooth gradient is never shared across that fold.
    r12: flat_region passes to flat_flank_normals (T1).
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
    folded = set()
    if fold_region is not None:
        edge_faces = {}
        for poly in data.polygons:
            for key in poly.edge_keys:
                edge_faces.setdefault(key, []).append(poly.index)
        limit = math.cos(math.radians(30.0))
        for key, faces in edge_faces.items():
            if len(faces) == 2 and sharp[edge_index[key]] and \
                    data.polygons[faces[0]].normal.dot(data.polygons[faces[1]].normal) < limit:
                for vi in key:
                    if fold_region(data.vertices[vi].co):
                        folded.add(vi)

    def to2d(co):
        return Vector((U0 - co.x / (S * MM), V0 - co.z / (S * MM)))

    centres = [to2d(poly.center) for poly in data.polygons]
    dx, dz = Vector((step, 0)), Vector((0, step))

    def gradient_normal(q, side):
        wu = (width(q + dx) - width(q - dx)) / (2 * step)
        wv = (width(q + dz) - width(q - dz)) / (2 * step)
        return Vector((wu / S, side, wv / S)).normalized()

    for v, corners in around.items():
        if any(c[0] >= flank_faces for c in corners):
            continue
        co = data.vertices[v].co
        if keep is not None and keep(co):
            continue
        if v in folded:
            continue
        side = 1 if co.y > 0 else -1
        pv = to2d(co)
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
            q = pv
            if len(groups) > 1:
                d = sum((centres[c[0]] for c in members), Vector((0, 0))) / len(members) - pv
                if d.length > 1e-6:
                    q = pv + d.normalized() * push
            n = tuple(gradient_normal(q, side))
            for c in members:
                normals[c[1]] = n
    if flat_region is not None:
        flat_flank_normals(obj, normals, edge_index, flat_region)
    data.normals_split_custom_set(normals)


FLAT_FIX_DEG = 5.0      # r12 (T1): flat flank corners leaning further than this take the face normal
FLAT_FIX_AREA = 0.5e-6  # ... on flank faces of at least 0.5 mm2 (tiny exactly-flat facets inside curved rounds keep theirs)
H4_KEEP_OUT = {}        # r12: object name -> faces the H4 pass leaves as they are (T1's faces, as r11 left them)


def flat_flank_normals(obj, normals, edge_index, region):
    """r12 (T1), inside set_field_normals before the normals are stored: where region(co) is true, a corner of an
    exactly flat flank face (face normal within 0.06 degrees of +/-Y, at least FLAT_FIX_AREA) whose normal leans more
    than FLAT_FIX_DEG off it takes the face normal (0, +/-1, 0). The vertex's fan is split explicitly on the edges
    between those faces and the rest, whose corners keep their normals, so every fan keeps one normal. Those faces
    are kept out of the H4 pass (H4_KEEP_OUT), which therefore groups and triangulates exactly as in r11."""
    data = obj.data
    flat, lean = math.cos(math.radians(0.06)), math.cos(math.radians(FLAT_FIX_DEG))
    fixed = {}                                      # vertex -> faces whose corner there took the face normal
    for poly in data.polygons:
        fn = poly.normal
        if abs(fn.y) < flat or poly.area < FLAT_FIX_AREA:
            continue
        face_n = (0.0, 1.0 if fn.y > 0 else -1.0, 0.0)
        for v, li in zip(poly.vertices, poly.loop_indices):
            if region(data.vertices[v].co) and Vector(normals[li]).normalized().dot(face_n) < lean:
                normals[li] = face_n
                fixed.setdefault(v, set()).add(poly.index)
    if not fixed:
        return
    attr = data.attributes.get("sharp_edge") or data.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
    edge_faces = {}
    for poly in data.polygons:
        for key in poly.edge_keys:
            if key[0] in fixed or key[1] in fixed:
                edge_faces.setdefault(key, []).append(poly.index)
    for key, polys in edge_faces.items():
        for v in key:
            faces = fixed.get(v)
            if faces is not None and len(polys) == 2 and (polys[0] in faces) != (polys[1] in faces):
                attr.data[edge_index[tuple(sorted(key))]].value = True
    H4_KEEP_OUT[obj.name] = set().union(*fixed.values())
    where = sorted(tuple(round(c * 1000.0, 2) for c in data.vertices[v].co) for v in fixed)
    print(f"Flat-flank corners (r12 T1): {obj.name}: face normal at {where}")


def slab(name, outer, holes, edge_params, field, constraints, collection, materials,
         side_material, wall_material, flank_uv, steiner=(), groove_sets=(), axis=None,
         wall_chart=None, field_normals=True, round_fractions=ROUND_ROWS, unfold_rounds=False,
         unfold_ends=False, sharp_extra=None, keep_normals=None, wall_hole=None, extra=None,
         fold_region=None, flat_region=None, pockets=()):
    """Two-sided molded part from a side outline.

    field(p) -> half width in mm before edge breaks. Each outline loop gets an
    inset constraint loop at its local edge-break extent so the breaks follow
    the contour. The perimeter wall runs straight across, optionally with
    rectangular pockets on straight runs (groove_sets).

    UVs: flanks use flank_uv(p, side, face_centre). Walls behind a chamfer use
    outline arc length by width (seams fall on the sharp chamfer edges). Walls
    continuing a rounded strap unfold the flank chart across the wall from each
    side; where that unfold would run along U (cap ends) the arc-length chart is
    used instead unless unfold_ends is set (convex parts such as the heel cap).
    With unfold_rounds, walls behind quarter-round breaks of the outer outline are
    unfolded too, so the lengthwise strokes carry over the round without a turn.
    wall_chart(mid) may supply a chart (p, y) -> uv for a run.
    Flank shading normals come from the field gradient (field_normals).
    r11: wall_hole(p) -> half-width or None opens the outer wall between consecutive outline points that both
    return a half-width (a rectangular hole across the wall's middle); extra(mesh, hole_points) then adds faces
    (the magazine well) that close the shell on the hole's rims. hole_points maps each half-width to the outline
    points on that hole's rim.
    r17: pockets = [(loop, depth_mm, material)]: closed loops (also passed in constraints) cut out of both flanks, each a
    straight-walled pocket depth_mm deep with a floor (a part standing in it, such as a pin head, has no flank face
    under it).
    """
    loops = [outer, *holes]
    edges = EdgeTreatment(loops, edge_params)
    insets = [offset(outer, [prm[0] for prm in edge_params[0]])]
    insets += [offset(h, [-prm[0] for prm in params]) for h, params in zip(holes, edge_params[1:])]
    rows = round_rows(outer, edge_params[0], fractions=round_fractions)
    for h, params in zip(holes, edge_params[1:]):
        rows += round_rows(h, params, hole=True, fractions=round_fractions)
    points, tris, held = cdt(outer, holes, list(constraints) + [(loop, True) for loop in insets] + rows, steiner,
                             fixed=True)
    widths = [field(p) - edges.reduction(p) for p in points]
    tris = unfold_flips(points, tris, widths, held, S)
    mesh = Mesh(name, axis)
    flank_faces = 0
    planar_uv = flank_uv
    # Breaks flagged sharp (4th parameter) split normals along their inner row.
    sharp_rows = []
    run = []
    for q, prm in zip(insets[0] + insets[0][:1], edge_params[0] + edge_params[0][:1]):
        if len(prm) > 3 and prm[3] > 0.5:
            run.append(q)
        else:
            if len(run) > 1:
                sharp_rows.append((run, False))
            run = []
    if len(run) > 1:
        sharp_rows.append((run, False))
    if sharp_rows:
        sharp_grid = SegmentGrid(sharp_rows)

        def on_row(co):
            return sharp_grid.clearance(Vector((U0 - co.x / (S * MM), V0 - co.z / (S * MM))), 0.05) < 0.02

        mesh.sharp_test = lambda e: all(on_row(v.co) for v in e.verts) and abs(e.verts[0].co.y) > 1e-6
    if sharp_extra is not None:
        rows_test = mesh.sharp_test
        mesh.sharp_test = lambda e: (rows_test is not None and rows_test(e)) or sharp_extra(e)

    def flank_uv(p, side, centre=None):
        """The flank chart, unfolded across rounded edge breaks so they keep texel density."""
        uv = planar_uv(p, side, centre)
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
            if any(contains(centre, loop) for loop, _, _ in pockets):
                continue
            if mesh.face([world(*points[i], side * widths[i]) for i in t], side_material(centre),
                         [flank_uv(points[i], side, centre) for i in t]):
                flank_faces += 1
    for loop, depth, pocket_mat in pockets:
        ids = [min(range(len(points)), key=lambda i: (points[i] - q).length_squared) for q in loop]
        ring = [points[i] for i in ids]
        for side in (1, -1):
            top = [world(*q, side * widths[i]) for q, i in zip(ring, ids)]
            low = [world(*q, side * (widths[i] - depth)) for q, i in zip(ring, ids)]
            for k in range(len(ring)):
                j = (k + 1) % len(ring)
                mesh.face([top[k], top[j], low[j], low[k]], pocket_mat)
            for tri in cdt_index([ring]):
                mesh.face([low[i] for i in tri], pocket_mat)
    hole_points = {}
    for loop in boundary_loops(tris):
        pts = [points[i] for i in loop]
        is_outer = abs(signed_area(pts)) > 0.5 * abs(signed_area(outer))
        first = min(range(len(loop)), key=lambda k: (round(pts[k].y, 4), pts[k].x))
        loop, pts = loop[first:] + loop[:first], pts[first:] + pts[:first]
        normals = inward_normals(pts) if is_outer else [-n for n in inward_normals(pts)]
        count = len(loop)
        s = arc_lengths(pts, S)
        longest = max(range(count), key=lambda k: (pts[(k + 1) % count] - pts[k]).length)
        tw = world_dir(pts[(longest + 1) % count] - pts[longest]).normalized()
        nw = Vector((normals[longest].x, normals[longest].y))  # world outward = concept inward
        sign = 1.0 if nw.y * tw.x - nw.x * tw.y >= 0 else -1.0
        unfold = {}
        rounded = []
        orient = 1.0 if signed_area(pts) > 0 else -1.0

        def concave(k):
            """Outline turns back into the material around k tightly enough that unfolds across
            the wall (length w) would converge and fold: concave radius under 3 w."""
            d1, d2 = pts[k] - pts[k - 2], pts[(k + 2) % count] - pts[k]
            cross = orient * (d1.x * d2.y - d1.y * d2.x)
            if cross >= -0.02 * d1.length * d2.length:
                return False
            turn = math.asin(min(1.0, -cross / (d1.length * d2.length)))
            radius = (pts[(k + 2) % count] - pts[k - 2]).length / max(1e-9, 2 * math.sin(turn / 2))
            return radius < 3.0 * widths[loop[k]] / S

        for k, p in enumerate(pts):
            prm = edges.param(p)
            round_edge = unfold_rounds and is_outer and len(prm) > 2 and prm[2] >= 0.5 and not concave(k)
            ok = prm[1] < 0.05 or round_edge
            if ok:
                inward = normals[k].normalized()
                inside = p + inward * 3.0
                for half in (1, -1):
                    a = Vector(flank_uv(p, half, inside))
                    b = Vector(planar_uv(p - inward * 0.5, half, inside)) - Vector(planar_uv(p, half, inside))
                    unfold[(k, half)] = (a, b.normalized())
                # An unfold running along U would fold the chart at concave cap ends: arc length there.
                if not round_edge and (not unfold_ends or concave(k)):
                    ok = abs(unfold[(k, 1)][1].x) < 0.707
            rounded.append(ok)

        def strap_uv(k, y, half):
            base, direction = unfold[(k, half)]
            w = widths[loop[k]]
            return tuple(base + direction * (w - abs(y)))

        hole = [wall_hole(p) if (wall_hole is not None and is_outer) else None for p in pts]
        for p, h in zip(pts, hole):
            if h is not None:
                hole_points.setdefault(h, []).append(p)
        member = []
        for p in pts:
            found = -1
            if is_outer:
                for index, gs in enumerate(groove_sets):
                    if gs["range"](p):
                        found = index
                        break
            member.append(found)

        for k in range(count):
            a, b = loop[k], loop[(k + 1) % count]
            pa, pb = points[a], points[b]
            sa, sb = s[k], s[k + 1]
            kb = (k + 1) % count
            mid = (pa + pb) / 2
            mat = wall_material(mid)
            wa, wb = widths[a], widths[b]
            chart = wall_chart(mid) if (wall_chart and is_outer) else None
            strap = rounded[k] and rounded[kb] and chart is None
            split = True   # every wall is split on the centreline: halves keep a sane aspect ratio

            def corner_uv(kk, y, half, use_strap):
                if chart:
                    return chart(pa if kk == k else pb, y)
                if use_strap:
                    return strap_uv(kk, y, half)
                return (s[k] if kk == k else s[k + 1], sign * y)

            def band(ya0, yb0, ya1, yb1, half):
                """Quad between two heights on one half of the wall (no centreline crossing)."""
                uvs = [corner_uv(k, ya0, half, strap), corner_uv(kb, yb0, half, strap),
                       corner_uv(kb, yb1, half, strap), corner_uv(k, ya1, half, strap)]
                mesh.face([world(*pa, ya0), world(*pb, yb0), world(*pb, yb1), world(*pa, ya1)], mat, uvs)

            def across(ya, yb, qa_=None, qb_=None):
                """Wall span from +y to -y. Rounded vertices carry a centreline vertex (y = 0),
                where the strap chart's single seam sits; the strip is fanned where only one
                end has it."""
                ea, eb = (pa, pb) if qa_ is None else (qa_, qb_)
                use_strap = strap and qa_ is None
                ha, hb = (hole[k], hole[kb]) if qa_ is None else (None, None)
                if (ha is not None and ha >= abs(ya) - 0.2) or (hb is not None and hb >= abs(yb) - 0.2):
                    raise ValueError(f"wall hole wider than the wall at {pa} / {pb}")
                col_a = [ya, ha, 0.0, -ha, -ya] if ha is not None else [ya, 0.0, -ya]
                col_b = [yb, hb, 0.0, -hb, -yb] if hb is not None else [yb, 0.0, -yb]
                gap = ha is not None and hb is not None     # inside the hole: the middle two strips stay open

                def emit(corners):
                    ys = [y for _, y in corners]
                    half = 1 if max(ys) > 0 and min(ys) >= 0 else -1
                    cos = [world(*(ea if kk == k else eb), y) for kk, y in corners]
                    mesh.face(cos, mat, [corner_uv(kk, y, half, use_strap) for kk, y in corners])

                if len(col_a) == len(col_b):
                    for i in range(len(col_a) - 1):
                        if gap and i in (1, 2):
                            continue
                        emit([(k, col_a[i]), (kb, col_b[i]), (kb, col_b[i + 1]), (k, col_a[i + 1])])
                    return
                i = j = 0
                while i < len(col_a) - 1 or j < len(col_b) - 1:
                    step_a = i < len(col_a) - 1 and (j == len(col_b) - 1 or
                                                     col_a[i + 1] / max(abs(ya), 1e-9) >= col_b[j + 1] / max(abs(yb), 1e-9))
                    if step_a:
                        emit([(k, col_a[i]), (kb, col_b[j]), (k, col_a[i + 1])])
                        i += 1
                    else:
                        emit([(k, col_a[i]), (kb, col_b[j]), (kb, col_b[j + 1])])
                        j += 1

            set_a, set_b = member[k], member[kb]
            if set_a < 0 or set_a != set_b:
                across(wa, wb)
                continue
            gs = groove_sets[set_a]
            span = gs["half_span"]
            ga = span if member[k - 1] == set_a else wa
            gb = span if member[(k + 2) % count] == set_a else wb
            na, nb = normals[k], normals[kb]
            if "depth_at" in gs:
                # r14 (F5): a depth per outline point (a run-out ramps the floor up to the wall)
                da_, db_ = gs["depth_at"](pa), gs["depth_at"](pb)
                depth = max(da_, db_)
                qa, qb = pa + na * da_, pb + nb * db_
                dmm_a, dmm_b = da_ * S, db_ * S
            else:
                depth = gs["depth"] if gs["groove"](mid) else 0.0
                qa, qb = pa + na * depth, pb + nb * depth
                dmm_a = dmm_b = depth * S
            dmm = depth * S
            band(wa, wb, ga, gb, 1)
            band(-ga, -gb, -wa, -wb, -1)
            if depth:
                pocket = gs.get("material", mat)
                for side in (1, -1):
                    if chart:
                        ua, ub = chart(pa, side * ga), chart(pb, side * gb)
                        uvs = [ua, ub, (ub[0], ub[1] - side * dmm_b), (ua[0], ua[1] - side * dmm_a)]
                    else:
                        uvs = [(sa, 0.0), (sb, 0.0), (sb, side * sign * dmm_b), (sa, side * sign * dmm_a)]
                    mesh.face([world(*pa, side * ga), world(*pb, side * gb), world(*qb, side * gb), world(*qa, side * ga)],
                              pocket, uvs)
                mat = pocket   # the groove floor (built by across) takes the pocket finish
                across(ga, gb, qa, qb)
                for kk, p, q, g, other, end in ((k, pa, qa, ga, loop[k - 1], -1), (kb, pb, qb, gb, loop[(k + 2) % count], 1)):
                    if "depth_at" in gs:
                        dmm = (dmm_a if kk == k else dmm_b)
                        if dmm < 1e-9:
                            continue      # r14: a run-out reaches the wall here, no end wall
                    if not gs["groove"]((p + points[other]) / 2):
                        heights = ((g, 0.0), (0.0, -g))
                        for y0, y1 in heights:
                            if chart:
                                c0, c1 = chart(p, y0), chart(p, y1)
                                uvs = [c0, (c0[0] - end * dmm, c0[1]), (c1[0] - end * dmm, c1[1]), c1]
                            else:
                                uvs = [(sign * y0, 0.0), (sign * y0, dmm), (sign * y1, dmm), (sign * y1, 0.0)]
                            mesh.face([world(*p, y0), world(*q, y0), world(*q, y1), world(*p, y1)], pocket, uvs)
            else:
                across(ga, gb)
    if extra is not None:
        extra(mesh, hole_points)
    obj = mesh.finish(collection, materials)
    if field_normals:
        set_field_normals(obj, flank_faces, lambda p: field(p) - edges.reduction(p), keep=keep_normals,
                          fold_region=fold_region, flat_region=flat_region)
    return obj, points, widths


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


def run_points(run, cuts):
    """Path text for a straight run with explicit vertices at every cut position."""
    lengths = [(b - a).length for a, b in zip(run, run[1:])]
    pts, s0 = [], 0.0
    for (a, b), length in zip(zip(run, run[1:]), lengths):
        for c in sorted(cuts):
            if s0 + 1e-6 < c < s0 + length - 1e-6:
                pts.append(a.lerp(b, (c - s0) / length))
        pts.append(b)
        s0 += length
    return "".join(f"L{p.x:.4f} {p.y:.4f}" for p in pts)


def groove_set(run, intervals, half_span, depth, material=None, runout=None):
    """r14: runout (units along the run) ramps the floor of each interval's far end linearly up to the wall over that
    length, ending at the interval's end (a run-out instead of a square end)."""
    def in_groove(p):
        s = run_param(p, run)
        return s is not None and any(a < s < b for a, b in intervals)
    result = {"range": lambda p: run_param(p, run) is not None, "groove": in_groove,
              "half_span": half_span, "depth": depth}
    if runout:
        def depth_at(p):
            s = run_param(p, run)
            if s is None:
                return 0.0
            for a, b in intervals:
                if a - 1e-6 <= s <= b + 1e-6:
                    return depth * clamp01((b - s) / runout)
            return 0.0
        result["depth_at"] = depth_at
    if material is not None:
        result["material"] = material
    return result


# ------------------------------------------------------------------ the frame

# side-v08 frame outline. Above the parting line (v < 267) the nose and tail are pulled behind
# the upper's 0.8 mm end breaks and the hidden top is 1 mm tall.
# r16: the trigger guard, the grip below the frame and the heel datum are the family standard's (KC-1 guard, KG-22
# grip; see the KG-22 section below). r05's mapped G19-like opening and r07's 13.92-degree heel datum are replaced.

# r11 C1 (grip scale, reviews/r11-coordinator-brief.md): the grip's back moved C1_SHIFT_MM rearward square to r10's grip
# axis, and the beavertail tang straight back by the corner's horizontal shift (it must stay under the slide). r16 keeps
# that tang (its placement below); the backstrap itself is now KG-22's. All vectors in concept units.
C1_SHIFT_MM = 11.0
C1B_DU = 9.0 / S                  # r11 C1b: the slide and the dust cover 9 mm shorter at the muzzle end (units)
TANG_DROP = 0.6 / S               # the tang behind the slide sits 0.6 mm below the slide's bottom (units)


def _rear_normal(a, b):
    """Unit normal of line a-b pointing rearward (+u)."""
    d = (b - a).normalized()
    n = Vector((d.y, -d.x))
    return n if n.x > 0 else -n


def _meet(p, d, q, e):
    """Intersection of the lines p + t d and q + s e."""
    den = d.x * e.y - d.y * e.x
    return p + d * (((q - p).x * e.y - (q - p).y * e.x) / den)


def _offset_line(line, dist):
    a, b = line
    return a + _rear_normal(a, b) * dist, b - a


def _pt(p):
    return f"{p.x:.4f} {p.y:.4f}"


_C1 = C1_SHIFT_MM / S
_L1 = (Vector((731.0, 383.0)), Vector((798.0, 479.0)))              # r10's upper backstrap run (34.9 degrees)
_L2 = (Vector((798.0, 479.0)), Vector((827.0, 534.0)))              # r10's lower backstrap run (27.8 degrees)
V_W = _meet(*_offset_line(_L1, _C1), *_offset_line(_L2, _C1)) - _L1[1]   # the L1/L2 corner, both runs offset
V_TANG = Vector((V_W.x, 0.0))                                        # beavertail tang: straight back
_T = V_TANG.x
# The tang's tip goes back a little further than its web corner, so the beavertail stands 11.0 mm behind the slide
# (the G19's tang, brief target): the r10 tip's rearmost point (u 825.62, measured on the r10 mesh, 0.17 mm behind
# the slide) moves to u 825 + 11.0 / S; the straight underside run behind the web corner, (778, 306)-(754, 308) in r10,
# takes up the difference (1.42 mm longer).
# r13 (user decision, reviews/r13-coordinator-brief.md section 1): the protrusion reads too long at 11 mm; it is
# trimmed to a subtle tang TANG_BEHIND_SLIDE mm behind the slide's rear face. Only the overhang moves: the web corner,
# the web curve, the backstrap runs and the tang top's 0.6 mm running clearance stay (the underside run behind the web
# corner gives up the length).
TANG_BEHIND_SLIDE = 5.0
_TIP = (825.0 + TANG_BEHIND_SLIDE / S) - 825.62           # tip shift (units)

# r13 frame rear (section 2): the hidden rail top ends on a vertical step square to the slide's rear face, RAIL_END_U,
# under the slide's rear end break; the dark rail band's lower line, which rose to the parting line at the rear (the
# r11 V-kink, M11-3a), runs level at z -1.40 back over the tang, so the band is a constant 0.8 mm chamfer along the
# tang's top edges and a defined parting line at the rear. The tang's top behind the slide takes the dotted grip finish.
RAIL_END_U = 822.0
BAND_LEVEL_V = V0 + 1.40 / S                    # z -1.40 mm
_BAND_MEET = 795.8 + (277.5 - BAND_LEVEL_V) * (819.0 - 795.8) / (277.5 - 267.5)   # x -74.3

# r13 slide rear (section 2). All values mm in the model frame (+X muzzle, +Y left, +Z up); mirrored about y = 0.
REAR_TAPER_X0 = -74.6               # the top chamfers grow behind here (behind the rear split slot) ...
REAR_CHAMFER = (2.7, 3.0)           # ... to a real slide's 2.7 x 3.0 mm (y in, z down) at the rear end (r12 2.0 x 1.4)
PLATE_SEAM, PLATE_SEAM_DEPTH, PLATE_EDGE_DEPTH = 0.4, 1.0, 0.1   # seam round the cover plate (K09-P6 face unchanged)
PLATE_LAND_R14 = 0.4                # r14 (F4): the plate rim's flat land before its 45-degree chamfer (seam moved out)
PLATE_SCREW_Y, PLATE_SCREW_Z = 5.2, 20.3                         # r16: two screws in a row above the KC-1 lens (12 long)
PLATE_SCREW_R, PLATE_SCREW_BORE_R, PLATE_SCREW_HEX = 1.05, 1.45, 1.0   # head and counterbore radii, socket diameter (r17: round)
PLATE_SCREW_TOP, PLATE_SCREW_FLOOR, PLATE_SCREW_SOCKET = 0.65, 2.25, 0.6  # depths behind the rear face (r17: the
# counterbore's floor 0.5 behind the screw's back end, so no floor lies close under its socket; r16: 1.1)
PLATE_MARK, PLATE_MARK_Z, PLATE_MARK_DEPTH = "K-09", 13.45, 0.2           # engraved under the lens
TOP_SERRATION_X = (-72.6, -74.4, -76.2)                          # top-rear anti-glare grooves (1.8 mm family pitch)
TOP_SERRATION_W, TOP_SERRATION_D, TOP_SERRATION_HALF = 0.9, 0.4, 8.8
# Rear sight: the r12 side profile with a crisp rear top edge, a serrated rear face (four 90-degree V grooves 0.6
# wide at 1.2 pitch, lands >= 0.46), a 4.2 x 3.16 square notch (.165 in; 0.3 mm of light each side of the 3.6 mm post), a dovetail
# base standing 0.8 mm proud across the top flat (its sloped ends visible from the sides) and two set screws.
REAR_SIGHT_PATH_R13 = "M757 166L766 159 770 150Q772 146 777 146H794.5L795.6 147.1L797 166"
RS_HALF, RS_NOTCH = 8.0, (2.1, 2.562)      # notch 4.2 wide; r14 (F3): its floor on a land's top edge, 2.56 deep
RS_GROOVES_Z, RS_GROOVE_W = (28.25, 29.45, 30.65, 31.85), 0.6
RS_BASE = ((-61.4, -70.4), (-61.9, -69.9), 0.8, 10.75)          # x at the bottom, x at the top, height, half-width
if Y2K:
    RS_BASE = RS_BASE[:3] + (12.75 - 3.0,)     # Y2K: the dovetail base ends on the narrower top flat (W_UPPER - R3.0)
RS_BORE_FLOOR = 1.5                 # r17: the set screws' counterbore floor below the top flat
RS_KEY = 0.7                        # r17: the dovetail key's bottom below the sight body's (both inside the slide)
RS_SCREW_X, RS_SCREW_Y = -68.2, 5.05
RS_SCREW_R, RS_SCREW_BORE_R, RS_SCREW_HEX, RS_SCREW_SOCKET = 0.8, 1.22, 0.65, 0.5  # socket 0.65 across (r17: round); r14 (N4):
                                                                                   # bore 1.22: >= 0.40 at facet chords

# r13 magazine (sections 3 and 4, grip coordinates n (back from the front strap line) and s (down it), mm).
MZ_BODY_HALF_TOP = 10.7             # the body tapers from 11.0 at the base to 10.7 at its top
MZ_BODY_TOP_Z = -6.95               # polymer top; a 45-degree shoulder rises to the liner at MZ_SHOULDER_Z
MZ_CURL = ((8.4, 9.95), (9.4, 9.85), (9.85, 9.68), (10.15, 9.43), (10.4, 9.05))   # (z, half-width): the lips' outer
                                    # curl, its turn spread over four rows (15-19 degrees each)
MZ_LIP_EDGE_Z = 9.7                 # the lips' crisp inner edge: half MZ_LIP_HALF from z 10.4 down to here
MZ_WITNESS = (3, 6, 9)              # rounds from the top behind the witness holes: counts 12, 9 and 6
MZ_WITNESS_R, MZ_WITNESS_DROP = 1.3, 2.4
MZ_SPINE = (3.5, 1.5, 0.6)          # rear spine channel: half-width, corner radius, depth
MZ_FLUTES = (6.5, 0.7, 0.4)         # front flutes: centre |y|, half-width, depth
MZ_CATCH = ((5.6, 9.6), (-17.7, -11.7), 0.8)   # side catch notch (n, s, depth) under the K09-P2 release
# (r13's MZ_SPLIT, the long sides in 7 equal pieces, is replaced in r14 by the absolute splits MZ_SIDE_N below; the
# front and rear sides still stay whole and shade flat.)
# r14 (F2): the lips turn in over the top round: edge |y| MZ_LIP_EDGE, top land MZ_LIP_TOP (MZ_LIP_LAND wide), under-lip
# R MZ_LIP_UNDER_R round the top round. In front (the feed opening, ramp MZ_LIP_RAMP_F) and at the front corners they
# keep r13's section. At the rear (MZ_LIP_RAMP_R) the lip is not blended into r13's section but ends: the band between
# the 45-degree flank and the under-lip round is cut ever lower down the round until its top is r13's MZ_LIP_Z; the rear
# corners and the spine take that lowest section, so the Klali seat's top slab (the front land and the round's head) is
# unchanged. The flank keeps its 0.41 mm from the port sill and the under-lip its clearance to the round throughout.
# r15 (F2): the end is P1's cap (land and edge face, square to each other) moved as one rigid pair (lip_profiles); r14's
# end (land and edge turned with the round, squared by MZ_LIP_END_SQUARE = 50 degrees) thinned to 0.30 mm.
# The shoulder, liner and lip rings split their long sides at MZ_SIDE_N.
MZ_LIP_EDGE, MZ_LIP_LAND, MZ_LIP_TOP, MZ_LIP_UNDER_R = 6.9, 0.45, 11.88, 5.03
MZ_LIP_RAMP_F, MZ_LIP_RAMP_Z = (-8.6, -3.0), 11.0   # world x (mm) at z 11: turned in behind -8.6 (the case)
MZ_LIP_RAMP_R = (-21.5, -26.6)      # world x at z 11: the lip's end descends from -21.5 to -26.6 (to MZ_LIP_Z over the
                                    # extractor groove and the rim)
MZ_LIP_UNDER_Z0 = 7.0               # the inner tube's top (below the under-lip's lowest point, z 7.14)
MZ_SIDE_N = ((6.4, 7.7, 8.8, 9.6) + tuple(10.4 + 0.5 * i for i in range(11)) + (16.4, 18.0, 20.0, 22.0, 24.0, 26.0)
             + tuple(round(27.0 + 0.3 * i, 6) for i in range(16)))   # dense under the ramps (n 10.4-15.4 and 27.0-31.5: on
                                    # the rear ramp the under-lip turns at most ~3 degrees a step, so its chords between
                                    # rings stay as close to the top round as the turned-in lip's own)
# r14 (F7): Klali fits the magazine axis to the centre-plane section, so that section is made symmetric about the axis:
# a front centre flute matching the rear spine channel's depth there (its top end offset MZ_FLUTE_C_END so both ends
# step at the same heights), and the witness holes and counts off the centre plane (holes at y MZ_WITNESS_Y, counts
# right-aligned MZ_COUNT_EDGE on the other side). r14 (F10b): the brass backers sit MZ_WITNESS_FLOOR deep, clear of the
# liner's inner face (r13: coincident with it, so the liner showed through).
MZ_FLUTE_C = (1.5, 1.2)             # front centre flute half-width, corner radius (depth = the spine channel's)
MZ_WITNESS_Y, MZ_COUNT_EDGE, MZ_WITNESS_FLOOR = -1.65, 0.15, 0.98
MZ_COUNT_STROKE = 0.455             # the counts' stroke: MARK_STROKE_R13 over cos 22.5 degrees, so the flats of its
                                    # 8-sided round parts stay 0.42 wide (r13: 0.388); the plate's marking keeps r13's
PLATE_N, PLATE_HALF, PLATE_R, PLATE_T = (2.35, 36.95), 12.0, 2.5, 2.8     # baseplate 34.6 x 24.0 x 2.8
PLATE_ROUND, PLATE_LAND = 0.7, 1.2  # bottom edge round (sides, rear); front finger lip land 1.2 x 45 degrees
PLATE_KEY = (7.0, 1.8, 0.6, 1.1, 0.4)   # retention slot length, half-width, depth; insert button radius, height
PLATE_SPLIT = (8, 5)                # the band pocket's straight sides in 8 and 5 pieces; the baseplate's front side,
PLATE_SPLIT_BASE = (8, 5, 8, 1)     # its flat finger-lip land, stays whole
POCKET_GAP, FUNNEL_RISE, WELL_EXTRA = 0.42, 0.8, 0.15   # pocket 0.42 nominal: >= 0.40 at its corner facets
WELL_SHADOW_Z = -1.5               # r14 (F1): the well walls are polymer-band below this height, recess-shadow above
WELL_RELIEF = (5.5, 0.5, 3.0, 4.0, 0.3)   # r14 (F1): front/rear wall reliefs: centre |y|, half-width, ends (mm below
                                          # the step, above the mouth), depth
FEED_WAY = (-34.0, -2.5, 6.0, 2.0)  # r14 (F1): the slide underside's feed way over the well: x rear, x front, half-width,
                                    # depth (a 45-degree ramp at its front)
CATCH_WINDOW = (7.6, -14.7, 4.0, 6.0, 0.45, 11.35)  # centre n, s; size n, s; catch gap; catch face |y| (r14: flush, 0.45)
CATCH_WINDOW_DEPTH = 0.2           # the window's depth into the well wall: the frame keeps 0.45 mm behind it
# r15 (F1) catch tooth, in the magazine frame (n back from its n = 0 line, s down it): front edge TOOTH_N[0], square
# holding face TOOTH_S[0] and bottom TOOTH_S[1] (0.45 above the notch's lower end); front corners R TOOTH_R[0], rear
# R TOOTH_R[1]. r16: static in the window (see the catch tooth's section below).
TOOTH_FACE_Y = 10.314               # 0.35 off the notch floor at its lower end (9.964; the body tapers)
TOOTH_N, TOOTH_S, TOOTH_R = (6.006, 8.9935), (-16.5875, -12.15), (0.5, 1.5)
MARK_STROKE_R13, MARK_GAP_R13 = 0.42, 0.45   # r13 markings (plate K-09, witness counts): strokes, counters and
                                             # the lands between glyphs all >= 0.4 mm (the serial keeps 0.47, 0.34)
# ------------------------------------------------------------------ KG-22 grip and KC-1 controls (klali_family.py)
# r16 (family standard, weapons/README.md sections 2 and 6): the grip is the family's KG-22 module with the K-09
# exception (length 58, panel top at s -4, well flare), placed from the trigger face point F (the item's trigger
# attachment) with the 70 mm reach; the guard, trigger, magazine release, pin heads and lens follow KC-1. Every grip
# datum is built in the KG-22 frame (n back from the front strap, s down it, from the datum G0; kf.grip_world): the
# front strap and backstrap are parallel at 22 degrees, the section is the flat-flanked R8 / R6 one, the heel cap is a
# separate plate square to the axis at s 52-58.
def _c(x, z):
    """Concept point of world (x, z) mm."""
    return Vector((U0 - x / S, V0 - z / S))


def _w(p):
    """World (x, z) mm of a concept point."""
    return Vector(((U0 - p.x) * S, (V0 - p.y) * S))


KG_F = kf.TRIGGER_F["k09"]                          # trigger face point F (mm), the reach datum
KG_G0 = kf.grip_datum(KG_F, -39.7)                  # front-strap datum G0 (x -15.47 at the junction height z -39.7)
KG_SPLIT = kf.GRIP_LENGTH["pistol"] - kf.CAP_HEIGHT  # cap split s 52; cap bottom s 58
KG_DOWN, KG_BACK = Vector(kf.GRIP_DOWN), Vector(kf.GRIP_BACK)   # world (x, z) unit vectors


def kg_w(n, s):
    return Vector(kf.grip_world(KG_G0, n, s))


def kg_c(n, s):
    return _c(*kf.grip_world(KG_G0, n, s))


def kg_ns(p):
    """(n, s) mm of a concept point."""
    return kf.grip_local(KG_G0, *_w(p))


def _f(x, z):
    """Concept point of (x, z) mm from F (the KC-1 frame)."""
    return _c(KG_F[0] + x, KG_F[1] + z)


def _fillet_path(points, radii, segs_per_90=12):
    """World polyline (mm tuples) through points with circular fillets of radii at the inner corners (ends sharp)."""
    loop = kf._fillet_loop(points, [0.0] + list(radii) + [0.0], segs_per_90)
    return [Vector(p) for p in loop]


# r11 magazine well (moving parts). A G19-class 15-round double stack: polymer body 22.0 wide x 32.0 deep with 1.7 mm
# walls up to a horizontal shoulder at z -6.2 (below the 22 mm dust-cover band), then the steel liner 19.9 wide x 30.5
# deep up to the feed lips at z +10.4 (inside the solid slide, below the ejection-port sill at z +11.56). The well
# through the frame keeps 0.35 mm round the magazine: 22.7 wide below a horizontal step at z -5.85 and 20.6 wide above
# it, open into the frame's hidden top under the slide; its front and rear walls are parallel to the axis.
# r16 (KG-22): the magazine follows the grip. Its frame (n back from GRIP_AXIS_LINE, s down it) is r15's turned from
# 29.32 to 22.0 degrees about the Klali seat (the r15 'magazine' attachment), then moved back square to the axis until
# the well's front wall keeps MAG_FRONT_WALL of frame ahead of it (at r15's place it would cut the KG-22 front strap).
# The magazine, its notches, the well, the catch window and tooth turn and move with it; its top keeps its heights
# under the slide (lips, shoulder, well step and the feed way are horizontal), so its world-x stations move with the
# frame (_mag_remap_x).
MZ_CLEAR = 0.35                                                           # mm round the magazine in the well
MZ_FRONT_N, MZ_DEPTH, MZ_HALF = 2.95, 32.0, 11.0                          # polymer body (mm)
MZ_LINER_INSET, MZ_LINER_HALF, MZ_LINER_T = 0.75, 9.95, 0.65               # steel liner above the shoulder (mm)
MZ_SHOULDER_Z, MZ_LIP_Z, MZ_LIP_HALF = -6.2, 10.4, 8.6                     # mm
WELL_FRONT_N, WELL_REAR_N = MZ_FRONT_N - MZ_CLEAR, MZ_FRONT_N + MZ_DEPTH + MZ_CLEAR
WELL_HALF_LOW, WELL_HALF_HIGH = MZ_HALF + MZ_CLEAR, MZ_LINER_HALF + MZ_CLEAR
WELL_STEP_V = V0 - (MZ_SHOULDER_Z + MZ_CLEAR) / S                         # the well's step, concept v
TOP_V = 263.5                                                             # the frame's hidden top (z +0.95)
MAG_FRONT_WALL = 4.0                                                      # KG-22 exception: >= 4 mm round the magazine
_R15_AXIS_LINE = (Vector((613.0, 427.0)), Vector((654.0, 500.0)))        # r15's magazine frame (29.32 degrees)
_R15_SEAT = Vector((-9.3, 9.593))                                         # r15's Klali seat (world x, z mm)
_P0_OLD = _w(_R15_AXIS_LINE[0])
_DOWN_OLD = (_w(_R15_AXIS_LINE[1]) - _P0_OLD).normalized()
_BACK_OLD = Vector((_DOWN_OLD.y, -_DOWN_OLD.x)) if _DOWN_OLD.y > 0 else Vector((-_DOWN_OLD.y, _DOWN_OLD.x))
_BACK_OLD = _BACK_OLD if _BACK_OLD.x < 0 else -_BACK_OLD
MAG_TURN = math.atan2(_DOWN_OLD.x * KG_DOWN.y - _DOWN_OLD.y * KG_DOWN.x, _DOWN_OLD.dot(KG_DOWN))   # radians


def _turn_about(p, c, a):
    d = p - c
    return c + Vector((d.x * math.cos(a) - d.y * math.sin(a), d.x * math.sin(a) + d.y * math.cos(a)))


_P0_TURNED = _turn_about(_P0_OLD, _R15_SEAT, MAG_TURN)
MAG_SHIFT = MAG_FRONT_WALL - WELL_FRONT_N - kf.grip_local(KG_G0, *_P0_TURNED)[0]   # mm back, square to the axis
_P0_NEW = _P0_TURNED + KG_BACK * MAG_SHIFT
GRIP_AXIS_LINE = (_c(*_P0_NEW), _c(*(_P0_NEW + KG_DOWN * 60.0)))         # the magazine frame's n = 0 line
GRIP_DOWN = (GRIP_AXIS_LINE[1] - GRIP_AXIS_LINE[0]).normalized()          # concept units, down the axis
GRIP_BACK = _rear_normal(*GRIP_AXIS_LINE)                                 # concept units, back from the n = 0 line


def _mag_remap_x(x, z):
    """World x at height z of the r15 magazine station through world (x, z), in the r16 magazine frame."""
    d = Vector((x, z)) - _P0_OLD
    n = d.dot(_BACK_OLD)
    s = (z - _P0_NEW.y - KG_BACK.y * n) / KG_DOWN.y
    return _P0_NEW.x + KG_BACK.x * n + KG_DOWN.x * s


MZ_LIP_RAMP_F = tuple(_mag_remap_x(x, MZ_LIP_RAMP_Z) for x in MZ_LIP_RAMP_F)
MZ_LIP_RAMP_R = tuple(_mag_remap_x(x, MZ_LIP_RAMP_Z) for x in MZ_LIP_RAMP_R)
FEED_WAY = (_mag_remap_x(FEED_WAY[0], 0.0), _mag_remap_x(FEED_WAY[1], 0.0)) + FEED_WAY[2:]


def grip_line(n_mm):
    """A line parallel to the magazine axis n_mm back from the magazine frame's n = 0 line (concept point, direction)."""
    return GRIP_AXIS_LINE[0] + GRIP_BACK * (n_mm / S), GRIP_DOWN


def _at_v(line, v):
    p, d = line
    return _meet(p, d, Vector((0.0, v)), Vector((1.0, 0.0)))


# The frame ends on the cap split (s 52, square to the axis); the heel cap below it is a separate plate.
_SPLIT_LINE = (kg_c(0.0, KG_SPLIT), kg_c(kf.GRIP_DEPTH, KG_SPLIT))
WELL_FRONT, WELL_REAR = grip_line(WELL_FRONT_N), grip_line(WELL_REAR_N)
WELL_BOTTOM = (_meet(*WELL_FRONT, _SPLIT_LINE[0], _SPLIT_LINE[1] - _SPLIT_LINE[0]),
               _meet(*WELL_REAR, _SPLIT_LINE[0], _SPLIT_LINE[1] - _SPLIT_LINE[0]))
WELL_STEP = (_at_v(WELL_FRONT, WELL_STEP_V), _at_v(WELL_REAR, WELL_STEP_V))
WELL_TOP = (_at_v(WELL_FRONT, TOP_V), _at_v(WELL_REAR, TOP_V))

# Guard (KC-1, from F): opening 23 x 46, its rear wall the front strap continued upward, bar 6.0 thick (bottom F - 19),
# flat front face 6.0 ahead of the inner front wall, R4 into the underside, the bar into the front strap with R8.
GUARD_BOTTOM_Z = KG_F[1] + kf.guard_outline_points()["bar_bottom_z"]
GUARD_FACE_X = KG_F[0] + kf.guard_front_x(0.0, outer=True)
_RAIL_FRONT = _w(Vector((359.0, 314.0)))                                  # the rail underside's front end
_STRAP_TOP = kg_w(0.0, (KG_G0[1] - GUARD_BOTTOM_Z) / -KG_DOWN.y)                # the front strap at the bar bottom
_CROTCH = _fillet_path([kg_w(0.0, KG_SPLIT), _STRAP_TOP, Vector((GUARD_FACE_X, GUARD_BOTTOM_Z)),
                        Vector((GUARD_FACE_X, _RAIL_FRONT.y)), _RAIL_FRONT],
                       [kf.STRAP_TOP_FILLET, kf.GUARD_FRONT_BOTTOM_R, 6.0])
STRAP_TANGENT_S = kf.grip_local(KG_G0, *_CROTCH[1])[1]                  # where the straight front strap ends (s 15.1)
OPENING_BOTTOM_S = (KG_G0[1] - KG_F[1] - kf.GUARD_OPENING_BOTTOM) / -KG_DOWN.y   # the opening's bottom on the strap (3.2)
BAR_BOTTOM_S = (KG_G0[1] - GUARD_BOTTOM_Z) / -KG_DOWN.y                  # the bar's underside on the strap (9.7)
OPENING_POINTS = [_f(*q) for q in kf.guard_opening(segs_per_90=8)]

# Web (KG-22): the tang's underside runs on to the backstrap with an R10 side-view round (kf.WEB_FILLET_MIN).
_TANG_A, _TANG_B = _w(Vector((734.0 + _T, 320.0))), _w(Vector((725.0, 334.0)) + V_TANG)    # r15's tang underside
_BACK_TOP = kg_w(kf.GRIP_DEPTH, 0.0)
_WEB_CORNER = _meet(_TANG_A, _TANG_B - _TANG_A, _BACK_TOP, KG_DOWN)
_WEB = _fillet_path([_TANG_A, _WEB_CORNER, kg_w(kf.GRIP_DEPTH, KG_SPLIT)], [kf.WEB_FILLET_MIN])
WEB_START, WEB_END = _c(*_WEB[1]), _c(*_WEB[-2])                        # the web round's tangent points
# The wrap strip (flush, behind n 41) has its top edge square to the axis on the panel's top datum (s -4); it meets
# the outline on the tang's underside at STRIP_CROSS, and the line ends 3 units outside along its own direction.
_STRIP_TOP_S = kf.PANEL_TOP_S["pistol"]
_STRIP_A = kg_c(kf.strip_line_n(), _STRIP_TOP_S)
STRIP_CROSS = _meet(_STRIP_A, kg_c(60.0, _STRIP_TOP_S) - _STRIP_A, _c(*_TANG_A), _c(*_TANG_B) - _c(*_TANG_A))
STRIP_OUT = STRIP_CROSS + (kg_c(60.0, _STRIP_TOP_S) - _STRIP_A).normalized() * 3.0
_s_cross = kf.grip_local(KG_G0, *_w(STRIP_CROSS))[1]
if not kf.grip_local(KG_G0, *_TANG_A)[1] < _s_cross < kf.grip_local(KG_G0, *_WEB[1])[1]:
    raise ValueError("KG-22: the wrap strip's top edge does not meet the tang's straight underside")
BACKSTRAP_RUN = (WEB_END, kg_c(kf.GRIP_DEPTH, KG_SPLIT))

# The hidden top steps down at its rear end (as r10's) straight to the tang's top, 0.6 mm below the slide's bottom,
# under the slide's 0.8 mm end break; the tang top then runs back to the moved tip. r16: from the tang's underside the
# KG-22 grip (web round, backstrap, cap split with the well's mouth, front strap) and the KC-1 guard (R8 crotch, bar,
# R4, front face) run round to the rail.
FRAME_PATH = (f"M{156.0 + C1B_DU:.4f} 263.5L{_pt(WELL_TOP[0])}L{_pt(WELL_TOP[1])}H{RAIL_END_U:.4f}V{267.0 + TANG_DROP:.4f}"
              + f"H825H{825.0 + _TIP:.4f}Q{828.0 + _TIP:.4f} 279 {817.0 + _TIP:.4f} 286L{796.0 + _TIP:.4f} 299"
              f"Q{787.0 + _TIP:.4f} 305 {778.0 + _TIP:.4f} 306L{754.0 + _T:.4f} 308"
              f"Q{740.0 + _T:.4f} 310 {734.0 + _T:.4f} 320L{_pt(STRIP_CROSS)}"
              + "".join(f"L{_pt(_c(*q))}" for q in _WEB[1:-1]) + "{backstrap}"
              + f"L{_pt(WELL_BOTTOM[1])}L{_pt(WELL_BOTTOM[0])}"
              + "".join(f"L{_pt(_c(*q))}" for q in _CROTCH[:-1]) + "L359 314{rail}"
              f"Q{190.0 + C1B_DU:.4f} 314 {180.0 + C1B_DU:.4f} 302L{155.0 + C1B_DU:.4f} 278"
              f"Q{150.0 + C1B_DU:.4f} 273 {151.0 + C1B_DU:.4f} 267L{155.0 + C1B_DU:.4f} 266.9Z")


def _clip_circle(loop, centre, r, step_deg=7.5):
    """A closed (n, s) loop with the run of points inside the circle replaced by the circle arc that stays inside the
    loop (a concentric relief round the release land)."""
    n = len(loop)
    inside = [math.dist(p, centre) < r for p in loop]
    if not any(inside):
        return list(loop)
    k0 = next(i for i in range(n) if inside[i] and not inside[i - 1])     # the run's first point
    j = k0
    while inside[j % n]:
        j += 1                                                           # the first point after it

    def cross(a, b):
        lo, hi = 0.0, 1.0
        for _ in range(60):
            mid = (lo + hi) / 2
            q = (a[0] + (b[0] - a[0]) * mid, a[1] + (b[1] - a[1]) * mid)
            lo, hi = (mid, hi) if math.dist(q, centre) >= r else (lo, mid)
        t = (lo + hi) / 2
        return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
    p_in = cross(loop[k0 - 1], loop[k0])
    q_out = cross(loop[j % n], loop[(j - 1) % n])
    a0 = math.atan2(p_in[1] - centre[1], p_in[0] - centre[0])
    a1 = math.atan2(q_out[1] - centre[1], q_out[0] - centre[0])
    poly = [Vector(p) for p in loop]
    for sweep in ((a1 - a0) % math.tau, (a1 - a0) % math.tau - math.tau):
        mid = Vector((centre[0] + r * math.cos(a0 + sweep / 2), centre[1] + r * math.sin(a0 + sweep / 2)))
        if contains(mid, poly):
            break
    m = max(2, math.ceil(abs(math.degrees(sweep)) / step_deg))
    arc = [(centre[0] + r * math.cos(a0 + sweep * k / m), centre[1] + r * math.sin(a0 + sweep * k / m)) for k in range(m + 1)]
    return arc + [loop[i % n] for i in range(j, k0 + n)]


# Magazine release (KC-1 KMR-1): a true-circle button on a recessed round land, both sides, 2.4 mm aft of r15's pill.
MAG_CENTRE = _c(-20.0, -28.7)
MAG_ANGLE = 90.0 - kf.GRIP_RAKE_DEG                       # (round: only its UV axis, square to the grip axis)
MAG_DIR = Vector((math.cos(math.radians(MAG_ANGLE)), -math.sin(math.radians(MAG_ANGLE))))   # concept u, v
MAG_LENGTH = MAG_WIDTH = kf.MAG_RELEASE_DIAMETER
SPOT_LENGTH = SPOT_WIDTH = kf.MAG_RELEASE_LAND[0]
SPOT_RAMP = 0.3                   # wall from the land out to the sculpted flank (units, 0.08 mm)
SPOT_FACE = None                  # the land's |y|: set by FrameDesign (the boss face - MAG_RELEASE_LAND[1])
BOSS_FACE = None                  # the flank level round the land: the grip flank's own (its highest point over the land)
LAND_BOSS = (2.0, 2.0)            # where the release sits on the grip's swell into the frame, a round boss lifts the flank
                                  # to BOSS_FACE: flat this far round the land (mm), blended out over the next (mm)
MAG_FACE = None                   # ... and the button's face, MAG_RELEASE_PROUD above it
LAND_RIB = 1.0                    # the dotted panel keeps this rib round the land (a concentric relief)


def kg_panel_loop():
    """The dotted panel's recess edge (concept units): kf.panel_corners('pistol') with PANEL_RADII, relieved
    concentrically round the release land."""
    ns = kf._fillet_loop(kf.panel_corners("pistol"), kf.PANEL_RADII, 8)
    ns = _clip_circle(ns, kg_ns(MAG_CENTRE), SPOT_WIDTH / 2 + LAND_RIB)
    return densify([kg_c(*q) for q in ns], 5.5)


def spot_foot(p):
    """Nearest point of the land's core (its centre: the land is round)."""
    return MAG_CENTRE.copy()


def spot_distance(p):
    """Signed distance (concept units) from the round land's edge, positive outside."""
    return (p - MAG_CENTRE).length - SPOT_WIDTH / 2 / S


SLIDE_STOP_PATH = "M650 270H664H687Q694 270 694 277Q694 284 688 286H664H655Q648 285 646 279Q644 273 650 270Z"
# Concept dark rail band, 1.5 units clear of the edge break; it runs on through the
# hidden top and past the nose and tail so the frame stays inside the upper there.
# r11 (C1b): the band's nose moves back with the dust cover; its rear end is r10's (above the tang's top, v 269.2).
_C = C1B_DU
BAND_PATH = (f"M{140 + _C:.4f} 250L{140 + _C:.4f} 266.5 {151.8 + _C:.4f} 266.5 {156.1 + _C:.4f} 272 {186.7 + _C:.4f} 306.5"
             "H299Q321 306.5 333.5 301.6L360.4 290.6Q379.7 283.5 398 283.5H740L795.8 277.5"
             f" {_BAND_MEET:.4f} {BAND_LEVEL_V:.4f}H{851.0 + _TIP - 17.76:.4f}V250Z")
# r16: the guard zone covers the KC-1 bar and front column back to the front strap; the grip zone's front edge lies a
# ramp's half-width ahead of the front strap, so the KG-22 section is whole at the strap and the bar swells into it.
GUARD_ZONE_PATH = ("M360 335L383 327 437 357 548 361 " + _pt(kg_c(-3.0, -12.0)) + " " + _pt(kg_c(-3.0, 40.0))
                   + " 380 480Z")
GRIP_ZONE_PATH = (f"M{_pt(kg_c(-30.0, -20.0))}L653 345 727 331 {_pt(Vector((760, 322)) + V_TANG)}"
                  f" 960 450 960 700 {_pt(kg_c(-30.0, 80.0))}Z")
GRIP_FRONT_RAMP = 4.0         # r16: ahead of the front strap the guard bar swells into the grip over this (mm, square to it)
# r16 (KC-1 bar into KG-22 strap), its own construction: the front outline from the cap split up the strap, round the
# R8 crotch and forward along the bar's underside to its R4 front corner is one path; every section across it is the
# outline's corner round of radius junction_radius() (R8 on the strap, R4 on the bar, growing with n round the crotch,
# so the swept fillet keeps one radius flank to flank at any station). Over the last JUNCTION_TAPER mm ahead of the
# strap plane the bar's flanks open on a straight taper, square to the bore, from the bar's 16.2 to the grip's 30.
JUNCTION_TAPER = -kf.grip_local(KG_G0, *[q for q in _CROTCH if abs(q.y - GUARD_BOTTOM_Z) < 1e-3][0])[0]   # 5.0
BAR_R = 4.0                                                               # the bar's bottom edges (R4)
_BAR_END = [k for k, q in enumerate(_CROTCH) if abs(q.y - GUARD_BOTTOM_Z) < 1e-3][-1]   # the R4 corner's start
FRONT_STRAP_PATH = "M" + " ".join(_pt(_c(*q)) for q in _CROTCH[:_BAR_END + 1])
JUNCTION_TOP_Z = KG_F[1] + kf.GUARD_OPENING_BOTTOM + kf.GUARD_OPENING_RADII[2] + 0.5   # above the opening's R5 corner
BACKSTRAP_PATH = "M" + " ".join(_pt(_c(*q)) for q in _WEB[1:])
BOTTOM_PATH = f"M{_pt(kg_c(kf.GRIP_DEPTH, KG_SPLIT))}L{_pt(kg_c(0.0, KG_SPLIT))}"
STRIP_LINE_PATH = "M" + " ".join(_pt(p) for p in (STRIP_OUT, STRIP_CROSS, _STRIP_A, kg_c(kf.strip_line_n(), KG_SPLIT + 3.0)))
RAIL_RUN = (Vector((359, 314)), Vector((205 + _C, 314)))
# r11 (C1b): the rail end moves back 9 mm, so the slot row moves back with it at the 10 mm pitch; the slot that
# would start behind the rail run (x 48) is dropped, leaving two whole slots.
RAIL_SLOTS_MM = (58.0, 68.0)                               # slot centres (world x); r10 57, 67, 77
RAIL_SLOT_LENGTH, RAIL_SLOT_DEPTH = 5.2 / S, 2.7 / S       # MIL-STD-1913-like cross-slots
RAIL_SLOT_SPAN = 8.4                                       # slot half-span (mm): 1.2 mm side lips
if Y2K:
    RAIL_SLOT_SPAN = 6.9      # r17: Y2K's rail edge rounds leave an 8.1 half-width flat: the same 1.2 lips (r16: 8.4 cut
                              # through the rounds, its lip strip folded over)
RAIL_GROOVE = (212 + _C, 297.0, 305, 301.8, 2.4)           # side groove in the band: rounded ends, clear of the band curve
RAIL_GROOVE_DEPTH = 1.2


def rail_groove_loop():
    """The band's side groove (concept units): r15's rounded slot; Y2K: a full pill (r = half its width, same box)."""
    u0, v0, u1, v1, r = RAIL_GROOVE
    if Y2K:
        return kf.pill_outline((u0 + u1) / 2, (v0 + v1) / 2, u1 - u0, v1 - v0, angle_deg=0.0, end_segments=8)
    return rounded_rect(*RAIL_GROOVE, corner=3)


# KC-1: the trigger pin moves to the KT-1 pivot (F + (-3, 16)) and the front pin row with it; heads 3.6, 0.3 proud.
TRIGGER_PIN = _f(*kf.trigger_pivot())
PINS = ((452, TRIGGER_PIN.y), (766, 292.5))
PIN_RADIUS = kf.PIN_HEAD[0] / 2 / S
PIN_SEAM, PIN_BORE = 0.05, 0.9     # r17: the pin bores' clearance round the heads and depth below the flank (mm)
TAKEDOWN_POCKET = (466, 287, 506, 298, 4.0)
TAKEDOWN_TAB = (469, 289.5, 503, 295.5, 2.5)
UV_PIVOT = Vector((680, 345))

# Half-widths (mm). Real-gun reference (G19 Gen5 and peers): frame body 24, dust cover 22,
# rail 21.2, guard 16.2, grip 30 (KG-22), magazine-well flare 32 at the cap split (K-09 exception).
W_BODY, W_BAND, W_GUARD, W_GRIP, FLARE = 12.0, 11.0, 8.1, kf.GRIP_WIDTH / 2, 1.0
W_RAIL = 10.6
GUARD_STEP = 3.0 / S              # guard root: concave ~R3 fillet from the host width down to the guard
GUARD_RAMP = 14.0                 # guard-to-grip junction: smootherstep ramp half-width (units)
H_GRIP = 28.0                     # grip ramp half-width (units); the grip swell spans ~15 mm
R_FRONT, R_BACK = kf.GRIP_R_FRONT, kf.GRIP_R_BACK   # KG-22 section corners (mm)
ROUND_SPAN = max(R_FRONT, R_BACK) / S
ROUND_ANGLES = (15.0, 30.0, 45.0, 60.0, 75.0)       # contour rows of the strap rounds (degrees round the corner)
GRIP_AXIS = Vector((-KG_DOWN.x, 0.0, -KG_DOWN.y))   # up the 22-degree grip axis
GRIP_CHART_AXIS = GRIP_AXIS.copy()                  # the grip chart's U: parallel to the straight front strap
PANEL_RAMP = kf.PANEL_WALL_RUN / S                  # the panel recess wall (45 degrees, 0.8 deep)
# Edge breaks (extent units, loss mm, round weight). KC-1 guard: the front face flat 12.5 mm across with R1.85 side
# rounds (Y2K: the molded R2.5), the bar's section bottom corners R3, the opening a 0.8 x 45-degree break.
GUARD_EDGE = (2.5 / S, 2.5, 1.0) if Y2K else (1.85 / S, 1.85, 1.0)
GUARD_BOTTOM_EDGE = (4.0 / S, 4.0, 1.0)        # r16 review: the bar's bottom edges R4 (the bar is 6.0 thick, 16.2 wide)
OPENING_EDGE = (kf.GUARD_OPENING_EDGE / S, kf.GUARD_OPENING_EDGE, 0.0)
DUST_COVER_EDGE = (2.5 / S, 2.5, 1.0, 0.0) if Y2K else (3.2, 1.0, 0.0, 0.0)   # Y2K: the molded R2.5 (r15 1.0 chamfer)
CAP_SPLIT_EDGE = (kf.CAP_SPLIT_CHAMFER / S, kf.CAP_SPLIT_CHAMFER, 0.0, 0.0)   # the frame's side of the cap seam
# The 22 mm band meets the 24 mm body along the concept's curved band line (BAND_PATH) as a soft
# sloped ledge: a smootherstep over BAND_RAMP units, sampled by three rows. Below the band the
# rail flanges are 21.2 mm and widen into the body behind the rail (RAIL_FADE, concept u).
BAND_RAMP = 3.0
RAIL_FADE = (300.0, 335.0)
GUARD_ZONE_FILLET, GRIP_ZONE_FILLET = 16.0, 24.0
GRIP_SWELL_FILLET = 45.0      # swell corner (653, 345): larger than the 28-unit ramp, so no medial-axis crease
STRAP_EXTENSION = 30.0        # virtual continuation of the strap paths past their junction ends
# Backstrap root (the web): half-step lattice (concept u0, v0, u1, v1), its rear edge 9.7 units past the backstrap
# at v 372.
_ROOT_U1 = _meet(kg_c(kf.GRIP_DEPTH, 0.0), kg_c(kf.GRIP_DEPTH, 1.0) - kg_c(kf.GRIP_DEPTH, 0.0),
                Vector((0.0, 372.0)), Vector((1.0, 0.0))).x + 9.7
ROOT_PATCH = (700.0 + _T, 332.0, _ROOT_U1, 372.0)
TRIGGER_AXIS = Vector((0.0, 0.0, -1.0))           # KT-1: the blade runs straight down from the pivot
MAG_AXIS = Vector((-math.cos(math.radians(MAG_ANGLE)), 0.0, math.sin(math.radians(MAG_ANGLE))))


def groove_intervals():
    """KG-22 backstrap grooves: kf.groove_stations('pistol') (s 44 ... 9), 2.0 wide, as concept-unit intervals along
    BACKSTRAP_RUN (which starts at the web round's tangent point)."""
    s_run = kg_ns(BACKSTRAP_RUN[0])[1]
    half = kf.GROOVES["width"] / 2
    return sorted(((s - half - s_run) / S, (s + half - s_run) / S) for s in kf.groove_stations("pistol"))


def round_loss(d, r):
    """Width loss (mm) of a circular strap round of radius r (mm) at distance d (concept units) from the strap."""
    x = d * S
    return 0.0 if x >= r else r - math.sqrt(max(0.0, r * r - (r - x) ** 2))


def strap_rows(r):
    """Contour distances (concept units) of a round's rows at ROUND_ANGLES, and its full span."""
    return [r * (1.0 - math.cos(math.radians(a))) / S for a in ROUND_ANGLES] + [r / S]


def rail_intervals():
    result = []
    for x in RAIL_SLOTS_MM:
        s = RAIL_RUN[0].x - (U0 - x / S)
        result.append((s - RAIL_SLOT_LENGTH / 2, s + RAIL_SLOT_LENGTH / 2))
    return result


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


def fillet(poly, radius, segs=8, radii=None):
    """Round every corner of a closed polygon (radius reduced where edges are short); radii maps
    (u, v) corners to their own radius."""
    out = []
    n = len(poly)
    base = radius
    base_segs = segs
    for i in range(n):
        key = (round(poly[i].x), round(poly[i].y))
        radius = (radii or {}).get(key, base)
        segs = 32 if radii and key in radii else base_segs     # fine arcs where the ramp reads them
        a, p, b = poly[i - 1], poly[i], poly[(i + 1) % n]
        d1, d2 = p - a, b - p
        l1, l2 = d1.length, d2.length
        d1, d2 = d1 / l1, d2 / l2
        turn = math.acos(max(-1.0, min(1.0, d1.dot(d2))))
        if turn < 1e-3:
            out.append(p)
            continue
        tangent = min(radius * math.tan(turn / 2), 0.45 * min(l1, l2))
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


class FrameDesign:
    def __init__(self, detail):
        self.detail = detail
        backstrap = run_points(BACKSTRAP_RUN, {c for iv in groove_intervals() for c in iv} if detail else set())
        rail = run_points(RAIL_RUN, {c for iv in rail_intervals() for c in iv} if detail else set())
        self.outline = parse_path(FRAME_PATH.format(backstrap=backstrap, rail=rail), spacing=5.0, max_straight=10.0)
        self.ccw = signed_area(self.outline) > 0
        self.opening = densify(OPENING_POINTS, 5.5)
        # Zone corners are rounded so their signed distance stays smooth inside the ramps.
        self.guard_zone = fillet(parse_path(GUARD_ZONE_PATH, max_straight=1e9), GUARD_ZONE_FILLET)
        self.grip_zone = fillet(parse_path(GRIP_ZONE_PATH, max_straight=1e9), GRIP_ZONE_FILLET,
                                radii={(653, 345): GRIP_SWELL_FILLET})
        # Strap paths (outline parts, for contours) and their distance polylines, which
        # continue straight past the junction ends so the fades never fan from an end point.
        self.front_path = parse_path(FRONT_STRAP_PATH, spacing=4.0)
        self.back_path = parse_path(BACKSTRAP_PATH, spacing=4.0)
        # The distance polylines are sampled finely: distance to a coarse polyline kinks along
        # each vertex's bisector on the concave side, which rippled the strap-round normals.
        front_fine = parse_path(FRONT_STRAP_PATH, spacing=1.0)
        back_fine = parse_path(BACKSTRAP_PATH, spacing=1.0)
        self.front = front_fine                  # r16: strap, crotch round and bar underside (no extension)
        b_start, b_next = back_fine[0], back_fine[1]
        self.back = [b_start - (b_next - b_start).normalized() * STRAP_EXTENSION] + back_fine
        self.bottom = parse_path(BOTTOM_PATH, spacing=4.0)
        self.segs = {name: segments(getattr(self, name), closed) for name, closed in (
            ("guard_zone", True), ("grip_zone", True), ("front", False), ("back", False), ("bottom", False))}
        self.band = parse_path(BAND_PATH, spacing=4.0, max_straight=5.5)
        self.band_mid = offset(self.band, BAND_RAMP / 2)
        self.band_inner = offset(self.band, BAND_RAMP)
        self.panel = kg_panel_loop()
        self.panel_inner = offset(self.panel, PANEL_RAMP)
        # KC-1 (KMR-1): the release's round land, recessed into the flank, and the ring where it meets the sculpt;
        # sampled like the button's footprint so the 2.0 mm land round the button is a regular band.
        self.spot = mag_pill(SPOT_LENGTH, SPOT_WIDTH)
        ramp = 2 * SPOT_RAMP * S
        self.spot_outer = mag_pill(SPOT_LENGTH + ramp, SPOT_WIDTH + ramp)
        self.boss_rings = [mag_pill(SPOT_WIDTH + 2 * r, SPOT_WIDTH + 2 * r) for r in (LAND_BOSS[0], LAND_BOSS[0] + LAND_BOSS[1] / 2,
                                                                                     sum(LAND_BOSS))]
        self.takedown = densify(rounded_rect(*TAKEDOWN_POCKET, corner=4), 5.5)
        self.takedown_inner = offset(self.takedown, 1.4)
        self.rail = densify(rail_groove_loop(), 5.5)
        self.rail_inner = offset(self.rail, 1.0)
        self.strip_line = parse_path(STRIP_LINE_PATH, max_straight=5.5)
        self.strip = self.strip_line + [Vector((960, 600)), Vector((960, 330))]
        for name in ("band", "panel", "takedown", "rail"):
            self.segs[name] = segments(getattr(self, name))
        self._land_level()
        self.outline_params = smooth_params([self.edge_param(p) for p in self.outline], passes=9)
        if detail:
            # r11: the wrap strip's top edge reaches the backstrap through the outline's own inset-row vertex at
            # STRIP_CROSS and leaves square to the run, so it never crosses the inset row beside one of its vertices.
            k = min(range(len(self.outline)), key=lambda i: (self.outline[i] - STRIP_CROSS).length)
            inset = offset(self.outline, [prm[0] for prm in self.outline_params])[k]
            a = next(i for i, q in enumerate(self.strip_line) if (q - _STRIP_A).length < 1e-3)
            beyond = self.outline[k] + (self.outline[k] - inset).normalized() * 3.0
            self.strip_line = [beyond, self.outline[k].copy(), inset] + self.strip_line[a:]
            self.strip = self.strip_line + [Vector((960, 600)), Vector((960, 330))]
        self.hole_params = [OPENING_EDGE] * len(self.opening)
        self._opening_row = offset(self.opening, [-prm[0] for prm in self.hole_params])   # chamfer's inner row
        self.edges = EdgeTreatment([self.outline, self.opening], [self.outline_params, self.hole_params])
        self.island, self.split_lines = self.grip_island() if detail else (None, [])
        self.grip_offset = 0.0
        self.grip_offset = self.front_strap_offset() if detail else 0.0
        self._region = {}

    def _land_level(self):
        """KMR-1: the land lies MAG_RELEASE_LAND[1] below the surrounding flank, the button's face MAG_RELEASE_PROUD above
        the land. The release sits where the grip swells out of the 24 mm frame, so the flank round it is the grip's
        flat flank (its highest point over the land) raised as a round boss where the swell falls below it."""
        global SPOT_FACE, MAG_FACE, BOSS_FACE
        ring = [MAG_CENTRE + Vector((math.cos(math.tau * k / 48), math.sin(math.tau * k / 48))) * (r / S)
                for r in (0.0, 2.0, 4.0, 5.5, 7.0) for k in range(48 if r else 1)]
        flank = min(self.sculpt(q) for q in ring)
        BOSS_FACE = round(max(self.sculpt(q) for q in ring), 3)
        SPOT_FACE = round(BOSS_FACE - kf.MAG_RELEASE_LAND[1], 3)
        MAG_FACE = SPOT_FACE + kf.MAG_RELEASE_PROUD
        print(f"Release land (KMR-1): flank {flank:.3f} .. {max(self.sculpt(q) for q in ring):.3f} mm over the land, "
              f"boss |y| {BOSS_FACE:.3f}, land |y| {SPOT_FACE:.3f}, button face |y| {MAG_FACE:.3f}")

    # ---------------------------------------------------------------- shape field

    def along(self, name, p):
        d, index, tt = nearest(p, self.segs[name])
        return d

    def fades(self, p):
        """KG-22 strap-round fades, by grip station s: the front strap's R8 is whole below the bar's crotch round and
        gone above the bar's underside (the opening's rear wall takes the opening break); the backstrap's R6 is whole
        from the web point down and fades out up the tang's underside."""
        s = kg_ns(p)[1]
        return 1.0, ease((s + 6.0) / 8.0)

    def weights(self, p):
        """Guard weight: at the front root a concave quarter round over GUARD_STEP outside the guard
        zone (tangent to the guard flank, a ledge at the host); toward the grip junction the
        smootherstep ramp of the swell. Grip weight: a smootherstep ramp."""
        sd = signed_distance(p, self.guard_zone, self.segs["guard_zone"])
        s = clamp01(-sd / GUARD_STEP)
        root = math.sqrt(max(0.0, 1.0 - s * s))
        ramp = smoother((sd + GUARD_RAMP) / (2 * GUARD_RAMP))
        eg = root + (ramp - root) * smoother((p.x - 520.0) / 40.0)
        eq = smoother((signed_distance(p, self.grip_zone, self.segs["grip_zone"]) + H_GRIP) / (2 * H_GRIP))
        # r16: the grip zone's front is the KG-22 front strap itself: the grip section is whole behind it and the guard
        # bar swells into it over GRIP_FRONT_RAMP ahead of it (the zone polygon only sets the swell from the frame above)
        eq *= smoother((kg_ns(p)[0] + GRIP_FRONT_RAMP) / GRIP_FRONT_RAMP)
        return eg, eq

    def host(self, p):
        """Width the guard and grip blend from: the 24 mm body, narrowing to the 21.2 mm rail
        ahead of RAIL_FADE (only seen below the band)."""
        if not self.detail:
            return W_BODY
        a, b = RAIL_FADE
        return W_BODY - (W_BODY - W_RAIL) * smoother((b - p.x) / (b - a))

    def base(self, p):
        eg, eq = self.weights(p)
        dk = self.along("back", p)
        db = nearest(p, self.segs["bottom"])[0]
        _, back_fade = self.fades(p)
        # KG-22 section: flat flanks at W_GRIP, circular R8 / R6 strap rounds; toward the cap split the band flares
        # (the K-09 exception) and its corners grow with it, so the strap faces keep their 14 / 18 mm flats.
        flare = FLARE * (1 - ease(db / 16))
        grip = W_GRIP + flare - round_loss(dk, R_BACK + flare) * back_fade
        n, _ = kg_ns(p)
        if n < 0.0 and (V0 - p.y) * S <= JUNCTION_TOP_Z:
            # the bar and the crotch: the bar's flank, then the straight taper to the grip's flank at the strap plane
            flank = W_GUARD + (W_GRIP - W_GUARD) * clamp01((n + JUNCTION_TAPER) / JUNCTION_TAPER)
        else:
            # One partition of unity: host (body or rail), guard and grip weights sum to one.
            host = self.host(p)
            flank = host + (W_GUARD - host) * eg * (1 - eq) + (grip - host) * eq
        return flank - self.front_round(p, flare)

    def junction_radius(self, foot):
        """The front outline's corner round at a point of it: R4 on the bar, R8 on the strap, linear in n between (round
        the crotch, whose n runs from -JUNCTION_TAPER to 0)."""
        n = kg_ns(foot)[0]
        return BAR_R + (R_FRONT - BAR_R) * clamp01((n + JUNCTION_TAPER) / JUNCTION_TAPER)

    def front_round(self, p, flare=0.0):
        """Width lost (mm) to the front outline's corner round at p (KG-22 strap, crotch and KC-1 bar)."""
        segs = self.segs["front"]
        d, index, tt = nearest(p, segs)
        a, e, _ = segs[index]
        r = self.junction_radius(a + e * tt)
        return round_loss(d, r + (flare if r >= R_FRONT - 1e-9 else 0.0))

    def field(self, p):
        w = self.base(p)
        if not self.detail:
            return w
        w -= (self.host(p) - W_BAND) * smoother(signed_distance(p, self.band, self.segs["band"]) / BAND_RAMP)
        w -= RAIL_GROOVE_DEPTH * clamp01(signed_distance(p, self.rail, self.segs["rail"]) / 1.0)
        w -= kf.PANEL_RECESS * clamp01(signed_distance(p, self.panel, self.segs["panel"]) / PANEL_RAMP)
        w -= 0.9 * clamp01(signed_distance(p, self.takedown, self.segs["takedown"]) / 1.4)
        d = spot_distance(p)
        if BOSS_FACE is not None and d * S < sum(LAND_BOSS):
            bare = self.base(p) - (self.host(p) - W_BAND) * smoother(signed_distance(p, self.band, self.segs["band"]) / BAND_RAMP)
            fall = 1.0 if d * S <= LAND_BOSS[0] else 1.0 - smoother((d * S - LAND_BOSS[0]) / LAND_BOSS[1])
            w += max(0.0, BOSS_FACE - bare) * fall
        if d < SPOT_RAMP:
            # Spot face: flat at SPOT_FACE (normal +/-Y) inside the obround, a short wall out to the sculpt.
            w = SPOT_FACE + (w - SPOT_FACE) * clamp01(d / SPOT_RAMP)
        edges = getattr(self, "edges", None)
        if edges is not None:
            # r16: where the front round meets an edge break of the outline (the bar's R4 front corner), the two are one
            # union: the frame width is the flank less the larger of them
            fr = self.front_round(p)
            if fr > 0.0:
                w += min(fr, edges.reduction(p))
        return w

    def spot_edge(self, e):
        """Flank edges between neighbouring vertices of the spot face's outline, and (r08, where the wall
        is 0.08 mm wide) of the wall's foot: hard normal splits around the flat face and its wall."""
        if not self.detail:
            return False
        pts = []
        for v in e.verts:
            if abs(v.co.y) < 1e-6:
                return False
            pts.append(Vector((U0 - v.co.x / (S * MM), V0 - v.co.z / (S * MM))))
        for level in (0.0, SPOT_RAMP):
            if all(abs(spot_distance(q) - level) < 0.05 for q in pts):
                return (pts[0] - pts[1]).length < 4.0      # neighbours along the outline, not a chord
        return False

    def tang_flat_edge(self, e):
        """r14 (F6): the tang top's flat (z -0.6, normal +Z) keeps its own normal: hard splits on its edges to any
        face that is not coplanar with it (its edge rounds and the rail's step), so no corner of the flat takes the
        round's outward normal."""
        if not self.detail or len(e.link_faces) != 2:
            return False
        z0 = -TANG_DROP * S * MM
        f0, f1 = e.link_faces
        flat = [f for f in (f0, f1) if f.normal.z > 0.99999 and all(abs(v.co.z - z0) < 1e-7 for v in f.verts)]
        return len(flat) == 1 and f0.normal.dot(f1.normal) < math.cos(math.radians(0.5))

    def taper_crease(self, e):
        """r16: the bar's taper meets the bar's flank and the grip's flank on two lines square to the bore: hard splits on
        the flank edges along them."""
        if not self.detail or abs(e.verts[0].co.y) < 1e-6 or abs(e.verts[1].co.y) < 1e-6:
            return False
        ns = [kg_ns(Vector((U0 - v.co.x / (S * MM), V0 - v.co.z / (S * MM)))) for v in e.verts]
        zs = [v.co.z / MM for v in e.verts]
        if max(zs) > JUNCTION_TOP_Z:
            return False
        # r17: through the corner round too: the flank's kink runs on across it as the rounds' mitre (r16 kept the round
        # smooth there, which drew the kink's turn into one triangle's width as a dark tick)
        return any(all(abs(n - c) < 1e-3 for n, _ in ns) for c in (-JUNCTION_TAPER, 0.0))

    def r14_sharp(self, e):
        return self.spot_edge(e) or self.tang_flat_edge(e) or self.taper_crease(e)

    def on_spot_wall(self, co):
        """Flank vertices on the spot face's edge or wall foot: their 0.08 mm wall is narrower than the
        gradient stencil, so they keep the geometric (per-fan) normals."""
        if not self.detail or abs(co.y) < 1e-6:
            return False
        q = Vector((U0 - co.x / (S * MM), V0 - co.z / (S * MM)))
        n_ = kg_ns(q)[0]
        if -JUNCTION_TAPER - 2.0 < n_ < 4.0 and co.z / MM <= JUNCTION_TOP_Z and kg_ns(q)[1] < STRAP_TANGENT_S + 8.0:
            return True       # r16: the bar's taper and crotch keep the mesh's own (flat-split) normals
        d = spot_distance(q)
        return abs(d) < 0.05 or abs(d - SPOT_RAMP) < 0.05

    def clear_of_opening(self, loop):
        """A spot-face loop outside the guard opening's 1 mm edge chamfer. A loop reaching into that chamfer
        (r07's 15 mm circle did; r08's 13.5 mm one keeps 0.5 mm clear) is cut where it crosses the chamfer's
        inner row, which then bounds the spot face (no near-tangent constraint crossings)."""
        row = self._opening_row
        inside = [contains(q, row) for q in loop]
        if not any(inside):
            return [(loop, True)]
        segs = segments(row)
        start = inside.index(True)
        n = len(loop)
        runs, run = [], []
        for i in range(n):
            a, b = loop[(start + i) % n], loop[(start + i + 1) % n]
            ia, ib = inside[(start + i) % n], inside[(start + i + 1) % n]
            if ia != ib:
                cross = None
                for s0, d, _ in segs:
                    den = (b - a).x * d.y - (b - a).y * d.x
                    if abs(den) < 1e-12:
                        continue
                    t = ((s0 - a).x * d.y - (s0 - a).y * d.x) / den
                    u = ((s0 - a).x * (b - a).y - (s0 - a).y * (b - a).x) / den
                    if 0.0 <= t <= 1.0 and 0.0 <= u <= 1.0:
                        cross = a.lerp(b, t)
                        break
                if ia:                       # leaving the chamfer: a run starts at the crossing
                    run = [cross]
                else:                        # entering the chamfer: the run ends at the crossing
                    run.append(cross)
                    runs.append((run, False))
                    run = []
            if not ib:
                run.append(b)
        return runs

    def sculpt(self, p):
        """The flank before the spot face is cut (for choosing and reporting the spot-face level)."""
        w = self.base(p)
        w -= (self.host(p) - W_BAND) * smoother(signed_distance(p, self.band, self.segs["band"]) / BAND_RAMP)
        w -= kf.PANEL_RECESS * clamp01(signed_distance(p, self.panel, self.segs["panel"]) / PANEL_RAMP)
        return w

    def frame_width(self, p):
        """Final half-width including the outline edge break."""
        return self.field(p) - self.edges.reduction(p)

    def edge_param(self, p):
        u, v = p
        if v < 267.5 or (817.0 <= u < 823.0 and v <= 270.0):
            return (1.0, 0.25, 0.0, 0.0)  # hidden top and the small tip ledges (r11: and its step down to the tang)
        # r11 (C1): the tang's top behind the slide takes the beavertail tip's break; the underside chamfer follows the
        # moved tang.
        if u > 818 and v <= BAND_LEVEL_V:
            return (1.0, 0.25, 0.0, 0.0)  # r13: tang top and the tip's upper end (the band's 0.8 mm ramp is the chamfer)
        if u > 812 + _TIP and v <= 290:
            return (3.5, 1.1, 0.0, 0.0)   # beavertail tip
        if u >= 722 + V_TANG.x and v <= 336:
            return (8.0, 2.2, 0.0, 1.0)   # broad beavertail underside chamfer (concept's light band); sharp inner edge
        n, s = kg_ns(p)
        if s > KG_SPLIT - 0.5 and -1.0 < n < kf.GRIP_DEPTH + 1.0:
            return CAP_SPLIT_EDGE         # r16: the frame's side of the heel-cap seam (the cap's 0.4 x 45 mirrors it)
        if (u >= 715 and v > 336) or (n < 2.0 and s > STRAP_TANGENT_S - 6.0) or \
                (abs((V0 - v) * S - GUARD_BOTTOM_Z) < 0.01 and (U0 - u) * S < _CROTCH[_BAR_END].x - 1e-6):
            return (1.0, 0.0, 0.0, 0.0)   # rounded straps and the bar's underside (field supplies the junction round)
        if u >= 380 and v >= 330:
            return (GUARD_BOTTOM_EDGE if v >= 440 else GUARD_EDGE) + (0.0,)   # KC-1 guard underside / front face
        return DUST_COVER_EDGE            # dust cover and nose

    # ------------------------------------------------------------ triangulation

    def feature_lines(self):
        lines = []
        if self.detail:
            for loop in (self.band, self.band_mid, self.band_inner, self.panel, self.panel_inner, self.spot,
                         self.spot_outer, self.takedown, self.takedown_inner, self.rail, self.rail_inner):
                if loop is self.spot:
                    # The button's footprint on the land: the 0.75 mm band around it triangulates between
                    # two like-sampled outlines.
                    lines.append((mag_pill(MAG_LENGTH, MAG_WIDTH, side_segments=8), True))
                    lines += self.clear_of_opening(loop)
                elif loop is self.spot_outer:
                    lines += self.clear_of_opening(loop)
                    for ring in self.boss_rings:          # r16: the release boss's flat edge and its blend
                        lines += self.clear_of_opening(ring)
                else:
                    lines.append((loop, True))
            lines.append((self.strip_line, False))
            lines += [(line, False) for line in self.split_lines]
        return lines

    def front_rows(self):
        """r17: the front outline's corner round in its own rows: at each of ROUND_ANGLES (and the tangent line) a row
        at that angle round the round's local radius junction_radius() (R8 on the strap, R4 on the bar, growing round
        the crotch), so every row lies at one angle of the swept fillet whatever its radius (r16: R8 rows everywhere,
        which put the R4 round's tangent between rows and crossed it with half-rows pruned short)."""
        src, segs = densify(self.front_path, 3.0, False), self.segs["front"]     # columns ~0.8 mm apart
        radii = [self.junction_radius(q) for q in src]
        result = []
        for f in [1.0 - math.cos(math.radians(a)) for a in ROUND_ANGLES if a >= 30.0] + [1.0]:
            dists = [r * f / S for r in radii]
            run = []
            for p, d in zip(offset(src, dists, False, self.ccw), dists):
                if nearest(p, segs)[0] >= 0.9 * d:
                    run.append(p)
                else:
                    if len(run) > 1:
                        result.append((run, False))
                    run = []
            if len(run) > 1:
                result.append((run, False))
        return result

    def strap_contours(self):
        """Contours of the strap rounds wherever the round is present (the fade zones are also
        lattice-sampled away from these lines)."""
        result = []
        for name, src, r in (("back", self.back_path, R_BACK),):
            for d in strap_rows(r):          # r16: rows at equal angles round the KG-22 corner
                for line, closed in contour(src, d, False, self.ccw):
                    run = []
                    for q in line:
                        fade = self.fades(q)[0 if name == "front" else 1]
                        if fade > 0.02:
                            run.append(q)
                        else:
                            if len(run) > 1:
                                result.append((run, False))
                            run = []
                    if len(run) > 1:
                        result.append((run, False))
        if self.detail:
            # r11 (C1): in the web, where the backstrap round fades in under the moved tang and the surface turns
            # tightest, two extra rows of the round (between the outline's inset and the 3.0 and 6.5 rows) keep the
            # flank triangles' folds under 30 degrees. Only inside the backstrap root patch.
            u0, v0, u1, v1 = ROOT_PATCH
            for d in (1.9, 4.6):
                for line, _ in contour(self.back_path, d, False, self.ccw):
                    run = []
                    for q in line + [None]:
                        if q is not None and u0 < q.x < u1 and v0 < q.y < v1:
                            run.append(q)
                        else:
                            if len(run) > 1:
                                result.append((run, False))
                            run = []
        for d in (4.0, 9.0, 16.0):
            result += contour(self.bottom, d, False, self.ccw)
        return result + self.root_contours()

    def taper_creases(self):
        """r16: the bar's taper creases (n = -JUNCTION_TAPER, where the taper leaves the bar's flank, and the strap plane
        n = 0, where it meets the grip's) and the taper's middle line, from the opening down to the outline. r17: each
        ends on the outline itself (the n = 0 line at the strap's tangent point, the others where they cross it), so the
        kink is a constraint right through the corner round (r16 stopped them 0.44 short, and the triangles there
        straddled the kink)."""
        result = []
        inside = lambda q: contains(q, self.outline) and not contains(q, self._opening_row)
        self._outline_segs = segments(self.outline)
        for n in (-JUNCTION_TAPER, -JUNCTION_TAPER / 2, 0.0):
            end = _c(*_CROTCH[1]) if n == 0.0 else None
            s_end = STRAP_TANGENT_S if n == 0.0 else STRAP_TANGENT_S + 2.0
            run, prev = [], None
            for i in range(61):
                q = kg_c(n, -2.0 + (s_end + 2.0) * i / 60)
                if (V0 - q.y) * S > JUNCTION_TOP_Z + 2.0:
                    continue
                if end is not None and i == 60:
                    run.append(end)
                    break
                if inside(q) and (n != -JUNCTION_TAPER / 2 or self.front_round(q) <= 0.0):
                    run.append(q)              # (the middle line, no kink, stays on the flat taper)
                elif n != -JUNCTION_TAPER / 2 and run and contains(prev, self.outline) and not contains(q, self.outline):
                    a, b = prev, q                    # the outline crossing (40 halvings; Vector is float32)
                    for _ in range(40):
                        m = (a + b) / 2
                        a, b = (m, b) if contains(m, self.outline) else (a, m)
                    _, index, tt = nearest(b, self._outline_segs)
                    sa_, sd_, _ = self._outline_segs[index]
                    run.append(sa_ + sd_ * tt)               # on the outline's edge
                    break
                elif len(run) > 1:
                    result.append((run, False))
                    run = []
                else:
                    run = []
                prev = q
            if len(run) > 1:
                result.append((run, False))
        return result

    def root_contours(self):
        """Rows of the guard's front-root fillet (equal 22.5-degree steps of the quarter round),
        clipped to the material ahead of the grip junction."""
        def clip(lines, keep):
            out = []
            for line, _ in lines:
                run = []
                for q in line + [None]:
                    if q is not None and keep(q) and contains(q, self.outline) and not contains(q, self.opening):
                        run.append(q)
                    else:
                        if len(run) > 1:
                            out.append((densify(run, 4.0, False), False))
                        run = []
            return out

        zone = densify(self.guard_zone, 3.0)
        rows = []
        for s in (0.0, 0.383, 0.707, 0.924, 1.0):
            rows += clip(contour(zone, -s * GUARD_STEP, True), lambda q: q.x < 515)
        return rows

    def pin_pockets(self):
        """r17: the frame's bores for the KC-1 pin heads, PIN_SEAM wider than the heads and PIN_BORE deep, so no flank
        face lies under a head (r16: the flank ran on under the 0.3-proud heads)."""
        return [(circle(u, v, PIN_RADIUS + PIN_SEAM / S, 24), PIN_BORE, SHADOW) for u, v in PINS + (tuple(TRIGGER_PIN),)]

    def constraints(self):
        """Feature loops, split lines, strap and flare contours (pruned where they crowd)."""
        features = self.feature_lines() + [(loop, True) for loop, _, _ in self.pin_pockets()]
        insets = [(offset(self.outline, [prm[0] for prm in self.outline_params]), True),
                  (offset(self.opening, [-prm[0] for prm in self.hole_params]), True)]
        rows = round_rows(self.outline, self.outline_params) + round_rows(self.opening, self.hole_params, True)
        rim = insets + rows + [(self.outline, True), (self.opening, True)]
        strap = prune(self.strap_contours(), SegmentGrid(features + rim), 1.6)
        # r17: the front round's rows keep to their own spacing: pruned only where they come within 0.6 of the rim (the
        # outline's 1-unit inset is the round's first row; r16 pruned them at 1.6, which took the R4 round's first rows)
        strap += prune(self.front_rows(), SegmentGrid(features + rim), 0.6)
        if self.detail:
            strap += self.taper_creases()
        self._feature_grid = SegmentGrid(features + strap)
        self._rim_grid = SegmentGrid(rim)
        return features + strap

    def lattice(self):
        """Steiner points on a ~1.5 mm grip-axis lattice over the guard and grip ramps,
        extended two steps past the ramp ends and graded to ~3 mm beyond, plus the
        strap-fade zones; dense enough that interpolated normals follow the field."""
        a = Vector((-GRIP_AXIS.x, -GRIP_AXIS.z)).normalized()
        b = Vector((-a.y, a.x))
        step = 1.5 / S
        margin = 2 * step
        ring = 3.0 / S
        origin = Vector((620, 380))
        points = []
        in_root = lambda q: ROOT_PATCH[0] < q.x < ROOT_PATCH[2] and ROOT_PATCH[1] < q.y < ROOT_PATCH[3]
        for i in range(-80, 81):
            for j in range(-80, 81):
                p = origin + a * (i * step) + b * ((j + 0.5 * (i % 2)) * step)
                if not (140 < p.x < 900 and 255 < p.y < 600):
                    continue
                if not contains(p, self.outline) or contains(p, self.opening):
                    continue
                sdg = signed_distance(p, self.guard_zone, self.segs["guard_zone"])
                sg = max(0.0, -sdg - GUARD_STEP, sdg)     # distance from the guard fillet band
                if p.x > 515:
                    sg = min(sg, max(0.0, abs(sdg) - GUARD_RAMP))
                else:
                    sg = 1e9          # the front-root fillet is sampled by its own rows
                sq = abs(signed_distance(p, self.grip_zone, self.segs["grip_zone"]))
                df, dk = self.along("front", p), self.along("back", p)
                ff, bf = self.fades(p)
                sf_, sk_ = R_FRONT / S + 1, R_BACK / S + 1      # r16: each strap's own KG-22 round span
                if (df < sf_ and ff >= 0.95) or (dk < sk_ and bf >= 0.95):
                    continue
                if nearest(p, self.segs["bottom"])[0] < 17:
                    continue
                strap_fade = (df < sf_ and 0 < ff < 0.95) or (dk < sk_ and 0 < bf < 0.95)
                n_, s_ = kg_ns(p)
                swell = -GRIP_FRONT_RAMP - 3.0 < n_ < 3.0 and -25.0 < s_ < STRAP_TANGENT_S + 6.0   # r16: bar into grip
                boss = spot_distance(p) * S < sum(LAND_BOSS) + 1.0                                   # r16: release boss
                core = sg <= margin or sq <= H_GRIP + margin or strap_fade or swell or boss
                graded = (sg <= margin + ring or sq <= H_GRIP + margin + ring) and i % 2 == 0 and j % 2 == 0
                if not (core or graded):
                    continue
                if self._feature_grid.clearance(p, 1.2) < 1.2 or self._rim_grid.clearance(p, 2.0) < 2.0:
                    continue
                if in_root(p) or spot_distance(p) < 0.0 or (-JUNCTION_TAPER - 2.0 < n_ < 4.0
                                                                and (V0 - p.y) * S <= JUNCTION_TOP_Z
                                                                and s_ < STRAP_TANGENT_S + 8.0):
                    continue        # the flat spot face is triangulated from its outline alone
                points.append(p)
        # r16: the bar's junction with the front strap (taper and crotch round): a half-step lattice.
        def in_junction(q):
            n_, s_ = kg_ns(q)
            return (-JUNCTION_TAPER - 2.0 < n_ < 4.0 and (V0 - q.y) * S <= JUNCTION_TOP_Z
                    and s_ < STRAP_TANGENT_S + 8.0)
        for i in range(-160, 161):
            for j in range(-160, 161):
                p = origin + a * (i * step / 2) + b * ((j + 0.5 * (i % 2)) * step / 2)
                if not in_junction(p) or not contains(p, self.outline) or contains(p, self.opening):
                    continue
                if self._feature_grid.clearance(p, 0.9) < 0.9 or self._rim_grid.clearance(p, 1.2) < 1.2:
                    continue
                points.append(p)
        # Backstrap root, where the strap round fades in under the beavertail: a half-step lattice.
        for i in range(-160, 161):
            for j in range(-160, 161):
                p = origin + a * (i * step / 2) + b * ((j + 0.5 * (i % 2)) * step / 2)
                if not in_root(p) or not contains(p, self.outline):
                    continue
                if self._feature_grid.clearance(p, 0.9) < 0.9 or self._rim_grid.clearance(p, 1.5) < 1.5:
                    continue
                points.append(p)
        return points

    # ---------------------------------------------------------------------- UVs

    def grip_island(self):
        """Grip chart region, bounded by the guard opening's rear wall (the front strap continued, KC-1), the release
        land's outer ring, the grip-panel top border and the strip line; short split lines cross smooth polymer from
        the rear wall to the ring, from the ring to the panel, from the panel to the strip and, along the front strap's
        line, from the opening's bottom-rear corner to the bar's crotch round (r16)."""
        mo, po = self.spot_outer, self.panel

        def path(loop, i0, i1, prefer_low):
            n = len(loop)
            fwd = [loop[(i0 + k) % n] for k in range((i1 - i0) % n + 1)]
            bwd = [loop[(i0 - k) % n] for k in range((i0 - i1) % n + 1)]
            mean = lambda pts: sum(q.y for q in pts) / len(pts)
            return max((fwd, bwd), key=mean) if prefer_low else min((fwd, bwd), key=mean)

        m1 = min(range(len(mo)), key=lambda k: kg_ns(mo[k])[0])                       # the ring's front point
        junction = min(self.opening, key=lambda q: (q - mo[m1]).length)               # on the opening's rear wall
        p1 = min(range(len(po)), key=lambda k: min((po[k] - q).length for q in mo))   # the panel's relief
        m2 = min(range(len(mo)), key=lambda k: (mo[k] - po[p1]).length)
        p2 = min(range(len(po)), key=lambda k: (po[k] - kg_c(kf.GRIP_DEPTH - kf.PANEL_REAR_BORDER, _STRIP_TOP_S)).length)
        cut = min(range(len(self.strip_line)), key=lambda k: (self.strip_line[k] - _STRIP_A).length)
        strip_part = self.strip_line[:cut + 1][::-1]
        mo_path = path(mo, m1, m2, True)
        po_path = path(po, p1, p2, False)
        k1 = min(self.opening, key=lambda q: (q - kg_c(0.0, 1.5)).length)            # rear wall, above the R5 corner
        k2 = min(self.outline, key=lambda q: (q - kg_c(0.0, STRAP_TANGENT_S - 3.0)).length)   # in the crotch round
        rear_wall = [q for q in self.opening if abs(kg_ns(q)[0]) < 0.3 and kg_ns(k1)[1] >= kg_ns(q)[1] >= kg_ns(junction)[1]]
        rear_wall.sort(key=lambda q: -kg_ns(q)[1])
        polygon = [junction] + mo_path + po_path + strip_part + [
            Vector((960, 330)), Vector((960, 700)), kg_c(-3.0, 90.0), k2, k1] + rear_wall[1:-1]
        lines = [densify([junction, mo[m1]], 5.5, False), densify([mo[m2], po[p1]], 5.5, False),
                 densify([po[p2], strip_part[0]], 5.5, False), densify([k1, k2], 5.5, False)]
        return polygon, lines

    def run_coords(self, p):
        """Arc position (mm) along the backstrap run, ends extended, and the foot point."""
        best, s0 = None, 0.0
        last = len(BACKSTRAP_RUN) - 2
        for index, (a, b) in enumerate(zip(BACKSTRAP_RUN, BACKSTRAP_RUN[1:])):
            d = b - a
            tt = (p - a).dot(d) / d.length_squared
            if index > 0:
                tt = max(tt, 0.0)
            if index < last:
                tt = min(tt, 1.0)
            foot = a + d * tt
            dist = (p - foot).length
            if best is None or dist < best[0]:
                best = (dist, (s0 + tt * d.length) * S, foot)
            s0 += d.length
        return best[1], best[2]

    def body_uv(self, p, side):
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        return (x, -side * z)

    def grip_uv(self, p, side):
        x, z = (U0 - p.x) * S, (V0 - p.y) * S
        gx, gz = GRIP_CHART_AXIS.x, GRIP_CHART_AXIS.z
        u, v = gx * x + gz * z, gz * x - gx * z
        return (u, v) if side > 0 else (u, self.grip_offset - v)

    def backstrap_uv(self, p, side):
        """One metric chart over the backstrap wall and its wrap strips: U along the run,
        V the signed arc length around the section (wall V = y)."""
        s_mm, foot = self.run_coords(p)
        w0 = self.frame_width(foot)
        arc, last_q, last_w = 0.0, foot, w0
        for k in range(1, 7):
            q = foot.lerp(p, k / 6)
            w = self.frame_width(q)
            arc += math.hypot((q - last_q).length * S, w - last_w)
            last_q, last_w = q, w
        return (s_mm, side * (w0 + arc))

    def front_strap_offset(self):
        """-y grip-chart offset making the front strap's two unfolded halves meet."""
        index = min(range(len(self.outline)), key=lambda k: (self.outline[k] - kg_c(0.0, 30.0)).length)
        p = self.outline[index]
        inward = inward_normals(self.outline)[index].normalized()
        a, b = Vector(self.grip_uv(p, 1)), Vector(self.grip_uv(p - inward * 0.5, 1))
        direction = (b - a).normalized()
        return 2 * (a.y + self.frame_width(p) * direction.y)

    def region(self, c):
        key = (round(c.x, 3), round(c.y, 3))
        found = self._region.get(key)
        if found is None:
            if not self.detail:
                found = "body"
            elif contains(c, self.strip) and not contains(c, self.panel):
                found = "strip"
            elif contains(c, self.island):
                found = "grip"
            else:
                found = "body"
            self._region[key] = found
        return found

    def flank_uv(self, p, side, centre=None):
        """Fold-free flank charts: planar body (U along X), planar grip (U along the front
        strap) and the backstrap wrap; the turn falls on feature lines, not across the swell."""
        kind = self.region(centre if centre is not None else p)
        if kind == "strip":
            return self.backstrap_uv(p, side)
        if kind == "grip":
            return self.grip_uv(p, side)
        uv = self.body_uv(p, side)
        if centre is not None and centre.x < 515:
            # Front-root fillet faces: unfold across the quarter round (the seam falls on the
            # sharp ledge row at its outer end).
            if -GUARD_STEP < signed_distance(centre, self.guard_zone, self.segs["guard_zone"]) < 0:
                dist, index, tt = nearest(p, self.segs["guard_zone"])
                if not contains(p, self.guard_zone) and dist > 1e-6:
                    a, d, _ = self.segs["guard_zone"][index]
                    away = (p - (a + d * tt)).normalized()
                    s = min(1.0, dist / GUARD_STEP)
                    delta = self.host(p) - W_GUARD
                    full = profile_extra(0.0, GUARD_STEP * S, delta)
                    rest = profile_extra(s, GUARD_STEP * S, delta)
                    j = Vector(self.body_uv(p + away * 0.05, side)) - Vector(uv)
                    uv = tuple(Vector(uv) + j.normalized() * (full - rest))
        if self.detail and centre is not None and 0.0 < spot_distance(centre) < SPOT_RAMP:
            # Spot-face wall faces: unfold the wall's height outward so its texels keep their size
            # (the seam falls on the wall's outer edge, which is a crease wherever the wall is tall).
            radial = p - spot_foot(p)
            d = spot_distance(p)
            if d > 1e-6:
                extra = math.hypot(d * S, self.field(p) - SPOT_FACE) - d * S
                j = Vector(self.body_uv(p + radial.normalized() * 0.05, side)) - Vector(uv)
                uv = tuple(Vector(uv) + j.normalized() * extra)
        return uv

    def wall_chart(self, mid):
        if self.detail and run_param(mid, BACKSTRAP_RUN) is not None:
            return lambda q, y: (self.run_coords(q)[0], y)
        return None

    def side_material(self, c):
        if not self.detail:
            return POLY
        if contains(c, self.panel_inner):
            return GRIP
        if contains(c, self.strip) and not contains(c, self.panel):
            return GRIP
        if contains(c, self.band_inner):
            return BAND
        return POLY

    def wall_material(self, mid):
        if self.detail and mid.y < 270.0 and 825.0 < mid.x < 825.0 + _TIP:
            return GRIP                   # r13: the tang's top behind the slide in the dotted grip finish
        return GRIP if self.detail and run_param(mid, BACKSTRAP_RUN) is not None else POLY

    # ------------------------------------------------------------ r11 magazine well

    def wall_hole(self, p):
        """The well's openings in the outer wall: the bottom (on the base datum) and the hidden top (under the slide)."""
        if not self.detail:
            return None
        for (a, b), half in ((WELL_BOTTOM, WELL_HALF_LOW), (WELL_TOP, WELL_HALF_HIGH)):
            d = b - a
            t = (p - a).dot(d) / d.length_squared
            if -1e-6 <= t <= 1.0 + 1e-6 and (a + d * t - p).length < 1e-3:
                return half
        return None

    def well_faces(self, mesh, hole_points):
        """The magazine well: front and rear walls parallel to the grip axis, side walls at +/-WELL_HALF_LOW below a
        horizontal step and +/-WELL_HALF_HIGH above it, closing the shell between the two wall openings. Dark recess
        finish; UVs in millimetres (side walls U along the grip axis, front/rear walls and steps U along their run)."""
        lo, hi = WELL_HALF_LOW, WELL_HALF_HIGH
        bottom = sorted(hole_points[lo], key=lambda q: q.x)          # front (small u) to rear
        top = sorted(hole_points[hi], key=lambda q: q.x)
        bf, br, tf, tr = bottom[0], bottom[-1], top[0], top[-1]
        fs, rs = WELL_STEP
        down = Vector((-GRIP_DOWN.x, -GRIP_DOWN.y))                    # world (x, z) direction down the axis
        back = Vector((-GRIP_BACK.x, -GRIP_BACK.y))

        def side_uv(q):
            x, z = (U0 - q.x) * S, (V0 - q.y) * S
            return Vector((x, z)).dot(down), Vector((x, z)).dot(back)

        # r14 (F1): the walls take the polymer-band finish from the mouth up to WELL_SHADOW_Z, past the catch windows;
        # only the last few millimetres under the slide stay recess-shadow. The front and rear walls carry two recessed
        # molded reliefs each (none on the side walls: 0.65-0.70 mm of frame behind the catch window, C2).
        zv = V0 - WELL_SHADOW_Z / S                                    # concept v of the finish line
        fz, rz = _at_v(WELL_FRONT, zv), _at_v(WELL_REAR, zv)
        for qb, qs, qz, qt, sgn in ((bf, fs, fz, tf, -1.0), (br, rs, rz, tr, 1.0)):   # front and rear walls
            along = lambda q, qb=qb: (q - qb).dot(GRIP_DOWN) * S

            def to3d(p, d, qb=qb, sgn=sgn):                          # wall (along, y) mm, d into the frame
                return world(*(qb + GRIP_DOWN * (p.x / S) + GRIP_BACK * (sgn * d / S)), p.y)
            ring = [(qb, -lo), (qb, 0.0), (qb, lo), (qs, lo), (qs, hi), (qz, hi), (qz, 0.0), (qz, -hi), (qs, -hi),
                    (qs, -lo)]
            flat = [Vector((along(q), y)) for q, y in ring]
            a0, a1 = along(qs) + WELL_RELIEF[2], -WELL_RELIEF[3]
            reliefs = [stadium(a0, a1, yc, WELL_RELIEF[1], 6, max_len=6.0) for yc in (-WELL_RELIEF[0], WELL_RELIEF[0])]
            pts3 = [world(*q, y) for q, y in ring] + [to3d(p, 0.0) for r_ in reliefs for p in r_]
            flat2 = flat + [p for r_ in reliefs for p in r_]
            for ids in cdt_index([flat] + reliefs):
                mesh.face([pts3[i] for i in ids], BAND, [tuple(flat2[i]) for i in ids])
            for r_ in reliefs:
                recess(mesh, [(r_, 0.0, BAND), (r_, WELL_RELIEF[4], BAND)], to3d, BAND)
            ring = [(qz, -hi), (qz, 0.0), (qz, hi), (qt, hi), (qt, 0.0), (qt, -hi)]
            flat = [Vector((along(q), y)) for q, y in ring]
            for ids in cdt_index([flat]):
                mesh.face([world(*ring[i][0], ring[i][1]) for i in ids], SHADOW, [tuple(flat[i]) for i in ids])
        for side in (1, -1):
            lower = bottom + [rs, fs]                                   # front -> rear along the bottom, up, across
            mid = [fs, rs, rz, fz]
            upper = [fz, rz, tr] + top[::-1][1:-1] + [tf]
            win = catch_window_loop()                                   # r13: the catch's window (concept units)
            for ids in cdt_index([lower, win]):
                mesh.face([world(*(lower + win)[i], side * lo) for i in ids], BAND, [side_uv((lower + win)[i]) for i in ids])
            for ids in cdt_index([mid]):
                mesh.face([world(*mid[i], side * hi) for i in ids], BAND, [side_uv(mid[i]) for i in ids])
            for ids in cdt_index([upper]):
                mesh.face([world(*upper[i], side * hi) for i in ids], SHADOW, [side_uv(upper[i]) for i in ids])
            deep = side * (lo + CATCH_WINDOW_DEPTH)
            sw = arc_lengths(win, S)
            for k in range(len(win)):
                j = (k + 1) % len(win)
                mesh.face([world(*win[k], side * lo), world(*win[j], side * lo), world(*win[j], deep), world(*win[k], deep)],
                          SHADOW, [(sw[k], 0.0), (sw[k + 1], 0.0), (sw[k + 1], CATCH_WINDOW_DEPTH), (sw[k], CATCH_WINDOW_DEPTH)])
            for ids in cdt_index([win]):
                mesh.face([world(*win[i], deep) for i in ids], SHADOW, [side_uv(win[i]) for i in ids])
            run = (rs - fs).length * S
            mesh.face([world(*fs, side * hi), world(*rs, side * hi), world(*rs, side * lo), world(*fs, side * lo)],
                      SHADOW, [(0.0, hi), (run, hi), (run, lo), (0.0, lo)])


def catch_window_loop(grow=0.0):
    """r13: the catch's window in the well's side walls, a rounded rectangle along the grip axis (concept units)."""
    nc, sc, wn, ws = CATCH_WINDOW[:4]
    loop = rr_loop(sc - ws / 2 - grow, sc + ws / 2 + grow, wn / 2 + grow, 0.5, k=3, split=(5, 3))   # x: s, y: n - nc
    out = []
    for q in loop:
        w = grip_world(nc + q.y, q.x)
        out.append(Vector((U0 - w.x / S, V0 - w.y / S)))
    return out


# ------------------------------------------------------------ the magazine catch's tooth
# r16 (KC-1): the release is a round push button (KMR-1). r15's rocker (the pill and its tooth as one part on a pin
# ahead of the well) cannot carry a round button centred behind that pin, so the catch is r14's again: a metal tooth
# standing in each side wall's catch window, held in the magazine's notch, withdrawn by the hidden catch the buttons
# push (not modeled). The tooth keeps r15's outline, holding face and 45-degree lead-in in the magazine frame.


def grip_concept(n, s):
    """r15: concept point of grip coordinates (n, s)."""
    w = grip_world(n, s)
    return Vector((U0 - w.x / S, V0 - w.y / S))


def grip_ns(p):
    """r15: grip coordinates (n, s) of a concept point."""
    w = Vector(((U0 - p.x) * S, (V0 - p.y) * S)) - grip_world(0.0, 0.0)
    return w.dot(world_dir(GRIP_BACK).normalized()), w.dot(world_dir(GRIP_DOWN).normalized())


def tooth_outline_ns():
    """r15: the catch tooth's outline in grip coordinates (n, s): a rectangle with front corners R TOOTH_R[0] and rear
    corners R TOOTH_R[1] (four segments each), from the front-top corner round the top (the holding face) and the rear."""
    (nf, nr), (st, sb), (rf, rr) = TOOTH_N, TOOTH_S, TOOTH_R
    pts = []
    for cx, cy, a0, rc in ((nf + rf, st + rf, 180.0, rf), (nr - rr, st + rr, 270.0, rr), (nr - rr, sb - rr, 0.0, rr),
                           (nf + rf, sb - rf, 90.0, rf)):
        pts += [(cx + rc * math.cos(math.radians(a0 + 22.5 * i)), cy + rc * math.sin(math.radians(a0 + 22.5 * i)))
                for i in range(5)]
    return pts


def tooth_ramp_s():
    """r15: grip station where the tooth's 45-degree lead-in ramp starts (it ends on the well wall's plane at TOOTH_S[1])."""
    return TOOTH_S[1] - (WELL_HALF_LOW - TOOTH_FACE_Y)



def r11_changed_region(co):
    """The r11 change boxes (metres): the grip back (C1, behind x -44.9 mm below the parting line) and the muzzle end
    (C1b, ahead of x +52 mm). Inside them no smooth shading normal is shared across a fold over 30 degrees."""
    return (co.x < -0.0449 and co.z < 0.0) or co.x > 0.052


def r12_flat_region(co):
    """r12 (T1): the dust cover's C1b box (metres, ahead of x +52 mm), where flat flank corners take the face
    normal."""
    return co.x > 0.052


def build_frame(design, collection, palette):
    sets = []
    if design.detail:
        sets.append(groove_set(BACKSTRAP_RUN, groove_intervals(), kf.GROOVES["half_span"], kf.GROOVES["depth"] / S))
        sets.append(groove_set(RAIL_RUN, rail_intervals(), RAIL_SLOT_SPAN, RAIL_SLOT_DEPTH, SHADOW))
    lines = design.constraints()
    steiner = design.lattice()
    print(f"Frame lattice: {len(steiner)} Steiner points, {len(lines)} constraint lines")
    obj, _, _ = slab("Frame, trigger guard and grip · continuous molded polymer", design.outline,
                     [design.opening], [design.outline_params, design.hole_params], design.field,
                     lines, collection, palette, design.side_material, design.wall_material,
                     design.flank_uv, steiner, sets,
                     axis=lambda c: GRIP_AXIS if c.z < -0.03 and c.x < -0.012 else X_AXIS,
                     wall_chart=design.wall_chart, unfold_rounds=True, sharp_extra=design.r14_sharp,
                     keep_normals=design.on_spot_wall,
                     wall_hole=design.wall_hole if design.detail else None,
                     extra=design.well_faces if design.detail else None,
                     fold_region=r11_changed_region if design.detail else None,
                     flat_region=r12_flat_region if design.detail else None, pockets=design.pin_pockets())
    return obj


# ------------------------------------------------------------- the upper housing

def shift_u(text, du):
    """An absolute M/L/H/V/Q/Z path moved du concept units along u (r11 C1b)."""
    out, nums, cmd = [], [], None
    for token in re.findall(r"[A-Za-z]|-?[0-9.]+", text):
        if token.isalpha():
            cmd = token
            out.append(token)
            continue
        value = float(token)
        if cmd == "H" or (cmd in "MLQ" and len(nums) % 2 == 0):
            value += du
        if cmd in "MLQ":
            nums.append(value)
        out.append(f"{value:.4f}")
    return " ".join(out)


# r11 (C1b): the slide is 9 mm shorter at the muzzle end (183.3 -> 174.3 mm, G19 length); its front moves back.
U_FRONT, U_REAR, V_TOP = 151.0 + C1B_DU, 825.0, 166.0
X_FRONT, X_REAR = (U0 - U_FRONT) * S, (U0 - U_REAR) * S
H_UPPER = (V0 - V_TOP) * S
W_UPPER = 12.75
END_BREAK = 0.8
SPLIT_SLOTS = (163.5 + C1B_DU, 806.5)      # side-only panel split slots (front wall, concept u); r11 front one moved
SPLIT_WIDTH, SPLIT_DEPTH = 1.2 / S, 0.4
SERRATION_ANGLE = 21.2       # K09-P9: both walls of every serration, degrees from vertical


def serration_path():
    """The concept slot (M0 0H8Q10 0 11 3L24 35Q25 37 23 39L19 42H14Q12 42 11 39L-2 3Q-3 0 0 0Z) with
    both walls turned about their midpoints, (17.5, 19) and (4.5, 21), to SERRATION_ANGLE. The corner
    rounds keep the concept's construction: each control point sits where the two edges meet."""
    k = math.tan(math.radians(SERRATION_ANGLE))
    rear = lambda v: 17.5 + (v - 19.0) * k
    front = lambda v: 4.5 + (v - 21.0) * k
    vc = (57.5 + 19.0 * k) / (k + 4.0 / 3.0)       # rear wall meets the bottom diagonal (23,39)-(19,42)
    f = lambda a: f"{a:.4f}"
    return (f"M{f(front(0) + 3)} 0H{f(rear(0) - 2)}Q{f(rear(0))} 0 {f(rear(3))} 3L{f(rear(35))} 35"
            f"Q{f(rear(vc))} {f(vc)} 23 39L19 42H{f(front(42) + 2)}Q{f(front(42))} 42 {f(front(39))} 39"
            f"L{f(front(3))} 3Q{f(front(0))} 0 {f(front(0) + 3)} 0Z")


SERRATION_PATH = serration_path()
SERRATION_AXIS = Vector((math.tan(math.radians(SERRATION_ANGLE)), 1.0))     # along the walls (concept u, v)
# r11 (C1b): the front serrations sat in the removed 9 mm; the group moves back with the muzzle face, keeping its
# 21-unit (5.71 mm) pitch, its 21.2-degree walls and its 8.3 mm margin to the slide's front end.
FRONT_SERRATIONS = tuple(u + C1B_DU for u in (182, 203, 224, 245))
REAR_SERRATIONS = (673, 694, 715, 736, 757)
SERRATION_DEPTH, SERRATION_RIM = 1.8, 0.35
CUTOUT = (460, 205, 514, 229, 6)
UPPER_BAYS = (172 + C1B_DU, 275 + C1B_DU, 360 + C1B_DU, 422, 556, 610, 666, 790)  # flat-panel bay lines between features
# K09-P1 right ejection port: the opening (the stepped rim's inner edge) spans x -3.2...+28.8 from z +10.8
# up through the top-right chamfer. r06 rim style: a 0.33 mm step 0.5 mm deep, a 0.76 mm ledge, then the
# dark window 1.09 mm inside the outline. The window's floor plane sits 4.5 mm in, so the opening breaks
# 2.5 mm into the top face.
PORT_RIM_X, PORT_RIM_Z = (-3.2, 28.8), 10.8
PORT_STEP, PORT_LEDGE, PORT_WINDOW = 1.2 * S, 0.5, 4.0 * S
PORT_FLOOR = 8.25                 # window floor |y| (mm)
PORT_RADIUS = 8.0 * S             # outline corner radius (2.18 mm), as r06
# K09-P5 slide-lock notch in each lower slide edge at battery: x +3...+9, 2.5 mm tall, 1.5 mm deep.
# r17: the notch's inner wall stands clear of the frame's band (y 11.0) that rises 0.68 into it: 0.5 outside it
# (standard, 0.25 into the bottom flat) or 0.45 inside it (Y2K, whose notch wall may not pass its bottom round's
# tangent); r16: 11.25, 0.25 outside the band
NOTCH_X, NOTCH_Z, NOTCH_Y = (3.0, 9.0), 2.5, (10.55 if Y2K else 11.5)
# K09-P6 rear cover plate and indicator slot/lens centred on the striker axis (the bore, z +16.8).
REAR_PLATE = (-7.5, 16.8 - 6.0, 7.5, 16.8 + 6.0, 1.6)
INDICATOR = (0.0, 16.8)                                 # r16 (KC-1): the lens centre on the striker axis (y, z)


def indicator_loop(grow=0.0):
    """KC-1 status lens: a full pill INDICATOR_LENS long and wide (r 1.1), grown by grow (its slot: 0.15)."""
    length, width, _ = kf.INDICATOR_LENS
    return kf.pill_outline(*INDICATOR, length + 2 * grow, width + 2 * grow, angle_deg=0.0, end_segments=8)
MUZZLE_RECESS = (-7.5, 3.5, 7.5, 23.5, 3.0)            # y0, z0, y1, z1, radius (mm)
MUZZLE_RECESS_DEPTH = 1.5
BORE_Z, BORE_POCKET_R, ROD_Z, ROD_POCKET_R = 16.8, 5.8, 7.4, 2.9


def profile(inset=0.0, chamfer=(2.0, 1.4)):
    """Upper cross-section (y, z) in mm: broad top break, smaller bottom break. r13: chamfer = the top break (y, z);
    the rear end uses REAR_CHAMFER."""
    w, h = W_UPPER, H_UPPER
    cy, cz = chamfer
    ring = [Vector(p) for p in ((-w + 1.0, 0), (w - 1.0, 0), (w, 1.6), (w, h - cz),
                                (w - cy, h), (-w + cy, h), (-w, h - cz), (-w, 1.6))]
    return offset(ring, inset) if inset else ring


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


def serration(x0):
    pts = parse_path(SERRATION_PATH, spacing=2.2)
    return [Vector((p.x + x0, p.y + 198)) for p in pts]


# Y2K pills (kf.pill_outline, concept units): the slanted serrations become upright pills of their wall-to-wall width
# at the same centres (the old outline's area centroid) and open area; the cutout a horizontal pill of its box; the
# split slots keep their width with full round ends.
SERRATION_PILL = kf.pill_for_slot(3.5, 11.4)              # (length, width) mm: 12.15 x 3.5


def _centroid(loop):
    a = signed_area(loop)
    cx = sum((p.x + q.x) * (p.x * q.y - q.x * p.y) for p, q in zip(loop, loop[1:] + loop[:1])) / (6 * a)
    cy = sum((p.y + q.y) * (p.x * q.y - q.x * p.y) for p, q in zip(loop, loop[1:] + loop[:1])) / (6 * a)
    return cx, cy


def serration_y2k(x0):
    cx, cy = _centroid(serration(x0))
    length, width = SERRATION_PILL
    return kf.pill_outline(cx, cy, length / S, width / S, angle_deg=90.0, end_segments=8, max_len=2.2)


def cutout_loop():
    u0, v0, u1, v1, r = CUTOUT
    if Y2K:
        return kf.pill_outline((u0 + u1) / 2, (v0 + v1) / 2, u1 - u0, v1 - v0, angle_deg=0.0, end_segments=10, max_len=5.0)
    return rounded_rect(*CUTOUT, corner=4)


def split_slot(u):
    v0, v1 = V0 - (H_UPPER - (Y2K_TOP_R + 0.4 if Y2K else 1.8)) / S, V0 - 2.0 / S   # Y2K: below the R3.0 round
    if Y2K:
        return kf.pill_outline(u + SPLIT_WIDTH / 2, (v0 + v1) / 2, v1 - v0, SPLIT_WIDTH, angle_deg=90.0, end_segments=6)
    return rounded_rect(u, v0, u + SPLIT_WIDTH, v1, 1.2, corner=3)


def recess(mesh, stages, to3d, floor_mat, holes=(), floor=True):
    """Connect offset loops at increasing depth; stages = [(loop, depth, material)].

    Walls carry UVs of loop arc length by depth; flat ledges and floors use the
    mesh's planar projection. r13: floor=False leaves the last loop open (its floor is built by the caller).
    """
    s = arc_lengths(stages[0][0])
    for (la, da, ma), (lb, db, _) in zip(stages, stages[1:]):
        n = len(la)
        for k in range(n):
            j = (k + 1) % n
            uvs = None if abs(da - db) < 1e-9 else [(s[k], da), (s[k + 1], da), (s[k + 1], db), (s[k], db)]
            mesh.face([to3d(la[k], da), to3d(la[j], da), to3d(lb[j], db), to3d(lb[k], db)], ma, uvs)
    if not floor:
        return
    loop, depth, _ = stages[-1]
    pts, tris = cdt(loop, holes)
    for t in tris:
        mesh.face([to3d(pts[i], depth) for i in t], floor_mat)


def merge_regions(regions):
    """r17: several (points, triangles) regions as one (the triangles' indices moved past the earlier points)."""
    pts, tris = [], []
    for rp, rt in regions:
        base = len(pts)
        pts += list(rp)
        tris += [tuple(i + base for i in tri) for tri in rt]
    return pts, tris


def engraved_floor(mesh, outer, holes, to3d, depth, region, mark_depth, mat, mark_mat, mark=True):
    """r13: a planar face (outer minus holes) at depth with a marking engraved mark_depth into it. region = (points,
    triangles) of the marking in the face's own 2D coordinates; its boundary loops become constraint lines, the face
    keeps the triangles outside the marking, and the marking gets walls and a floor. r17: mark=False leaves the
    marking's region open (a raised marking built by the caller stands in it)."""
    rp, rt = region
    loops = [[rp[i] for i in loop] for loop in boundary_walk(rt)]
    pts, tris = cdt(outer, holes, [(loop, True) for loop in loops])

    def inside(c):
        for a, b, d in ((rp[i] for i in tri) for tri in rt):
            den = (b.y - d.y) * (a.x - d.x) + (d.x - b.x) * (a.y - d.y)
            if abs(den) < 1e-18:
                continue
            l1 = ((b.y - d.y) * (c.x - d.x) + (d.x - b.x) * (c.y - d.y)) / den
            l2 = ((d.y - a.y) * (c.x - d.x) + (a.x - d.x) * (c.y - d.y)) / den
            if l1 >= 0 and l2 >= 0 and l1 + l2 <= 1:
                return True
        return False

    for tri in tris:
        c = (pts[tri[0]] + pts[tri[1]] + pts[tri[2]]) / 3
        if not inside(c):
            mesh.face([to3d(pts[i], depth) for i in tri], mat)
    if not mark:
        return
    for tri in rt:
        mesh.face([to3d(rp[i], depth + mark_depth) for i in tri], mark_mat)
    for loop in loops:
        s = arc_lengths(loop)
        for k in range(len(loop)):
            j = (k + 1) % len(loop)
            mesh.face([to3d(loop[k], depth), to3d(loop[j], depth), to3d(loop[j], depth + mark_depth),
                       to3d(loop[k], depth + mark_depth)], mat,
                      [(s[k], depth), (s[k + 1], depth), (s[k + 1], depth + mark_depth), (s[k], depth + mark_depth)])


def panel(mesh, outer, holes, to3d, mat, lines=()):
    """Planar CDT face; optional bay lines keep triangles following the feature layout."""
    pts, tris = cdt(outer, holes, [(line, False) for line in lines])
    for t in tris:
        mesh.face([to3d(pts[i], 0.0) for i in t], mat)


def port_loop(d, tops):
    """Ejection-port U outline (x, z mm) at inset d: down the front edge from the given heights,
    round both bottom corners, up the rear edge (heights reversed)."""
    x0, x1 = PORT_RIM_X[0] - PORT_STEP, PORT_RIM_X[1] + PORT_STEP
    zb, r = PORT_RIM_Z - PORT_STEP, PORT_RADIUS
    pts = [Vector((x1 - d, z)) for z in tops]
    for cx, a0 in ((x1 - r, 0.0), (x0 + r, -90.0)):
        for k in range(6):
            a = math.radians(a0 - 90.0 * k / 5)
            pts.append(Vector((cx + (r - d) * math.cos(a), zb + r + (r - d) * math.sin(a))))
    return pts + [Vector((x0 + d, z)) for z in reversed(tops)]


def slide_long_faces(mesh, x_lo, x_hi, z_hi):
    """The standard upper's long faces (see slide_long_faces_r15); the Y2K variant's rounds (slide_long_faces_y2k)."""
    return slide_long_faces_y2k(mesh, x_lo, x_hi) if Y2K else slide_long_faces_r15(mesh, x_lo, x_hi, z_hi)


# ------------------------------------------------------------- the Y2K upper (kf.Y2K_ROUNDS['k09'])
# The upper's top long edges, its rear top edge and its end faces take true rounds instead of r15's chamfers, through
# the same ring construction: R3.0 top (r15 2.0 x 1.4, and the rear taper's 2.7 x 3.0), R1.5 bottom (the 1.0 x 1.6
# step), R2.0 end faces (END_BREAK 0.8). The port, the slide-lock notches and the feed way cut the rounds as they cut the
# chamfers.
_Y2K_R = kf.Y2K_ROUNDS["k09"]
Y2K_TOP_R = _Y2K_R["upper top long edges"][0]
Y2K_BOTTOM_R = _Y2K_R["upper bottom long edges"][0]
Y2K_END_R = _Y2K_R["upper end faces"][0]
Y2K_BOTTOM_STEPS = 3
Y2K_LEDGE_DEG = math.degrees(math.acos((Y2K_TOP_R - PORT_LEDGE) / Y2K_TOP_R))   # where the port's ledge plane meets
Y2K_TOP_DEG = sorted({15.0 * k for k in range(7)} | {round(Y2K_LEDGE_DEG, 9)})  # the top round (from the flank)
Y2K_END_STEPS = 4


def profile_y2k(inset=0.0):
    """Y2K upper cross-section (y, z) mm, counter-clockwise from the bottom's -y end: R1.5 bottom and R3.0 top rounds
    (rows at Y2K_TOP_DEG from the flank), the whole section offset inward by inset (the end rounds' rings), its corner
    radii shrinking with it (never below 0.05, so every ring has the same points)."""
    w, h = W_UPPER - inset, H_UPPER - inset
    rb, rt = max(0.05, Y2K_BOTTOM_R - inset), max(0.05, Y2K_TOP_R - inset)
    nb = Y2K_BOTTOM_STEPS
    arc_b = lambda sy: [Vector((sy * (w - rb + rb * math.sin(math.radians(90.0 * k / nb))),
                                inset + rb - rb * math.cos(math.radians(90.0 * k / nb)))) for k in range(nb + 1)]
    arc_t = lambda sy: [Vector((sy * (w - rt + rt * math.cos(math.radians(a))), h - rt + rt * math.sin(math.radians(a))))
                        for a in Y2K_TOP_DEG]
    return arc_b(1) + arc_t(1) + arc_t(-1)[::-1] + arc_b(-1)[::-1]


def upper_profile(inset=0.0, chamfer=(2.0, 1.4)):
    return profile_y2k(inset) if Y2K else profile(inset, chamfer)


def _strip(mesh, arc, xa, xb, sign=1.0):
    """Quads of a long round between xa and xb; arc = [(y, z)] across the round."""
    for a, b in zip(arc, arc[1:]):
        mesh.face([xz(xa, a.x, a.y), xz(xb, a.x, a.y), xz(xb, b.x, b.y), xz(xa, b.x, b.y)], UPPER)


def slide_long_faces_y2k(mesh, x_lo, x_hi):
    """Y2K: bottom, bottom rounds and top rounds between the end rounds, with the slide-lock notches through the bottom
    rounds, the feed way in the bottom and the right ejection port through the right top round. Returns the port's flank
    outline and the top-face polygon."""
    w, h, rb, rt = W_UPPER, H_UPPER, Y2K_BOTTOM_R, Y2K_TOP_R
    n0, n1 = NOTCH_X
    nb = Y2K_BOTTOM_STEPS
    bottom_arc = {s: [Vector((s * (w - rb + rb * math.sin(math.radians(90.0 * k / nb))),
                              rb - rb * math.cos(math.radians(90.0 * k / nb)))) for k in range(nb + 1)] for s in (1, -1)}
    top_arc = {s: [Vector((s * (w - rt + rt * math.cos(math.radians(a))), h - rt + rt * math.sin(math.radians(a))))
                   for a in Y2K_TOP_DEG] for s in (1, -1)}        # from the flank (a 0) to the top (a 90)
    yb = w - rb
    ny = NOTCH_Y
    bottom = [Vector(p) for p in ((x_lo, -yb), (n0, -yb), (n0, -ny), (n1, -ny), (n1, -yb), (x_hi, -yb), (x_hi, yb), (n1, yb),
                                  (n1, ny), (n0, ny), (n0, yb), (x_lo, yb))]
    fx0, fx1, fh, fd = FEED_WAY
    way = [Vector(p) for p in ((fx0, -fh), (fx1, -fh), (fx1, fh), (fx0, fh))]
    pts, tris = cdt(bottom, [way])
    for t in tris:
        mesh.face([xz(pts[i].x, pts[i].y, 0.0) for i in t], UPPER)
    xr = fx1 - fd                                                    # the feed way (r14 F1), as standard
    mesh.face([xz(fx0, -fh, fd), xz(fx0, fh, fd), xz(xr, fh, fd), xz(xr, -fh, fd)], UPPER)
    mesh.face([xz(xr, -fh, fd), xz(xr, fh, fd), xz(fx1, fh, 0.0), xz(fx1, -fh, 0.0)], UPPER)
    mesh.face([xz(fx0, -fh, 0.0), xz(fx0, fh, 0.0), xz(fx0, fh, fd), xz(fx0, -fh, fd)], UPPER)
    for s in (1, -1):
        mesh.face([xz(fx0, s * fh, 0.0), xz(fx1, s * fh, 0.0), xz(xr, s * fh, fd), xz(fx0, s * fh, fd)], UPPER)
    for s in (1, -1):
        arc = bottom_arc[s]
        for xa, xb in ((x_lo, n0), (n1, x_hi)):
            _strip(mesh, arc, xa, xb)
        y_in = s * NOTCH_Y                                           # r17: inside (w - rb), the round's tangent
        mesh.face([xz(n0, y_in, 0.0), xz(n1, y_in, 0.0), xz(n1, y_in, NOTCH_Z), xz(n0, y_in, NOTCH_Z)], UPPER)
        mesh.face([xz(n0, y_in, NOTCH_Z), xz(n1, y_in, NOTCH_Z), xz(n1, s * w, NOTCH_Z), xz(n0, s * w, NOTCH_Z)], UPPER)
        for x in (n0, n1):
            mesh.face([xz(x, y_in, 0.0)] + [xz(x, q.x, q.y) for q in arc] + [xz(x, s * w, NOTCH_Z), xz(x, y_in, NOTCH_Z)],
                      UPPER)
    _strip(mesh, top_arc[1], x_lo, x_hi)                             # the left top round, whole
    # Right side: the port through the top round. O = flank outline, R = step edge on the ledge, W = window edge.
    z_hi = h - rt
    arc = top_arc[-1]
    k_l = next(k for k, a in enumerate(Y2K_TOP_DEG) if abs(a - Y2K_LEDGE_DEG) < 1e-6)
    zc = arc[k_l].y                                                  # where the ledge plane meets the round
    yo, yl, yf, yt = -w, -(w - PORT_LEDGE), -PORT_FLOOR, -(w - rt)
    O, R, W = port_loop(0.0, [z_hi]), port_loop(PORT_STEP, [z_hi]), port_loop(PORT_WINDOW, [zc])
    at = lambda q, y: xz(q.x, y, q.y)
    up = lambda q, z: Vector((q.x, z))
    so = arc_lengths(O, closed=False)
    for k in range(len(O) - 1):                 # stepped rim: sloped wall (UV: arc length by depth)
        mesh.face([at(O[k], yo), at(O[k + 1], yo), at(R[k + 1], yl), at(R[k], yl)], UPPER,
                  [(so[k], 0.0), (so[k + 1], 0.0), (so[k + 1], PORT_LEDGE), (so[k], PORT_LEDGE)])
    ledge = [up(R[0], zc)] + R + [up(R[-1], zc)] + W[::-1]
    pts, tris = cdt(ledge)
    for t in tris:
        mesh.face([at(pts[i], yl) for i in t], UPPER)
    sw = arc_lengths(W, closed=False)
    depth = w - PORT_LEDGE - PORT_FLOOR
    BOTTOM_CHART = 100.0
    for k in range(len(W) - 1):                 # dark window walls down to the floor plane
        off = 0.0 if k in (0, len(W) - 2) else BOTTOM_CHART
        mesh.face([at(W[k], yl), at(W[k + 1], yl), at(W[k + 1], yf), at(W[k], yf)], SHADOW,
                  [(sw[k] + off, 0.0), (sw[k + 1] + off, 0.0), (sw[k + 1] + off, depth), (sw[k] + off, depth)])
    for q in (W[0], W[-1]):                     # end walls above the ledge, up the round to the top
        poly = [Vector((yl, zc)), Vector((yf, zc)), Vector((yf, h)), Vector((yt, h))] + [arc[k] for k in range(len(arc) - 2, k_l, -1)]
        pts, tris = cdt(poly)
        for t in tris:
            mesh.face([xz(q.x, pts[i].x, pts[i].y) for i in t], SHADOW)
    floor = [up(W[0], h)] + W + [up(W[-1], h)]
    pts, tris = cdt(floor)
    for t in tris:
        mesh.face([at(pts[i], yf) for i in t], SHADOW)
    x0, x1 = O[-1].x, O[0].x
    _strip(mesh, arc, x_lo, x0)
    _strip(mesh, arc, x1, x_hi)
    # the round's run-out over the step and the ledge at each port end, triangulated in (x, arc length) and mapped
    # onto the round: from the flank outline's end up the step's diagonal to the ledge, along the ledge to the window
    # end, up the window's end wall to the top and back down the outline's end
    run = [0.0]
    for a, b in zip(arc, arc[1:]):
        run.append(run[-1] + (b - a).length)
    for o, r_, q in ((O[-1], R[-1], W[-1]), (O[0], R[0], W[0])):
        diag = [Vector((o.x + (r_.x - o.x) * run[k] / run[k_l], run[k])) for k in range(k_l + 1)]
        poly = diag + [Vector((q.x, run[k])) for k in range(k_l, len(arc))] + \
            [Vector((o.x, run[k])) for k in range(len(arc) - 1, 0, -1)]
        lookup = {}
        for p2 in poly:
            k = min(range(len(run)), key=lambda kk: abs(run[kk] - p2.y))
            lookup[(round(p2.x, 9), round(p2.y, 9))] = arc[k]
        pts, tris = cdt(poly)
        for t in tris:
            corners = []
            for i in t:
                a3 = lookup[(round(pts[i].x, 9), round(pts[i].y, 9))]
                corners.append(xz(pts[i].x, a3.x, a3.y))
            mesh.face(corners, UPPER)
        # the step's end wall under the diagonal: from the outline's end to the ledge
        wall = [xz(o.x, yo, z_hi), xz(r_.x, yl, z_hi), xz(r_.x, yl, zc)] + \
            [xz(d.x, arc[k].x, arc[k].y) for k, d in list(enumerate(diag))[k_l - 1:0:-1]]
        mesh.face(wall, UPPER)
    top = [(x_lo, yt), (x0, yt), (W[-1].x, yt), (W[-1].x, yf), (W[0].x, yf), (W[0].x, yt), (x1, yt), (x_hi, yt),
           (x_hi, -yt), (x_lo, -yt)]
    return {"outline": O, "top": top}


def slide_long_faces_r15(mesh, x_lo, x_hi, z_hi):
    """Bottom, lower chamfers and top chamfers between the end breaks, with the slide-lock notches
    (K09-P5, both lower edges) and the right ejection port opening through the top-right chamfer
    (K09-P1). Returns the port's flank outline and the notched top-face polygon."""
    w, h = W_UPPER, H_UPPER
    n0, n1 = NOTCH_X
    bottom = [Vector(p) for p in ((x_lo, -w + 1), (n0, -w + 1), (n0, -NOTCH_Y), (n1, -NOTCH_Y), (n1, -w + 1),
                                  (x_hi, -w + 1), (x_hi, w - 1), (n1, w - 1), (n1, NOTCH_Y), (n0, NOTCH_Y),
                                  (n0, w - 1), (x_lo, w - 1))]
    # r14 (F1): the shaft of the empty well ends on the slide's underside; a feed way 2 mm up into it over the well,
    # with a 45-degree ramp at its front toward the chamber, so a view up the well ends on parts (lit, upper finish).
    fx0, fx1, fh, fd = FEED_WAY
    way = [Vector(p) for p in ((fx0, -fh), (fx1, -fh), (fx1, fh), (fx0, fh))]
    pts, tris = cdt(bottom, [way])
    for t in tris:
        mesh.face([xz(pts[i].x, pts[i].y, 0.0) for i in t], UPPER)
    xr = fx1 - fd                                                    # the ramp's top edge
    mesh.face([xz(fx0, -fh, fd), xz(fx0, fh, fd), xz(xr, fh, fd), xz(xr, -fh, fd)], UPPER)          # ceiling
    mesh.face([xz(xr, -fh, fd), xz(xr, fh, fd), xz(fx1, fh, 0.0), xz(fx1, -fh, 0.0)], UPPER)        # 45-degree ramp
    mesh.face([xz(fx0, -fh, 0.0), xz(fx0, fh, 0.0), xz(fx0, fh, fd), xz(fx0, -fh, fd)], UPPER)      # rear wall
    for s in (1, -1):
        mesh.face([xz(fx0, s * fh, 0.0), xz(fx1, s * fh, 0.0), xz(xr, s * fh, fd), xz(fx0, s * fh, fd)], UPPER)
    for s in (1, -1):
        lo, hi = (s * (w - 1), 0.0), (s * w, 1.6)
        for xa, xb in ((x_lo, n0), (n1, x_hi)):
            mesh.face([xz(xa, *lo), xz(xb, *lo), xz(xb, *hi), xz(xa, *hi)], UPPER)
        y_in = s * NOTCH_Y
        mesh.face([xz(n0, y_in, 0.0), xz(n1, y_in, 0.0), xz(n1, y_in, NOTCH_Z), xz(n0, y_in, NOTCH_Z)], UPPER)
        mesh.face([xz(n0, y_in, NOTCH_Z), xz(n1, y_in, NOTCH_Z), xz(n1, s * w, NOTCH_Z), xz(n0, s * w, NOTCH_Z)], UPPER)
        for x in (n0, n1):
            mesh.face([xz(x, y_in, 0.0), xz(x, *lo), xz(x, *hi), xz(x, s * w, NOTCH_Z), xz(x, y_in, NOTCH_Z)], UPPER)
    # Left top chamfer, whole, to the rear taper (r13): behind REAR_TAPER_X0 the top chamfers grow to REAR_CHAMFER at
    # the rear end, as two triangles each side.
    x_t, z_r, y_r = REAR_TAPER_X0, h - REAR_CHAMFER[1], w - REAR_CHAMFER[0]
    mesh.face([xz(x_t, w, z_hi), xz(x_hi, w, z_hi), xz(x_hi, w - 2.0, h), xz(x_t, w - 2.0, h)], UPPER)
    for s in (1, -1):
        a, b, c, d_ = xz(x_lo, s * w, z_r), xz(x_t, s * w, z_hi), xz(x_t, s * (w - 2.0), h), xz(x_lo, s * y_r, h)
        mesh.face([a, b, c], UPPER)
        mesh.face([a, c, d_], UPPER)
    # Right side: the port. O = flank outline, R = step edge on the ledge, W = window edge.
    zc = z_hi + PORT_LEDGE * 1.4 / 2.0          # where the ledge plane leaves the chamfer
    yo, yl, yf, yt = -w, -(w - PORT_LEDGE), -PORT_FLOOR, -(w - 2.0)
    O, R, W = port_loop(0.0, [z_hi]), port_loop(PORT_STEP, [z_hi]), port_loop(PORT_WINDOW, [zc])
    at = lambda q, y: xz(q.x, y, q.y)
    up = lambda q, z: Vector((q.x, z))
    so = arc_lengths(O, closed=False)
    rise = zc - z_hi
    for k in range(len(O) - 1):                 # stepped rim: sloped wall (UV: arc length by depth)
        mesh.face([at(O[k], yo), at(O[k + 1], yo), at(R[k + 1], yl), at(R[k], yl)], UPPER,
                  [(so[k], 0.0), (so[k + 1], 0.0), (so[k + 1], PORT_LEDGE), (so[k], PORT_LEDGE)])
    for o, r_, sa, sb in ((O[0], R[0], so[0], so[0] - rise), (O[-1], R[-1], so[-1], so[-1] + rise)):
        mesh.face([at(o, yo), at(r_, yl), at(up(r_, zc), yl)], UPPER,
                  [(sa, 0.0), (sa, PORT_LEDGE), (sb, PORT_LEDGE)])
    ledge = [up(R[0], zc)] + R + [up(R[-1], zc)] + W[::-1]
    pts, tris = cdt(ledge)
    for t in tris:
        mesh.face([at(pts[i], yl) for i in t], UPPER)
    sw = arc_lengths(W, closed=False)
    depth = w - PORT_LEDGE - PORT_FLOOR
    # r10 (H4): the window walls are three charts, each with U along its own run: the front and rear
    # vertical runs (with their end walls above the ledge) and the bottom run with its two corner arcs.
    # The charts part where the arcs leave the vertical runs tangentially, so U keeps its direction there.
    BOTTOM_CHART = 100.0
    for k in range(len(W) - 1):                 # dark window walls down to the floor plane
        off = 0.0 if k in (0, len(W) - 2) else BOTTOM_CHART
        mesh.face([at(W[k], yl), at(W[k + 1], yl), at(W[k + 1], yf), at(W[k], yf)], SHADOW,
                  [(sw[k] + off, 0.0), (sw[k + 1] + off, 0.0), (sw[k + 1] + off, depth), (sw[k] + off, depth)])
    for q, s0, sign in ((W[0], sw[0], -1.0), (W[-1], sw[-1], 1.0)):   # end walls above the ledge, to the top
        s1 = s0 + sign * (h - zc)               # the wall chart continues past the U's ends
        mesh.face([at(q, yl), at(q, yf), at(up(q, h), yf), at(up(q, h), yt)], SHADOW,
                  [(s0, 0.0), (s0, depth), (s1, depth), (s1, yt - yl)])
    floor = [up(W[0], h)] + W + [up(W[-1], h)]
    pts, tris = cdt(floor)
    for t in tris:
        mesh.face([at(pts[i], yf) for i in t], SHADOW)
    x0, x1 = O[-1].x, O[0].x
    for xa, xb in ((x_t, x0), (x1, x_hi)):      # right top chamfer either side of the port (to the rear taper)
        mesh.face([xz(xa, yo, z_hi), xz(xb, yo, z_hi), xz(xb, yt, h), xz(xa, yt, h)], UPPER)
    for o, r_, q in ((O[-1], R[-1], W[-1]), (O[0], R[0], W[0])):   # chamfer run-out over the step and ledge
        mesh.face([xz(o.x, yo, z_hi), xz(r_.x, yl, zc), xz(q.x, yl, zc), xz(q.x, yt, h), xz(o.x, yt, h)], UPPER)
    top = [(x_lo, -y_r), (x_t, yt), (x0, yt), (W[-1].x, yt), (W[-1].x, yf), (W[0].x, yf), (W[0].x, yt), (x1, yt),
           (x_hi, yt), (x_hi, -yt), (x_t, -yt), (x_lo, y_r)]
    return {"outline": O, "top": top}


def build_upper(collection, palette, detail):
    mesh = Mesh("Upper housing · near-rectangular slide")
    if Y2K and not detail:
        raise SystemExit("K-09: the Y2K variant has no blockout")
    full = upper_profile()

    def ring3d(ring, x):
        return [xz(x, p.x, p.y) for p in ring]

    def band(ra, xa, rb, xb, skip=()):
        a, b = ring3d(ra, xa), ring3d(rb, xb)
        for k in range(len(a)):
            if k not in skip:
                j = (k + 1) % len(a)
                mesh.face([a[k], a[j], b[j], b[k]], UPPER)

    if Y2K:
        # Y2K: R2.0 end rounds, as rings of the section offset inward (both ends; no rear taper: the top rounds are
        # R3.0 the whole length)
        end, top_in = Y2K_END_R, Y2K_TOP_R
        x_hi, x_lo = X_FRONT - end, X_REAR + end
        for x0, sgn in ((x_hi, 1.0), (x_lo, -1.0)):
            rings = [(x0 + sgn * end * math.sin(math.pi / 2 * k / Y2K_END_STEPS),
                      profile_y2k(end * (1.0 - math.cos(math.pi / 2 * k / Y2K_END_STEPS)))) for k in range(Y2K_END_STEPS + 1)]
            for (xa, ra), (xb, rb_) in zip(rings, rings[1:]):
                band(rb_, xb, ra, xa) if sgn > 0 else band(ra, xa, rb_, xb)
        z_lo, z_hi = Y2K_BOTTOM_R, H_UPPER - Y2K_TOP_R
    else:
        top_in = 2.0
        x_hi, x_lo = X_FRONT - END_BREAK, X_REAR + END_BREAK
        band(profile(END_BREAK), X_FRONT, full, x_hi)
        rear_full = profile(chamfer=REAR_CHAMFER) if detail else full
        band(rear_full, x_lo, profile(END_BREAK, REAR_CHAMFER if detail else (2.0, 1.4)), X_REAR)
        z_lo, z_hi = 1.6, H_UPPER - 1.4
    rect = [Vector(p) for p in ((x_lo, z_lo), (x_hi, z_lo), (x_hi, z_hi), (x_lo, z_hi))]
    top_rect = [Vector(p) for p in ((x_lo, -W_UPPER + top_in), (x_hi, -W_UPPER + top_in),
                                    (x_hi, W_UPPER - top_in), (x_lo, W_UPPER - top_in))]
    port = None
    if detail:
        port = slide_long_faces(mesh, x_lo, x_hi, z_hi)
        n0, n1 = NOTCH_X
        notched = [Vector(p) for p in ((x_lo, z_lo), (n0, z_lo), (n0, NOTCH_Z), (n1, NOTCH_Z), (n1, z_lo),
                                       (x_hi, z_lo), (x_hi, z_hi))]
        # Left flank: the notch only; right flank: the notch and the port opening through its top edge.
        taper = ([Vector((x_lo, z_hi))] if Y2K else
                 [Vector((REAR_TAPER_X0, z_hi)), Vector((x_lo, H_UPPER - REAR_CHAMFER[1]))])   # r13 rear taper
        flank = {1: notched + taper, -1: notched + port["outline"] + taper}
        top_rect = [Vector(p) for p in port["top"]]
    else:
        band(full, x_hi, full, x_lo, skip=(2, 4, 6))
        flank = {1: rect, -1: rect}
    for side in (1, -1):
        def to_side(p, depth, side=side):
            return xz(p.x, side * (W_UPPER - depth), p.y)
        holes = []
        if detail:
            for x0 in FRONT_SERRATIONS + REAR_SERRATIONS:
                outline = serration_y2k(x0) if Y2K else serration(x0)
                axis = Vector((0.0, 1.0)) if Y2K else SERRATION_AXIS
                rim = shrink(outline, SERRATION_RIM / S, axis)
                floor = shrink(outline, (SERRATION_RIM + 0.15) / S, axis)
                o = concept_xz(outline)
                holes.append(o)
                recess(mesh, [(o, 0.0, UPPER), (concept_xz(rim), SERRATION_RIM, SHADOW),
                              (concept_xz(floor), SERRATION_DEPTH, SHADOW)], to_side, SHADOW)
            for u in SPLIT_SLOTS:
                slot = split_slot(u)
                o = concept_xz(slot)
                holes.append(o)
                recess(mesh, [(o, 0.0, UPPER), (concept_xz(offset(slot, 0.3)), SPLIT_DEPTH, UPPER)],
                       to_side, UPPER)
            if side > 0:
                # The upper zig-zag graphic is a flush inlay in its own finish (no walls).
                for path in UPPER_GRAPHIC:
                    loop = [Vector((254 + 0.68 * q.x, 58 + 0.74 * q.y)) for q in parse_path(path, max_straight=1e9)]
                    o = concept_xz(loop)
                    holes.append(o)
                    pts, tris = cdt(o)
                    for t in tris:
                        mesh.face([to_side(pts[i], 0.0) for i in t], GRAPHIC)
                cut = cutout_loop()
                stages = [(concept_xz(cut), 0.0, UPPER), (concept_xz(offset(cut, 1.2)), 0.5, UPPER),
                          (concept_xz(offset(cut, 4.0)), 0.5, SHADOW), (concept_xz(offset(cut, 5.0)), 1.6, SHADOW)]
                holes.append(stages[0][0])
                recess(mesh, stages, to_side, SHADOW)
        spans = [(min(q.x for q in h) - 0.5, max(q.x for q in h) + 0.5) for h in holes]
        if port and side < 0:
            spans.append((min(q.x for q in port["outline"]) - 0.5, max(q.x for q in port["outline"]) + 0.5))
        bays = [[Vector(((U0 - u) * S, z_lo + 0.8)), Vector(((U0 - u) * S, z_hi - 0.8))]
                for u in UPPER_BAYS if x_lo < (U0 - u) * S < x_hi
                and not any(a < (U0 - u) * S < b for a, b in spans)] if detail else []
        panel(mesh, flank[side], holes, to_side, UPPER, bays)

    def to_top(p, depth):
        return xz(p.x, p.y, H_UPPER - depth)
    holes, top_bays = [], []
    if detail:
        xa, xb = (U0 - 272 - C1B_DU) * S, (U0 - 740) * S       # r11 (C1b): starts behind the moved front sight
        channel = [Vector((xa + 3.5 * math.cos(math.radians(a)), 3.5 * math.sin(math.radians(a))))
                   for a in range(-90, 91, 30)]
        channel += [Vector((xb + 3.5 * math.cos(math.radians(a)), 3.5 * math.sin(math.radians(a))))
                    for a in range(90, 271, 30)]
        holes.append(channel)
        recess(mesh, [(channel, 0.0, UPPER), (offset(channel, 0.5), 0.6, UPPER)], to_top, UPPER)
        for u in (175 + C1B_DU, 257.5 + C1B_DU, 755, 800):
            x = (U0 - u) * S
            top_bays.append([Vector((x, -W_UPPER + top_in + 0.8)), Vector((x, W_UPPER - top_in - 0.8))])
        for y in (-7.0, 7.0):
            top_bays.append([Vector(((U0 - 257.5 - C1B_DU) * S, y)), Vector(((U0 - 755) * S, y))])
        # r13: anti-glare V grooves across the top flat between the rear sight and the rear face (90 degrees, 0.9 wide,
        # 0.4 deep, 1.8 mm pitch), ending square 1.25 mm or more inside the top chamfers.
        hw, gd, gy = TOP_SERRATION_W / 2, TOP_SERRATION_D, TOP_SERRATION_HALF
        if Y2K:
            # Y2K: pill-ended V grooves (their ends half cones), ending 1.25 mm inside the R3.0 top rounds
            gy = W_UPPER - Y2K_TOP_R - 1.25
            for xc in TOP_SERRATION_X:
                loop = kf.pill_outline(xc, 0.0, 2 * gy, 2 * hw, angle_deg=90.0, end_segments=8)
                holes.append(loop)
                for a, b in zip(loop, loop[1:] + loop[:1]):
                    if (b - a).length > 4 * hw:                 # a straight side (the end arcs are short chords)
                        mesh.face([to_top(a, 0.0), to_top(b, 0.0), to_top(Vector((xc, b.y)), gd),
                                   to_top(Vector((xc, a.y)), gd)], UPPER)
                    else:
                        apex = Vector((xc, math.copysign(gy - hw, a.y + b.y)))
                        mesh.face([to_top(a, 0.0), to_top(b, 0.0), to_top(apex, gd)], UPPER)
        for xc in (() if Y2K else TOP_SERRATION_X):
            holes.append([Vector((xc - hw, -gy)), Vector((xc + hw, -gy)), Vector((xc + hw, gy)), Vector((xc - hw, gy))])
            for x0 in (xc - hw, xc + hw):
                mesh.face([to_top(Vector((x0, -gy)), 0.0), to_top(Vector((x0, gy)), 0.0),
                           to_top(Vector((xc, gy)), gd), to_top(Vector((xc, -gy)), gd)], UPPER)
            for y in (-gy, gy):
                mesh.face([to_top(Vector((xc - hw, y)), 0.0), to_top(Vector((xc + hw, y)), 0.0),
                           to_top(Vector((xc, y)), gd)], UPPER)
    panel(mesh, top_rect, holes, to_top, UPPER, top_bays)

    # Muzzle face: a rounded-rect recess carries the slide's shape language to the
    # front and holds real pockets for the barrel crown and guide rod.
    def to_front(p, depth):
        return xz(X_FRONT - depth, p.x, p.y)
    front_holes = []
    if detail:
        y0, z0, y1, z1, r = MUZZLE_RECESS
        face = rounded_rect(y0, z0, y1, z1, r, corner=6)
        pockets = [circle(0.0, BORE_Z, BORE_POCKET_R, 32), circle(0.0, ROD_Z, ROD_POCKET_R, 20)]
        front_holes.append(face)
        recess(mesh, [(face, 0.0, UPPER), (offset(face, 0.4), 0.4, UPPER),
                      (offset(face, 0.5), MUZZLE_RECESS_DEPTH, UPPER)], to_front, UPPER, holes=pockets)
        for c, depth in ((pockets[0], MUZZLE_RECESS_DEPTH + 4.5), (pockets[1], MUZZLE_RECESS_DEPTH + 2.0)):
            recess(mesh, [(c, MUZZLE_RECESS_DEPTH, SHADOW), (c, depth, SHADOW)], to_front, SHADOW)
    panel(mesh, upper_profile(Y2K_END_R) if Y2K else profile(END_BREAK), front_holes, to_front, UPPER)

    # Rear plate with a shallow inset panel and the status-indicator slot.
    def to_rear(p, depth):
        return xz(X_REAR + depth, p.x, p.y)
    rear_holes = []
    if detail:
        # r13: the K09-P6 plate (face 0.55 deep, unchanged) is a separate cover plate: a 0.4 mm seam 1.0 deep round it,
        # its own 0.45 x 0.45 edge chamfer, two screws flanking the lens on the striker axis and an engraved K-09.
        # r14 (F4): the seam moves PLATE_LAND outward, so the plate's rim keeps a flat PLATE_LAND land at the rim depth
        # before its 45-degree chamfer (r13: the seam was cut into the chamfer and left a 45-degree knife edge); the
        # K09-P6 face, the lens and the screws stay.
        plate = rounded_rect(*REAR_PLATE, corner=4)
        rim = offset(plate, -PLATE_LAND_R14)
        seam = offset(plate, -PLATE_LAND_R14 - PLATE_SEAM)
        face = offset(plate, 0.45)
        slot = indicator_loop(0.15)
        bores = [circle(s * PLATE_SCREW_Y, PLATE_SCREW_Z, PLATE_SCREW_BORE_R, 24) for s in (1, -1)]
        rear_holes.append(seam)
        recess(mesh, [(seam, 0.0, SHADOW), (seam, PLATE_SEAM_DEPTH, SHADOW), (rim, PLATE_SEAM_DEPTH, SHADOW),
                      (rim, PLATE_EDGE_DEPTH, UPPER), (plate, PLATE_EDGE_DEPTH, UPPER), (face, 0.55, UPPER)], to_rear,
               UPPER, floor=False)
        engraved_floor(mesh, face, [slot] + bores, to_rear, 0.55, plate_mark(), PLATE_MARK_DEPTH, UPPER, SHADOW)
        recess(mesh, [(slot, 0.55, UPPER), (slot, 1.45, SHADOW)], to_rear, SHADOW)
        for bore in bores:
            recess(mesh, [(bore, 0.55, SHADOW), (bore, PLATE_SCREW_FLOOR, SHADOW)], to_rear, SHADOW)
    panel(mesh, upper_profile(Y2K_END_R) if Y2K else profile(END_BREAK, REAR_CHAMFER if detail else (2.0, 1.4)),
          rear_holes, to_rear, UPPER)
    # r10 (H3): split every edge whose exported triangles fold over 30 degrees. Mesh.finish compares the
    # (non-planar) quads' own normals, which put the serrations' lower-end rim folds (30.3 degrees between
    # triangles) just under 30.
    fold = triangle_fold_test(mesh.bm)
    # r13: the top chamfers' long strips end in a crisp line where the rear taper starts (REAR_TAPER_X0), so the
    # strips keep their own flat normal (no shading drawn along them from the taper's triangles).
    taper_x = REAR_TAPER_X0 * MM

    def taper_edge(e):
        a, b = e.verts
        return (abs(a.co.x - taper_x) < 1e-7 and abs(b.co.x - taper_x) < 1e-7 and abs(a.co.y - b.co.y) > 1e-4
                and min(a.co.z, b.co.z) > (H_UPPER - 3.0) * MM)
    def tangent_edge(e):
        """Y2K: the rounds' tangent lines (flank, top and bottom flats; the end rounds' first and last rings), split so
        the flats shade flat and the rounds round."""
        def on(co):
            x, y, z = co.x / MM, abs(co.y) / MM, co.z / MM
            return ((abs(y - W_UPPER) < 1e-4 and min(abs(z - z_lo), abs(z - z_hi)) < 1e-4)
                    or (abs(z - H_UPPER) < 1e-4 and abs(y - (W_UPPER - Y2K_TOP_R)) < 1e-4)
                    or (abs(z) < 1e-4 and abs(y - (W_UPPER - Y2K_BOTTOM_R)) < 1e-4)
                    or min(abs(x - x_hi), abs(x - x_lo), abs(x - X_FRONT), abs(x - X_REAR)) < 1e-4)
        a, b = e.verts
        if not (on(a.co) and on(b.co)):
            return False
        if abs(a.co.x - b.co.x) < 1e-9:                  # across a ring: only the ring's own edges at the end planes
            return True
        return abs(a.co.y - b.co.y) < 1e-9 and abs(a.co.z - b.co.z) < 1e-9   # along a tangent line
    mesh.sharp_test = lambda e: fold(e) or (detail and not Y2K and taper_edge(e)) or (Y2K and tangent_edge(e))
    return mesh.finish(collection, palette)


def triangle_fold_test(bm, limit_deg=30.0):
    """Edge test for Mesh.sharp_test: True when the two triangles the faces beside an edge are cut into there (the
    mesh's own tessellation, as exported) fold over limit_deg, although the faces' own normals may not."""
    cache = {}
    limit = math.radians(limit_deg)

    def edge_triangle_normal(face, a, b):
        if not cache:
            for tri in bm.calc_loop_triangles():
                cache.setdefault(tri[0].face, []).append(tuple(loop.vert for loop in tri))
        for tri in cache.get(face, ()):
            if a in tri and b in tri:
                n = (tri[1].co - tri[0].co).cross(tri[2].co - tri[0].co)
                if n.length > 1e-14:
                    n.normalize()
                    return n if n.dot(face.normal) > 0 else -n
        return face.normal

    def test(edge):
        faces = edge.link_faces
        if len(faces) != 2 or faces[0].normal.angle(faces[1].normal, 0.0) < limit - math.radians(6.0):
            return False
        a, b = edge.verts
        return edge_triangle_normal(faces[0], a, b).angle(edge_triangle_normal(faces[1], a, b), 0.0) > limit

    return test


# ------------------------------------------------------------ separate parts

def prism(mesh, loop, to3d, d0, d1, mat, chamfer=(0.0, 0.0), cap_mat=None, scale=S, cap_uv=None, face_lines=()):
    """Closed prism between depth functions d0 (embedded end) and d1 (exposed face).

    Walls get UVs of outline arc length (mm) by depth. The exposed face and its
    chamfer ring share one planar chart (cap_uv) so they stay continuous; the
    seams fall on the sharp wall edges. face_lines are constraint edges of the
    exposed face (creases between its planar regions).
    """
    f0 = d0 if callable(d0) else (lambda p, c=d0: c)
    f1 = d1 if callable(d1) else (lambda p, c=d1: c)
    cap_uv = cap_uv or (lambda p: (p.x * scale, p.y * scale))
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
    pts, tris = cdt(loop)
    for t in tris:
        mesh.face([to3d(pts[i], f0(pts[i])) for i in t], mat)
    pts, tris = cdt(face_loop, (), [(line, False) for line in face_lines])
    for t in tris:
        mesh.face([to3d(pts[i], f1(pts[i])) for i in t], cap_mat if cap_mat is not None else mat,
                  [cap_uv(pts[i]) for i in t])
    return face_loop


def side_map(side):
    return lambda p, d: world(p.x, p.y, side * d)


def lathe(mesh, prof, to3d, segs, lengthwise=False):
    """Revolve [(radius, depth, material)]; to3d(radius, angle, depth). Seam at the bottom.

    Turned bands carry U round the circumference and V along the profile; with lengthwise (r12, T2) the chart is
    turned a quarter (a rotation, so the tangent handedness stays): U runs along the profile's arc length from its
    start, continuous over the rings, and V round the circumference (seam still at the bottom)."""
    along = 0.0
    for (ra, da, ma), (rb, db, _) in zip(prof, prof[1:]):
        slant = math.hypot(ra - rb, da - db)
        for k in range(segs):
            a0 = -math.pi / 2 + k * math.tau / segs
            a1 = a0 + math.tau / segs
            if abs(da - db) < 1e-9:
                uvs = None
            else:
                r = 0.5 * (ra + rb)
                uvs = [(r * k * math.tau / segs, 0.0), (r * (k + 1) * math.tau / segs, 0.0),
                       (r * (k + 1) * math.tau / segs, slant), (r * k * math.tau / segs, slant)]
                if lengthwise:
                    uvs = [(along + v, -u) for u, v in uvs]
            mesh.face([to3d(ra, a0, da), to3d(ra, a1, da), to3d(rb, a1, db), to3d(rb, a0, db)], ma, uvs)
        along += slant


def sight_loft(mesh, path, half, notch=None):
    """Loft a sight along x: section width from the plan, height from the side profile."""
    stations = parse_path(path, spacing=2.5, max_straight=4.0)
    stations = sorted({round(p.x, 4): p for p in stations}.values(), key=lambda p: p.x)
    zb = H_UPPER - 0.3
    rings = []
    for p in stations:
        x = (U0 - p.x) * S
        zt = max((V0 - p.y) * S, H_UPPER + 0.05)
        c = min(0.45, (zt - zb) * 0.3)
        if notch:
            nh, nd = notch
            zn = max(zb + 0.08, zt - nd)
            c2 = min(0.25, (zt - zn) * 0.3)
            sec = [(-half, zb), (half, zb), (half, zt - c), (half - c, zt), (nh + c2, zt), (nh, zt - c2),
                   (nh, zn), (-nh, zn), (-nh, zt - c2), (-nh - c2, zt), (-half + c, zt), (-half, zt - c)]
        else:
            sec = [(-half, zb), (half, zb), (half, zt - c), (half - c, zt), (-half + c, zt), (-half, zt - c)]
        rings.append((x, [Vector(s) for s in sec]))
    for (xa, ra), (xb, rb) in zip(rings, rings[1:]):
        n = len(ra)
        sa, sb = arc_lengths(ra), arc_lengths(rb)   # U along x, V around the section (seam on the base)
        for k in range(n):
            j = (k + 1) % n
            mesh.face([xz(xa, *ra[k]), xz(xa, *ra[j]), xz(xb, *rb[j]), xz(xb, *rb[k])], CTRL,
                      [(xa, sa[k]), (xa, sa[k + 1]), (xb, sb[k + 1]), (xb, sb[k])])
    for x, ring in (rings[0], rings[-1]):
        pts, tris = cdt(ring)
        for t in tris:
            mesh.face([xz(x, *pts[i]) for i in t], CTRL)


FRONT_SIGHT_PATH = shift_u("M214 166L219 150Q222 146 229 146H244Q248 146 250 150L255 166", C1B_DU)   # r11 C1b
REAR_SIGHT_PATH = "M757 166L766 159 770 150Q772 146 777 146H790Q795 146 796 151L797 166"
# KC-1 (KT-1) trigger, from F: kf.trigger_outline() (flat face square to the bore, the toe on 22 degrees to a 3.5 mm
# ledge, a blunt R1.8 tip, a flat sole, the rear edge parallel to the grip, the blade straight up to 4 above the pivot),
# 7.8 shoe / 6.0 blade (kf.trigger_half_width), 0.5 / 0.4 x 45-degree breaks; it turns 12 degrees about +Y through its
# pivot pin (F + (-3, 16)). The K-09 keeps its trigger-safety blade (a per-gun exception): flush in a 3.8 mm slot down
# the face, ending in a 45-degree run-out above the toe.
TRIGGER_PIVOT_W = Vector((KG_F[0] + kf.trigger_pivot()[0], KG_F[1] + kf.trigger_pivot()[1]))   # world (x, z) mm
W_BLADE, BLADE_PROUD = 1.5, 0.0                 # 3.0 mm safety blade, flush in the face
BLADE_SLOT_HALF, BLADE_SLOT_DEPTH = 1.9, 1.6    # its slot, 0.4 mm clear each side
BLADE_RUNOUT = 1.6                              # the slot ends in a 45-degree run-out (mm along the face, = its depth)
BLADE_TOP_GAP = 0.2                             # the blade's top under the trigger's top (inside the frame)
BLADE_SLOT_END_Z = -2.6                         # from F: the run-out meets the face here (the face is flat to z -2.98)


def build_sights(collection, palette, detail=True):
    mesh = Mesh("Front sight")
    sight_loft(mesh, FRONT_SIGHT_PATH, 1.8)
    front = mesh.finish(collection, palette)
    if detail:
        return [front, build_rear_sight(collection, palette)]
    mesh = Mesh("Rear sight")
    sight_loft(mesh, REAR_SIGHT_PATH, 8.0, notch=(2.0, 2.8))      # 16 mm body, 4.0 x 2.8 mm notch
    return [front, mesh.finish(collection, palette)]


def plate_mark():
    """r13: the K-09 engraved on the rear cover plate under the lens, in the serial's monoline face, as (points,
    triangles) in the rear face's (y, z) coordinates, reading left to right from behind (towards -y)."""
    rp, rt = stroke_text(PLATE_MARK, 0.0, 0.0, MARK_STROKE_R13, MARK_GAP_R13)
    uc = (min(q.x for q in rp) + max(q.x for q in rp)) / 2
    vc = (min(q.y for q in rp) + max(q.y for q in rp)) / 2
    return [Vector((-(q.x - uc) * S, PLATE_MARK_Z - (q.y - vc) * S)) for q in rp], rt


def clip_below(poly, z0, below=True):
    """Sutherland-Hodgman clip of a closed (x, z) polygon to z <= z0 (below) or z >= z0; the cut points are
    exact, so both halves share them."""
    out = []
    inside = (lambda q: q.y <= z0 + 1e-6) if below else (lambda q: q.y >= z0 - 1e-6)
    for k in range(len(poly)):
        a, b = poly[k], poly[(k + 1) % len(poly)]
        if inside(a):
            out.append(a)
        if inside(a) != inside(b) and abs(b.y - a.y) > 1e-12:
            t_ = (z0 - a.y) / (b.y - a.y)
            out.append(Vector((a.x + (b.x - a.x) * t_, z0)))
    clean = []
    for q in out:
        if not clean or (q - clean[-1]).length > 1e-9:
            clean.append(q)
    if len(clean) > 1 and (clean[0] - clean[-1]).length < 1e-9:
        clean.pop()
    return clean


def build_rear_sight(collection, palette):
    """r13: rear sight. Its side profile is the r12 sight's with a crisp rear top edge and four 90-degree V grooves
    across the rear face; it is extruded across y over +/-RS_HALF, with the square notch RS_NOTCH cut through its full
    length (the profile is split at the notch floor: below it the strips run across the whole width, above it only
    outside the notch). Two set screws sit in counterbores in the top flats, and a dovetail base stands
    RS_BASE[2] proud of the slide across its top flat, its sloped ends visible from the sides."""
    mesh = Mesh("Rear sight")
    zb = H_UPPER - 0.3
    nh, nd = RS_NOTCH
    top = (V0 - 146.0) * S
    # r14 (F3): the notch floor on the top edge of the land between the second and third grooves (the third groove's
    # lower edge, z 30.35, 2.56 deep), so it meets a vertical land, not a groove flank (r13: 29.75, a 47-degree knife edge)
    zn = RS_GROOVES_Z[2] - RS_GROOVE_W / 2
    raw = [Vector(((U0 - q.x) * S, (V0 - q.y) * S)) for q in parse_path(REAR_SIGHT_PATH_R13, spacing=1.0, max_straight=100.0)]
    # the rear face: the path's last straight, (795.6, 147.1)-(797, 166), with the V grooves
    face_top = Vector(((U0 - 795.6) * S, (V0 - 147.1) * S))
    face_bot = Vector(((U0 - 797.0) * S, (V0 - 166.0) * S))
    cut_at = min(range(len(raw)), key=lambda i: (raw[i] - face_top).length)
    head = raw[:cut_at] + [face_top]

    def on_face(z):
        f_ = (face_top.y - z) / (face_top.y - face_bot.y)
        return Vector((face_top.x + (face_bot.x - face_top.x) * f_, z))

    rear = []
    hw = RS_GROOVE_W / 2
    for zc in sorted(RS_GROOVES_Z, reverse=True):
        rear += [on_face(zc + hw), on_face(zc) + Vector((hw, 0.0)), on_face(zc - hw)]
    poly = head + rear + [face_bot, Vector((face_bot.x, zb)), Vector((raw[0].x, zb))]
    low, high = clip_below(poly, zn, True), clip_below(poly, zn, False)
    # the whole profile with the two cut points, for the caps at +/-RS_HALF
    cuts = [q for q in high if abs(q.y - zn) < 1e-5]
    full = []
    for k in range(len(poly)):
        a, b = poly[k], poly[(k + 1) % len(poly)]
        full.append(a)
        if (a.y - zn) * (b.y - zn) < -1e-12:
            t_ = (zn - a.y) / (b.y - a.y)
            full.append(Vector((a.x + (b.x - a.x) * t_, zn)))
    to3 = lambda q, y: xz(q.x, y, q.y)

    def strips(loop, ys, skip):
        n = len(loop)
        for k in range(n):
            a, b = loop[k], loop[(k + 1) % n]
            if skip(a, b):
                continue
            for y0, y1 in zip(ys, ys[1:]):
                mesh.face([to3(a, y0), to3(b, y0), to3(b, y1), to3(a, y1)], CTRL)

    on_cut = lambda a, b: abs(a.y - zn) < 1e-5 and abs(b.y - zn) < 1e-5
    flat = lambda a, b: a.y > top - 1e-5 and b.y > top - 1e-5
    ym = (nh + RS_HALF) / 2                      # the curved top's 0.27 mm facets: strips at most 2.95 mm across
    strips(low, [-RS_HALF, -ym, -nh, nh, ym, RS_HALF], on_cut)
    strips(high, [nh, ym, RS_HALF], lambda a, b: on_cut(a, b) or flat(a, b))
    strips(high, [-RS_HALF, -ym, -nh], lambda a, b: on_cut(a, b) or flat(a, b))
    for y in (RS_HALF, -RS_HALF):
        pts, tris = cdt(full)
        for tri in tris:
            mesh.face([to3(pts[i], y) for i in tri], CTRL)
    for y in (nh, -nh):
        pts, tris = cdt(high)
        for tri in tris:
            mesh.face([to3(pts[i], y) for i in tri], CTRL)
    xf, xr = sorted(q.x for q in cuts)[::-1]
    mesh.face([xz(xf, -nh, zn), xz(xr, -nh, zn), xz(xr, nh, zn), xz(xf, nh, zn)], CTRL)        # notch floor
    # top flats with the set screws' counterbores
    flat_x = sorted({round(q.x, 6): q.x for q in high if q.y > top - 1e-5}.values())
    to_t = lambda q, d: xz(q.x, q.y, top - d)
    for s in (1, -1):
        y_in, y_out = s * nh, s * RS_HALF
        outline = ([Vector((x, y_in)) for x in flat_x] + [Vector((flat_x[-1], s * ym))]
                   + [Vector((x, y_out)) for x in reversed(flat_x)] + [Vector((flat_x[0], s * ym))])
        bore = circle(RS_SCREW_X, s * RS_SCREW_Y, RS_SCREW_BORE_R, 20)
        pts, tris = cdt(outline, [bore])
        for tri in tris:
            mesh.face([to_t(pts[i], 0.0) for i in tri], CTRL)
        # r17: the counterbore's floor 0.5 under the screw's lower end (r16: 0.1 under its socket's floor)
        recess(mesh, [(bore, 0.0, SHADOW), (bore, RS_BORE_FLOOR, SHADOW)], to_t, SHADOW)
    # dovetail base: a trapezoid prism across the top flat, its bottom inside the slide. r17: its bottom is the dovetail
    # key's, RS_KEY below the sight body's (r16 shared the body's bottom plane: coincident faces); the flanks keep their
    # slope through the slide's top
    (bx0, bx1), (tx0, tx1), bh, bw = RS_BASE
    zk = zb - RS_KEY
    ext = lambda xb, xt: xb + (xb - xt) * (zb - zk) / (H_UPPER + bh - zb)
    base = [Vector((ext(bx0, tx0), zk)), Vector((ext(bx1, tx1), zk)), Vector((tx1, H_UPPER + bh)), Vector((tx0, H_UPPER + bh))]
    strips(base, [-bw, bw], lambda a, b: False)
    for y in (bw, -bw):
        mesh.face([to3(q, y) for q in base], CTRL)
    # r10 (H3): split every edge whose triangles fold over 30 degrees. r14 (N5): also the front slope's 28-degree kink
    # (concept (766, 159)), so the flat slopes either side shade flat whatever the quads' diagonals.
    fold = triangle_fold_test(mesh.bm)
    kinks = [Vector(((U0 - u) * S * MM, (V0 - v) * S * MM)) for u, v in ((766.0, 159.0), (770.0, 150.0))]
    mesh.sharp_test = lambda e: fold(e) or any(all(abs(v.co.x - q.x) < 1e-8 and abs(v.co.z - q.y) < 1e-8 for v in e.verts)
                                               for q in kinks)
    return mesh.finish(collection, palette)


def screw_head(mesh, to3d, centre, r, hex_af, top, socket, bottom, segs=24):
    """A socket-head screw seen end on: a cylinder from depth bottom up to depth top with a round socket
    socket deep in its top face (to3d(p, depth) maps the face's 2D coordinates and the depth behind it). r17 (KC-1, all
    round): the socket is a true circle hex_af across (r16: a hexagon hex_af across flats)."""
    ring = circle(centre.x, centre.y, r, segs)
    hexa = circle(centre.x, centre.y, hex_af / 2, 16)
    s = arc_lengths(ring)
    for k in range(segs):
        j = (k + 1) % segs
        mesh.face([to3d(ring[k], top), to3d(ring[j], top), to3d(ring[j], bottom), to3d(ring[k], bottom)], METAL,
                  [(s[k], top), (s[k + 1], top), (s[k + 1], bottom), (s[k], bottom)])
    pts, tris = cdt(ring, [hexa])
    for tri in tris:
        mesh.face([to3d(pts[i], top) for i in tri], METAL)
    pts, tris = cdt(ring)
    for tri in tris:
        mesh.face([to3d(pts[i], bottom) for i in tri], METAL)
    for k in range(len(hexa)):
        j = (k + 1) % len(hexa)
        mesh.face([to3d(hexa[k], top), to3d(hexa[j], top), to3d(hexa[j], top + socket), to3d(hexa[k], top + socket)], SHADOW)
    mesh.face([to3d(q, top + socket) for q in hexa], SHADOW)


def build_slide_screws(collection, palette):
    """r13: the rear cover plate's two screws (flanking the lens on the striker axis) and the rear sight's two set
    screws, all in the action node."""
    mesh = Mesh("Slide screws")
    to_rear = lambda p, d: xz(X_REAR + d, p.x, p.y)
    for s in (1, -1):
        screw_head(mesh, to_rear, Vector((s * PLATE_SCREW_Y, PLATE_SCREW_Z)), PLATE_SCREW_R, PLATE_SCREW_HEX,
                   PLATE_SCREW_TOP, PLATE_SCREW_SOCKET, PLATE_SCREW_TOP + PLATE_SCREW_SOCKET + 0.5)
    top = (V0 - 146.0) * S
    to_top = lambda p, d: xz(p.x, p.y, top - d)
    for s in (1, -1):
        screw_head(mesh, to_top, Vector((RS_SCREW_X, s * RS_SCREW_Y)), RS_SCREW_R, RS_SCREW_HEX, 0.1, 0.4,
                   0.1 + 0.4 + 0.5, 20)
    return mesh.finish(collection, palette)


def build_trigger(collection, palette, detail):
    """KC-1 KT-1 trigger placed at F, with the K-09's safety blade in its face."""
    top = kf.trigger_pivot()[1] + 4.0
    loop = densify([Vector(p) for p in kf.trigger_outline()], 0.8)
    face_top = max(q.y for q in loop if abs(q.x) < 1e-6)                    # the flat face's top tangent point
    face_bottom = min(q.y for q in loop if abs(q.x) < 1e-6)
    # explicit vertices on the face where the slot's run-out starts and ends
    marks = (BLADE_SLOT_END_Z, BLADE_SLOT_END_Z + BLADE_RUNOUT)
    out = []
    for k, a in enumerate(loop):
        b = loop[(k + 1) % len(loop)]
        out.append(a)
        if abs(a.x) < 1e-6 and abs(b.x) < 1e-6:
            for z in sorted(marks, reverse=a.y > b.y):
                if min(a.y, b.y) + 0.05 < z < max(a.y, b.y) - 0.05:
                    out.append(Vector((0.0, z)))
    outline = [_f(*q) for q in out]
    to_z = lambda p: (V0 - p.y) * S - KG_F[1]                              # height above F of a concept point

    def edge(q):
        t = clamp01((to_z(q) - kf.TRIGGER_TAPER_Z[0]) / (kf.TRIGGER_TAPER_Z[1] - kf.TRIGGER_TAPER_Z[0]))
        c = kf.TRIGGER_SHOE_CHAMFER + (kf.TRIGGER_BLADE_CHAMFER - kf.TRIGGER_SHOE_CHAMFER) * t
        return (c / S, c, 0.0)
    params = [[edge(q) for q in outline]]
    uv = axis_flank_uv(TRIGGER_AXIS)
    run = [_f(0.0, face_top), _f(0.0, face_bottom)]
    s_zero = (face_top - BLADE_SLOT_END_Z) / S
    sets = []
    if detail:
        sets.append(groove_set(run, [(-1.0, s_zero)], BLADE_SLOT_HALF, BLADE_SLOT_DEPTH / S, SHADOW,
                               runout=BLADE_RUNOUT / S))
    parts = [slab("Trigger", outline, [], params, lambda p: kf.trigger_half_width(to_z(p)), [], collection, palette,
                  lambda c: CTRL, lambda m: CTRL, uv, groove_sets=sets, axis=lambda c: TRIGGER_AXIS)[0]]
    if detail:
        # the blade: its front flush with the face from under the trigger's top down to a rounded lower end that
        # stands 0.4 mm above the run-out's start, its back BLADE_SLOT_DEPTH + 0.1 behind the face
        r = (BLADE_SLOT_DEPTH + 0.1) / 2
        zc = BLADE_SLOT_END_Z + BLADE_RUNOUT + 0.4 + r
        zt = top - BLADE_TOP_GAP
        ahead = [Vector((BLADE_PROUD, zt - (zt - zc) * k / max(1, math.ceil((zt - zc) / 0.7)))) for k in
                 range(max(1, math.ceil((zt - zc) / 0.7)) + 1)]
        arc = [Vector((-r + r * math.cos(a), zc - r * math.sin(a))) for a in (math.pi * k / 8 for k in range(1, 8))]
        behind = [Vector((-2 * r, q.y)) for q in ahead[::-1]]
        blade = [_f(*q) for q in ahead + arc + behind]
        parts.append(slab("Trigger safety blade", blade, [], [[(0.8, 0.25)] * len(blade)],
                          lambda p: W_BLADE, [], collection, palette,
                          lambda c: CTRL, lambda m: CTRL, uv, axis=lambda c: TRIGGER_AXIS, field_normals=False)[0])
    return parts


# ------------------------------------------------------------------ heel cap (r16, KG-22)
#
# The KG-22 heel cap (slot 10) is a separate plate under the frame: its plan is the grip section grown CAP_GROW
# (kf.grip_section(grow=1.0), 49 x 32), CAP_HEIGHT along the axis between the split (s 52) and the bottom (s 58), both
# square to the axis. A 0.4 x 45-degree break on the split edge (the frame's own 0.4 break mirrors it, so the seam reads as
# a small V), an R1.5 round on the bottom perimeter and a front finger lip standing 1.2 proud of the front strap, blended
# over the cap's lower part. The magazine passes through it: the baseplate's pocket from the bottom, a funnel, then the
# well up to the split. Built as rings of the plan (one vertex count for every grow), so the walls are structured quads.

CAP_SEGS = 8                      # plan corner arcs: 11.25-degree facets
CAP_ROUND_STEPS = 6               # the bottom round in 15-degree rows


def cap_lip(s):
    """Front finger lip (mm, along -n) at station s: CAP_FRONT_LIP proud below, blended over its length up the strap."""
    proud, blend = kf.CAP_FRONT_LIP
    full = kf.GRIP_LENGTH["pistol"] - kf.CAP_BOTTOM_ROUND
    return proud * smoother((s - (full - blend)) / blend) if s < full else proud


def cap_rings():
    """[(s, grow)] from the split down to the bottom: the split break, the straight wall, the bottom round."""
    s0, s1 = KG_SPLIT, kf.GRIP_LENGTH["pistol"]
    g, c, r = kf.CAP_GROW, kf.CAP_SPLIT_CHAMFER, kf.CAP_BOTTOM_ROUND
    rings = [(s0, g - c), (s0 + c, g)]
    for k in range(1, 4):                                     # the straight wall in rows (the lip's blend)
        rings.append((s0 + c + (s1 - r - s0 - c) * k / 3, g))
    for k in range(1, CAP_ROUND_STEPS + 1):
        phi = math.pi / 2 * k / CAP_ROUND_STEPS
        rings.append((s1 - r + r * math.sin(phi), g - r * (1.0 - math.cos(phi))))
    return rings


def cap_ring(s, grow):
    """The plan at grow, its front pushed forward by the finger lip (fading out over the front corners): (n, y) mm."""
    lip = cap_lip(s)
    out = []
    for n, y in kf.grip_section(CAP_SEGS, grow):
        w = smoother(clamp01((kf.GRIP_R_FRONT - n) / kf.GRIP_R_FRONT))
        out.append(Vector((n - lip * w, y)))
    return out


def heel_planes():
    """The heel cap's bottom (square to the axis at s 58, through the front strap's line) and the up normal, world mm."""
    up_n = Vector((-KG_DOWN.x, -KG_DOWN.y))
    return kg_w(0.0, kf.GRIP_LENGTH["pistol"]), KG_BACK.copy(), up_n


def heel_cut(h):
    bottom_p, datum_e, up_n = heel_planes()
    return ("line", bottom_p + up_n * h, datum_e)


def pocket_loop(gap=POCKET_GAP):
    return rr_loop(PLATE_N[0] - gap, PLATE_N[1] + gap, PLATE_HALF + gap, PLATE_R + gap, split=PLATE_SPLIT)


def band_well_loop():
    return rr_loop(WELL_FRONT_N - WELL_EXTRA, WELL_REAR_N + WELL_EXTRA, WELL_HALF_LOW + WELL_EXTRA, 0.3, split=PLATE_SPLIT)


def build_heel_cap(design, collection, palette):
    mesh = Mesh("Heel cap · molded grip-bottom band with finger lip", axis=lambda c: GRIP_AXIS)
    rings = cap_rings()
    plans = [cap_ring(s, g) for s, g in rings]
    pts3 = [[(lambda w: xz(w.x, q.y, w.y))(kg_w(q.x, s)) for q in plan] for (s, _), plan in zip(rings, plans)]
    m = len(plans[0])
    for i in range(len(rings) - 1):
        arc_a, arc_b = arc_lengths(plans[i]), arc_lengths(plans[i + 1])
        sa, sb = rings[i][0], rings[i + 1][0]
        for k in range(m):
            j = (k + 1) % m
            mesh.face([pts3[i][k], pts3[i][j], pts3[i + 1][j], pts3[i + 1][k]], HEEL,
                      [(arc_a[k], sa), (arc_a[k + 1], sa), (arc_b[k + 1], sb), (arc_b[k], sb)])
    # the split face (hidden on the frame, seen only as the 1.0 step at the straps) round the well, and the bottom face
    # round the baseplate's pocket
    well, pocket = band_well_loop(), pocket_loop()
    split_cut = ("line", kg_w(0.0, KG_SPLIT), KG_BACK.copy())
    for plan, ring3, (hole3, hole2) in ((plans[0], pts3[0], cut_points(well, split_cut)),
                                        (plans[-1], pts3[-1], cut_points(pocket, heel_cut(0.0)))):
        flat = list(plan) + list(hole2)
        for ids in cdt_index([plan, hole2]):
            mesh.face([(ring3 + hole3)[i] for i in ids], HEEL, [tuple(flat[i]) for i in ids])
    # the pocket, the funnel and the well (polymer band, r14 F1) through the cap
    h_floor = PLATE_T + 0.25
    h_fun = h_floor + FUNNEL_RISE
    tube_rings = [(cut_points(pocket, heel_cut(0.0))[0], 0.0, HEEL), (cut_points(pocket, heel_cut(h_floor))[0], h_floor, HEEL),
                  (cut_points(well, heel_cut(h_fun))[0], h_fun, BAND), (cut_points(well, split_cut)[0], kf.CAP_HEIGHT, None)]
    arcs = (arc_lengths(pocket), arc_lengths(pocket), arc_lengths(well))
    for t, ((ra, ha, mat), (rb, hb, _)) in enumerate(zip(tube_rings, tube_rings[1:])):
        for k in range(len(ra)):
            j = (k + 1) % len(ra)
            arc = arcs[t]
            quad = [ra[k], ra[j], rb[j], rb[k]]
            uvq = [(arc[k], ha), (arc[k + 1], ha), (arc[k + 1], hb), (arc[k], hb)]
            if t == 1:            # r13: the funnel's facets stay crisp (flat triangles)
                mesh.face(quad[:3], mat, uvq[:3])
                mesh.face([quad[0], quad[2], quad[3]], mat, [uvq[0], uvq[2], uvq[3]])
            else:
                mesh.face(quad, mat, uvq)
    print(f"Heel cap (KG-22): {len(rings)} rings of {m} points, split s {KG_SPLIT:.1f}, bottom s "
          f"{kf.GRIP_LENGTH['pistol']:.1f}, finger lip {kf.CAP_FRONT_LIP[0]:.1f} proud")
    return mesh.finish(collection, palette)


SLIDE_STOP_STEP = 664.0         # K09-P8: both pad steps on one line across the lever, x -35.1 mm (concept u)
SLIDE_STOP_RAMP = 15.0          # one plan ramp face behind the step (degrees from the lever axis)


SLIDE_STOP_BACK = 10.75


def slide_stop_face(p):
    """Lever face: flat (y 12.2) ahead of the step line, one 15-degree ramp face behind it."""
    return 12.2 + max(0.0, p.x - SLIDE_STOP_STEP) * S * math.tan(math.radians(SLIDE_STOP_RAMP))


def mag_pill(length, width, end_segments=12, side_segments=4):
    """The release's footprint (concept units) centred at MAG_CENTRE: KMR-1 is round (length == width), sampled at
    7.5 degrees so the button's and the land's rings stay a regular band."""
    if abs(length - width) > 1e-9:
        raise ValueError("KMR-1: the magazine release is a true circle")
    return circle(MAG_CENTRE.x, MAG_CENTRE.y, width / 2 / S, 48)


def mag_release(mesh, side):
    """KC-1 (KMR-1): a true-circle button, MAG_RELEASE_DIAMETER across, standing MAG_RELEASE_PROUD above its round land
    (0.9 above the flank), its flat face with a crisp 0.4 x 45-degree break; its base runs 0.3 into the land. It presses
    MAG_RELEASE_TRAVEL along the flank normal (recorded in the nodes record)."""
    face = kf.MAG_RELEASE_FACE_CHAMFER
    prism(mesh, mag_pill(MAG_LENGTH, MAG_WIDTH), side_map(side), SPOT_FACE - 0.3, MAG_FACE, CTRL,
          chamfer=(face / S, face), cap_uv=lambda p: ((p - MAG_CENTRE).x * S, (p - MAG_CENTRE).y * S))


def catch_tooth(mesh, side):
    """r16: the magazine catch's metal tooth in the side wall's window (r14's static catch with r15's tooth): from the
    window's floor to its holding face TOOTH_FACE_Y, a square holding face on top and a 45-degree lead-in ramp at its lower
    end up to the well wall's plane."""
    to3d = side_map(side)
    back = WELL_HALF_LOW + CATCH_WINDOW_DEPTH
    s_ramp = tooth_ramp_s()
    tns = tooth_outline_ns()
    tsplit = []
    for i in range(len(tns)):
        (na, sa), (nb, sb) = tns[i], tns[(i + 1) % len(tns)]
        tsplit.append((na, sa))
        if (sa - s_ramp) * (sb - s_ramp) < 0:
            t = (s_ramp - sa) / (sb - sa)
            tsplit.append((na + (nb - na) * t, s_ramp))
    stem = [grip_concept(n, sv) for n, sv in tsplit]
    face_y = [TOOTH_FACE_Y + max(0.0, sv - s_ramp) for _, sv in tsplit]
    st = arc_lengths(stem, S)
    cap_uv = lambda p: ((U0 - p.x) * S, (V0 - p.y) * S)
    for k in range(len(stem)):
        j = (k + 1) % len(stem)
        mesh.face([to3d(stem[k], face_y[k]), to3d(stem[j], face_y[j]), to3d(stem[j], back), to3d(stem[k], back)], METAL,
                  [(st[k], face_y[k]), (st[k + 1], face_y[j]), (st[k + 1], back), (st[k], back)])
    on_line = [k for k, (_, sv) in enumerate(tsplit) if abs(sv - s_ramp) < 1e-9]
    a, b = on_line
    for part in (list(range(a, b + 1)), list(range(b, len(stem))) + list(range(0, a + 1))):
        loop = [stem[k] for k in part]
        for ids in cdt_index([loop]):
            mesh.face([to3d(loop[i], face_y[part[i]]) for i in ids], METAL, [cap_uv(loop[i]) for i in ids])
    for ids in cdt_index([stem]):
        mesh.face([to3d(stem[i], back) for i in ids], METAL, [cap_uv(stem[i]) for i in ids])


def build_controls(design, collection, palette):
    parts = []
    stop = parse_path(SLIDE_STOP_PATH, spacing=2.5)
    inset = offset(stop, 3.0)
    step = [q for q in inset if abs(q.x - SLIDE_STOP_STEP) < 1e-6]      # the step line's two ends
    pin_d, pin_proud, pin_break = kf.PIN_HEAD
    for side, label in ((1, "left"), (-1, "right")):
        mesh = Mesh(f"Slide stop · {label}")
        # r17: its buried inner face at SLIDE_STOP_BACK, 0.45 outside the well's upper wall (r16: 10.6, 0.3 outside it)
        face = prism(mesh, stop, side_map(side), SLIDE_STOP_BACK, slide_stop_face, CTRL, chamfer=(3.0, 0.45),
                     face_lines=[step])
        # Hard normal splits around the flat pad face and its ramp face, and along the step line.
        corners = [side_map(side)(q, slide_stop_face(q)) for q in face]
        corners += [side_map(side)(q, slide_stop_face(q) - 0.45) for q in stop if abs(q.x - SLIDE_STOP_STEP) < 1e-6]
        hard = {mesh.vert(co) for co in corners}
        mesh.sharp_test = lambda e, hard=hard: all(v in hard for v in e.verts)
        parts.append(mesh.finish(collection, palette))
        mesh = Mesh(f"Magazine release · {label}", axis=lambda c: MAG_AXIS)
        mag_release(mesh, side)
        parts.append(mesh.finish(collection, palette))
        mesh = Mesh(f"Magazine catch · {label}", axis=lambda c: GRIP_AXIS)
        catch_tooth(mesh, side)
        parts.append(mesh.finish(collection, palette))
        mesh = Mesh(f"Takedown lever · {label}")
        prism(mesh, rounded_rect(*TAKEDOWN_TAB, corner=3), side_map(side), 11.0, 12.3, CTRL, chamfer=(1.0, 0.2))
        parts.append(mesh.finish(collection, palette))
        mesh = Mesh(f"Frame pin heads · {label}")
        for u, v in PINS + (tuple(TRIGGER_PIN),):     # KC-1: one round head, 3.6 across, 0.3 proud, 0.3 break
            prism(mesh, circle(u, v, PIN_RADIUS, 24), side_map(side), W_BODY - 0.4, W_BODY + pin_proud, CTRL,
                  chamfer=(pin_break / S, pin_break))
        parts.append(mesh.finish(collection, palette))
    return parts


def build_muzzle(collection, palette):
    mesh = Mesh("Barrel crown")
    """r11: the crown is the front of a barrel and the guide-rod face the front of a guide rod. Both stay with the
    frame (Klali node body, as on Chatter): at rest they are hidden inside the solid slide behind their pockets
    (0.25 and 0.8 mm clear of the pocket walls); with the slide back they stand ahead of it. The barrel runs back to
    the breech face at the ejection port's rear wall (x -2.4), the rod to the barrel's lug (x +14)."""
    bore = lambda r, a, d: xz(X_FRONT - d, r * math.cos(a), BORE_Z + r * math.sin(a))
    outer = BORE_POCKET_R - 0.25
    face = MUZZLE_RECESS_DEPTH + 0.45
    back = X_FRONT - BARREL_REAR_X

    def rings(r, d0, d1, step):
        """The long cylinder in rings at most step mm apart (its facets stay under aspect 20)."""
        n = max(1, math.ceil(abs(d1 - d0) / step))
        return [(r, d0 + (d1 - d0) * k / n, METAL) for k in range(n + 1)]

    lathe(mesh, [(0.0, back, METAL)] + rings(outer, back, face, 16.0)
          + [(4.4, face, METAL), (3.8, face + 0.4, METAL), (3.8, face + 3.6, SHADOW), (0.0, face + 3.6, SHADOW)],
          bore, 32, lengthwise=True)
    crown = mesh.finish(collection, palette)
    mesh = Mesh("Guide rod face")
    rod = lambda r, a, d: xz(X_FRONT - d, r * math.cos(a), ROD_Z + r * math.sin(a))
    face = MUZZLE_RECESS_DEPTH + 0.25
    back = X_FRONT - ROD_REAR_X
    lathe(mesh, [(0.0, back, METAL)] + rings(2.1, back, face + 0.25, 11.0)
          + [(1.85, face, METAL), (0.7, face, METAL), (0.7, face + 0.2, METAL), (0.0, face + 0.2, METAL)], rod, 20,
          lengthwise=True)
    return [crown, mesh.finish(collection, palette)]


BARREL_REAR_X, ROD_REAR_X = -2.4, 14.0          # r11: barrel breech end and guide-rod rear end (mm)


# ------------------------------------------------------------------ r11 magazine
#
# G19-class double stack, 15 rounds of 9x19 (C.I.P.: case 19.15 mm, base 9.93, rim 9.96 x 1.27, neck 9.65, bullet
# 9.01, overall 29.69). The tube runs on the grip axis; its sections are square to the axis, its ends are cut by the
# planes the gun dictates: the base by a plane square to the axis inside the KG-22 heel cap (r16; r15: the 13.92-degree datum; the
# baseplate), the polymer shoulder and the feed lips by horizontal planes (parallel to the bore, as the rounds lie).
# Rounds lie parallel to the bore, staggered +/-MZ_STAGGER either side of the centre, each case head against the
# inner rear wall; the top round is held under the left lip (r14: the lips turn in over it, its crest 0.24 mm above them).

MZ_STAGGER = 4.30                               # round centres either side of the centre plane (mm)
MZ_PITCH = math.sqrt(9.93 ** 2 - (2 * MZ_STAGGER) ** 2)    # vertical pitch of the staggered stack (mm)
MZ_ROUNDS = 15
FOLLOWER_STEP = 0.5                             # r17: the follower block's front behind its nose and leg (mm)
MZ_BASE_EMBED, MZ_FLOOR_RISE = 0.6, 2.0          # body base below the cap top; inner floor above it (mm)
CARTRIDGE = ((0.0, 0.0, BRASS), (4.98, 0.0, BRASS), (4.98, 0.9, BRASS), (3.95, 1.3, BRASS), (3.95, 1.85, BRASS),
             (4.965, 2.55, BRASS), (4.825, 19.15, BRASS), (4.505, 19.15, BULLET), (4.505, 21.6, BULLET),
             (4.15, 24.4, BULLET), (3.35, 26.7, BULLET), (2.05, 28.6, BULLET), (0.0, 29.69, BULLET))


def grip_world(n, s):
    """World (x, z) mm of grip-frame coordinates: n back from the front strap line, s down it (from (613, 427))."""
    p0 = Vector(((U0 - GRIP_AXIS_LINE[0].x) * S, (V0 - GRIP_AXIS_LINE[0].y) * S))
    return p0 + world_dir(GRIP_BACK).normalized() * n + world_dir(GRIP_DOWN).normalized() * s


def grip_s_at(n, cut):
    """Station s where the tube line at n meets a cut: ('z', z0) a horizontal plane, ('line', point, direction) a
    side-view line (world mm)."""
    p0, down = grip_world(n, 0.0), world_dir(GRIP_DOWN).normalized()
    if cut[0] == "z":
        return (cut[1] - p0.y) / down.y
    q, e = cut[1], cut[2]
    return ((q - p0).x * e.y - (q - p0).y * e.x) / (down.x * e.y - down.y * e.x)


def section_loop(n0, n1, half, r, corner=4, side=5.0):
    """Rounded-rectangle tube section (n, y) mm, its straight sides cut at most side mm apart (the faces beside a
    smooth corner stay under aspect 20 even where the tube is short)."""
    return densify([Vector((p.x, p.y)) for p in rounded_rect(n0, -half, n1, half, r, corner=corner)], side)


def tube(mesh, loop, cut_a, cut_b, mat, step=9.0):
    """Side wall of a tube with section loop between two cuts, in rings at most step mm apart along the axis (the
    narrow corner facets stay under aspect 20); UV U along the axis, V round the section."""
    arc = arc_lengths(loop)
    sa = [grip_s_at(p.x, cut_a) for p in loop]
    sb = [grip_s_at(p.x, cut_b) for p in loop]
    n = max(1, math.ceil(max(abs(b - a) for a, b in zip(sa, sb)) / step))
    ring = []
    for i in range(n + 1):
        row = []
        for p, a, b in zip(loop, sa, sb):
            s = a if i == 0 else (b if i == n else a + (b - a) * i / n)
            w = grip_world(p.x, s)
            row.append((xz(w.x, p.y, w.y), s))
        ring.append(row)
    for i in range(n):
        for k in range(len(loop)):
            j = (k + 1) % len(loop)
            (a0, s0), (b0, t0), (b1, t1), (a1, s1) = ring[i][k], ring[i][j], ring[i + 1][j], ring[i + 1][k]
            face = mesh.face([a0, b0, b1, a1], mat, [(s0, arc[k]), (t0, arc[k + 1]), (t1, arc[k + 1]), (s1, arc[k])])
            if face is not None:
                # r12 (T5): a straight side of the section is a flat wall (tag 2), a corner facet a round (tag 1).
                straight = abs(loop[j].x - loop[k].x) < 1e-9 or abs(loop[j].y - loop[k].y) < 1e-9
                mesh.tags[face] = TUBE_WALL if straight else TUBE_ROUND


TUBE_ROUND, TUBE_WALL = 1, 2


def flat_wall_normals(obj, tags):
    """r12 (T5): a tube's flat walls shade flat. Every corner at a vertex where a flat wall meets a corner round
    (the round's tangent line) takes the wall's face normal, which is also the true normal of a round at its tangent
    line; the rounds' other corners keep Blender's, and the caps keep theirs. The walls are then exactly flat, so
    the H4 pass (outline_planar) triangulates them from their outlines."""
    me = obj.data
    normals = [Vector(c.vector) for c in me.corner_normals]
    wall_n, on_round = {}, set()
    for poly in me.polygons:
        tag = tags[poly.index]
        for v in poly.vertices:
            if tag == TUBE_WALL:
                planes = wall_n.setdefault(v, [])            # r13: walls of different planes may meet at a vertex
                if all(poly.normal.dot(q) < 0.99999 for q in planes):
                    planes.append(poly.normal.copy())
            elif tag == TUBE_ROUND:
                on_round.add(v)
    tangent = {v for v in wall_n if v in on_round}
    changed = 0
    for poly in me.polygons:
        if tags[poly.index] not in (TUBE_WALL, TUBE_ROUND):
            continue
        for v, li in zip(poly.vertices, poly.loop_indices):
            if v in tangent:
                if tags[poly.index] == TUBE_WALL:                    # a wall corner: its own plane's normal
                    normals[li] = max(wall_n[v], key=lambda q: q.dot(poly.normal))
                    changed += 1
                    continue
                q = max(wall_n[v], key=lambda q: q.dot(normals[li]))  # a round corner: the nearest wall's, where
                if q.angle(poly.normal, 0.0) < math.radians(25.0):   # the round leaves that wall tangentially
                    normals[li] = q
                    changed += 1
    me.normals_split_custom_set(normals)
    print(f"Flat tube walls (r12 T5): {obj.name}: {len(tangent)} tangent-line vertices, {changed} corners")


def cut_points(loop, cut):
    """3D points (m) of a section loop on a cut, and their 2D coordinates in the cut plane (mm)."""
    out3, out2 = [], []
    for p in loop:
        w = grip_world(p.x, grip_s_at(p.x, cut))
        out3.append(xz(w.x, p.y, w.y))
        if cut[0] == "z":
            out2.append(Vector((w.x, p.y)))
        else:
            out2.append(Vector(((w - cut[1]).dot(cut[2].normalized()), p.y)))
    return out3, out2


def cap(mesh, outer, cut, mat, hole=None):
    """Planar face of a cut: the outer loop's cut, minus the hole loop's cut on the same plane."""
    o3, o2 = cut_points(outer, cut)
    loops, lookup3 = [o2], list(o3)
    if hole is not None:
        h3, h2 = cut_points(hole, cut)
        loops.append(h2)
        lookup3 += h3
    flat = [q for l in loops for q in l]
    for ids in cdt_index(loops):
        mesh.face([lookup3[i] for i in ids], mat, [tuple(flat[i]) for i in ids])


def cdt_index(loops):
    """Constrained triangulation of an outer loop with holes; triangles as indices into the loops' concatenated
    input points (no new points)."""
    flat = [q for l in loops for q in l]
    positions, edges, faces, source = [], [], [], []
    start = 0
    for loop in loops:
        ids = list(range(start, start + len(loop)))
        if signed_area(loop) < 0:
            ids = ids[::-1]
        n0 = len(positions)
        faces.append(list(range(n0, n0 + len(ids))))
        source.extend(ids)
        positions.extend(Vector((flat[i].x, flat[i].y)) for i in ids)
        edges.extend((n0 + k, n0 + (k + 1) % len(ids)) for k in range(len(ids)))
        start += len(loop)
    _, _, tris, orig_verts, _, origins = delaunay_2d_cdt(positions, edges, faces, 1, 1e-6, True)
    holes = set(range(1, len(loops)))
    out = []
    for t, src in zip(tris, origins):
        if 0 in src and not (holes & set(src)):
            if any(len(orig_verts[i]) != 1 for i in t):
                raise ValueError("cdt_index: an input point was merged")
            out.append([source[orig_verts[i][0]] for i in t])
    return out


def rr_loop(n0, n1, half, r, k=4, split=None):
    """r13: rounded-rectangle section (n, y) with a fixed vertex count (corner arcs of k segments; straight sides
    unsplit, or split into split = (pieces along n, pieces along y) or (left, rear, right, front) equal parts), so
    loops of any size loft vertex
    to vertex. Starts on the front side at -y, runs to +y."""
    arcs = []
    for cx, cy, a0 in ((n0 + r, half - r, 180.0), (n1 - r, half - r, 90.0), (n1 - r, -half + r, 0.0),
                       (n0 + r, -half + r, -90.0)):
        arcs.append([Vector((cx + r * math.cos(math.radians(a0 - 90.0 * i / k)),
                             cy + r * math.sin(math.radians(a0 - 90.0 * i / k)))) for i in range(k + 1)])
    out = []
    for c, arc in enumerate(arcs):
        out += arc
        if split:
            # after arcs 0 and 2 the side runs along n; split = (along n, along y) or (left, rear, right, front)
            pieces = split[c] if len(split) == 4 else (split[0] if c % 2 == 0 else split[1])
            a, b = arc[-1], arcs[(c + 1) % 4][0]
            out += [a.lerp(b, i / pieces) for i in range(1, pieces)]
    return out


def rr_loop_n(n0, n1, half, r, k=4, side_n=()):
    """r14: rr_loop with its two long sides (along n) split at the absolute n positions side_n (those inside the side),
    the front and rear sides whole, so rings of different size and inset share one topology vertex for vertex."""
    out = []
    for c, (cx, cy, a0) in enumerate(((n0 + r, half - r, 180.0), (n1 - r, half - r, 90.0), (n1 - r, -half + r, 0.0),
                                      (n0 + r, -half + r, -90.0))):
        out += [Vector((cx + r * math.cos(math.radians(a0 - 90.0 * i / k)), cy + r * math.sin(math.radians(a0 - 90.0 * i / k))))
                for i in range(k + 1)]
        if c == 0:
            out += [Vector((n, half)) for n in side_n if n0 + r + 1e-6 < n < n1 - r - 1e-6]
        elif c == 2:
            out += [Vector((n, -half)) for n in sorted(side_n, reverse=True) if n0 + r + 1e-6 < n < n1 - r - 1e-6]
    return out


def lip_weights(x):
    """r14 (F2): the lip section's controls at world x (mm, on z MZ_LIP_RAMP_Z), smootherstep ramps so every ring
    changes over the same stretch of the round: (wf, t). wf is 0 in front of the front ramp (r13's section over the
    feed opening) and 1 behind it; t runs from 0 (P1) to 1 (the lip's lowest end, the rear section) along the rear
    ramp."""
    x0, x1 = MZ_LIP_RAMP_R
    wf = 1.0 - smoother((x - MZ_LIP_RAMP_F[0]) / (MZ_LIP_RAMP_F[1] - MZ_LIP_RAMP_F[0]))
    return clamp01(wf), smoother((x0 - x) / (x0 - x1))


def lip_profiles():
    """r14 (F2): the liner's top section (y, z) mm from the outer wall over the lip to the inner wall, as r13's (P0) and
    turned in (P1), with the same 13 points so rings interpolate vertex to vertex. P1: the outer wall rises 0.26 mm, an R1.5
    round turns it into a 45-degree flank that stays 0.41 mm from the ejection port's sill corner (|y| 8.25, z 11.56)
    when the slide passes over, a 0.45 mm top land at MZ_LIP_TOP, a vertical edge face at MZ_LIP_EDGE (0.45 tall), and
    an under-lip that follows the top round (R MZ_LIP_UNDER_R about a centre 0.03 mm inboard of the round's) down to the
    inner wall. Returns P0 and the lip-end family q(t), t 0 to 1: P1's outer wall, round and flank, the under-lip round
    (P1's centre and radius) from the inner wall up to an end angle that falls from P1's edge foot to where the lip's top
    is MZ_LIP_Z, and the end between them. r15 (F2): that end is P1's cap, its top land (0.45) and edge face (0.454) square to
    each other, moved as one rigid pair: its edge foot on the under-lip round at the end angle, the pair turned by the
    least angle that keeps its outer corner on P1's 45-degree flank line (tangent to the 0.41 circle round the port-sill
    corner). Every section keeps its land and edge face, >= 0.45 thick along its normals, corners >= 90 degrees (r14: the
    land and edge turned with the round met at an acute corner, 0.30-0.39 mm along the normal). q(0) is P1."""
    zr = MZ_LIP_EDGE_Z - math.sqrt(4.98 ** 2 - (MZ_LIP_HALF - MZ_STAGGER) ** 2) - 0.05     # the top round's centre (r13)
    p0 = [(9.95, MZ_CURL[0][0]), (9.912, 8.9)] + [(hw, z) for z, hw in MZ_CURL[1:]]   # (the added point bows out 0.012
                                                                                       # so the curl's facets stay curved)
    p0 += [(MZ_LIP_HALF, MZ_CURL[-1][0]), (MZ_LIP_HALF, MZ_LIP_EDGE_Z)]
    # r13's 45-degree under-lip in five strips, bowed 0.04 mm into the lip so the strips stay curved (not coplanar)
    p0 += [(MZ_LIP_HALF + 0.7 * t / 5 + 0.0283 * math.sin(math.pi * t / 5), MZ_LIP_EDGE_Z - 0.7 * t / 5
            + 0.0283 * math.sin(math.pi * t / 5)) for t in range(1, 6)]
    yo, ye, zt, ri = MZ_LINER_HALF, MZ_LIP_EDGE, MZ_LIP_TOP, MZ_LIP_UNDER_R
    yl = ye + MZ_LIP_LAND
    yi = MZ_LINER_HALF - MZ_LINER_T
    yc = yi - ri
    ro = 1.5
    zc = (yl + zt) - yo + ro - ro * math.sqrt(2.0)
    th = math.degrees(math.acos((ye - yc) / ri))
    p1 = [(yo, MZ_CURL[0][0]), (yo, zc)]
    p1 += [(yo - ro + ro * math.cos(math.radians(a)), zc + ro * math.sin(math.radians(a))) for a in (15.0, 30.0, 45.0)]
    p1 += [(yl, zt), (ye, zt), (ye, zr + math.sqrt(ri ** 2 - (ye - yc) ** 2))]
    p1 += [(yc + ri * math.cos(math.radians(th * f_)), zr + ri * math.sin(math.radians(th * f_))) for f_ in (0.8, 0.6, 0.4, 0.2, 0.0)]
    th7 = math.atan2(p1[7][1] - zr, p1[7][0] - yc)                   # P1's edge foot on the round
    l1, l2 = p1[5][0] - p1[6][0], p1[6][1] - p1[7][1]                 # P1's land and edge face (0.45, 0.454)
    k_flank = yl + zt                                                # P1's flank line y + z = k_flank
    rr_, ph_ = math.hypot(l1 + l2, l1 - l2), math.atan2(l1 - l2, l1 + l2)

    def end(tc):
        """The section whose edge foot is at angle tc (radians) on the under-lip round (r15: the cap as a rigid pair)."""
        if abs(tc - th7) < 1e-12:
            return p1
        p7 = (yc + ri * math.cos(tc), zr + ri * math.sin(tc))
        rhs = k_flank - (p7[0] + p7[1])                               # turn b with the outer corner on the flank line:
        b = 0.0 if rhs >= rr_ else max(0.0, ph_ + math.acos(rhs / rr_))   # (l1 + l2) cos b + (l1 - l2) sin b = rhs
        p6 = (p7[0] - l2 * math.sin(b), p7[1] + l2 * math.cos(b))
        p5 = (p6[0] + l1 * math.cos(b), p6[1] + l1 * math.sin(b))
        return p1[:5] + [p5, p6, p7] + [(yc + ri * math.cos(tc * f_), zr + ri * math.sin(tc * f_))
                                        for f_ in (0.8, 0.6, 0.4, 0.2, 0.0)]

    lo, hi = math.radians(25.0), th7                                 # the rear end: its top at MZ_LIP_Z
    for _ in range(60):
        mid = (lo + hi) / 2.0
        lo, hi = (mid, hi) if max(end(mid)[5][1], end(mid)[6][1]) < MZ_LIP_Z else (lo, mid)
    tc_end = (lo + hi) / 2.0
    return p0, (lambda t: end(th7 - (th7 - tc_end) * t) if t > 0.0 else p1)


def stadium(u0, u1, vc, half, k=6, max_len=None):
    """r13: a slot with semicircular ends of radius half along u (no zero-length sides at the ends); its long sides
    split into pieces at most max_len long."""
    loop = rr_loop(u0, u1, half, half, k)
    loop = [Vector((q.x, q.y + vc)) for q in loop]
    out = []
    for q in loop:
        if not out or (q - out[-1]).length > 1e-9:
            out.append(q)
    if (out[0] - out[-1]).length < 1e-9:
        out.pop()
    return densify(out, max_len) if max_len else out


def grip_point(n, y, s):
    """r13: model point (metres) of grip coordinates n, y, s (mm)."""
    w = grip_world(n, s)
    return xz(w.x, y, w.y)


def loft(mesh, ring_a, ring_b, mat, tag=None, uv_a=0.0, uv_b=1.0):
    """r13: quads between two rings of equal count ([(point, uv_u)]); V is uv_a / uv_b (mm)."""
    n = len(ring_a)
    for k in range(n):
        j = (k + 1) % n
        (a0, ua), (a1, ub) = ring_a[k], ring_a[j]
        (b0, uc), (b1, ud) = ring_b[k], ring_b[j]
        if j == 0:
            ub, ud = ua + (a1 - a0).length * 1000.0, uc + (b1 - b0).length * 1000.0
        face = mesh.face([a0, a1, b1, b0], mat, [(ua, uv_a), (ub, uv_a), (ud, uv_b), (uc, uv_b)])
        if face is not None and tag is not None:
            mesh.tags[face] = tag(k)


def ring_on(loop, cut):
    """r13: [(point, arc length)] of a section loop on a cut plane."""
    pts, _ = cut_points(loop, cut)
    arc = arc_lengths(loop)
    return list(zip(pts, arc[:-1]))


def straight_tag(loop):
    return lambda k: TUBE_WALL if (abs(loop[(k + 1) % len(loop)].x - loop[k].x) < 1e-9 or
                                   abs(loop[(k + 1) % len(loop)].y - loop[k].y) < 1e-9) else TUBE_ROUND


def wall_panel(mesh, outline, outline3, holes, to3d, mat, tag=None):
    """r13: a planar wall from its 2D outline (with holes): the outline's own 3D points (so it welds exactly to the
    strips beside it) and the holes mapped by to3d(p, 0)."""
    pts3 = list(outline3) + [to3d(q, 0.0) for h in holes for q in h]
    flat = list(outline) + [q for h in holes for q in h]
    for ids in cdt_index([outline, *holes]):
        face = mesh.face([pts3[i] for i in ids], mat, [tuple(flat[i]) for i in ids])
        if face is not None and tag is not None:
            mesh.tags[face] = tag


def emboss_shell(mesh, region, to3d, top, bottom, mat, mid=None, closed=True):
    """r13: a raised marking as its own closed shell from depth bottom up to depth top (to3d(p, depth)). r14: with mid,
    its walls split there (the surface it stands on), so the walls of its shortest outline edges stay under 20:1. r17:
    closed=False leaves its bottom open (it stands on a surface cut out under it, whose cut edge its walls end on)."""
    rp, rt = region
    for d in ((top, bottom) if closed else (top,)):
        for tri in rt:
            mesh.face([to3d(rp[i], d) for i in tri], mat)
    levels = (top, bottom) if mid is None else (top, mid, bottom)
    for loop in boundary_walk(rt):
        ring = [rp[i] for i in loop]
        for k in range(len(ring)):
            j = (k + 1) % len(ring)
            for d0, d1 in zip(levels, levels[1:]):
                mesh.face([to3d(ring[k], d0), to3d(ring[j], d0), to3d(ring[j], d1), to3d(ring[k], d1)], mat)


def build_magazine(collection, palette):
    """r13 (sections 3 and 4): the magazine body in detail and its own baseplate.

    Polymer body: front, rear and side walls planar (the sides taper from 11.0 to MZ_BODY_HALF_TOP half-width
    towards the top), R2 corner strips, a 45-degree shoulder up to the steel liner; the rear wall carries the spine
    channel with three witness holes (brass behind them) and their counts raised on the channel floor; the front
    wall two flutes; each side wall the catch notch under the K09-P2 release. Steel liner and feed lips: straight to
    the curl, which turns the lips in over the top round to a crisp edge (a flat top land, a vertical inner face, a
    45-degree under-lip). Rounds: 9x19 with rim, extractor groove and primer ring; the top two at 24 segments.
    Follower: block with a raised nose and an anti-tilt leg. Baseplate: PLATE_N x 2 PLATE_HALF, PLATE_T thick, a
    front finger-lip land, R0.7 rounds elsewhere and a retention slot with the insert's button."""
    bottom_p, datum_e, up_n = heel_planes()
    datum_p = kg_w(0.0, KG_SPLIT)                                # r16: the magazine floor keeps its height over the cap split
    cap_top = 0.132                                              # the band's top lies 0.132 mm above the seam line
    base_cut = heel_cut(PLATE_T - 0.4)                           # the body stands 0.4 mm into the baseplate
    floor_cut = ("line", datum_p + up_n * (cap_top + MZ_FLOOR_RISE), datum_e)
    f, d = MZ_FRONT_N, MZ_DEPTH
    rb = 2.0                                                    # body corner radius
    top_cut, shoulder = ("z", MZ_BODY_TOP_Z), ("z", MZ_SHOULDER_Z)
    s_base = lambda n: grip_s_at(n, base_cut)
    s_top = lambda n: grip_s_at(n, top_cut)
    loop0 = rr_loop(f, f + d, MZ_HALF, rb)                       # the base section (half 11.0)
    loop0s = rr_loop_n(f, f + d, MZ_HALF, rb, side_n=MZ_SIDE_N)  # the same with its sides split (the top ring; r14: at MZ_SIDE_N)
    # the taper is one plane per side: 11.0 at the lowest base point (on the base cut, square to the axis in r16), so
    # no point of the body is wider than the base, and MZ_BODY_HALF_TOP at mid-depth on the top cut
    s_ref0, s_ref1 = max(s_base(q.x) for q in loop0), s_top(f + d / 2)

    def half(s):
        return MZ_HALF + (MZ_BODY_HALF_TOP - MZ_HALF) * (s_ref0 - s) / (s_ref0 - s_ref1)

    mesh = Mesh("Magazine body", axis=lambda c: Vector((world_dir(GRIP_DOWN).x, 0.0, world_dir(GRIP_DOWN).y)))

    def at(q, s):
        """A base-section vertex moved to station s: the sides follow the taper, the corner radius stays."""
        y = q.y + math.copysign(1.0, q.y) * (half(s) - MZ_HALF)
        return grip_point(q.x, y, s), y

    # stations: rings at most 9 mm apart; each vertex runs from its base to its top cut
    span = max(s_base(q.x) - s_top(q.x) for q in loop0)
    nr = max(1, math.ceil(span / 9.0))
    stations = [[s_base(q.x) + (s_top(q.x) - s_base(q.x)) * i / nr for q in loop0] for i in range(nr + 1)]
    arc0 = arc_lengths(loop0)
    nl = len(loop0)
    kc = 4
    corners = [range(c * (kc + 1), c * (kc + 1) + kc) for c in range(4)]      # segment k inside corner c
    for i in range(nr):
        for c in range(4):
            for k in corners[c]:
                j = (k + 1) % nl
                a0, _ = at(loop0[k], stations[i][k])
                a1, _ = at(loop0[j], stations[i][j])
                b1, _ = at(loop0[j], stations[i + 1][j])
                b0, _ = at(loop0[k], stations[i + 1][k])
                face = mesh.face([a0, a1, b1, b0], HEEL, [(stations[i][k], arc0[k]), (stations[i][j], arc0[k + 1]),
                                                           (stations[i + 1][j], arc0[k + 1]), (stations[i + 1][k], arc0[k])])
                if face is not None:
                    mesh.tags[face] = TUBE_ROUND
    # the four walls between the corners: segment index of each straight side, its 2D frame and its features
    # wall order in loop0: front (n = f, -y -> +y) is the segment ending each corner block... find them by geometry
    walls = []
    for k in range(nl):
        j = (k + 1) % nl
        a, b = loop0[k], loop0[j]
        if abs(a.x - b.x) < 1e-9 or abs(a.y - b.y) < 1e-9:
            walls.append((k, j))
    s_hole = []
    z_top_round = MZ_LIP_EDGE_Z - math.sqrt(4.98 ** 2 - (MZ_LIP_HALF - MZ_STAGGER) ** 2) - 0.05
    for i_r in MZ_WITNESS:
        s_hole.append(grip_s_at(f + d, ("z", z_top_round - i_r * MZ_PITCH - MZ_WITNESS_DROP)))
    def top_mids(a, b):
        """loop0s's split points strictly between base-section corners a and b (a wall's top edge), from a to b."""
        ia = min(range(len(loop0s)), key=lambda i: (loop0s[i] - a).length)
        out = []
        i = (ia + 1) % len(loop0s)
        while (loop0s[i] - b).length > 1e-9:
            out.append(loop0s[i])
            i = (i + 1) % len(loop0s)
        return out

    for k, j in walls:
        a, b = loop0[k], loop0[j]
        edge_k = [at(a, stations[i][k]) for i in range(nr + 1)]
        edge_j = [at(b, stations[i][j]) for i in range(nr + 1)]
        if abs(a.x - b.x) < 1e-9:                                   # front (n = f) or rear (n = f + d) wall
            n_w = a.x
            inward = 1.0 if abs(n_w - f) < 1e-4 else -1.0
            mids = top_mids(a, b)
            outline = [Vector((stations[i][k], y)) for i, (_, y) in enumerate(edge_k)]
            outline += [Vector((s_top(q.x), at(q, s_top(q.x))[1])) for q in mids]
            outline += [Vector((stations[i][j], y)) for i, (_, y) in reversed(list(enumerate(edge_j)))]
            outline3 = [c for c, _ in edge_k] + [at(q, s_top(q.x))[0] for q in mids] + [c for c, _ in reversed(edge_j)]
            to3d = lambda p, dd, n_w=n_w, inward=inward: grip_point(n_w + inward * dd, p.y, p.x)
            holes, after = [], []
            sa, sb = s_top(n_w) + 1.6, s_base(n_w) - 4.0
            if inward > 0:                                          # front wall: two flutes
                fy, fw, fd = MZ_FLUTES
                for sy in (1, -1):
                    slot = stadium(sa, sb, sy * fy, fw, 6, max_len=6.0)
                    holes.append(slot)
                    after.append(lambda slot=slot, to3d=to3d: recess(mesh, [(slot, 0.0, HEEL), (slot, fd, HEEL)], to3d, HEEL))
                # r14 (F7): a centre flute, as deep as the spine channel and starting at the same height, so the
                # centre-plane section is symmetric about the axis; its floor's top end lies further down the axis so
                # its end wall steps at the same heights as the channel's
                ch, cr, cd = MZ_SPINE
                fh, fr = MZ_FLUTE_C
                end_c = 0.15 + 2.0 * cd * world_dir(GRIP_BACK).normalized().y / -world_dir(GRIP_DOWN).normalized().y
                slot = densify(rounded_rect(sa, -fh, sb, fh, fr, corner=4), 6.0)
                # (the floor's whole top end moves down, its corner rounds unchanged, so the end wall does not twist)
                fl = [Vector((q.x + (end_c - 0.15) * (q.x < sa + fr + 0.5), q.y)) for q in offset(slot, 0.15)]
                holes.append(slot)
                after.append(lambda slot=slot, fl=fl, to3d=to3d, cd=cd: recess(mesh, [(slot, 0.0, HEEL), (fl, cd, HEEL)], to3d, HEEL))
            else:                                                   # rear wall: spine channel, witness holes, counts
                ch, cr, cd = MZ_SPINE
                chan = densify(rounded_rect(sa, -ch, sb, ch, cr, corner=4), 6.0)
                holes.append(chan)
                bores = [circle(sh, MZ_WITNESS_Y, MZ_WITNESS_R, 20) for sh in s_hole]

                def channel(chan=chan, to3d=to3d, bores=bores, cd=cd):
                    regions = []
                    for sh, count in zip(s_hole, (12, 9, 6)):
                        # r14 (F7): beside its hole on the other side of the centre plane, right-aligned, upright
                        rp, rt = stroke_text(str(count), 0.0, 0.0, MZ_COUNT_STROKE, MARK_GAP_R13, COUNT_GLYPHS)
                        um = max(q.x for q in rp)
                        vc = (min(q.y for q in rp) + max(q.y for q in rp)) / 2
                        regions.append(([Vector((sh + (q.y - vc) * S, MZ_COUNT_EDGE + (um - q.x) * S)) for q in rp], rt))
                    # r17: the channel floor is cut out under the counts (their walls' mid ring is its edge there), so
                    # no floor lies 0.2 under their tops (r16: a whole floor, coincident in projection)
                    floor_loop = offset(chan, 0.15)
                    recess(mesh, [(chan, 0.0, HEEL), (floor_loop, cd, HEEL)], to3d, HEEL, floor=False)
                    engraved_floor(mesh, floor_loop, bores, to3d, cd, merge_regions(regions), 0.0, HEEL, HEEL,
                                   mark=False)
                    for bore in bores:
                        recess(mesh, [(bore, cd, HEEL), (bore, MZ_WITNESS_FLOOR, BRASS)], to3d, BRASS)
                    for region in regions:
                        # (r17: one surface with the floor, its walls standing on the floor's cut edge; r13-r16: a
                        # closed shell buried 0.45 under a whole floor)
                        emboss_shell(mesh, region, to3d, cd - 0.2, cd, HEEL, closed=False)
                after.append(channel)
            wall_panel(mesh, outline, outline3, holes, to3d, HEEL, TUBE_WALL)
        else:                                                       # a side wall (y = +/-half(s))
            sy = 1.0 if a.y > 0 else -1.0
            mids = top_mids(a, b)
            outline = [Vector((stations[i][k], loop0[k].x)) for i in range(nr + 1)]
            outline += [Vector((s_top(q.x), q.x)) for q in mids]
            outline += [Vector((stations[i][j], loop0[j].x)) for i in reversed(range(nr + 1))]
            outline3 = [c for c, _ in edge_k] + [at(q, s_top(q.x))[0] for q in mids] + [c for c, _ in reversed(edge_j)]
            to3d = lambda p, dd, sy=sy: grip_point(p.y, sy * (half(p.x) - dd), p.x)
            (n0, n1), (cs0, cs1), cdp = MZ_CATCH
            notch = rounded_rect(cs0, n0, cs1, n1, 0.5, corner=3)
            wall_panel(mesh, outline, outline3, [notch], to3d, HEEL, TUBE_WALL)
            after = [lambda notch=notch, to3d=to3d, cdp=cdp: recess(mesh, [(notch, 0.0, HEEL), (notch, cdp, HEEL)], to3d, HEEL)]
        for fn in after:
            fn()
    # base cap (inside the baseplate) and the shoulder up to the liner
    base_ring = [at(q, stations[0][i])[0] for i, q in enumerate(loop0)]
    for ids in cdt_index([loop0]):
        mesh.face([base_ring[i] for i in ids], HEEL)
    arc0s = arc_lengths(loop0s)
    corner_of = {(round(q.x, 9), round(q.y, 9)): i for i, q in enumerate(loop0)}
    top_s = lambda q: (stations[nr][corner_of[(round(q.x, 9), round(q.y, 9))]]
                       if (round(q.x, 9), round(q.y, 9)) in corner_of else s_top(q.x))
    top_ring = [(at(q, top_s(q))[0], arc0s[i]) for i, q in enumerate(loop0s)]
    liner = rr_loop_n(f + MZ_LINER_INSET, f + d - MZ_LINER_INSET, MZ_LINER_HALF, 1.6, side_n=MZ_SIDE_N)
    loft(mesh, top_ring, ring_on(liner, shoulder), HEEL, straight_tag(loop0s), 0.0, 1.0)
    # steel liner, the curl and the lips
    tube(mesh, liner, shoulder, ("z", MZ_CURL[0][0]), METAL)
    inner_f, inner_r = f + MZ_LINER_INSET + MZ_LINER_T, f + d - MZ_LINER_INSET - MZ_LINER_T
    # r14 (F2): the lip section, point k of r13's (p0) or the turned-in family's (lip_q(t)) by lip_weights(x), as rings
    # round the top: points 0-5 on the outer section (corner R1.6), 6-12 on the inner (R0.9). The front corners and side
    # keep r13's section, the rear corners and side take the truncated family's lowest (pr: r13's top height, its walls
    # at the same n), and the long sides turn in between the ramps.
    p0, lip_q = lip_profiles()
    p1, pr = lip_q(0.0), lip_q(1.0)
    rings, prof_v = [], [0.0]
    for k_ in range(1, len(p0)):
        prof_v.append(prof_v[-1] + math.dist(p1[k_], p1[k_ - 1]))
    for k_, (q0, qr) in enumerate(zip(p0, pr)):
        n0, n1, rr = (f + MZ_LINER_INSET, f + d - MZ_LINER_INSET, 1.6) if k_ <= 5 else (inner_f, inner_r, 0.9)
        base_f = rr_loop_n(n0, n1, q0[0], rr, side_n=MZ_SIDE_N)
        base_r = rr_loop_n(n0, n1, qr[0], rr, side_n=MZ_SIDE_N)
        # the rear corners (n beyond the sides) from the rear section's loop, the rest from r13's
        base = [qb if qa.x > n1 - rr + 1e-4 else qa for qa, qb in zip(base_f, base_r)]
        arc_b = arc_lengths(base)
        ring, kind = [], []                # kind: 'c' a side vertex with a constant section, 'r' on a ramp, 'k' corner
        for i_, q in enumerate(base):
            rear = q.x > n1 - rr + 1e-4
            side = not rear and abs(abs(q.y) - q0[0]) < 1e-5 and n0 + rr - 1e-4 <= q.x   # (Vectors are float32)
            if side:
                wf, t_ = lip_weights(grip_world(q.x, grip_s_at(q.x, ("z", MZ_LIP_RAMP_Z))).x)
                qh = lip_q(t_)[k_]
                y_ = math.copysign(q0[0] + (qh[0] - q0[0]) * wf, q.y)
                z_ = q0[1] + (qh[1] - q0[1]) * wf ** 1.5    # in front, heights lag the turn-in: the flank keeps 0.4
                kind.append('c' if wf <= 0.0 or (wf >= 1.0 and t_ >= 1.0) else 'r')   # from the port sill
            else:
                y_, z_ = q.y, (qr if rear else q0)[1]
                kind.append('k')
            ring.append((grip_point(q.x, y_, grip_s_at(q.x, ("z", z_))), arc_b[i_]))
        rings.append((ring, base, kind))
    for k_ in range(len(rings) - 1):
        (ra, la, ka), (rb_, _, _) = rings[k_], rings[k_ + 1]
        if k_ == 0:      # r14: where the lip is turned in, the outer wall rises straight (a flat wall strip) to the round
            yb = [abs(p_[0].y) for p_ in rb_]
            tag = (lambda k, la=la, yb=yb: TUBE_WALL if (abs(la[(k + 1) % len(la)].x - la[k].x) < 1e-9 or
                                                         min(yb[k], yb[(k + 1) % len(yb)]) > MZ_LINER_HALF * MM - 1e-7) else TUBE_ROUND)
        elif k_ <= 4:    # the curl: its front and rear sides are flat walls (r13)
            tag = lambda k, la=la: TUBE_WALL if abs(la[(k + 1) % len(la)].x - la[k].x) < 1e-9 else TUBE_ROUND
        elif k_ == 5:    # the top land (r13: an untagged cap); r14: a flat wall on the front and rear sides and where a
            # long side keeps one section (at the rear it is the lip's sloping end), rounds at the corners, so the flat
            # stretches shade flat into the corners; untagged on the ramps
            tag = (lambda k, la=la, ka=ka: TUBE_WALL if (abs(la[(k + 1) % len(la)].x - la[k].x) < 1e-9 or
                                                         ka[k] == ka[(k + 1) % len(ka)] == 'c') else
                   TUBE_ROUND if 'k' in (ka[k], ka[(k + 1) % len(ka)]) else None)
        elif k_ == 6:    # the edge face: straight runs (r13)
            tag = straight_tag(la)
        else:            # r14: the under-lip rounds into the inner wall (tangent where turned in); its front and rear
            tag = lambda k, la=la: TUBE_WALL if abs(la[(k + 1) % len(la)].x - la[k].x) < 1e-9 else TUBE_ROUND   # flat
        loft(mesh, ra, rb_, METAL, tag, prof_v[k_], prof_v[k_ + 1])
    inner = rings[-1][1]
    z_in = MZ_LIP_UNDER_Z0
    loft(mesh, rings[-1][0], ring_on(inner, ("z", z_in)), METAL, straight_tag(inner), prof_v[-1], prof_v[-1] + 1.0)
    tube(mesh, inner, ("z", z_in), floor_cut, METAL, step=4.0)   # corner facets 0.35 wide
    cap(mesh, inner, floor_cut, METAL)
    # r14 (F2): split every edge whose exported triangles fold over 30 degrees (the lips' ramps: their quads are
    # non-planar, so Mesh.finish's quad normals can stay under 30 where the triangles do not).
    mesh.sharp_test = triangle_fold_test(mesh.bm, 29.0)     # (29: the counts' 30.0-degree outline turns split too)
    parts = [mesh.finish(collection, palette)]
    flat_wall_normals(parts[-1], mesh.face_tags)
    # Rounds: the top one under the left lip, each lower one MZ_PITCH down on the other side, case heads on the
    # inner rear wall (0.3 mm clear), so the stack follows the magazine's rake.
    rim = 4.98
    z_top = z_top_round
    lean = -world_dir(GRIP_DOWN).x / -world_dir(GRIP_DOWN).y          # dx/dz of the walls (tan 22 degrees, r16)
    mesh = Mesh("Magazine cartridges", axis=lambda c: X_AXIS)
    rounds = []
    for i in range(MZ_ROUNDS):
        zc = z_top - i * MZ_PITCH
        yc = MZ_STAGGER if i % 2 == 0 else -MZ_STAGGER
        head = grip_world(inner_r, grip_s_at(inner_r, ("z", zc))).x + lean * rim + 0.3
        rounds.append((head, yc, zc))
        segs = 24 if i < 2 else 8
        # r13: the second round's 24 facets turn half a facet, so a facet's middle (not a vertex) faces the top
        # round's rim along the 30-degree line between their centres (vertex to vertex they would cut 0.013 mm in:
        # the stack's pitch is set body to body); the top round, which sets the Klali seat, is unchanged.
        turn = math.pi / segs if i == 1 else 0.0
        lathe(mesh, CARTRIDGE_R13 if i < 2 else CARTRIDGE,
              lambda r, a, dd, h=head, y=yc, z=zc, turn=turn: xz(h + dd, y + r * math.cos(a + turn), z + r * math.sin(a + turn)),
              segs)
    parts.append(mesh.finish(collection, palette))
    # Follower: under the bottom round, the inner section 0.3 mm clear, 6 mm deep, top horizontal; a raised nose
    # at the front on the side away from the bottom round (the stagger step; 1.0 mm clear of that round) and an
    # anti-tilt leg down the front wall to 0.5 mm above the floor.
    z_f = rounds[-1][2] - 4.965 - 0.05
    mesh = Mesh("Magazine follower", axis=lambda c: X_AXIS)
    # r17: the block's front stands FOLLOWER_STEP behind the nose's and the leg's (r16 shared their front plane: coincident
    # faces), so both stand proud of it
    follower = section_loop(inner_f + 0.3 + FOLLOWER_STEP, inner_r - 0.3, MZ_LINER_HALF - MZ_LINER_T - 0.3, 0.9, corner=2)
    ftop, fbot = ("z", z_f), ("z", z_f - 6.0)
    tube(mesh, follower, ftop, fbot, CTRL)
    cap(mesh, follower, ftop, CTRL)
    cap(mesh, follower, fbot, CTRL)
    away = -1.0 if rounds[-1][1] > 0 else 1.0                       # the side away from the bottom round
    nose = [Vector((q.x, q.y + away * 4.5)) for q in section_loop(inner_f + 0.3, inner_f + 5.3, 3.5, 0.6, corner=2)]
    tube(mesh, nose, ("z", z_f + 1.0), ("z", z_f - 0.5), CTRL)
    cap(mesh, nose, ("z", z_f + 1.0), CTRL)
    cap(mesh, nose, ("z", z_f - 0.5), CTRL)
    leg = section_loop(inner_f + 0.3, inner_f + 1.8, 5.0, 0.5, corner=2)
    leg_end = ("line", datum_p + up_n * (cap_top + MZ_FLOOR_RISE + 0.5), datum_e)
    tube(mesh, leg, ("z", z_f - 5.5), leg_end, CTRL)
    cap(mesh, leg, ("z", z_f - 5.5), CTRL)
    cap(mesh, leg, leg_end, CTRL)
    parts.append(mesh.finish(collection, palette))
    parts.append(build_baseplate(collection, palette))
    print(f"Magazine: {MZ_ROUNDS} rounds, pitch {MZ_PITCH:.2f} mm, top round centre z {z_top:.2f}, "
          f"follower top z {z_f:.2f}; body {d:.1f} x {2 * MZ_HALF:.1f} at the base, {2 * MZ_BODY_HALF_TOP:.1f} wide at "
          f"the top; baseplate {PLATE_N[1] - PLATE_N[0]:.1f} x {2 * PLATE_HALF:.1f} x {PLATE_T:.1f}")
    return parts


# r13: the top two rounds get a primer ring (0.4 wide, 0.15 deep) on the case head.
CARTRIDGE_R13 = ((0.0, 0.0, BRASS), (2.2, 0.0, BRASS), (2.2, 0.15, BRASS), (2.6, 0.15, BRASS), (2.6, 0.0, BRASS),
                 (4.98, 0.0, BRASS)) + CARTRIDGE[2:]


def build_baseplate(collection, palette):
    """r13 (section 4): the magazine's own baseplate, a little larger than the body. Side walls parallel to the grip
    axis (it leaves the heel cap's pocket along the axis), bottom flush with the KG-22 cap's bottom (r16); the
    bottom edge has an R0.7 round on the sides and rear and a 1.2 mm 45-degree finger-lip land at the front; a
    0.2 mm top chamfer; a retention slot in the bottom with the insert's button. Normals are analytic."""
    bottom_p, datum_e, up_n = heel_planes()
    up3 = Vector((up_n.x, 0.0, up_n.y))
    gb = world_dir(GRIP_BACK).normalized()
    nrm = lambda dn, dy: (Vector((gb.x, 0.0, gb.y)) * dn + Vector((0.0, 1.0, 0.0)) * dy).normalized()
    loop = rr_loop(PLATE_N[0], PLATE_N[1], PLATE_HALF, PLATE_R, k=6, split=PLATE_SPLIT_BASE)
    m = len(loop)
    outward = [n.normalized() * -1.0 for n in inward_normals(loop)]

    def point(q, h):
        return grip_point(q.x, q.y, grip_s_at(q.x, heel_cut(h)))

    # per vertex: the bottom edge treatment (front: a straight land; elsewhere a round)
    front = [smoother(clamp01((PLATE_N[0] + PLATE_R - q.x) / PLATE_R)) for q in loop]   # land -> round within the arcs
    K = 4
    m_ = len(loop)

    def geo_n(i, p_lo, p_hi, guess):
        """the normal of the surface through p_lo(i) -> p_hi(i), along the loop: exact where it is planar."""
        ta = (p_lo((i + 1) % m_) - p_lo((i - 1) % m_)) + (p_hi((i + 1) % m_) - p_hi((i - 1) % m_))
        nv = ta.cross(p_hi(i) - p_lo(i))
        nv = nv.normalized() if nv.length > 1e-15 else guess
        return nv if nv.dot(guess) > 0 else -nv

    land_lo = lambda i: point(Vector((loop[i].x, loop[i].y)) - outward[i] * PLATE_LAND, 0.0)
    land_hi = lambda i: point(loop[i], PLATE_LAND)
    land_n = [geo_n(i, land_lo, land_hi, (-up3 + nrm(outward[i].x, outward[i].y))) for i in range(m_)]
    rows = []                                                    # rows[k][i] = (point, normal)
    for k in range(K + 1):
        phi = math.pi / 2 * k / K
        row = []
        for i, q in enumerate(loop):
            r_round = PLATE_ROUND
            inset_r, h_r = r_round * (1 - math.sin(phi)), r_round * (1 - math.cos(phi))
            inset_l, h_l = PLATE_LAND * (1 - k / K), PLATE_LAND * (k / K)
            w = front[i]
            inset, h = inset_r * (1 - w) + inset_l * w, h_r * (1 - w) + h_l * w
            o = outward[i]
            qq = Vector((q.x - o.x * inset, q.y - o.y * inset))
            n_round = (-up3 * math.cos(phi) + nrm(o.x, o.y) * math.sin(phi)).normalized()
            n_land = land_n[i]
            row.append((point(qq, h), (n_round * (1 - w) + n_land * w).normalized(), qq))
        rows.append(row)
    mesh = Mesh("Magazine baseplate", axis=lambda c: Vector((gb.x, 0.0, gb.y)))
    for k in range(K):
        for i in range(m):
            j = (i + 1) % m
            a, b, c, e = rows[k][i], rows[k][j], rows[k + 1][j], rows[k + 1][i]
            mesh.face([a[0], b[0], c[0], e[0]], HEEL, None, [a[1], b[1], c[1], e[1]])
    t_c = PLATE_T - 0.2
    wall_top = [(point(q, t_c), nrm(outward[i].x, outward[i].y)) for i, q in enumerate(loop)]
    top_in = offset(loop, 0.2)
    top_ring = [point(q, PLATE_T) for q in top_in]
    cham_n = [geo_n(i, lambda x: point(loop[x], t_c), lambda x: top_ring[x], (wall_top[i][1] + up3)) for i in range(m)]
    for i in range(m):
        j = (i + 1) % m
        a, b = rows[K][i], rows[K][j]
        # the wall keeps its own normal at its foot: tangent to the round, a crisp edge to the finger-lip land
        mesh.face([a[0], b[0], wall_top[j][0], wall_top[i][0]], HEEL, None, [wall_top[i][1], wall_top[j][1], wall_top[j][1], wall_top[i][1]])
        na, nb = cham_n[i], cham_n[j]
        mesh.face([wall_top[i][0], wall_top[j][0], top_ring[j], top_ring[i]], HEEL, None, [na, nb, nb, na])
    for ids in cdt_index([top_in]):
        mesh.face([top_ring[i] for i in ids], HEEL, None, [up3] * 3)
    # bottom face with the retention slot and the insert's button
    kl, kw, kd, kr, kh = PLATE_KEY
    nc = (PLATE_N[0] + PLATE_N[1]) / 2
    slot = stadium(nc - kl / 2, nc + kl / 2, 0.0, kw, 6)
    bottom2 = [row[2] for row in rows[0]]
    bottom3 = [row[0] for row in rows[0]]
    slot3 = [point(q, 0.0) for q in slot]
    for ids in cdt_index([bottom2, slot]):
        mesh.face([(bottom3 + slot3)[i] for i in ids], HEEL, None, [-up3] * 3)
    slot_in = [point(q, kd) for q in slot]
    so = [n.normalized() for n in inward_normals(slot)]
    for i in range(len(slot)):
        j = (i + 1) % len(slot)
        ni, nj = nrm(so[i].x, so[i].y), nrm(so[j].x, so[j].y)
        mesh.face([slot3[i], slot3[j], slot_in[j], slot_in[i]], SHADOW, None, [ni, nj, nj, ni])
    button = circle(nc, 0.0, kr, 32)                      # r17: 32 facets (r16: 16, a visible polygon)
    for ids in cdt_index([slot]):
        mesh.face([slot_in[i] for i in ids], SHADOW, None, [-up3] * 3)
    b_low = [point(q, kd - kh) for q in button]
    b_hi = [point(q, kd + 0.5) for q in button]           # seated 0.5 mm into the slot floor
    bo = [(q - Vector((nc, 0.0))).normalized() for q in button]
    for i in range(len(button)):
        j = (i + 1) % len(button)
        ni, nj = nrm(bo[i].x, bo[i].y), nrm(bo[j].x, bo[j].y)
        mesh.face([b_hi[i], b_hi[j], b_low[j], b_low[i]], HEEL, None, [ni, nj, nj, ni])
    for ids in cdt_index([button]):
        mesh.face([b_low[i] for i in ids], HEEL, None, [-up3] * 3)
        mesh.face([b_hi[i] for i in ids], HEEL, None, [up3] * 3)
    return mesh.finish(collection, palette)


def build_indicator(collection, palette):
    mesh = Mesh("Status indicator lens")
    lens = indicator_loop()
    prism(mesh, lens, lambda p, d: xz(X_REAR + d, p.x, p.y), 1.5, 0.55 + kf.INDICATOR_LENS[2], LED, scale=1.0)
    return mesh.finish(collection, palette)


# ------------------------------------------------------------------ markings

UPPER_GRAPHIC = ("M429 225L452 200H522L511 212H457L445 225Z", "M475 234L484 224H528L549 201H565L535 234Z")
GRIP_MARK = ("M0 21L20 0H83L74 10H24L14 21Z", "M43 29L52 20H87L105 1H119L93 29Z")   # the family grip emblem (119 long)


def grip_emblem_loops(side):
    """KG-22 emblem: GRIP_MARK at a uniform scale, kf.EMBLEM[0] long, path x along +n and y along +s from
    kf.emblem_origin('pistol') (5 in from the panel's front and top edges); mirrored about its own middle on the right
    so it reads correctly from that side (concept loops)."""
    k = kf.EMBLEM[0] / 119.0
    n0, s0 = kf.emblem_origin("pistol")
    n_mid = n0 + kf.EMBLEM[0] / 2
    loops = []
    for path in GRIP_MARK:
        ns = [(n0 + k * q.x, s0 + k * q.y) for q in parse_path(path, max_straight=1e9)]
        if side < 0:
            ns = [(2 * n_mid - n, s) for n, s in ns][::-1]
        loops.append(blunt_corners([kg_c(n, s) for n, s in ns]))
    return loops


# r11 (C1b): the identifier group (bracket, K-09, serial) moves back with the front serrations, keeping its r10
# spacing to them; it stays clear of the centre cutout (which stays in place).
BRACKET = shift_u("M293.9 208.9H299.5V210.6H295.6V222.5H293.9Z", C1B_DU)
MARK_MIN_WIDTH = 0.45 / S          # narrowest painted width a marking may have (concept units)

# The serial is set in a monoline engraving face (the concept uses a monospace font at
# 6.8 units). Uniform 0.47 mm strokes keep every stroke above 0.4 mm and the counters open.
SERIAL_STROKE, SERIAL_CAP, SERIAL_GAP = 0.47, 2.2, 0.34   # mm


def glyph_arc(cx, cy, rx, ry, a0, a1, n=5):
    return [(cx + rx * math.cos(math.radians(a0 + (a1 - a0) * k / n)),
             cy + ry * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]


# Glyph centrelines in cap units (x right, y up, 0..1 between stroke centres): (width, strokes).
STROKE_GLYPHS = {
    "L": (0.50, [[(0, 1), (0, 0), (0.50, 0)]]),
    "3": (0.55, [glyph_arc(0.26, 0.75, 0.27, 0.25, 155, -90) + [(0.12, 0.5)],
                 glyph_arc(0.26, 0.26, 0.29, 0.26, 90, -155)]),
    "/": (0.42, [[(0, 0), (0.42, 1)]]),
    "0": (0.54, [glyph_arc(0.27, 0.5, 0.27, 0.5, 90, 450, 12)]),
    "2": (0.55, [glyph_arc(0.27, 0.73, 0.27, 0.27, 160, -35) + [(0, 0), (0.55, 0)]]),
    "4": (0.58, [[(0.05, 1), (0, 0.32), (0.58, 0.32)], [(0.42, 0.70), (0.42, 0)]]),
    "1": (0.22, [[(0, 0.80), (0.22, 1), (0.22, 0)]]),     # (the serial's; the counts use COUNT_GLYPHS)
    " ": (0.14, []),
    # r13: the rear plate's K-09 and the magazine's witness counts
    "K": (0.52, [[(0, 1), (0, 0)], [(0.52, 1), (0.04, 0.44), (0.52, 0)]]),
    "-": (0.36, [[(0, 0.45), (0.36, 0.45)]]),
    # 6 and 9: a straight stem leaving the bowl at 45 degrees (no tail running parallel to the bowl, so no thin land)
    "9": (0.54, [glyph_arc(0.27, 0.69, 0.27, 0.31, 90, 450, 12), [(0.461, 0.471), (0.14, 0.0)]]),
    "6": (0.54, [glyph_arc(0.27, 0.31, 0.27, 0.31, -90, 270, 12), [(0.079, 0.529), (0.40, 1.0)]]),
}
# r15 (N2): the witness count "12" closes its two crevices (r13-r14: 0.0-0.04 mm outward gaps). The "1": a horizontal
# stroke 0.06 cap units under the flag's tip, from the tip's x to the stem, fills the acute notch between the flag and
# the stem; its underside meets the stem square and its cap clears the tip's (two caps on one centre left 60-degree chords
# 0.394 apart). The "2": a chamfer stroke across the 49.5-degree V where the diagonal meets the base, from the diagonal's
# centreline 0.55 mm above the base's down at 66 degrees to the base's centreline, so both new corners leave more than 90
# degrees of open space. Checked in 2D (generated/r15/work/scripts/glyph_scan3.py): widths >= 0.4105, gaps >= 0.43 (r14:
# 0.0006 in the "1", 0.068 in the "2"). The serial keeps STROKE_GLYPHS; the "9" and "6" are unchanged.
_CH_H = 0.55 / (SERIAL_CAP - MZ_COUNT_STROKE)
_CH_X = _CH_H * 0.4912 / 0.5751
COUNT_GLYPHS = {"1": (0.22, [[(0, 0.80), (0.22, 1), (0.22, 0)], [(0, 0.74), (0.22, 0.74)]]),
                "2": (0.55, STROKE_GLYPHS["2"][1] + [[(_CH_X, _CH_H), (_CH_X + _CH_H / math.tan(math.radians(66.0)), 0.0)]])}


def stroke_outline(points, radius, cap_steps=3, join_step=math.radians(45)):
    """Outline loops of a monoline stroke: mitred inner joins, round outer joins and caps."""
    pts = [Vector(q) for q in points]
    closed = (pts[0] - pts[-1]).length < 1e-9
    if closed:
        pts.pop()
    left = lambda d: Vector((-d.y, d.x))

    def arc(centre, a0, sweep, steps):
        return [centre + Vector((math.cos(a0 + sweep * k / steps), math.sin(a0 + sweep * k / steps))) * radius
                for k in range(1, steps)]

    def offset(seq):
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
            if turn > 1e-6:                                    # inner side: mitre
                bis = (n_in + n_out).normalized()
                out.append(p + bis * (radius / max(0.3, bis.dot(n_in))))
            elif turn < -1e-6:                                 # outer side: round
                a0, a1 = math.atan2(n_in.y, n_in.x), math.atan2(n_out.y, n_out.x)
                sweep = (a1 - a0) % (2 * math.pi) - 2 * math.pi
                steps = max(1, math.ceil(-sweep / join_step))
                out.extend([p + n_in * radius, *arc(p, a0, sweep, steps), p + n_out * radius])
            else:
                out.append(p + n_in * radius)
        return out

    if closed:
        return [offset(pts), offset(pts[::-1])]
    loop = offset(pts)
    for seq in (pts, pts[::-1]):
        d = (seq[-1] - seq[-2]).normalized()
        n = left(d)
        loop += arc(seq[-1], math.atan2(n.y, n.x), -math.pi, cap_steps)
        if seq is pts:
            loop += offset(pts[::-1])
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
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 0, 1e-5, True)
    kept = []
    for tri, src in zip(tris, origins):
        state = {}
        for f in src:
            shape, hole = role[f]
            state[shape] = state.get(shape, False) or hole
        if any(not hole for hole in state.values()):
            kept.append(tuple(tri))
    # Re-triangulate from the union's boundary alone (drops the overlap vertices inside).
    loops = boundary_walk(kept)
    ids = sorted({i for loop in loops for i in loop})
    index = {i: n for n, i in enumerate(ids)}
    positions = [Vector(points[i]) for i in ids]
    faces = [[index[i] for i in loop] for loop in loops]
    faces = [f if signed_area([positions[i] for i in f]) > 0 else f[::-1] for f in faces]   # CCW for membership
    edges = [(f[k], f[(k + 1) % len(f)]) for f in faces for k in range(len(f))]
    points, _, tris, _, _, origins = delaunay_2d_cdt(positions, edges, faces, 0, 1e-6, True)
    kept = [tuple(t) for t, src in zip(tris, origins) if len(src) % 2 == 1]   # even-odd fill
    used = sorted({i for t in kept for i in t})
    remap = {i: n for n, i in enumerate(used)}
    return [Vector(points[i]) for i in used], [tuple(remap[i] for i in t) for t in kept]


def stroke_text(text, u, v, stroke_w=SERIAL_STROKE, gap_w=SERIAL_GAP, glyphs=None):
    """Monoline lettering in concept units; (u, v) is the outer bottom-left of the first glyph. The cap height and
    the gaps stay; r13's markings pass a thinner stroke (MARK_STROKE_R13) to open the counters. r15: glyphs overrides
    single glyphs (the witness counts' closed "1")."""
    radius = stroke_w / 2
    height = SERIAL_CAP - stroke_w
    shapes = []
    x = radius
    for char in text:
        entry = (glyphs or {}).get(char, STROKE_GLYPHS[char])
        width, strokes = entry[:2]
        caps = entry[2] if len(entry) > 2 else 3
        for stroke in strokes:
            mm = [(x + gx * height, radius + gy * height) for gx, gy in stroke]
            loops = [[Vector((u + q.x / S, v - q.y / S)) for q in loop] for loop in stroke_outline(mm, radius, caps)]
            loops.sort(key=lambda loop: -abs(signed_area(loop)))
            shapes.append((loops[0], loops[1:]))
        x += width * height + stroke_w + gap_w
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
            t = width / (2 * math.sin(math.radians(angle) / 2))
            if t < 0.45 * min(a.length, b.length):
                out += [p + a.normalized() * t, p + b.normalized() * t]
                continue
        out.append(p)
    return out


def emboss_region(mesh, points, tris, surface, side, height, mat):
    """Raised mark from a triangulated region: two caps and walls on its boundary."""
    to3d = side_map(side)
    lo = lambda q: surface(q) - 0.05
    hi = lambda q: surface(q) + height
    for loop in boundary_walk(tris):
        ring = [points[i] for i in loop]
        s = arc_lengths(ring, S)
        for k in range(len(ring)):
            j = (k + 1) % len(ring)
            mesh.face([to3d(ring[k], lo(ring[k])), to3d(ring[j], lo(ring[j])),
                       to3d(ring[j], hi(ring[j])), to3d(ring[k], hi(ring[k]))], mat,
                      [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], height + 0.05), (s[k], height + 0.05)])
    for fn in (lo, hi):
        for t in tris:
            mesh.face([to3d(points[i], fn(points[i])) for i in t], mat)


def emboss(mesh, loop, surface, side, height, mat, holes=()):
    to3d = side_map(side)
    lo = lambda p: surface(p) - 0.05
    hi = lambda p: surface(p) + height
    for ring in [loop, *holes]:
        m = len(ring)
        s = arc_lengths(ring, S)
        for k in range(m):
            j = (k + 1) % m
            mesh.face([to3d(ring[k], lo(ring[k])), to3d(ring[j], lo(ring[j])),
                       to3d(ring[j], hi(ring[j])), to3d(ring[k], hi(ring[k]))], mat,
                      [(s[k], 0.0), (s[k + 1], 0.0), (s[k + 1], height + 0.05), (s[k], height + 0.05)])
    for fn in (lo, hi):
        pts, tris = cdt(loop, holes)
        for t in tris:
            mesh.face([to3d(pts[i], fn(pts[i])) for i in t], mat)


def weld_t_junctions(bm, tolerance=1e-7):
    """Split open edges at vertices lying on them (font outlines can overlap collinearly)."""
    for _ in range(8):
        changed = False
        open_edges = [e for e in bm.edges if len(e.link_faces) < 2]
        loose = [e for e in open_edges if not e.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="EDGES")
            changed = True
            open_edges = [e for e in bm.edges if len(e.link_faces) < 2]
        candidates = sorted({v for e in open_edges for v in e.verts}, key=lambda v: tuple(v.co))  # deterministic
        for edge in open_edges:
            if not edge.is_valid:
                continue
            a, b = (v.co for v in edge.verts)
            d = b - a
            if d.length_squared < 1e-18:
                continue
            for vert in candidates:
                if not vert.is_valid or vert in edge.verts:
                    continue
                s = (vert.co - a).dot(d) / d.length_squared
                if 1e-4 < s < 1 - 1e-4 and (a + d * s - vert.co).length < tolerance:
                    _, new = bmesh.utils.edge_split(edge, edge.verts[0], s)
                    bmesh.ops.pointmerge(bm, verts=[new, vert], merge_co=vert.co)
                    changed = True
                    break
        if not changed:
            break


def text_mark(name, body, size, u, v, surface, collection, palette, mat, spacing=1.0, bold=0.0,
              height=0.2, resolution=3):
    font = bpy.data.curves.new(name, "FONT")
    font.body = body
    font.resolution_u = resolution
    font.size = size * S * MM
    font.space_character = spacing
    font.offset = bold * MM
    font.extrude = (height + 0.05) * MM / 2
    obj = bpy.data.objects.new(name, font)
    collection.objects.link(obj)
    centre = surface + (height - 0.05) / 2
    obj.matrix_world = Matrix(((-1, 0, 0, (U0 - u) * S * MM), (0, 0, 1, centre * MM),
                               (0, 1, 0, (V0 - v) * S * MM), (0, 0, 0, 1)))
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.convert(target="MESH")
    obj = bpy.context.object
    obj.name = name
    data = obj.data
    for layer in list(data.uv_layers):     # drop the font's own UV map
        data.uv_layers.remove(layer)
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-8)
    for _ in range(3):
        bmesh.ops.triangulate(bm, faces=list(bm.faces), quad_method="BEAUTY", ngon_method="BEAUTY")
        collapsed = [f for f in bm.faces if f.calc_area() <= 1e-13]
        if not collapsed:
            break
        bmesh.ops.delete(bm, geom=collapsed, context="FACES_ONLY")
        weld_t_junctions(bm)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.normal_update()
    limit = math.cos(math.radians(30))
    rotation = obj.matrix_world.to_3x3()
    layer = bm.loops.layers.uv.new("Lengthwise finish")
    for face in bm.faces:
        face.smooth = True
        normal = (rotation @ face.normal).normalized()
        u_axis = None
        for axis in (X_AXIS, Vector((0, 1, 0)), Vector((0, 0, 1))):
            candidate = axis - normal * normal.dot(axis)
            if candidate.length_squared > 0.10:
                u_axis = candidate.normalized()
                break
        v_axis = normal.cross(u_axis)
        for loop in face.loops:
            co = obj.matrix_world @ loop.vert.co
            loop[layer].uv = (0.5 + co.dot(u_axis) * 1000 / UV_TILE_MM, 0.5 + co.dot(v_axis) * 1000 / UV_TILE_MM)
    for edge in bm.edges:
        faces = edge.link_faces
        edge.smooth = len(faces) == 2 and faces[0].normal.dot(faces[1].normal) > limit
    bm.to_mesh(data)
    bm.free()
    data.materials.clear()
    data.materials.append(palette[mat])
    data.name = name
    return obj


# r17: raised markings stand MARK_RELIEF proud on their walls (r16: 0.1-0.22, close enough to the surface under them to
# depth-fight at a distance)
MARK_RELIEF = 0.45


def build_markings(design, collection, palette):
    """K-09 is the strongest mark. Every painted stroke is at least 0.4 mm wide: the serial uses
    a monoline face and acute graphic corners are blunted. The upper graphic is engraved in the
    housing; QC 04, its diamond and the inspection ticks are left to a texture decal."""
    parts = []
    flat = lambda p: W_UPPER
    parts.append(text_mark("Marking · K-09", "K-09", 15, 305 + C1B_DU, 221, W_UPPER, collection, palette, MARK_UPPER,
                           spacing=1.22, bold=0.09, height=MARK_RELIEF))
    serial = Mesh("Marking · L3 / 0241")
    emboss_region(serial, *stroke_text("L3 / 0241", 306.6 + C1B_DU, 236.9), flat, 1, MARK_RELIEF, MARK_UPPER)
    # r11: the glyphs' 30.0-degree joints are split on either side of the float round-off (moved 9 mm by C1b)
    parts.append(serial.finish(collection, palette, sharp_angle=29.9))
    mesh = Mesh("Marking · identifier bracket")
    emboss(mesh, blunt_corners(parse_path(BRACKET, max_straight=1e9)), flat, 1, MARK_RELIEF, MARK_UPPER)
    parts.append(mesh.finish(collection, palette))
    mesh = Mesh("Marking · grip zig-zag graphic")          # r16: the KG-22 emblem on the panel floor, both sides
    for side in (1, -1):
        for loop in grip_emblem_loops(side):
            emboss(mesh, loop, design.field, side, MARK_RELIEF, MARK_POLY)
    parts.append(mesh.finish(collection, palette))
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
                cross = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
                if math.hypot(*cross) > 1e-13:
                    kept.extend(tri)
            if len(kept) != len(indices):
                index["count"] = len(kept)
                struct.pack_into(f"<{len(kept)}{fmt}", binary, start, *kept)
                index["min"], index["max"] = [min(kept)], [max(kept)]


def order_materials(path):
    payload = path.read_bytes()
    size = struct.unpack_from("<I", payload, 12)[0]
    end = 20 + size
    gltf = json.loads(payload[20:end])
    binary = bytearray(payload[end:])
    clean_exported_triangles(gltf, binary)
    source = {entry["name"]: index for index, entry in enumerate(gltf["materials"])}
    order = [source[name] for name, *_ in FINISHES if name in source]
    gltf["materials"] = [gltf["materials"][index] for index in order]
    for model in gltf["meshes"]:
        for part in model["primitives"]:
            part["material"] = order.index(part["material"])
    encoded = json.dumps(gltf, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    header = struct.pack("<4s4I", b"glTF", 2, 20 + len(encoded) + len(payload) - end, len(encoded), 0x4E4F534A)
    path.write_bytes(header + encoded + binary)


def prepare_display(scene):
    scene.unit_settings.system = "METRIC"
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = (1600, 1100)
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
    data = bpy.data.cameras.new("K-09 review camera")
    data.type = "ORTHO"
    data.clip_start = 0.001
    scene.camera = bpy.data.objects.new("K-09 review camera", data)
    scene.collection.objects.link(scene.camera)
    target = Vector((0.012, 0, -0.025))
    scene.camera.location = target + 0.55 * Vector((0.65, 1.0, 0.32)).normalized()
    scene.camera.rotation_euler = (target - scene.camera.location).to_track_quat("-Z", "Y").to_euler()
    data.ortho_scale = 0.24


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


PLANAR_ANGLE = 0.02      # r10 (H4): faces within this many degrees of one plane form a planar region
PLANAR_NORMAL = 0.25     # ... when every corner normal is within this many degrees of the plane normal


def outline_planar(obj):
    """r10 (H4): re-triangulate exactly planar regions whose shading normals are flat from their outlines
    alone. A region is a connected set of faces with one material, coplanar within PLANAR_ANGLE, every corner
    normal within PLANAR_NORMAL of the plane normal and one affine UV map (no seam inside). Its new triangles
    are a constrained Delaunay triangulation of its boundary loops (no interior vertices); every other face
    and every corner normal is kept, so the rendered normal changes by at most 2 * PLANAR_NORMAL."""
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
    limit_a, limit_c = math.radians(PLANAR_ANGLE), math.cos(math.radians(PLANAR_NORMAL))   # angles: float32 normals
    loop_uv = {}
    for p in polys:
        for li in p.loop_indices:
            loop_uv[(p.index, me.loops[li].vertex_index)] = Vector(uvd[li].uv)
    keep_out = H4_KEEP_OUT.get(obj.name, set())       # r12: faces T1 changed stay out, as r11's normals kept them
    flat = [p.index not in keep_out and all(cn[li].dot(p.normal) > limit_c for li in p.loop_indices) for p in polys]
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
    if not regions:
        return 0, 0
    # Plan each region's outline triangulation.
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
        # One affine UV map over the region.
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

        def uvmap(p, su=su, sx=sx, sy=sy, gx=gx, gy=gy):
            return su + gx * (p.x - sx) + gy * (p.y - sy)

        if max((uvmap(p) - uv).length for p, uv in samples) > 1e-5:              # 2.5 um at 0.25 m per tile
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
        # The outline keeps its own UVs (the affine fit only proves the region is one linear UV map), so the new
        # triangles weld to their neighbours' UVs exactly.
        plans.append((set(region), new, n0, mat, {v: loop_uv[(f, v)] for f in region for v in polys[f].vertices}))
    if not plans:
        return 0, 0
    # Record every kept corner normal by (face's vertex set, vertex), rebuild, and set them back.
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


# ------------------------------------------------------------------ r11 Klali nodes

NODE_PARTS = {
    "action": ("Upper housing", "Front sight", "Rear sight", "Status indicator lens", "Marking · K-09",
               "Marking · L3", "Marking · identifier", "Slide screws"),
    "magazine": ("Magazine body", "Magazine cartridges", "Magazine follower", "Magazine baseplate"),
    "trigger": ("Trigger",),
}
NODE_ORDER = ("body", "magazine", "action", "trigger")        # Klali gunparts.mjs NODE_ORDER (the nodes used here)


def node_of(name):
    for node, prefixes in NODE_PARTS.items():
        if name.startswith(prefixes):
            return node
    return "body"


def klali_seat(points, out):
    """Klali gunholds.mjs magazineOf() seat, in mm: the middle of the magazine's top end (the box of what lies within
    0.6 in of its inmost point; across the gun, of what lies within 0.15 in), 0.3 in (or a quarter of its length)
    inside it along the way out."""
    depth = [p.dot(out) for p in points]
    first = min(depth)

    def centre(ps):
        return Vector(tuple((min(p[k] for p in ps) + max(p[k] for p in ps)) / 2 for k in range(3)))

    slab = centre([p for p, d in zip(points, depth) if d <= first + 0.6 * 25.4])
    tip = centre([p for p, d in zip(points, depth) if d <= first + 0.15 * 25.4])
    top = Vector((slab.x, tip.y, slab.z))
    inset = min(0.3 * 25.4, (max(depth) - first) / 4)
    return top + out * (first + inset - top.dot(out))


def assign_nodes(meshes, out, stem="k09"):
    """Klali nodes (gunparts.mjs): an empty per node at its pivot, its meshes parented with their origins there.
    Pivots follow gunholds.mjs: body at the origin; action at the centre of its box; trigger on its KT-1 pivot pin
    (r16, kf.trigger_node: it turns 12 degrees about +Y); magazine at its seat on the insertion axis. Writes
    <stem>-nodes.json, with the trigger's pull and the release buttons' press (KMR-1, along the flank normal; the
    buttons stay in the body node)."""
    groups = {name: [] for name in NODE_ORDER}
    for obj in meshes:
        groups[node_of(obj.name)].append(obj)
    for obj in meshes:                                   # bake any object transform (the font marking) into its mesh
        if obj.matrix_world != Matrix.Identity(4):
            obj.data.transform(obj.matrix_world)
            obj.matrix_world = Matrix.Identity(4)

    def points(objs):
        return [v.co * 1000.0 for o in objs for v in o.data.vertices]

    def box(objs):
        ps = points(objs)
        return (Vector(tuple(min(p[k] for p in ps) for k in range(3))), Vector(tuple(max(p[k] for p in ps) for k in range(3))))

    out_dir = Vector((world_dir(GRIP_DOWN).x, 0.0, world_dir(GRIP_DOWN).y)).normalized()
    # The slide's centre: the centre of the box of the slide and the parts on it (sights, lens), leaving out the
    # raised markings (0.2 mm reliefs on the left flank only), so the origin lies on the centre plane.
    lo, hi = box([o for o in groups["action"] if not o.name.startswith("Marking")])
    pivots = {"body": Vector((0.0, 0.0, 0.0)), "action": (lo + hi) / 2,
              "trigger": Vector((TRIGGER_PIVOT_W.x, 0.0, TRIGGER_PIVOT_W.y)),
              "magazine": klali_seat(points(groups["magazine"]), out_dir)}
    nodes = []
    collection_nodes = collection("00 Klali nodes")
    for name in NODE_ORDER:
        empty = bpy.data.objects.new(name, None)
        empty.empty_display_type = "PLAIN_AXES"
        empty.empty_display_size = 0.01
        empty.location = pivots[name] * MM
        collection_nodes.objects.link(empty)
        for obj in groups[name]:
            obj.data.transform(Matrix.Translation(-pivots[name] * MM))
            obj.parent = empty
            obj.matrix_parent_inverse = Matrix.Identity(4)
            obj.location = (0.0, 0.0, 0.0)
        nodes.append(empty)
    record = {"units": "mm, Blender frame (+X muzzle, +Y left, +Z up)",
              "pivots": {k: [round(c, 4) for c in v] for k, v in pivots.items()},
              "magazineOut": [round(c, 6) for c in out_dir],
              "trigger": kf.trigger_node(KG_F),
              "magazineRelease": {"parts": ["Magazine release · left", "Magazine release · right"],
                                  "press_mm": kf.MAG_RELEASE_TRAVEL, "direction": "along -y (left), +y (right)",
                                  "centre": [round(c, 4) for c in _w(MAG_CENTRE)]},
              "members": {k: sorted(o.name for o in v) for k, v in groups.items()}}
    (out / f"{stem}-nodes.json").write_text(json.dumps(record, indent=1, ensure_ascii=False), encoding="utf-8")
    print("Klali nodes:", {k: len(v) for k, v in groups.items()}, record["pivots"])
    return nodes


def main(out):
    if "--threads" not in sys.argv:
        print("K-09 build WARNING: not started with --threads 1; the GLB's tangents may differ in their last digit "
              "between runs (see the docstring)")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    out.mkdir(parents=True, exist_ok=True)
    detail = not BLOCKOUT
    palette = [material(*finish) for finish in FINISHES]
    mold, upper_group, parts, marks = (collection(name) for name in (
        "01 Molded frame, trigger guard and grip", "02 Upper housing and muzzle",
        "03 Separate visible parts", "04 Editable markings"))
    design = FrameDesign(detail)
    molded = [build_frame(design, mold, palette)]
    build_upper(upper_group, palette, detail)
    build_sights(parts, palette, detail)
    molded += build_trigger(parts, palette, detail)
    molded.append(build_heel_cap(design, parts, palette))
    if detail:
        build_controls(design, parts, palette)
        build_slide_screws(parts, palette)
        build_muzzle(upper_group, palette)
        build_indicator(upper_group, palette)
        build_markings(design, marks, palette)
        build_magazine(parts, palette)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if detail:
        for obj in meshes:
            regions, removed = outline_planar(obj)
            if regions:
                print(f"Outline triangulation (H4): {obj.name}: {regions} planar regions, {removed} triangles fewer")
    stem = "k09-blockout" if BLOCKOUT else kf.output_stem("k09", VARIANT)
    nodes = assign_nodes(meshes, out, stem) if detail else []
    bpy.ops.object.select_all(action="DESELECT")
    for obj in nodes:
        obj.select_set(True)
    for obj in meshes:
        triangles = obj.modifiers.new("Stable tangent export triangles", "TRIANGULATE")
        triangles.min_vertices = 5
        triangles.keep_custom_normals = True
        obj.select_set(True)
    prepare_display(bpy.context.scene)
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
    print(f"K-09 build ({VARIANT}): {len(meshes)} mesh objects, {total} triangles -> {destination}")


if __name__ == "__main__":
    main(Path(kf.out_dir_from_argv()).resolve())
