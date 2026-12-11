import { materialModules } from "../../browser/runtime/material-library.ts";
import { libraryAsset } from "../../browser/runtime/library.ts";
import { materialImageUrls } from "../../browser/runtime/material-images.ts";
import type { RecipeClient } from "../../browser/runtime/recipe-client.ts";
import duct from "../../crates/engine/src/studiospec/assets/duct/straight.geometry.json?raw";
import pipe from "../../crates/engine/src/studiospec/assets/pipe/straight.geometry.json?raw";
import { MATERIAL_STARTERS } from "../../generated/contracts/index.ts";
import type { StudioProject } from "./project.ts";

/** The standard noise helpers, keyed by the library specifier recipes import them with. */
export const noiseModule = "@standard/modules/noise.material.ts";
export const defaultMaterialStarter = "@standard/concrete/photographic.material.ts";
export const castConcreteEntry = "@standard/concrete/cast.material.ts";
export const industrialBrushedMetalEntry = "@standard/metal/brushed.material.ts";

/** Every shipped recipe whose metadata marks it a starter, labelled by that metadata. */
const labelledStarters = MATERIAL_STARTERS.filter(({ id }) => id.startsWith("@standard/"))
  .sort((a, b) => a.label.localeCompare(b.label));
const studyEntries = new Set([
  "@standard/concrete/cast-mapped.material.ts", castConcreteEntry,
  industrialBrushedMetalEntry, "@standard/metal/rusted-steel.material.ts",
  "@standard/foliage/courtyard-leaf.material.ts", "@standard/wood/street-bark.material.ts",
]);
export const standardStarters = labelledStarters.filter(({ id }) => !studyEntries.has(id));
export const studyStarters = labelledStarters.filter(({ id }) => studyEntries.has(id));

export const castConcreteModules = { [castConcreteEntry]: materialModules[castConcreteEntry] };

/** Seed the editable project with its defaults and curated examples. Catalog starters load on selection. */
export const materialExamples = Object.fromEntries([
  defaultMaterialStarter, "@standard/concrete/cast-mapped.material.ts", "@standard/metal/rusted-steel.material.ts",
  "@standard/concrete/chipped.material.ts", "@standard/metal/painted.material.ts", "@standard/tile/courtyard.material.ts",
  "@standard/concrete/weathered.material.ts", "@standard/modules/concrete-hue.material.ts",
  noiseModule, "@standard/modules/common.material.ts",
].map(key => [key, materialModules[key]]));

/** Package the source and image dependencies reported by the shared recipe compiler. */
export async function loadStarter(starter: string, tools: RecipeClient, supplied: Record<string, string> = {}) {
  const modules = { [starter]: supplied[starter] ?? materialModules[starter] };
  const recipes = Object.fromEntries(Object.entries(supplied).filter(([key]) => key.endsWith(".ts")));
  const checked = await tools.check({ entry: starter, modules: { ...recipes, ...modules } });
  if (!checked.success) throw new Error(checked.diagnostics.map(diagnostic => diagnostic.message).join("\n"));
  for (const key of checked.metadata.dependencies) {
    const source = supplied[key] ?? materialModules[key];
    if (source !== undefined) modules[key] = source;
  }
  const names = checked.metadata.requiredInputs.filter(name => name.startsWith("image:")).map(name => name.slice(6));
  const assets = Object.fromEntries(await Promise.all(names.flatMap(name => {
    const catalog = name.startsWith("@") || name.startsWith("superspec-material:") ? name : `@standard/${name}`;
    if (catalog !== name && (!name.startsWith("textures/") || !Object.hasOwn(materialImageUrls, catalog))) return [];
    return [libraryAsset(catalog).then(bytes => [name, bytes] as const)];
  })));
  return { modules, assets };
}

const workpieces = { pipe, duct };

/** Copy the library workpiece and its finish into the project's editable module paths. */
function workpieceModules(item: keyof typeof workpieces): Record<string, string> {
  const source: { slots: { surface: { entry: string } } } = JSON.parse(workpieces[item]);
  const surface = source.slots.surface;
  const material = materialModules[surface.entry];
  surface.entry = "./materials/metal.material.ts";
  return { "main.geometry.json": JSON.stringify(source, null, 2) + "\n", "materials/metal.material.ts": material };
}

/** Creates the editable draft for an imported model. */
export function itemSource(kind: "glb", asset = "model.glb"): string {
  const parameters = { roughness: { type: "number", role: "finish", default: 0.45, min: 0, max: 1 } };
  return JSON.stringify({ format: "studiospec-geometry", version: 1, id: "imported-item", parameters,
    parts: [{ id: "model", generator: { kind, asset } }], slots: {}, collision: "mesh" }, null, 2) + "\n";
}

/** Initializes complete, portable source modules rather than an opaque compiled preview. */
export function initialProject(kind: StudioProject["kind"], item: "pipe" | "duct" = "pipe"): StudioProject {
  return { schemaVersion: 1, kind, entry: kind === "material" ? defaultMaterialStarter : "main.geometry.json",
    modules: kind === "material" ? { ...materialExamples } : workpieceModules(item),
    parameters: {}, seed: 7, resolution: kind === "material" ? 256 : 96, inspection: "final",
    mapping: kind === "material" ? "metric" : "object", domain: [1, 1],
    edges: [], gravity: [0, 0, -1],
    assets: {}, base: { kind: "swatch" }, target: { scope: "mesh", enabled: false } };
}
