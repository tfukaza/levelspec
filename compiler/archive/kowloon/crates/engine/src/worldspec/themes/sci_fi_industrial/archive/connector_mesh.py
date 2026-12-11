"""Small Blender construction helpers for the power connector, in meters."""

from array import array
from math import radians

import bpy
from mathutils import Vector


def material(name, rgb):
    existing = bpy.data.materials.get(name)
    if existing:
        return existing
    mat = bpy.data.materials.new(name)
    linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in rgb]
    mat.diffuse_color = (*linear, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = mat.diffuse_color
    shader.inputs["Roughness"].default_value = .88
    return mat


def _finish(obj, name, mat):
    obj.name = name
    obj.data.name = name
    obj.data.materials.append(mat)
    return obj


def mesh(name, vertices, faces, material, smooth=False):
    geometry = bpy.data.meshes.new(name)
    geometry.from_pydata(vertices, [], faces)
    geometry.update()
    if smooth:
        for poly in geometry.polygons:
            poly.use_smooth = True
    obj = bpy.data.objects.new(name, geometry)
    bpy.context.collection.objects.link(obj)
    return _finish(obj, name, material)


def box(name, center, dimensions, material):
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    obj = bpy.context.object
    for vertex in obj.data.vertices:
        for axis, length in enumerate(dimensions):
            vertex.co[axis] *= length
    return _finish(obj, name, material)


def cylinder(name, start, end, radius, material, vertices=48):
    a, b = Vector(start), Vector(end)
    axis = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius,
                                       depth=axis.length, location=(a + b) * .5)
    obj = bpy.context.object
    obj.rotation_euler = axis.to_track_quat('Z', 'Y').to_euler()
    for poly in obj.data.polygons:
        poly.use_smooth = len(poly.vertices) == 4
    return _finish(obj, name, material)


def unwrap_unmapped(objects):
    """Pack primary UVs for parts without an authored map."""
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        if obj.type != "MESH" or obj.data.uv_layers.active is not None:
            continue
        geometry = obj.data
        temporary = bpy.data.objects.new("Connector UV unwrap", geometry.copy())
        bpy.context.collection.objects.link(temporary)
        try:
            temporary.select_set(True)
            bpy.context.view_layer.objects.active = temporary
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.smart_project(angle_limit=radians(66), margin_method="FRACTION",
                                     island_margin=.0125, scale_to_bounds=False)
            bpy.ops.object.mode_set(mode="OBJECT")

            # Copy the UVs only. The rendered mesh keeps its authored topology and normals.
            copy = temporary.data
            if [loop.vertex_index for loop in copy.loops] != [loop.vertex_index for loop in geometry.loops]:
                raise ValueError(f"UV unwrap changed {obj.name}'s loop order")
            coordinates = array("f", [0.0]) * (2 * len(copy.loops))
            copy.uv_layers.active.uv.foreach_get("vector", coordinates)
            geometry.uv_layers.new(name="UVMap", do_init=False).uv.foreach_set("vector", coordinates)
        finally:
            if temporary.mode == "EDIT":
                bpy.ops.object.mode_set(mode="OBJECT")
            copy = temporary.data
            bpy.data.objects.remove(temporary, do_unlink=True)
            bpy.data.meshes.remove(copy)
