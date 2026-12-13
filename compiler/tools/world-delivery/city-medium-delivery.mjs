/** Publish a Medium city as a KTX2 delivery: every map at its authored size and colour in
 * UASTC. Geometry, materials and levels are the pack's own. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gpuTextureTiers, stageCityGpuTextures } from "./city-gpu-textures.mjs";

export function stageMediumCity(source, destination, { cacheDirectory, workers, cli } = {}) {
  return stageCityGpuTextures({ source, destination, tier: "medium", maps: { ...gpuTextureTiers.medium },
    ...(cacheDirectory ? { cacheDirectory } : {}), ...(workers ? { workers } : {}), cli });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, "texture-cache": { type: "string" },
    workers: { type: "string" }, cli: { type: "string" } } });
  if (positionals.length !== 1 || !values.out)
    throw Error("Usage: node city-medium-delivery.mjs CITY.glb --out DIR/CITY.glb [--texture-cache DIR] [--workers N] [--cli PATH]\n"
      + "  CITY.glb is a city pack without texture streaming (SUPERSPEC_CITY_TEXTURE_LODS=0).\n"
      + "  KTX2 delivery requires the native materials CLI.");
  const { records, ...report } = await stageMediumCity(positionals[0], values.out, { cacheDirectory: values["texture-cache"],
    workers: values.workers ? Number(values.workers) : undefined, cli: values.cli });
  console.log(JSON.stringify({ ...report, keptUncompressed: records.filter(record => record.kept).length }, null, 2));
}
