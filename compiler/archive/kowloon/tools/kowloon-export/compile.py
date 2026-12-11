"""Compile the editable scene in bounded pieces. Repeated exterior props need just one native build."""
import argparse
import json
import os
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
import subprocess
import tempfile
from shutil import copyfile
from pathlib import Path
from xml.etree import ElementTree as ET
from fixture_mounts import planter_light_mount
from maintenance_layout import native_source as maintenance_source
from vines.source import build_vines
from wayfinding.source import fit as wayfinding_station, native_source as wayfinding_source, passage_lamp_fits
from wayfinding.drain import drain_station, native_source as drain_source

source_root = Path(__file__).resolve().parents[2]
graphics_profiles = json.loads((source_root / "crates/graphics/src/profiles.json").read_text(encoding="utf-8"))
geometry_levels = graphics_profiles["parameters"]["assets.geometryDetail"]["values"]

parser = argparse.ArgumentParser()
parser.add_argument("scene", type=Path)
parser.add_argument("cli")
parser.add_argument("output", type=Path)
parser.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1),
                    help="maximum independent native prototype exports (default: up to four)")
parser.add_argument("--graphics-detail", type=int, choices=geometry_levels, default=0,
                    help="building rendition: 0 as authored, 1 reduced, 2 minimal, 3 Ultra candidate")
parser.add_argument("--variant-budget", type=int, default=None, metavar="N",
                    help="shapes each building part type draws from its catalogue, 0 to 64; 0 is unlimited "
                         "(default: 4, 2 or 1 by graphics detail)")
args = parser.parse_args()
if args.jobs < 1:
    parser.error("--jobs must be positive")
if args.variant_budget is not None and not 0 <= args.variant_budget <= 64:
    parser.error("--variant-budget must be from 0 to 64")
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
project = args.scene.resolve().parent
root = ET.parse(args.scene).getroot()
arena = source_root / "crates/engine/src/worldspec/themes/kowloon/assets/materials/arena"


def image_material(path):
    """The record of a `defineImageMaterial({...})` file, read as the Rust catalog reads it."""
    text = path.read_text(encoding="utf-8")
    start = text.index("export default defineImageMaterial(") + len("export default defineImageMaterial(")
    return json.loads(text[start:text.rindex(");")])


# An empty <material id="m-NAME"/> takes the Kowloon arena finish NAME.
for material in root.findall("material"):
    path = arena / (material.get("id", "").removeprefix("m-") + ".material.ts")
    if path.is_file() and set(material.attrib) == {"id"}:
        finish = image_material(path)
        for field in ("color", "repeat", "roughness", "metalness"):
            material.set(field, str(finish[field]))
        if "texture" in finish:
            material.set("texture", "superspec-material:" + finish["texture"].removeprefix("@standard/images/"))
city = root.find("city")
frontages = {}
if any(prop.tag in ("road", "avenue") for prop in city):
    frontages = json.loads(subprocess.check_output([args.cli, "city-frontages", str(args.scene)]))
root.remove(city)


def export(target, command, aml, *options):
    # Preserve the last usable asset if the compiler rejects the edited scene.
    with tempfile.NamedTemporaryFile(dir=out, delete=False) as stream:
        temporary = Path(stream.name)
    try:
        with temporary.open("wb") as stream:
            subprocess.run([args.cli, command, str(aml), *options], stdout=stream, check=True)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def compile_part(name, source, tree=False):
    aml = out / (name + ".aml")
    ET.ElementTree(source).write(aml, encoding="utf-8")
    if tree:
        export(out / (name + ".glb"), "glb", aml, "--foliage-lods", name)
    else:
        export(out / (name + ".glb"), "glb", aml, "--textures", "png", "--no-uv")


def compile_passage_drain(root, city, masonry):
    if city.find("passage-drain") is not None:
        return False
    station = drain_station(root, city, masonry)
    if station is None:
        return False
    compile_part("passage-drain", drain_source(station))
    return True


def compile_wayfinding(root, city, masonry):
    if city.find("passage-stencil") is not None:
        return False
    station = wayfinding_station(root, masonry, city)
    if station is None:
        return False
    compile_part("wayfinding", wayfinding_source(station))
    return True


def compile_maintenance(root, city):
    if city.find("maintenance-station") is not None:
        return False
    source = maintenance_source(root, city, args.cli)
    if source is None:
        return False
    compile_part("maintenance", source)
    return True


for material in root.findall("material"):
    texture = material.get("texture", "")
    if texture and not texture.startswith(("superspec-material:", "@standard/images/")):
        copyfile(project / texture, out / texture)
arena = out / "arena.aml"
ET.ElementTree(root).write(arena, encoding="utf-8")
with ThreadPoolExecutor(max_workers=min(2, args.jobs)) as pool:
    visual = pool.submit(export, out / "arena.glb", "glb", arena, "--textures", "png", "--no-uv")
    collision = pool.submit(export, out / "collision.glb", "glb", arena, "--collision", "--no-uv")
    visual.result()
    collision.result()
brushes = json.loads(subprocess.check_output([args.cli, "masonry-brushes", str(out / "collision.glb")]))
(out / "stoacity-masonry.json").write_text(json.dumps(brushes,indent=2)+"\n")
lawn_sources = {}
prototypes = {}
placements = []
jobs = []
for prop in city:
    if (prop.tag == "passage-sign-lamp" and prop.get("id") == "arcade-passage-sign-lamp"
            and not passage_lamp_fits(root, brushes, city, prop)):
        continue
    intrinsic = {k: v for k, v in prop.attrib.items() if k not in ("id", "position", "heading", "count", "step", "scale")}
    procedural = (prop.tag == "building" and prop.get("model") is None
                  and prop.get("facade-kit") != "legacy")
    if procedural and prop.attrib["id"] in frontages:
        intrinsic.setdefault("street-sides", " ".join(map(str, frontages[prop.attrib["id"]])))
    # The original lot ID is the seed when the author leaves it implicit.
    prototype_id = prop.attrib["id"] if procedural and "seed" not in intrinsic else "prototype"
    # A tier pack draws every building at one rendition. A building that states
    # its own level keeps it. Collision comes from the arena and is unaffected.
    if prop.tag == "building" and args.graphics_detail:
        intrinsic.setdefault("graphics-detail", str(args.graphics_detail))
    # Likewise the variants per part type. Unstated, each building's level decides.
    if prop.tag == "building" and args.variant_budget is not None:
        intrinsic.setdefault("variant-budget", str(args.variant_budget))
    # A courtyard belongs to the local prototype. Placement coordinates are applied later.
    boundaries = []
    for child in prop:
        boundary = deepcopy(child)
        if boundary.tail is not None and not boundary.tail.strip():
            boundary.tail = None
        boundaries.append(boundary)
    body = prop.text if prop.text and prop.text.strip() else None
    key = (prop.tag, prototype_id, tuple(sorted(intrinsic.items())), body,
           tuple(ET.tostring(child) for child in boundaries))
    if key not in prototypes:
        name = f"{prop.tag}-{len(prototypes)}"
        if prop.tag == "grass-field":
            companion = (project / prop.attrib["src"]).resolve()
            relative = companion.relative_to(project)
            target = out / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            copyfile(companion, target)
            lawn_sources[name] = relative.as_posix()
        source = ET.Element("architecture", version="1", id=name)
        prototype = ET.SubElement(ET.SubElement(source, "city"), prop.tag, id=prototype_id, position="0 0 0", **intrinsic)
        prototype.text = body
        prototype.extend(boundaries)
        jobs.append((name, source, prop.tag == "tree"))
        prototypes[key] = name
    origin = list(map(float, prop.attrib["position"].split()))
    step = list(map(float, prop.get("step", "0 0 0").split()))
    for i in range(int(prop.get("count", "1"))):
        placement = dict(prototype=prototypes[key], heading=float(prop.get("heading", 0)),
                         position=[v + i*d for v, d in zip(origin, step, strict=True)])
        if "scale" in prop.attrib:
            placement["scale"] = float(prop.attrib["scale"])
        if prop.tag == "grass-field" and prop.get("id"):
            # Repeated placements still belong to their one authored patch.
            placement["patch"] = prop.attrib["id"]
        if (
            prop.tag == "ceiling-twin-strip"
            and prop.get("enclosed") == "true"
            and prop.get("id", "").startswith("arcade-lower-light-")
        ):
            placement["lowerArcadeBatten"] = True
        if prop.tag in ("ceiling-twin-strip", "ceiling-bulkhead") and prop.get("id", "").startswith("arcade-light-"):
            mount = planter_light_mount(root, prop.tag, placement["position"])
            if mount:
                placement["planterLight"] = mount
        placements.append(placement)


# IDs and companion files are settled before any concurrent compiler reads.
with ThreadPoolExecutor(max_workers=args.jobs) as pool:
    exports = [pool.submit(compile_part, name, source, tree) for name, source, tree in jobs]
    dressing = [
        ("maintenance", pool.submit(compile_maintenance, root, city)),
        ("vines", pool.submit(build_vines, root, city, out / "vines.glb", project, args.cli)),
        ("wayfinding", pool.submit(compile_wayfinding, root, city, brushes)),
        ("passage-drain", pool.submit(compile_passage_drain, root, city, brushes)),
    ]
    for result in exports:
        result.result()
    for name, result in dressing:
        if result.result():
            placements.append(dict(prototype=name, position=[0, 0, 0], heading=0))

(out / "placements.json").write_text(json.dumps(placements, indent=2))

lawn_templates = subprocess.check_output(
    ["node", str(Path(__file__).with_name("painted-lawn-prep.mjs")), str(out), args.cli],
    input=json.dumps(lawn_sources), text=True,
) if lawn_sources else json.dumps({"version": 2, "templates": {}})
with tempfile.NamedTemporaryFile(dir=out, mode="w", encoding="utf-8", delete=False) as stream:
    stream.write(lawn_templates)
    template_index = Path(stream.name)
try:
    template_index.replace(out / "lawn-sources.json")
finally:
    template_index.unlink(missing_ok=True)
