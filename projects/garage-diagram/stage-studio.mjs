import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = dirname(fileURLToPath(import.meta.url));
const entry = "scene.aml";
const composition = ".superspec-composition.json";
const output = fileURLToPath(new URL("../../generated/garage-diagram/studio/", import.meta.url));
const revision = "sources/authored";
const stagedSources = join(output, revision);
const runtimeCompanions = [
  ".superspec-project-settings.json",
  "garage.lighting.ts",
  "garage.lighting.json",
  "model-3.item.json",
  "model-3-detailed.glb",
  "greenmade-tote.item.json",
  "greenmade-tote.glb",
  "front-load-washer.item.json",
  "front-load-washer.glb",
];
const itemModules = [
  "left-storage.item.json",
  "left-cabinets.item.json",
  "left-shelf-gear.item.json",
  "left-sports-gear.item.json",
  "storage-bike.item.json",
  "workbench-zone.item.json",
  "laundry-zone.item.json",
];
const finishModules = ["garage-finish.material.ts", "garage-pegboard.material.ts"];
const modules = Object.fromEntries(await Promise.all([...itemModules, ...finishModules].map(async path =>
  [path, await readFile(join(source, path), "utf8")],
)));

const world = {
  items: [
    { id: "left-wall-storage", entry: "left-storage.item.json" },
    { id: "right-entry-workbench", entry: "workbench-zone.item.json" },
    { id: "right-rear-laundry", entry: "laundry-zone.item.json" },
  ],
};
const document = {
  schemaVersion: 1,
  kind: "world",
  entry,
  modules,
  parameters: {},
  seed: 0,
  resolution: 256,
  inspection: "final",
  mapping: "object",
  domain: [1, 1],
  base: { kind: "swatch" },
  target: { scope: "mesh", enabled: false },
  world,
};
const record = {
  schemaVersion: 1,
  kind: "world",
  entry: `${revision}/${entry}`,
  composition: `${revision}/${composition}`,
  assets: Object.fromEntries(runtimeCompanions.map(path => [path, `${revision}/${path}`])),
  lighting: null,
};

await mkdir(stagedSources, { recursive: true });
await Promise.all([entry, ...Object.keys(record.assets)].map(path =>
  copyFile(join(source, path), join(stagedSources, path)),
));
await writeFile(join(stagedSources, composition), JSON.stringify(document, null, 2) + "\n");
await writeFile(join(output, "project.studio.json"), JSON.stringify(record, null, 2) + "\n");
console.log(join(output, "project.studio.json"));

