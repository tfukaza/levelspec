"""Author the detailed Stoa 08 and produce portable game art."""
import argparse
from collections import Counter
import json
import math
import struct
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from finishes import apply_finishes, map_part, GLASS_REPEAT
from service_wear import apply_service_wear
from safety_equipment import add_cab_safety_equipment
from seats import back_grab, fit_seat
from window_details import add_side_glazing
from render_setup import area, camera, create_studio, render_views

parser = argparse.ArgumentParser()
parser.add_argument("--closed", action="store_true")
parser.add_argument("--no-render", action="store_true")
parser.add_argument("--output", type=Path)
parser.add_argument("--views", nargs="+", default=["hero","driver","street","terrace","stairs","underframe","door-gear","wipers","roof-gear"])
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])

OUTPUT = (args.output or ROOT.parents[7] / "generated" / "stoa-tram-ultra").resolve()
OUTPUT.mkdir(parents=True,exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = "METRIC"
scene.render.fps = 24
scene.frame_start = 1
scene.frame_end = 31


def collection(name, parent=None):
    result = bpy.data.collections.new(name)
    (parent or scene.collection).children.link(result)
    return result

def linear(channel):
    value = channel / 255
    return value / 12.92 if value < 0.04045 else ((value + 0.055) / 1.055) ** 2.4

def material(name, hex_color, *, metallic=0.0, roughness=.53, alpha=1.0, emission=0.0):
    color = tuple(linear(int(hex_color[i:i+2], 16)) for i in (0, 2, 4))
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, alpha)
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Alpha"].default_value = alpha
    if alpha < 1:
        result.surface_render_method = "BLENDED"
        result.use_backface_culling = False
    if emission:
        shader.inputs["Emission Color"].default_value = (*color, 1.0)
        shader.inputs["Emission Strength"].default_value = emission
    return result

def mesh(name, vertices, faces, mat, group, *, smooth=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    data.update()
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(data)
    bm.free()
    if smooth:
        for polygon in data.polygons:
            polygon.use_smooth = True
    obj = bpy.data.objects.new(name, data)
    group.objects.link(obj)
    data.materials.append(mat)
    return obj

def bevel(obj, width):
    modifier = obj.modifiers.new("Edge break", "BEVEL")
    modifier.width = width
    modifier.segments = 2 if width >= .038 else 1
    modifier.affect = "EDGES"
    modifier.limit_method = "ANGLE"
    modifier.angle_limit = .47
    modifier.harden_normals = True
    weights = obj.modifiers.new("Sunlit face normals", "WEIGHTED_NORMAL")
    weights.keep_sharp = True

def box(name, bounds, mat, group, edge=0.0):
    x0, x1, y0, y1, z0, z1 = bounds
    vertices = [(x, y, z) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
    faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (1, 3, 7, 5), (3, 2, 6, 7), (2, 0, 4, 6)]
    obj = mesh(name, vertices, faces, mat, group)
    if edge:
        bevel(obj, min(edge, .34 * min(x1-x0, y1-y0, z1-z0)))
    return obj

def bar(name, start, end, thickness, mat, group, edge=0.0):
    start, end = Vector(start), Vector(end)
    direction = end - start
    half = thickness / 2
    length = direction.length
    obj = box(name, (-half, half, -half, half, 0, length), mat, group, edge)
    obj.location = start
    obj.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    return obj

def extrude_section(name, axis, lo, hi, outline, mat, group):
    """Extrude a closed, folded cross-section between two square-cut ends."""
    pts = [(v, a, b) if axis == "X" else (a, v, b)
           for v in (lo, hi) for a, b in outline]
    n = len(outline)
    faces = [tuple(reversed(range(n))), tuple(range(n, n*2))]
    for i in range(n):
        j = (i+1) % n
        faces.append((i, j, j+n, i+n))
    return mesh(name, pts, faces, mat, group)

def round_plan(hx, hy, radius, *, opening=0.0, segments=8):
    pts = []
    for sx, sy, a in ((1, -1, -90), (1, 1, 0), (-1, 1, 90), (-1, -1, 180)):
        if sx == -1 and sy == -1 and opening:
            pts.extend([(-hx, opening), (-hx, -opening)])
        cx, cy = sx * (hx - radius), sy * (hy - radius)
        for i in range(segments + 1):
            angle = math.radians(a + 90 * i / segments)
            pts.append((cx + math.cos(angle) * radius, cy + math.sin(angle) * radius))
    return pts

def loft(name, profiles, mat, group, *, smooth=False):
    rings = [round_plan(hx, hy, radius) for z, hx, hy, radius in profiles]
    n = len(rings[0])
    vertices = [(x,y,profile[0]) for profile,ring in zip(profiles,rings) for x,y in ring]
    height = len(rings)
    faces = [tuple(reversed(range(n)))]
    for row in range(height-1):
        base = row*n
        for i in range(n):
            j = (i+1) % n
            faces.append((base+i,base+j,base+n+j,base+n+i))
    faces.append(tuple(range((height-1)*n, height*n)))
    obj = mesh(name, vertices, faces, mat, group)
    if smooth:
        for polygon in obj.data.polygons:
            if len(polygon.vertices) == 4:
                polygon.use_smooth = True
    return obj

def lathe(name, origin, profile, mat, group, *, axis="X", segments=24):
    vertices = []
    for along, radius in profile:
        for index in range(segments):
            angle = math.tau * index / segments
            a, b = radius * math.cos(angle), radius * math.sin(angle)
            local = (along,a,b) if axis == "X" else (a,along,b) if axis == "Y" else (a,b,along)
            vertices.append(tuple(value + offset for value,offset in zip(local,origin)))
    faces = [tuple(reversed(range(segments)))]
    for row in range(len(profile)-1):
        k = row*segments
        for i in range(segments):
            j = (i+1) % segments
            faces.append((k+i,k+j,k+segments+j,k+segments+i))
    faces.append(tuple(range((len(profile)-1)*segments,len(profile)*segments)))
    obj = mesh(name, vertices, faces, mat, group)
    obj["finish_axis"] = "XYZ".index(axis)
    obj["finish_origin"] = tuple(origin)
    # Smooth only around true revolved skins. Radial shoulders, end faces,
    # and low-sided hardware heads must retain actual machined planes.
    for polygon in obj.data.polygons:
        rings={index//segments for index in polygon.vertices}
        row=min(rings)
        polygon.use_smooth = (
            segments>8 and len(rings)==2 and profile[row][0]!=profile[row+1][0])
    for edge in obj.data.edges:
        a,b=edge.vertices
        ring=a//segments
        if ring!=b//segments or not 0<ring<len(profile)-1:
            continue
        leading=Vector(profile[ring])-Vector(profile[ring-1])
        trailing=Vector(profile[ring+1])-Vector(profile[ring])
        if leading.length_squared and trailing.length_squared:
            edge.use_edge_sharp=leading.angle(trailing)>math.radians(38)
    return obj

def rod(name, a, b, diameter, mat, group, *, segments=10):
    a, b = Vector(a), Vector(b)
    vector = b-a
    obj = lathe(name, (0,0,0), [(0, diameter/2),(vector.length,diameter/2)], mat, group, axis="Z", segments=segments)
    obj.location = a
    obj.rotation_euler = vector.to_track_quat("Z","Y").to_euler()
    return obj

def plaque(name, message, point, *, size=.165, front=True, material_value=None):
    data = bpy.data.curves.new(name, "FONT")
    data.body = message
    data.align_x = "CENTER"
    data.align_y = "CENTER"
    data.size = size
    data.extrude = .0005
    data.resolution_u = 2
    data.materials.append(material_value)
    obj = bpy.data.objects.new(name,data)
    cab.objects.link(obj)
    obj.location = point
    obj.rotation_euler = (math.pi/2,0,math.pi if front else 0.0)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active=obj
    bpy.ops.object.convert(target="MESH")

def publish_export(path):
    """Write the game finish records and discard effectively zero-area triangles."""
    glb = path.read_bytes()
    metadata_length = struct.unpack_from("<I", glb, 12)[0]
    metadata = json.loads(glb[20:20+metadata_length])
    active_scene = metadata["scenes"][metadata.get("scene", 0)]
    active_scene.setdefault("extras", {})["worldSpecFinishes"] = scene["worldSpecFinishes"].to_dict()
    # Export only the material contract. Object custom properties elsewhere
    # on this Blender master hold work coordinates used by the UV baker.
    for entry in metadata["materials"]:
        source = bpy.data.materials[entry["name"]]
        if source.get("worldSpecPaintedReflection"):
            entry.setdefault("extras", {}).update({
                "worldSpecPaintedReflection": True,
                "materialSpec": source["materialSpec"].to_dict(),
            })
            if "worldSpecSurface" in source:
                entry["extras"]["worldSpecSurface"] = source["worldSpecSurface"].to_dict()
    binary = bytearray(glb[28+metadata_length:])
    accessors = metadata["accessors"]
    views = metadata["bufferViews"]
    primitives = [primitive for mesh_data in metadata["meshes"] for primitive in mesh_data["primitives"]]
    references = Counter(primitive["indices"] for primitive in primitives)
    removed = 0
    for primitive in primitives:
        position = accessors[primitive["attributes"]["POSITION"]]
        view = views[position["bufferView"]]
        assert position["componentType"] == 5126 and position["type"] == "VEC3"
        start = view.get("byteOffset", 0) + position.get("byteOffset", 0)
        stride = view.get("byteStride", 12)
        points = [Vector(struct.unpack_from("<fff",binary,start+i*stride)) for i in range(position["count"])]
        indices = accessors[primitive["indices"]]
        view = views[indices["bufferView"]]
        index_format = {5121:"B",5123:"H",5125:"I"}[indices["componentType"]]
        start = view.get("byteOffset",0) + indices.get("byteOffset",0)
        end = start + struct.calcsize("<"+index_format)*indices["count"]
        kept = []
        for a,b,c in struct.iter_unpack("<"+index_format*3,binary[start:end]):
            if (points[b]-points[a]).cross(points[c]-points[a]).length_squared >= 4e-20:
                kept.extend((a,b,c))
            else:
                removed += 1
        if len(kept) != indices["count"]:
            assert references[primitive["indices"]] == 1
            struct.pack_into("<"+index_format*len(kept),binary,start,*kept)
            indices["count"] = len(kept)
            if "min" in indices:
                indices["min"] = [min(kept)]
            if "max" in indices:
                indices["max"] = [max(kept)]
    for animation in metadata.get("animations", []):
        animation["name"] = "DoorClose"
    metadata_bytes = json.dumps(metadata,separators=(",",":")).encode("utf-8")
    metadata_bytes += b" " * (-len(metadata_bytes) % 4)
    header = struct.pack("<4sIIII", b"glTF",2,28+len(metadata_bytes)+len(binary),len(metadata_bytes),0x4e4f534a)
    path.write_bytes(header+metadata_bytes+struct.pack("<II",len(binary),0x004e4942)+binary)
    print(f"Removed {removed} glTF triangles smaller than 1e-10 m².")

asset = collection("Stoa 08 • Terrace Line Ultra")
frame = collection("Running gear and deck plates", asset)
skin = collection("Body structure and livery", asset)
glass = collection("Glazing", asset)
doors = collection("Boarding equipment", asset)
cab = collection("Cab lights and destination signs", asset)
interior = collection("Saloon fittings", asset)
roof = collection("Crown and overhead collector", asset)

enamel = material("Glazed vermilion enamel", "AA382D", metallic=.50, roughness=.28)
enamel_deep = material("Burnt vermilion underframe", "6F2D2E", metallic=.23, roughness=.45)
cream = material("Ivory ceramic enamel", "DFD3B7", metallic=.12, roughness=.36)
black = material("Charcoal window surrounds", "222B32", metallic=.23, roughness=.37)
rubber = material("Rubber seals and bump stops", "171C1E", roughness=.63)
plate = material("Gunmetal castings", "40494F", metallic=.42, roughness=.45)
steel = material("Brushed nickel", "9A9D96", metallic=.63, roughness=.35)
outer_trim = material("Satin nickel exterior trim", "BBC4C3", metallic=.78, roughness=.29)
wood = material("Saloon oiled cherry", "A36E4E", roughness=.56)
seat = material("Saloon green upholstery", "324B4A", roughness=.69)
floor_mat = material("Graphite nonslip flooring", "3B4041", roughness=.77)
window = material("Neutral smoke safety glass", "34383A", roughness=.14, alpha=.56)
warm = material("Opal warm white lamps", "FFE7B9", emission=1.80, roughness=.28)
red = material("Rear signal lenses", "FA3D2A", emission=1.55, roughness=.28)
amber = material("Amber destination display", "FFC267", emission=1.1, roughness=.43)
safety = material("Safety yellow enamel", "D9A649", metallic=.13, roughness=.43)
label = material("Ivory vehicle lettering", "EFE6CF", metallic=.05, roughness=.51)
teal = material("Warm jade saloon enamel", "42675F", roughness=.46)
trim = material("Bright satin interior trim", "C8BC9F", metallic=.54, roughness=.37)
fiber = material("Jade woven seat backing", "56746B", roughness=.77)
seat_piping = material("Charcoal green fabric binding", "29443E", roughness=.70)
shell_inside = material("Ivory wall liner", "C8C0A6", roughness=.61)
tread = material("Ash stair nosing", "A8805B", roughness=.55)
pcb = material("Pale green backlit monitor", "92D2B5", emission=.38, roughness=.39)
gauge_ink = material("Satin luminous marking", "D5E8C4", emission=.28, roughness=.44)
stop_red = material("Red safety hardware", "B12E2A", metallic=.14, roughness=.42)
notice = material("Warm enameled noticeboard", "E4D6AF", roughness=.57)
path_blue = material("Teal route line", "2A756C", roughness=.56)

# Measure the upper and lower contours independently. Width, maximum end
# extension at the crown line, and shoulder radius are interpolated together.
# The lower floor is an independent station plate, not a section of the shell.
sections = [
    (.36, 1.23, 3.43, .36), (.55, 1.33, 3.555, .39),
    (.67, 1.36, 3.58, .405), (1.21, 1.36, 3.58, .405),
    (1.43, 1.35, 3.567, .405), (2.58, 1.35, 3.551, .405),
    (2.75, 1.36, 3.55, .415), (3.47, 1.36, 3.56, .415),
    (3.64, 1.36, 3.57, .415), (4.38, 1.355, 3.563, .415),
    (5.69, 1.35, 3.54, .425), (5.86, 1.35, 3.54, .425),
    (5.99, 1.35, 3.54, .425), (6.06, 1.35, 3.54, .425),
    (6.124, 1.282, 3.472, .38), (6.163, 1.235, 3.425, .34),
    (6.182, 1.11, 3.30, .245),
]
side_knots = [-2.49, -2.45, -1.46, -1.40, -1.34, -1.30,
              -.54, -.49, .49, .54, 1.30, 1.34, 1.40, 1.46, 2.45, 2.49]
nominal_door = 1.34


def section(height):
    for a, b in zip(sections, sections[1:]):
        if height <= b[0] + 1e-8:
            t = (height-a[0])/(b[0]-a[0])
            return [v+(w-v)*t for v,w in zip(a[1:],b[1:])]
    raise ValueError(height)


# A shallow crown runs through the broad center pane into elliptical returns.
# The center and returns meet at a tangent. Each windshield rakes back.
def cab_rake(z):
    def ramp(foot, head):
        return max(0.0, min(1.0, (z-foot)/(head-foot)))
    return .040*ramp(1.43,2.58) + .061*ramp(4.38,5.69)


def cab_setback(x, height, half_width, radius):
    shoulder = max(0.0, (abs(x)-(half_width-radius))/radius)
    ellipse = 1-math.sqrt(max(0.0, 1-min(1.0,shoulder)**2))
    return cab_rake(height) + .108*x*x + .89*radius*ellipse


def contour(height, offset=0):
    half_x, half_y, radius = section(height)
    half_x += offset
    half_y += offset
    radius += offset
    cheek = half_x-radius
    tangent_y = half_y-cab_setback(half_x,height,half_x,radius)
    side_factor = min(1.0, tangent_y/2.52)
    east = [(half_x,y*side_factor) for y in side_knots]
    west = [(-x,-y) for x,y in east]
    # Two thin seal lands at the transition to each driver's quarter light.
    center = [f*cheek for f in (0,.18,.36,.54,.72,.89,.94,1.0)]
    arc = [cheek+radius*math.sin(math.pi*i/16) for i in range(1,9)]
    quarter = [(x,half_y-cab_setback(x,height,half_x,radius)) for x in center+arc]
    front = list(reversed(quarter)) + [(-x,y) for x,y in quarter[1:]]
    return east + front + west + [(-x,-y) for x,y in front]


def region(point, height):
    x,y = point
    half_x, _, radius = section(height)
    if abs(abs(x)-half_x) < 1e-7:
        return "west" if x<0 else "east", y
    if abs(x) < half_x-radius:
        return "screen", x
    return "return", y


def fit_cab_equipment(objects, end):
    """Form end-facing equipment against the same press profile as its skin."""
    bpy.context.view_layer.update()
    for obj in objects:
        matrix = obj.matrix_world.copy()
        inverse = matrix.inverted()
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bm.transform(matrix)
        xmin = min(v.co.x for v in bm.verts)
        xmax = max(v.co.x for v in bm.verts)
        # Long sills, plate faces and blades follow the bend between mounts.
        count = math.ceil((xmax-xmin)/.108)
        for i in range(1,count):
            cut = xmin+(xmax-xmin)*i/count
            bmesh.ops.bisect_plane(bm,geom=list(bm.verts)+list(bm.edges)+list(bm.faces),
                plane_co=(cut,0,0),plane_no=(1,0,0),dist=1e-7)
        for v in bm.verts:
            x,_,z = v.co
            width,_,radius = section(max(sections[0][0],z))
            v.co.y -= end*cab_setback(x,z,width,radius)
        bm.transform(inverse)
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()


def shell_strip(name, heights, mat, group=skin, *, mode="solid", offset=0):
    rings = [contour(z,offset) for z in heights]
    size = len(rings[0])
    reference = contour(heights[0])
    windows = []
    panels = []
    for i in range(size):
        j = (i+1)%size
        p,q = reference[i],reference[j]
        center = ((p[0]+q[0])/2,(p[1]+q[1])/2)
        zone, coordinate = region(center, heights[0])
        opening = zone=="west" and abs(coordinate) < nominal_door
        if opening and mode in ("door_gap","window"):
            continue
        if zone in ("east","west"):
            glazed = (abs(abs(coordinate)-2.47)>.017 and abs(abs(coordinate)-1.43)>.026
                    and abs(abs(coordinate)-.515)>.023)
        elif zone == "screen":
            width, _, radius = section(heights[0])
            glazed = abs(abs(coordinate)/(width-radius)-.915) > .024
        else:
            glazed = True
        if mode == "window" and glazed:
            # Keep continuous transparent sections together and separate them
            # at the dark mullions for correct and inexpensive alpha sorting.
            if not windows or windows[-1][-1] != i-1:
                windows.append([])
            windows[-1].append(i)
        else:
            panels.append(i)

    def surface(name, indices, material_value, target, inset=0):
        if not indices:
            return
        if inset:
            profiles = [contour(z,offset-inset) for z in heights]
        else:
            profiles = rings
        needed = sorted({i for segment in indices for i in (segment,(segment+1)%size)})
        points = [(profile[i][0],profile[i][1],z) for z,profile in zip(heights,profiles) for i in needed]
        mapping = {original:i for i,original in enumerate(needed)}
        n = len(needed)
        faces = [(row*n+mapping[i], row*n+mapping[(i+1)%size],
                  (row+1)*n+mapping[(i+1)%size], (row+1)*n+mapping[i])
                  for row in range(len(heights)-1) for i in indices]
        obj = mesh(name,points,faces,material_value,target)
        # Use the complete contour even for a separate piece of glazing, so
        # reflections on neighboring panes share the same tangent.
        normals = []
        for row,profile in enumerate(profiles):
            lo,hi = max(0,row-1),min(len(profiles)-1,row+1)
            for i in needed:
                center = Vector(profile[i])
                tangent = ((center-Vector(profile[i-1])).normalized()
                           + (Vector(profile[(i+1)%size])-center).normalized())
                step = Vector(profiles[hi][i])-Vector(profiles[lo][i])
                along = Vector((step.x,step.y,heights[hi]-heights[lo]))
                normals.append(Vector((tangent.x,tangent.y,0)).cross(along).normalized())
        for poly in obj.data.polygons:
            if poly.normal.dot(normals[poly.vertices[0]]) < 0:
                poly.flip()
            poly.use_smooth = True
        obj.data.normals_split_custom_set_from_vertices(normals)
        if material_value == window:
            # Develop each horizontal row independently, including panes that wrap
            # across the contour's index zero. Adjacent faces then share UVs at
            # every bowed cab corner and never change projection mid-pane.
            rows = []
            for profile in profiles:
                lengths = [math.dist(p,profile[(i+1)%size]) for i,p in enumerate(profile)]
                station = sum(lengths[:indices[0]])
                distances = {indices[0]: station}
                for i in indices:
                    station += lengths[i]
                    distances[(i+1)%size] = station
                rows.append(distances)
            uv = obj.data.uv_layers.new(name="Developed pane")
            for loop in obj.data.loops:
                row, col = divmod(loop.vertex_index,n)
                uv.data[loop.index].uv = (rows[row][needed[col]]/GLASS_REPEAT[0],
                                          heights[row]/GLASS_REPEAT[1])
            obj["glazing_uv"] = True
        return obj

    surface(name,panels,mat,group)
    if len(windows)>1 and windows[0][0] == 0 and windows[-1][-1] == size-1:
        windows[0] = windows.pop() + windows[0]
    for indices in windows:
        surface(name+" • safety glazing",indices,window,glass,.012)


def add_leaf(deck, bottom, side):
    # Author the leaf geometry in its closed location. Drive-coupled motion is
    # along Y with a final 38 mm inward plug movement to compress its seal.
    y1,y2 = side*.657-.651,side*.657+.651
    x0,x1 = -1.351,-1.309
    leaf_name = f"{deck} door {'front' if side>0 else 'rear'}"
    pivot = bpy.data.objects.new(leaf_name,None)
    doors.objects.link(pivot)
    before = set(doors.objects) | set(glass.objects)

    box(leaf_name+" kick panel",(x0,x1,y1+.036,y2-.036,bottom+.051,bottom+.887),enamel,doors)
    for y in (y1,y2-.037):
        box("Extruded door stile",(x0,x1,y,y+.037,bottom+.045,bottom+2.125),black,doors)
    for z in (bottom+.878,bottom+2.087):
        box("Door sash crossbar",(x0,x1,y1,y2,z,z+.038),black,doors)
    pane_x = (x0+x1)/2
    verts=[(pane_x,y,z) for y,z in ((y1+.028,bottom+.902),(y2-.028,bottom+.902),
                                   (y2-.028,bottom+2.095),(y1+.028,bottom+2.095))]
    pane = mesh(leaf_name+" glazing",verts,[(0,1,2,3)],window,glass)
    uv = pane.data.uv_layers.new(name="Developed pane")
    for loop in pane.data.loops:
        _, y, z = verts[loop.vertex_index]
        uv.data[loop.index].uv = (.37-y/GLASS_REPEAT[0], z/GLASS_REPEAT[1])
    pane["glazing_uv"] = True
    meet=y1 if side>0 else y2
    box("Central interlocking rubber seal",(x0-.003,x1+.006,meet-.009,meet+.009,bottom+.045,bottom+2.121),rubber,doors,.002)
    button_y = y2-.118 if side<0 else y1+.118
    box("Recessed door pull",(x0-.004,x0+.008,button_y-.022,button_y+.022,bottom+.976,bottom+1.151),steel,doors,.002)
    for y in (y1+.209,y2-.209):
        # The carrier is rigid with the leaf. The rollers track the fixed side
        # of the shallow rail, while a slotted fork allows the plug motion.
        box("Slotted door hanger",(x0-.006,x1+.012,y-.058,y+.058,bottom+2.093,bottom+2.239),plate,doors)
        x=x0+(.006 if abs(y)<.7 else .012)
        lathe("Door roller bearing",(x,y,bottom+2.222),[(-.010,.032),(.012,.032)],steel,doors,segments=18)
        lathe("Roller hub fastener",(x-.010,y,bottom+2.222),[(-.006,.012),(.005,.012)],plate,doors,segments=10)
        box("Lower captive guide shoe",(x0+.008,x1+.006,y-.042,y+.042,bottom+.032,bottom+.071),plate,doors)
    for obj in sorted((set(doors.objects) | set(glass.objects)) - before,key=lambda obj:obj.name):
        obj.parent=pivot

    # Merge each colored rigid leaf independently; its glass still sorts per leaf.
    bpy.ops.object.select_all(action="DESELECT")
    opaque=[obj for obj in pivot.children if obj.type=="MESH" and window not in obj.data.materials[:]]
    for obj in opaque:
        map_part(obj)
        obj.select_set(True)
    bpy.context.view_layer.objects.active=opaque[0]
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.join()
    bpy.context.object.name=leaf_name+" hardware"
    bpy.context.object.data.name=leaf_name+" hardware"
    bpy.context.object["mapped_leaf"] = True

    for frame_number,plug,travel in ((1,-.038,1.328),(8,-.038,1.246),
                                     (23,-.038,.092),(27,-.038,0),(31,0,0)):
        pivot.location=(plug,side*travel,0)
        pivot.keyframe_insert(data_path="location",frame=frame_number,group="Door gearbox motion")


def add_station_door(deck, bottom):
    for side in (-1,1):
        y=side*1.372
        box(deck+" portal reinforcement",(-1.386,-1.236,y-.031,y+.031,bottom+.025,bottom+2.179),black,doors)
        a,b=sorted((side*1.307,side*1.343))
        box(deck+" jamb compression seal",(-1.355,-1.308,a,b,bottom+.041,bottom+2.148),rubber,doors)
        box(deck+" open request light",(-1.389,-1.379,y-.020,y+.020,bottom+.939,bottom+1.011),amber,doors)
        # Guide channel under the pocket, outside the boarding threshold.
        a,b=sorted((1.374*side,2.625*side))
        box(deck+" fixed lower guide runner",(-1.397,-1.344,a,b,bottom+.027,bottom+.045),rubber,doors)
        box(deck+" captive sill guide lip",(-1.397,-1.386,a,b,bottom+.044,bottom+.055),steel,doors)
        for mount in (1.465,1.986,2.506):
            y=mount*side
            box(deck+" lower guide mounting foot",(-1.395,-1.305,y-.042,y+.042,
                bottom+.016,bottom+.039),plate,doors)
            if bottom < 1:
                bar(deck+" lower track chassis brace",(-1.347,y,bottom+.035),
                    (-1.212,y,bottom+.341),.053,plate,doors)
                box(deck+" brace backing pad",(-1.245,-1.163,y-.054,y+.054,
                    bottom+.312,bottom+.394),plate,doors)
            else:
                box(deck+" upper guide backing plate",(-1.34,-1.281,y-.038,y+.038,
                    bottom+.009,bottom+.056),plate,doors)
        add_leaf(deck,bottom,side)
        # Idle pulley at the end of each fixed drive rail.
        lathe(deck+" idler pulley",(-1.380,side*2.552,bottom+2.255),
            [(-.012,.032),(.013,.032)],steel,doors,segments=18)
        box(deck+" fixed motor bracket",(-1.391,-1.316,side*2.39-.037,side*2.39+.037,bottom+2.225,bottom+2.293),plate,doors)
    box(deck+" fixed cap rail",(-1.396,-1.313,-2.623,2.623,bottom+2.276,bottom+2.308),plate,doors)
    box(deck+" roller rail",(-1.396,-1.344,-2.645,2.645,bottom+2.186,bottom+2.201),steel,doors)
    for z in (bottom+2.240,bottom+2.268):
        box(deck+" toothed door drive belt",(-1.397,-1.375,-2.546,2.546,z,z+.008),rubber,doors)
    box(deck+" operator housing",(-1.397,-1.306,-.361,.361,bottom+2.217,bottom+2.308),black,doors)
    box(deck+" removable operator end plate",(-1.397,-1.381,.383,.478,bottom+2.214,bottom+2.294),plate,doors)
    box(deck+" drive guard amber indicator",(-1.398,-1.386,-.203,.203,bottom+2.255,bottom+2.268),amber,doors)
    for y in (-.305,.305):
        lathe(deck+" actuator cover bolt",(-1.397,y,bottom+2.257),[(-.002,.015),(.006,.015)],steel,doors,segments=8)
    box(deck+" continuous sill",(-1.4,-1.112,-1.32,1.32,bottom-.025,bottom+.003),plate,frame)
    box(deck+" high visibility threshold",(-1.397,-1.334,-1.298,1.298,bottom+.003,bottom+.006),safety,frame)
    for idx in range(9):
        y=-.39+idx*.098
        box(deck+" threshold grip",(-1.392,-1.343,y,y+.035,bottom+.006,bottom+.008),rubber,frame)


def add_wipers(side):
    for hand in (-1,1):
        for x in (.166,.263):
            lathe("Windshield wiper spindle",(x*hand,side*3.566,1.425),
                  [(-.020,.042),(.023,.041),(.029,.031)],rubber,cab,axis="Y",segments=16)
        rod("Primary articulated wiper arm",(.166*hand,side*3.582,1.434),
            (.342*hand,side*3.566,1.621),.031,plate,cab)
        rod("Parallel-link wiper arm",(.263*hand,side*3.582,1.434),
            (.416*hand,side*3.566,1.603),.021,steel,cab)
        lathe("Blade carrier hinge",(.379*hand,side*3.574,1.611),
              [(-.012,.038),(.014,.037)],plate,cab,axis="Y",segments=14)
        bar("Curved beam wiper blade",(.061*hand,side*3.563,1.526),
            (.628*hand,side*3.559,1.694),.032,black,cab)
        bar("Wiper rubber contact insert",(.062*hand,side*3.553,1.525),
            (.625*hand,side*3.549,1.691),.017,rubber,cab)
        for x in (.36,.79):
            y0,y1=sorted((side*3.572,side*3.586))
            x0,x1=sorted(((x-.025)*hand,(x+.025)*hand))
            box("Washer nozzle",(x0,x1,y0,y1,1.372,1.400),black,cab)



lower = box("Lower deck • flush station crossing",(-1.38,1.268,-1.52,1.52,.039,.08),floor_mat,frame)
box("East low-level interior sill",(1.22,1.269,-1.53,1.53,.076,.118),floor_mat,frame)
box("Enclosed low-deck kickboard",(1.206,1.262,-1.52,1.52,.106,.427),enamel_deep,skin)
upper = loft("Upper deck • flush station crossing",[(3.407,1.274,3.25,.37),(3.50,1.274,3.25,.37)],floor_mat,frame)
bogies = collection("Traction bogies and disc brakes",asset)
iron = material("Cast iron bogie frame", "4D4E4C", metallic=.59, roughness=.51)
disc_tint = material("Heat-tinted brake rotor", "838377", metallic=.76, roughness=.46)
brake_tint = material("Oxide painted brake caliper", "984734", metallic=.18, roughness=.55)
warning = material("Service marker enamel", "AA804B", metallic=.19, roughness=.53)

def suspension_coil(x, y):
    # Open space between the coils lets the retained spring and its seats
    # read independently, even at the low outboard inspection angle.
    verts, faces = [], []
    segments, sides = 40, 8
    for i in range(segments+1):
        angle=math.tau*3.25*i/segments
        for j in range(sides):
            a=math.tau*j/sides
            radius=.034+.0058*math.cos(a)
            verts.append((x+radius*math.cos(angle), y+radius*math.sin(angle),
                          .381+.125*i/segments+.0058*math.sin(a)))
    for i in range(segments):
        for j in range(sides):
            k=(j+1)%sides
            faces.append((i*sides+j,i*sides+k,(i+1)*sides+k,(i+1)*sides+j))
    faces.extend((tuple(reversed(range(sides))),tuple(range(segments*sides,(segments+1)*sides))))
    coil=mesh("Suspension coil spring",verts,faces,iron,bogies,smooth=True)
    for face in coil.data.polygons:
        if len(face.vertices)!=4:
            face.use_smooth=False

for sign in (-1,1):
    y_center=sign*2.58
    box("Bolster center plate",(-.772,.772,y_center-.162,y_center+.162,.325,.430),iron,bogies)
    for side in (-1,1):
        x0,x1=sorted((side*.706,side*.766))
        web=[(y_center+s,z) for s,z in (
            (-.572,.412),(-.558,.468),(-.454,.516),(-.183,.516),(-.124,.485),
            (.124,.485),(.183,.516),(.454,.516),(.558,.468),(.572,.412),
            (.539,.395),(.435,.446),(.195,.446),(.094,.393),
            (-.094,.393),(-.195,.446),(-.435,.446),(-.539,.395))]
        extrude_section("Cast side bogie frame","X",x0,x1,web,iron,bogies)
        # A double-shear clevis picks up the bolster by its transverse pin.
        for xi in (.769,.823):
            a,b=sorted((side*xi,side*(xi+.014)))
            jaw=[(y_center+s,z) for s,z in ((-.091,.458),(.066,.458),(.066,.372),
                 (.032,.340),(-.032,.340),(-.072,.373))]
            extrude_section("Painted bolster anchor clevis","X",a,b,jaw,brake_tint,bogies)
        bar("Short bolster reaction link",(side*.803,y_center,.373),
            (side*.803,y_center-.097,.474),.032,plate,bogies)
        lathe("Bolster anchor pivot pin",(side*.806,y_center,.373),
              [(-.052,.017),(.052,.017)],steel,bogies,segments=16)
        lathe("Clevis locknut",(side*.859,y_center,.373),
              [(-.004,.024),(.004,.024)],plate,bogies,segments=6)
    for position in (2.263,2.894):
        y=sign*position
        rod("Machined axle",(-.718,y,.295),(.718,y,.295),.111,iron,bogies)
        for side in (-1,1):
            x=side*.55
            profile=[(-.091,.20),(-.083,.245),(-.067,.245),(-.054,.26),
                (-.035,.256),(-.021,.244),(.069,.244),(.085,.229)]
            flange=[(side*dx,r) for dx,r in profile]
            if side<0:
                flange.reverse()
            segments=36
            wheel=lathe("Monobloc steel wheel with inner flange",(x,y,.295),flange,iron,bogies,segments=segments)
            wheel.data.materials.append(steel)
            wheel["rolled_tread_uv"]=True
            # The adjacent 244 mm radius rings delimit the 90 mm rail-contact
            # band. Read station indices from the handed profile itself.
            for face in wheel.data.polygons:
                rings={index//segments for index in face.vertices}
                if len(rings)==2 and all(flange[i][1]==.244 for i in rings):
                    face.material_index=1
            def axial(dx,radius):
                return sorted(((-dx,radius),(dx,radius)))

            shoulder=lathe("Bright burnished wheel tread shoulder",(x+side*.072,y,.295),
                axial(.008,.243),steel,bogies,segments=36)
            shoulder["rolled_tread_uv"]=True
            lathe("Serviceable brake rotor",(side*.667,y,.295),
                [(-.023,.130),(-.012,.182),(.012,.182),(.012,.158),(.023,.130)],
                disc_tint,bogies,segments=32)
            lathe("Cast rotor bell",(side*.689,y,.295),
                axial(.017,.091),iron,bogies,segments=18)
            for q in range(6):
                angle=math.tau*q/6
                cy,cz=y+math.cos(angle)*.069,.295+math.sin(angle)*.069
                lathe("Brake rotor retaining bolt",(side*.707,cy,cz),
                    axial(.010,.009),steel,bogies,segments=6)
            # The bridge straddles the disc. Two jaws and replaceable pads
            # close against the opposite faces of the working ring.
            for xa,xb in ((.625,.647),(.686,.715)):
                x0,x1=sorted((side*xa,side*xb))
                jaw=[(y-sign*s,z) for s,z in ((.188,.392),(.163,.371),(.135,.381),
                     (.064,.438),(.060,.460),(.083,.482),(.111,.479),(.165,.439))]
                extrude_section("Rail brake caliper casting","X",x0,x1,jaw,brake_tint,bogies)
            x0,x1=sorted((side*.638,side*.708))
            bridge=[(y-sign*s,z) for s,z in ((.078,.458),(.093,.482),(.125,.469),(.113,.449))]
            extrude_section("Brake caliper bridge","X",x0,x1,bridge,brake_tint,bogies)
            for xa,xb in ((.646,.654),(.681,.687)):
                x0,x1=sorted((side*xa,side*xb))
                pad=[(y-sign*s,z) for s,z in ((.162,.384),(.154,.378),(.075,.430),(.076,.444))]
                extrude_section("Replaceable brake pad","X",x0,x1,pad,black,bogies)
            x0,x1=sorted((side*.722,side*.890))
            casting=[(y+s,z) for s,z in ((-.144,.374),(.144,.374),(.144,.351),
                     (.090,.343),(.076,.262),(.060,.237),(.035,.224),(-.035,.224),
                     (-.060,.237),(-.076,.262),(-.090,.343),(-.144,.351))]
            extrude_section("Six-bolt axlebox","X",x0,x1,casting,iron,bogies)
            def outer_cover(name, profile, mat, segments=32):
                lathe(name,(0,y,.296),sorted((side*p,r) for p,r in profile),mat,bogies,segments=segments)
            outer_cover("Axlebox gasket witness line",[(.889,.067),(.894,.067)],rubber)
            outer_cover("Axlebox inspection cover",[(.894,.066),(.900,.066),(.901,.046),
                        (.905,.042),(.906,.029)],iron)
            for bolt in range(6):
                angle=math.tau*(bolt+.5)/6
                point=(side*.903,y+.054*math.cos(angle),.296+.054*math.sin(angle))
                lathe("Inspection cover lock bolt",point,[(-.004,.0075),(.004,.0075)],steel,bogies,segments=6)
            outer_cover("Bearing grease plug",[(.906,.015),(.912,.015)],steel,6)
            for ahead in (-.104,.104):
                xhub=side*.817
                yhub=y+ahead
                lathe("Lower spring seat",(xhub,yhub,.373),[(0,.043),(.007,.043),(.009,.037)],
                      plate,bogies,axis="Z",segments=16)
                suspension_coil(xhub,yhub)
                x0,x1=sorted((side*.731,side*.863))
                box("Upper spring perch",(x0,x1,yhub-.046,yhub+.046,.508,.525),iron,bogies)
        box("Traction motor body",(-.198,.198,y-.128,y+.134,.176,.348),plate,bogies,.007)
        for z in (.206,.231,.256,.282):
            box("Traction motor cooling rib",(-.182,.182,y-.137,y-.123,z,z+.015),iron,bogies)
        bar("Insulated motor power lead",(.155,y,.249),(.36,y-.1*sign,.185),.028,rubber,bogies)
    for between in (2.457,2.708):
        y=between*sign
        bar("Lateral steering linkage",(.70,y,.332),(-.70,y,.332),.049,plate,bogies)

box("Central traction inverter underframe enclosure",(-.442,.384,2.58,3.133,.084,.235),
     plate,bogies)
box("Low-voltage cabinet underside face",(-.397,.386,-3.13,-2.576,.092,.247),iron,bogies)
for y in (2.677,2.764,2.852,2.94,3.028):
    box("Inverter enclosure cooling slot",(-.362,.276,y,y+.035,.077,.091),black,bogies)
for x in (-.240,.203):
    box("Auxiliary battery inspection marking",(x-.073,x+.072,-3.09,-2.69,.083,.096),warning,bogies)


for sign in (-1,1):
    for begin,end,height,previous in (
        (1.51,1.72,.248,.08), (1.72,1.95,.42,.248), (1.95,3.155,.601,.42)
    ):
        ya,yb = sorted((sign*begin,sign*end))
        box("Tread above open wheel bay",(-1.151,1.151,ya,yb,height-.054,height),floor_mat,frame)
        near,far = sorted((sign*begin,sign*(begin+.048)))
        box("Recessed stair riser",(-1.151,1.151,near,far,previous-.003,height),floor_mat,frame)
        near,far = sorted((sign*(begin+.012),sign*(begin+.051)))
        box("Step nosing",(-1.145,1.145,near,far,height-.003,height+.002),steel,frame)
    fitted = set(frame.objects)
    near,far = sorted((sign*3.11,sign*3.39))
    box("Inboard crash beam",(-1.02,1.02,near,far,.283,.464),rubber,frame,.019)
    near,far = sorted((sign*3.406,sign*3.50))
    box("End coupler housing",(-.274,.274,near,far,.308,.458),plate,frame)
    near,far = sorted((sign*3.487,sign*3.557))
    box("Recessed coupler jaw",(-.154,.154,near,far,.347,.426),rubber,frame,.007)
    fit_cab_equipment(set(frame.objects)-fitted,sign)

# Both window ribbons are modeled as a section of the body, with recessed
# smoke glazing and narrow structural mullions. The cab rake is baked into
# both window and sheet-metal outlines, including the colored corners.
shell_strip("Tucked underbody", [.36,.55,.67], enamel_deep, mode="door_gap")
shell_strip("Lower waist and nose",[.67,1.21,1.37],enamel,mode="door_gap")
shell_strip("Lower window base rubber",[1.37,1.46],black,mode="door_gap")
shell_strip("Lower window ribbon",[1.46,2.54],black,mode="window")

shell_strip("Lower window head",[2.54,2.58,2.69,2.75],black)
box("Street door • blind transom",(-1.353,-1.236,-1.341,1.341,2.307,2.54),black,doors)
shell_strip("Central painted structure",[2.75,3.47],enamel)
shell_strip("Upper rubbing rail",[3.442,3.472],enamel_deep,offset=.008)
shell_strip("Upper waist",[3.47,3.64,4.31],enamel,mode="door_gap")
shell_strip("Upper window base rubber",[4.31,4.40],black,mode="door_gap")
shell_strip("Upper panoramic window ribbon",[4.40,5.73],black,mode="window")
shell_strip("Upper window head",[5.73,5.86,5.99],black)
shell_strip("Load-bearing ivory roof shoulder",[5.99,6.06,6.124,6.163,6.182],cream,roof)
cap_vertices = [(x,y,6.182) for x,y in contour(6.182)]
mesh("Ivory roof deck",cap_vertices,[tuple(range(len(cap_vertices)))],cream,roof)
shell_strip("Brushed waist moulding",[3.311,3.349],outer_trim,offset=.009)
add_station_door("Street deck",.08)
add_station_door("Terrace deck",3.5)

for side in (-1,1):
    fitted = set(cab.objects)
    # End lamps aim directly down the rail; the canted shield above follows
    # the windshield and stays visually recessed in the charcoal surround.
    for x in (-.61,.61):
        y0,y1 = sorted((side*3.55,side*3.59))
        box("Twin flush lamp bezels",(x-.188,x+.188,y0,y1,.855,1.045),rubber,cab,.002)
        y0,y1 = sorted((side*3.591,side*3.599))
        box("Primary running lamp",(x-.147,x+.147,y0,y1,.938,1.009),warm if side>0 else red,cab)
        box("Low marker strip",(x-.147,x+.147,y0,y1,.886,.905),warm if side>0 else red,cab)
    add_wipers(side)
    fit_cab_equipment(set(cab.objects)-fitted,side)


def side_text(side, message, y, z, size, mat):
    data = bpy.data.curves.new(message,"FONT")
    data.body=message
    data.align_x="CENTER"
    data.align_y="CENTER"
    data.size=size
    data.resolution_u=2
    data.materials.append(mat)
    obj=bpy.data.objects.new(message,data)
    cab.objects.link(obj)
    obj.location=(side*1.372,y,z)
    obj.rotation_euler=(math.pi/2,0,side*math.pi/2)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active=obj
    bpy.ops.object.convert(target="MESH")


for side in (-1,1):
    side_text(side,"STOA TRANSIT",0,2.987,.147,label)
    for y in (-2.1,2.1):
        side_text(side,"08",y,3.137,.167,label)
    for y in (-2.05,2.05):
        ya,yb=y-.25,y+.25
        x0,x1=sorted((side*1.371,side*1.374))
        # The jamb and header surround an open intake. Angled blades leave a
        # dark throat to the plenum and stand proud on their folded drip edges.
        for a,b in ((ya,ya+.027),(yb-.027,yb)):
            box("Intake panel side flange",(x0,x1,a,b,.721,.966),enamel_deep,skin)
        for z0,z1 in ((.721,.743),(.936,.966)):
            box("Intake panel end flange",(x0,x1,ya+.027,yb-.027,z0,z1),enamel_deep,skin)
        xp,xq=sorted((side*1.362,side*1.364))
        box("Recessed intake plenum",(xp,xq,ya+.025,yb-.025,.741,.939),black,skin)
        for i in range(4):
            z=.777+.046*i
            section_xz=[(side*x,z+h) for x,h in (
                (1.369,0),(1.386,-.022),(1.386,-.029),
                (1.383,-.029),(1.383,-.023),(1.367,-.002))]
            extrude_section("Pressed motor intake louvre","Y",ya+.025,yb-.025,section_xz,enamel_deep,skin)

stair = collection("Continuous passenger stair and guards",asset)
saloon = collection("Street and Terrace saloon furniture",asset)
driver = collection("Both driver's stations and fare equipment",asset)
details = collection("Printed signs and passenger fittings",asset)
z_floor=0.08
z_upper=3.50
tread_going=.196
risers=16
riser=(z_upper-z_floor)/risers
first_riser=-.825
top_landing=first_riser+tread_going*(risers-1)
cut_start=.220
stair_left=.472
stair_right=1.268


def bore_stairwell(obj):
    cutter=box("Temporary stair headroom profile",(stair_left,1.41,cut_start,top_landing,3.30,3.56),floor_mat,stair)
    mod=obj.modifiers.new("True staircase opening","BOOLEAN")
    mod.operation="DIFFERENCE"
    mod.solver="EXACT"
    mod.object=cutter
    bpy.context.view_layer.objects.active=obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(cutter,do_unlink=True)


bore_stairwell(upper)
for step in range(risers-1):
    ya=first_riser+step*tread_going
    yb=ya+tread_going
    z=z_floor+(step+1)*riser
    box("Solid stair tread and riser",(stair_left+.018,stair_right,ya,yb,z-riser-.014,z),tread,stair)
    box("Nonslip tread insert",(stair_left+.065,stair_right-.046,ya+.035,yb-.016,z,z+.004),floor_mat,stair)
    box("Safety contrast stair nosing",(stair_left+.023,stair_right,ya-.014,ya+.022,z-.008,z+.005),trim,stair)
    for x in (stair_left+.062,stair_right-.10):
        box("Amber stair edge lens",(x,x+.044,ya+.002,ya+.013,z+.004,z+.008),amber,stair)
box("Stair top nosing",(stair_left+.022,stair_right,top_landing-.015,top_landing+.029,3.489,3.504),trim,stair)
for x in (stair_left+.009,stair_right-.020):
    bar("Inclined steel stair stringer",(x,first_riser-.027,.154),(x,top_landing+.073,3.423),
        .057,plate,stair)
    x_grip=x-.014 if x<.70 else x+.014
    z0=z_floor+riser+.856
    z1=z_upper+.887
    rod("Continuous staircase handrail",(x_grip,first_riser-.162,z0-.034),(x_grip,first_riser+.018,z0-.034),
        .042,trim,stair,segments=18)
    rod("Continuous staircase handrail",(x_grip,first_riser+.018,z0-.034),(x_grip,top_landing,z1),
        .042,trim,stair,segments=18)
    rod("Horizontal stair handrail return",(x_grip,top_landing,z1),(x_grip,top_landing+.315,z1),.042,trim,stair,segments=18)
    for y in (-.748,-.111,.526,1.163,1.80,top_landing+.23):
        z2=min(z1,z0+(y-first_riser)/(top_landing-first_riser)*(z1-z0))
        z_base=max(.103,z2-.943)
        rod("Stair rail stanchion",(x,y,z_base),(x_grip,y,z2),.024,steel,stair)
        box("Bolted stringer shoe",(x-.027,x+.027,y-.038,y+.038,z_base-.017,z_base+.025),plate,stair)

# Fixed upper guard around the headroom cut, with an open forward landing.
for y in (cut_start+.029,.835,1.275,1.75,top_landing-.023):
    rod("Upper stairwell guard upright",(stair_left-.019,y,3.50),(stair_left-.019,y,4.53),.037,steel,stair)
    box("Upper guard foot",(stair_left-.067,stair_left+.022,y-.034,y+.034,3.498,3.514),plate,stair)
for z,dia in ((3.683,.025),(4.108,.024),(4.525,.050)):
    rod("Side stairwell guard rail",(stair_left-.019,cut_start+.021,z),
        (stair_left-.019,top_landing-.011,z),dia,trim,stair)
    rod("Rear stairwell guard rail",(stair_left-.019,cut_start+.021,z),
        (stair_right-.024,cut_start+.021,z),dia,trim,stair)
rod("Rear stairwell outboard guard upright",(stair_right-.027,cut_start+.021,3.50),
    (stair_right-.027,cut_start+.021,4.526),.034,steel,stair)
box("Stairwell toe plate",(stair_left-.029,stair_left+.007,cut_start,top_landing,3.497,3.578),plate,stair)
box("Stairwell overhead finish on transom",(stair_left-.015,stair_right+.012,cut_start-.033,cut_start,
    3.34,3.488),trim,stair)


def type_mesh(name,message,position,size,mat,group,rotation=(0,0,0),align="CENTER"):
    data=bpy.data.curves.new(name,"FONT")
    data.body=message
    data.align_x=align
    data.align_y="CENTER"
    data.size=size
    data.resolution_u=3
    data.materials.append(mat)
    obj=bpy.data.objects.new(name,data)
    group.objects.link(obj)
    obj.location=position
    obj.rotation_euler=rotation
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active=obj
    bpy.ops.object.convert(target="MESH")


for bottom,head in ((.08,3.40),(3.50,5.95)):
    window_base=1.37 if bottom<1 else 4.31
    opening_head=2.47 if bottom<1 else 5.77
    shell_strip("Routed teak passenger kickboards",[bottom+.392,window_base-.360],wood,saloon,
        mode="door_gap",offset=-.037)
    shell_strip("Jade enamel interior side liner",[window_base-.359,window_base-.079],teal,saloon,
        mode="door_gap",offset=-.037)
    shell_strip("Brushed window belt",[window_base-.083,window_base-.029],trim,saloon,
        mode="door_gap",offset=-.043)
    shell_strip("Ivory interior window valance",[opening_head+.053,opening_head+.097],shell_inside,saloon,
        mode="door_gap",offset=-.050)
    lining_hx,lining_hy=(1.23,3.44) if bottom<1 else (1.25,3.43)
    c=loft("Ivory ceiling lining",[(head-.070,lining_hx,lining_hy,.235),
        (head-.031,lining_hx,lining_hy,.235)],shell_inside,saloon)
    for v in c.data.vertices:
        x,y,z = v.co
        if abs(y)>3:
            width,_,radius = section(z)
            v.co.y -= math.copysign(cab_setback(x,z,width,radius),y)
    if bottom<1:
        bore_stairwell(c)
    for sign in (-1,1):
        x0,x1=sorted((sign*.559,sign*.688))
        runs=((-2.90,2.90),) if sign<0 or bottom>1 else ((-2.90,cut_start-.091),(top_landing+.089,2.90))
        for ya,yb in runs:
            box("Recessed fluted lamp raceway",(x0-.025,x1+.025,ya,yb,head-.105,head-.063),teal,saloon)
            box("Frosted LED saloon lamp",(x0+.015,x1-.015,ya+.03,yb-.03,head-.107,head-.099),warm,saloon)
            for y in (ya+.079,yb-.079):
                box("Lamp retaining bead",(x0,x1,y-.026,y+.026,head-.116,head-.104),trim,saloon)
    for y in (-2.63,-1.58,-.790,.790,1.58,2.63):
        xlimit=1.184 if bottom>1 or y<cut_start or y>top_landing else .421
        box("Ivory ceiling expansion joint",(-1.184,xlimit,y-.013,y+.013,head-.085,head-.069),cream,saloon)
    for y in (-2.642,-2.37,-1.889,1.889,2.37,2.642):
        xlimit=.401 if bottom>1 and cut_start<y<top_landing else .510
        floor=bottom if bottom>1 else .601 if abs(y)>1.95 else .42
        box("Gold aisle grip inlay",(-.515,xlimit,y-.015,y+.015,floor+.001,floor+.005),trim,saloon)
    for z in (window_base-.335,window_base-.25):
        for y in (-2.46,-2.18,2.18,2.46):
            box("Warm wood panel join bead",(-1.319,-1.303,y-.021,y+.021,z,z+.067),trim,saloon)

    for y,title in ((-1.504,"EXIT"),(1.505,"EXIT")):
        box("Saloon exit sign casing",(-1.258,-1.221,y-.142,y+.142,opening_head-.017,opening_head+.09),teal,details)
        type_mesh("Lit exit destination sign",title,(-1.219,y,opening_head+.036),.066,gauge_ink,details,
            (math.pi/2,0,math.pi/2))
    # Exterior-facing signage is also modeled on the inside face of both jambs.
    for y in (-1.461,1.46):
        box("Door emergency release housing",(-1.266,-1.231,y-.065,y+.065,bottom+1.259,bottom+1.406),
             cream,details)
        rod("Safety release handle",(-1.221,y-.034,bottom+1.328),(-1.221,y+.034,bottom+1.328),
            .026,stop_red,details)


def bench(name, x0,x1,y0,y1,z,orientation):
    transverse=orientation=="forward"
    # A folded seat frame, open below the cushion. A tubular front spreader
    # and two bolted shoes form a legible load path to the saloon deck.
    legs=((x0+.104,y0+.104),(x1-.104,y0+.104)) if transverse else (
        ((x0+x1)/2,y0+.097),((x0+x1)/2,y1-.097))
    for x,y in legs:
        box(name+" floor anchor shoe",(x-.069,x+.069,y-.047,y+.047,z+.004,z+.023),plate,saloon)
        box(name+" folded leg web",(x-.031,x+.031,y-.021,y+.021,z+.021,z+.337),teal,saloon)
        for offset in (-.049,.049):
            lathe("Seat shoe rivet",(x+offset,y,z+.022),[(0,.008),(.004,.008)],
                steel,saloon,axis="Z",segments=8)
    (a,b),(c,d)=legs
    rod("Seat underframe crossmember",(a,b,z+.292),(c,d,z+.292),.030,plate,saloon)
    box(name+" folded seat frame",(x0+.031,x1-.031,y0+.029,y1-.029,z+.324,z+.359),plate,saloon)

    fit_seat(mesh,name,(x0,x1,y0,y1),z,orientation,tread,seat,seat_piping,steel,saloon)
    if transverse:
        xa,xb=x0+.026,x1-.029
        ya,yb=y0-.027,y0+.039
        box(name+" folded back bracing",(xa+.041,xb-.041,ya+.009,yb-.009,z+.464,z+.821),plate,saloon)
        back_grab(mesh,name,(x0,x1,y0,y1),z,steel,saloon)
        for lo,hi in ((z+.541,z+.630),(z+.676,z+.762)):
            box(name+" visible ash back slat",(xa,xb,ya-.010,ya+.015,lo,hi),tread,saloon)
            for x in (xa+.054,xb-.055):
                lathe("Exposed seat back rivet",(x,ya-.010,(lo+hi)/2),[(-.005,.008),(.002,.008)],
                    steel,saloon,axis="Y",segments=8)
    else:
        sign= -1 if orientation=="west" else 1
        xa,xb=sorted((sign*1.169,sign*1.221))
        ya,yb=y0+.022,y1-.023
        box(name+" longitudinal ash back panel",(xa,xb,ya,yb,z+.469,z+.805),tread,saloon)
        for y in (y0+.040,y1-.041):
            x=sign*.766
            rod("Longitudinal handhold upright",(x,y,z+.411),(x,y,z+.653),.025,steel,saloon,segments=16)
            rod("Longitudinal padded armrest",(x,y,z+.653),(sign*1.161,y,z+.653),.025,steel,saloon,segments=16)


bench("Lower left forward longitudinal bench",-1.253,-.739,1.998,2.646,.601,"west")
bench("Lower left rear longitudinal bench",-1.253,-.739,-2.640,-1.98,.601,"west")
bench("Lower right longitudinal bench",.735,1.246,-2.713,-2.019,.601,"east")
bench("Upper near rear transverse seat",-1.113,-.542,-2.907,-2.470,3.50,"forward")
bench("Upper near forward transverse seat",-1.24,-.586,2.416,2.862,3.50,"forward")
for y in (-2.596,-1.634,-.684):
    bench("Upper outboard transverse seat",.591,1.242,y-.215,y+.215,3.50,"forward")
bench("Upper forward outboard transverse seat",.632,1.219,2.746,3.123,3.50,"forward")
bench("Panoramic upper forward window bench",-.391,.447,2.963,3.393,3.50,"forward")

for bottom in (.08,3.50):
    head=3.31 if bottom<1 else 5.853
    for x in (-.662,.337):
        runs=((-1.56,1.56),) if x<0 or bottom>1 else ((-1.51,.07),)
        for a,b in runs:
            rod("Ceiling grab rail",(x,a,head-.104),(x,b,head-.104),.035,trim,saloon)
            for y in (a+.03,b-.03):
                rod("Grab rail hanger",(x,y,head-.107),(x,y,head+.006),.025,steel,saloon)
        for y in (-1.422,-.928,-.422,.446,.964,1.432):
            if x>0 and bottom<1 and y>.07:
                continue
            z=head-.105
            rod("Woven strap drop",(x,y,z),(x,y,z-.160),.017,rubber,saloon)
            for dx in (-.081,.081):
                rod("Triangular strap grip",(x,y,z-.149),(x+dx,y,z-.261),.025,teal,saloon)
            rod("Triangular strap handle",(x-.081,y,z-.261),(x+.081,y,z-.261),.029,teal,saloon)
    for y in (-1.506,1.37):
        rod("Boarding-side vertical support",(-.897,y,bottom+.016),(-.897,y,head-.014),
            .039,safety,saloon)

# Car-specific transit diagram and stop request controls ride with the mesh.
for bottom in (.08,3.50):
    board_z=bottom+2.026
    x=1.290
    for y in (-2.48,):
        box("Fixed enamel network map",(x-.033,x+.012,y-.497,y+.497,board_z-.259,board_z+.242),teal,details)
        box("Printed network map",(x-.043,x-.031,y-.457,y+.457,board_z-.223,board_z+.205),notice,details)
        rod("Terrace Line diagram path",(x-.046,y-.357,board_z-.105),(x-.046,y+.357,board_z-.105),
            .018,path_blue,details)
        for offset in (-.349,-.176,0,.174,.348):
            lathe("Signed stop marker",(x-.054,y+offset,board_z-.105),[(-.007,.025),(.008,.025)],cream,details,segments=12)
        for message,zb,size in (("08   TERRACE LINE",.075,.084),("COURT   /   MARKET   /   TERRACE",-.174,.039)):
            type_mesh("Permanent route lettering",message,(x-.051,y,board_z+zb),size,teal,details,
                (math.pi/2,0,-math.pi/2))
    for y in (-1.34,1.335):
        box("Saloon stop request switch",(-1.256,-1.211,y-.045,y+.045,bottom+1.85,bottom+1.963),black,details)
        box("Luminous stop request indicator",(-1.211,-1.207,y-.027,y+.027,bottom+1.894,bottom+1.927),
            amber,details)

def add_driver_station(sign):
    def end_span(a,b):
        return sorted((sign*a,sign*b))

    def volume(name,xa,xb,ya,yb,za,zb,material_value,edge=0.0):
        return box(name,(xa,xb,*end_span(ya,yb),za,zb),material_value,driver,edge)

    volume("Cab equipment pedestal",-.478,.502,2.925,3.377,.598,1.342,teal)
    volume("Lockable driver knee panel",-.381,.325,2.899,2.928,.693,1.179,plate)
    volume("Under-console knee kick plate",-.468,.491,2.904,2.944,.601,.684,steel)
    console_section=[(sign*y,z) for y,z in ((2.928,1.282),(3.363,1.282),
        (3.399,1.339),(3.399,1.435),(2.911,1.435),(2.911,1.397),(2.960,1.356))]
    extrude_section("Pressed lower cab desk housing","X",-.550,.553,console_section,teal,driver)
    front_fold=[(sign*y,z) for y,z in ((2.925,1.459),(2.894,1.459),
        (2.894,1.433),(2.903,1.422),(2.911,1.422),(2.899,1.435),(2.899,1.454),(2.925,1.454))]
    extrude_section("Hemmed console front lip","X",-.575,.576,front_fold,plate,driver)
    volume("Single folded side plate left",-.578,-.539,2.899,3.405,1.342,1.449,steel)
    volume("Single folded side plate right",.539,.580,2.899,3.407,1.342,1.449,steel)
    volume("Driver lower border gasket",-.573,.574,2.893,3.403,1.429,1.440,rubber)
    volume("Pressed console deck plate",-.543,.549,2.918,3.390,1.438,1.482,plate)
    volume("Flush matte instrument insert",-.501,.505,2.935,3.373,1.475,1.513,black)
    for x in (-.522,.527):
        for y in (2.950,3.354):
            lathe("Countersunk cab instrument fixing",(x,y*sign,1.481),[(0,.013),(.003,.013)],steel,
              driver,axis="Z",segments=10)
    volume("Electrical service access latch",-.234,-.11,2.885,2.909,.961,1.001,steel)

    flat_text=(0,0,0 if sign>0 else math.pi)
    for x,unit,scale in ((-.403,"KM/H",("0","20","40","60")),(-.271,"BAR",("0","2","4","6"))):
        y=sign*3.164
        lathe("Analog gauge polished ring",(x,y,1.506),[(0,.052),(.012,.053),(.016,.048)],
            steel,driver,axis="Z",segments=28)
        lathe("Black screen-printed gauge face",(x,y,1.523),[(0,.045),(.002,.045)],
            black,driver,axis="Z",segments=28)
        for i in range(19):
            a=math.radians(226-15*i)
            cx,cy=math.cos(a)*sign,math.sin(a)*sign
            gage_r=.036 if i%6==0 else .0395
            rod("Instrument tick graduation",(x+cx*gage_r,y+cy*gage_r,1.5268),
                (x+cx*.043,y+cy*.043,1.5268),.0016 if i%6==0 else .00085,gauge_ink,driver)
            if i%6==0:
                type_mesh("Gauge numeric mark",scale[i//6],(x+cx*.028,y+cy*.028,1.527),.0104,
                          gauge_ink,driver,flat_text)
        type_mesh("Gauge engineering units",unit,(x,y-.014*sign,1.527),.0092,gauge_ink,driver,flat_text)
        rod("Analog instrument pointer",(x,y,1.528),(x+.017*sign,y+.028*sign,1.528),
            .0034,stop_red,driver)
        lathe("Instrument pointer spindle",(x,y,1.5267),[(0,.0054),(.005,.0054)],
            steel,driver,axis="Z",segments=14)
    volume("Low set driver route monitor surround",-.164,.185,3.047,3.277,1.505,1.530,rubber)
    volume("Recessed backlit driver route monitor",-.142,.161,3.062,3.261,1.525,1.532,pcb)
    rotation=flat_text
    for title,y,size in (("LINE 08",3.210,.044),("TERRACE",3.156,.037),("DOORS  /  SAFE",3.103,.025)):
        type_mesh("Driver status display",title,(.01,y*sign,1.533),size,black,driver,rotation)
    for x,y,status in ((.236,3.225,pcb),(.294,3.225,amber),(.352,3.225,gauge_ink),
                       (.236,3.134,gauge_ink),(.294,3.134,amber)):
        volume("Flush cab switch surround",x-.025,x+.025,y-.021,y+.021,1.508,1.521,steel)
        volume("Short knurled function switch",x-.018,x+.018,y-.013,y+.013,1.520,1.535,teal)
        volume("Recessed function switch lamp",x-.012,x+.012,y-.008,y+.008,1.534,1.536,status)
    for title,x,y,size in (("SPEED",-.404,3.095,.018),("BRAKE",-.271,3.095,.018),
                          ("DOORS",.236,3.263,.014),("LAMP",.294,3.263,.013),("CALL",.352,3.263,.013),
                          ("STOP",-.459,2.953,.017),("MASTER",.397,3.101,.017)):
        type_mesh("Cab control identification",title,(x,y*sign,1.514),size,gauge_ink,driver,rotation)
    volume("Traction lever gate surround",.329,.480,2.955,3.091,1.508,1.523,plate)
    volume("Dark traction lever quadrant",.381,.433,2.967,3.077,1.519,1.525,rubber)
    for x in (.348,.456):
        for y in (2.971,3.069):
            lathe("Quadrant plate countersunk fixing",(x,sign*y,1.521),[(0,.009),(.004,.009)],
                steel,driver,axis="Z",segments=10)
    rod("Master traction controller stem",(.405,sign*3.037,1.526),(.446,sign*2.986,1.668),.033,steel,driver)
    volume("Master traction control T-handle metal core",.372,.534,2.966,3.008,1.648,1.690,plate)
    volume("Inlaid grip left on assembly",.375,.423,2.960,3.015,1.646,1.699,rubber,.004)
    volume("Inlaid grip right on assembly",.475,.530,2.960,3.015,1.646,1.699,rubber,.004)
    lathe("Emergency shutoff collar",(-.461,sign*2.982,1.510),[(0,.031),(.007,.031)],
        safety,driver,axis="Z",segments=18)
    lathe("Emergency rotary cut-off",(-.461,sign*2.982,1.514),
        [(0,.019),(.029,.019),(.030,.025),(.038,.025),(.043,.021)],
        stop_red,driver,axis="Z",segments=20)
    volume("Raised control intercom speaker",-.295,-.055,3.319,3.389,1.494,1.522,black)
    for x in (-.273,-.242,-.211,-.180,-.149,-.118,-.087):
        volume("Machined intercom grille",x-.005,x+.005,3.323,3.381,1.520,1.523,steel)
    volume("Driver footwell mat",-.452,.476,2.506,2.898,.600,.617,rubber)
    for x in (-.244,.254):
        volume("Ribbed foot pedal",x-.037,x+.037,2.775,2.841,.614,.659,plate)
        for y in (2.783,2.807,2.830):
            volume("Pedal traction stripe",x-.028,x+.029,y-.004,y+.004,.657,.661,steel)

    x=.06
    y=2.515
    lathe("Cab chair swiveling base",(x,sign*y,.601),[(0,.147),(.028,.15),(.06,.107),
        (.25,.067),(.334,.073),(.352,.103)],plate,driver,axis="Z",segments=20)
    volume("Driver chair seat pan",x-.232,x+.232,y-.269,y+.229,.925,.987,plate)
    volume("Driver chair sculpted seat",x-.225,x+.225,y-.263,y+.217,.972,1.072,seat,.030)
    volume("Driver chair back carrier",x-.131,x+.13,y-.258,y-.221,.985,1.493,plate)
    volume("Driver chair upholstery back",x-.208,x+.209,y-.231,y-.159,1.043,1.477,seat,.023)
    volume("Driver chair head cushion",x-.162,x+.162,y-.242,y-.168,1.459,1.616,seat,.018)
    for x in (-.185,.305):
        rod("Driver chair armrest upright",(x,sign*(y-.159),.995),(x,sign*(y-.159),1.272),
            .025,steel,driver)
        volume("Driver arm pad",x-.034,x+.034,y-.168,y+.076,1.259,1.302,black,.008)

    # Fare equipment is reachable from the aisle beside the driver's area.
    volume("Compact fare pedestal",-.953,-.818,2.63,2.793,.605,1.374,plate)
    volume("Contactless fare reader base",-.995,-.778,2.581,2.842,1.342,1.496,teal,.006)
    volume("Contactless payment touch area",-.953,-.824,2.619,2.797,1.485,1.501,black)
    type_mesh("Fare validator glyph","TAP",(-.892,sign*2.702,1.504),.042,gauge_ink,driver,rotation)
    volume("Fare validation lamp",-.948,-.828,2.808,2.820,1.494,1.502,pcb)
    volume("Sealed fire and emergency cabinet",.927,1.193,2.878,3.135,.598,1.145,teal)
    volume("Cab emergency compartment grip",.889,.927,2.936,3.075,.945,.984,steel)
    volume("Fire equipment label plate",.899,.927,2.940,3.117,1.049,1.103,stop_red)


for end in (-1,1):
    add_driver_station(end)

add_cab_safety_equipment(driver, mesh, box, lathe, rod, bevel, stop_red, rubber, steel, plate, trim, safety)

# Thin folded steel jambs and raised glazing gaskets carry the wraparound
# glass visually while leaving each parked driver's wiper within one screen.
joinery=collection("Glazing posts and exterior panel joints",asset)
add_side_glazing(joinery,section,mesh,box,lathe,rubber,plate,steel)
for end_side in (-1,1):
    fitted = set(joinery.objects) | set(cab.objects)
    for z0,z1 in ((1.445,2.553),(4.391,5.731)):
        lower_y=section(z0)[1]
        upper_y=section(z1)[1]
        for x in (-.662,.662):
            bar("Full-height squared cab windscreen stile",(x,end_side*(lower_y+.001),z0),
                (x,end_side*(upper_y+.001),z1),.060,black,joinery)
            bar("Pressed metal cab mullion trim",(x+.016,end_side*(lower_y+.017),z0+.027),
                (x+.016,end_side*(upper_y+.017),z1-.024),.021,outer_trim,joinery)
            for height in (z0+.079,z1-.077):
                y=min(3.583,section(height)[1]+.020)*end_side
                lathe("Windscreen mullion countersunk stud",(x-.013,y,height),
                    [(-.004,.007),(.004,.007)],steel,joinery,axis="Y",segments=8)
        ylo,yhi=sorted((end_side*(lower_y-.002),end_side*(lower_y+.023)))
        box("Long folded windshield sill",(-1.097,1.097,ylo,yhi,z0-.008,z0+.018),plate,joinery)

    y0,y1=sorted((end_side*3.527,end_side*3.585))
    box("Upper route-sign rain brow",(-.854,.854,y0,y1,5.948,5.995),
        plate,joinery)
    y0,y1=sorted((end_side*3.542,end_side*3.585))
    box("Pressed upper fascia sign plinth",(-.811,.811,y0,y1,5.737,5.958),
        black,joinery)
    y0,y1=sorted((end_side*3.579,end_side*3.596))
    x1,x2=sorted((end_side*.311,end_side*.753))
    box("Route number inset plaque",(x1,x2,y0,y1,5.758,5.935),cream,joinery)
    text_x=end_side*.534
    plaque("High-visibility 08 route number","08",(text_x,end_side*3.598,5.846),
        size=.181,front=end_side>0,material_value=black)
    plaque("Terrace headsign lettering","TERRACE",(-.231*end_side,end_side*3.594,5.841),
        size=.139,front=end_side>0,material_value=amber)
    for x in (-.783,.783):
        lathe("Route surround hardware",(x,end_side*3.585,5.785),
            [(-.004,.012),(.004,.012)],steel,joinery,axis="Y",segments=8)

    # A framed enamel route board sits in the upper apron, above the ivory belt.
    # Its two stop dots and gold rule remain visible from a station balcony.
    y0,y1=sorted((end_side*3.564,end_side*3.585))
    box("Satin frame for interdeck destination board",(-.94,.94,y0,y1,3.805,4.086),
        trim,joinery)
    y0,y1=sorted((end_side*3.581,end_side*3.590))
    box("Jade enamel interdeck destination board",(-.924,.924,y0,y1,3.819,4.072),
        teal,joinery)
    type_mesh("Interdeck terminus inscription","TERRACE / OLD COURT",
        (0,end_side*3.593,3.973),.152,label,joinery,(math.pi/2,0,math.pi if end_side>0 else 0))
    y0,y1=sorted((end_side*3.590,end_side*3.594))
    box("Two termini service line",(-.695,.695,y0,y1,3.866,3.873),safety,joinery)
    for x in (-.695,.695):
        lathe("Terminus stop mark",(x,end_side*3.594,3.870),
            [(-.002,.014),(.002,.014)],safety,joinery,axis="Y",segments=12)
    for x in (-.892,.892):
        lathe("Route board fixing",(x,end_side*3.591,3.943),
            [(-.003,.011),(.003,.011)],steel,joinery,axis="Y",segments=8)

    y0,y1=sorted((end_side*3.578,end_side*3.592))
    box("Pressed lower fleet number mounting plate",(-.169,.169,y0,y1,1.045,1.243),
        black,joinery)
    plaque("Pressed fleet number ceramics","08",(0,end_side*3.594,1.146),
        size=.154,front=end_side>0,material_value=label)
    for x in (-.143,.143):
        lathe("Fleet plate fixing",(x,end_side*3.593,1.116),[(-.003,.009),(.003,.009)],
            steel,joinery,axis="Y",segments=8)

    fit_cab_equipment((set(joinery.objects) | set(cab.objects))-fitted,end_side)

for side in (-1,1):
    xa,xb=sorted((side*1.348,side*1.374))
    for z0,z1 in ((1.432,2.554),(4.388,5.757)):
        for y in (-2.473,-1.447,1.447,2.473):
            box("Pressed exterior glazing post",(xa,xb,y-.024,y+.024,z0,z1),
                plate,joinery)
            for height in (z0+.072,z1-.069):
                lathe("Post captive rivet",(side*1.375,y,height),
                    [(-.003,.008),(.003,.008)],plate,joinery,segments=8)
    for y in (-2.765,2.765):
        box("Flanged service hatch cut line",(xa,xb,y-.190,y+.190,.755,1.083),
            enamel_deep,joinery)
        xx0,xx1=sorted((side*1.368,side*1.378))
        box("Separate pressed access hatch",(xx0,xx1,y-.174,y+.174,.770,1.069),
            enamel,joinery)
        for zz in (.794,1.045):
            for yy in (y-.145,y+.145):
                lathe("Flush Dzus body access fastener",(side*1.378,yy,zz),
                    [(-.002,.009),(.002,.009)],plate,joinery,segments=8)
        box("Service hatch recessed latch",(xx0,xx1,y-.064,y+.067,.809,.84),
            plate,joinery)
    for y in (-3.057,3.057):
        for height in (.733,1.185,3.693,4.193):
            lathe("Column of rivets at frame seam",(side*1.362,y,height),
                [(-.004,.009),(.004,.009)],enamel_deep,joinery,segments=8)
        for za,zb in ((.72,1.214),(3.651,4.307)):
            box("Pressed panel junction",(xa,xb,y-.013,y+.013,za,zb),enamel_deep,joinery)

    # Large removable side route sign lives in the first structural belt and
    # does not cross the operating doors or add a livery-wide surface.
    ya,yb=(-2.432,-.838) if side<0 else (.838,2.432)
    xx0,xx1=sorted((side*1.361,side*1.387))
    box("Boarded side service destination surround",(xx0,xx1,ya,yb,2.823,3.174),
        black,joinery)
    xx0,xx1=sorted((side*1.384,side*1.391))
    box("Cream enamel side service plate",(xx0,xx1,ya+.025,yb-.025,2.851,3.149),
        cream,joinery)
    rotate=(math.pi/2,0,side*math.pi/2)
    name_y=(ya+yb)/2
    type_mesh("Side destination plate lettering","08  TERRACE",(side*1.393,name_y,3.062),
        .138,black,joinery,rotate)
    type_mesh("Side line and neighborhood","OLD COURT",(side*1.393,name_y,2.929),
        .086,teal,joinery,rotate)
    for yy in (ya+.059,yb-.059):
        for height in (2.875,3.127):
            lathe("Service placard frame fixings",(side*1.392,yy,height),
                [(-.002,.009),(.002,.009)],plate,joinery,segments=8)



# High-voltage feed and compact one-arm pantograph. The wire interface is the
# top of the full-width graphite shoe, exactly as in the original envelope.
electrical=collection("Pantograph, insulators and HV equipment",asset)
isolator=material("Glazed russet ceramic", "965D40", metallic=.16,roughness=.36)
copper=material("Copper HV connectors", "B47B4B", metallic=.67,roughness=.36)
roof_steel=material("Exposed roof mounting steel", "626568", metallic=.62, roughness=.48)
zinc=material("Zinc-coated ventilation steel", "A1AAA7", metallic=.77, roughness=.46)
for y in (-1.83,1.83):
    # Two folded covers flank a sunken ventilation grille. Each side cover
    # turns down into the opening and ends with a small drip flange.
    for sign in (-1,1):
        hood=[(sign*x,z) for x,z in ((.354,6.265),(.354,6.296),
            (.511,6.296),(.530,6.279),(.530,6.202),(.540,6.202),
            (.540,6.198),(.526,6.198),(.526,6.278),(.509,6.292),(.358,6.292),(.358,6.265))]
        extrude_section("Folded air exchanger side hood","Y",y-.57,y+.57,hood,zinc,roof)
    for a,b in ((y-.57,y-.420),(y+.420,y+.57)):
        box("Air exchanger header",(-.354,.354,a,b,6.198,6.294),zinc,roof)
    box("Ventilation grille shadow well",(-.357,.357,y-.423,y+.423,6.207,6.215),black,roof)
    for i in range(9):
        a=y-.390+i*.090
        blade=[(a+dy,z) for dy,z in ((-.022,6.244),(.022,6.289),(.022,6.299),
                (.018,6.299),(.018,6.291),(-.025,6.247))]
        extrude_section("Pressed roof cooling louvre","X",-.359,.359,blade,zinc,roof)
    for x in (-.47,.47):
        box("Air exchanger bolted runner",(x-.013,x+.013,y-.606,y+.606,6.172,6.212),steel,roof)

box("Pantograph earthed frame",(-.428,.428,-.69,.68,6.170,6.218),roof_steel,electrical)
for x in (-.302,.302):
    for y in (-.55,.52):
        lathe("Ribbed ceramic isolator",(x,y,6.207),
            [(0,.056),(.016,.061),(.026,.047),(.036,.056),(.046,.041),(.056,.051),(.066,.033),(.078,.032)],
            isolator,electrical,axis="Z",segments=18)
        lathe("Isolator retaining washer",(x,y,6.279),[(0,.039),(.008,.039)],copper,electrical,axis="Z",segments=14)
    bar("Pantograph base frame long member",(x,-.566,6.293),(x,.536,6.293),.043,plate,electrical)
bar("Pantograph lower pivot tube",(-.34,-.468,6.317),(.34,-.468,6.317),.061,steel,electrical)
for x in (-.142,.142):
    bar("Pantograph main arm",(x,-.468,6.32),(x,.295,6.466),.042,plate,electrical)
    bar("Head return arm",(x,.295,6.465),(x,-.094,6.533),.039,plate,electrical)
    rod("Parallel collector stabilizer",
        (x,-.374,6.315),(x,-.118,6.519),.024,steel,electrical)
    rod("Pneumatic lift cylinder barrel",(x,-.52,6.293),(x,-.21,6.343),.049,black,electrical)
    rod("Pneumatic lift piston",(x,-.21,6.343),(x,-.069,6.394),.025,steel,electrical)
    for y,z in ((-.467,6.316),(.295,6.466)):
        lathe("Pinned pantograph knee",(x,y,z),[(-.031,.033),(.030,.033)],
              steel,electrical,segments=14)
bar("Upper pantograph collector beam",(-.366,-.103,6.538),(.366,-.103,6.538),.044,plate,electrical)
box("Carbon contact shoe",(-.387,.387,-.139,-.071,6.552,6.580),rubber,electrical)
for x in (-.389,.389):
    bar("Bevelled copper collector horn",(x,-.106,6.547),(x*1.22,-.105,6.516),.025,copper,electrical)

box("HV breaker enclosure",( .523, .902,.344,1.076,6.173,6.324),plate,electrical)
box("Gasketed HV inspection cover",(.557,.864,.389,1.031,6.319,6.342),cream,electrical)
for x in (.566,.855):
    for y in (.413,1.005):
        lathe("Inspection fastener",(x,y,6.341),[(0,.015),(.008,.015)],
              steel,electrical,axis="Z",segments=8)
for x,y in ((.702,.281),(.72,-.775)):
    lathe("Roof feed-through insulator",(x,y,6.177),[(0,.065),(.033,.061),(.048,.045),(.065,.051),(.080,.035),(.098,.034)],
          isolator,electrical,axis="Z",segments=16)
    lathe("Feed-through connector",(x,y,6.275),[(0,.032),(.027,.027)],
          copper,electrical,axis="Z",segments=14)


def conduit(name, coords, diameter, material_value):
    data=bpy.data.curves.new(name,"CURVE")
    data.dimensions="3D"
    data.resolution_u=8
    data.bevel_resolution=2
    data.bevel_depth=diameter*.5
    spline=data.splines.new("BEZIER")
    spline.bezier_points.add(len(coords)-1)
    for node,point in zip(spline.bezier_points,coords):
        node.co=point
        node.handle_left_type="AUTO"
        node.handle_right_type="AUTO"
    data.materials.append(material_value)
    obj=bpy.data.objects.new(name,data)
    electrical.objects.link(obj)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active=obj
    bpy.ops.object.convert(target="MESH")


conduit("Insulated flexible pantograph braid",
    ((.31,.37,6.294),(.425,.28,6.329),(.49,.205,6.325),(.612,.216,6.304),(.7,.28,6.296)),.032,rubber)
conduit("Roof service conduit",
    ((.899,.67,6.244),(.973,.44,6.237),(.926,-.25,6.219),(.905,-.7,6.216),(.766,-.83,6.256),(.719,-.775,6.292)),.035,black)
for y in (-.59,-.109,.412):
    x=.915 if y<0 else .954
    box("Conduit clamp and seat",(x-.025,x+.027,y-.021,y+.021,6.178,6.251),steel,electrical)
box("Line fuse cabinet",(-.872,-.511,-.98,-.379,6.176,6.302),plate,electrical)
box("Safety yellow cabinet latch",(-.762,-.636,-.674,-.646,6.302,6.319),safety,electrical)
for y in (-.858,-.813,-.768,-.723,-.581,-.536,-.491):
    box("Fuse enclosure vent",(-.805,-.578,y-.01,y+.01,6.300,6.305),black,electrical)


apply_finishes(asset)
apply_service_wear(asset)

# Use the industrial connector's world-aligned, Kuwahara-filtered panorama.
# Match the cooler satin trim to its retaining ring and let the painted shell
# carry a softer coating reflection. All use the portable PBR maps as fallback.
exterior_paint = bpy.data.materials["Stoa Transit • pressed metallic exterior"]
scene["worldSpecFinishes"] = {"version": 1, "finishes": {
    "coachwork": {"reflection": .95, "coatingResponse": .10},
}}
for painted in (enamel, exterior_paint):
    painted["worldSpecSurface"] = {"finish": "coachwork"}
for finish, strength, tint in (
    (exterior_paint, .61, (.96, 1.01, 1.06)),
    (enamel, .61, (.96, 1.01, 1.06)),
    (outer_trim, .93, (.95, 1.02, 1.08)),
    (zinc, .78, (.95, 1.02, 1.08)),
):
    finish["worldSpecPaintedReflection"] = True
    finish["materialSpec"] = {"broadReflectionBands": True, "live": [{
        "id": "virtualSky",
        "arguments": {key: {"value": value} for key, value in
                      zip(("intensity", "red", "green", "blue"), (strength, *tint))},
    }]}

views = create_studio()
scene.render.resolution_x = 1240
scene.render.resolution_y = 930
scene.view_settings.exposure = .58
if scene.render.engine == "BLENDER_EEVEE_NEXT":
    scene.eevee.shadow_pool_size = '1024'
views["hero"].location = (-13.3,14.7,6.15)
views["hero"].rotation_euler = (Vector((0,0,3.11))-views["hero"].location).to_track_quat("-Z","Y").to_euler()
views["hero"].data.lens = 61
views["opposite"].location = (13.9,-14.5,5.1)
views["opposite"].rotation_euler = (Vector((0,0,3.15))-views["opposite"].location).to_track_quat("-Z","Y").to_euler()
views["opposite"].data.lens = 61
views["side"].data.ortho_scale = 9.75
studio = next(iter(views["hero"].users_collection))
views["door-gear"] = camera(studio,"08 / Terrace motor and roller assembly",(-4.42,1.59,5.965),(-1.35,1.20,5.627),lens=37)
views["door-guides"] = camera(studio,"11 / Sill guide and door seals",(-3.71,-1.0,4.55),(-1.35,-1.42,3.74),lens=41)
views["wipers"] = camera(studio,"09 / Cab windshield",(-2.34,7.73,2.19),(0,3.52,1.591),lens=63)
views["roof-gear"] = camera(studio,"10 / Pantograph and service feed",(3.22,3.05,8.5),(0,0,6.23),lens=44)
area(studio,"Small equipment fill",(-3.6,2.4,7.1),(-.7,.2,5.55),65,2.4,(1.0,.91,.80))
views["driver"] = camera(studio,"12 / Driver console",(-.465,2.45,1.972),(.07,3.167,1.475),lens=26)
views["extinguisher"] = camera(studio,"18 / Mounted emergency equipment",(.876,2.000,1.139),(1.045,2.82,.912),lens=35)
views["first-aid"] = camera(studio,"19 / Cab first-aid satchel",(.943,2.426,.767),(1.051,2.818,.718),lens=41)
views["street"] = camera(studio,"13 / Street deck from the rear",(-.217,-2.27,2.16),(.045,2.13,1.58),lens=24)
views["terrace"] = camera(studio,"14 / Terrace deck from the rear",(-.114,-2.72,5.22),(.07,2.21,4.53),lens=25)
views["stairs"] = camera(studio,"15 / Full stair flight",(.942,-1.465,1.320),(.861,1.39,2.65),lens=20)
views["upper-stair"] = camera(studio,"16 / Upper stairwell guard and landing",(-.213,.84,5.29),(.854,1.56,3.25),lens=23)
views["underframe"] = camera(studio,"17 / Outboard bogie and disc brakes",(2.93,3.30,.216),(.679,2.63,.305),lens=57)
for floor_light,head in ((.08,3.24),(3.50,5.76)):
    for y in (-2.43,-.991,.73,2.29):
        area(studio,"Bounced warm saloon light",(-.369,y,head),(-.06,y,floor_light+.15),
            34,1.25,(1.0,.93,.80))
        if y<0 or floor_light>1:
            area(studio,"Secondary interior fill",(.811,y,head),(.761,y,floor_light+.18),
                18,.99,(.84,.95,1.0))
area(studio,"Bogie reflection fill",(2.96,2.61,.44),(.675,2.58,.32),22,1.3,(1,.92,.80))
area(studio,"Stair flight fill",(.759,1.17,4.98),(.985,.19,2.10),29,.87,(1.0,.9,.81))
area(studio,"Cab instrument fill",(-.43,2.769,2.498),(.131,3.145,1.552),19,1.1,(1.0,.94,.84))
scene.camera = views["hero"]

bpy.context.preferences.filepaths.save_version=0
source = OUTPUT / ("stoa-08-ultra-closed.blend" if args.closed else "stoa-08-ultra.blend")
view_names = {tag: obj.name for tag,obj in views.items()}
scene.frame_set(31 if args.closed else 1)
bpy.ops.wm.save_as_mainfile(filepath=str(source))
if not args.closed:
    for part in asset.children:
        opaque = [obj for obj in part.objects if obj.type == "MESH"
                  and obj.parent is None and window not in obj.data.materials[:]]
        if not opaque:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        bpy.context.view_layer.objects.active = opaque[0]
        for obj in opaque:
            obj.select_set(True)
        bpy.ops.object.convert(target="MESH")
        if len(opaque) > 1:
            bpy.ops.object.join()
        bpy.context.object.name = part.name
        bpy.context.object.data.name = part.name
    bpy.ops.object.select_all(action="DESELECT")
    for obj in asset.all_objects:
        obj.select_set(True)
    exported = OUTPUT / "stoa-08-ultra.glb"
    bpy.ops.export_scene.gltf(filepath=str(exported),export_format="GLB",
        use_selection=True,export_apply=True,export_yup=True,export_lights=False,
        export_cameras=False,export_animations=True,export_animation_mode="SCENE",
        export_anim_scene_split_object=False,export_anim_slide_to_zero=True,
        export_texcoords=True)
    publish_export(exported)
if not args.no_render:
    bpy.ops.wm.open_mainfile(filepath=str(source))
    views = {tag:bpy.data.objects[name] for tag,name in view_names.items()}
    render_views(views,OUTPUT/("travel" if args.closed else "renders"),args.views)



