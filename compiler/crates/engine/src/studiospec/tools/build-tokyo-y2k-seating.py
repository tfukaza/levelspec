"""Author the Tokyo Y2K seating meshes in metres, Z-up.

Pass the output folder, alongside the catalog geometry that references the generated models.
Scene 0 retains the close silhouette and scene 1 is the distance rendition.
Pass --opal-terminal after the folder to rebuild only the two terminal assets.
"""

from json import dumps
from math import cos, copysign, dist, hypot, pi, sin, sqrt
from pathlib import Path
from struct import pack
import sys


def superellipse(angle, exponent):
    return tuple(copysign(abs(value) ** exponent, value) for value in (cos(angle), sin(angle)))


def spline(stations, subdivisions):
    """Sample the authored cross-section stations with a Catmull-Rom curve."""
    for i in range(len(stations) - 1):
        a, b, c, d = (stations[max(0, min(len(stations) - 1, i + shift))] for shift in (-1, 0, 1, 2))
        for step in range(subdivisions):
            t = step / subdivisions
            yield tuple(
                0.5 * (2 * q + (-p + r) * t + (2 * p - 5 * q + 4 * r - s) * t * t
                       + (-p + 3 * q - 3 * r + s) * t * t * t)
                for p, q, r, s in zip(a, b, c, d)
            )
    yield stations[-1]


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def minus(a, b):
    return tuple(x - y for x, y in zip(a, b))


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def unit(v):
    length = sqrt(dot(v, v))
    return tuple(value / length for value in v)


def loft_uv(rings, points, normals, faces, seam):
    """Unwrap each loft as one metric strip plus two planar end caps."""
    sides = len(rings[0])
    chart_points = []
    chart_normals = []
    uv = []
    face_corner = []
    run = 0.0
    gutter = 0.012

    def vertex(welded_vertex, u, v):
        chart_points.append(points[welded_vertex])
        chart_normals.append(normals[welded_vertex])
        uv.append((u, v))

    for station, ring in enumerate(rings):
        if station:
            run += sum(dist(a, b) for a, b in zip(rings[station - 1], ring)) / sides
        perimeter = 0.0
        for offset in range(sides + 1):
            side = (seam + offset) % sides
            vertex(station * sides + side, perimeter, run)
            perimeter += dist(ring[side], ring[(side + 1) % sides])

    strip_faces = (len(rings) - 1) * sides * 2
    for face_index, face in enumerate(faces[:strip_faces]):
        left = (face_index // 2) % sides
        u0 = (left - seam) % sides
        row = [(index // sides, index % sides) for index in face]
        face_corner.append(tuple(station * (sides + 1) + u0 + (side != left) for station, side in row))

    cap_top = run + gutter
    for end, ring in enumerate((rings[0], rings[-1])):
        ring_start = (len(rings) - 1) * sides if end else 0
        cap_indices = [ring_start + side for side in range(sides)] + [len(points) - 2 + end]
        u_axis = unit(minus(ring[0], ring[sides // 2]))
        direction = minus(ring[sides // 4], ring[sides * 3 // 4])
        v_axis = unit(minus(direction, tuple(dot(direction, u_axis) * part for part in u_axis)))
        if not end:
            v_axis = tuple(-part for part in v_axis)
        cap_coords = [(dot(points[index], u_axis), dot(points[index], v_axis)) for index in cap_indices]
        u_min = min(u for u, _ in cap_coords)
        v_min = min(v for _, v in cap_coords)
        remap = {}
        for index, (u, v) in zip(cap_indices, cap_coords):
            remap[index] = len(uv)
            vertex(index, u - u_min, cap_top + v - v_min)
        cap_top += max(v for _, v in cap_coords) - v_min + gutter
        start = strip_faces + end * sides
        face_corner.extend(tuple(remap[index] for index in face) for face in faces[start:start + sides])

    return chart_points, chart_normals, uv, face_corner


def loft(name, material, rings, seam=0):
    sides = len(rings[0])
    points = [p for ring in rings for p in ring]
    faces = []
    for station in range(len(rings) - 1):
        for side in range(sides):
            a = station * sides + side
            b = station * sides + (side + 1) % sides
            faces.extend([(a, b, b + sides), (a, b + sides, a + sides)])
    for end, ring in enumerate((rings[0], rings[-1])):
        start = (len(rings) - 1) * sides if end else 0
        centre = tuple(sum(p[axis] for p in ring) / sides for axis in range(3))
        points.append(centre)
        for side in range(sides):
            a, b = start + side, start + (side + 1) % sides
            faces.append((len(points) - 1, a, b) if end else (len(points) - 1, b, a))
    signed_volume = sum(
        sum(x * y for x, y in zip(points[a], cross(points[b], points[c])))
        for a, b, c in faces
    )
    if signed_volume < 0:
        faces = [(a, c, b) for a, b, c in faces]
    normals = [[0.0, 0.0, 0.0] for _ in points]
    edges = {}
    for face in faces:
        a, b, c = map(points.__getitem__, face)
        normal = cross(minus(b, a), minus(c, a))
        assert sum(x * x for x in normal) > 1e-17, (name, face)
        for step, index in enumerate(face):
            edge = tuple(sorted((index, face[(step + 1) % 3])))
            edges[edge] = edges.get(edge, 0) + 1
            for axis in range(3):
                normals[index][axis] += normal[axis]
    assert all(count == 2 for count in edges.values()), name
    normals = [tuple(x / sqrt(sum(y * y for y in normal)) for x in normal) for normal in normals]
    return name, material, *loft_uv(rings, points, normals, faces, seam)


def cushion(name, stations, points_per_ring, exponent, shape):
    rings = [
        [shape(w * x, h * y, offset) for x, y in (
            superellipse(i * 2 * pi / points_per_ring, exponent) for i in range(points_per_ring)
        )]
        for offset, w, h in stations
    ]
    return loft(name, 1, rings, seam=points_per_ring // 4)


def task_shell(distant):
    stations = list(spline([
        (-0.259, -0.055, 0.196, 0.012),
        (-0.242, -0.054, 0.219, 0.020),
        (-0.164, -0.053, 0.241, 0.022),
        (-0.025, -0.070, 0.239, 0.028),
        (0.095, -0.061, 0.225, 0.030),
        (0.166, -0.031, 0.205, 0.027),
        (0.205, 0.037, 0.206, 0.024),
        (0.227, 0.125, 0.222, 0.022),
        (0.251, 0.220, 0.240, 0.024),
        (0.283, 0.331, 0.249, 0.022),
        (0.308, 0.415, 0.227, 0.013),
        (0.311, 0.433, 0.191, 0.007),
    ], 1 if distant else 2))
    sides = 12 if distant else 24
    frames = []
    for i, (y, z, half_width, half_thickness) in enumerate(stations):
        previous = stations[max(0, i - 1)]
        following = stations[min(len(stations) - 1, i + 1)]
        ty, tz = following[0] - previous[0], following[1] - previous[1]
        length = hypot(ty, tz)
        frames.append((y, z, half_width, half_thickness, -tz / length, ty / length))

    def surface(frame, x, v):
        y, z, half_width, half_thickness, ny, nz = frame
        edge_cup = 0.032 * half_thickness / (half_thickness + 0.012)
        section = half_thickness * v + edge_cup * x * x
        return half_width * x, y + ny * section, z + nz * section

    rings = [[surface(frame, *superellipse(j * 2 * pi / sides, 0.37)) for j in range(sides)]
             for frame in frames]

    def liner_fit(x, z, layer):
        z += 0.225
        x *= 0.97 + 0.24 * (z - 0.225)
        shell_sections = []
        for frame in frames:
            if frame[1] < -0.032:
                continue
            xn = min(0.999, abs(x / frame[2]))
            depth = (1 - xn ** (2 / 0.37)) ** (0.37 / 2)
            _, surface_y, surface_z = surface(frame, xn, depth)
            shell_sections.append((surface_z, surface_y))
        for (low_z, low_y), (high_z, high_y) in zip(shell_sections, shell_sections[1:]):
            if low_z <= z <= high_z:
                fit_y = low_y + (high_y - low_y) * (z - low_z) / (high_z - low_z)
                return x, fit_y + layer, z
        raise ValueError(f"Backrest lining lies beyond shell support at {(x, z)}")

    liner_sides = sides if distant else sides * 2
    seat = cushion("Waterfall seat liner", [
        (-0.059, 0.185, 0.151), (-0.049, 0.212, 0.186), (-0.023, 0.221, 0.199),
        (-0.006, 0.208, 0.191), (0.005, 0.173, 0.152),
    ], liner_sides, 0.69, lambda x, y, z: (x, y - 0.049, z + 0.009 * (x / 0.22) ** 2 - 0.008 * (y / 0.2) ** 2))
    back = cushion("Upholstered back insert", [
        (-0.024, 0.149, 0.131), (-0.020, 0.184, 0.156), (-0.011, 0.203, 0.169),
        (-0.004, 0.207, 0.174), (0.007, 0.195, 0.163),
    ], liner_sides, 0.53, liner_fit)
    return [loft("Continuous molded swivel shell", 0, rings, seam=sides * 3 // 4), seat, back]


def lounge_backrest(distant):
    rx, ry, half_width = 0.296, 0.291, 0.041
    count, cross_count = (18, 8) if distant else (48, 16)
    start = -0.29
    rings = []
    for i in range(count + 1):
        angle = start + (pi - 2 * start) * i / count
        endpoint = min(1, min(i, count - i) / (count * 0.17))
        fade = endpoint * endpoint * (3 - 2 * endpoint)
        taper = 0.48 + 0.52 * fade
        top = 0.393 + fade * (0.061 + 0.225 * max(0.0, sin(angle)) ** 1.45)
        bottom = 0.350
        centre = (top + bottom) / 2
        half_height = (top - bottom) / 2
        nx, ny = cos(angle) / rx, sin(angle) / ry
        normal_length = hypot(nx, ny)
        rings.append([
            (
                rx * cos(angle) + dx * half_width * taper * nx / normal_length,
                0.022 + ry * sin(angle) + dx * half_width * taper * ny / normal_length,
                centre + half_height * dz,
            )
            for dx, dz in (superellipse(j * 2 * pi / cross_count, 0.37) for j in range(cross_count))
        ])
    return loft("Fitted upholstered backrest", 1, rings, seam=cross_count * 3 // 4)


def lounge_shell(distant):
    sides = 20 if distant else 64
    outline = []
    for i in range(sides):
        angle = i * 2 * pi / sides
        x, y = superellipse(angle, 0.83)
        height_weight = max(0, (sin(angle) + 0.70) / 1.70)
        crest = 0.355 + 0.39 * height_weight ** 2 * (3 - 2 * height_weight)
        outline.append((x, y, crest))
    heel = [(0.026, 0.00, 0.303, 0.291), (0.035, 0.00, 0.332, 0.322)]
    if not distant:
        # The lip seats over the carrier. The exposed return has a short edge,
        # followed by a larger transition into the outside of the molded bowl.
        heel = [
            (0.026, 0.00, 0.303, 0.291), (0.031, 0.00, 0.315, 0.303),
            (0.036, 0.00, 0.329, 0.317), (0.039, 0.00, 0.332, 0.321),
            (0.041, 0.00, 0.331, 0.320), (0.044, 0.00, 0.332, 0.321),
            (0.050, 0.00, 0.343, 0.333),
        ]
    shell = loft("One-piece molded lounge shell", 0, [
        [(rx * x, 0.002 + ry * y, z + v * (crest - 0.355)) for x, y, crest in outline]
        for z, v, rx, ry in heel + [
            (0.075, 0.00, 0.370, 0.362), (0.158, 0.08, 0.391, 0.382),
            (0.240, 0.37, 0.399, 0.395), (0.307, 1.00, 0.396, 0.392),
            (0.342, 1.00, 0.385, 0.381), (0.354, 1.00, 0.366, 0.361),
            (0.350, 1.00, 0.344, 0.338), (0.335, 0.97, 0.324, 0.316),
            (0.321, 0.82, 0.310, 0.302), (0.309, 0.48, 0.303, 0.293),
            (0.295, 0.00, 0.280, 0.273),
        ]
    ], seam=sides // 4)
    welt = [] if distant else [
        # Form the tucked sewing line in the cover itself so it stays attached
        # through the front waterfall and the rear edge of the cushion.
        (0.396, 0.3133, 0.3235), (0.399, 0.3120, 0.3221),
        (0.401, 0.3099, 0.3200), (0.403, 0.3102, 0.3203),
        (0.406, 0.3097, 0.3198), (0.412, 0.3050, 0.3148),
    ]
    seat = cushion(
        "Separate lounge seat cushion",
        [(0.340, 0.289, 0.302), (0.355, 0.312, 0.326), (0.392, 0.314, 0.324)]
        + welt + [(0.419, 0.293, 0.304), (0.425, 0.261, 0.267)],
        sides, 0.75, lambda x, y, z: (x, y - 0.030, z - max(0, y / 0.31) * 0.020),
    )
    return [shell, seat, lounge_backrest(distant)]


def merge(name, components):
    points, normals, uv, faces = [], [], [], []
    u_offset = 0.0
    material = components[0][1]
    for _, _, part_points, part_normals, part_uv, part_faces in components:
        faces.extend(tuple(i + len(points) for i in face) for face in part_faces)
        points.extend(part_points)
        normals.extend(part_normals)
        uv.extend((u + u_offset, v) for u, v in part_uv)
        u_offset += max(u for u, _ in part_uv) + 0.012
    return name, material, points, normals, uv, faces


def swivel_base(distant):
    hub = loft("Cast hub", 2, [
        [(radius * cos(2 * pi * j / 20), radius * sin(2 * pi * j / 20), z) for j in range(20)]
        for z, radius in [(0.075, 0.049), (0.086, 0.062), (0.113, 0.059), (0.121, 0.046)]
    ])
    spokes, casters, tyres = [hub], [], []
    sides = 8 if distant else 16
    for i in range(5):
        angle = (i / 5 - 0.25) * 2 * pi

        def rotate(x, y, z):
            return x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle), z

        spokes.append(loft("Cast radiating spoke", 2, [
            [
                rotate(x, half_width * y, z + half_height * v)
                for y, v in (superellipse(2 * pi * j / sides, 0.58) for j in range(sides))
            ]
            for x, z, half_width, half_height in [
                (0.035, 0.098, 0.037, 0.021), (0.088, 0.095, 0.031, 0.018),
                (0.161, 0.087, 0.024, 0.015), (0.234, 0.077, 0.020, 0.014),
                (0.275, 0.067, 0.023, 0.014), (0.284, 0.064, 0.016, 0.009),
            ]
        ], seam=sides * 3 // 4))
        casters.append(loft("Caster swivel fork", 3, [
            [rotate(0.265 + rx * x, ry * y, z) for x, y in (
                superellipse(2 * pi * j / sides, 0.84) for j in range(sides)
            )]
            for z, rx, ry in [(0.023, 0.020, 0.010), (0.040, 0.021, 0.011), (0.065, 0.018, 0.014)]
        ]))
        ranges = [(-0.027, 0.027)] if distant else [(-0.027, -0.010), (0.010, 0.027)]
        for inner, outer in ranges:
            tyres.append(loft("Rubber caster tread", 3, [
                [(rotate(0.264 + radius * cos(2 * pi * j / sides), y,
                         0.030 + radius * sin(2 * pi * j / sides))) for j in range(sides)]
                for y, radius in [(inner, 0.025), (inner + 0.003, 0.030),
                                  (outer - 0.003, 0.030), (outer, 0.025)]
            ], seam=sides * 3 // 4))
    return [merge("Five-spoke satin alloy base", spokes), merge("Twin-wheel casters", tyres + casters)]


def colored_merge(name, material, components):
    _, _, *geometry = merge(name, [part for part, _ in components])
    colors = [color for part, color in components for _ in part[2]]
    return name, material, *geometry, colors


def soft_box(name, material, x, y, z, rx, ry, height, ease):
    return loft(name, material, [
        [(x + u * (rx - inset), y + v * (ry - inset), z + at)
         for u, v in (superellipse(j * pi / 4, 0.43) for j in range(8))]
        for at, inset in [(0, ease), (ease, 0), (height - ease, 0), (height, ease)]
    ])


def tube(name, material, centers, radius, sides=8):
    normal = (1, 0, 0)
    rings = []
    for i, center in enumerate(centers):
        tangent = unit(minus(centers[min(i + 1, len(centers) - 1)], centers[max(i - 1, 0)]))
        normal = minus(normal, tuple(dot(normal, tangent) * value for value in tangent))
        if dot(normal, normal) < 1e-10:
            normal = cross(tangent, (0, 0, 1))
        normal = unit(normal)
        bitangent = cross(tangent, normal)
        rings.append([
            tuple(p + radius * (cos(j * 2 * pi / sides) * n + sin(j * 2 * pi / sides) * b)
                  for p, n, b in zip(center, normal, bitangent))
            for j in range(sides)
        ])
    return loft(name, material, rings)


def terminal_swivel_base(_):
    spokes, wheels = swivel_base(True)
    shroud = tube("Lower gas-lift cover", 2, [(0, 0, 0.103), (0, 0, 0.266)], 0.031, 12)
    return [colored_merge("Spokes, caster wheels and lift cover", 2, [
        (spokes, (1, 1, 1)), (wheels, (0.064, 0.062, 0.06)), (shroud, (0.074, 0.073, 0.071)),
    ])]


def terminal_swivel_seat(arms):
    shell, seat, back = task_shell(True)
    shells = [shell]
    piston = tube("Upper gas lift", 2, [(0, 0, -0.267), (0, 0, -0.070)], 0.018, 12)
    tilt = soft_box("Tilt mechanism", 2, 0, 0.0145, -0.108, 0.086, 0.1035, 0.038, 0.008)
    steel = [(piston, (1, 1, 1)), (tilt, (0.075, 0.073, 0.068))]
    if arms:
        for side in (-1, 1):
            x = side * 0.265
            arm = tube("Satin arm support", 2, [
                (0.175 * side, 0.040, -0.065), (x - 0.029 * side, 0.040, -0.065),
                (x - 0.006 * side, 0.041, -0.058), (x, 0.045, -0.039),
                (x, 0.077, 0.143), (x, 0.076, 0.165), (x, 0.056, 0.176),
                (x, -0.146, 0.176),
            ], 0.016)
            steel.append((arm, (1, 1, 1)))
            shells.append(soft_box("Molded arm pad", 0, x, -0.0395, 0.166, 0.028, 0.1165, 0.027, 0.007))
    return [
        merge("Continuous molded shell and arm pads", shells),
        merge("Seat and back upholstery", [seat, back]),
        colored_merge("Gas lift, tilt and arm supports", 2, steel),
    ]


def write_glb(path, model, scenes=((False, "Close"), (True, "Distant"))):
    binary = bytearray()
    document = {
        "asset": {"version": "2.0", "generator": "SuperSpec authored seating surfaces"},
        "scene": 0,
        "scenes": [],
        "nodes": [],
        "meshes": [],
        "materials": [{"name": "Molded polymer"}, {"name": "Upholstery"},
                      {"name": "Satin alloy"}, {"name": "Charcoal rubber"}],
        "accessors": [],
        "bufferViews": [],
    }

    def accessor(values, component, shape, target, positions=False):
        offset = len(binary)
        element = {5126: "f", 5123: "H"}[component]
        binary.extend(pack("<" + element * sum(map(len, values)), *(x for row in values for x in row)))
        size = len(binary) - offset
        binary.extend(bytes(-len(binary) % 4))
        views = document["bufferViews"]
        metadata = {"bufferView": len(views), "componentType": component, "count": len(values), "type": shape}
        if positions:
            metadata["min"] = [min(axis) for axis in zip(*values)]
            metadata["max"] = [max(axis) for axis in zip(*values)]
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": size, "target": target})
        document["accessors"].append(metadata)
        return len(document["accessors"]) - 1

    def y_up(points):
        return [(x, z, -y) for x, y, z in points]

    for variant, scene_name in scenes:
        scene_nodes = []
        for name, material, points, normals, uv, faces, *colors in model(variant):
            attributes = {
                "POSITION": accessor(y_up(points), 5126, "VEC3", 34962, True),
                "NORMAL": accessor(y_up(normals), 5126, "VEC3", 34962),
                "TEXCOORD_0": accessor([(u, 1 - v) for u, v in uv], 5126, "VEC2", 34962),
            }
            if colors:
                attributes["COLOR_0"] = accessor(colors[0], 5126, "VEC3", 34962)
            mesh = {
                "name": name,
                "primitives": [{
                    "attributes": attributes,
                    "indices": accessor([(i,) for triangle in faces for i in triangle], 5123, "SCALAR", 34963),
                    "material": material,
                }],
            }
            scene_nodes.append(len(document["nodes"]))
            document["nodes"].append({"name": name, "mesh": len(document["meshes"])})
            document["meshes"].append(mesh)
        document["scenes"].append({"name": scene_name, "nodes": scene_nodes})
    document["buffers"] = [{"byteLength": len(binary)}]
    json = dumps(document, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    json += b" " * (-len(json) % 4)
    path.write_bytes(pack("<4sII", b"glTF", 2, len(json) + len(binary) + 28)
                     + pack("<I4s", len(json), b"JSON") + json
                     + pack("<I4s", len(binary), b"BIN\0") + binary)


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    if "--opal-terminal" not in sys.argv:
        write_glb(directory / "opal-swivel-shell.glb", task_shell)
        write_glb(directory / "opal-swivel-base.glb", swivel_base)
        write_glb(directory / "sculpted-lounge-shell.glb", lounge_shell)
    write_glb(directory / "opal-swivel-terminal-base.glb", terminal_swivel_base, ((False, "Floor-mounted base"),))
    write_glb(directory / "opal-swivel-terminal-seat.glb", terminal_swivel_seat, ((False, "Armless"), (True, "Armrests")))
