"""Build the continuous cast trim, molded glass seat, and compound-curved glass.

Run Blender from the repository root with `--background --factory-startup --python`
and this script. A path after `--` saves the editable Blender study. Use
`-- --body-only` to regenerate the surround without rewriting the picture programs.
"""

import math
from array import array
from json import dumps, loads
from pathlib import Path
from struct import pack, unpack_from
import sys

import bpy


OUTLINE_STEPS = 12
EDGE_STEPS = 10
GLASS_WIDTH = 0.518
GLASS_HEIGHT = 0.374
GLASS_CENTER_Z = 0.012


def rounded_profile(width, height, radius, center_z, y):
    arcs = []
    corners = ((1, 1), (-1, 1), (-1, -1), (1, -1))
    for quadrant, (horizontal, vertical) in enumerate(corners):
        center_x = horizontal * (width / 2 - radius)
        corner_z = center_z + vertical * (height / 2 - radius)
        arc = []
        for i in range(OUTLINE_STEPS + 1):
            angle = math.pi / 2 * (quadrant + i / OUTLINE_STEPS)
            x = center_x + radius * math.cos(angle)
            z = corner_z + radius * math.sin(angle)
            arc.append((x, z))
        arcs.append(arc)
    outline = []
    for index, arc in enumerate(arcs):
        outline.extend(arc)
        start_x, start_z = arc[-1]
        end_x, end_z = arcs[(index + 1) % len(arcs)][0]
        for step in range(1, EDGE_STEPS):
            t = step / EDGE_STEPS
            outline.append((start_x + (end_x - start_x) * t, start_z + (end_z - start_z) * t))
    return [(x, y(x, z), z) for x, z in outline]


def flat(depth):
    return lambda x, z: depth


def glass_surface_y(x, z):
    u = x / (GLASS_WIDTH / 2)
    v = (z - GLASS_CENTER_Z) / (GLASS_HEIGHT / 2)
    return -0.055 + 0.0160 * u * u + 0.0124 * v * v + 0.0050 * u * u * v * v


def glazed_seat(offset):
    return lambda x, z: glass_surface_y(x, z) + offset


def mantle_finish(label, color, roughness, metalness=0):
    material = bpy.data.materials.new(label)
    material.diffuse_color = (*color, 1)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metalness
    return material


def perimeter(ring):
    distance = [0.0]
    for index, point in enumerate(ring):
        distance.append(distance[-1] + math.dist(point, ring[(index + 1) % len(ring)]))
    return distance


def profile_mesh(name, rings, material, *, closed_profile=False, caps=False, wrap_uv=False, flat_sections=()):
    vertices = [point for ring in rings for point in ring]
    stride = len(rings[0])
    def picture_uv(vertex):
        return (0.5 + vertex[0] / GLASS_WIDTH, 0.5 + (vertex[2] - GLASS_CENTER_Z) / GLASS_HEIGHT)
    count = len(rings) if closed_profile else len(rings) - 1
    faces = []
    charts = []
    cumulative_width = 0.0
    for section in range(count):
        next_section = (section + 1) % len(rings)
        previous, following = rings[section], rings[next_section]
        along = perimeter(previous)
        next_along = perimeter(following)
        width = sum(math.dist(a, b) for a, b in zip(previous, following, strict=True)) / stride
        for point in range(stride):
            after = (point + 1) % stride
            face = (
                section * stride + point, section * stride + after,
                next_section * stride + after, next_section * stride + point,
            )
            faces.append(face)
            if wrap_uv:
                charts.append(((along[point], cumulative_width), (along[point + 1], cumulative_width),
                               (next_along[point + 1], cumulative_width + width),
                               (next_along[point], cumulative_width + width)))
            else:
                charts.append(tuple(picture_uv(vertices[index]) for index in face))
        cumulative_width += width
    if caps:
        # The curved face starts at a small ring. The flat rear closes the tube slice.
        for ring_index, reverse in [(0, True), (len(rings) - 1, False)]:
            center = tuple(sum(point[axis] for point in rings[ring_index]) / stride for axis in range(3))
            center_index = len(vertices)
            vertices.append(center)
            start = ring_index * stride
            for station in range(stride):
                boundary = (start + station, start + (station + 1) % stride)
                face = (center_index, *reversed(boundary)) if reverse else (center_index, *boundary)
                faces.append(face)
                charts.append(tuple(picture_uv(vertices[index]) for index in face))

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    mesh.materials.append(material)
    texture = mesh.uv_layers.new(name="Meters around profile" if wrap_uv else "Planar picture grid")
    for polygon, chart in zip(mesh.polygons, charts, strict=True):
        polygon.use_smooth = polygon.index // stride not in flat_sections
        for loop, coordinate in zip(polygon.loop_indices, chart, strict=True):
            texture.data[loop].uv = coordinate
    instance = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(instance)
    return instance


def planar_profile_ring(name, sections, material, *, flat_sections=()):
    rings = [rounded_profile(w, h, r, z, flat(y)) for y, w, h, r, z in sections]
    return profile_mesh(name, rings, material, closed_profile=True, wrap_uv=True, flat_sections=flat_sections)


def recess_speaker_slots(liner):
    vertices = []
    faces = []
    depth_start = -0.057
    depth_end = -0.0465
    for index in range(9):
        x = -0.035 + 0.0055 * index
        z = -0.199
        profile = []
        radius = 0.00115
        for shape_end in (1, -1):
            offset_z = z + shape_end * 0.0017
            angle_start = 0 if shape_end == 1 else math.pi
            for step in range(7):
                angle = angle_start + math.pi * step / 6
                profile.append((x + radius * math.cos(angle), offset_z + radius * math.sin(angle)))
        start = len(vertices)
        count = len(profile)
        vertices.extend((u, y, v) for y in (depth_start, depth_end) for u, v in profile)
        faces.append(tuple(start + point for point in range(count)))
        faces.append(tuple(start + count + point for point in reversed(range(count))))
        for point in range(count):
            after = (point + 1) % count
            faces.append((start + point, start + count + point, start + count + after, start + after))
    cutter_mesh = bpy.data.meshes.new("Blind speaker slot cutters")
    cutter_mesh.from_pydata(vertices, [], faces)
    cutter_mesh.update()
    cutter = bpy.data.objects.new(cutter_mesh.name, cutter_mesh)
    bpy.context.collection.objects.link(cutter)
    bpy.context.view_layer.objects.active = liner
    modifier = liner.modifiers.new("Blind speaker slots in molded lip", "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.solver = "EXACT"
    modifier.object = cutter
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    for polygon in liner.data.polygons:
        center = polygon.center
        if abs(center.x + 0.013) < 0.026 and abs(center.z + 0.199) < 0.0032 and center.y > -0.051:
            polygon.use_smooth = False


def ease(low, high, value):
    t = min(max((value - low) / (high - low), 0), 1)
    return t * t * (3 - 2 * t)


def srgb_encode(linear):
    linear = min(max(linear, 0), 1)
    return 12.92 * linear if linear <= 0.0031308 else 1.055 * linear ** (1 / 2.4) - 0.055


def dusk_frame(u, v):
    cloud = (
        0.5 + 0.22 * math.sin(11 * u + 21 * v) * math.sin(7 * v - 4 * u)
        + 0.16 * math.sin(36 * v + 6 * u) * math.cos(12 * u - 15 * v)
    )
    sky = 0.3 + 0.19 * cloud + 0.13 * ease(0.26, 0.65, v)
    distant_roof = 0.27 + 0.025 * math.sin(math.floor(u * 23) * 2.7)
    sky *= 1 - 0.39 * (1 - ease(distant_roof - 0.003, distant_roof + 0.003, v))
    tower = ease(0.003, 0.001, abs(u - 0.63)) * ease(0.63, 0.627, v)
    shaft_width = 0.020 * (1 - v) ** 2 + 0.0015
    tower = max(tower, ease(shaft_width + .001, shaft_width, abs(u - .63)) * ease(.542, .539, v))
    tower = max(tower, ease(0.014, 0.012, abs(u - 0.63)) * ease(0.011, 0.007, abs(v - 0.455)))
    skyline = ease(0.63, 0.628, v) * tower
    band = u * 14
    building_index = math.floor(band)
    inset = band - building_index
    roof = 0.19 + 0.18 * (0.5 + 0.5 * math.sin(2.37 * building_index + 0.5))
    building = (1 - ease(roof - 0.002, roof + 0.002, v)) * ease(0.04, 0.065, inset) * ease(0.94, 0.91, inset)
    window_x = inset * 3 % 1
    window_y = v * 37 % 1
    window = ease(0.12, 0.21, window_x) * ease(0.57, 0.47, window_x)
    window *= ease(0.16, 0.25, window_y) * ease(0.56, 0.49, window_y)
    window *= 0.55 + 0.45 * math.sin(47.51 * math.floor(band * 3) + 23.7 * math.floor(v * 37))
    sky *= 1 - .83 * skyline
    return sky * (1 - building) + building * (0.055 + 0.24 * window)


def signal_frame(u, v):
    pulse = 0.49 + 0.225 * math.sin(11 * u - 5.5)
    beam = ease(0.040, 0.002, abs(v - pulse))
    ghost = ease(0.035, 0.003, abs(v - pulse - 0.075))
    grid = ease(0.016, 0.001, abs((u * 8) % 1 - 0.5)) + ease(0.016, 0.001, abs((v * 6) % 1 - 0.5))
    return 0.12 + 0.035 * grid + 0.41 * beam + 0.08 * ghost + .047 * math.sin(6 * v + 2 * u) ** 2


def program_finish(label, picture, tint):
    material = mantle_finish(label, (0.012, 0.019, 0.029), 0.16)
    if picture is None:
        return material
    size = (480, 352)
    # glTF colour images are sRGB and readers ignore PNG colour metadata, so a
    # linear-tagged image would be read as darker sRGB samples. Encode the
    # linear-light picture as sRGB samples in an sRGB image.
    image = bpy.data.images.new(label, *size, alpha=False)
    image.colorspace_settings.name = "sRGB"
    pixels = array("f")
    for row in range(size[1]):
        v = (row + 0.5) / size[1]
        raster = 0.968 + 0.032 * math.cos(math.tau * row / 4)
        for column in range(size[0]):
            u = (column + 0.5) / size[0]
            falloff = 1 - 0.39 * ease(.4, 1.7, (2 * u - 1) ** 2 + (2 * v - 1) ** 2)
            brightness = picture(u, v) * falloff * raster
            pixels.extend((*[srgb_encode(brightness * channel) for channel in tint], 1.0))
    image.pixels.foreach_set(pixels)
    image.pack()
    shader = material.node_tree.nodes.get("Principled BSDF")
    field = material.node_tree.nodes.new("ShaderNodeTexImage")
    field.image = image
    material.node_tree.links.new(field.outputs["Color"], shader.inputs["Base Color"])
    material.node_tree.links.new(field.outputs["Color"], shader.inputs["Emission Color"])
    shader.inputs["Emission Strength"].default_value = 0.48
    return material


def export_selection(path, objects):
    bpy.ops.object.select_all(action="DESELECT")
    for instance in objects:
        instance.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_apply=True, use_selection=True)
    payload = path.read_bytes()
    json_size = unpack_from("<I", payload, 12)[0]
    return loads(payload[20:20 + json_size]), payload[20 + json_size:]


def choose_program_scenes(path, names, document, binary):
    node_ids = {node["name"]: index for index, node in enumerate(document["nodes"])}
    document["scenes"] = [{"name": name, "nodes": [node_ids[name]]} for name in names]
    document["scene"] = 0
    encoded = dumps(document, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    encoded += b" " * (-len(encoded) % 4)
    path.write_bytes(pack("<4sIII4s", b"glTF", 2, 20 + len(encoded) + len(binary), len(encoded), b"JSON") + encoded + binary)


bpy.ops.wm.read_factory_settings(use_empty=True)

trim = mantle_finish("Satin silver surround", (0.42, 0.48, 0.52), 0.28, 0.82)
liner = mantle_finish("Charcoal molded tube seat", (0.046, 0.056, 0.069), 0.41)
seal = mantle_finish("Recessed elastomer gasket", (0.014, 0.020, 0.026), 0.54)
programs = [
    program_finish("Signal", signal_frame, (0.105, 0.22, 0.37)),
    program_finish("Dusk", dusk_frame, (0.119, 0.22, 0.43)),
    program_finish("Standby", None, None),
]

# A straight return and narrow outer break meet a flat face flange. The inner
# break drops into a stepped rebate for the separate molded charcoal liner.
trim_object = planar_profile_ring("One-piece satin silver squircle bezel", [
    (0,      0.676, 0.521, 0.042, 0),
    (-0.002, 0.680, 0.525, 0.044, 0),
    (-0.070, 0.680, 0.525, 0.044, 0),
    (-0.073, 0.678, 0.523, 0.043, 0),
    (-0.075, 0.674, 0.519, 0.041, 0),
    (-0.075, 0.590, 0.445, 0.033, 0),
    (-0.073, 0.586, 0.441, 0.031, 0),
    (-0.069, 0.582, 0.437, 0.029, 0),
    (-0.052, 0.582, 0.437, 0.029, 0),
    (-0.049, 0.570, 0.426, 0.041, 0),
    (-0.045, 0.568, 0.424, 0.042, 0),
    (0,      0.568, 0.424, 0.042, 0),
], trim, flat_sections=(4, 11))

# The charcoal molding is centered low relative to the tube. Its lower flange
# carries the station hardware. The inner bevel follows the varying glass depth.
liner_rings = [
    rounded_profile(0.565, 0.421, 0.041, 0, flat(-0.006)),
    rounded_profile(0.565, 0.421, 0.041, 0, flat(-0.040)),
    rounded_profile(0.563, 0.419, 0.041, 0, flat(-0.048)),
    rounded_profile(0.554, 0.409, 0.039, 0.001, flat(-0.052)),
    rounded_profile(0.532, 0.388, 0.039, GLASS_CENTER_Z, glazed_seat(-0.006)),
    rounded_profile(0.527, 0.383, 0.038, GLASS_CENTER_Z, glazed_seat(-0.005)),
    rounded_profile(0.525, 0.381, 0.037, GLASS_CENTER_Z, glazed_seat(0.002)),
    rounded_profile(0.525, 0.381, 0.037, GLASS_CENTER_Z, flat(-0.006)),
]
liner_object = profile_mesh("Molded charcoal liner with lower control lip", liner_rings, liner,
                           closed_profile=True, wrap_uv=True)
recess_speaker_slots(liner_object)

seal_rings = [
    rounded_profile(0.524, 0.380, 0.036, GLASS_CENTER_Z, glazed_seat(0.006)),
    rounded_profile(0.524, 0.380, 0.036, GLASS_CENTER_Z, glazed_seat(-0.001)),
    rounded_profile(0.522, 0.378, 0.035, GLASS_CENTER_Z, glazed_seat(-0.0015)),
    rounded_profile(0.5188, 0.3748, 0.035, GLASS_CENTER_Z, glazed_seat(0.0015)),
    rounded_profile(0.5188, 0.3748, 0.035, GLASS_CENTER_Z, glazed_seat(0.006)),
]
seal_object = profile_mesh("Continuous glass compression seal", seal_rings, seal,
                          closed_profile=True, wrap_uv=True)

glass_rings = [
    rounded_profile(GLASS_WIDTH * radius, GLASS_HEIGHT * radius, 0.035 * radius,
                    GLASS_CENTER_Z, glass_surface_y)
    for radius in [0.044, *[index / 16 for index in range(1, 17)]]
]
glass_rings += [
    rounded_profile(GLASS_WIDTH - 0.0014, GLASS_HEIGHT - 0.0014, 0.0348,
                    GLASS_CENTER_Z, glazed_seat(0.0023)),
    rounded_profile(GLASS_WIDTH - 0.005, GLASS_HEIGHT - 0.005, 0.034,
                    GLASS_CENTER_Z, flat(-0.013)),
]
# The domed face's sequence runs radially outwards, so its winding is reversed.
tube = profile_mesh(programs[0].name, list(reversed(glass_rings)), programs[0], caps=True)
tube_objects = [tube]
for finish in programs[1:]:
    instance = tube.copy()
    instance.name = finish.name
    bpy.context.collection.objects.link(instance)
    instance.material_slots[0].link = "OBJECT"
    instance.material_slots[0].material = finish
    tube_objects.append(instance)

destination = Path(__file__).resolve().parents[1] / "assets" / "tokyo-y2k" / "media-lounge"
document, _ = export_selection(destination / "wall-crt-body.glb", [seal_object, liner_object, trim_object])
actual_slots = [material["name"] for material in document["materials"]]
expected_slots = [seal.name, liner.name, trim.name]
if actual_slots != expected_slots:
    raise ValueError(f"GLB material order {actual_slots} differs from the geometry recipe slot order {expected_slots}")
arguments = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if "--body-only" not in arguments:
    picture_path = destination / "wall-crt-picture.glb"
    document, binary = export_selection(picture_path, tube_objects)
    choose_program_scenes(picture_path, [program.name for program in programs], document, binary)

blend_path = next((Path(argument).resolve() for argument in arguments if argument != "--body-only"), None)
if blend_path is not None:
    blend_path.parent.mkdir(parents=True, exist_ok=True)
    for instance in tube_objects:
        hidden = instance.name != "Dusk"
        instance.hide_render = hidden
        instance.hide_set(hidden)
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
