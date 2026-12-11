"""Inventory a self-contained glTF 2.0 GLB. Use before/after exports from the same pipeline."""

import argparse
import hashlib
import json
import struct
from collections import Counter
from pathlib import Path


def json_bytes(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode())


def inventory(path):
    file_size = path.stat().st_size
    with path.open("rb") as stream:
        if stream.read(12) != struct.pack("<4sII", b"glTF", 2, file_size):
            raise ValueError(f"{path} is not a complete glTF 2.0 GLB")
        chunks = {}
        while stream.tell() < file_size:
            length, tag = struct.unpack("<I4s", stream.read(8))
            start = stream.tell()
            if start + length > file_size or tag in chunks:
                raise ValueError(f"Invalid GLB chunk at {start - 8}")
            chunks[tag] = start, length
            stream.seek(start + length)
        offset, length = chunks[b"JSON"]
        stream.seek(offset)
        doc = json.loads(stream.read(length))
    bin_start, bin_size = chunks.get(b"BIN\0", (0, 0))
    views = doc.get("bufferViews", [])
    images = doc.get("images", [])
    if any("uri" in b for b in doc.get("buffers", [])) or any("uri" in i for i in images):
        raise ValueError("This inventory requires embedded resources. Include sidecars separately for multipart deliveries.")

    # Merge ranges so two image records referencing the same bytes count once.
    image_ranges = set()
    for image in images:
        view = views[image["bufferView"]]
        start = view.get("byteOffset", 0)
        end = start + view["byteLength"]
        if view["buffer"] != 0 or not 0 <= start <= end <= bin_size:
            raise ValueError("Invalid embedded image range")
        image_ranges.add((start, end))
    image_hashes = {}
    with path.open("rb") as stream:
        for start, end in sorted(image_ranges):
            stream.seek(bin_start + start)
            digest = hashlib.sha256()
            remaining = end - start
            while remaining:
                block = stream.read(min(remaining, 1024 * 1024))
                if not block:
                    raise ValueError("GLB ended inside an image")
                digest.update(block)
                remaining -= len(block)
            image_hashes.setdefault(digest.digest(), []).append(end - start)
    covered = last = 0
    for start, end in sorted(image_ranges):
        covered += max(0, end - max(last, start))
        last = max(last, end)

    nodes = doc.get("nodes", [])
    refs = Counter(node["mesh"] for node in nodes if "mesh" in node)
    batches = []
    for node in nodes:
        instancing = node.get("extensions", {}).get("EXT_mesh_gpu_instancing")
        if instancing:
            counts = {doc["accessors"][i]["count"] for i in instancing["attributes"].values()}
            if len(counts) != 1:
                raise ValueError("Inconsistent instanced attribute counts")
            batches.append(counts.pop())
    return {
        "file": str(path),
        "file_bytes": file_size,
        "embedded_image_bytes": covered,
        "other_binary_bytes_including_mesh_data": bin_size - covered,
        "container_and_metadata_bytes": file_size - bin_size,
        "json_chunk_bytes": chunks[b"JSON"][1],
        "node_records_json_bytes": json_bytes(nodes),
        "node_extras_json_bytes": sum(json_bytes(node["extras"]) for node in nodes if "extras" in node),
        "document_extras_json_bytes": json_bytes(doc["extras"]) if "extras" in doc else 0,
        "image_records": len(images),
        "distinct_encoded_images": len(image_hashes),
        "redundant_encoded_image_bytes_in_distinct_ranges": sum(sum(sizes[1:]) for sizes in image_hashes.values()),
        "material_records": len(doc.get("materials", [])),
        "mesh_records": len(doc.get("meshes", [])),
        "mesh_node_references": sum(refs.values()),
        "mesh_records_referenced_by_multiple_nodes": sum(count > 1 for count in refs.values()),
        "ext_mesh_gpu_instancing_nodes": len(batches),
        "ext_mesh_gpu_instancing_instances": sum(batches),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    print(json.dumps([inventory(path) for path in args.files], indent=2))
