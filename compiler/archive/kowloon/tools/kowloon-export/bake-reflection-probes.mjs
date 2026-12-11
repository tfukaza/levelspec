// Reflection captures for a packed map, traced by the Rust baker (`superspec bake --stage`)
// through the map's geometry under its lighting record.
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { fixtureLights, reflectors } from "./bounced-light.mjs";
import { bakeStage, lightingOf, zUp } from "../lighting/stage.mjs";
import { cityCompanionUris, entryBytes, localPath, readCityEntry, retargetLod, verifiedLod } from "./city-data-textures.mjs";
import { copyImmutable } from "../delivery/immutable-file.mjs";

// Game-space metres (Y up). Entries run from broad to local, so tighter boxes
// take priority. Capture the installed map after geometry or lighting edits.
const stoaProbes = [
  {
    id: "central-stoa",
    center: [0, 3, 0],
    min: [-36, -2, -36],
    max: [36, 15, 36],
    fade: 4,
  },
  {
    id: "east-arcade",
    center: [21.5, 2, 5],
    min: [14, 0, -16],
    max: [27, 6, 17],
    fade: 1.2,
  },
  {
    id: "liquor-room",
    center: [18.4, 1.55, 10.9],
    min: [15.6, 0, 8.7],
    max: [20.6, 2.95, 13.3],
    fade: 0.35,
  },
  {
    id: "duck-worktop",
    center: [18.46, 1.12, -3.75],
    min: [15.9, 0.03, -6.48],
    max: [19.12, 2.8, -2.48],
    fade: 0.22,
  },
  {
    id: "west-passage",
    center: [-4.65, 1.45, 0.35],
    min: [-6.85, -0.36, -3.85],
    max: [-1.38, 3.45, 3.82],
    fade: 0.30,
  },
];
// Upper west walkway under the arcade skylight. Keep this local to the Ultra review.
const arcadeProbe = {
  id: "west-upper-arcade",
  center: [-3.4, 5.2, 4.6],
  min: [-7.3, 3.15, -9.4],
  max: [0.75, 7.28, 9.4],
  fade: 0.4,
};
const width = 128,
  height = 64;

/**
 * Traces `probes` (game-space boxes and centers, Y up) through the map at `input` and adds their
 * panoramas to `record`. The map's lighting record lights them, with its shop fixtures as local
 * lights unless `fixtures` is false.
 */
export async function captureReflectionProbes(input, probes, record = { version: 1, width, height, probes: [] }, { fixtures = true } = {}) {
  const { json } = readCityEntry(await readFile(input));
  const extras = json.scenes[json.scene ?? 0].extras ?? {};
  const lighting = lightingOf(json);
  if (lighting?.version !== 1) throw Error("Reflection captures need the map's lighting record.");
  const mesh = await reflectors(json, dirname(resolve(input)), 0.005);
  const box = (a, b) => { const [p, q] = [zUp(a), zUp(b)]; return [p.map((v, i) => Math.min(v, q[i])), p.map((v, i) => Math.max(v, q[i]))]; };
  const baked = await bakeStage({
    lighting: fixtures ? { ...lighting, lights: [...lighting.lights, ...fixtureLights(extras.shopLightPositions)] } : lighting,
    meshes: [mesh],
    reflections: probes.map(probe => {
      const [min, max] = box(probe.min, probe.max);
      return { id: probe.id, min, max, center: zUp(probe.center), fade: probe.fade, width: record.width, height: record.height };
    }),
  });
  for (const probe of baked.reflections.probes) {
    const previous = record.probes.findIndex(p => p.id === probe.id);
    if (previous < 0) record.probes.push(probe);
    else record.probes[previous] = probe;
    console.log("Captured", probe.id);
  }
  return record;
}

async function publish(path, bytes) {
  const staged = path + "." + randomUUID() + ".tmp";
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(staged, bytes, { flag: "wx" });
    await rename(staged, path);
  } finally { await rm(staged, { force: true }); }
}

async function attachCapture(input, output, record, id) {
  const directory = dirname(resolve(input)), destination = resolve(output);
  if (resolve(input) === destination) throw Error("Use a separate output for the reflection-probe review entry.");
  const { json, tail } = readCityEntry(await readFile(input));
  const extras = json.scenes?.[json.scene ?? 0]?.extras;
  if (extras?.worldSpecLighting?.version !== 1) throw Error("Missing WorldSpec lighting in the target entry.");
  const probe = record.probes.find(probe => probe.id === id);
  if (!probe) throw Error("Missing captured reflection panorama: " + id);
  const field = structuredClone(extras.worldSpecReflectionProbes ?? { version: 1, width, height, probes: [] });
  const pixels = Buffer.from(probe.rgb, "base64");
  if (field.version !== 1 || field.width !== width || field.height !== height || pixels.length !== width * height * 3)
    throw Error("Reflection panorama dimensions do not match the target field.");
  // An older entry published its captures filtered; mixing a traced capture into it would draw two looks.
  if (field.encoding !== undefined)
    throw Error("The target entry publishes " + field.encoding + " reflections; republish it before attaching a capture.");
  const index = field.probes.findIndex(probe => probe.id === id);
  if (index >= 0) field.probes[index] = probe;
  else if (field.probes.length < 8) field.probes.push(probe);
  else throw Error("Published reflection fields support up to eight probes.");

  const lod = await verifiedLod(json, tail, directory);
  extras.worldSpecReflectionProbes = field;
  await retargetLod(json, lod, dirname(destination), basename(destination, ".glb") + "-data");
  const files = [...cityCompanionUris(json)].sort();
  for (const uri of files) {
    if (lod && uri === extras.cityLod) continue;
    await copyImmutable(localPath(directory, uri), localPath(dirname(destination), uri));
  }
  await publish(destination, entryBytes(json, tail));
  await publish(destination + ".files.json", JSON.stringify({ version: 1, entry: basename(destination), files }));
  console.log("Published", id, "in", destination);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    fixtures: { type: "string" }, attach: { type: "string" }, help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("Usage: node bake-reflection-probes.mjs MAP.glb PROBES.json [PROBE-ID] [--fixtures=off]\n"
      + "Capture from a raw pack with its companions. Select west-upper-arcade to capture the Ultra review probe only.\n"
      + "Attach an existing capture with MAP.glb PROBES.json PROBE-ID --attach STAGED.glb.");
    process.exit(0);
  }
  const [input, output, requested] = positionals;
  if (!input || !output || positionals.length > 3 || (values.attach && !requested)) throw Error("Supply the raw GLB path and probe JSON file. Use --help for usage.");
  if (values.fixtures !== undefined && values.fixtures !== "off") throw Error("--fixtures accepts off.");
  const probes = requested ? [...stoaProbes, arcadeProbe].filter(probe => probe.id === requested) : stoaProbes;
  if (!probes.length) throw Error("Unknown reflection capture: " + requested);
  const record = requested ? await readFile(output, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT" || values.attach) throw error;
  }) : undefined;
  if (record && (record.version !== 1 || record.width !== width || record.height !== height || record.encoding !== undefined)) {
    throw Error("Rebuild all reflection captures after changing the panorama format");
  }
  if (values.attach) await attachCapture(input, values.attach, record, requested);
  else {
    const captured = await captureReflectionProbes(input, probes, record, { fixtures: values.fixtures !== "off" });
    await publish(output, JSON.stringify(captured));
  }
}
