import { stoaViews as views } from "./views.ts";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { stageLevel } from "../../tools/stage-level.mjs";
import { worldProjectSettingsAsset } from "../../compiler/browser/model/world-project-settings.ts";
import { parseCameraSequence, sequenceCompanions } from "../../compiler/browser/model/camera-sequence.ts";

const output = process.argv[2] ?? fileURLToPath(new URL("../../generated/klali-stoa-modern-industrial/project.studio.json", import.meta.url));
const trailer = new URL("./trailer/", import.meta.url);
const cameraSequence = parseCameraSequence(JSON.parse(await readFile(new URL("stoa-trailer.json",trailer),"utf8")));
const companions = await Promise.all(sequenceCompanions(cameraSequence).map(async name =>
  [name, await readFile(new URL(name,trailer))]));
console.log(await stageLevel(new URL("./", import.meta.url), output, {
  [worldProjectSettingsAsset]: JSON.stringify({ views, cameraSequence }),
  ...Object.fromEntries(companions),
}));
