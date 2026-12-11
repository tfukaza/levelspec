"""Build close and distant meshes for the Y2K visitor chair and ottoman.

The source coordinates are Z-up metres. Pass the geometry companion directory.
"""

from math import cos, dist, pi, sin
from pathlib import Path
import runpy
import sys


seating = runpy.run_path(str(Path(__file__).with_name("build-tokyo-y2k-seating.py")))
loft = seating["loft"]
superellipse = seating["superellipse"]
cross, dot, minus, unit = (seating[name] for name in ("cross", "dot", "minus", "unit"))
write_glb = seating["write_glb"]


def closed_sweep(name, material, rings):
    """Make a two-way closed sweep with welded normals and metric UV seams."""
    rows, sides = len(rings), len(rings[0])
    welded = [point for ring in rings for point in ring]
    triangles = []
    for row in range(rows):
        for side in range(sides):
            u0, u1 = side, (side + 1) % sides
            v0, v1 = row * sides, ((row + 1) % rows) * sides
            a, b, c, d = v0 + u0, v0 + u1, v1 + u1, v1 + u0
            triangles.extend([(a, b, c), (a, c, d)])
    volume = sum(dot(welded[a], cross(welded[b], welded[c])) for a, b, c in triangles)
    reverse = volume < 0
    normals = [[0.0, 0.0, 0.0] for _ in welded]
    for a, b, c in triangles:
        normal = cross(minus(welded[b], welded[a]), minus(welded[c], welded[a]))
        assert dot(normal, normal) > 1e-16, name
        for index in (a, b, c):
            for axis in range(3):
                normals[index][axis] += -normal[axis] if reverse else normal[axis]
    normals = [unit(value) for value in normals]

    points, mapped_normals, uv = [], [], []
    run = 0
    for row in range(rows + 1):
        ring = rings[row % rows]
        if row:
            run += sum(dist(a, b) for a, b in zip(rings[row - 1], ring)) / sides
        perimeter = 0
        for side in range(sides + 1):
            index = side % sides
            points.append(ring[index])
            mapped_normals.append(normals[(row % rows) * sides + index])
            uv.append((perimeter, run))
            perimeter += dist(ring[index], ring[(index + 1) % sides])
    faces = []
    for row in range(rows):
        for side in range(sides):
            a = row * (sides + 1) + side
            b, c, d = a + 1, a + sides + 2, a + sides + 1
            faces.extend([(a, c, b), (a, d, c)] if reverse else [(a, b, c), (a, c, d)])
    return name, material, points, mapped_normals, uv, faces


def visitor_chair(distant):
    samples = 24 if distant else 56
    perimeter = [superellipse(2 * pi * i / samples, 0.64) for i in range(samples)]
    # The annular section closes within the backrest. Both the outer edge and
    # the hand opening have their own compact edge break.
    back = closed_sweep("One-piece annular molded back", 0, [
        [(w * x, 0.177 + 0.178 * (h * z + 0.117) + y, 0.683 + h * z)
         for x, z in perimeter]
        for w, h, y in [
            (0.225, 0.145, -0.021), (0.236, 0.153, -0.017),
            (0.240, 0.155, -0.008), (0.240, 0.155, 0.009),
            (0.234, 0.150, 0.017), (0.222, 0.144, 0.021),
            (0.145, 0.076, 0.021), (0.134, 0.068, 0.016),
            (0.130, 0.066, 0.008), (0.130, 0.066, -0.008),
            (0.134, 0.068, -0.016), (0.145, 0.076, -0.021),
        ]
    ])

    def seat_part(name, material, section):
        return loft(name, material, [
            [(w * x * (1 + 0.046 * y), -0.020 + depth * y,
              z + 0.004 * y - 0.009 * max(0, -y) ** 3)
             for x, y in (superellipse(2 * pi * i / samples, 0.57) for i in range(samples))]
            for w, depth, z in section
        ], seam=samples // 4)

    tray = seat_part("Molded seat tray", 0, [
        (0.214, 0.191, 0.397), (0.225, 0.202, 0.403),
        (0.239, 0.219, 0.412), (0.243, 0.224, 0.420),
        (0.236, 0.220, 0.427), (0.217, 0.201, 0.430),
    ])
    cushion = seat_part("Fitted cushion with shallow waterfall front", 1, [
        (0.214, 0.204, 0.422), (0.225, 0.209, 0.426), (0.229, 0.215, 0.434),
        (0.225, 0.212, 0.446), (0.215, 0.199, 0.453), (0.198, 0.183, 0.455),
    ])
    return [back, tray, cushion]


def circular_rings(section, samples):
    return [
        [(radius * cos(2 * pi * i / samples), radius * sin(2 * pi * i / samples), z)
         for i in range(samples)]
        for radius, z in section
    ]


def ottoman(distant):
    samples = 28 if distant else 64
    body = loft("Continuous molded cylindrical tub", 0, circular_rings([
        (0.273, 0.000), (0.307, 0.006), (0.323, 0.020),
        (0.330, 0.050), (0.331, 0.269), (0.327, 0.282), (0.313, 0.289),
    ], samples))
    cap = loft("Separate fitted drum cushion", 1, circular_rings([
        (0.294, 0.282), (0.323, 0.285), (0.332, 0.298), (0.335, 0.320),
        (0.333, 0.342), (0.326, 0.359), (0.311, 0.370), (0.285, 0.375),
        (0.234, 0.378),
    ], samples))
    rounds = 4 if distant else 8
    welt = closed_sweep("Single sewn circumferential welt", 3, circular_rings([
        (0.329 + 0.0028 * cos(2 * pi * i / rounds), 0.288 + 0.0028 * sin(2 * pi * i / rounds))
        for i in range(rounds)
    ], samples))
    return [body, cap, welt]


if __name__ == "__main__":
    out = Path(sys.argv[1])
    write_glb(out / "ring-back-visitor-chair-shell.glb", visitor_chair)
    write_glb(out / "cylinder-ottoman-shell.glb", ottoman)
