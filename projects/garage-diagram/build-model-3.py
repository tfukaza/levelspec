"""Build the garage's diagram-scale sedan companion in glTF Y-up meters."""

import json
import math
from pathlib import Path
import struct

DESTINATION = Path(__file__).with_name("model-3.glb")
HALF_LENGTH = 184.8 * 0.0254 / 2
HALF_WIDTH = 72.8 * 0.0254 / 2
ROOF_HEIGHT = 56.8 * 0.0254
WHEEL_RADIUS = 0.335
REAR_AXLE = -HALF_LENGTH + 38.6 * 0.0254
FRONT_AXLE = REAR_AXLE + 113.2 * 0.0254

# Linear PBR colors, metalness, and roughness.
FINISHES = {
    "Candy red paint": ([0.60, 0.023, 0.028], 0.23, 0.31),
    "Graphite trim": ([0.018, 0.022, 0.027], 0.12, 0.48),
    "Rubber": ([0.026, 0.032, 0.038], 0.0, 0.83),
    "Aero wheels": ([0.115, 0.139, 0.164], 0.55, 0.39),
    "Side and windshield glass": ([0.061, 0.097, 0.125], 0.22, 0.25),
    "Panoramic roof": ([0.018, 0.032, 0.046], 0.26, 0.24),
    "Tail lamp": ([0.66, 0.019, 0.024], 0.07, 0.33),
    "Head lamp": ([0.65, 0.77, 0.86], 0.17, 0.26),
    "Plate": ([0.44, 0.49, 0.54], 0.15, 0.62),
}
geometry = {key: [] for key in FINISHES}


def triangle(material, a, b, c):
    geometry[material].append((a, b, c))


def quad(material, a, b, c, d):
    triangle(material, a, b, c)
    triangle(material, a, c, d)


def bridge(behind, ahead, materials, reverse=False):
    for side, material in enumerate(materials):
        next_side = (side + 1) % len(behind)
        corners = behind[side], behind[next_side], ahead[next_side], ahead[side]
        quad(material, *corners[::-1] if reverse else corners)


def cap(ring, material, reverse=False):
    center = tuple(sum(point[axis] for point in ring) / len(ring) for axis in range(3))
    for p, q in zip(ring, ring[1:] + ring[:1]):
        triangle(material, center, q, p) if reverse else triangle(material, center, p, q)


# Y station, half-width at shoulder, crown height. The nose and deck taper in plan.
BODY = [
    (-HALF_LENGTH + .003, .68, .70),
    (-2.315, .77, .793),
    (-2.22, .85, .837),
    (-1.94, .894, .859),
    (-1.58, .920, .876),
    (-1.34, HALF_WIDTH, .887),
    (-.90, .916, .895),
    (-.20, .905, .896),
    (.45, .911, .884),
    (.87, .921, .858),
    (1.38, .917, .809),
    (1.65, .905, .77),
    (1.98, .865, .728),
    (2.20, .80, .674),
    (2.31, .720, .597),
    (HALF_LENGTH - .003, .66, .494),
]


def body_profile(y):
    for rear, front in zip(BODY, BODY[1:]):
        if y <= front[0]:
            t = (y - rear[0]) / (front[0] - rear[0])
            return tuple(a + (b - a) * t for a, b in zip(rear[1:], front[1:]))
    return BODY[-1][1:]


def arch_height(y):
    for axle in (REAR_AXLE, FRONT_AXLE):
        offset = (y - axle) / .409
        if abs(offset) < 1:
            return max(.184, .166 + .545 * math.sqrt(1 - offset * offset))
    return .184


def body_ring(y):
    width, roof = body_profile(y)
    bottom = arch_height(y)
    if y < -2.11:
        bottom += max(0, (-2.11 - y) * .50)
    if y > 2.1:
        bottom += (y - 2.1) * .54
    shoulder = max(roof - .08, bottom + .055)
    belt = max(bottom + .027, shoulder - .13)
    positive_side = [
        (width * .68, y, bottom),
        (width * .955, y, bottom + .018),
        (width, y, belt),
        (width * .979, y, shoulder),
        (width * .79, y, roof - .018),
    ]
    # Counterclockwise in XZ viewed from the nose.
    return positive_side + [(0, y, roof)] + [(-x, y, z) for x, y, z in reversed(positive_side)]


def add_body():
    stations = {point[0] for point in BODY}
    for axle in (REAR_AXLE, FRONT_AXLE):
        stations.update(axle + .409 * math.cos(math.pi * step / 12) for step in range(13))
    rings = [body_ring(y) for y in sorted(stations)]
    cap(rings[0], "Candy red paint")
    for behind, ahead in zip(rings, rings[1:]):
        materials = ["Candy red paint"] * 10 + ["Graphite trim"]
        y = behind[0][1]
        if y == -2.315:
            materials[3] = materials[6] = "Tail lamp"
        elif y == 2.20:
            materials[3] = materials[6] = "Head lamp"
        bridge(behind, ahead, materials, reverse=True)
    cap(rings[-1], "Candy red paint", reverse=True)


# Sloping backlight, broad panoramic roof, steep front windshield, and pillar seats.
# The cabin's outer lower edge sits on the body shoulder.
CABIN = [
    (-1.58, .665, .53, .880),
    (-1.43, .699, .51, .973),
    (-1.09, .729, .55, 1.213),
    (-.76, .751, .58, 1.354),
    (-.45, .759, .60, 1.421),
    (-.09, .765, .61, ROOF_HEIGHT),
    (.01, .763, .61, ROOF_HEIGHT - .001),
    (.24, .751, .595, 1.424),
    (.46, .724, .571, 1.369),
    (.70, .695, .55, 1.207),
    (.995, .685, .52, 1.026),
    (1.145, .671, .51, .913),
]


def cabin_ring(station):
    y, base, roof, height = station
    base_z = body_profile(y)[1] - .029
    side_height = height - min(.048, (height - base_z) * .42)
    positive_side = [
        (base, y, base_z),
        (base - .014, y, base_z + .017),
        (roof + .027, y, side_height),
        (roof, y, height - .024),
    ]
    return positive_side + [(0, y, height)] + [(-x, y, z) for x, y, z in reversed(positive_side)]


def add_cabin():
    rings = [cabin_ring(station) for station in CABIN]
    cap(rings[0], "Graphite trim")
    for index, (behind, ahead) in enumerate(zip(rings, rings[1:])):
        glass = "Side and windshield glass"
        pillars = "Graphite trim" if index in (0, 5, 10) else glass
        crown = "Panoramic roof" if index in (3, 4, 5, 6, 7) else glass
        bridge(behind, ahead, ["Graphite trim", pillars, "Candy red paint", crown,
                               crown, "Candy red paint", pillars, "Graphite trim",
                               "Graphite trim"], reverse=True)
    cap(rings[-1], "Graphite trim", reverse=True)


def add_wheel(side, axle):
    segments = 24

    def ring(x, radius):
        points = [
            (side * x, axle + radius * math.cos(math.tau * step / segments),
             WHEEL_RADIUS + radius * math.sin(math.tau * step / segments))
            for step in range(segments)
        ]
        return points if side > 0 else points[::-1]

    profiles = [
        (.684, .285, "Rubber"),
        (.699, .319, "Rubber"),
        (.726, WHEEL_RADIUS, "Rubber"),
        (.870, WHEEL_RADIUS, "Rubber"),
        (.898, .314, "Rubber"),
        (.904, .247, "Graphite trim"),
        (.907, .222, "Aero wheels"),
        (.905, .182, "Graphite trim"),
        (.912, .060, "Aero wheels"),
    ]
    last = ring(*profiles[0][:2])
    cap(last, "Rubber", reverse=True)
    for x, radius, material in profiles[1:]:
        next_profile = ring(x, radius)
        bridge(last, next_profile, [material] * segments)
        last = next_profile
    cap(last, "Aero wheels")
    for step in range(5):
        angle = math.tau * step / 5
        spoke = [
            (side * .914, axle + r * math.cos(angle + da),
             WHEEL_RADIUS + r * math.sin(angle + da))
            for r, da in ((.055, -.23), (.196, -.12), (.196, .035), (.055, .18))
        ]
        if side < 0:
            spoke.reverse()
        quad("Aero wheels", *spoke)


def small_panel(material, points):
    quad(material, *points)


def add_bumper_details():
    small_panel("Graphite trim", [(-.46, -2.348, .37), (.46, -2.348, .37),
                                   (.53, -2.348, .43), (-.53, -2.348, .43)])
    small_panel("Plate", [(-.14, -2.349, .515), (.14, -2.349, .515),
                           (.14, -2.349, .600), (-.14, -2.349, .600)])
    small_panel("Graphite trim", [(.47, 2.348, .351), (-.47, 2.348, .351),
                                   (-.51, 2.348, .405), (.51, 2.348, .405)])


def gltf_point(point):
    x, y, z = point
    # Lamp and trim sit on the end profile while retaining the overall footprint.
    return (x, z, -max(-HALF_LENGTH, min(HALF_LENGTH, y)))


def normal(a, b, c):
    u = [q - p for p, q in zip(a, b)]
    v = [q - p for p, q in zip(a, c)]
    n = [u[1] * v[2] - u[2] * v[1],
         u[2] * v[0] - u[0] * v[2],
         u[0] * v[1] - u[1] * v[0]]
    length = math.sqrt(sum(value * value for value in n))
    if length < 1e-10:
        return None
    return tuple(value / length for value in n)


def write_model():
    materials, views, accessors, primitives = [], [], [], []
    data = bytearray()

    def accessor(points, with_bounds=False):
        views.append({"buffer": 0, "target": 34962, "byteOffset": len(data),
                      "byteLength": len(points) * 12})
        for point in points:
            data.extend(struct.pack("<fff", *point))
        desc = {"bufferView": len(views) - 1, "componentType": 5126,
                "type": "VEC3", "count": len(points)}
        if with_bounds:
            desc["min"] = [min(point[axis] for point in points) for axis in range(3)]
            desc["max"] = [max(point[axis] for point in points) for axis in range(3)]
        accessors.append(desc)
        return len(accessors) - 1

    for name, (color, metal, roughness) in FINISHES.items():
        positions, normals = [], []
        for face in geometry[name]:
            points = tuple(gltf_point(point) for point in face)
            face_normal = normal(*points)
            if face_normal is not None:
                positions.extend(points)
                normals.extend([face_normal] * 3)
        materials.append({"name": name, "pbrMetallicRoughness": {
            "baseColorFactor": [*color, 1], "metallicFactor": metal, "roughnessFactor": roughness,
        }})
        primitives.append({"attributes": {"POSITION": accessor(positions, True),
                                           "NORMAL": accessor(normals)},
                           "material": len(materials) - 1})

    gltf = {"asset": {"version": "2.0", "generator": "Garage Model 3 section loft"},
            "scene": 0, "scenes": [{"nodes": [0]}],
            "nodes": [{"name": "Model 3", "mesh": 0}],
            "meshes": [{"primitives": primitives}], "materials": materials,
            "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(data)}]}
    manifest = json.dumps(gltf, separators=(",", ":")).encode()
    manifest += b" " * ((-len(manifest)) % 4)
    header = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(manifest) + 8 + len(data))
    DESTINATION.write_bytes(header + struct.pack("<I4s", len(manifest), b"JSON") + manifest
                            + struct.pack("<I4s", len(data), b"BIN\0") + data)


if __name__ == "__main__":
    add_body()
    add_cabin()
    for wheel_side in (-1, 1):
        for wheel_axle in (REAR_AXLE, FRONT_AXLE):
            add_wheel(wheel_side, wheel_axle)
    add_bumper_details()
    write_model()
