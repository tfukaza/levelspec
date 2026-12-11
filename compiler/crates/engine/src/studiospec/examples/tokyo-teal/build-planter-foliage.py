"""Build the fixed, batched evergreen planting for Teal Tower's granite planter."""

from array import array
from itertools import chain
import json
from math import cos, pi, sin, sqrt
from pathlib import Path
from random import Random
from struct import pack


def add(a, b):
    return tuple(x + y for x, y in zip(a, b))


def scale(a, amount):
    return tuple(value * amount for value in a)


def cross(a, b):
    x, y, z = a
    u, v, w = b
    return y * w - z * v, z * u - x * w, x * v - y * u


def unit(vector):
    return scale(vector, 1 / sqrt(sum(value * value for value in vector)))


def gltf(vector):
    x, y, z = vector
    return x, z, -y


positions = []
normals = []
colors = []
indices = []
random = Random(1346)


def triangle(a, b, c, pigment):
    normal = unit(cross(add(b, scale(a, -1)), add(c, scale(a, -1))))
    indices.extend(range(len(positions), len(positions) + 3))
    positions.extend(map(gltf, (a, b, c)))
    normals.extend([gltf(normal)] * 3)
    colors.extend([(*pigment, 255)] * 3)


def leaf(base, azimuth, rise, width, length, pigment):
    forward = unit((cos(azimuth), sin(azimuth), rise))
    across = (-sin(azimuth), cos(azimuth), 0)
    tip = add(base, scale(forward, length))
    waist = add(base, scale(forward, length * 0.44))
    left = add(waist, scale(across, -width / 2))
    right = add(waist, scale(across, width / 2))
    rib = add(waist, (0, 0, 0.004))
    light = tuple(min(255, int(value * 1.12)) for value in pigment)
    for a, b, color in [(base, left, pigment), (left, tip, pigment), (tip, right, light), (right, base, light)]:
        triangle(a, b, rib, color)


for shrub in range(7):
    x = 0.236 + 0.307 * shrub
    y = [0.39, 0.447, 0.388, 0.444, 0.374, 0.441, 0.361][shrub]
    canopy = [0.303, 0.271, 0.324, 0.303, 0.285, 0.328, 0.263][shrub]
    for sprig in range(30):
        angle = sprig * pi * 2 / 30 + random.uniform(-0.16, 0.16)
        distance = random.uniform(0.04, 0.22)
        height = canopy * (0.91 - distance * 1.53) + random.uniform(-0.04, 0.05)
        root = (x + cos(angle) * 0.042, y + sin(angle) * 0.042, 0.009)
        end = (x + cos(angle) * distance, y + sin(angle) * distance, height)
        twig_width = (-sin(angle) * 0.006, cos(angle) * 0.006, 0)
        triangle(root, add(root, twig_width), end, (36, 35, 16))
        for node in range(3):
            stem = add(scale(root, 0.43 - node * 0.18), scale(end, 0.57 + node * 0.18))
            for side in [-1, 1]:
                turn = angle + side * random.uniform(0.7, 1.65)
                brightness = random.uniform(0.69, 1.28) * (0.79 + node * 0.125)
                pigment = tuple(int(value * brightness) for value in (45, 77, 22))
                leaf(stem, turn, random.uniform(-0.31, 0.7),
                     random.uniform(0.017, 0.031), random.uniform(0.033, 0.054), pigment)

buffers = []
views = []
accessors = []
cursor = 0


def accessor(values, storage, component, shape, target, **limits):
    global cursor
    buffer = array(storage, values).tobytes()
    views.append({"buffer": 0, "byteOffset": cursor, "byteLength": len(buffer), "target": target})
    components = {"VEC3": 3, "VEC4": 4, "SCALAR": 1}[shape]
    accessors.append({"bufferView": len(views) - 1, "componentType": component, "count": len(values) // components, "type": shape, **limits})
    padding = b"\0" * (-len(buffer) % 4)
    buffers.extend((buffer, padding))
    cursor += len(buffer) + len(padding)
    return len(accessors) - 1


pos = accessor(list(chain.from_iterable(positions)), "f", 5126, "VEC3", 34962,
               min=[min(axis) for axis in zip(*positions)], max=[max(axis) for axis in zip(*positions)])
normal = accessor(list(chain.from_iterable(normals)), "f", 5126, "VEC3", 34962)
color = accessor(list(chain.from_iterable(colors)), "B", 5121, "VEC4", 34962, normalized=True)
index = accessor(indices, "H", 5123, "SCALAR", 34963)
doc = {
    "asset": {"version": "2.0", "generator": "SuperSpec fixed evergreen planting"},
    "scene": 0,
    "scenes": [{"nodes": [0]}],
    "nodes": [{"mesh": 0, "name": "west-planter-evergreen"}],
    "meshes": [{"primitives": [{"attributes": {"POSITION": pos, "NORMAL": normal, "COLOR_0": color},
                                "indices": index, "material": 0}]}],
    "materials": [{"name": "waxed evergreen leaves and branches", "doubleSided": True,
                   "pbrMetallicRoughness": {"roughnessFactor": 0.84, "metallicFactor": 0}}],
    "buffers": [{"byteLength": cursor}], "bufferViews": views, "accessors": accessors,
}
header = json.dumps(doc, separators=(",", ":")).encode()
header += b" " * (-len(header) % 4)
size = 28 + len(header) + cursor
target = Path(__file__).resolve().parents[2] / "assets/tokyo-office/frontage/teal-planter-evergreen.glb"
target.write_bytes(pack("<4sIII4s", b"glTF", 2, size, len(header), b"JSON") + header
                   + pack("<I4s", cursor, b"BIN\0") + b"".join(buffers))
