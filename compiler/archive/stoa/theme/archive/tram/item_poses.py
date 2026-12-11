"""Publish the two ItemSpec door poses from the editable tram's GLB export.

The static importer selects a glTF scene. The scenes share every mesh and
material. Only the four door hierarchies need a second set of transforms.
"""

import argparse
import copy
import json
import struct
import subprocess
from pathlib import Path


def encode_service_paint(doc, chunk):
    image_index = next(i for i, image in enumerate(doc["images"]) if image["name"] == "stoa-service-color")
    image = doc["images"][image_index]
    view = doc["bufferViews"][image["bufferView"]]
    start, size = view.get("byteOffset", 0), view["byteLength"]
    binary = chunk[8:]
    encoder = Path(__file__).with_name("encode-service-paint.mjs")
    payload = subprocess.run(["node", str(encoder)], input=binary[start:start + size],
                             stdout=subprocess.PIPE, check=True).stdout
    if not payload.startswith(b"\xabKTX 20\xbb\r\n\x1a\n"):
        raise ValueError("Expected the Ultra service paint encoder to produce KTX2")
    old_end = (start + size + 3) & ~3
    padded = payload + bytes(-len(payload) % 4)
    shift = start + len(padded) - old_end
    for other in doc["bufferViews"]:
        if other.get("byteOffset", 0) >= old_end:
            other["byteOffset"] += shift
    view["byteLength"] = len(payload)
    image["mimeType"] = "image/ktx2"
    for texture in doc["textures"]:
        if texture.get("source") == image_index:
            texture.pop("source")
            texture.setdefault("extensions", {})["KHR_texture_basisu"] = {"source": image_index}
    for key in ("extensionsUsed", "extensionsRequired"):
        if "KHR_texture_basisu" not in doc.setdefault(key, []):
            doc[key].append("KHR_texture_basisu")
    binary = binary[:start] + padded + binary[old_end:]
    doc["buffers"][0]["byteLength"] += shift
    return struct.pack("<II", len(binary), 0x004E4942) + binary


def publish(source, destination):
    data = source.read_bytes()
    magic, version, length, json_size, kind = struct.unpack_from("<4s4I", data)
    if (magic, version, length, kind) != (b"glTF", 2, len(data), 0x4E4F534A):
        raise ValueError("Expected a complete glTF 2 binary export")
    doc = json.loads(data[20:20 + json_size])
    chunk = data[20 + json_size:]
    binary_length, chunk_type = struct.unpack_from("<II", chunk)
    if binary_length != len(chunk) - 8 or chunk_type != 0x004E4942:
        raise ValueError("Expected one embedded geometry buffer")
    animations = doc.pop("animations")
    if len(animations) != 1 or animations[0]["name"] != "DoorClose":
        raise ValueError("Expected the tram's DoorClose action")
    clip = animations[0]
    translations = {}
    for channel in clip["channels"]:
        target = channel["target"]
        node = target["node"]
        if target["path"] != "translation" or "door" not in doc["nodes"][node]["name"].lower():
            raise ValueError("Unexpected non-door motion in the authored tram")
        sampler = clip["samplers"][channel["sampler"]]
        accessor = doc["accessors"][sampler["output"]]
        view = doc["bufferViews"][accessor["bufferView"]]
        if (sampler.get("interpolation", "LINEAR") not in ("LINEAR", "STEP")
                or accessor["type"] != "VEC3" or accessor["componentType"] != 5126
                or view["buffer"] != 0 or "sparse" in accessor):
            raise ValueError("Unsupported animated translation layout")
        start = 8 + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        end = start + (accessor["count"] - 1) * view.get("byteStride", 12)
        initial = struct.unpack_from("<3f", chunk, start)
        default = doc["nodes"][node].get("translation", [0, 0, 0])
        if any(abs(a - b) > 1e-5 for a, b in zip(initial, default)):
            raise ValueError("The default mesh pose must match the open doors")
        translations[node] = list(struct.unpack_from("<3f", chunk, end))
    if len(translations) != 4:
        raise ValueError("Expected two sliding doors on each deck")

    # glTF nodes have one parent, so duplicate the children of each moving
    # door as well. The new nodes reference the same primitive buffers.
    def copy_subtree(index):
        node = copy.deepcopy(doc["nodes"][index])
        if "children" in node:
            node["children"] = [copy_subtree(child) for child in node["children"]]
        if index in translations:
            node["translation"] = translations[index]
        doc["nodes"].append(node)
        return len(doc["nodes"]) - 1

    open_scene = doc["scenes"][doc.get("scene", 0)]
    open_roots = open_scene["nodes"]
    if not translations.keys() <= set(open_roots):
        raise ValueError("Expected the four movable doors at the scene root")
    moving = [n for n in open_roots if n in translations]
    closed = {n: copy_subtree(n) for n in moving}
    groups = {
        "Body and glazing": ["Body structure and livery", "Lower window ribbon", "Upper panoramic window ribbon",
                             "Glazing posts and exterior panel joints"],
        "Running gear": ["Running gear and deck plates", "Traction bogies and disc brakes"],
        "Cab": ["Cab lights and destination signs", "Both driver's stations and fare equipment"],
        "Passenger saloons": ["Street and Terrace saloon furniture", "Printed signs and passenger fittings", "Saloon fittings"],
        "Passenger stair": ["Continuous passenger stair and guards"],
        "Roof and electrical": ["Crown and overhead collector", "Pantograph, insulators and HV equipment"],
        "Door operators": ["Boarding equipment"],
    }
    scenes = [{"name": "Boarding", "nodes": open_roots},
              {"name": "Travel", "nodes": [closed.get(n, n) for n in open_roots]}]
    assigned = set(moving)
    for label, prefixes in groups.items():
        nodes = [n for n in open_roots if doc["nodes"][n]["name"].startswith(tuple(prefixes))]
        if not nodes or assigned.intersection(nodes):
            raise ValueError(f"Empty or overlapping tram part: {label}")
        scenes.append({"name": label, "nodes": nodes})
        assigned.update(nodes)
    if set(open_roots) != assigned:
        raise ValueError(f"Unassigned tram geometry: {set(open_roots) - assigned}")
    scenes.extend([{"name": "Sliding doors open", "nodes": moving},
                   {"name": "Sliding doors closed", "nodes": [closed[n] for n in moving]}])
    finishes = open_scene.get("extras", {}).get("worldSpecFinishes")
    if finishes:
        for scene in scenes:
            scene["extras"] = {"worldSpecFinishes": finishes}
    doc["scenes"] = scenes
    doc["scene"] = 0
    chunk = encode_service_paint(doc, chunk)
    text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    text += b" " * (-len(text) % 4)
    result = struct.pack("<4s4I", magic, version, 20 + len(text) + len(chunk), len(text), kind)
    destination.write_bytes(result + text + chunk)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    publish(args.source, args.destination)
