import pipe from "../../crates/asset-kernels/src/geometry_recipes/definition/fixtures/washroom-pipe.geometry.json?raw";
import cornerReference from "../../crates/engine/src/studiospec/assets/concrete/corner.reference.aml?raw";
import cornerItem from "../../crates/engine/src/studiospec/assets/concrete/corner.geometry.json?raw";
import wallPanel from "../../crates/engine/src/studiospec/assets/concrete/wall-panel.geometry.json?raw";
import slab from "../../crates/engine/src/studiospec/assets/concrete/slab.geometry.json?raw";
import bench from "../../crates/engine/src/studiospec/assets/wood/bench.geometry.json?raw";
import { DEFAULT_OCCLUSION, defaultLighting, defaultStyle } from "#render-engine";
import { libraryKey } from "../../browser/runtime/library-key.ts";
import { loadIndustrialWindow } from "./industrial-window.ts";
import { concreteCornerLighting, standardGrimeStarters } from "./standard-grime.ts";
import { initialProject, loadStarter, materialExamples, noiseModule, castConcreteEntry, castConcreteModules } from "./starters.ts";
import type { RecipeClient } from "../../browser/runtime/recipe-client.ts";
import type { StudioProject } from "./project.ts";

const mappedConcrete = "@standard/concrete/cast-mapped.material.ts";
const steel = "@standard/metal/rusted-steel.material.ts";
const pipeEntry = "items/washroom-pipe.geometry.json";
const pipeSteel = "materials/rusted-steel.material.ts";
const cornerEntry = "@standard/concrete/corner.geometry.json";

interface ItemSample {
  label: string;
  group?: "Industrial" | "Standard asset library";
  project: Partial<StudioProject> | (() => Promise<StudioProject>);
  textureStarter?: string;
}

function standardProp(label: string, entry: string, source: string): ItemSample {
  return { label, project: { entry, modules: { [entry]: source } } };
}

// Keep curated example projects alongside the editable shipped definitions.
// Fetch the selected source on demand, using the same key as AML and export.
const shippedItems = import.meta.glob<string>(
  "../../crates/engine/src/studiospec/assets/**/*.geometry.json", { query: "?raw", import: "default" },
);
const catalogLabel = (entry: string) => entry.slice("@standard/".length, -".geometry.json".length)
  .split("/").map(part => part[0].toUpperCase() + part.slice(1).replaceAll("-", " ")).join(" / ");
const catalogSource = (entry?: string) => fetch(`/api/geometry-catalog${entry ? `?${new URLSearchParams({ key: entry })}` : ""}`,
  { headers: { "X-SuperSpec": "1" } });
const catalogSamples: Record<string, ItemSample> = Object.fromEntries(
  Object.entries(shippedItems).map(([path, load]) => {
    const entry = libraryKey(path);
    return [entry, {
      label: catalogLabel(entry), group: "Standard asset library",
      project: async () => ({ ...initialProject("geometry"), entry, modules: { [entry]: await load() } }),
    }];
  }),
);

function industrialWindow(glazed: boolean, bayCount = 1): ItemSample {
  const lighting = defaultLighting();
  lighting.environment.intensity = 0.72;
  lighting.environment.rotation = -0.45;
  const style = { ...defaultStyle(), occlusion: { ...DEFAULT_OCCLUSION, radius: 0.12, intensity: 1.4 } };
  return {
    label: bayCount > 1 ? "Full-height window array" : glazed ? "Full-height single-pane window" : "Full-height window frame",
    group: "Industrial",
    project: async () => ({ ...await loadIndustrialWindow(glazed, { bayCount }), lighting, style }),
  };
}

function concreteCorner(entry: typeof mappedConcrete | typeof castConcreteEntry, label: string): ItemSample {
  // The three closed receivers exercise crease detection at wall and slab junctions.
  const reference = entry === castConcreteEntry;
  return {
    label, textureStarter: entry,
    project: {
      schemaVersion: 1, entry, mapping: "world", resolution: 2048, profile: "production", texelDensity: 512,
      modules: {
        ...(reference ? castConcreteModules : { [cornerEntry]: cornerItem, [mappedConcrete]: materialExamples[mappedConcrete], [noiseModule]: materialExamples[noiseModule] }),
      },
      models: reference ? [{ id: "washroom", kind: "aml", source: cornerReference }]
        : [{ id: "washroom", kind: "geometry", entry: cornerEntry, slots: { "colored-concrete": "concrete", "grime-wall": "concrete" } }],
      materials: [{ id: "concrete", entry, parameters: {}, seed: 7,
        meshes: reference ? ["washroom/slab", "washroom/wall-low", "washroom/wall-tall"] : [] }],
      lighting: concreteCornerLighting,
    },
  };
}

const yardEntry = "items/concrete-yard.geometry.json";
const yardItem = JSON.stringify({
  format: "studiospec-geometry", version: 1, id: "concrete-yard",
  parts: [
    { id: "wall", generator: { kind: "box", size: [1.2, 0.22, 1.1] }, slots: { side: "wall", top: "wall", bottom: "wall" } },
    { id: "slab", generator: { kind: "box", size: [1.4, 0.8, 0.08] }, placement: { position: [0, 0.7, 0] }, slots: { side: "slab", top: "slab", bottom: "slab" } },
    { id: "crate", generator: { kind: "box", size: [0.4, 0.3, 0.25] }, placement: { position: [0.95, 0.65, 0] }, slots: { side: "rust", top: "rust", bottom: "rust" } },
    { id: "post", generator: { kind: "box", size: [0.08, 0.08, 0.9] }, placement: { position: [-0.85, 0.55, 0] }, slots: { side: "paint", top: "paint", bottom: "paint" } },
  ],
}, null, 2);

export const itemSamples: Record<string, ItemSample> = {
  ...catalogSamples,
  "standard-wall-panel": standardProp("Concrete wall panel", "@standard/concrete/wall-panel.geometry.json", wallPanel),
  "standard-slab": standardProp("Concrete slab", "@standard/concrete/slab.geometry.json", slab),
  "standard-bench": standardProp("Timber bench", "@standard/wood/bench.geometry.json", bench),
  "industrial-full-height-window": industrialWindow(true),
  "industrial-full-height-window-array": industrialWindow(true, 3),
  "industrial-full-height-frame": industrialWindow(false),
  "mapped-concrete-corner": concreteCorner(mappedConcrete, "Mapped concrete corner"),
  "cast-concrete-corner": concreteCorner(castConcreteEntry, "Cast concrete corner"),
  ...Object.fromEntries(Object.entries(standardGrimeStarters).map(([id, sample]) => [id, { ...sample, textureStarter: mappedConcrete }])),
  "standard-rusted-pipe": {
    label: "Rusted steel pipe",
    group: "Standard asset library",
    project: {
      schemaVersion: 1, entry: pipeSteel, mapping: "world", resolution: 512, texelDensity: 256,
      modules: { [pipeEntry]: pipe, [pipeSteel]: materialExamples[steel] },
      models: [{ id: "pipe", kind: "geometry", entry: pipeEntry, slots: { steel: "rusted-steel" } }],
      materials: [{
        id: "rusted-steel", entry: pipeSteel, seed: 7, meshes: [],
        parameters: { substrate: [0.3, 0.15, 0.08], metalness: 0.45, roughness: 0.5, oxideLight: [0.36, 0.13, 0.035], surfaceRust: 0.8 },
      }],
    },
  },
  "concrete-yard": {
    label: "Concrete yard and steel fixtures",
    group: "Standard asset library",
    textureStarter: castConcreteEntry,
    project: {
      schemaVersion: 1, entry: castConcreteEntry, mapping: "world", resolution: 512,
      modules: { ...castConcreteModules, [steel]: materialExamples[steel], [yardEntry]: yardItem },
      models: [{ id: "yard", kind: "geometry", entry: yardEntry, slots: { wall: "concrete-wall", slab: "concrete-slab", rust: "rusted-steel", paint: "painted-steel" } }],
      materials: [
        { id: "concrete-wall", entry: castConcreteEntry, parameters: {}, seed: 7, meshes: [] },
        { id: "concrete-slab", entry: castConcreteEntry, parameters: {}, seed: 7, meshes: [] },
        { id: "rusted-steel", entry: steel, parameters: {}, seed: 7, meshes: [] },
        { id: "painted-steel", entry: steel, parameters: { substrate: [0.042, 0.095, 0.085], metalness: 0.16, roughness: 0.29 }, seed: 7, meshes: [] },
      ],
      lighting: concreteCornerLighting,
    },
  },
};

export async function loadItemSample(id: string, tools: RecipeClient): Promise<StudioProject> {
  const sample = itemSamples[id];
  if (typeof sample.project === "function") return sample.project();
  const project = { ...initialProject("geometry"), ...structuredClone(sample.project) };
  if (sample.textureStarter) {
    const loaded = await loadStarter(sample.textureStarter, tools, project.modules);
    project.modules = { ...project.modules, ...loaded.modules };
    project.assets = { ...project.assets, ...loaded.assets };
  }
  return project;
}

export async function refreshItemCatalog(picker: HTMLSelectElement): Promise<void> {
  const response = await catalogSource();
  if (!response.ok) return;
  const keys: string[] = await response.json();
  let group = picker.querySelector<HTMLOptGroupElement>('optgroup[label="Standard asset library"]');
  if (!group) {
    group = document.createElement("optgroup");
    group.label = "Standard asset library";
    picker.append(group);
  }
  const current = picker.value;
  for (const option of Array.from(group.querySelectorAll("option[value^='@standard/']"))) option.remove();
  for (const key of keys) {
    const label = catalogLabel(key);
    itemSamples[key] = { label, group: "Standard asset library", project: async () => {
      const source = await catalogSource(key);
      if (!source.ok) throw Error(`Cannot open ${key}: ${await source.text()}`);
      return { ...initialProject("geometry"), entry: key, modules: { [key]: await source.text() } };
    } };
    group.append(new Option(label, key));
  }
  if (Array.from(picker.options).some(option => option.value === current)) picker.value = current;
}
