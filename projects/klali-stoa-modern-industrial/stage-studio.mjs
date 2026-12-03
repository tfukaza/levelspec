import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryAssets } from "../../../superspec/tools/libraries.mjs";
import { worldProjectSettingsAsset } from "../../../superspec/browser/model/world-project-settings.ts";

const entry = "scene.aml";
const lighting = "stoa-painterly.lighting.ts";
const delivery = ".superspec-graphics-delivery.json";
const world = JSON.parse(readFileSync(new URL("studio-props.json", import.meta.url), "utf8"));
const poses = ["views.json", "perimeter-route.json", "lighting-views.json"].flatMap(path =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")));
// The connected game uses Three's Y-up frame. Studio stores authored Z-up metres.
const studioPoint = ([x, y, z]) => [x, -z, y];
const views = poses.map(({ name, eye, target }) => ({
  id: name, position: studioPoint(eye), target: studioPoint(target),
  projection: "perspective", fov: 60, frameAspect: 16 / 9,
}));
const library = new Map(libraryAssets().map(asset => [asset.key, asset.path]));
const modules = { [entry]: readFileSync(new URL(entry, import.meta.url), "utf8") };
for (const key of new Set(world.items.map(item => item.entry))) {
  const path = /^[\w-]+\.item\.json$/.test(key) ? new URL(key, import.meta.url) : library.get(key);
  if (!path) throw new Error(`Expected a local or shipped ItemSpec for ${key}.`);
  modules[key] = readFileSync(path, "utf8");
}

const project = {
  schemaVersion: 1,
  kind: "world",
  entry,
  modules,
  parameters: {},
  seed: 0,
  resolution: 128,
  inspection: "final",
  mapping: "object",
  domain: [1, 1],
  base: { kind: "swatch" },
  target: { scope: "mesh", enabled: false },
  world,
  assets: {
    ...Object.fromEntries([lighting, delivery].map(key =>
      [key, readFileSync(new URL(key, import.meta.url), "base64")])),
    [worldProjectSettingsAsset]: Buffer.from(JSON.stringify({ views })).toString("base64"),
  },
};
const output = process.argv[2] ?? fileURLToPath(
  new URL("../../generated/klali-stoa-modern-industrial/project.studio.json", import.meta.url),
);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(project, null, 2) + "\n");
console.log(output);
