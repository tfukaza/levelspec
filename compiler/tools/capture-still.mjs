import { captureStill } from "./still-capture.mjs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { matchesCatalogInputs, nativeExecutable, studioExecutable } from "./native-executable.mjs";
import { latestProjectLighting, matchesProjectLighting, projectEntry } from "./lighting/project.mjs";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../browser/model/world-project-settings.ts";
import { parsePostProcessingProfile } from "../adapters/three/src/postProcessing.ts";
import { GRAPHICS_PRESETS } from "../adapters/three/src/graphicsProfiles.generated.ts";
import { resolveRenderProfile } from "../adapters/three/src/renderProfile.ts";
import { graphicsBundlePreset, graphicsBundleUrl } from "../adapters/three/src/graphicsSettings.ts";
import { studioNamedRenderProfile } from "../editor/studio-render-profiles.ts";

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  width: { type: "string", default: "1920" },
  height: { type: "string" },
  supersample: { type: "string", default: "2" },
  renderer: { type: "string" },
  ao: { type: "string", default: "auto" },
  aa: { type: "string" },
  crt: { type: "string" },
  "planar-reflection": { type: "string" },
  ui: { type: "string" },
  timeout: { type: "string" },
  latest: { type: "string" },
  view: { type: "string" },
  out: { type: "string" },
  graphics: { type: "string" },
  profile: { type: "string" },
} });
const fromProject = values.latest === undefined && positionals.length === 1 && basename(positionals[0]) === projectEntry;
const useLatest = values.latest !== undefined || fromProject;
if (positionals.length !== (values.latest !== undefined ? 3 : fromProject ? 1 : 4)
    || (!fromProject && (values.view !== undefined || values.out !== undefined))) {
  throw Error("Usage: node tools/capture-still.mjs SCENE.glb VIEWS.json VIEW OUTPUT.png"
    + " or --latest BUILD_DIRECTORY VIEWS.json VIEW OUTPUT.png"
    + " or PROJECT.studio.json [--view NAME] [--out OUTPUT.png] [--graphics very-low|low|medium|high|very-high|ultra]"
    + " (any input accepts --profile FILE|studio:NAME, --crt STRENGTH and --planar-reflection FLOOR_ID|off)");
}
const levels = Object.fromEntries(GRAPHICS_PRESETS.map(({ id }) => [id, id]));
for (const { id, label } of GRAPHICS_PRESETS) {
  const alias = label.toLowerCase().replaceAll(" ", "-");
  if (!Object.hasOwn(levels, alias)) levels[alias] = id;
}
if (values.profile && values.graphics) throw Error("Select either --profile or --graphics.");
const selected = values.profile === undefined ? undefined : resolveRenderProfile(
  studioNamedRenderProfile(values.profile) ?? JSON.parse(await readFile(values.profile, "utf8")));
const level = selected?.preset ?? values.graphics ?? (useLatest ? "high" : undefined);
if (level && !Object.hasOwn(levels, level)) throw Error(`Unknown graphics level ${level}.`);
let [entry, views, viewId, output] = positionals;
let definitions, postProcessing, savedReflectionFloor;
let delivery = selected ? undefined : level;
if (useLatest) {
  const directory = values.latest ?? dirname(resolve(entry));
  const { latest, project } = await latestProjectLighting(directory).catch(error => {
    if (error.code === "ENOENT") throw Error(`No lighting build in ${directory}. Build lighting first.`);
    throw error;
  });
  if (!latest) throw Error(`No lighting build in ${directory}. Build lighting first.`);
  if (!await matchesProjectLighting(project, latest.inputs)) throw Error("The saved project changed. Rebuild lighting before capturing it.");
  if (!await matchesCatalogInputs(nativeExecutable("levelspec-compiler", process.env.RUST_CLI), latest.inputs.catalog)) {
    throw Error("A referenced catalog asset changed. Rebuild lighting before capturing it.");
  }
  const tier = latest.tiers[levels[level]] ?? (level === "ultra" ? latest.tiers.high : undefined);
  if (!tier) throw Error(`The latest build has no ${level} delivery.`);
  entry = join(directory, latest.generation, tier);
  if (selected) {
    const effective = graphicsBundleUrl(pathToFileURL(resolve(entry)), selected, latest.tiers);
    if (effective) entry = fileURLToPath(effective);
    delivery = graphicsBundlePreset(pathToFileURL(resolve(entry)));
  }
  postProcessing = project.postProcessing;
  const settings = project.assets[worldProjectSettingsAsset];
  const projectSettings = settings && readWorldProjectSettings(await readFile(settings));
  savedReflectionFloor = projectSettings?.planarReflectionFloor;
  if (fromProject) {
    definitions = projectSettings?.views;
    if (!definitions?.length) throw Error("The project has no saved camera views. Use --latest with an explicit views file.");
    viewId = values.view ?? definitions[0].id;
    const filename = viewId.replace(/[^a-zA-Z0-9_-]/g, "-");
    output = values.out ?? join("generated/lighting-screenshots", basename(directory), `${filename}-${level}.png`);
  } else [views, viewId, output] = positionals;
}
if (values.crt !== undefined) {
  const strength = values.crt.trim();
  postProcessing = parsePostProcessingProfile({ version: 1, ...postProcessing, crtStrength: strength === "" ? NaN : Number(strength) });
}
definitions ??= JSON.parse(await readFile(views, "utf8"));
const view = definitions.find(candidate => candidate.id === viewId);
if (!view) throw Error(`No saved view ${viewId} in ${fromProject ? positionals[0] : views}.`);
const width = Number(values.width), scale = Number(values.supersample);
const height = values.height === undefined
  ? Math.round(width / (view.frameAspect ?? 16 / 9)) : Number(values.height);
const requestedReflectionFloor = values["planar-reflection"];
const reflectionFloor = requestedReflectionFloor === "off" ? undefined : requestedReflectionFloor ?? savedReflectionFloor;
const renderer = values.renderer ?? (reflectionFloor ? "webgl" : "webgpu");
const { ao } = values;
const aa = values.aa ?? (useLatest || selected ? undefined : "msaa");
const timeout = Number(values.timeout ?? 180000);
if (![width, height, scale].every(value => Number.isSafeInteger(value) && value > 0)
    || scale > 4 || width * scale > 8192 || height * scale > 8192) {
  throw Error("Capture dimensions must be positive integers, with up to 4× supersampling and at most 8192 pixels per edge.");
}
if (!["webgpu", "webgl"].includes(renderer)) throw Error("Choose webgpu or webgl for capture.");
if (requestedReflectionFloor && requestedReflectionFloor !== "off" && renderer !== "webgl") throw Error("The planar reflection preview requires WebGL.");
if (!["auto", "on", "off"].includes(ao)) throw Error("Choose auto, on or off for ambient occlusion.");
if (aa !== undefined && !["none", "display", "msaa", "smooth"].includes(aa)) throw Error("Choose none, display, msaa or smooth for anti-aliasing.");
if (!Number.isSafeInteger(timeout) || timeout <= 0) throw Error("Capture timeout must be a positive number of milliseconds.");

const result = await captureStill({ executable: studioExecutable(), entry, output, view, width, height, scale,
  ui: values.ui, timeout, renderer, ao, aa, preset: level ? levels[level] : "high", delivery,
  profile: selected?.profile, reflectionFloor, postProcessing });
console.log(JSON.stringify(result));
