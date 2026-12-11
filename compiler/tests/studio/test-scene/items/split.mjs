/**
 * The washroom-items project with the split materials of the weathering-layer migration: the walls use the anchored
 * Standard concrete (intrinsic, on each part's pattern anchor) under top grime, ground stain, moss, worn edges and
 * grime along the base and under the sill; the duct and the pipe use the shipped steel under a joint-rust layer. Layer
 * parameters are the defaults, except the base grime, which matches the washroom-items walls' `featureGrime` 0.8.
 * Shared by tests/browser/stage2-weathering-browser.mjs (CPU bake) and tests/browser/stage2-gpu-layers-browser.mjs (GPU preview).
 */
import { materialModules, withLibraryImports } from "../../../../tools/libraries.mjs";

/** The layer modules the split project adds. */
export const LAYER_MODULES = ["@standard/concrete/anchored", "@standard/layers/grime/top", "@standard/modules/ground", "@standard/layers/ground/stain", "@standard/layers/moss/wall-foot",
  "@standard/layers/wear/edges", "@standard/layers/grime/feature", "@standard/layers/rust/joint"];

/** A copy of `project` (from `buildProject`) with the split materials on the walls, the duct and the pipe. */
export function split(project) {
  const copy = structuredClone(project);
  const library = materialModules();
  const modules = Object.fromEntries(LAYER_MODULES.map(name => {
    const entry = `${name}.material.ts`;
    if (!(entry in library)) throw Error("No shipped material module " + entry);
    return [entry, library[entry]];
  }));
  copy.modules = withLibraryImports({ ...copy.modules, ...modules }, library);
  const layer = (name, parameters = {}, follow) => ({ entry: `${name}.material.ts`, parameters, seed: 7, ...(follow ? { follow: { follow } } : {}) });
  const walls = copy.materials.find(material => material.id === "concrete-walls");
  walls.entry = "@standard/concrete/anchored.material.ts";
  const anchoredControls = ["darknessA", "darknessB", "hueAmount", "hueAngle", "chipAmount", "chipScale", "chipRelief",
    "flatten", "illustration", "patchScale", "blendScale", "warmTint", "coolTint", "brushStrokes"];
  walls.parameters = Object.fromEntries(Object.entries(walls.parameters).filter(([name]) => anchoredControls.includes(name)));
  walls.layers = [
    layer("@standard/layers/grime/top"), layer("@standard/layers/ground/stain"), layer("@standard/layers/moss/wall-foot"), layer("@standard/layers/wear/edges"),
    // The washroom-items walls' grime along the base and under the sill (`featureGrime` 0.8).
    layer("@standard/layers/grime/feature", { amount: 0.68, near: 0, far: 0.3, color: [0.035, 0.032, 0.026], roughness: 0.95 }, "base"),
    layer("@standard/layers/grime/feature", {}, "sill"),
  ];
  copy.mappings = { ...(copy.mappings ?? {}), "concrete-walls": "anchored" };
  for (const id of ["galvanized", "rusted-pipe"]) {
    const steel = copy.materials.find(material => material.id === id);
    steel.entry = "@standard/metal/rusted-steel.material.ts";
    const oxide = Object.fromEntries(Object.entries(steel.parameters).filter(([name]) => ["rustRepeat", "rustRoughness", "oxideDark", "oxideLight"].includes(name)));
    steel.layers = [layer("@standard/layers/rust/joint", { amount: 0.9, ...oxide })];
  }
  return copy;
}
