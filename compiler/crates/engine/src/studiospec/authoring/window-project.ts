import type { AuthoringProject } from "../../../../../browser/runtime/authoring.ts";

const frame = "@standard/window/frame.geometry.json";
const panel = "@standard/window/panel.geometry.json";
const infill = "@standard/window/infill.geometry.json";
const metal = "@standard/metal/brushed.material.ts";
const hardware = "@standard/window/frame.material.ts";
const glazing = "@standard/window/glass.material.ts";
const seal = "@standard/window/seal.material.ts";

const standard = "../../materialspec/assets/";
// Each module's source, relative to this file.
export const windowModules = {
  [frame]: "../assets/window/frame.geometry.json",
  [panel]: "../assets/window/panel.geometry.json",
  [infill]: "../assets/window/infill.geometry.json",
  [metal]: standard + "metal/brushed.material.ts",
  [hardware]: "../../materialspec/assets/window/frame.material.ts",
  [glazing]: "../../materialspec/assets/window/glass.material.ts",
  [seal]: "../../materialspec/assets/window/seal.material.ts",
};
const windowFieldPath = "textures/industrial-brushed-metal-fields.png";
export const windowField = `@standard/${windowFieldPath}`;
export const windowFieldSource = standard + windowFieldPath;

/** Shared Ultra finish and assembly for Industrial Window projects. */
export function windowProject(
  sources: Record<string, string>,
  fields: Uint8Array,
  glazed: boolean,
  parameters: { bayCount: number; width?: number; height?: number },
): AuthoringProject {
  const materials: NonNullable<AuthoringProject["materials"]> = [
    { id: "frame", entry: metal, parameters: {
      tint: [0.022, 0.024, 0.026], brushed: false, edgeWidth: 0.0056, edgeRoughness: 0.24, edgeReflectance: 2.3, glint: 2.55,
      probeFilterStrength: 2, probeVerticalScale: 1.45,
    }, seed: 7, meshes: [] },
    { id: "hardware", entry: hardware, parameters: { tint: [0.032, 0.034, 0.036], roughness: 0.29, brushDepth: 0 }, seed: 7, meshes: [] },
    { id: "gasket", entry: seal, parameters: {}, seed: 7, meshes: [] },
    ...(glazed ? [
      { id: "spacer", entry: seal, parameters: { tint: [0.027, 0.029, 0.031], roughness: 0.39, metalness: 0.48 }, seed: 7, meshes: [] },
      { id: "glass", entry: glazing, parameters: {}, seed: 7, meshes: [] },
    ] : []),
  ];
  const entry = glazed ? panel : frame;
  const modules = Object.fromEntries([frame, metal, hardware, seal, ...(glazed ? [panel, infill, glazing] : [])]
    .map(name => [name, sources[name]]));
  return {
    schemaVersion: 1, kind: "geometry", entry: metal, resolution: 2048, profile: "ultra", texelDensity: 768,
    texelDensities: { frame: 1024, hardware: 1024, gasket: 1024, ...(glazed ? { spacer: 1024, glass: 512 } : {}) },
    modules, assets: { [windowField]: fields }, parameters: {}, seed: 7, inspection: "final",
    mapping: "object", domain: [1, 1], edges: [], gravity: [0, 0, -1], base: { kind: "swatch" },
    target: { scope: "mesh", enabled: false },
    models: [{ id: "window", kind: "geometry", entry, parameters, slots: Object.fromEntries(materials.map(({ id }) => [id, id])) }],
    materials,
  };
}
