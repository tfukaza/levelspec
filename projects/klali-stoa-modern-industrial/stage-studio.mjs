import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stageLevel } from "../../tools/stage-level.mjs";
import { worldProjectSettingsAsset } from "../../compiler/browser/model/world-project-settings.ts";

const poses = ["views.json", "perimeter-route.json", "lighting-views.json"].flatMap(path =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")));
// The connected game uses Three's Y-up frame. Studio stores authored Z-up metres.
const studioPoint = ([x, y, z]) => [x, -z, y];
const views = poses.map(({ name, eye, target }) => ({
  id: name, position: studioPoint(eye), target: studioPoint(target),
  projection: "perspective", fov: 60, frameAspect: 16 / 9,
}));
const output = process.argv[2] ?? fileURLToPath(new URL("../../generated/klali-stoa-modern-industrial/project.studio.json", import.meta.url));
console.log(await stageLevel(new URL("./", import.meta.url), output, {
  [worldProjectSettingsAsset]: JSON.stringify({ views }),
}));
