"""Expose the plug's three main castings as separate ItemSpec finish receivers."""

import json
import struct


BENCH_OCTAGONS = (
    (
        "Plug | cast aluminum",
        ("Cable clamp | broad octagonal base", "Cable clamp | stepped octagonal cap"),
    ),
    ("Plug | warm slate enamel", ("Housing | armored casting",)),
)


def tag_plug_body_castings(path):
    """Append material aliases without touching the original GLB buffer payload."""
    data = path.read_bytes()
    magic, version, size, json_size, json_type = struct.unpack_from("<4sIII4s", data)
    if (magic, version, size, json_type) != (b"glTF", 2, len(data), b"JSON"):
        raise ValueError(f"Expected a glTF 2.0 binary from Blender at {path}")
    document = json.loads(data[20:20 + json_size])
    materials = document["materials"]
    if len(materials) != 10:
        raise ValueError("Expected ten stock material slots before adding the casting aliases")
    meshes = {mesh["name"]: mesh for mesh in document["meshes"]}
    for source, receivers in BENCH_OCTAGONS:
        original = next(index for index, material in enumerate(materials)
                        if material["name"] == source)
        slot = len(materials)
        materials.append(materials[original].copy())
        for receiver in receivers:
            primitive, = meshes[receiver]["primitives"]
            if primitive["material"] != original:
                raise ValueError(f"{receiver} no longer uses {source}")
            primitive["material"] = slot
    payload = json.dumps(document, separators=(",", ":")).encode("utf-8")
    payload += b" " * (-len(payload) % 4)
    binary = data[20 + json_size:]
    header = struct.pack("<4sIII4s", magic, version, 20 + len(payload) + len(binary),
                         len(payload), json_type)
    path.write_bytes(header + payload + binary)
