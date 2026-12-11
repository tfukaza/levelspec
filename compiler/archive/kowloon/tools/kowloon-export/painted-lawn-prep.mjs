import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { writeImmutable } from "../delivery/immutable-file.mjs";
import { nativeGeometryLane, PAINTED_LAWN_RECORD_BYTES } from "../delivery/native-geometry-lane.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export async function readPaintedLawn(io, file) {
  const doc = await io.readBinary(file);
  const spec = doc.getRoot().getDefaultScene()?.getExtras().treeSpecPaintedLawn;
  if (spec?.version !== 1) return;
  const turf = doc.getRoot().listMeshes()[0]?.listPrimitives()[0];
  const fields = ["POSITION", "NORMAL", "COLOR_0"].map(name => turf?.getAttribute(name)?.getArray());
  return { width: spec.width, depth: spec.depth, cells: spec.cells, fields };
}

function reliefGrid(positions) {
  // Old v1 receivers omitted cell counts. Their authored mesh is row-major
  // and starts each row at the same X coordinate.
  const stride = positions?.findIndex((x, i) => i > 0 && i % 3 === 0 && x === positions[0]) / 3;
  const rows = positions?.length / 3 / stride - 1;
  if (stride < 2 || !Number.isInteger(rows) || rows < 1) {
    throw Error("Painted lawn requires a rectangular authored relief grid.");
  }
  return [stride - 1, rows];
}

export async function readPreparedLawn(directory, { source, sourceSha256, data, dataSha256, layers }) {
  if (!Array.isArray(layers) || layers.length !== 3 || layers.some(count => !Number.isSafeInteger(count) || count < 0)
      || !/^[0-9a-f]{64}$/.test(dataSha256) || data !== `lawn-marks-${dataSha256}.bin`) {
    throw Error("Invalid staged painted lawn template. Recompile the stage.");
  }
  const [companion, bytes] = await Promise.all([readFile(resolve(directory, source)), readFile(resolve(directory, data))]);
  if (sourceSha256 !== hash(companion) || dataSha256 !== hash(bytes)
      || layers.reduce((sum, count) => sum + count * PAINTED_LAWN_RECORD_BYTES, 0) !== bytes.length) {
    throw Error(`Painted lawn source or prepared draw data changed for ${source}. Recompile the stage.`);
  }
  let offset = 0;
  return layers.map(count => {
    const end = offset + count * PAINTED_LAWN_RECORD_BYTES;
    const layer = bytes.subarray(offset, end);
    offset = end;
    return layer;
  });
}

export async function readPreparedLawnAtlas(directory, { data, sha256 }) {
  if (!/^[0-9a-f]{64}$/.test(sha256) || data !== `lawn-stamps-${sha256}.png`) {
    throw Error("Invalid staged painted lawn atlas. Recompile the stage.");
  }
  const bytes = await readFile(resolve(directory, data));
  if (hash(bytes) !== sha256) throw Error("The staged painted lawn atlas changed. Recompile the stage.");
  return bytes;
}

/** Compile each distinct receiving surface once, alongside the stock glTF fallback. */
export async function preparePaintedLawns(directory, cli, sources) {
  const templates = Object.create(null);
  const prepared = new Map();
  const io = new NodeIO();
  let lane, success = false;
  try {
    for (const [prototype, source] of Object.entries(sources)) {
      const file = await readFile(resolve(directory, source));
      const sourceSha256 = hash(file);
      if (!prepared.has(sourceSha256)) {
        const receiver = await readPaintedLawn(io, file);
        let template = null;
        if (receiver) {
          const { width, depth, cells, fields } = receiver;
          const size = [width, depth];
          lane ??= nativeGeometryLane(cli, "paint-lawn");
          let result;
          try { result = await lane.paintLawn(size, cells ?? reliefGrid(fields[0]), fields); }
          catch (error) { throw new Error(`${source}: ${error.message}`, { cause: error }); }
          const dataSha256 = hash(result.payload);
          const data = `lawn-marks-${dataSha256}.bin`;
          await writeImmutable(resolve(directory, data), result.payload);
          template = { layers: result.layers, data, dataSha256 };
        }
        prepared.set(sourceSha256, template);
      }
      const template = prepared.get(sourceSha256);
      if (template) templates[prototype] = { source, sourceSha256, ...template };
    }
    let atlas;
    if (lane) {
      const payload = await lane.paintLawnAtlas();
      const sha256 = hash(payload), data = `lawn-stamps-${sha256}.png`;
      await writeImmutable(resolve(directory, data), payload);
      atlas = { data, sha256 };
    }
    success = true;
    return { version: 2, templates, atlas };
  } finally { await lane?.close(!success); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, cli] = process.argv.slice(2);
  if (!directory || !cli) throw Error("Usage: node painted-lawn-prep.mjs <stage> <superspec-cli>");
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  console.log(JSON.stringify(await preparePaintedLawns(directory, cli, JSON.parse(input))));
}
