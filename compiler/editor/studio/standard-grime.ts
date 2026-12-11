import cornerItem from "../../crates/engine/src/studiospec/assets/concrete/corner.geometry.json?raw";
import { noiseModule } from "./starters.ts";
import { materialModules } from "../../browser/runtime/material-library.ts";
import patch from "../../crates/engine/src/materialspec/assets/layers/grime/patch.material.ts?raw";
import runoff from "../../crates/engine/src/materialspec/assets/layers/runoff/dirty-water.material.ts?raw";
import moss from "../../crates/engine/src/materialspec/assets/layers/moss/bloom.material.ts?raw";
import soot from "../../crates/engine/src/materialspec/assets/layers/soot/scumble.material.ts?raw";
import damp from "../../crates/engine/src/materialspec/assets/layers/damp/tide-mark.material.ts?raw";
import painterly from "../../crates/engine/src/materialspec/assets/modules/painterly-grime-fields.material.ts?raw";
import type { StudioLayer } from "../../browser/runtime/authoring.ts";
import type { StudioProject } from "./project.ts";

const concreteEntry = "@standard/concrete/cast-mapped.material.ts";
const concrete = materialModules[concreteEntry];
const backgroundEntry = "standard-concrete-background.material.ts";
const cornerEntry = "@standard/concrete/corner.geometry.json";
const runoffEntry = "@standard/layers/runoff/dirty-water.material.ts";
const wallSlot = "grime-wall";
const plainSlot = "colored-concrete";
const runoffZone = "runoff-top";
export const concreteCornerLighting = {
  version: 1, toneMapping: "aces", ambient: { intensity: 0.65 },
  environment: { source: "studio", intensity: 0.25 },
  lights: [{ id: "sun", role: "sun", kind: "directional", color: [1, 0.95, 0.86],
    direction: [-0.48210161278656655, -0.2851868695357156, 0.8283999543656497],
    intensity: 2.6, castsShadow: true }],
} satisfies StudioProject["lighting"];

type GrimeStarter = { label: string; project: Partial<StudioProject> };

function grimeStarter(label: string, layer: StudioLayer, modules: Record<string, string>,
    materialLods?: StudioProject["materialLods"]): GrimeStarter {
  const parameters = { hueStrength: 0.07, toneStrength: 0.065 };
  const material = { entry: concreteEntry, parameters, seed: 7, meshes: [] };
  return {
    label,
    project: {
      schemaVersion: 1, kind: "geometry", entry: concreteEntry, parameters, seed: 7,
      resolution: 2048, inspection: "final", mapping: "world", profile: "production", texelDensity: 512,
      modules: { [concreteEntry]: concrete, [backgroundEntry]: concrete, [noiseModule]: materialModules[noiseModule],
        [cornerEntry]: cornerItem, ...modules },
      models: [{
        id: "washroom", kind: "geometry", entry: cornerEntry, slots: { [plainSlot]: plainSlot, [wallSlot]: wallSlot },
        slotDensities: { [wallSlot]: 736 },
      }],
      materials: [{ ...material, id: wallSlot, layers: [layer] }, { ...material, id: plainSlot, entry: backgroundEntry }],
      materialLods,
      lighting: concreteCornerLighting,
    },
  };
}

function runoffStarter(label: string, parameters: StudioLayer["parameters"]): GrimeStarter {
  return grimeStarter(label, { entry: runoffEntry, seed: 37, parameters, follow: { zone: runoffZone } },
    { [runoffEntry]: runoff });
}

function painterlyStarter(label: string, name: string, source: string, seed: number): GrimeStarter {
  const entry = `standard/${name}.material.ts`;
  return grimeStarter(label, { entry, seed, parameters: {} },
    { [entry]: source, "@standard/modules/painterly-grime-fields.material.ts": painterly }, {
      [concreteEntry]: [
        { screenCoverage: 0.23, resolution: 512, layerParameters: { [entry]: { detail: 0.38 } } },
        { screenCoverage: 0.085, resolution: 160, layerParameters: { [entry]: { detail: 0 } } },
      ],
    });
}

const patchEntry = "@standard/layers/grime/patch.material.ts";
export const standardGrimeStarters: Record<string, GrimeStarter> = {
  "standard-patch-grime": grimeStarter("Patch grime", { entry: patchEntry, seed: 7, parameters: {} }, { [patchEntry]: patch }),
  "standard-moss-bloom": painterlyStarter("Moss Bloom", "moss-bloom", moss, 23),
  "standard-soot-scumble": painterlyStarter("Soot Scumble", "soot-scumble", soot, 57),
  "standard-damp-tide-mark": painterlyStarter("Damp Tide Mark", "damp-tide-mark", damp, 31),
  "standard-runoff-corner": runoffStarter("Dirty-water runoff · Corner", {
    reach: 0.22, sourceWidth: 0.049, spacing: 0.29, spread: 0.05, sway: 0.009, splitStart: 0.19, lipAmount: 0.80,
  }),
  "standard-runoff-wall": runoffStarter("Dirty-water runoff · Wall", {
    reach: 1.10, sourceWidth: 0.27, spacing: 0.67, spread: 0.13, sway: 0.04, splitStart: 0.21, softness: 0.43, edgeBreakup: 0.46,
  }),
  "standard-runoff-facade": runoffStarter("Dirty-water runoff · Façade", {
    reach: 2.35, sourceWidth: 0.72, spacing: 1.22, spread: 0.165, sway: 0.06, splitStart: 0.23, amount: 0.94,
  }),
};
