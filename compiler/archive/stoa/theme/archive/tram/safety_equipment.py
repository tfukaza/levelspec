"""Mounted emergency equipment for both Stoa cabs, authored in vessel-local meters."""
import math
from pathlib import Path

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree


def fitted_canvas_pouch(group):
    directory = Path(__file__).parent
    bpy.ops.import_scene.gltf(filepath=str(directory/"stoa-first-aid-pouch.tripo.glb"))
    bag, = [obj for obj in bpy.context.selected_objects if obj.type == "MESH"]
    bag.name = "First-aid satchel • Tripo folded canvas and sewn carry handle"
    for collection in list(bag.users_collection):
        collection.objects.unlink(bag)
    group.objects.link(bag)
    # The generated flap faces source +X. Orient it toward the aisle and scale
    # the untouched topology to a compact 210 × 82 × 183 mm vehicle kit.
    orient = Matrix.Rotation(-math.pi/2,4,"Z") @ bag.matrix_world
    coords = [orient @ vertex.co for vertex in bag.data.vertices]
    low = Vector(tuple(min(v[axis] for v in coords) for axis in range(3)))
    high = Vector(tuple(max(v[axis] for v in coords) for axis in range(3)))
    scale = Matrix.Diagonal(Vector(tuple(s/(hi-lo) for s,lo,hi in zip((.210,.082,.183),low,high))+(1,)))
    placement = Matrix.Translation((0,.022,-.123)) @ scale @ Matrix.Translation(-(high+low)/2) @ orient
    bag.data.transform(placement)
    bag.matrix_world=Matrix.Identity(4)
    bag.data.update()

    duck = bpy.data.materials.new("Olive cotton duck • woven emergency satchel")
    duck.use_nodes=True
    shader=duck.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value=(.113,.124,.056,1)
    shader.inputs["Roughness"].default_value=.86
    tex=duck.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image=bpy.data.images.load(str(directory/"safety-canvas-normal.png"))
    tex.image.colorspace_settings.name="Non-Color"
    tex.image.pack()
    normal=duck.node_tree.nodes.new("ShaderNodeNormalMap")
    normal.inputs["Strength"].default_value=.54
    duck.node_tree.links.new(tex.outputs["Color"],normal.inputs["Color"])
    duck.node_tree.links.new(normal.outputs["Normal"],shader.inputs["Normal"])
    bag.data.materials.clear()
    bag.data.materials.append(duck)
    for loop in bag.data.uv_layers.active.data:
        loop.uv *= 5
    return BVHTree.FromPolygons([v.co for v in bag.data.vertices],
                                [tuple(p.vertices) for p in bag.data.polygons], all_triangles=True)


def add_cab_safety_equipment(group, mesh, box, lathe, rod, bevel, red, rubber, steel, casting, brass, safety):
    # Build in vessel-local meters. The mirrored cab uses linked mesh data rotated
    # into position, keeping its gauge artwork and service lettering right-reading.
    existing = set(group.objects)
    label = bpy.data.materials.new("Transit safety label and pressure dial")
    label.use_nodes = True
    shader = label.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .50
    atlas = label.node_tree.nodes.new("ShaderNodeTexImage")
    atlas.image = bpy.data.images.load(str(Path(__file__).with_name("safety-markings.png")))
    atlas.image.pack()
    label.node_tree.links.new(atlas.outputs["Color"], shader.inputs["Base Color"])

    def shell(name, origin, profile, finish, segments=32, axis="Z"):
        return lathe(name, origin, profile, finish, group, segments=segments, axis=axis)

    def block(name, bounds, finish, edge=.001):
        return box(name, bounds, finish, group, edge)

    def printed(name, vertices, faces, coordinates, smooth=False, finish=label):
        obj = mesh(name, vertices, faces, finish, group, smooth=smooth)
        uv = obj.data.uv_layers.new(name="Finish UV")
        for loop in obj.data.loops:
            u, v = coordinates[loop.vertex_index]
            uv.data[loop.index].uv = (u / 512, 1 - v / 512)

    def pressing(name, outline, y0, y1, finish):
        n = len(outline)
        vertices = [(x,y,z) for y in (y0,y1) for x,z in outline]
        faces = [tuple(reversed(range(n))), tuple(range(n,2*n))]
        faces.extend((i,(i+1)%n,n+(i+1)%n,n+i) for i in range(n))
        obj = mesh(name, vertices, faces, finish, group)
        bevel(obj,.0009)

    def bent_tube(name, points, radius, finish, closed=False):
        data = bpy.data.curves.new(name, "CURVE")
        data.dimensions = "3D"
        data.resolution_u = 6
        data.bevel_resolution = 2
        data.bevel_depth = radius
        data.use_fill_caps = True
        spline = data.splines.new("BEZIER")
        spline.bezier_points.add(len(points)-1)
        spline.use_cyclic_u = closed
        for point, xyz in zip(spline.bezier_points, points):
            point.co = xyz
            point.handle_left_type = point.handle_right_type = "AUTO"
        curve = bpy.data.objects.new(name, data)
        group.objects.link(curve)
        curve.data.materials.append(finish)
        evaluated = curve.evaluated_get(bpy.context.evaluated_depsgraph_get())
        geometry = bpy.data.meshes.new_from_object(evaluated)
        bpy.data.objects.remove(curve,do_unlink=True)
        bpy.data.curves.remove(data)
        group.objects.link(bpy.data.objects.new(name,geometry))

    shell("Powder bottle • deep-drawn steel pressure vessel",(0,0,0),[
        (.006,.034),(.007,.044),(.010,.0495),(.015,.053),(.023,.0546),
        (.032,.055),(.238,.055),(.250,.0547),(.261,.0525),(.271,.048),
        (.280,.0415),(.287,.033),(.292,.022),(.297,.015),(.306,.015),
    ],red,40)
    shell("Protected bottle foot",(0,0,0),[(.002,.045),(.003,.052),(.007,.054),(.015,.054),(.018,.052)],rubber)
    shell("Pressed circumferential bottle joint",(0,0,0),[(.040,.0549),(.041,.0555),(.043,.0556),(.044,.0549)],red,40)
    shell("Valve collar and neck ferrule",(0,0,0),[(.299,.015),(.301,.019),(.309,.019),(.311,.014)],steel)
    shell("Forged valve block",(0,0,0),[(.307,.014),(.310,.017),(.327,.017),(.331,.014)],brass,6)
    shell("Valve spindle boot",(0,0,0),[(.331,.008),(.341,.008),(.344,.006)],rubber,16)
    pressing("Load-bearing carry handle",[
        (-.019,.337),(.002,.337),(.018,.332),(.069,.322),(.071,.317),
        (.067,.314),(.019,.324),(.011,.326),(-.012,.329),
    ],-.008,.008,casting)
    pressing("Folded squeeze lever",[
        (-.024,.350),(-.018,.358),(-.005,.361),(.014,.363),(.064,.375),
        (.068,.375),(.069,.370),(.016,.355),(.003,.352),(-.010,.350),(-.018,.344),
    ],-.008,.008,red)
    for y in (-.008,.006):
        pressing("Bent lever cheek and pivot lug",[
            (-.022,.351),(-.013,.352),(-.010,.335),(-.014,.332),(-.021,.333),
        ],y,y+.002,red)
    shell("Handle pivot peened shaft",(-.016,0,.337),[(-.010,.003),(.009,.003),(.010,.0038)],steel,14,"Y")
    rod("Removable safety pin",(-.008,-.021,.345),(-.008,.012,.345),.0028,steel,group)
    bent_tube("Wire pull ring",[
        (-.008,-.021,.345),(-.018,-.025,.344),(-.025,-.026,.336),
        (-.020,-.026,.327),(-.010,-.024,.329),(-.004,-.022,.338),
    ],.0014,steel,True)
    bent_tube("Inspection seal tie",[
        (-.022,-.026,.334),(-.028,-.027,.332),(-.033,-.025,.326),
        (-.030,-.023,.320),(-.020,-.023,.328),
    ],.0008,safety,True)
    block("Tamper seal flag",(-.037,-.026,-.026,-.022,.306,.325),safety)

    shell("Hose outlet and crimp sleeve",(-.031,.002,.323),[(-.012,.008),(-.008,.009),(.019,.009)],brass,8,"X")
    bent_tube("Retained black discharge hose",[
        (-.041,.002,.323),(-.067,.008,.319),(-.084,.009,.291),(-.089,.004,.243),
        (-.085,-.008,.191),(-.073,-.014,.135),(-.067,-.015,.112),
    ],.0066,rubber)
    rod("Hose lower ferrule",(-.068,-.015,.116),(-.064,-.016,.099),.0155,steel,group)
    nozzle=shell("Stowed flared nozzle with recessed outlet",(0,0,0),[
        (0,.0064),(.008,.0066),(.022,.0092),(.028,.010),(.028,.0078),(.019,.0065)
    ],rubber,24)
    nozzle.location=(-.064,-.016,.100)
    nozzle.rotation_euler=Vector((.006,-.001,-.028)).to_track_quat("Z","Y").to_euler()
    block("Nozzle catch",(-.067,-.050,-.019,-.008,.081,.088),casting)

    # The cradle backplate lies flush against the cab equipment pedestal.
    block("Equipment pedestal mounting plate",(-.031,.031,.056,.068,.006,.243),casting,.002)
    block("Retaining cradle toe shelf",(-.043,.043,-.031,.067,-.001,.006),casting)
    for x in (-.035,.035):
        pressing("Gusseted folded cradle foot",[
            (x-.002,-.001),(x+.002,-.001),(x+.002,.029),(x-.002,.029),
        ],.026,.067,casting)
    for height in (.055,.213):
        shell("Cab plate mounting bolt",(0,.056,height),[(-.003,.005),(.002,.005)],steel,6,"Y")
    profile = [(-.009,.0558),(-.008,.0575),(.008,.0575),(.009,.0558)]
    shell("Over-center vehicle restraint band",(0,0,.086),profile,casting)
    block("Retaining strap toggle hinge",(.035,.049,-.044,-.036,.077,.085),steel,.0014)
    bent_tube("Over-center stainless wire bail",[(.034,-.046,.081),(.032,-.049,.092),
              (.035,-.050,.098),(.047,-.044,.098),(.049,-.043,.093),(.045,-.041,.083)],.00145,steel)
    pressing("Brass restraint release lever",[(.041,.079),(.046,.080),(.053,.100),
             (.051,.104),(.048,.102)],-.044,-.041,brass)

    # Printed decal follows the shoulder-free part of the vessel.
    vertices,uvs=[],[]
    slices=20
    for z, v in ((.106,472),(.259,0)):
        for i in range(slices+1):
            t=i/slices
            angle=(t-.5)*1.70
            vertices.append((.0556*math.sin(angle),-.0556*math.cos(angle),z))
            uvs.append((1+t*293,v+.5))
    faces=[(i,i+1,i+slices+2,i+slices+1) for i in range(slices)]
    printed("Conformal Stoa equipment label",vertices,faces,uvs,True)

    shell("Bourdon gauge stem",(0,-.021,.322),[(-.008,.006),(.009,.006)],brass,6,"Y")
    shell("Pressure indicator bezel",(0,-.031,.322),[
        (-.006,.0128),(-.005,.0144),(.002,.0144),(.004,.0121),
    ],steel,32,"Y")
    disc = [(0,-.0374,.322)]
    texcoords = [(405,112)]
    for i in range(32):
        angle=math.tau*i/32
        c,s=math.cos(angle),math.sin(angle)
        disc.append((.0125*c,-.0374,.322+.0125*s))
        texcoords.append((405+94*c,112-94*s))
    printed("Printed gauge scale and parked needle",disc,
            [(0,i+1,(i+1)%32+1) for i in range(32)],texcoords)

    surface=fitted_canvas_pouch(group)
    def cloth_depth(x,z):
        hit,_,_,_=surface.ray_cast((x,-.18,z),(0,1,0),.32)
        if hit is None:
            raise ValueError(f"First-aid fitting missed canvas at {x}, {z}")
        return hit.y

    # Project the embroidery onto the actual folds of the model. A planar
    # label would sink into the crests and hover over the valleys.
    verts,faces,uvs=[],[],[]
    nx,nz=22,15
    for row in range(nz+1):
        z=-.109+row/nz*.038
        for column in range(nx+1):
            x=(column/nx-.5)*.063
            verts.append((x,cloth_depth(x,z)-.0013,z))
            uvs.append((310.5+column/nx*191,391.5-row/nz*131))
            i=row*(nx+1)+column
            if row<nz and column<nx:
                faces.append((i,i+1,i+nx+2,i+nx+1))
    cloth_print=label.copy()
    cloth_print.name="Woven first-aid patch • matte cream embroidery"
    patch_shader=cloth_print.node_tree.nodes.get("Principled BSDF")
    patch_shader.inputs["Roughness"].default_value=.91
    printed("Embroidered first-aid patch on flap",verts,faces,uvs,True,cloth_print)
    # The bag hangs by its carry handle on one rolled central saddle. The
    # keeper curls in front of the handle so it cannot slide into the aisle.
    block("Cab first-aid carrier fixing plate",(-.019,.019,.059,.068,-.056,-.005),casting)
    for x in (-.007,.007):
        bent_tube("Cab first-aid brass saddle rail",[(x,.061,-.013),(x,.051,-.020),
                  (x,.035,-.0335),(x,.021,-.034),(x,.010,-.034),(x,.007,-.025)],.003,brass)
    rod("Rolled saddle retaining lip",(-.007,.007,-.025),(.007,.007,-.025),.006,brass,group)
    for z in (-.012,-.049):
        shell("Cab pouch carrier bolt",(0,.058,z),[(-.002,.004),(.002,.004)],steel,6,"Y")
    for x in (-.054,.054):
        z=-.116
        shell("Antique brass flap press stud",(x,cloth_depth(x,z),z),
              [(-.0028,.0042),(-.002,.005),(.0005,.005)],brass,20,"Y")

    bpy.context.view_layer.update()
    members = [obj for obj in group.objects if obj not in existing]
    forward = Matrix.Translation((1.052,2.810,.835))
    reverse = Matrix.Translation((1.052,-2.810,.835)) @ Matrix.Rotation(math.pi,4,"Z")
    for obj in members:
        local = obj.matrix_world.copy()
        copy = obj.copy()
        group.objects.link(copy)
        copy.matrix_world=reverse @ local
        obj.matrix_world=forward @ local
