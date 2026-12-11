"""Portable surface tiles for fabricated metal, running gear and laminated timber."""

from pathlib import Path

import bpy
import numpy as np


CATALOG = Path(__file__).resolve().parents[5] / "materialspec" / "assets" / "images"


def source(name):
    # Read bytes without Blender's display transform. Arrays use PNG row order.
    image = bpy.data.images.load(str(CATALOG / (name + ".png")), check_existing=False)
    image.colorspace_settings.name = "Non-Color"
    width, height = image.size
    rgba = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(rgba)
    bpy.data.images.remove(image)
    return rgba.reshape(height, width, 4)[::-1, :, :3] * 255


def reduce(image, factor):
    h, w, d = image.shape
    return image.reshape(h // factor, factor, w // factor, factor, d).mean(axis=(1, 3))


def ramp(a, b, field):
    t = np.clip((field - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def normal_from_slopes(dx, dy):
    vector = np.stack((-dx, dy, np.ones_like(dx)), axis=-1)
    return 127.5 * (1 + vector / np.linalg.norm(vector, axis=-1, keepdims=True))


def properties(roughness, metalness):
    r, m = np.broadcast_arrays(roughness, metalness)
    return 255 * np.stack((np.ones_like(r), r, m), axis=-1)


def brushed():
    # The industrial plug strips the photographed lighting from its catalog
    # metal, retaining its grain primarily in normals and micro-roughness.
    color = reduce(source("brushed-metal"), 2)
    shade = color.mean(axis=2)
    soft = sum(np.roll(shade, i, axis=0) for i in range(-4, 5)) / 9
    pigment = (245 + .35 * (shade - soft))[:, :, None] * np.ones(3)
    normal = reduce(source("brushed-metal-normal"), 2)
    normal[:, :, :2] = 127.5 + (normal[:, :, :2] - 127.5) * .32
    normal[:, :, 2] = 254
    rough = reduce(source("brushed-metal-properties"), 2)[:, :, 1] / 255
    return pigment, normal, properties(.26 + .24 * rough, .92)


def casting():
    # The rusted pipe uses the color of catalog oxide only within the
    # corrosion mask. Preserve a graphite casting with small breaks in its
    # black finish; exposed oxide is dielectric and reflects diffusely.
    oxide = reduce(source("rust"), 4)
    chroma = oxide[:, :, 0] - oxide[:, :, 2]
    tone = oxide.mean(axis=2) / 255
    islands = ramp(48, 81, chroma) * ramp(.27, .44, tone)
    sand = tone - sum(np.roll(tone, i, axis=1) for i in (-3, -1, 1, 3)) / 4
    # Subtle foundry skin persists on the protected stock.
    steel = np.array([91, 97, 98]) + (sand * 26 + (tone - .32) * 14)[:, :, None]
    patina = np.array([60, 41, 32]) + tone[:, :, None] * np.array([115, 65, 39])
    pigment = steel * (1 - islands[:, :, None]) + patina * islands[:, :, None]
    relief = sand * .18 + islands * .22
    dx = np.roll(relief, -1, axis=1) - np.roll(relief, 1, axis=1)
    dy = np.roll(relief, -1, axis=0) - np.roll(relief, 1, axis=0)
    return pigment, normal_from_slopes(dx, dy), properties(.45 + .41 * islands, .69 * (1 - islands))


def rotor():
    size = 384
    y, x = (np.indices((size, size)) + .5 - size / 2) * (.384 / size)
    radius = np.hypot(x, y)
    angle = np.arctan2(y, x)
    # A trued, swept annulus and a dull unswept bell on a 364 mm disc.
    track = ramp(.117, .124, radius) * (1 - ramp(.178, .182, radius))
    turning = .52 * np.sin(radius * 1880) + .27 * np.sin(radius * 1360 + .2 * np.cos(angle * 3))
    score = sum(np.exp(-((radius - r) / .00075)**2) for r in (.129, .142, .163, .173))
    anneal = np.sin(radius * 167 - .17 * np.cos(angle * 2))
    cast_color =  np.array([89, 80, 69]) + (anneal * 5)[:, :, None]
    swept = np.array([167, 166, 156]) + (turning * 6 - score * 15)[:, :, None]
    swept += (1 + anneal[:, :, None]) * np.array([2., .8, -.7])
    pigment = cast_color * (1 - track[:, :, None]) + swept * track[:, :, None]
    slope = track * (.085 * turning - .06 * score)
    normal = normal_from_slopes(np.cos(angle) * slope, np.sin(angle) * slope)
    return pigment, normal, properties(.61 - track*(.29 - .065*score - .035*turning), .57 + track*.36)


def timber():
    # The shop atlas contains four identified long-grain boards. Pick a clean
    # continuous section inside its padding, at the catalog's 494 texels/m.
    atlas = source("shop-timber")
    output = {}
    for name, left, tint in (("cherry", 268, (146, 99, 72)), ("ash", 524, (164, 129, 94))):
        board = reduce(atlas[164:1188, left:left + 224], 2)
        # Its long direction becomes texture U; preserve the source aspect.
        grain = np.transpose(board.mean(axis=2), (1, 0))
        grain -= np.median(grain)
        pore = grain - (np.roll(grain, 2, axis=0) + np.roll(grain, -2, axis=0)) / 2
        pigment = np.array(tint) + np.clip(.45 * grain, -24, 24)[:, :, None]
        normal = normal_from_slopes(np.zeros_like(pore), .002 * pore)
        output[name] = pigment, normal, None
    return output


def hardware_maps():
    return {"nickel": brushed(), "casting": casting(), "rotor": rotor(), **timber()}
