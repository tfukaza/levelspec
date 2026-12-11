import { writeImmutable } from "../delivery/immutable-file.mjs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { createHash } from "node:crypto";
import { readPaintedLawn, readPreparedLawn, readPreparedLawnAtlas } from "./painted-lawn-prep.mjs";

const legacyBrush = () => import("../../crates/engine/src/worldspec/themes/kowloon/authoring/grass-field.mjs");

/** Supplement standard glTF fallback meshes with TreeSpec brush instances. */
export async function attachPaintedLawns(json, directory, resourceDir, folder, placements) {
  const fields = placements.filter(p => p.prototype.startsWith("grass-field-"));
  if (!fields.length) return;
  const sourceFile = await readFile(resolve(directory, "lawn-sources.json"), "utf8").catch(error => {
    if (error.code === "ENOENT") return null; // Previous builds contain only static tufts.
    throw error;
  });
  if (!sourceFile) return;
  const sources = JSON.parse(sourceFile);
  const templates = [];
  const io = new NodeIO();
  const legacy = sources.version === 2 ? undefined : await legacyBrush();
  // A consumer substitutes these layers only if every field has an authored template.
  for (const prototype of new Set(fields.map(p => p.prototype))) {
    let layers;
    if (sources.version === 2) {
      if (!Object.hasOwn(sources.templates, prototype)) return;
      layers = await readPreparedLawn(directory, sources.templates[prototype]);
    } else {
      const receiver = await readPaintedLawn(io, await readFile(resolve(directory, sources[prototype])));
      if (!receiver) return;
      const [positions, normals, colors] = receiver.fields;
      layers = legacy.paintedTuftLayers(receiver.width, receiver.depth, { positions, normals, colors })
        .map(values => Buffer.from(values.buffer, values.byteOffset, values.byteLength));
    }
    templates.push({ prototype, layers, placements: fields.filter(p => p.prototype === prototype) });
  }
  const parts = [];
  let length = 0;
  function append(bytes) {
    const byteOffset = length;
    parts.push(bytes);
    const pad = (4 - bytes.byteLength % 4) % 4;
    parts.push(Buffer.alloc(pad));
    length += bytes.byteLength + pad;
    return {byteOffset,byteLength:bytes.byteLength};
  }
  const atlas = append(sources.version === 2 && sources.atlas
    ? await readPreparedLawnAtlas(directory, sources.atlas)
    : await (legacy ?? await legacyBrush()).tuftPaintImage((await import("sharp")).default));
  const beds = templates.map(({layers, placements}) => ({
    layers: layers.map(append),
    placements: placements.map(({position, heading, scale, patch}) => ({
      position, heading, scale: scale ?? 1, ...(patch === undefined ? {} : { patch }),
    })),
  }));
  const bytes = Buffer.concat(parts);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0,24);
  const name = "chunk-" + hash + ".bin";
  await writeImmutable(resolve(resourceDir,name), bytes);
  const extras = json.scenes[json.scene ?? 0].extras;
  const buffer = extras.paintedLawn?.buffer ?? json.buffers.length;
  json.buffers[buffer] = {uri:folder+"/"+name,byteLength:bytes.length};
  extras.paintedLawn = { version:1, buffer, atlas, beds };
}
