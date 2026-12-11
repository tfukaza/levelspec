"""Studio lighting and inspection cameras for the Stoa tram."""
import os
from pathlib import Path

import bpy
from mathutils import Vector


def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def studio_material(name, color, metallic=0.0, roughness=0.55):
    material = bpy.data.materials.new(name)
    material.diffuse_color = (*color, 1.0)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    return material


def move_to(obj, collection):
    for current in list(obj.users_collection):
        current.objects.unlink(obj)
    collection.objects.link(obj)


def studio_block(collection, name, origin, size, material):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=origin)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    move_to(obj, collection)
    obj.data.materials.append(material)
    return obj


def camera(collection, name, position, target, *, lens=40, ortho=None):
    data = bpy.data.cameras.new(name)
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    obj.location = position
    aim(obj, target)
    data.lens = lens
    data.clip_start = 0.015
    if ortho is not None:
        data.type = "ORTHO"
        data.ortho_scale = ortho
    return obj


def area(collection, name, position, target, energy, size, color):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.shape = "DISK"
    data.size = size
    data.color = color
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    obj.location = position
    aim(obj, target)
    return obj


def create_studio():
    scene = bpy.context.scene
    collection = bpy.data.collections.new("Studio • cameras, lighting and track")
    scene.collection.children.link(collection)

    track = studio_material("Studio • worn steel", (0.17, 0.20, 0.22), 0.75, 0.31)
    sleepers = studio_material("Studio • track slab", (0.079, 0.096, 0.102), roughness=0.76)
    ground = studio_material("Studio • slate", (0.037, 0.050, 0.058), roughness=0.49)
    studio_block(collection, "Ground", (0, 0, -0.20), (2400, 2400, 0.30), ground)
    studio_block(collection, "Track footing", (0, 0, -0.041), (2.34, 10.85, 0.078), sleepers)
    for side in (-1, 1):
        studio_block(collection, "Rail foot", (0.55 * side, 0, 0.002), (0.14, 10.58, 0.012), track)
        studio_block(collection, "Rail web", (0.55 * side, 0, 0.018), (0.031, 10.58, 0.025), track)
        studio_block(collection, "Rail head", (0.55 * side, 0, 0.031), (0.064, 10.58, 0.008), track)
    for index in range(-8, 9):
        studio_block(collection, "Sleeper", (0, index * 0.62, -0.004), (1.67, 0.14, 0.019), sleepers)

    world = scene.world or bpy.data.worlds.new("Nightfall studio")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes.get("Background").inputs[0].default_value = (0.006, 0.008, 0.010, 1.0)
    world.node_tree.nodes.get("Background").inputs[1].default_value = 0.105

    area(collection, "Warm key", (-6.4, 6.8, 11.0), (0, 0.3, 3.3), 1850, 6.5, (1.0, 0.84, 0.70))
    area(collection, "Blue roof rim", (4.5, -4.1, 10.0), (0, 0, 4.0), 2050, 5.2, (0.54, 0.78, 1.0))
    area(collection, "Side softbox", (-6.3, -4.5, 5.3), (0, 0.3, 3.0), 920, 5.2, (0.64, 0.87, 1.0))
    area(collection, "Cab fill", (3.0, 8.8, 4.8), (0, 2.0, 2.9), 660, 5.1, (0.86, 0.93, 1.0))

    views = {
        "hero": camera(collection, "01 / Three-quarter", (-13.3, 14.7, 10.1), (0, 0.0, 3.13), lens=58),
        "opposite": camera(collection, "02 / Opposite end", (12.2, -14, 8.9), (0, 0, 3.12), lens=57),
        "boarding": camera(collection, "03 / Lower boarding", (-3.7, -0.25, 1.88), (0.6, 0.32, 1.41), lens=23),
        "upper": camera(collection, "04 / Upper boarding", (-3.4, -0.34, 5.04), (0.61, 0.26, 4.82), lens=21),
        "side": camera(collection, "05 / West elevation", (-15, 0, 3.32), (0, 0, 3.32), ortho=9.3),
        "end": camera(collection, "06 / Cab elevation", (0, 14.0, 3.32), (0, 0, 3.32), ortho=8.8),
        "roof": camera(collection, "07 / Roof and collector", (-4.9, 1.3, 13.2), (0, 0, 4.74), lens=50),
    }
    scene.camera = views["hero"]
    scene.render.engine = os.getenv("STOA_RENDER_ENGINE", "BLENDER_EEVEE_NEXT")
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.resolution_x = 1460
    scene.render.resolution_y = 1120
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.46

    if scene.render.engine == "CYCLES":
        scene.cycles.samples = 32
        scene.cycles.use_denoising = True
    return views


def render_views(views, directory, names):
    directory = Path(directory)
    directory.mkdir(exist_ok=True, parents=True)
    scene = bpy.context.scene
    original_camera = scene.camera
    for name in names:
        scene.camera = views[name]
        scene.render.filepath = str(directory / (name + ".png"))
        bpy.ops.render.render(write_still=True)
    scene.camera = original_camera

