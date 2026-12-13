"""Build the Tokyo Y2K lava lamp with SVG wax animation.

Python 3 samples each companion SVG into a row-major 8 × 8 RGBA atlas. The
64 cells are each 64 × 128 pixels with a two-pixel transparent gutter. The
geometry references the selected phase's starting cell in a static glTF viewer. Edit the
SVG cubic outlines (M/C/Z), ramps and translate/scale keys to revise motion.
Pass `--out` to build into an alternate folder. Pass `--svg` to select a primary
SVG with matching `-pulse.svg` and `-twin.svg` siblings.
"""
import argparse
import json
import math
from pathlib import Path
import re
import struct
import xml.etree.ElementTree as ET
import zlib


ASSET_FOLDER = Path(__file__).resolve().parent.parent / 'assets' / 'tokyo-y2k' / 'furniture'
SVG = '{http://www.w3.org/2000/svg}'
CELLS = 8
WIDTH, HEIGHT = 64, 128
PADDING, SAMPLES = 2, 2
VIEW_WIDTH, VIEW_HEIGHT = 67, 116
START_FRAME = 16  # Use a mid-rise pose as the static glTF fallback.
MOTIONS = ('drift', 'pulse', 'twin')
PHASES = ('start', 'quarter', 'half', 'three-quarters')

WAX_COLORS = {
    'ruby': '#fa4056',
    'tangerine': '#ff7435',
    'gold': '#ffc242',
    'lemon': '#f3ee42',
    'chartreuse': '#a7ed4a',
    'leaf': '#57da55',
    'jade': '#14e090',
    'mint': '#7ef6c5',
    'teal': '#15d7ce',
    'cyan': '#58ebff',
    'azure': '#459dff',
    'indigo': '#6c6cff',
    'orchid': '#a553f5',
    'magenta': '#e24df5',
    'fuchsia': '#ff4bb1',
    'peach': '#ffad9c',
}


def gltf_vector(vector):
    x, y, z = vector
    return x, z, -y


def svg_outline(path_data):
    tokens = iter(re.findall(r'[MCZ]|[-+]?\d*\.?\d+', path_data))
    assert next(tokens) == 'M'
    points = [(float(next(tokens)), float(next(tokens)))]
    for command in tokens:
        if command == 'Z':
            return points
        if command != 'C':
            raise ValueError(f'Unexpected wax path command {command}')
        start = points[-1]
        following = [(float(next(tokens)), float(next(tokens))) for _ in range(3)]
        for step in range(1, 33):
            t = step / 32
            q = 1 - t
            points.append(tuple(q**3*a + 3*q*q*t*b + 3*q*t*t*c + t**3*d for a,b,c,d in zip(start, *following)))
    raise ValueError('The wax SVG outline must close')


def lathe(rings, segments, capped=True):
    lower, upper = rings[0][0], rings[-1][0]
    length = upper - lower
    def point(ring, theta):
        z, radius, center_x, center_y = ring
        return (center_x + radius * math.cos(theta), center_y + radius * math.sin(theta), z)

    positions, normals, uvs, indices = [], [], [], []
    for i, ring in enumerate(rings):
        for side in range(segments + 1):
            angle = math.tau * (side % segments) / segments
            v = tuple(b - a for a, b in zip(point(rings[max(i-1, 0)], angle), point(rings[min(i+1, len(rings)-1)], angle)))
            u = tuple(b - a for a, b in zip(point(ring, angle - .0001), point(ring, angle + .0001)))
            cross = (u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0])
            norm = math.sqrt(sum(value ** 2 for value in cross))
            positions.append(gltf_vector(point(ring, angle)))
            normals.append(gltf_vector(tuple(value/norm for value in cross)))
            uvs.append((side / segments, (ring[0] - lower) / length))

    stride = segments + 1
    for i in range(len(rings) - 1):
        for side in range(segments):
            a = i * stride + side
            b = a + stride
            indices.extend((a, a + 1, b + 1, a, b + 1, b))
    if capped:
        for at_top, ring in enumerate((rings[0], rings[-1])):
            center = len(positions)
            positions.append(gltf_vector((ring[2], ring[3], ring[0])))
            uvs.append((.5, .5))
            normal = gltf_vector((0, 0, 1 if at_top else -1))
            normals.append(normal)
            for side in range(segments):
                angle = math.tau * side / segments
                positions.append(gltf_vector(point(ring, angle)))
                normals.append(normal)
                uvs.append((.5 + .5 * math.cos(angle), .5 + .5 * math.sin(angle)))
            for side in range(segments):
                a, b = center + 1 + side, center + 1 + (side + 1) % segments
                indices.extend((center, a, b) if at_top else (center, b, a))
    return positions, normals, uvs, indices


def shell(keys, segments=48, capped=True):
    rings = [(z / 1000, radius / 1000, 0, 0) for z, radius in keys]
    return lathe(rings, segments, capped=capped)


def hex_rgb(value):
    return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))


def linear_rgb(value):
    return tuple(v / 12.92 if v < .04045 else ((v + .055) / 1.055) ** 2.4
                 for v in (channel / 255 for channel in hex_rgb(value)))


def png_rgba(pixels, width, height):
    stride = width * 4
    rows = b''.join(b'\x00' + pixels[start:start + stride] for start in range(0, len(pixels), stride))

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))

    header = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b'')


def cubic_coordinate(t, a, b):
    return 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3


def animated_transform(element, phase):
    keys = [float(value) for value in element.get('keyTimes').split(';')]
    values = [tuple(map(float, value.split())) for value in element.get('values').split(';')]
    splines = [tuple(map(float, value.split())) for value in element.get('keySplines').split(';')]
    index = next(i for i, end in enumerate(keys[1:]) if phase <= end)
    t = (phase - keys[index]) / (keys[index + 1] - keys[index])
    x1, y1, x2, y2 = splines[index]
    low, high = 0., 1.
    for _ in range(16):
        mid = (low + high) / 2
        if cubic_coordinate(mid, x1, x2) < t:
            low = mid
        else:
            high = mid
    blend = cubic_coordinate((low + high) / 2, y1, y2)
    return tuple(a + (b - a) * blend for a, b in zip(values[index], values[index + 1]))


def wax_layers(svg):
    ramps = {}
    for gradient in svg.findall(f'{SVG}defs/{SVG}linearGradient'):
        ramps[gradient.get('id')] = [
            (float(stop.get('offset')), hex_rgb(stop.get('stop-color')))
            for stop in gradient.findall(f'{SVG}stop')
        ]

    def layer(path, translate=None, scale=None):
        ramp = ramps[path.get('fill').removeprefix('url(#').removesuffix(')')]
        return svg_outline(path.get('d')), ramp, translate, scale

    layers = [
        layer(group.find(f'{SVG}g/{SVG}path'), group.find(f'{SVG}animateTransform'), group.find(f'{SVG}g/{SVG}animateTransform'))
        for group in svg.findall(f'{SVG}g')
    ]
    return layers + [layer(svg.find(f'{SVG}path'))]


def frame_pixels(layers, phase):
    width = WIDTH * SAMPLES
    height = HEIGHT * SAMPLES
    pixels = bytearray(width * height * 4)
    for outline, ramp, translate, scale in layers:
        dx, dy = animated_transform(translate, phase) if translate is not None else (0., 0.)
        sx, sy = animated_transform(scale, phase) if scale is not None else (1., 1.)
        points = [(x * sx + dx, y * sy + dy) for x, y in outline]
        top = min(y for x, y in points)
        bottom = max(y for x, y in points)
        edges = list(zip(points, points[1:] + points[:1]))
        for row in range(height):
            y = ((row + .5) / SAMPLES - PADDING) * VIEW_HEIGHT / (HEIGHT - 2 * PADDING)
            if y < top or y >= bottom:
                continue
            crossings = sorted(
                a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
                for a, b in edges if min(a[1], b[1]) <= y < max(a[1], b[1])
            )
            t = (bottom - y) / (bottom - top)
            (low, start), (high, end) = next(pair for pair in zip(ramp, ramp[1:]) if t <= pair[1][0])
            mix = (t - low) / (high - low)
            color = bytes([*(round(a + (b - a) * mix) for a, b in zip(start, end)), 255])
            for left, right in zip(crossings[::2], crossings[1::2]):
                x1, x2 = [
                    math.ceil((x * (WIDTH - 2 * PADDING) / VIEW_WIDTH + PADDING) * SAMPLES - .5)
                    for x in (left, right)
                ]
                x1, x2 = max(0, x1), min(width, x2)
                if x2 > x1:
                    pixels[(row * width + x1) * 4:(row * width + x2) * 4] = color * (x2 - x1)
    return pixels


def wax_atlases(svg):
    width, height = CELLS * WIDTH, CELLS * HEIGHT
    warm = bytearray(width * height * 4)
    ice = bytearray(width * height * 4)
    neutral = bytearray(width * height * 4)
    layers = wax_layers(svg)
    frame_count = CELLS * CELLS
    for frame in range(frame_count):
        phase = ((frame + START_FRAME) % frame_count) / frame_count
        samples = frame_pixels(layers, phase)
        for y in range(HEIGHT):
            for x in range(WIDTH):
                points = [
                    ((y * SAMPLES + dy) * WIDTH * SAMPLES + x * SAMPLES + dx) * 4
                    for dy in range(SAMPLES) for dx in range(SAMPLES)
                ]
                covered = [i for i in points if samples[i + 3]]
                if not covered:
                    continue
                color = [round(sum(samples[i + channel] for i in covered) / len(covered)) for channel in range(3)]
                alpha = round(255 * len(covered) / (SAMPLES * SAMPLES))
                start = ((frame // CELLS * HEIGHT + y) * width + frame % CELLS * WIDTH + x) * 4
                warm[start:start + 4] = bytes([*color, alpha])
                heat = color[1] / 255
                ice[start:start + 4] = bytes([round(35 + 110 * heat), round(162 + 82 * heat), round(137 + 102 * heat), alpha])
                value = round(135 + 120 * heat)
                neutral[start:start + 4] = bytes([value, value, value, alpha])
    return [png_rgba(pixels, width, height) for pixels in (warm, ice, neutral)]


def wax_card(phase=0):
    left, right = -.0335, .0335
    low, high = .114, .232
    positions = [gltf_vector(point) for point in [(left, 0, low), (right, 0, low), (right, 0, high), (left, 0, high)]]
    normals = [gltf_vector((0, -1, 0))] * 4
    u0, u1 = .5 / (CELLS * WIDTH), (WIDTH - .5) / (CELLS * WIDTH)
    shift = phase / len(PHASES)
    v0, v1 = shift + .5 / (CELLS * HEIGHT), shift + (HEIGHT - .5) / (CELLS * HEIGHT)
    return positions, normals, [(u0, v1), (u1, v1), (u1, v0), (u0, v0)], [0, 1, 2, 0, 2, 3]


def mat(name, color, roughness, metal=0, alpha=1, emission=None, shadows=True):
    result = {
        "name": name,
        "pbrMetallicRoughness": {"baseColorFactor": [*color, alpha], "metallicFactor": metal, "roughnessFactor": roughness},
    }
    if alpha < 1:
        result["alphaMode"] = "BLEND"
    if emission:
        result["emissiveFactor"] = emission
    if not shadows:
        result["extras"] = {"materialSpec": {"version": 2, "castsShadow": False, "outline": False}}
    return result


def build(path, profiles):
    code = {"asset": {"version": "2.0", "generator": "Tokyo Y2K shelf lava lamp"}, "scene": 1, "scenes": [], "nodes": [], "meshes": [], "materials": [], "accessors": [], "bufferViews": []}
    binary = bytearray()
    code['images'], code['textures'] = [], []
    # A phase shifts the card by whole atlas rows. Repeating T wraps that
    # offset at the loop boundary while all phases share the same texture.
    code['samplers'] = [{'minFilter': 9729, 'magFilter': 9729, 'wrapS': 33071, 'wrapT': 10497}]

    def texture(name, data):
        while len(binary) % 4:
            binary.append(0)
        view = len(code['bufferViews'])
        code['bufferViews'].append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(data)})
        binary.extend(data)
        image = len(code['images'])
        code['images'].append({'name': name, 'bufferView': view, 'mimeType': 'image/png'})
        code['textures'].append({'source': image, 'sampler': 0})
        return {'index': image}

    def accessor(values, format_, kind, element, target, bounds=False):
        while len(binary) % 4:
            binary.append(0)
        start = len(binary)
        record = struct.Struct('<' + format_)
        for value in values:
            binary.extend(record.pack(*value))
        view = len(code["bufferViews"])
        code["bufferViews"].append({"buffer": 0, "byteOffset": start, "byteLength": len(binary) - start, "target": target})
        result = {"bufferView": view, "componentType": element, "count": len(values), "type": kind}
        if bounds:
            result.update(min=list(map(min, zip(*values))), max=list(map(max, zip(*values))))
        code["accessors"].append(result)
        return len(code["accessors"]) - 1

    def primitive(model):
        p, n, uv, index = model
        return {
            "attributes": {
                "POSITION": accessor(p, 'fff', "VEC3", 5126, 34962, True),
                "NORMAL": accessor(n, 'fff', "VEC3", 5126, 34962),
                "TEXCOORD_0": accessor(uv, 'ff', "VEC2", 5126, 34962),
            },
            "indices": accessor([(value,) for value in index], 'H', "SCALAR", 5123, 34963),
        }

    metal = mat("Satin spun aluminium", (.68, .70, .72), .29, .85)
    rubber = mat("Charcoal insulating ring", (.029, .035, .039), .55)
    waist = mat("Narrow pressed pedestal joint", (.45, .47, .49), .34, .80)
    code["materials"] += [metal, rubber, waist]

    def node(name, geometry, material):
        code["meshes"].append({"name": name, "primitives": [{**geometry, "material": material}]})
        code["nodes"].append({"name": name, "mesh": len(code["meshes"]) - 1})
        return len(code["nodes"]) - 1

    shared_nodes = [
        node("Low rubber foot", primitive(shell([(0, 31), (.35, 32.1), (1.2, 32.25), (1.75, 32.0)])), 1),
        node("Lower spun pedestal cone", primitive(shell([
            (1.2, 32.15), (1.6, 33.0), (2.15, 33.35), (2.9, 33.5), (3.8, 33.45),
            (5, 33.1), (55.6, 17.3), (56.55, 17), (57.3, 16.85), (57.7, 16.7),
        ])), 0),
        node("Recessed waist joint", primitive(shell([(57.55, 16.6), (57.76, 16.8), (58.08, 16.8), (58.35, 16.6)], capped=False)), 2),
        node("Upper inverted pedestal cone", primitive(shell([
            (58.2, 16.65), (58.6, 16.9), (59.6, 17.25), (113.0, 33.20),
            (114.0, 33.44), (114.8, 33.48), (115.25, 33.32), (115.65, 32.95),
        ])), 0),
        node("Pressed aluminium cap", primitive(shell([
            (229.4, 16.8), (229.7, 17.2), (230.25, 17.35), (231.1, 17.26),
            (232.0, 17.11), (269.4, 11.30), (270.9, 11.06), (271.65, 10.72), (272, 10.1),
        ])), 0),
    ]
    glass = primitive(shell([
        (114.9, 32.77), (115.45, 33.1), (116.3, 33.25), (118.4, 33.0),
        (228.2, 17.16), (229.6, 16.95), (230.5, 16.82),
    ], capped=False))
    cards = [primitive(wax_card(phase)) for phase in range(len(PHASES))]
    legacy = {
        "amber": ((.96, .76, .44), (1., .82, .52), 0),
        "violet": ((.70, .52, .97), (1., .89, .73), 0),
        "ice": ((.48, .78, .92), (.75, .93, 1.), 1),
    }

    def append_wax(name, motion, color, glow, atlas):
        wax = mat(f'{name.title()} animated SVG wax ({motion})', color, .65, emission=glow, shadows=False)
        wax['pbrMetallicRoughness']['baseColorTexture'] = atlas
        wax['emissiveTexture'] = atlas
        wax['alphaMode'] = 'MASK'
        wax['alphaCutoff'] = .36
        wax['doubleSided'] = True
        wax['extras']['worldSpecWaxFlipbook'] = True
        code["materials"].append(wax)
        return len(code["materials"]) - 1

    def append_bottle(name, tint):
        # One transparent surface represents the glass and clear liquid.
        code["materials"].append(mat(name, tint, .095, alpha=.16, shadows=False))
        return node("Straight conical glass vessel", glass, len(code["materials"]) - 1)

    legacy_bottles = {name: append_bottle(f"{name.title()} transparent liquid and glass", tint)
                      for name, (tint, _, _) in legacy.items()}
    bottle = append_bottle("Clear liquid and glass", (.82, .85, .90))
    item = json.loads((ASSET_FOLDER / 'lava-lamp.geometry.json').read_text(encoding='utf-8'))
    assert item['parameters']['palette']['choices'] == [*legacy, *WAX_COLORS]
    assert item['parameters']['motion']['choices'] == list(MOTIONS)
    assert item['parameters']['phase']['choices'] == list(PHASES)

    by_motion = []
    for motion in MOTIONS:
        svg = profiles if motion == 'drift' else profiles.with_stem(f'{profiles.stem}-{motion}')
        atlases = [texture(f'SVG {motion} wax — {finish}', pixels) for finish, pixels in
                   zip(('warm', 'ice', 'tintable'), wax_atlases(ET.parse(svg).getroot()))]
        looks = [(name, legacy_bottles[name], append_wax(name, motion, (.30, .30, .30), glow, atlases[atlas]))
                 for name, (_, glow, atlas) in legacy.items()]
        for name, hex_color in WAX_COLORS.items():
            glow = linear_rgb(hex_color)
            looks.append((name, bottle, append_wax(name, motion, tuple(channel * .45 for channel in glow), glow, atlases[2])))
        by_motion.append(looks)

    # The geometry recipe indexes palette first, then motion, then phase.
    for phase, card in zip(PHASES, cards):
        for motion, looks in zip(MOTIONS, by_motion):
            for name, vessel, material in looks:
                contents = node('Animated SVG wax card', card, material)
                code["scenes"].append({"name": f'{name}/{motion}/{phase}', "nodes": [*shared_nodes, contents, vessel]})

    while len(binary) % 4:
        binary.append(0)
    code["buffers"] = [{"byteLength": len(binary)}]
    body = json.dumps(code, separators=(',', ':')).encode()
    body += b' ' * (-len(body) % 4)
    glb = struct.pack('<4sII', b'glTF', 2, 28 + len(body) + len(binary))
    glb += struct.pack('<I4s', len(body), b'JSON') + body
    glb += struct.pack('<I4s', len(binary), b'BIN\0') + binary
    path.write_bytes(glb)
    print(f"{path} ({len(glb):,} bytes; {len(code['scenes'])} shared palette scenes)")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ASSET_FOLDER / 'lava-lamp-body.glb')
    parser.add_argument('--svg', type=Path, default=ASSET_FOLDER / 'lava-lamp-wax.svg')
    arguments = parser.parse_args()
    build(arguments.out, arguments.svg)
