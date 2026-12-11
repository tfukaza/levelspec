import { stoaViews as views } from "./views.ts";
import { fileURLToPath } from "node:url";
import { stageLevel } from "../../tools/stage-level.mjs";
import { worldProjectSettingsAsset } from "../../compiler/browser/model/world-project-settings.ts";

const output = process.argv[2] ?? fileURLToPath(new URL("../../generated/klali-stoa-modern-industrial/project.studio.json", import.meta.url));
console.log(await stageLevel(new URL("./", import.meta.url), output, {
  [worldProjectSettingsAsset]: JSON.stringify({ views }),
}));
