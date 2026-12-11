"""Export the one-piece nickel stamping for a 65 × 35 mm cabinet pull."""

from pathlib import Path

import bpy


def outline(x0, x1, z0, z1, chamfer, depth):
    return [(x, depth, z) for x, z in (
        (x0 + chamfer, z0), (x1 - chamfer, z0), (x1, z0 + chamfer),
        (x1, z1 - chamfer), (x1 - chamfer, z1), (x0 + chamfer, z1),
        (x0, z1 - chamfer), (x0, z0 + chamfer),
    )]


bpy.ops.wm.read_factory_settings(use_empty=True)
rings = [
    outline(0.000, 0.065, 0.000, 0.035, 0.0020, 0.0060),
    outline(0.000, 0.065, 0.000, 0.035, 0.0020, 0.0013),
    outline(0.001, 0.064, 0.001, 0.034, 0.0016, 0.0000),
    outline(0.008, 0.057, 0.007, 0.027, 0.0015, 0.0000),
    outline(0.009, 0.056, 0.008, 0.026, 0.0010, 0.0011),
    outline(0.009, 0.056, 0.008, 0.026, 0.0010, 0.0060),
]
faces = []
for row in range(len(rings)):
    start = row * 8
    following = ((row + 1) % len(rings)) * 8
    for i in range(8):
        j = (i + 1) % 8
        faces.append((start + i, start + j, following + j, following + i))

mesh = bpy.data.meshes.new('One-piece formed nickel bezel')
mesh.from_pydata([point for ring in rings for point in ring], [], faces)
mesh.update()
uvs = mesh.uv_layers.new(name='Meters')
for face in mesh.polygons:
    projection = max(range(3), key=lambda axis: abs(face.normal[axis]))
    axes = [axis for axis in range(3) if axis != projection]
    for i in face.loop_indices:
        vertex = mesh.vertices[mesh.loops[i].vertex_index].co
        uvs.data[i].uv = (vertex[axes[0]], vertex[axes[1]])
mesh.materials.append(bpy.data.materials.new('Satin nickel'))
obj = bpy.data.objects.new(mesh.name, mesh)
bpy.context.collection.objects.link(obj)
output = Path(__file__).resolve().parents[1] / 'assets' / 'tokyo-y2k' / 'furniture' / 'flush-cubby-pull-bezel.glb'
bpy.ops.export_scene.gltf(filepath=str(output), export_format='GLB')
