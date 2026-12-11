/**
 * Writes Test Scene: `generated/test-scene/extended/test-scene.glb` and a Studio
 * project that applies the shipped example recipes to it. Usage: node tests/studio/test-scene/build.mjs [resolution] [texels per meter, 0 for none]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { libraryPath, withLibraryImports } from "../../../tools/libraries.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBatches, buildMeshes, SCENE_ID, SCENE_NAME } from "./model.mjs";
import { writeGlb } from "./geometry.mjs";
import { PNG } from "pngjs";

const here = dirname(fileURLToPath(import.meta.url));
// The standard library directory, which holds the images recipes name as `textures/...`.
const examples = resolve(here, "../../../crates/engine/src/materialspec/assets");

const concrete = "@standard/concrete/weathered.material.ts", steel = "@standard/metal/rusted-steel.material.ts";
const runoff = "@standard/concrete/weathered-runoff.material.ts";
const runoffPresets = {
  "roof-overhang": { reach: 2.45, spacing: 0.64 },
  "pipe-leak": {
    pointLeak: true, leakX: 2.52 / 2.7, sourceDrop: 0.3, leakWidth: 0.38,
    reach: 2.35, spacing: 0.30, wetness: 0.95, minerals: 0.62,
    dirt: [0.022, 0.023, 0.023],
  },
  "damp-joint": {
    sourceDrop: 0.08, reach: 2.55, spacing: 0.37, wetness: 0.43, minerals: 0.88,
    concrete: [0.32, 0.33, 0.32], dirt: [0.058, 0.064, 0.034], deposit: [0.68, 0.65, 0.55],
  },
};
const daylightLighting = {
  version: 1,
  ambient: { intensity: 0.24 },
  environment: { source: "studio", intensity: 0.22 },
  lights: [{
    id: "sun", role: "sun", kind: "directional", direction: [-0.72, -0.28, Math.sqrt(1 - 0.72 ** 2 - 0.28 ** 2)],
    color: [1, 0.88, 0.73], intensity: 3, castsShadow: true, shadow: { style: "plain" },
  }],
};
/** Steel without the study's stylized lighting, for parts that are not bare metal. */
const plain = { bandedGloss: 0, silhouette: 0, polishedEdges: 0 };
const concreteFinish = {
  "darknessA": 0.095,
  "darknessB": 0.1,
  "hueAmount": 0.065,
  "hueAngle": 40,
  "aggregateFinish": 1,
  "mottlingBreakup": 0.9,
  "chipAmount": 0.28,
  "chipScale": 0.4,
  "chipRelief": 0.0018,
  "edgeWidth": 0.035,
  "edgeChipping": 0.6,
  "edgeContrast": 1.15,
  "flatten": 0.85,
  "illustration": 0.4,
  "patchScale": 2.4,
  "blendScale": 4,
  "warmTint": [
    1.06,
    1.015,
    0.965
  ],
  "coolTint": [
    0.95,
    0.96,
    1.01
  ],
  "brushStrokes": 0.25
};

/**
 * Every material of the scene: an example recipe, its parameters and the meshes it covers. `bolt` is the template of
 * the scene's instanced batch (`buildBatches`): its material is baked once and every bolt shows it.
 */
export const materials = [
  { id: "concrete-walls", entry: concrete, parameters: { ...concreteFinish }, meshes: ["wall-tall", "wall-low"] },
  { id: "concrete-slab", entry: concrete, parameters: { ...concreteFinish, ground: true }, meshes: ["slab"] },
  { id: "tile", entry: "@standard/tile/courtyard.material.ts", parameters: { tileSize: [0.15, 0.15], stagger: 0, wear: 0.3, glaze: [0.2, 0.42, 0.3], glazeRoughness: 0.12, missing: 0.1 }, meshes: ["tiles-wall", "tiles-floor"] },
  { id: "galvanized", entry: steel, parameters: { substrate: [0.5, 0.55, 0.57], metalness: 0.85, roughness: 0.38, surfaceRust: 0.12, rainRust: 0.25 }, meshes: ["duct"] },
  { id: "rusted-pipe", entry: steel, parameters: { substrate: [0.3, 0.15, 0.08], metalness: 0.45, roughness: 0.5, oxideLight: [0.36, 0.13, 0.035], surfaceRust: 0.8 }, meshes: ["pipe"] },
  { id: "flat-steel", entry: steel, parameters: { rainRust: 0.5 }, meshes: ["brackets", "drain", "bolt"] },
  { id: "openings", entry: steel, parameters: { ...plain, substrate: [0.012, 0.012, 0.012], metalness: 0, roughness: 1, edgeRust: 0, surfaceRust: 0, rainRust: 0 }, meshes: ["openings"] },
  { id: "bench-wood", entry: "@standard/wood/weathered-planks.material.ts", parameters: {}, meshes: ["bench"] },
];

/**
 * The slab's material with `painted: true` (roadmap stage 5): a painted ground whose shade boundary follows the sun of the
 * lighting record, drawn by its program in place of the slab's concrete.
 */
export const paintedSlab = { id: "painted-ground", entry: "painted-ground.material.ts", parameters: {}, meshes: ["slab"] };

export const linkedImage = "textures/linked-paint-sample.png";
export function withLinkedPaintImage(project) {
  const rgb = [177, 161, 139, 255], width = 7, height = 3;
  project.modules[paintedSlab.entry] = project.modules[paintedSlab.entry]
    .replace("import { defineMaterial,", "import { sampleColor, sampleData, world, vec2, defineMaterial,")
    .replace("paint: mix(shade, lit,", `paint: mix(mix(shade, sampleData("${linkedImage}", vec2(world.x, world.y)), 0.005), mix(lit, sampleColor("${linkedImage}", vec2(world.x, world.y)), 0.005),`);
  project.assets[linkedImage] = PNG.sync.write({ width, height, data: Buffer.from(Array.from({ length: width * height }, () => rgb).flat()) }).toString("base64");
  return project;
}

/** The authored coordinate variants use the same ordinary project slots and receivers. */
export function withLinkedReceiverCoordinates(project) {
  const floor = project.materials.find(material => material.id === paintedSlab.id || material.id === "concrete-slab");
  const walls = project.materials.find(material => material.id === "concrete-walls");
  const recipe = expression => `import { add, clamp, defineMaterial, mul, surface, uv, vec3 } from "@superspec/material/v1";
export default defineMaterial({ shading: "painted", base: { baseColor: vec3(0.25), roughness: 1 }, paint: ${expression} });`;
  floor.entry = "uv-paint.material.ts";
  floor.parameters = {};
  walls.entry = "anchor-paint.material.ts";
  walls.parameters = {};
  project.modules[floor.entry] = recipe("vec3(clamp(mul(surface.x, 0.31), 0, 1), clamp(add(mul(uv.y, 0.28), 0.2), 0, 1), 0.92)");
  project.modules[walls.entry] = recipe("vec3(clamp(add(mul(surface.x, 0.14), 0.27), 0, 1), 0.07, 0.83)");
  project.mappings = { [floor.id]: "uv", [walls.id]: "anchored" };
  project.domain = [2.5, 3.5];
  project.anchors = Object.fromEntries(walls.meshes.map((id, i) => [id, { origin: [0, 0, i === 0 ? -1 : 1], u: [0, 0, 1], v: [0, 1, 0] }]));
  const bench = project.materials.find(material => material.id === "bench-wood");
  bench.entry = "lit-relief.material.ts";
  bench.parameters = {};
  project.mappings[bench.id] = "world";
  project.modules[bench.entry] = `import { add, defineMaterial, mul, normal, vec3, world } from "@superspec/material/v1";
export default defineMaterial({ delivery: "linked", base: { baseColor: vec3(0.62, 0.41, 0.23), roughness: 0.54, metalness: 0.08,
  height: mul(world.x, 0.38), receiverNormal: add(normal, vec3(0.11, -0.2, 0.08)), normalOffset: vec3(0.24, 0.19, 0.03) } });`;
  return project;
}

/**
 * The lawn outside the room (roadmap stage 6): its ground (`painted-lawn`) and its grass, a TreeSpec patch delivered as
 * instanced batches with a foliage look that names `painted-grass`, a material assigned to no mesh. Both come from one
 * document TreeSpec writes (`cargo test --release -p superspec-engine --test treespec_batches -- --ignored
 * write_washroom_lawn`), so the grass stands on the ground it was grown on.
 */
export const lawnMaterials = [
  { id: "painted-lawn", entry: "painted-lawn.material.ts", parameters: {}, meshes: ["lawn"] },
  { id: "painted-grass", entry: "painted-grass.material.ts", parameters: {}, meshes: [] },
];
export const lawnPath = resolve(here, "../../../generated/verification/treespec/test-scene-lawn.json");
/** The lawn document (`LAWN` names another). */
export function loadLawn(path = process.env.LAWN ?? lawnPath) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * The plants on the lawn (roadmap stage 7): a shrub and a small broadleaf tree, TreeSpec plants delivered as instanced
 * batches with foliage looks of the plant families, every level of detail and a shadow proxy each. Their bark names
 * `painted-bark` and their leaves and hulls `painted-canopy`, materials assigned to no mesh. The document is written by
 * `cargo test --release -p superspec-engine --test treespec_batches -- --ignored write_washroom_trees`.
 */
export const treeMaterials = [
  { id: "painted-bark", entry: "painted-bark.material.ts", parameters: {}, meshes: [] },
  { id: "painted-canopy", entry: "painted-canopy.material.ts", parameters: {}, meshes: [] },
];
export const treesPath = resolve(here, "../../../generated/verification/treespec/test-scene-trees.json");
/** The plants document (`TREES_DOCUMENT` names another). */
export function loadTrees(path = process.env.TREES_DOCUMENT ?? treesPath) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * `batches: false` builds the scene without its instanced batch (the bolts) and their template mesh; `painted: true`
 * gives the slab the painted ground (`paintedSlab`) instead of concrete; `grass` (true, or a lawn document) adds the
 * lawn and its grass (`lawnMaterials`); `trees` (true, or a plants document) adds the plants standing on that lawn
 * (`treeMaterials`), and with them the lawn. `daylight` adds a clerestory, a soffit and a directional lighting setup.
 * `weathering` selects a runoff preset for the concrete walls.
 */
export function buildProject(resolution = 512, texelDensity = 128, { batches = true, painted = false, grass = false, trees = false, daylight = false, weathering, authoredUvs = false } = {}) {
  if (weathering && !Object.hasOwn(runoffPresets, weathering)) throw new Error(`Unknown concrete weathering preset: ${weathering}`);
  const plants = trees === true ? loadTrees() : trees || null;
  const lawn = grass === true || (plants && !grass) ? loadLawn() : grass || null;
  const meshes = buildMeshes({ batches, lawn, daylight });
  if (authoredUvs) {
    const slab = meshes.find(mesh => mesh.name === "slab");
    slab.uvs = [];
    for (let i = 0; i < slab.positions.length; i += 3) {
      const [x, y] = slab.positions.slice(i, i + 2);
      slab.uvs.push(0.11 + (x + 0.55) * 0.25, 0.17 + (y + 2.45) * 0.25);
    }
  }
  const glb = writeGlb(meshes, SCENE_NAME);
  const identity = name => {
    const index = meshes.findIndex(mesh => mesh.name === name);
    if (index < 0) throw new Error(`No mesh named ${name}.`);
    return `${SCENE_ID}/node/${index}/mesh/${index}/primitive/0`;
  };
  const example = name => readFileSync(libraryPath(name), "utf8");
  const modules = Object.fromEntries([concrete, steel, "@standard/tile/courtyard.material.ts"].map(name => [name, example(name)]));
  if (weathering) {
    modules[runoff] = example(runoff);
    modules["@standard/modules/pores.material.ts"] = example("@standard/modules/pores.material.ts");
  }
  modules["@standard/wood/weathered-planks.material.ts"] = example("@standard/wood/weathered-planks.material.ts");
  for (const name of [...(painted ? ["painted-ground.material.ts"] : []), ...(lawn ? lawnMaterials.map(material => material.entry) : []),
    ...(plants ? treeMaterials.map(material => material.entry) : [])]) {
    modules[name] = readFileSync(resolve(here, "materials", name), "utf8");
  }
  const chosen = [...(painted ? materials.map(material => material.id === "concrete-slab" ? paintedSlab : material) : materials), ...(lawn ? lawnMaterials : []),
    ...(plants ? treeMaterials : [])];
  if (weathering === "pipe-leak") {
    const walls = chosen.find(material => material.id === "concrete-walls");
    const unaffected = walls.meshes.filter(mesh => mesh !== "wall-tall");
    if (daylight) unaffected.push("soffit");
    chosen.push({ ...walls, id: "dry-concrete-walls", meshes: unaffected });
  }
  const modelName = `${SCENE_ID}.glb`;
  const assets = { [modelName]: glb };
  for (const name of ["textures/concrete-plain.png", "textures/concrete-fine-sand.png"]) assets[name] = readFileSync(resolve(examples, name));
  const project = {
    schemaVersion: 1, kind: "geometry", entry: concrete, modules: withLibraryImports(modules), parameters: {}, seed: 7, resolution,
    ...(texelDensity ? { texelDensity } : {}), inspection: "final", mapping: "world", domain: [1, 1], edges: [], gravity: [0, 0, -1],
    base: { kind: "swatch" }, target: { scope: "mesh", enabled: false },
    models: [{ id: SCENE_ID, kind: "glb", name: modelName }],
    ...(daylight ? { lighting: structuredClone(daylightLighting) } : {}),
    materials: chosen.map(material => {
      const receivers = material.id === "concrete-walls"
        ? (weathering === "pipe-leak" ? ["wall-tall"] : daylight ? [...material.meshes, "soffit"] : material.meshes)
        : material.meshes;
      const finish = weathering && material.id === "concrete-walls"
        ? { ...material, entry: runoff, parameters: runoffPresets[weathering] }
        : material;
      return { ...finish, seed: 7, meshes: receivers.filter(mesh => batches || mesh !== "bolt").map(identity) };
    }),
    ...(batches || lawn ? { batches: [...(batches ? buildBatches().map(batch => ({ ...batch, mesh: identity(batch.mesh) })) : []), ...(lawn?.batches ?? []), ...(plants?.batches ?? [])] } : {}),
    assets: Object.fromEntries(Object.entries(assets).map(([name, bytes]) => [name, Buffer.from(bytes).toString("base64")])),
  };
  return { glb, project };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const daylight = process.env.DAYLIGHT === "1";
  const weathering = process.env.WEATHERING;
  const { glb, project } = buildProject(Number(process.argv[2] ?? 512), Number(process.argv[3] ?? 128), {
    painted: process.env.PAINTED === "1", grass: process.env.GRASS === "1",
    trees: process.env.TREES === "1", daylight, weathering,
  });
  const out = resolve(here, "../../../generated/test-scene/extended", daylight ? "daylight" : "", weathering ?? "");
  const projectPath = resolve(out, "test-scene.studio.json");
  mkdirSync(out, { recursive: true });
  writeFileSync(resolve(out, "test-scene.glb"), glb);
  writeFileSync(projectPath, JSON.stringify(project, null, 2) + "\n");
  console.log(`Wrote ${projectPath} (${project.materials.length} materials, ${glb.length} byte model).`);
}
