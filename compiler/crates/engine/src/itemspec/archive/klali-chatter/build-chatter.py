"""Build the original Chatter exterior display prop in Blender 4.5.

blender --background --factory-startup --python build-chatter.py -- <output-dir>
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


UNIT = 0.001
ART_SCALE = 0.272
FINISHES = (
    ("tan-polymer", (0.315, 0.243, 0.163), 0.00, 0.69),
    ("dark-polymer", (0.111, 0.091, 0.074), 0.00, 0.75),
    ("slide-steel", (0.105, 0.116, 0.132), 0.74, 0.47),
    ("satin-steel", (0.232, 0.244, 0.263), 0.84, 0.40),
    ("dark-hardware", (0.052, 0.059, 0.066), 0.17, 0.62),
    ("sight-mark", (0.59, 0.62, 0.55), 0.00, 0.7),
    ("shadow", (0.030, 0.034, 0.041), 0.00, 0.57),
)

def material(name, color, metallic=0.0, roughness=0.6):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1.0)
    result.metallic = metallic
    result.roughness = roughness
    result.use_backface_culling = True
    return result

def loft(name, rings, finish, collection, smooth=False):
    count = len(rings[0])
    points = [tuple(v * UNIT for v in point) for ring in rings for point in ring]
    faces = [tuple(reversed(range(count)))]
    for row in range(len(rings) - 1):
        for col in range(count):
            first = row * count + col
            second = row * count + (col + 1) % count
            faces.append((first, second, second + count, first + count))
    faces.append(tuple(range(len(points) - count, len(points))))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    for face in bm.faces:
        face.smooth = smooth
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(finish)
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    return obj

def silhouette_shell(finish, collection):
    # Front is authored +X. Photographic left-facing review uses the +Y flank.
    profile = (
        (-0.985, 0.0), (-0.998, 0.015), (-1.0, 0.09), (-0.982, 0.64),
        (-0.75, 0.944), (-0.66, 1.0), (0.66, 1.0), (0.75, 0.944),
        (0.982, 0.64), (1.0, 0.09), (0.998, 0.015), (0.985, 0.0),
    )
    # The rear plane slopes forward into the crown. The nose eases inward
    # transversely before its short cap so the bevel has depth in oblique.
    stations = (
        (-88.4, -83.4, 10.25, 0.6, 21.6),
        (-86.8, -81.6, 12.0, 0.1, 22.5),
        (-82.8, -79.2, 13.1, 0.0, 23.0),
        (-69.0, -68.6, 13.45, 0.0, 23.1),
        (93.0, 93.0, 13.45, 0.0, 23.1),
        (99.3, 98.5, 13.45, 0.14, 22.9),
        (102.8, 101.6, 13.18, 0.38, 22.46),
        (104.4, 103.2, 12.62, 0.77, 21.9),
        (105.55, 104.15, 11.89, 1.11, 21.4),
        (106.07, 104.51, 11.03, 1.4, 21.02),
    )
    rings = [
        [(bottom_x + (top_x - bottom_x) * h, y * width, bottom + (top - bottom) * h)
         for y, h in profile]
        for bottom_x, top_x, width, bottom, top in stations
    ]
    obj = loft("01 Slide exterior shell", rings, finish, collection)
    # Only the photographic nose's shoulder roll reads as curved; the broad
    # longitudinal side, roof and front plane stay flat.
    first_nose_band = 5
    for row in range(first_nose_band, len(stations) - 1):
        for col in (3, 4, 6, 7):
            obj.data.polygons[1 + row * len(profile) + col].use_smooth = True
    return obj

def side_tool(name, shape, depth, finish, collection):
    return loft(name, [[(x, y, z) for x, z in shape] for y in depth],
                finish, collection)

def hidden_tool(body, cutter, name):
    modifier = body.modifiers.new(name, "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.solver = "EXACT"
    modifier.material_mode = "TRANSFER"
    modifier.object = cutter
    cutter.hide_set(True)
    cutter.hide_render = True

def style_cutters(body, finish, recessed_finish, collection):
    # Make individual shallow slashes editable within each decorative group.
    bpy.ops.object.select_all(action="DESELECT")
    tools = []
    for side in (1, -1):
        for label, start, count, pitch, z0, z1 in (
            ("front", 43.7, 8, 4.75, 4.2, 16.6),
            ("rear", -82.4, 10, 5.06, 3.8, 18.1),
        ):
            for index in range(count):
                x = start + pitch * index
                height = z1 + (0.38 * (3 - min(index, 3)) if label == "rear" else 0.0)
                shift = 3.42
                width = 4.03
                shape = (
                    (x, z0 + 0.45), (x + 0.48, z0), (x + width, z0 + 0.34),
                    (x + width + shift, height - 0.42),
                    (x + width + shift - 0.18, height), (x + shift, height),
                )
                # The floor is skewed toward one lip so the opposite wall
                # exposes a broad sloped facet under ordinary side lighting.
                rear_taper = max(0.0, min(1.0, (-x - 70) / 16))
                floor = 11.72 - 1.1 * rear_taper
                center_x = x + (width + shift) * 0.5
                center_z = 0.5 * (z0 + height)
                floor_shape = [(center_x + (px - center_x) * 0.69 + 0.62,
                                center_z + (pz - center_z) * 0.69)
                               for px, pz in shape]
                floor_shape = [(px, pz + 0.3) for px, pz in floor_shape]
                rings = (
                    [(px, side * floor, pz) for px, pz in floor_shape],
                    [(px, side * 15, pz) for px, pz in shape],
                )
                cutter = loft(f"{label} groove {side:+d}-{index + 1}", rings,
                              finish, collection)
                tools.append(cutter)
    for obj in tools:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = tools[0]
    bpy.ops.object.join()
    grooves = bpy.context.object
    grooves.name = "Editable front and rear groove banks"
    hidden_tool(body, grooves, "Shallow diagonal exterior relief")

    shape = ((4.1, 18.7), (35.5, 18.7), (36.4, 19.1), (36.9, 20.0),
             (37.5, 24.7), (2.9, 24.7), (3.25, 20.0), (3.6, 19.1))
    top = side_tool("Editable closed crown relief", shape, (-6.55, 14.0),
                    recessed_finish, collection)
    hidden_tool(body, top, "Closed crown accent")
    relief = ((3.9, 9.25), (25.8, 9.25), (28.8, 9.65),
              (31.1, 10.85), (33.1, 13.0), (34.4, 16.5),
              (35.0, 20.8), (35.15, 24.8), (3.9, 24.8))
    side = side_tool("Editable reverse-side recess", relief, (-15, -7.5),
                     recessed_finish, collection)
    for index in range(2, 7):
        side.data.polygons[1 + index].use_smooth = True
    hidden_tool(body, side, "Shallow reverse-side exterior recess")
    outline = ((3.6, 22.0), (36.5, 22.0), (37.3, 24.5), (3.0, 24.5))
    crown = side_tool("Editable lowered exterior lip", outline, (-8.0, -6.2),
                      finish, collection)
    hidden_tool(body, crown, "Lowered crown lip")
    strip_outline = ((-43.2, 11.95), (-41.6, 10.95), (3.2, 10.95),
                     (3.2, 14.95), (-41.5, 14.95), (-43.3, 14.05))
    strip = side_tool("Editable rearward reverse-side strip", strip_outline,
                      (-15, -12.4), recessed_finish, collection)
    hidden_tool(body, strip, "Rearward closed strip recess")

def nose_face(finish, inset, collection):
    # Cosmetic concentric highlights on a solid front plate. The center is capped.
    sections = ((104.9, 5.83), (106.0, 5.61), (106.68, 5.33),
                (106.81, 4.66), (106.56, 4.30), (106.0, 4.08), (105.92, 3.95))
    divisions = 48
    rings = [
        [(x, radius * math.cos(i * math.tau / divisions),
          12.25 + radius * math.sin(i * math.tau / divisions))
         for i in range(divisions)]
        for x, radius in sections
    ]
    obj = loft("02 Closed front face and rim", rings, finish, collection)
    obj.data.materials.append(inset)
    for polygon in obj.data.polygons:
        positions = [obj.data.vertices[index].co for index in polygon.vertices]
        if max(point.x for point in positions) - min(point.x for point in positions) > 0.0001:
            polygon.use_smooth = True
        if all((point.y**2 + (point.z - 0.01225)**2) < 0.00432**2 for point in positions):
            polygon.material_index = 1

def camera(scene, direction, center, scale):
    target = Vector(center)
    camera = scene.camera
    camera.location = target + 0.55 * Vector(direction).normalized()
    camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.data.ortho_scale = scale

GRIP_SECTIONS = (
    (337, 548, 667, 10.5), (350, 540, 675, 11.9), (370, 524, 684, 13.4),
    (388, 509, 695, 14.1), (411, 499, 708, 14.9),
    (435, 514, 722, 14.8), (466, 528, 734, 14.7),
    (499, 541, 746, 14.8), (535, 552, 755, 15.1),
    (571, 562, 762, 15.1), (607, 571, 768, 14.9),
    (631, 574, 769, 14.5), (643, 570, 769, 13.8),
    (651, 562, 766, 13.0), (656, 555, 762, 12.0),
    (657.8, 558, 758, 11.5),
)

SIDE_TRACE = (
    (-1.00, 0.0), (-0.983, 0.32), (-0.928, 0.59), (-0.82, 0.79),
    (-0.67, 0.925), (-0.45, 0.992), (-0.19, 1.0), (0.14, 1.0),
    (0.41, 0.977), (0.66, 0.895), (0.84, 0.716),
    (0.955, 0.43), (1.0, 0.0),
)

def grip_depth(u, v):
    v = max(GRIP_SECTIONS[0][0], min(GRIP_SECTIONS[-1][0], v))
    for i, (first, second) in enumerate(zip(GRIP_SECTIONS, GRIP_SECTIONS[1:])):
        if v <= second[0]:
            before = GRIP_SECTIONS[max(0, i - 1)]
            after = GRIP_SECTIONS[min(len(GRIP_SECTIONS) - 1, i + 2)]
            span = second[0] - first[0]
            t = (v - first[0]) / span
            left, right, width = [
                (2*t**3 - 3*t*t + 1)*a + (t**3 - 2*t*t + t)*span*(b-prev)/(second[0]-before[0])
                + (-2*t**3 + 3*t*t)*b + (t**3 - t*t)*span*(nxt-a)/(after[0]-first[0])
                for prev,a,b,nxt in zip(before[1:], first[1:], second[1:], after[1:])
            ]
            break
    p = 2*(u - left)/(right - left) - 1
    return width * (1 - 0.58 * ease((abs(p) - 0.18) / 0.89))


# Controlling left-facing view of the approved component studies.
FRAME_OUTLINE = (
    (50, 242), (752, 242), (752, 273), (744, 286), (728, 292),
    (697, 296), (677, 313), (671, 333), (681, 366), (705, 405),
    (729, 456), (753, 520), (765, 575), (771, 618), (769, 648),
    (761, 654), (719, 658), (558, 657), (551, 654), (571, 641),
    (574, 620), (562, 573), (548, 520), (533, 474),
    (516, 437), (500, 421), (486, 416), (463, 422), (421, 428),
    (283, 427), (269, 425), (266, 420), (272, 404), (274, 338),
    (266, 324), (248, 316), (68, 315), (55, 311), (50, 300),
)
OPENING = (
    (287, 341), (288, 330), (298, 323), (397, 322), (427, 322),
    (446, 333), (457, 353), (467, 376), (466, 392), (456, 402),
    (434, 410), (408, 413), (308, 413), (291, 410), (287, 402),
)
SIDE_FIELDS = (
    ((555, 423), (585, 411), (627, 411), (671, 425), (697, 459),
     (714, 507), (707, 516), (683, 516), (648, 504), (617, 503),
     (586, 515), (575, 507), (561, 465)),
    ((582, 530), (609, 518), (642, 515), (681, 528), (717, 530),
     (731, 578), (722, 590), (701, 602), (632, 605), (614, 592),
     (595, 568)),
)
FRONT_FIELDS = (
    ((512, 451), (540, 444), (554, 452), (566, 492),
     (557, 510), (532, 519), (518, 501)),
    ((539, 530), (560, 519), (574, 527), (590, 562),
     (581, 577), (553, 579), (541, 567)),
    ((553, 604), (575, 592), (593, 599), (605, 621),
     (595, 638), (564, 638), (551, 621)),
)
REAR_FIELD = (
    (701, 434), (712, 443), (735, 495), (753, 550), (762, 588),
    (759, 630), (744, 633), (745, 588), (733, 538), (719, 488),
)
FOREBODY_RECESS = ((65, 292), (219, 291), (239, 304), (239, 309),
                   (70, 310), (63, 304))
CONTROL_POCKET = ((348, 255), (362, 251), (369, 258), (381, 285),
                  (379, 291), (365, 297), (357, 290), (350, 269))


def artwork(u, y, v):
    return ((431 - u) * ART_SCALE, y, (241 - v) * ART_SCALE)


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


def ease(t):
    t = max(0.0, min(1.0, t))
    return t*t*(3 - 2*t)


def curve_loop(points, fraction=0.31, divisions=5, spacing=7.0, sharp=()):
    points = [Vector(point) for point in points]
    curve = []
    for i, p in enumerate(points):
        if i in sharp:
            curve.append(p)
            continue
        before, after = points[i-1], points[(i+1) % len(points)]
        a = p.lerp(before, min(fraction, 17.0/(p-before).length))
        b = p.lerp(after, min(fraction, 17.0/(p-after).length))
        for j in range(divisions + 1):
            t = j / divisions
            curve.append(a.lerp(p,t).lerp(p.lerp(b,t),t))
    result = []
    for i, a in enumerate(curve):
        b = curve[(i+1) % len(curve)]
        count = max(1, math.ceil((b-a).length/spacing))
        result.extend(a.lerp(b, j/count) for j in range(count))
    return result


def contains(point, curve):
    u, v = point
    inside = False
    for index, (x, y) in enumerate(curve):
        xx, yy = curve[(index+1) % len(curve)]
        if (y > v) != (yy > v) and u < x + (xx-x)*(v-y)/(yy-y):
            inside = not inside
    return inside


def edges(curve):
    result = []
    for i, (u,v) in enumerate(curve):
        nu,nv = curve[(i+1) % len(curve)]
        du,dv = nu-u,nv-v
        length2 = du*du + dv*dv
        if length2 > 1e-12:
            result.append((u,v,du,dv,1/length2))
    return result


def distance(u,v, segments, limit=1e5):
    nearest = limit*limit
    for a,b,du,dv,length in segments:
        x,y = u-a,v-b
        if abs(x) > limit + abs(du) or abs(y) > limit + abs(dv):
            continue
        h = max(0.0, min(1.0, (x*du+y*dv)*length))
        nearest = min(nearest, (x-h*du)**2 + (y-h*dv)**2)
    return math.sqrt(nearest)


def molded_width(u, v):
    forebody = 13.25 - 2.55*(1-ease((u-50)/24))
    shoulder = 1.8*ease((u-447)/70)*ease((v-284)/82)
    rear_drop = 2.2*ease((u-669)/87)
    frame = forebody + shoulder - rear_drop
    guard = 7.6 + 4.7*ease((u-409)/102)
    guard_weight = ease((v-309)/37)*(1-ease((u-450)/83))
    frame += (guard-frame)*guard_weight

    grip_width = max(5.8, grip_depth(u, v))
    neck_width = 13.15 + 1.15*ease((v-352)/100) - 1.02*ease((u-663)/65)
    grip = neck_width + (grip_width-neck_width)*ease((v-410)/66)
    collar = 414 - 72*ease((u-479)/199)
    grip_weight = ease((v-collar+19)/41)
    return frame + (grip-frame)*grip_weight


def body_normals(data, gradients, count, pocket, floor):
    walls = set()
    rim = set()
    for poly in data.polygons:
        signs = [index >= count for index in poly.vertices]
        if any(signs) and not all(signs):
            walls.add(poly.index)
        else:
            normal = [Vector(gradients[index % count]) for index in poly.vertices]
            poly.use_smooth = any((n - normal[0]).length_squared > 0.000025 for n in normal)
            u = 431 - poly.center.x/(UNIT*ART_SCALE)
            v = 241 - poly.center.z/(UNIT*ART_SCALE)
            if 344 < u < 386 and 247 < v < 300:
                poly.use_smooth = False
                if contains((u,v),pocket) and not contains((u,v),floor):
                    rim.add(poly.index)
    bm = bmesh.new()
    bm.from_mesh(data)
    bm.faces.index_update()
    for edge in bm.edges:
        first, second = edge.link_faces
        a, b = first.index in walls, second.index in walls
        enters_rim = first.index in rim, second.index in rim
        alignment = first.normal.dot(second.normal)
        edge.smooth = a == b and enters_rim[0] == enters_rim[1] and alignment > 0.656
        if a and b and 0.656 < alignment < 0.99998:
            first.smooth = True
            second.smooth = True
        if all(enters_rim) and 0.85 < alignment < 0.99998:
            first.smooth = True
            second.smooth = True
    bm.to_mesh(data)
    bm.free()


def body_mesh(palette, group):
    outer = curve_loop(FRAME_OUTLINE, 0.32, 6, sharp=(0,1))
    opening = curve_loop(OPENING, 0.35, 6, 4.5)
    front_fields = [curve_loop(points,0.34,5,5.5) for points in FRONT_FIELDS]
    fields = (list(curve_loop(points,0.34,5,5.5) for points in SIDE_FIELDS)
              + front_fields + [curve_loop(REAR_FIELD,0.34,5,5.5)])
    forebody = curve_loop(FOREBODY_RECESS,0.31,5,7)
    pocket = curve_loop(CONTROL_POCKET,0.35,5,5)
    pocket_center = sum(pocket,Vector((0,0)))/len(pocket)
    pocket_floor = [p.lerp(pocket_center,0.20) for p in pocket]
    outer_edges, opening_edges = edges(outer), edges(opening)
    field_edges = [edges(field) for field in fields]
    forebody_edges = edges(forebody)
    pocket_edges = edges(pocket)
    pocket_floor_edges = edges(pocket_floor)

    def surface_depth(u,v):
        depth = molded_width(u,v)
        groove_u = ease((u-66)/13)*(1-ease((u-220)/18))
        groove_v = ease((v-291)/7)*(1-ease((v-306)/5))
        depth -= 0.78*groove_u*groove_v
        point = (u,v)
        if contains(point,pocket_floor):
            depth -= 0.65
        elif contains(point,pocket):
            outset = distance(u,v,pocket_edges,16.0)
            inset = distance(u,v,pocket_floor_edges,16.0)
            depth -= 0.65*outset/(outset+inset)
        for field, distances in zip(fields,field_edges):
            if contains((u,v),field):
                depth += 0.08*ease(distance(u,v,distances,10.0)/10.0)
        return depth

    constraints = []
    positions = []
    for loop in (outer, opening, forebody, pocket, pocket_floor, *fields):
        start = len(positions)
        positions.extend(loop)
        constraints.extend((start+i,start+(i+1)%len(loop)) for i in range(len(loop)))
    # Keep the last nose shoulder support edge aligned with the forebody plane.
    constraints.append((len(positions), len(positions) + 1))
    positions.extend((Vector((74, 242)), Vector((74, 317))))
    all_edges = outer_edges + opening_edges + forebody_edges + pocket_edges + pocket_floor_edges + [
        item for field in field_edges for item in field]
    excluded = 0
    for row, v in enumerate(range(243, 660, 6)):
        for col in range(122):
            u = 48 + 6*col + 3*(row%2)
            if not contains((u,v),outer) or contains((u,v),opening):
                continue
            # A straight frame plane needs no interior sampling. Keep the
            # band adjacent to feature contours and a full cell of support
            # wherever the authored width begins to depart from the plane.
            if 82 < u < 661 and 246 < v < 307 and distance(u,v,all_edges,10) >= 9.0:
                probes = ((u,v),(u-7,v-7),(u-7,v+7),(u+7,v-7),(u+7,v+7))
                if all(abs(surface_depth(a,b)-13.25) <= 1e-9 for a,b in probes):
                    excluded += 1
                    continue
            if distance(u,v,all_edges,1.5) >= 1.35:
                positions.append(Vector((u,v)))
    print(f"Preserved local contour support; omitted {excluded} flat interior samples per flank")

    occupied = list(range(len(outer)))
    aperture = list(range(len(outer),len(outer)+len(opening)))
    points, _, faces, _, _, origins = delaunay_2d_cdt(
        positions, constraints, [occupied,aperture], 1, 0.001, True)
    faces = [tuple(face) for face,source in zip(faces,origins)
             if 0 in source and 1 not in source]
    used = sorted({index for face in faces for index in face})
    remap = {index: i for i,index in enumerate(used)}
    points = [points[index] for index in used]
    faces = [tuple(remap[index] for index in face) for face in faces]
    depths = [surface_depth(u,v) for u,v in points]
    step = 0.22
    gradients = [
        ((surface_depth(u+step,v) - surface_depth(u-step,v)) / (2*step*ART_SCALE),
         (surface_depth(u,v+step) - surface_depth(u,v-step)) / (2*step*ART_SCALE))
        for u,v in points
    ]

    face_slots = []
    zones = []
    outline_edges = {}
    for face in faces:
        u,v = sum((points[i] for i in face),Vector((0,0)))/3
        face_slots.append(int(any(contains((u,v),field) for field in fields)))
        is_guard = 260 < u < 491 and 319 < v < 431
        zones.append(2 if is_guard else 3 if v > 365 and u > 480 else 1)
        for a,b in zip(face,(face[1],face[2],face[0])):
            if (b,a) in outline_edges:
                del outline_edges[b,a]
            else:
                outline_edges[a,b] = None

    count = len(points)
    vertices = [artwork(u,side*depth,v)
                for side in(-1,1) for (u,v),depth in zip(points,depths)]
    model_faces = (faces + [tuple(i+count for i in reversed(face)) for face in faces] +
                   [(a,b,b+count,a+count) for a,b in outline_edges])
    data = bpy.data.meshes.new("Continuous frame, guard and grip exterior")
    data.from_pydata([tuple(UNIT*c for c in vertex) for vertex in vertices], [], model_faces)
    for material in palette[:2]:
        data.materials.append(material)
    wraps = [int(any(contains((points[a]+points[b])/2, field) for field in front_fields))
             for a,b in outline_edges]
    for poly, slot in zip(data.polygons, face_slots*2 + wraps):
        poly.material_index = slot
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    if any(not edge.is_manifold for edge in bm.edges):
        raise ValueError("Expected one closed surface around the frame, grip and guard.")
    bm.to_mesh(data)
    bm.free()
    data.update()
    body_normals(data, gradients, count, pocket, pocket_floor)
    part = bpy.data.objects.new("Frame, trigger guard and grip · continuous molded shell", data)
    group.objects.link(part)
    for label, zone in (("Frame",1),("Trigger guard",2),("Grip",3)):
        indices = {index for face, value in zip(model_faces,zones*2) if value==zone for index in face}
        layer = part.vertex_groups.new(name=label)
        layer.add(sorted(indices),1.0,"REPLACE")
    return part


def photo_extrusion(name, points, transverse, surface, group):
    return loft(name, [[artwork(u,y,v) for u,v in points] for y in transverse],
                surface, group)


def faced_trim(name, points, transverse, surface, group):
    outline = [Vector(point) for point in points]
    center = sum(outline, Vector((0,0))) / len(outline)
    rings = []
    for y, inset in transverse:
        profile = [point.lerp(center, inset) for point in outline]
        rings.append([artwork(p.x, y, p.y) for p in profile])
    return loft(name, rings, surface, group)


def front_sight(palette, group):
    s = ((56, 159), (60, 150), (66, 146), (79, 145), (83, 150), (85, 159))
    faced_trim("Front sight", s, ((-2.5,0.045),(-2.37,0),(2.37,0),(2.5,0.045)),
               palette[4],group)
    s = ((62, 151), (65, 148), (68.5, 148), (68.5, 151.9))
    photo_extrusion("Front sight visual mark",s,(2.502,2.57),palette[5],group)


def rear_sight(palette, group):
    block = ((662,163),(681,155),(705,150),(725,149),(734,154),(735,163))
    photo_extrusion("Rear sight base",block,(-7.75,7.75),palette[4],group)
    for side in(-1,1):
        cheek = curve_loop(((687,155),(699,149),(707,143),(714,134),
                            (721,130),(732,130),(736,135),(737,146),
                            (735,155),(728,158)),0.17,2)
        faced_trim(f"Rear sight shoulder {side:+}",cheek,
                   ((side*2.6,0),(side*7.48,0),(side*7.73,0.06)),palette[4],group)


def heel_cap(palette, group):
    cross = SIDE_TRACE + tuple((x,-y) for x,y in reversed(SIDE_TRACE[1:-1]))
    rings = [[artwork(low+(high-low)*(x+1)*0.5,width*y,v)
              for x,y in cross] for v,low,high,width in (
        (650,575,747,11.2),(653,571,749,12.2),(656,570,751,12.6),
        (667,580,750,12.4),(670,586,744,10.8),
    )]
    obj = loft("Heel cap",rings,palette[4],group)
    for row in range(len(rings)-1):
        for col in (0,1,2,3,9,10,11,12,13,14,15,21,22,23):
            obj.data.polygons[1+row*len(cross)+col].use_smooth = True


def trigger(palette, group):
    shape = curve_loop(((407,315),(435,318),(450,337),(455,364),
                        (450,387),(442,403),(430,405),(428,398),
                        (438,380),(441,363),(433,338)),0.34,3)
    obj = faced_trim("Static trigger",shape,
                     ((-2.25,0.042),(-2.10,0),(2.10,0),(2.25,0.042)),
                     palette[4],group)
    count = len(shape)
    for row in range(3):
        for index in range(count):
            face = obj.data.polygons[1 + row*count + index]
            following = obj.data.polygons[1 + row*count + (index+1)%count]
            if 0.75 < face.normal.dot(following.normal) < 0.99998:
                face.use_smooth = True
                following.use_smooth = True


def frame_controls(palette, group, tools):
    profile = ((489,240),(546,244),(549,258),(545,271),(491,268),(485,261))
    for side in(-1,1):
        faced_trim(f"Flat side control {side:+}",profile,
                   ((side*12.45,0),(side*13.86,0),(side*14.03,0.04)),palette[4],group)
        for i in range(4):
            v = 248 + 4.5*i
            ridge = ((493,v),(542,v+2.6),(541,v+3.2),(493,v+0.6))
            photo_extrusion(f"Control ridge {side:+}-{i+1}",ridge,
                            (side*14.01,side*14.19),palette[4],group)
        thumb = ((497,364),(527,352),(538,362),(539,374),(509,386),(502,383))
        if side < 0:
            thumb = ((499,363),(524,354),(536,359),(539,369),(535,378),(506,385))
        lower = faced_trim(f"Lower side control {side:+}",thumb,
                           ((side*13.0,0),(side*15.01,0),(side*15.18,0.06)),palette[4],group)
        if side > 0:
            centers = [(507+5.2*col, 365+4.0*row-1.8*col, 15.18)
                       for row in range(3) for col in range(5)]
            small_cells("Lower control face checkering",centers,side,1.42,0.10,
                        palette[4],group)
        else:
            outline = [(521+4.1*math.cos(t*math.tau/24),369+4.1*math.sin(t*math.tau/24))
                       for t in range(24)]
            spot = photo_extrusion("Editable dark thumb-pad inset",outline,
                                   (-15.23,-14.96),palette[6],tools)
            hidden_tool(lower,spot,"Shallow thumb-pad inset")

        accent = curve_loop(((354,263),(357,259),(362,257),(367,260),
                             (374,278),(372,283),(368,286),(364,284),
                             (361,279)),0.29,3)
        photo_extrusion(f"Tilted fixed exterior insert {side:+}",accent,
                        (side*12.36,side*13.11),palette[4],group)
        for i in range(6):
            v = 262.8+3.35*i
            u = 357+0.40*(v-263)
            ridge = ((u,v),(u+7.55,v-2.6),(u+7.8,v-1.6),(u+0.25,v+1.0))
            photo_extrusion(f"Tilted insert ridge {side:+}-{i+1}",ridge,
                            (side*13.08,side*13.19),palette[4],group)

        for i, (u,v,size) in enumerate(((351,299,3.1),(419,285,4.0),(630,261,3.35))):
            pin_outline = [(u+size*math.cos(j*math.tau/16),v+size*math.sin(j*math.tau/16))
                           for j in range(16)]
            photo_extrusion(f"Small dark exterior pin {side:+}-{i+1}",pin_outline,
                            (side*12.8,side*13.52),palette[4],group)


def small_cells(name,centers,side,radius,height,finish,group):
    vertices = []
    faces = []
    for u,v,y in centers:
        base = len(vertices)
        for depth, width in ((-0.045,radius),(0.61*height,0.77*radius),(height,0.55*radius)):
            quad = ((u-width,v-width),(u+width,v-width),
                    (u+width,v+width),(u-width,v+width))
            vertices.extend(artwork(a,side*(y+depth),b) for a,b in quad)
        faces.extend(((base+3,base+2,base+1,base),
                      (base+8,base+9,base+10,base+11)))
        for offset in (0,4):
            for edge in range(4):
                a = base+offset+edge
                b = base+offset+(edge+1)%4
                faces.append((a,b,b+4,a+4))
    data = bpy.data.meshes.new(name)
    data.from_pydata([tuple(UNIT*c for c in point) for point in vertices],[],faces)
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces))
    bm.to_mesh(data)
    bm.free()
    data.materials.append(finish)
    obj = bpy.data.objects.new(name,data)
    group.objects.link(obj)


def index_texture(palette, group):
    centers = [(237+8.1*col+1.35*row,251+8.1*row)
               for row in range(6) for col in range(10)
               if not ((row>3 and col==0) or (row==5 and col==9))]
    surface = [(u,v,molded_width(u,v)) for u,v in centers]
    for side in (-1,1):
        small_cells(f"Forebody index patch {side:+}",surface,side,2.85,0.18,
                    palette[0],group)


def chatter_mark(palette, group):
    font = bpy.data.curves.new("CHATTER marking", "FONT")
    font.body = "CHATTER"
    font.align_x = "CENTER"
    font.size = 0.0035
    font.space_character = 1.18
    obj = bpy.data.objects.new("Subtle original maker marking", font)
    group.objects.link(obj)
    obj.data.materials.append(palette[4])
    obj.matrix_world = Matrix(((-1,0,0,0.001),(0,0,1,0.01343),(0,1,0,0.0081),(0,0,0,1)))
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.convert(target="MESH")
    data = bpy.context.object.data
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    collapsed = [face for face in bm.faces if face.calc_area() <= 1e-13]
    bmesh.ops.delete(bm, geom=collapsed, context="FACES_ONLY")
    loose = [vertex for vertex in bm.verts if not vertex.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.to_mesh(data)
    bm.free()


def add_uv(obj):
    data = obj.data
    data.update()
    uv = data.uv_layers.new(name="Lengthwise finish")
    axis_x = Vector((1,0,0))
    axis_y = Vector((0,1,0))
    grip = Vector((0.28,0,0.96))
    for face in data.polygons:
        center = obj.matrix_world @ face.center
        normal = (obj.matrix_world.to_3x3() @ face.normal).normalized()
        longitudinal = grip if center.z < -0.041 and center.x < -0.021 else axis_x
        if face.material_index == 1 and obj.name.startswith("Frame") and abs(normal.y) > 0.35:
            normal = axis_y if normal.y > 0 else -axis_y
        u = longitudinal - normal*normal.dot(longitudinal)
        if u.length_squared < 0.10:
            u = axis_y - normal*normal.dot(axis_y)
        u.normalize()
        v = normal.cross(u)
        for index in face.loop_indices:
            point = obj.matrix_world @ data.vertices[data.loops[index].vertex_index].co
            uv.data[index].uv = (0.5+point.dot(u)/0.25,0.5+point.dot(v)/0.25)


def clean_exported_label(gltf, binary):
    """Remove font triangles that collapse after glTF position conversion."""
    label = next(model for model in gltf["meshes"] if model["name"] == "CHATTER marking")
    views = gltf["bufferViews"]
    accessors = gltf["accessors"]
    for primitive in label["primitives"]:
        points = accessors[primitive["attributes"]["POSITION"]]
        index = accessors[primitive["indices"]]
        point_view = views[points["bufferView"]]
        index_view = views[index["bufferView"]]
        start = 8 + point_view.get("byteOffset", 0) + points.get("byteOffset", 0)
        stride = point_view.get("byteStride", 12)
        vertices = [struct.unpack_from("<3f", binary, start + i * stride)
                    for i in range(points["count"])]
        start = 8 + index_view.get("byteOffset", 0) + index.get("byteOffset", 0)
        fmt = {5123: "H", 5125: "I"}[index["componentType"]]
        indices = struct.unpack_from(f"<{index['count']}{fmt}", binary, start)
        kept = []
        for offset in range(0, len(indices), 3):
            face = indices[offset:offset + 3]
            a, b, c = [vertices[i] for i in face]
            ab = [b[i] - a[i] for i in range(3)]
            ac = [c[i] - a[i] for i in range(3)]
            cross = (ab[1]*ac[2] - ab[2]*ac[1], ab[2]*ac[0] - ab[0]*ac[2],
                     ab[0]*ac[1] - ab[1]*ac[0])
            if math.hypot(*cross) > 1e-13:
                kept.extend(face)
        index["count"] = len(kept)
        struct.pack_into(f"<{len(kept)}{fmt}", binary, start, *kept)
        if "min" in index:
            index["min"] = [min(kept)]
        if "max" in index:
            index["max"] = [max(kept)]


def order_materials(path):
    payload = path.read_bytes()
    size = struct.unpack_from("<I",payload,12)[0]
    end = 20+size
    gltf = json.loads(payload[20:end])
    binary = bytearray(payload[end:])
    clean_exported_label(gltf, binary)
    source = {entry["name"]: index for index,entry in enumerate(gltf["materials"])}
    order = [source[entry[0]] for entry in FINISHES]
    gltf["materials"] = [gltf["materials"][index] for index in order]
    for model in gltf["meshes"]:
        for part in model["primitives"]:
            part["material"] = order.index(part["material"])
    encoded = json.dumps(gltf,separators=(",",":")).encode()
    encoded += b" "*(-len(encoded)%4)
    header = struct.pack("<4s4I",b"glTF",2,20+len(encoded)+len(payload)-end,
                         len(encoded),0x4E4F534A)
    path.write_bytes(header+encoded+binary)


def prepare_display(scene):
    scene.unit_settings.system = "METRIC"
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x, scene.render.resolution_y = (1420,1065)
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.color_type = "MATERIAL"
    shading.studiolight_rotate_z = 0.43
    shading.show_shadows = False
    shading.show_cavity = True
    shading.cavity_type = "WORLD"
    shading.curvature_ridge_factor = 0.24
    shading.curvature_valley_factor = 0.36
    camera_data = bpy.data.cameras.new("Chatter review camera")
    camera_data.type = "ORTHO"
    camera_data.clip_start = 0.001
    scene.camera = bpy.data.objects.new("Chatter review camera", camera_data)
    scene.collection.objects.link(scene.camera)
    camera(scene,(0.65,1.0,0.32),(0.006,0,-0.043),0.238)


def main(out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    out.mkdir(parents=True,exist_ok=True)
    palette = [material(*finish) for finish in FINISHES]
    mold, slide, cutters, trim = [collection(name) for name in (
        "01 Molded frame, trigger guard and grip", "02 Slide and closed front face",
        "Editable slide detail cutters", "03 Separate visible parts",
    )]
    body_mesh(palette,mold)
    upper = silhouette_shell(palette[2],slide)
    style_cutters(upper,palette[2],palette[6],cutters)
    nose_face(palette[3],palette[6],slide)
    front_sight(palette,trim)
    rear_sight(palette,trim)
    heel_cap(palette,trim)
    trigger(palette,trim)
    frame_controls(palette,trim,cutters)
    index_texture(palette,trim)
    chatter_mark(palette,trim)
    for cutter in cutters.objects:
        add_uv(cutter)
    render_parts = [obj for group in (mold,slide,trim) for obj in group.objects if obj.type=="MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in render_parts:
        add_uv(obj)
        triangles = obj.modifiers.new("Stable tangent export triangles","TRIANGULATE")
        triangles.min_vertices = 5
        triangles.keep_custom_normals = True
        obj.select_set(True)
    prepare_display(bpy.context.scene)
    bpy.ops.wm.save_as_mainfile(filepath=str(out/"chatter.blend"))
    destination = out/"chatter.glb"
    bpy.ops.export_scene.gltf(filepath=str(destination), export_format="GLB",
                              use_selection=True, export_apply=True, export_yup=True,
                              export_tangents=True, export_animations=False,
                              export_skins=False, export_cameras=False)
    order_materials(destination)


if __name__ == "__main__":
    main(Path(sys.argv[sys.argv.index("--")+1]).resolve())
