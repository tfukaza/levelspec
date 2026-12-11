"""Regenerate the lower-resolution companions named by shipped image finishes."""

import json
import re
from pathlib import Path

import numpy as np
from PIL import Image


ASSETS = Path(__file__).resolve().parents[2] / "crates/engine/src/materialspec/assets"
SLOTS = {"texture": "srgb", "emissiveTexture": "srgb", "metallicRoughnessTexture": "data"}


def resize(source, target, edge, role):
    with Image.open(source) as image:
        width, height = image.size
        if max(width, height) <= edge:
            raise ValueError(f"{target.name} would duplicate {source.name}")
        size = tuple(max(1, round(n * edge / max(width, height))) for n in image.size)
        rgba = np.asarray(image.convert("RGBA"), dtype=np.float32) / 255
    alpha = rgba[:, :, 3]
    rgb = rgba[:, :, :3]
    if role == "srgb":
        rgb = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
        rgb *= alpha[:, :, None]

    def reduce(channel):
        return np.asarray(Image.fromarray(channel).resize(size, Image.Resampling.BOX))

    alpha = reduce(alpha)
    rgb = np.stack([reduce(rgb[:, :, i]) for i in range(3)], axis=2)
    if role == "srgb":
        rgb /= np.maximum(alpha[:, :, None], 1e-8)
        rgb = np.where(rgb <= 0.0031308, 12.92 * rgb, 1.055 * rgb ** (1 / 2.4) - 0.055)
    output = np.clip(np.dstack((rgb, alpha)) * 255, 0, 255).round().astype(np.uint8)
    result = Image.fromarray(output)
    if np.all(output[:, :, 3] == 255):
        result = result.convert("RGB")
    result.save(target, optimize=True)


def main():
    outputs = {}
    for file in sorted((ASSETS / "builtin").glob("*.material.ts")):
        record = json.loads(file.read_text().split("export default defineImageMaterial(", 1)[1].rsplit(");", 1)[0])
        for level in record.get("lods", []):
            for slot, role in SLOTS.items():
                near = record.get(slot)
                far = level["material"].get(slot)
                if not far or far == near:
                    continue
                match = re.fullmatch(r"@standard/images/([^/]+)-lod(\d+)\.png", far)
                if not match:  # A separately authored image belongs to its artist.
                    continue
                source = ASSETS / near.removeprefix("@standard/")
                target = ASSETS / far.removeprefix("@standard/")
                recipe = (source, target, int(match[2]), role)
                if target in outputs and outputs[target] != recipe:
                    raise ValueError(f"Conflicting filter inputs for {target.name}")
                outputs[target] = recipe
    for recipe in outputs.values():
        resize(*recipe)
    print(f"Rebuilt {len(outputs)} LOD images")


if __name__ == "__main__":
    main()
