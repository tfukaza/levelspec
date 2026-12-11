"""Author the tray-loading 1998 Bondi Blue desktop enclosure in metres.

Run Blender with --background --factory-startup --python and this path.
An optional path after -- writes a study GLB instead of the catalog companion.
"""

from json import dumps, loads
from math import cos, hypot, pi, sin
from pathlib import Path
from struct import Struct, pack, unpack_from
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def finish(name, color, roughness, opacity=1, metallic=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, opacity)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Alpha"].default_value = opacity
    shader.inputs["Metallic"].default_value = metallic
    if opacity < 1:
        mat.surface_render_method = "BLENDED"
    return mat


def normal_uv(face):
    axis = max(range(3), key=lambda component: abs(face.normal[component]))
    return [component for component in range(3) if component != axis]


def realize(name, vertices, faces, material, *, chart=None, smooth=True):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    work = bmesh.new()
    work.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(work, faces=list(work.faces))
    work.to_mesh(mesh)
    work.free()
    mesh.update()
    mesh.materials.append(material)
    uv = mesh.uv_layers.new(name="Meters")
    for face in mesh.polygons:
        face.use_smooth = smooth
        axes = normal_uv(face)
        for index in face.loop_indices:
            vertex = mesh.vertices[mesh.loops[index].vertex_index].co
            uv.data[index].uv = chart(vertex, face) if chart else (vertex[axes[0]], vertex[axes[1]])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def loft(name, rings, material, *, caps=True, closed=False, chart=None, smooth=True):
    width = len(rings[0])
    steps = len(rings) if closed else len(rings) - 1
    faces = []
    for row in range(steps):
        a = row * width
        b = ((row + 1) % len(rings)) * width
        for i in range(width):
            j = (i + 1) % width
            faces.append((a + i, a + j, b + j, b + i))
    if caps and not closed:
        faces.extend([tuple(reversed(range(width))), tuple(range(steps * width, (steps + 1) * width))])
    return realize(name, [point for ring in rings for point in ring], faces, material, chart=chart, smooth=smooth)


def rounded(width, height, radius, cx, cz, corner_steps=8):
    outline = []
    centers = ((1, 1), (-1, 1), (-1, -1), (1, -1))
    for corner, (sx, sz) in enumerate(centers):
        for i in range(corner_steps + 1):
            angle = (corner + i / corner_steps) * pi / 2
            outline.append((cx + sx * (width / 2 - radius) + radius * cos(angle),
                            cz + sz * (height / 2 - radius) + radius * sin(angle)))
    return outline


def face_y(z):
    return -0.225 + 0.248 * (z - 0.038)


def front_ring(dimensions, offset):
    return [(x, face_y(z) + offset, z) for x, z in rounded(*dimensions)]


def front_solid(name, dimensions, offsets, material):
    return loft(name, [front_ring(dimensions, offset) for offset in offsets], material)


def front_trim(name, sections, material):
    return loft(name, [front_ring(dimensions, offset) for dimensions, offset in sections], material, closed=True)


def outline_power(value, power):
    return abs(value) ** power if value >= 0 else -abs(value) ** power


# Each measured station follows the sloping Ice/Bondi seam: Y, half-width,
# crown, seam, belly, section rake, crown profile power, and belly profile power.
STATIONS = [
    (-0.1920, 0.178, 0.382, 0.0930, 0.027, 0.253, 0.29, 0.34),
    (-0.1830, 0.187, 0.395, 0.0970, 0.020, 0.235, 0.32, 0.37),
    (-0.1680, 0.191, 0.401, 0.1020, 0.016, 0.210, 0.38, 0.40),
    (-0.1360, 0.193, 0.401, 0.1080, 0.013, 0.155, 0.46, 0.43),
    (-0.0870, 0.188, 0.397, 0.1180, 0.010, 0.112, 0.51, 0.48),
    (-0.0410, 0.180, 0.391, 0.1280, 0.009, 0.071, 0.56, 0.54),
    ( 0.0050, 0.172, 0.379, 0.1380, 0.009, 0.037, 0.63, 0.59),
    ( 0.0470, 0.159, 0.361, 0.1460, 0.013, 0.010, 0.69, 0.65),
    ( 0.0890, 0.145, 0.338, 0.1550, 0.027, 0.000, 0.75, 0.71),
    ( 0.1290, 0.126, 0.315, 0.1630, 0.050, -0.023, 0.82, 0.77),
    ( 0.1660, 0.109, 0.285, 0.1690, 0.074, -0.044, 0.86, 0.84),
    ( 0.1940, 0.086, 0.257, 0.1760, 0.102, -0.042, 0.90, 0.89),
    ( 0.2110, 0.064, 0.229, 0.1820, 0.125, -0.028, 0.96, 0.95),
    ( 0.2195, 0.042, 0.210, 0.1860, 0.148, -0.020, 1.0, 1.0),
    ( 0.2220, 0.019, 0.196, 0.1875, 0.170, -0.010, 1.0, 1.0),
    ( 0.2230, 0.003, 0.188, 0.1840, 0.181, 0.000, 1.0, 1.0),
]


def cross_sections(stations, upper, seam_gap, count=26):
    result = []
    for depth, half, crown, seam, belly, lean, crown_shape, belly_shape in stations:
        edge = seam + seam_gap
        arc = []
        for i in range(count + 1):
            angle = pi * i / count
            power = crown_shape if upper else belly_shape
            x = half * outline_power(cos(angle), power)
            z = edge + ((crown if upper else belly) - edge) * abs(sin(angle)) ** power
            arc.append((x, depth + lean * (z - seam), z))
        result.append(arc)
    return result


def shield_stations():
    return [(y * 0.94 + 0.002, w * 0.95, top * 0.94 + 0.009, seam,
             bottom * 0.91 + 0.012, lean, up, down)
            for y, w, top, seam, bottom, lean, up, down in STATIONS[1:-1]]


def shield_rings():
    stations = shield_stations()
    return [up + list(reversed(down[1:-1]))
            for up, down in zip(cross_sections(stations, True, 0), cross_sections(stations, False, 0), strict=True)]


def screen_rings(width, height, cx, zc, material, name):
    def tube_coordinates(x, z):
        return (x - cx) / (width / 2), (z - zc) / (height / 2)

    def glass_y(x, z):
        u, v = tube_coordinates(x, z)
        return face_y(z) + 0.0028 + 0.006 * u * u + 0.004 * v * v

    rings = []
    for scale in (0.04, 0.12, 0.25, 0.40, 0.57, 0.73, 0.88, 1.0, 1.003):
        outline = rounded(width * scale, height * scale, 0.013 * scale, cx, zc)
        return_depth = 0.011 if scale > 1 else 0
        rings.append([(x, glass_y(x, z) + return_depth, z) for x, z in outline])
    tube = loft(name, rings, material, chart=lambda v, _: (v[0] / width + 0.5, (v[2] - zc) / height + 0.5))
    mesh = tube.data
    normals = [None] * len(mesh.loops)
    for face in mesh.polygons:
        vertices = [mesh.vertices[i].co for i in face.vertices]
        curved_glass = all(abs(y - glass_y(x, z)) < 0.00001 for x, y, z in vertices)
        for i, (x, _, z) in zip(face.loop_indices, vertices, strict=True):
            if curved_glass:
                u, v = tube_coordinates(x, z)
                normal = Vector((0.024 * u / width, -1, 0.248 + 0.016 * v / height)).normalized()
                normals[i] = normal
            else:
                normals[i] = face.normal.copy()
    mesh.normals_split_custom_set(normals)
    return tube


def foot(name, stations, material):
    rings = [[(x, y, z) for x, y in rounded(width, depth, radius, center_x, center_y, 4)]
             for z, center_x, center_y, width, depth, radius in stations]
    return loft(name, rings, material)


def smooth_stations(stations, divisions):
    def hermite(a, b, c, d, t):
        # Clamp each channel to its measured interval, including the crown and footprint.
        value = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
        return min(max(value, min(b, c)), max(b, c))

    result = []
    for i in range(len(stations) - 1):
        a = stations[max(i - 1, 0)]
        d = stations[min(i + 2, len(stations) - 1)]
        for step in range(divisions):
            t = step / divisions
            result.append(tuple(hermite(*values, t) for values in zip(a, stations[i], stations[i + 1], d, strict=True)))
    return result + stations[-1:]


FASCIA = (0.368, 0.350, 0.027, 0.207)
APERTURE = (0.308, 0.235, 0.014, 0.226)


def rounded_ray(profile, pivot, dx, dz):
    width, height, radius, center = profile
    low, high = 0.0, 2.0
    for _ in range(32):
        scale = (low + high) / 2
        x, z = scale * dx, pivot + scale * dz
        px = max(abs(x) - width / 2 + radius, 0)
        pz = max(abs(z - center) - height / 2 + radius, 0)
        if px * px + pz * pz > radius * radius:
            high = scale
        else:
            low = scale
    return low * dx, pivot + low * dz


def fair_housing(stations, sections, frost, bondi, ice):
    # Every material break lives on a shared quad edge. There is one exterior
    # through the front roll, no shoulder overlay or hidden exterior cap.
    belt = stations[0][3]
    body = [[Vector(point) for point in up + list(reversed(down[1:-1]))]
            for up, down in zip(cross_sections(stations, True, 0, sections),
                                cross_sections(stations, False, 0, sections), strict=True)]
    width, height, radius, center = FASCIA
    transition = []
    aperture = []
    for i, (end, after) in enumerate(zip(body[0], body[1], strict=True)):
        pivot = 0.096
        vertical = (center + height / 2 - pivot) if i <= sections else (pivot - center + height / 2)
        body_height = stations[0][2] - belt if i <= sections else belt - stations[0][4]
        x, z = rounded_ray(FASCIA, pivot, end.x * width / (2 * stations[0][1]),
                           (end.z - belt) * vertical / body_height)
        ax, az = rounded_ray(APERTURE, APERTURE[3], x * APERTURE[0] / width, (z - center) * APERTURE[1] / height)
        aperture.append((ax, face_y(az) + 0.003, az))
        nx = max(abs(x) - width / 2 + radius, 0) * (-1 if x < 0 else 1)
        nz = max(abs(z - center) - height / 2 + radius, 0) * (-1 if z < center else 1)
        length = hypot(nx, nz)
        nx, nz = nx / length, nz / length
        start = Vector((x, face_y(z) + 0.003, z))
        first = Vector((nx * 0.022, 0.248 * nz * 0.050, nz * 0.050))
        last = (after - end) * ((end.y - start.y) / (after.y - end.y))
        rise = max(sin(pi * i / sections), 0)
        split = 0.37 + 0.59 * rise ** 1.7
        transition.append((start, first, end, last, split))

    nose_steps, return_steps = 9, 16
    rollover = []
    for row in range(nose_steps + return_steps):
        points = []
        for front, first, back, last, split in transition:
            t = (row / nose_steps) * split if row <= nose_steps else split + (row - nose_steps) / return_steps * (1 - split)
            t2, t3 = t * t, t * t * t
            points.append(front * (2 * t3 - 3 * t2 + 1) + first * (t3 - 2 * t2 + t) +
                          back * (-2 * t3 + 3 * t2) + last * (t3 - t2))
        rollover.append(points)

    def inner(lip_width, lip_height, depth):
        return [(x * lip_width / APERTURE[0], face_y(APERTURE[3] + (z - APERTURE[3]) * lip_height / APERTURE[1]) + depth,
                APERTURE[3] + (z - APERTURE[3]) * lip_height / APERTURE[1]) for x, _, z in aperture]

    rings = [inner(0.303, 0.230, 0.028), inner(0.304, 0.231, 0.007), aperture, *rollover, *body]
    shell = loft("Continuous Ice and Bondi exterior", rings, frost)
    shell.data.materials.append(bondi)
    shell.data.materials.append(ice)
    per_ring = 2 * sections
    parting_row = 3 + nose_steps
    for face in shell.data.polygons:
        row, edge = divmod(face.index, per_ring)
        if parting_row <= row < len(rings) - 1:
            face.material_index = 1 if edge < sections else 2
    shell.data.polygons[-1].material_index = 2
    return shell


def oriented_loft(name, silhouettes, material, point, *, smooth=True):
    return loft(name, [[point(u, v, height) for u, v in outline] for outline, height in silhouettes],
                material, smooth=smooth)


def surface_insert(name, outline, back, front, material, point):
    u = sum(u for u, _ in outline) / len(outline)
    v = sum(v for _, v in outline) / len(outline)

    def rings(elevation, scales):
        return [[point(u + (x - u) * scale, v + (y - v) * scale, elevation) for x, y in outline]
                for scale in scales]

    subdivisions = (0.045, 0.22, 0.44, 0.65, 0.84, 1.0)
    return loft(name, rings(back, subdivisions) + rings(front, reversed(subdivisions)), material)


def follow_surface(obj, ray_origin, direction, component):
    bpy.context.view_layer.update()
    tree = BVHTree.FromObject(obj, bpy.context.evaluated_depsgraph_get())

    def cast(u, v):
        location, _, _, _ = tree.ray_cast(ray_origin(u, v), direction)
        if location is None:
            raise ValueError(f"{obj.name}: no surface through {(u, v)}")
        return location[component]

    return cast


def oval(width, height, u, v, steps=20):
    return [(u + 0.5 * width * cos(2 * pi * i / steps), v + 0.5 * height * sin(2 * pi * i / steps))
            for i in range(steps)]


def normal_field(obj):
    mesh = obj.data
    mesh.calc_loop_triangles()
    positions = [vertex.co.copy() for vertex in mesh.vertices]
    triangles = [tuple(triangle.vertices) for triangle in mesh.loop_triangles]
    corners = mesh.corner_normals
    normals = [[corners[i].vector.copy() for i in triangle.loops] for triangle in mesh.loop_triangles]
    original = {tuple(round(axis, 6) for axis in vertex.co): vertex.normal.copy() for vertex in mesh.vertices}
    tree = BVHTree.FromPolygons(positions, triangles, all_triangles=True)
    return tree, positions, triangles, normals, original


def restore_normals(obj, field, front_offset=None):
    tree, positions, triangles, normals, original = field
    mesh = obj.data
    result = [None] * len(mesh.loops)
    for face in mesh.polygons:
        front = front_offset is not None and all(
            abs(mesh.vertices[i].co.y - face_y(mesh.vertices[i].co.z) - front_offset) < 0.000015
            for i in face.vertices)
        for index, vertex in zip(face.loop_indices, face.vertices, strict=True):
            normal = face.normal.copy()
            point = mesh.vertices[vertex].co
            if not front:
                known = original.get(tuple(round(axis, 6) for axis in point))
                if known is not None and known.dot(normal) > 0.45:
                    normal = known
                else:
                    probe = point.lerp(face.center, 0.002)
                    nearest, plane, triangle, distance = tree.find_nearest(probe)
                    if nearest is not None and distance < 0.000045 and plane.dot(normal) > 0.965:
                        a, b, c = (positions[i] for i in triangles[triangle])
                        ab, ac, aw = b - a, c - a, nearest - a
                        denominator = ab.length_squared * ac.length_squared - ab.dot(ac) ** 2
                        if denominator > 1e-21:
                            s = (ac.length_squared * ab.dot(aw) - ab.dot(ac) * ac.dot(aw)) / denominator
                            t = (ab.length_squared * ac.dot(aw) - ab.dot(ac) * ab.dot(aw)) / denominator
                            na, nb, nc = normals[triangle]
                            normal = (na * (1 - s - t) + nb * s + nc * t).normalized()
            result[index] = normal
        face.use_smooth = True
    mesh.normals_split_custom_set(result)


def cut(target, cutters, name):
    bpy.ops.object.select_all(action="DESELECT")
    for tool in cutters:
        tool.select_set(True)
    bpy.context.view_layer.objects.active = cutters[0]
    if len(cutters) > 1:
        bpy.ops.object.join()
    tool = cutters[0]
    bpy.context.view_layer.objects.active = target
    operation = target.modifiers.new(name, "BOOLEAN")
    operation.operation = "DIFFERENCE"
    operation.solver = "EXACT"
    operation.object = tool
    bpy.ops.object.modifier_apply(modifier=operation.name)
    bpy.data.objects.remove(tool, do_unlink=True)


def face_ribs(frost):
    outer = rounded(*FASCIA[:3], 0, FASCIA[3])
    aperture = rounded(*APERTURE[:3], 0, APERTURE[3])

    def span(shape, x):
        return sorted(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])
                      for a, b in zip(shape, shape[1:] + shape[:1], strict=True)
                      if min(a[0], b[0]) <= x < max(a[0], b[0]))

    vertices, faces = [], []
    for column in range(-64, 65):
        x = column * 0.00275
        lo, hi = span(outer, x)
        lo, hi = max(lo + 0.0025, 0.104), hi - 0.0028
        glass = span(aperture, x)
        bands = [(lo, hi)] if not glass else [(lo, glass[0] - 0.0025), (glass[1] + 0.0025, hi)]
        for low, high in bands:
            if high - low < 0.005:
                continue
            head = len(vertices)
            for z, amplitude in ((low, 0.0), (low + 0.0015, 1.0), (high - 0.0015, 1.0), (high, 0.0)):
                for offset, relief in ((-0.00019, 0), (0, 0.000085), (0.00019, 0)):
                    vertices.append((x + offset, face_y(z) + 0.003 - amplitude * relief, z))
            for step in range(3):
                row = head + step * 3
                faces.extend([(row + i, row + i + 1, row + i + 4, row + i + 3) for i in range(2)])
    ribs = realize("Fine molded Ice fascia flutes", vertices, faces, frost, smooth=False)
    for face in ribs.data.polygons:
        if face.normal.y > 0:
            raise ValueError("Front tooling strips must face the viewer")


def fascia_detail(fascia, frost, controls, gasket, mask, pilot):
    trench = front_solid("Utility panel seam cutter", (0.347, 0.0015, 0.00045, 0, 0.0966, 3), (-0.009, 0.007), frost)
    tray_shape = (0.136, 0.0257, 0.0036, -0.002, 0.0825, 6)
    tray = front_solid("Tray recess cutter", tray_shape, (-0.009, 0.009), frost)
    cut(fascia, [trench], "Molded utility panel seam")
    cut(fascia, [tray], "Recessed drive tray")
    front_solid("Tray perimeter seat", (0.1358, 0.0255, 0.0035, -0.002, 0.0825, 6), (0.0087, 0.011), gasket)
    front_solid("Flush optical disc drawer", (0.133, 0.0232, 0.0031, -0.002, 0.0825, 6), (0.0041, 0.0092), frost)
    front_solid("Fine drawer release", (0.011, 0.0027, 0.0011, 0.050, 0.079, 4), (0.0034, 0.005), controls)

    face_point = lambda x, z, inset: (x, face_y(z) + inset, z)
    for side in (-1, 1):
        cx = 0.133 * side
        seat = front_solid(f"Stereo capsule cutter {side}", (0.0638, 0.0334, 0.015, cx, 0.073, 6), (-0.008, 0.011), frost)
        cut(fascia, [seat], f"Recessed stereo field {side}")
        speaker = front_solid(f"Inset Bondi speaker capsule {side}", (0.0622, 0.0318, 0.0149, cx, 0.073, 6), (0.0064, 0.0115), controls)
        simpler = speaker.copy()
        simpler.name = f"Distance {speaker.name}"
        simpler.data = speaker.data.copy()
        bpy.context.collection.objects.link(simpler)
        speaker_normals = normal_field(speaker)
        front_solid(f"Dark acoustic mesh backing {side}", (0.055, 0.025, 0.011, cx, 0.073, 6), (0.0113, 0.0127), gasket)
        ports = []
        for row in range(-4, 5):
            for column in range(-5, 6):
                x = cx + (0.0062 + column * 0.00245) * side
                z = 0.073 + row * 0.00245
                if abs(row) == 4 and abs(column) > 2:
                    continue
                outline = oval(0.00128, 0.00128, x, z, 8)
                ports.append(oriented_loft("Speaker aperture cutter", [(outline, 0.003), (outline, 0.013)], controls, face_point))
        inner_x = cx - 0.0189 * side
        if side < 0:
            window = oval(0.011, 0.015, inner_x, 0.073, 20)
            ports.append(oriented_loft("IrDA seat cutter", [(window, 0.003), (window, 0.013)], controls, face_point))
            lens = oval(0.0105, 0.0145, inner_x, 0.073, 20)
            oriented_loft("Recessed infrared window", [(lens, 0.0077), (lens, 0.011)], mask, face_point)
        else:
            for index, z in enumerate((0.0683, 0.0777), start=1):
                socket = oval(0.0058, 0.0058, inner_x, z, 16)
                ports.append(oriented_loft("Audio jack socket cutter", [(socket, 0.003), (socket, 0.013)], controls, face_point))
                bore = oval(0.0044, 0.0044, inner_x, z, 16)
                oriented_loft(f"Recessed front audio jack {index}", [(bore, 0.008), (bore, 0.012)], mask, face_point)
        cut(speaker, ports, "Perforations through speaker and socket panel")
        restore_normals(speaker, speaker_normals, front_offset=0.0064)

    for label, x, z, radius in [("Power key", 0.085, 0.080, 0.0043), ("Microphone", 0, 0.373, 0.00145)]:
        seat = oval(radius * 2, radius * 2, x, z, 20)
        cut(fascia, [oriented_loft("Small control seat cutter", [(seat, -0.008), (seat, 0.008)], frost, face_point)], label)
        inset = oval(radius * 1.68, radius * 1.68, x, z, 20)
        oriented_loft(label, [(inset, 0.0038), (inset, 0.010)], controls if label == "Power key" else mask, face_point)
    dot = oval(0.0027, 0.0027, 0.085, 0.080, 12)
    oriented_loft("Front status lens", [(dot, 0.0030), (dot, 0.0040)], pilot, face_point)


def rear_detail(upper, shield, frost, bondi, gasket):
    roof = follow_surface(upper, lambda x, y: (x, y, 1), Vector((0, 0, -1)), 2)
    point = lambda x, y, h: (x, y, roof(x, y) + h)
    outline = rounded(0.131, 0.078, 0.030, 0, 0.123, 12)
    outer = rounded(0.132, 0.079, 0.0305, 0, 0.123, 12)
    cut(upper, [oriented_loft("Rear grip seat cutter", [(outer, -0.007), (outer, 0.013)], bondi, point)],
        "Seat for Ice handle insert")
    handle = surface_insert("Molded Ice handle frame and transverse grip", outline, -0.012, -0.0010, frost, point)
    handle_normals = normal_field(handle)
    for y, width in [(0.106, 0.103), (0.140, 0.101)]:
        hole = rounded(width, 0.023, 0.010, 0, y, 8)
        tool = oriented_loft("Finger opening tool", [(hole, -0.026), (hole, 0.010)], gasket, point)
        dup = oriented_loft("Finger pocket in blue casting", [(hole, -0.027), (hole, 0.010)], gasket, point)
        cut(handle, [tool], "Finger slot in molded grip frame")
        cut(upper, [dup], "Recess behind carry frame")
        smaller = rounded(width - 0.0004, 0.0226, 0.0098, 0, y, 8)
        surface_insert("Dark blind finger pocket backing", smaller, -0.0165, -0.0145, gasket, point)
    restore_normals(handle, handle_normals)

    vents = []
    for y, width in [(0.069, 0.124), (0.060, 0.138), (0.051, 0.150)]:
        outline = rounded(width, 0.0034, 0.0014, 0, y, 5)
        vents.append(oriented_loft("Crown louvre cutter", [(outline, -0.007), (outline, 0.008)], gasket, point))
        inner = rounded(width - 0.001, 0.003, 0.00125, 0, y, 5)
        surface_insert("Dark throat of crown louvre", inner, -0.0075, -0.0049, gasket, point)
    cut(upper, vents, "Three crown louvres")

    shield_normals = normal_field(shield)
    wall = follow_surface(shield, lambda y, z: (0.5, y, z), Vector((-1, 0, 0)), 0)
    side_point = lambda y, z, offset: (wall(y, z) + offset, y, z)
    air = []
    for row in range(8):
        for column in range(6):
            hole = oval(0.0015, 0.0015, -0.129 + column * 0.0030, 0.168 + row * 0.0030, 8)
            air.append(oriented_loft("Shield ventilation hole", [(hole, -0.002), (hole, 0.005)], gasket, side_point))
    cut(shield, air, "Blind ventilation recesses in the RF shield")
    restore_normals(shield, shield_normals)


def io_detail(lower, ice, controls, gasket):
    skin = follow_surface(lower, lambda y, z: (0.5, y, z), Vector((-1, 0, 0)), 0)
    point = lambda y, z, offset: (skin(y, z) + offset, y, z)
    outline = rounded(0.109, 0.072, 0.012, -0.054, 0.074, 12)
    outer = rounded(0.111, 0.074, 0.0125, -0.054, 0.074, 12)
    cut(lower, [oriented_loft("Ice right-side door seat cutter", [(outer, -0.009), (outer, 0.013)], ice, point)],
        "Right-side port compartment")
    surface_insert("Tinted Ice right access door", outline, -0.006, -0.00045, ice, point)
    handle_y, handle_z = -0.089, 0.075
    ring_sections = [(oval(0.018, 0.018, handle_y, handle_z), -0.0015),
                     (oval(0.018, 0.018, handle_y, handle_z), 0.0008),
                     (oval(0.0151, 0.0151, handle_y, handle_z), 0.0013),
                     (oval(0.0124, 0.0124, handle_y, handle_z), -0.0014)]
    loft("Bondi circular access catch", [[point(y, z, offset) for y, z in edge] for edge, offset in ring_sections],
         controls, closed=True)
    for slot_y, slot_z, width, height in [(-0.040, 0.096, 0.014, 0.006), (-0.021, 0.096, 0.013, 0.006),
                                          (-0.036, 0.079, 0.012, 0.009), (-0.014, 0.079, 0.012, 0.008)]:
        port = rounded(width, height, 0.001, slot_y, slot_z, 4)
        surface_insert("Fine port behind the Ice door", port, -0.014, -0.0095, gasket, point)

    back = follow_surface(lower, lambda x, z: (x, 0.5, z), Vector((0, -1, 0)), 1)
    back_point = lambda x, z, offset: (x, back(x, z) + offset, z)
    ac = rounded(0.037, 0.021, 0.007, 0.050, 0.136, 7)
    ac_cutter = oriented_loft("Rear mains power cavity cutter", [(ac, -0.010), (ac, 0.008)], gasket, back_point)
    cut(lower, [ac_cutter], "Recessed rear mains inlet")
    ac_wall = rounded(0.034, 0.018, 0.006, 0.050, 0.136, 7)
    surface_insert("Dark mains connector well", ac_wall, -0.0100, -0.0072, gasket, back_point)


def remove_empty_triangles(document, binary):
    if unpack_from("<4s", binary, 4)[0] != b"BIN\x00":
        raise ValueError("Expected the glTF binary chunk")

    def storage(accessor_id, size):
        accessor = document["accessors"][accessor_id]
        view = document["bufferViews"][accessor["bufferView"]]
        return accessor, 8 + view.get("byteOffset", 0) + accessor.get("byteOffset", 0), view.get("byteStride", size)

    xyz = Struct("<3f")
    index_formats = {5121: Struct("<B"), 5123: Struct("<H"), 5125: Struct("<I")}
    for mesh in document["meshes"]:
        for primitive in mesh["primitives"]:
            if primitive.get("mode", 4) != 4:
                raise ValueError("Expected Blender to export only triangles")
            position, origin, pitch = storage(primitive["attributes"]["POSITION"], xyz.size)
            if position["componentType"] != 5126 or position["type"] != "VEC3":
                raise ValueError("Expected unpacked glTF positions")
            points = [xyz.unpack_from(binary, origin + i * pitch) for i in range(position["count"])]
            index_id = primitive["indices"]
            fmt = index_formats[document["accessors"][index_id]["componentType"]]
            accessor, origin, pitch = storage(index_id, fmt.size)
            indices = [fmt.unpack_from(binary, origin + i * pitch)[0] for i in range(accessor["count"])]
            surviving = []
            if len(indices) % 3:
                raise ValueError("Incomplete glTF triangle")
            for i in range(0, len(indices), 3):
                a, b, c = indices[i:i + 3]
                ab = [end - start for start, end in zip(points[a], points[b], strict=True)]
                ac = [end - start for start, end in zip(points[a], points[c], strict=True)]
                cross = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
                if any(cross):
                    surviving.extend((a, b, c))
            if len(surviving) == len(indices):
                continue
            if sum(other.get("indices") == index_id for m in document["meshes"] for other in m["primitives"]) != 1:
                raise ValueError("Cannot compact a shared triangle index accessor")
            if not surviving:
                raise ValueError("A glTF primitive has no triangles with area")
            # The surviving indices retain their original order. Keep the buffer view length
            # and downstream offsets intact while shortening the accessor within that view.
            for i, index in enumerate(surviving):
                fmt.pack_into(binary, origin + i * pitch, index)
            accessor["count"] = len(surviving)
            if "min" in accessor:
                accessor["min"] = [min(surviving)]
            if "max" in accessor:
                accessor["max"] = [max(surviving)]


def export(path, ordered):
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_apply=True)
    source = path.read_bytes()
    size, kind = unpack_from("<I4s", source, 12)
    if kind != b"JSON":
        raise ValueError("Expected a glTF JSON chunk")
    document = loads(source[20:20 + size])
    by_name = {mat["name"]: i for i, mat in enumerate(document["materials"])}
    order = [by_name[name] for name in ordered if name in by_name]
    if len(order) != len(by_name):
        raise ValueError(f"Unbound monitor material slots {set(by_name) - set(ordered)}")
    remap = {before: after for after, before in enumerate(order)}
    document["materials"] = [document["materials"][i] for i in order]
    for mesh in document["meshes"]:
        for primitive in mesh["primitives"]:
            primitive["material"] = remap[primitive["material"]]
    visible = document["scenes"][0]["nodes"]
    node_name = lambda i: document["nodes"][i]["name"]
    detailed_nodes = [i for i in visible if not node_name(i).startswith("Distance ")]
    distance_equivalents = {node_name(i)[len("Distance "):] for i in visible if node_name(i).startswith("Distance ")}
    distance_nodes = [i for i in visible if node_name(i) not in distance_equivalents and not node_name(i).startswith("Fine ")]
    document["scenes"] = [{"name": "Detail", "nodes": detailed_nodes}, {"name": "Distance", "nodes": distance_nodes}]
    binary = bytearray(source[20 + size:])
    remove_empty_triangles(document, binary)
    encoded = dumps(document, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    encoded += b" " * (-len(encoded) % 4)
    path.write_bytes(pack("<4sIII4s", b"glTF", 2, 20 + len(encoded) + len(binary), len(encoded), b"JSON") + encoded + binary)


bpy.ops.wm.read_factory_settings(use_empty=True)
phosphor = finish("Active phosphor", (0.022, 0.035, 0.060), 0.22)
mask = finish("Graphite glass mask", (0.014, 0.020, 0.023), 0.18)
gasket = finish("Smoked CRT seal", (0.045, 0.055, 0.061), 0.40)
frost = finish("Ice front and tool tray", (0.63, 0.71, 0.73), 0.37)
controls = finish("Bondi controls", (0.028, 0.134, 0.172), 0.37)
bondi = finish("Bondi upper casting", (0.024, 0.142, 0.191), 0.32, 0.66)
ice = finish("Ice lower casting", (0.66, 0.74, 0.77), 0.35, 0.87)
steel = finish("Closed RF steel shield", (0.30, 0.36, 0.39), 0.41, metallic=0.62)
pilot = finish("Small status pilot", (0.14, 0.34, 0.25), 0.38)

stations = smooth_stations(STATIONS, 5)[3 * 5:]
housing = fair_housing(stations, 48, frost, bondi, ice)
housing_normals = normal_field(housing)
shield = loft("Continuous opaque RF shield", shield_rings(), steel)
shield_copy = shield.copy()
shield_copy.name = f"Distance {shield.name}"
shield_copy.data = shield.data.copy()
bpy.context.collection.objects.link(shield_copy)

front_trim("Recessed smoky CRT seat", [
    ((0.305, 0.232, 0.013, 0, 0.226), 0.0105),
    ((0.304, 0.231, 0.013, 0, 0.226), 0.0079),
    ((0.302, 0.228, 0.012, 0, 0.226), 0.0072),
    ((0.300, 0.226, 0.011, 0, 0.226), 0.012),
    ((0.303, 0.229, 0.012, 0, 0.226), 0.021),
], gasket)
front_trim("Opaque printed CRT perimeter mask", [
    ((0.302, 0.228, 0.012, 0, 0.226), 0.0118),
    ((0.300, 0.226, 0.011, 0, 0.226), 0.0098),
    ((0.280, 0.210, 0.010, 0, 0.226), 0.0094),
    ((0.279, 0.209, 0.010, 0, 0.226), 0.016),
    ((0.301, 0.227, 0.012, 0, 0.226), 0.021),
], mask)
screen_rings(0.2808, 0.2108, 0, 0.226, phosphor, "Domed thirteen-point-eight-inch active tube")

for side in (-1, 1):
    foot(f"Aft molded anti-skid foot {side}", [(0, 0.051 * side, 0.046, 0.022, 0.030, 0.008),
         (0.003, 0.051 * side, 0.046, 0.025, 0.033, 0.009),
         (0.023, 0.051 * side, 0.043, 0.038, 0.043, 0.013)], frost)
foot("Front retractable Bondi toe", [(0, 0, -0.147, 0.155, 0.034, 0.008),
     (0.0035, 0, -0.149, 0.166, 0.045, 0.011), (0.023, 0, -0.132, 0.186, 0.055, 0.012)], controls)

fascia_detail(housing, frost, controls, gasket, mask, pilot)
face_ribs(frost)
housing_far = housing.copy()
housing_far.name = f"Distance {housing.name}"
housing_far.data = housing.data.copy()
bpy.context.collection.objects.link(housing_far)
restore_normals(housing_far, housing_normals, front_offset=0.003)
rear_detail(housing, shield, frost, bondi, gasket)
io_detail(housing, ice, controls, gasket)
restore_normals(housing, housing_normals, front_offset=0.003)

materials = [mat.name for mat in (phosphor, mask, gasket, frost, controls, bondi, ice, steel, pilot)]
arguments = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
path = Path(arguments[0]).resolve() if arguments else (
    Path(__file__).resolve().parents[1] / "assets" / "tokyo-y2k" / "furniture" / "translucent-crt-body.glb")
path.parent.mkdir(parents=True, exist_ok=True)
export(path, materials)
