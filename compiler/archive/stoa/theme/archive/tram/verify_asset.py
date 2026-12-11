"""Verify the shipped asset and both door endpoints from the exported GLB."""
import json
import math
import struct
import sys
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


DOORS = {f"{deck} deck door {side}"
         for deck in ("Street", "Terrace") for side in ("front", "rear")}


def geometry(assets):
    vertices, polygons = [], []
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in assets:
        if obj.type != "MESH":
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        start = len(vertices)
        vertices.extend(evaluated.matrix_world @ vertex.co for vertex in mesh.vertices)
        polygons.extend([start + index for index in polygon.vertices] for polygon in mesh.polygons)
        evaluated.to_mesh_clear()
    assert vertices and polygons, "No tram geometry"
    assert all(math.isfinite(v[axis]) for v in vertices for axis in range(3)), "Non-finite transform"
    bounds = [[limit(v[axis] for v in vertices) for axis in range(3)] for limit in (min,max)]
    assert bounds[0][0] >= -1.4002 and bounds[1][0] <= 1.4002, bounds
    assert bounds[0][1] >= -3.6002 and bounds[1][1] <= 3.6002, bounds
    assert bounds[0][2] >= 0.0348 and bounds[1][2] <= 6.5802, bounds
    assert bounds[1][2] > 5.9 and bounds[1][1] > 3.35, bounds
    return BVHTree.FromPolygons(vertices,polygons),bounds


def verify_cab_profiles(tree):
    # Probe bare body and glazing above and below both waist bands. These
    # setbacks distinguish a bowed center and turned cheek from a flat bevel.
    samples = 0
    for z in (.80,2.08,3.73,5.22):
        for end in (-1,1):
            for hand in (-1,1):
                depths = []
                for x in (0,.6,1,1.25,1.32):
                    hit,*_ = tree.ray_cast((hand*x,end*4,z),(0,-end,0),1.15)
                    assert hit is not None, ("missing cab surface",hand*x,end,z)
                    depths.append(end*hit.y)
                    samples += 1
                center, mid, outer, cheek, edge = depths
                assert .025 < center-mid < .060 and .05 < mid-outer < .10, (z,depths)
                assert outer-cheek > .11 and cheek-edge > .065, (z,depths)
    return samples


def verify_open():
    tree,bounds = geometry(bpy.context.scene.objects)
    supports = clearance = 0
    for floor in (0.08,3.50):
        for step_x in range(9):
            x = -1.39 + step_x*.10
            for y in (-1.2,-.8,-.4,0,.4,.8,1.2):
                hit,*_ = tree.ray_cast(Vector((x,y,floor+.12)),Vector((0,0,-1)),.20)
                assert hit is not None and abs(hit.z-floor)<=.023, ("unsupported threshold", x,y,floor,hit)
                supports += 1
        for step in range(16):
            y = -1.2 + step*.16
            for layer in range(13):
                z = floor+.18+.16*layer
                hit,*_ = tree.ray_cast(Vector((-1.45,y,z)),Vector((1,0,0)),.87)
                assert hit is None, ("blocked doorway",floor,y,z,hit)
                clearance += 1
    return {"boundsZUp": bounds,"doorwayRays": clearance,"thresholdSupportRays": supports,
            "roundedCabProfileRays":verify_cab_profiles(tree)}


def verify_glazing_charts():
    glass = bpy.data.materials["Neutral smoke safety glass"]
    panes = triangles = 0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or glass not in obj.data.materials[:]:
            continue
        panes += 1
        mesh = obj.data
        uvs = mesh.uv_layers.active.data
        mesh.calc_loop_triangles()
        for tri in mesh.loop_triangles:
            if mesh.materials[tri.material_index] != glass:
                continue
            a,b,c = (uvs[i].uv for i in tri.loops)
            u,v = b-a,c-a
            # UV0 unwraps 3.28 m across by 2.72 m up. The small area discrepancy
            # at a cab corner is the windshield's rake relative to vertical.
            area = .5*abs(u.x*v.y-u.y*v.x)*3.28*2.72
            assert .95 < area/tri.area < 1.05, (obj.name, area, tri.area)
            triangles += 1
    assert panes > 20 and triangles > 200
    return {"normalMappedPanes":panes, "glazingUVTriangles":triangles}


def verify_exported_finishes():
    # Match the right-hand front bogie hardware by exact assembly location.
    # These predicates use exported triangles and their imported split normals.
    obj=bpy.data.objects["Traction bogies and disc brakes"]
    mesh=obj.data
    transform=obj.matrix_world
    directions=transform.to_3x3().inverted_safe().transposed()
    vertices=[transform @ vertex.co for vertex in mesh.vertices]
    head_normals=set()
    head_triangles=rotor_triangles=tread_triangles=0
    for face in mesh.polygons:
        points=[vertices[index] for index in face.vertices]
        material=mesh.materials[face.material_index].name
        if all(
            min(abs(p.x-.529),abs(p.x-.619))<2e-5
            and abs(math.hypot(p.y-2.263,p.z-.295)-.244)<2e-5 for p in points
        ) and max(p.x for p in points)-min(p.x for p in points)>.089:
            assert "Brushed nickel" in material, ("rolling contact band",material)
            tread_triangles+=1
        if "Brushed nickel" in material and all(
            min(abs(p.x-.697),abs(p.x-.717))<2e-5
            and abs(math.hypot(p.y-2.332,p.z-.295)-.009)<2e-5 for p in points
        ) and max(p.x for p in points)-min(p.x for p in points)>.019:
            normals=[(directions @ mesh.corner_normals[idx].vector).normalized() for idx in face.loop_indices]
            assert all(n.dot(normals[0])>.99999 and abs(n.x)<.0001 for n in normals),face.index
            head_normals.add((round(normals[0].y,3),round(normals[0].z,3)))
            head_triangles+=1
        if "Heat-tinted brake rotor" in material and all(
            abs(p.x-.679)<2e-5 and .1579<math.hypot(p.y-2.263,p.z-.295)<.1821 for p in points
        ):
            normals=[(directions @ mesh.corner_normals[idx].vector).normalized() for idx in face.loop_indices]
            assert all(n.x>.99999 for n in normals),face.index
            # The disc texture is a 384 mm square. The pad sweeps concentric
            # rings, so this face must use the axle's centre and metric radius.
            for point, corner in zip(points, face.loop_indices):
                uv = mesh.uv_layers.active.data[corner].uv
                texture_radius = .384 * math.hypot(uv.x-.5, uv.y-.5)
                assert abs(texture_radius-math.hypot(point.y-2.263,point.z-.295)) < .0002, face.index
            rotor_triangles+=1
    assert head_triangles==12 and len(head_normals)==6,(head_triangles,len(head_normals))
    assert rotor_triangles==64,rotor_triangles
    assert tread_triangles==72,tread_triangles
    return {"flatBrakeBoltHeadFaces":len(head_normals),"flatRotorShoulderTriangles":rotor_triangles,
            "rolledTreadTriangles":tread_triangles}


def verify_stair():
    tree, _ = geometry(bpy.context.scene.objects)
    minimum_clearance = math.inf
    supports = 0
    headroom_rays=0
    nominal_step = (3.5-.08)/16
    for step in range(17):
        # Boarding floor, the fifteen fabricated treads, then the upper deck.
        y= -1.21 if step==0 else (.196*(step-.5)-.825 if step<16 else 2.38)
        z=.08+nominal_step*step
        for x in (.619,.852,1.092):
            hit,*_ = tree.ray_cast(Vector((x,y,z+.062)),Vector((0,0,-1)),.15)
            assert hit is not None and abs(hit.z-z)<.022, ("missing stair support",step,x,y,z,hit)
            supports += 1
            above,*_ = tree.ray_cast(Vector((x,y,z+.032)),Vector((0,0,1)),4)
            if above is not None:
                clearance=above.z-z
                assert clearance >= 1.80, ("stair headroom below expected",step,x,y,z,clearance)
                minimum_clearance=min(minimum_clearance,clearance)
            headroom_rays += 1
    assert math.isfinite(minimum_clearance)
    return {"stairSteps":16,"stairSupportRays":supports,"stairHeadroomRays":headroom_rays,
            "minSampledStairHeadroomM":round(minimum_clearance,3)}


def verify_closed(endpoints):
    for name,point in endpoints.items():
        obj=bpy.data.objects[name]
        assert len(obj.children) == 2, (name,[child.name for child in obj.children])
        x,y,z = point
        obj.location=(x,-z,y)
    bpy.context.view_layer.update()
    tree,_ = geometry(bpy.context.scene.objects)
    hits=0
    for floor in (0.08,3.50):
        for step in range(17):
            y = -1.2 + step*.15
            for layer in range(13):
                z = floor+.18+.16*layer
                hit,*_ = tree.ray_cast(Vector((-1.46,y,z)),Vector((1,0,0)),.29)
                assert hit is not None, ("gap in closed leaf",floor,y,z)
                hits+=1
    return {"closedDoorRays":hits}


def read_asset(path):
    data=path.read_bytes()
    magic,version,total,length,kind = struct.unpack_from("<4sIIII",data)
    assert magic==b"glTF" and version==2 and total==len(data) and kind==0x4e4f534a
    document=json.loads(data[20:20+length])
    triangles=sum(document["accessors"][primitive["indices"]]["count"]//3
        for mesh in document["meshes"] for primitive in mesh["primitives"])
    # Ultra includes the contoured passenger seats and both furnished cabs.
    assert 0 < triangles < 150_000 and len(data) < 12_000_000, (triangles,len(data))
    assert 0 < len(document.get("images",[])) <= 28
    hardware = {m["name"]: m for m in document["materials"]}
    for name in ("Brushed nickel", "Cast iron bogie frame", "Heat-tinted brake rotor"):
        material = hardware[name]
        pbr = material["pbrMetallicRoughness"]
        assert all(key in pbr for key in ("baseColorTexture", "metallicRoughnessTexture")), name
        assert "normalTexture" in material, name
    exterior = {name: m["extras"] for name, m in hardware.items()
                if m.get("extras", {}).get("worldSpecPaintedReflection") is True}
    assert set(exterior) == {"Stoa Transit • pressed metallic exterior", "Glazed vermilion enamel",
                             "Satin nickel exterior trim", "Zinc-coated ventilation steel"}, set(exterior)
    for name, extras in exterior.items():
        program = extras["materialSpec"]
        [operation] = program["live"]
        assert program["broadReflectionBands"] is True and operation["id"] == "virtualSky", name
        assert operation["arguments"]["intensity"]["value"] > 0, name
    glass = hardware["Neutral smoke safety glass"]
    assert glass["alphaMode"] == "BLEND" and 0 < glass["normalTexture"]["scale"] < 1
    library = document["scenes"][document.get("scene", 0)]["extras"]["worldSpecFinishes"]
    assert library["version"] == 1 and 0 < library["finishes"]["coachwork"]["reflection"] <= 1
    coated = {name for name, m in hardware.items()
              if m.get("extras", {}).get("worldSpecSurface") == {"finish": "coachwork"}}
    assert coated == {"Stoa Transit • pressed metallic exterior", "Glazed vermilion enamel"}, coated
    [animation] = document["animations"]
    assert animation["name"] == "DoorClose",animation["name"]

    def accessor(number,size):
        definition=document["accessors"][number]
        view=document["bufferViews"][definition["bufferView"]]
        assert definition["componentType"] == 5126
        start=28+length+view.get("byteOffset",0)+definition.get("byteOffset",0)
        stride=view.get("byteStride",4*size)
        return [struct.unpack_from("<"+"f"*size,data,start+stride*i) for i in range(definition["count"])]

    endpoints={}
    for channel in animation["channels"]:
        target=channel["target"]
        assert target["path"]=="translation"
        node=document["nodes"][target["node"]]
        sampler=animation["samplers"][channel["sampler"]]
        time=accessor(sampler["input"],1)
        values=accessor(sampler["output"],3)
        assert math.isclose(time[0][0],0,abs_tol=1e-5) and math.isclose(time[-1][0],1.25,abs_tol=1e-5)
        assert len(time)==len(values)
        assert all(math.isclose(a,b,abs_tol=1e-5) for a,b in zip(node["translation"],values[0]))
        assert math.isclose(values[0][0],-.038,abs_tol=1e-5)
        assert math.isclose(abs(values[0][2]),1.328,abs_tol=1e-5)
        assert all(abs(n)<1e-5 for n in values[-1])
        endpoints[node["name"]]=values[-1]
    assert set(endpoints)==DOORS,list(endpoints)
    return {"bytes":len(data),"meshTriangles":triangles,"materials":len(document["materials"]),
            "images":len(document.get("images",[])),"paintedReflectionMaterials":sorted(exterior),
            "doorClip":"DoorClose","doorClipSeconds":1.25,
            "animatedLeaves":sorted(endpoints)},endpoints


asset_path,report_path = map(Path,sys.argv[sys.argv.index("--")+1:])
report,endpoints=read_asset(asset_path)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(asset_path))
report.update(verify_open())
report.update(verify_stair())
report.update(verify_exported_finishes())
report.update(verify_glazing_charts())
report.update(verify_closed(endpoints))
report_path.write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
print(json.dumps(report))
