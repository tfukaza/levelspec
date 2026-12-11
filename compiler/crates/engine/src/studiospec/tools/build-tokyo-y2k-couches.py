"""Build the two freestanding Tokyo Y2K couches in metres, Z-up.

Pass the destination folder for the canonical GLB companions. Scene 0 is the
close rendition and scene 1 preserves attachment and upholstery fit at distance.
"""

from math import cos, hypot, pi, radians, sin, sqrt
from pathlib import Path
import runpy
import sys


seating = runpy.run_path(str(Path(__file__).with_name("build-tokyo-y2k-seating.py")))
loft = seating["loft"]
spline = seating["spline"]
superellipse = seating["superellipse"]
write_glb = seating["write_glb"]


def smoothstep(value):
    t = max(0, min(1, value))
    return t * t * (3 - 2 * t)


def serpentine(distant):
    # Each station gives X, centerline Y, section depth, and shoulder height.
    # Short tapered stations round the two ends from the same solid side profile.
    stations = list(spline([
        (-1.370, -0.058, 0.094, 0.464),
        (-1.353, -0.063, 0.343, 0.496),
        (-1.299, -0.090, 0.727, 0.554),
        (-1.180, -0.133, 0.821, 0.620),
        (-0.943, -0.182, 0.868, 0.728),
        (-0.650, -0.191, 0.871, 0.774),
        (-0.319, -0.118, 0.811, 0.748),
        (0.000, 0.009, 0.775, 0.701),
        (0.317, 0.147, 0.810, 0.731),
        (0.638, 0.212, 0.901, 0.778),
        (0.944, 0.195, 0.923, 0.735),
        (1.165, 0.143, 0.839, 0.666),
        (1.289, 0.084, 0.703, 0.603),
        (1.349, 0.055, 0.345, 0.544),
        (1.376, 0.044, 0.094, 0.516),
    ], 2 if distant else 4))

    def place(frame, across, z):
        x, y, depth, _ = frame
        return x, y + across * depth, z

    def body_profile(frame):
        x, _, _, top = frame
        end = smoothstep((1.365 - abs(x)) / 0.17)
        bottom = 0.080 * (1 - end)
        profile = [
            (-0.36, bottom), (0.31, bottom), (0.41, bottom + 0.026),
            (0.475, bottom + 0.088), (0.507, 0.222 + 0.06 * (1 - end)),
            (0.520, top - 0.140), (0.495, top - 0.069), (0.434, top - 0.019),
            (0.367, top), (0.315, top - 0.005), (0.264, top - 0.028),
            (0.209, top - 0.076), (0.142, min(0.410, top - 0.086)), (0.090, 0.348),
            (0.021, 0.313), (-0.298, 0.319), (-0.445, 0.325),
            (-0.492, 0.299), (-0.527, 0.232), (-0.502, 0.157 + 0.035 * (1 - end)),
            (-0.446, bottom + 0.055),
        ]
        closing = smoothstep((abs(x) - 1.188) / 0.180)
        cap_angles = [-138, -48, -34, -22, -10, 4, 18, 32, 47, 62, 77,
                      93, 108, 122, 135, 150, 164, 177, 189, 201, 213]
        cap_middle = 0.259 + 0.020 * max(0, x)
        return [
            (
                (1 - closing) * across + closing * 0.477 * cos(radians(angle)),
                (1 - closing) * z + closing * (cap_middle + 0.094 * sin(radians(angle))),
            )
            for (across, z), angle in zip(profile, cap_angles)
        ]

    def frame_at(target):
        for left, right in zip(stations, stations[1:]):
            if left[0] <= target <= right[0]:
                t = (target - left[0]) / (right[0] - left[0])
                return tuple(a + (b - a) * t for a, b in zip(left, right))
        raise ValueError("Cushion extent lies beyond the couch shell")

    def body_ring(frame):
        profile = body_profile(frame)
        if not distant:
            cycle = list(spline([profile[-1], *profile, *profile[:2]], 2))
            profile = cycle[2:2 + 2 * len(profile)]
        return [place(frame, y, max(0, z)) for y, z in profile]

    body = loft("One-piece S-curve molded couch chassis", 0, [
        body_ring(frame) for frame in stations
    ], seam=0)
    pad_sides = 40 if distant else 96
    seat_outline = [superellipse(i * 2 * pi / pad_sides, 0.53) for i in range(pad_sides)]
    seat = loft("Continuous roll seat", 1, [
        [place(frame_at(1.246 * radius * x), -0.153 + 0.351 * radius * y,
               z - 0.006 * max(0, y) + 0.002 * x * x) for x, y in seat_outline]
        for z, radius in [(0.302, 0.88), (0.315, 0.956), (0.336, 0.990),
                          (0.368, 1.0), (0.392, 0.984), (0.414, 0.935), (0.421, 0.85)]
    ], seam=pad_sides // 4)

    def back_ring(frame):
        x = frame[0]
        tip = max(0, (abs(x) - 1.03) / 0.184)
        radius = sqrt(max(0.012, 1 - tip * tip))
        front = sorted((height, across) for across, height in body_profile(frame)[10:14])
        top = min(frame[3] - 0.063, front[-1][0] - 0.016)
        middle = (0.370 + top) / 2

        def shell_at(z):
            for (low, a), (high, b) in zip(front, front[1:]):
                if low <= z <= high:
                    return a + (b - a) * (z - low) / (high - low)
            return front[0][1] if z < front[0][0] else front[-1][1]

        ring = []
        for y, v in back_outline:
            z = middle + (top - middle) * radius * v
            across = shell_at(z) + 0.008 + radius * (0.069 * y - 0.039)
            ring.append(place(frame, across, z))
        return ring

    back_sides = 12 if distant else 24
    back_outline = [superellipse(i * 2 * pi / back_sides, 0.55) for i in range(back_sides)]
    end = 1.214
    shoulder = (1.098, 1.147, 1.178, 1.197, 1.208, end)
    back_positions = sorted({*(frame[0] for frame in stations if abs(frame[0]) < 1.085),
                             *shoulder, *(-x for x in shoulder)})
    back = loft("Continuous swept back cushion", 1, [
        back_ring(frame_at(x)) for x in back_positions
    ], seam=back_sides * 3 // 4)
    return [body, seat, back]


def crescent(distant):
    def crest(angle):
        # The low entry at -X opens the profile. The opposite side curls upward
        # to shoulder height before joining the full back.
        side_x, side_y = cos(angle), sin(angle)
        back = smoothstep((side_y + 0.67) / 1.68)
        wing = smoothstep((side_y + 0.82) / 0.78) * max(0, side_x) ** 2
        return 0.347 + 0.423 * back + 0.155 * wing

    def offset(x):
        return 0.035 * x - 0.067 * x * x

    sides = 32 if distant else 72
    outline = [
        (*superellipse(j * 2 * pi / sides, 0.76), crest(j * 2 * pi / sides))
        for j in range(sides)
    ]
    body = loft("One-piece asymmetric capsule shell", 0, [
        [(rx * x, ry * y + offset(x), z + rise * (top - 0.347)) for x, y, top in outline]
        for z, rise, rx, ry in [
            (0.000, 0.00, 0.824, 0.368), (0.008, 0.00, 0.871, 0.408),
            (0.034, 0.00, 0.917, 0.448), (0.082, 0.00, 0.951, 0.478),
            (0.136, 0.04, 0.967, 0.491), (0.224, 0.34, 0.963, 0.486),
            (0.293, 0.82, 0.947, 0.471), (0.328, 0.99, 0.927, 0.451),
            (0.345, 1.00, 0.904, 0.429), (0.347, 1.00, 0.878, 0.401),
            (0.337, 0.985, 0.849, 0.375), (0.321, 0.950, 0.826, 0.351),
            (0.312, 0.80, 0.807, 0.338), (0.305, 0.45, 0.794, 0.330),
            (0.295, 0.00, 0.779, 0.320),
        ]
    ], seam=sides // 4)

    def pad(name, center, width, depth):
        pad_sides = 16 if distant else 40
        section = [(0.309, 0.90), (0.320, 0.97), (0.346, 1), (0.379, 0.998),
                   (0.400, 0.961), (0.412, 0.886), (0.416, 0.810)]
        if not distant:
            section[3:4] = [(0.375, 0.998), (0.378, 0.995), (0.380, 0.990), (0.383, 0.992)]
        return loft(name, 1, [
            [(center + width * factor * x, -0.032 + depth * factor * y + offset(center),
              z - 0.011 * max(0, y) + 0.004 * x * x)
             for x, y in (superellipse(j * 2 * pi / pad_sides, 0.47) for j in range(pad_sides))]
            for z, factor in section
        ], seam=pad_sides // 4)

    back_rows = 22 if distant else 56
    back_sides = 12 if distant else 24
    back_rings = []
    for row in range(back_rows + 1):
        angle = -0.21 + (pi + 0.43) * row / back_rows
        fade = smoothstep(min(row, back_rows - row) / (0.17 * back_rows))
        sx, sy = superellipse(angle, 0.79)
        nx, ny = cos(angle) / 0.84, sin(angle) / 0.344
        normal_length = hypot(nx, ny)
        upper = 0.365 + fade * (crest(angle) - 0.420)
        lower = 0.317
        tuck = 0.019 * (1 - fade)
        back_rings.append([
            (0.839 * sx + ((0.025 + 0.036 * fade) * depth - tuck) * nx / normal_length,
             0.354 * sy + offset(sx) + ((0.025 + 0.036 * fade) * depth - tuck) * ny / normal_length,
             (upper + lower) / 2 + (upper - lower) / 2 * height)
            for depth, height in (superellipse(j * 2 * pi / back_sides, 0.58) for j in range(back_sides))
        ])

    return [body, pad("Left fitted seat cushion", -0.408, 0.395, 0.344),
            pad("Right fitted seat cushion", 0.399, 0.401, 0.339),
            loft("Connected wraparound inner cushion", 1, back_rings, seam=back_sides * 3 // 4)]


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    write_glb(directory / "serpentine-sofa-shell.glb", serpentine)
    write_glb(directory / "crescent-loveseat-shell.glb", crescent)
