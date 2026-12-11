"""Author the close-view reception accessory companions in Blender, in metres."""

import math
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector


artifact_root, catalog_root = map(Path, sys.argv[sys.argv.index("--") + 1:])
bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, rgba):
    value = bpy.data.materials.new(name)
    value.diffuse_color = rgba
    return value


def mesh(name, vertices, faces, materials):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    for value in materials:
        data.materials.append(value)
    return obj


def text(label, font, width, position, ink, vertical=False):
    data = bpy.data.curves.new(label, "FONT")
    data.body = label
    data.font = font
    data.resolution_u = 6
    obj = bpy.data.objects.new(label, data)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.update()
    obj.scale = [width / obj.dimensions.x] * 3
    obj.location = position
    if vertical:
        obj.rotation_euler.x = math.pi / 2
    data.materials.append(ink)
    return obj


def pack_planar(objects, name, plane):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.data.transform(obj.matrix_world)
    obj.matrix_world = Matrix.Identity(4)
    obj.name = name
    chart = obj.data.uv_layers.new(name="Print sheet")
    for loop in obj.data.loops:
        point = obj.data.vertices[loop.vertex_index].co
        chart.data[loop.index].uv = point.x, point[plane]
    return obj


def export(obj, filename):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(filepath=str(catalog_root / filename), export_format="GLB", use_selection=True)


ivory = material("Warm white print", (0.81, 0.81, 0.71, 1))
roman = bpy.data.fonts.load("C:/Windows/Fonts/segoeui.ttf")
japanese = bpy.data.fonts.load("C:/Windows/Fonts/YuGothM.ttc")
separator = mesh("Legend separator", [(-0.013, 0, 0.028), (-0.009, 0, 0.028), (-0.009, 0, 0.074), (-0.013, 0, 0.074)], [(0, 1, 2, 3)], [ivory])
marking = pack_planar([
    text("受付", japanese, 0.068, (-0.098, 0, 0.039), ivory, True),
    text("RECEPTION", roman, 0.095, (0.006, 0, 0.044), ivory, True),
    separator,
], "Desk blade lettering", 2)
export(marking, "reception-desk-sign-lettering.glb")


def oval_print(name, center, axes, rotation, thickness):
    vertices = []
    rotation_matrix = Matrix.Rotation(rotation, 2)
    for offset in (0, thickness):
        for index in range(96):
            angle = math.tau * index / 96
            point = rotation_matrix @ Vector(((axes[0] - offset) * math.cos(angle), (axes[1] - offset) * math.sin(angle)))
            vertices.append((center[0] + point.x, center[1] + point.y, 0))
    faces = [(i, (i + 1) % 96, (i + 1) % 96 + 96, i + 96) for i in range(96)]
    return mesh(name, vertices, faces, [ivory])


cover = pack_planar([
    text("FORM / 02", roman, 0.110, (0.018, 0.212, 0), ivory),
    text("TOKYO    2002", roman, 0.061, (0.018, 0.029, 0), ivory),
    oval_print("Orbit A", (0.093, 0.122), (0.064, 0.046), 0.37, 0.0015),
    oval_print("Orbit B", (0.093, 0.122), (0.062, 0.036), -0.48, 0.0018),
], "Publication cover print", 1)
export(cover, "reception-publications-print.glb")


glaze = material("Muted celadon glaze", (0.18, 0.34, 0.26, 1))
stoneware = material("Unglazed foot ring", (0.23, 0.20, 0.16, 1))

# Start at the recessed underside and follow the foot, shoulder, rolled rim,
# inner wall and basin. Both poles close the one-piece vessel.
profile = [
    (0.000, 0.0030), (0.044, 0.0030), (0.049, 0.0010), (0.050, 0.0000),
    (0.057, 0.0000), (0.060, 0.0012), (0.060, 0.0060), (0.063, 0.0090),
    (0.072, 0.0120), (0.082, 0.0190), (0.091, 0.0315), (0.096, 0.0455),
    (0.097, 0.0585), (0.095, 0.0730), (0.090, 0.0880), (0.082, 0.1000),
    (0.073, 0.1080), (0.062, 0.1135), (0.051, 0.1160), (0.045, 0.1195),
    (0.041, 0.1270), (0.040, 0.1380), (0.042, 0.1430), (0.045, 0.1450),
    (0.046, 0.1480), (0.044, 0.1510), (0.040, 0.1530), (0.036, 0.1520),
    (0.034, 0.1485), (0.034, 0.1420), (0.034, 0.1310), (0.037, 0.1215),
    (0.045, 0.1110), (0.060, 0.1050), (0.072, 0.0990), (0.080, 0.0890),
    (0.087, 0.0740), (0.090, 0.0605), (0.089, 0.0460), (0.084, 0.0330),
    (0.074, 0.0230), (0.057, 0.0170), (0.033, 0.0160), (0.000, 0.0160),
]
vertices = [(0, 0, profile[0][1])]
rings = []
segments = 96
for radius, height in profile[1:-1]:
    ring = []
    for index in range(segments):
        theta = index * math.tau / segments
        ring.append(len(vertices))
        oval = 1 + 0.017 * math.cos(2 * theta)
        vertices.append((radius * oval * math.cos(theta), radius * oval * math.sin(theta), height))
    rings.append(ring)
inner_bottom = len(vertices)
vertices.append((0, 0, profile[-1][1]))
faces = [(0, rings[0][(i + 1) % segments], rings[0][i]) for i in range(segments)]
for lower, upper in zip(rings, rings[1:]):
    for i in range(segments):
        next_i = (i + 1) % segments
        faces.append((lower[i], lower[next_i], upper[next_i], upper[i]))
faces.extend((a, b, inner_bottom) for a, b in zip(rings[-1], rings[-1][1:] + rings[-1][:1]))
vessel = mesh("Continuous turned ceramic", vertices, faces, [glaze, stoneware])
vessel_chart = vessel.data.uv_layers.new(name="Glaze surface metres")
for face in vessel.data.polygons:
    face.use_smooth = True
    face.material_index = int(face.index < segments * 8)
    corners = [vessel.data.vertices[vessel.data.loops[i].vertex_index].co for i in face.loop_indices]
    angles = [math.atan2(point.y, point.x) % math.tau for point in corners]
    wraps = max(angles) - min(angles) > math.pi
    for loop, point, angle in zip(face.loop_indices, corners, angles):
        if wraps and angle < math.pi:
            angle += math.tau
        vessel_chart.data[loop].uv = angle * 0.085, point.z
export(vessel, "reception-ceramic-body.glb")

marking.location.x = -0.39
cover.location.x = 0.24
bpy.ops.wm.save_as_mainfile(filepath=str(artifact_root / "reception-accessories.blend"))
