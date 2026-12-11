"""Tileable passenger contact surfaces and sheet finishes for the Stoa tram."""

from pathlib import Path
import math
import struct
import tempfile
import zlib

import bpy
import numpy as np
from mathutils import Vector
from hardware_finishes import hardware_maps


def write_png(path, rgb):
    """Write raw RGB bytes so Blender and glTF read the same sRGB/normal samples."""
    pixels = np.uint8(np.clip(np.rint(rgb), 0, 255))
    height, width = pixels.shape[:2]

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff))

    rows = b"".join(b"\0" + row.tobytes() for row in pixels)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", width, height, 8, 2, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def harbour_moquette(x, y):
    """Two offset courses of woven waterfront façades and double-deck ferries."""
    row = np.floor(y*2)
    u, v = np.mod(x+.5*row,1), np.mod(2*y,1)
    base = (39.,75.,67.)
    cloth = np.empty((*u.shape,3))
    cloth[:] = base
    # A distant shore under the street. The ogee line is broken into short
    # woven dashes by the scattered lengths of the water reflections.
    for level, phase in ((.78,.17),(.87,.46),(.95,.68)):
        h=level+.034*np.sin(2*np.pi*(u+phase))
        cloth[(abs(v-h)<.008)&(np.mod(u*7+phase,1)>.35)]=(68,100,84)

    for k in range(4):
        left=.04+.092*k
        roof=.43-.075*k
        house=(u>left)&(u<left+.101)&(v>roof)&(v<roof+.206)
        cloth[house]=(181-7*k,143-5*k,76+4*k)
        cloth[(u>left-.012)&(u<left+.111)&(abs(v-roof)<.014)]=(211,164,87)
        for window in (left+.019,left+.059):
            cloth[(u>window)&(u<window+.022)&(v>roof+.044)&(v<roof+.098)]=base
        cloth[(u>left+.015)&(u<left+.087)&(abs(v-roof-.155)<.009)]=(110,118,83)

    # Give alternate ferries opposite headings. The hull tapers in two steps
    # at the bow, with an open upper cabin and clerestory above the saloon.
    ship = np.where(row==0,u-.70,.70-u)
    hull = (ship>-.158)&(ship<.153)&(v>.595)&(v<.694)
    hull &= v < .69-np.maximum(ship-.092,0)*1.4-np.maximum(-ship-.111,0)*1.1
    cloth[hull]=(204,157,79)
    cloth[(ship>-.128)&(ship<.108)&(v>.479)&(v<.6)]=(207,177,112)
    cloth[(ship>-.098)&(ship<.082)&(v>.390)&(v<.479)]=(188,160,102)
    for a,b,level in ((-.142,.120,.479),(-.110,.095,.390)):
        cloth[(ship>a)&(ship<b)&(abs(v-level)<.012)]=(225,190,124)
        for w in np.arange(a+.023,b-.014,.039):
            cloth[(ship>w)&(ship<w+.023)&(v>level+.027)&(v<level+.066)]=base
    cloth[(abs(ship+.009)<.008)&(v>.292)&(v<.395)]=(200,173,114)
    cloth[(ship>-.006)&(ship<.034)&(v>.295)&(v<.319)]=(182,124,65)
    ripple = v-(.65+np.maximum(-ship-.12,0)*.37+.012*np.sin(22*ship))
    cloth[(ship<-.10)&(ship>-.32)&(abs(ripple)<.009)]=(189,171,118)
    cloth[(ship<-.14)&(ship>-.27)&(abs(ripple-.050)<.008)]=(118,148,116)
    return cloth


GLASS_REPEAT = (3.28, 2.72)  # developed metres across and up the pane
GLASS_NORMAL_SCALE = .24


def rolled_glass_normal(size):
    v, u = (np.indices((size, size)) + .5) / size
    tau = 2 * np.pi
    rng = np.random.default_rng(8204)
    height = np.zeros_like(u)
    # Roll-wave and shallow optical draw. Warped, integer harmonics keep the
    # slope continuous across the tile, even on the wraparound windshields.
    for kx, ky, metres in ((3,1,.00165), (1,-4,.00145), (4,-2,.00110),
                           (2,3,.00095), (6,1,.00056), (1,6,.00048)):
        a, b, phase = rng.uniform(0,tau,3)
        bend = .52*np.sin(tau*(u+v)+a) + .35*np.sin(tau*(2*v-u)+b)
        height += metres*np.sin(tau*(kx*u+ky*v)+bend+phase)
    width, length = GLASS_REPEAT
    dx = (np.roll(height,-1,1)-np.roll(height,1,1)) * size/(2*width)
    dy = (np.roll(height,-1,0)-np.roll(height,1,0)) * size/(2*length)
    # Expand slopes into the image's useful range before 8-bit encoding.
    # glTF normalTexture.scale restores their millimetre-scale amplitudes.
    normal = np.stack((-dx, dy, np.full_like(dx,GLASS_NORMAL_SCALE)),axis=-1)
    return 127.5*(1+normal/np.linalg.norm(normal,axis=-1,keepdims=True))


def surface_maps():
    # Square repeat, U along the part or grain. All spatial frequencies complete
    # an integer number of periods at each tile edge.
    size = 256
    y, x = (np.indices((size, size)) + 0.5) / size
    tau = np.pi * 2
    wave = lambda phase: np.sin(tau * phase)
    rng = np.random.default_rng(801)
    fleck = rng.normal(0, 1, (size, size))
    broad = .65*wave(2*y + .12*wave(x)) + .35*wave(4*y + x)

    def normals(height, strength):
        dx = np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)
        # Image row order is opposite to the glTF tangent-space +V axis.
        dy = np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)
        v = np.stack((-strength*dx, strength*dy, np.ones_like(dx)), axis=-1)
        return (1.0 + v / np.linalg.norm(v, axis=-1, keepdims=True))*127.5

    def tint(base, delta):
        return np.array(base)[None, None, :] + delta[:, :, None]

    # Staggered, rounded treads with a broad plateau and a narrow sloping lip.
    row = np.floor(y*13)
    rubber_x = np.abs(np.mod(8*x + .5*np.mod(row,2),1)-.5)
    rubber_y = np.abs(np.mod(13*y,1)-.5)
    capsule = np.hypot(np.maximum(rubber_x-.235,0)*2, rubber_y)
    land = np.clip((.275-capsule)*14,0,1)
    rubber_color = tint((56,62,62), 8*land + 2*broad + 2.2*fleck)

    moquette = harbour_moquette(x,y)
    weave = wave(71*x)*wave(65*y)
    moquette += (3.7*weave + 2.0*fleck + 2*broad)[:,:,None]
    return {
        "rolled-sheet": (None, rolled_glass_normal(size), None),
        "moquette": (moquette, normals(weave+.21*fleck, .15), None),
        "rubber": (rubber_color, normals(land+.022*fleck, .74), None),
        **hardware_maps(),
    }


# UV spans in metres; a wood chart is a rectangular board. Round faces use
# their circumference and turned parts share the physical brake-disc centre.
RECIPES = {
    "Neutral smoke safety glass": ("rolled-sheet", *GLASS_REPEAT),
    "Glazed vermilion enamel": ("rolled-sheet", *GLASS_REPEAT),
    "Saloon green upholstery": ("moquette", .40, .40),
    "Jade woven seat backing": ("moquette", .40, .40),
    "Graphite nonslip flooring": ("rubber", .32, .32),
    "Saloon oiled cherry": ("cherry", 1024/494, 224/494),
    "Ash stair nosing": ("ash", 1024/494, 224/494),
    "Brushed nickel": ("nickel", .20, .20),
    "Satin nickel exterior trim": ("nickel", .20, .20),
    "Bright satin interior trim": ("nickel", .20, .20),
    "Copper HV connectors": ("nickel", .20, .20),
    "Gunmetal castings": ("nickel", .20, .20),
    "Zinc-coated ventilation steel": ("nickel", .20, .20),
    "Exposed roof mounting steel": ("casting", .48, .48),
    "Cast iron bogie frame": ("casting", .48, .48),
    "Heat-tinted brake rotor": ("rotor", .384, .384),
}


def map_part(obj):
    if (obj.type != "MESH" or obj.get("tailored_upholstery_uv")
            or obj.get("bent_tube_uv") or obj.get("mapped_leaf") or obj.get("glazing_uv")):
        return
    data = obj.data
    names = [m.name if m else "" for m in data.materials]
    if not any(name in RECIPES for name in names) or not data.polygons:
        return
    points = [v.co.copy() for v in data.vertices]
    extents = [max(p[i] for p in points)-min(p[i] for p in points) for i in range(3)]
    axes = sorted(range(3), key=lambda i: -extents[i])
    uv = data.uv_layers.active or data.uv_layers.new(name="Finish UV")
    axis = obj.get("finish_axis")
    if axis is not None:
        center = Vector(obj["finish_origin"])
        a, b = (axis+1)%3, (axis+2)%3
    for face in data.polygons:
        recipe = RECIPES.get(names[face.material_index])
        if recipe is None:
            continue
        finish, along, across = recipe
        normal = face.normal
        if axis is not None and finish == "rotor":
            # The front and back contact surfaces share the turned pattern.
            for loop in face.loop_indices:
                p = points[data.loops[loop].vertex_index] - center
                uv.data[loop].uv = (.5 + p[a]/along, .5 + p[b]/across)
        elif axis is not None and abs(normal[axis]) < .85:
            # Use actual arc length, including on tiny fasteners. Mirror the
            # second hemisphere about the stock's seam to close a partial tile.
            for loop in face.loop_indices:
                p = points[data.loops[loop].vertex_index] - center
                arc = abs(math.atan2(p[b], p[a])) * math.hypot(p[a], p[b])
                if obj.get("rolled_tread_uv") and finish == "nickel":
                    uv.data[loop].uv = (.25 + arc/along, p[axis]/across)
                else:
                    uv.data[loop].uv = (p[axis]/along, .25 + arc/across)
        else:
            u_axis = next(i for i in axes if abs(normal[i]) <= .8)
            if finish == "moquette" and abs(normal.z) < .55:
                u_axis = 0 if abs(normal.x)<abs(normal.y) else 1
            u = Vector(tuple(float(i==u_axis) for i in range(3)))
            v = normal.cross(u).normalized()
            u = v.cross(normal).normalized()
            for loop in face.loop_indices:
                p = points[data.loops[loop].vertex_index]
                uv.data[loop].uv = (p.dot(u)/along, p.dot(v)/across)


def apply_finishes(asset):
    images = {}
    with tempfile.TemporaryDirectory(prefix="stoa-08-finishes-") as scratch:
        for recipe, channels in surface_maps().items():
            for tag, rgb in zip(("color", "normal", "metal-rough"), channels):
                if rgb is None:
                    continue
                path = Path(scratch) / f"stoa-{recipe}-{tag}.png"
                write_png(path, rgb)
                image = bpy.data.images.load(str(path), check_existing=False)
                image.colorspace_settings.name = "sRGB" if tag=="color" else "Non-Color"
                image.pack()
                images[recipe, tag] = image
    for name, (recipe, _, _) in RECIPES.items():
        material = bpy.data.materials.get(name)
        if material is None:
            continue
        nodes, links = material.node_tree.nodes, material.node_tree.links
        shader = nodes.get("Principled BSDF")
        def texture(tag):
            node = nodes.new("ShaderNodeTexImage")
            node.image = images[recipe, tag]
            return node.outputs["Color"]
        color = texture("color") if (recipe, "color") in images else None
        if recipe == "nickel":
            multiply = nodes.new("ShaderNodeMix")
            multiply.data_type = "RGBA"
            multiply.blend_type = "MULTIPLY"
            multiply.inputs[0].default_value = 1
            tint = shader.inputs["Base Color"].default_value[:]
            if name == "Brushed nickel":
                tint = (.63, .67, .66, 1)
            multiply.inputs[6].default_value = tint
            links.new(color, multiply.inputs[7])
            color = multiply.outputs[2]
        if color is not None:
            links.new(color, shader.inputs["Base Color"])
        normal = nodes.new("ShaderNodeNormalMap")
        if recipe == "rolled-sheet":
            normal.inputs["Strength"].default_value = GLASS_NORMAL_SCALE if name == "Neutral smoke safety glass" else .30
        links.new(texture("normal"), normal.inputs["Color"])
        links.new(normal.outputs["Normal"], shader.inputs["Normal"])
        if (recipe, "metal-rough") in images and name not in ("Gunmetal castings", "Zinc-coated ventilation steel", "Satin nickel exterior trim"):
            split = nodes.new("ShaderNodeSeparateColor")
            links.new(texture("metal-rough"), split.inputs["Color"])
            links.new(split.outputs["Green"], shader.inputs["Roughness"])
            links.new(split.outputs["Blue"], shader.inputs["Metallic"])
    for obj in asset.all_objects:
        if obj.type == "MESH":
            if obj.name.startswith("Serviceable brake rotor"):
                obj.data.materials.append(bpy.data.materials["Cast iron bogie frame"])
                for face in obj.data.polygons:
                    if abs(face.normal[obj["finish_axis"]]) < .1:
                        face.material_index = len(obj.data.materials)-1
            map_part(obj)
