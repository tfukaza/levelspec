"""Survey Stoa's authored routes, opaque wall panels and equipment for maintenance marks."""
import json
import math
import subprocess
from xml.etree import ElementTree as ET


def vector(text):
    return [float(v) for v in text.split()]


def maintenance_inputs(root, city):
    # Dressed panels replace the visible brush while retaining its collision. Reject
    # other hidden brushes as decal hosts, since their faces may open into empty air.
    replaced = set()
    for panel in city.findall("procedural-wall"):
        x, y, z = vector(panel.get("position"))
        width, depth = float(panel.get("width")), float(panel.get("depth"))
        angle = math.radians(float(panel.get("heading", 0)))
        c, s = math.cos(angle), math.sin(angle)
        corners = [(x + u*c - v*s, y + u*s + v*c) for u in (0, width) for v in (0, depth)]
        low = [min(p[0] for p in corners), min(p[1] for p in corners), z]
        high = [max(p[0] for p in corners), max(p[1] for p in corners), z + float(panel.get("height"))]
        replaced.add(tuple(round(v, 3) for v in low + high))
    walls = []
    for box in root.findall("box"):
        if not box.get("id", "").startswith("brush-") or box.get("rotation"):
            continue
        p = vector(box.get("position"))
        size = [float(box.get(k, 0)) for k in ("width", "depth", "height")]
        if size[2] >= 1.2 and min(size[:2]) <= 1:
            high = [v + size[i] for i, v in enumerate(p)]
            if box.get("visible") != "false" or tuple(round(v, 3) for v in p + high) in replaced:
                walls.append(dict(id=box.get("id"), low=p, high=high))
    pipes, cabinets = [], []
    for obj in city:
        if obj.tag not in ("pipe-run", "utility-cabinet"):
            continue
        origin = vector(obj.get("position"))
        angle = math.radians(float(obj.get("heading", 0)))
        c, s = math.cos(angle), math.sin(angle)

        def turn(p):
            return [p[0]*c-p[1]*s, p[0]*s+p[1]*c, p[2]]

        if obj.tag == "pipe-run" and obj.get("supports") and obj.get("id", "").startswith("planter-service-"):
            points = [[v + origin[i] for i, v in enumerate(turn(vector(p)))] for p in obj.get("points").split(";")]
            supports = [turn(vector(p)) for p in obj.get("supports").split(";")]
            pipes.append(dict(id=obj.get("id"), points=points, supports=supports, radius=float(obj.get("radius", .055))))
        elif obj.tag == "utility-cabinet":
            cabinets.append(dict(position=origin, normal=turn([0, -1, 0])))
    return dict(walls=walls, pipes=pipes, cabinets=cabinets)


def native_source(root, city, cli):
    layout = maintenance_inputs(root, city)
    if not layout["pipes"]:
        return None
    stations = json.loads(subprocess.check_output(
        [cli, "city-maintenance"], input=json.dumps(layout), text=True,
    ))
    if not stations:
        return None
    source = ET.Element("architecture", {"version": "1", "id": "maintenance"})
    props = ET.SubElement(source, "city")
    for variant, station in enumerate(stations):
        mark = [x - y for x, y in zip(station["ink"], station["center"])]
        normal = station["normal"]
        ET.SubElement(props, "maintenance-station", {
            "id": station["pipe"], "position": " ".join(map(str, station["center"])),
            "heading": str(math.degrees(math.atan2(normal[0], -normal[1])) % 360),
            "radius": str(station["radius"]), "reach": str(station["reach"]),
            "mark-x": str(sum(a * b for a, b in zip(mark, station["right"]))),
            "mark-z": str(mark[2]), "variant": str(variant),
        })
    return source
