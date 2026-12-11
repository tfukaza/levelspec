/** Run after npm run build:native-viewer, on a browser with WebGPU. WEBGPU_TEST_SCENE can point
 * to a baked test scene GLB for an additional end-to-end appearance and texture decode check. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { PNG } from "pngjs";
import { DataUtils } from "three";
import { launchBrowser } from "../../tools/browser.mjs";
import { libraryPath } from "../../tools/libraries.mjs";
import { buildProject } from "../studio/test-scene/build.mjs";
import { checkAuthoredContours, contourFixtures } from "../studio/test-scene/authored-contours.mjs";
import { checkScaleSpecular, scaleSpecularFixtures } from "../studio/test-scene/scale-specular.mjs";
import { checkGrazingFalloff, grazingFalloffFixtures } from "../studio/test-scene/grazing-falloff.mjs";
import { checkVirtualSky, virtualSkyFixtures } from "../studio/test-scene/virtual-sky.mjs";
import { crownSolidPoint, crownFringePoint, paintedCrownFixture } from "../studio/test-scene/painted-crown.mjs";
import { paintedLawnFixture } from "../studio/test-scene/painted-lawn.mjs";
import { tintedPartsGlb } from "./tinted-instances.fixture.ts";

const root = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
// The same test scene meshes supply the ordinary and styled manifests. Serving the buffer
// externally lets us count whether fidelity preflight decodes a city's sidecars twice.
const { glb } = buildProject(64);
const binary = Buffer.from(glb), jsonLength = binary.readUInt32LE(12);
const plain = JSON.parse(binary.toString("utf8", 20, 20 + jsonLength));
plain.buffers[0].uri = "test-scene.bin";
const styled = structuredClone(plain);
styled.extras = { superspec: { lighting: { version: 1 }, style: { version: 1, occlusion: {} } } };
const standaloneGtao = structuredClone(plain);
standaloneGtao.extras = { superspec: {
  lighting: { version: 1 }, style: { version: 1, shadow: { look: "physical" }, occlusion: { method: "gtao" } },
} };
const legacyCast = structuredClone(plain);
legacyCast.extras = { superspec: { lighting: { version: 1 }, style: { version: 1, shadow: { cast: "painted" } } } };
const world = structuredClone(styled);
world.scenes[world.scene ?? 0].extras = {
  worldSpec: true, shopLightPositions: [[0, 2, 0]],
  worldSpecRender: { version: 1, style: { version: 1 } },
};
const lighting = { version: 1, lights: [{ role: "sun", kind: "directional", direction: [0, 0, 1], castsShadow: true }] };
const tintedGlb = Buffer.from(tintedPartsGlb([
  { node: "tinted", translations: [[-.65, 0, -5], [.65, 0, -5]], tints: [[0, 0, 0], [.8, .15, 0]] },
  { node: "untinted", translations: [[-.65, .72, -5]] },
  { node: "no-role-data", translations: [[.65, .72, -5]], tints: [[0, 0, 0]] },
], []));
const tintedJsonSize = tintedGlb.readUInt32LE(12);
const tintedWorld = JSON.parse(tintedGlb.toString("utf8", 20, 20 + tintedJsonSize));
tintedWorld.buffers[0].uri = "tinted-parts.bin";
const unmarkedPart = structuredClone(tintedWorld.meshes[0]);
delete unmarkedPart.primitives[0].attributes._MS_ROLE;
tintedWorld.nodes.find(node => node.name === "no-role-data").mesh = tintedWorld.meshes.push(unmarkedPart) - 1;
tintedWorld.scenes[0].extras = { worldSpec: true, worldSpecRender: { version: 1, style: { version: 1 } } };
tintedWorld.extras = { superspec: { lighting: {
  ...lighting, lights: [{ ...lighting.lights[0], direction: [0, -1, 0], intensity: 2, castsShadow: false }],
  ambient: { intensity: 0 }, environment: { source: "none", intensity: 0 }, toneMapping: "none",
} } };
const styledWorld = structuredClone(plain);
styledWorld.extras = { superspec: { lighting } };
const styledScene = styledWorld.scenes[styledWorld.scene ?? 0];
styledScene.extras = { worldSpec: true, worldSpecRender: { version: 1, style: { version: 1 } } };
styledWorld.materials[0].extras = { ...styledWorld.materials[0].extras, worldSpecConcrete: true };
const materialEdgeWorld = structuredClone(styledWorld);
materialEdgeWorld.materials[0].extras.materialSpec = {
  live: [{ id: "edgeGlint", version: 1, stage: "shading-normal", arguments: { mask: { value: 1 }, diffuse: { value: .5 } } }],
};
const sceneEdgeWorld = structuredClone(styledWorld);
sceneEdgeWorld.scenes[sceneEdgeWorld.scene ?? 0].extras.worldSpecRender.style.edges = { light: true };
const bothEdgesWorld = { ...sceneEdgeWorld, materials: materialEdgeWorld.materials };
const portableEdges = new Map();
const edgeMask = { texture: 1, channel: 2, scale: .5, offset: .25 };
const edgeValue = { value: 128 / 255 * edgeMask.scale + edgeMask.offset };
for (const [scope, worldSpec] of [["ordinary", false], ["world", true]]) {
  for (const [mode, mask] of [["off", undefined], ["numeric", edgeValue], ["packed", edgeMask], ["invalid", { ...edgeMask, channel: 4 }]]) {
    const fixture = structuredClone(plain);
    const style = { version: 1, edges: { light: false } };
    fixture.extras = { superspec: { style, lighting: {
      ...lighting, lights: [{ ...lighting.lights[0], castsShadow: false }],
      ambient: { intensity: 0 }, environment: { source: "none", intensity: 0 }, toneMapping: "none",
    } } };
    if (worldSpec) fixture.scenes[fixture.scene ?? 0].extras = { worldSpec, worldSpecRender: { version: 1, style } };
    fixture.images = [{ uri: "edge-base.png" }, { uri: "edge-arguments.png" }];
    fixture.textures = fixture.images.map((_, source) => ({ source }));
    const slab = fixture.materials[0];
    slab.pbrMetallicRoughness.baseColorTexture = { index: 0 };
    if (mask) slab.extras = { ...slab.extras, materialSpec: {
      live: [{ id: "edgeGlint", version: 1, stage: "shading-normal", arguments: { mask, diffuse: { value: .5 } } }],
    } };
    portableEdges.set(`portable-edge-${scope}-${mode}.gltf`, fixture);
  }
  for (const [mode, mask] of [["off", undefined], ["numeric", edgeValue], ["packed", edgeMask], ["missing-uv", edgeMask]]) {
    const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
    const slab = fixture.materials[0];
    delete slab.pbrMetallicRoughness.baseColorTexture;
    if (mask) slab.extras = { ...slab.extras, materialSpec: { live: [
      { id: "edgeGlint", version: 1, stage: "shading-normal", arguments: { mask, diffuse: { value: .5 } } },
      { id: "lightFloor", version: 1, stage: "lighting-composition", arguments: { mask, red: { value: .22 }, green: { value: .16 }, blue: { value: .1 } } },
    ] } };
    if (mode === "missing-uv") {
      for (const mesh of fixture.meshes) for (const part of mesh.primitives) {
        if (part.material === 0) delete part.attributes.TEXCOORD_0;
      }
    }
    portableEdges.set(`packed-uv0-${scope}-${mode}.gltf`, fixture);
  }
}
const edgeTexel = rgba => PNG.sync.write({ width: 1, height: 1, data: Buffer.from(rgba) });
const portableDiffuse = new Map();
const directEdgeDiffuse = new Map();
for (const scope of ["ordinary", "world"]) {
  for (const light of ["sun", "ambient"]) {
    for (const mode of ["off", "on"]) {
      const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
      const record = fixture.extras.superspec.lighting;
      if (light === "ambient") {
        record.lights = [];
        record.ambient.intensity = .8;
      }
      const material = fixture.materials[0];
      material.extras = { ...material.extras, materialSpec: { live: [{ id: "edgeGlint", version: 1, stage: "shading-normal", arguments: {
        mask: edgeValue, diffuse: { value: 0 }, specular: { value: 0 }, directDiffuse: { value: mode === "on" ? .6 : 0 },
      } }] } };
      directEdgeDiffuse.set(`/fixtures/direct-edge-diffuse-${scope}-${light}-${mode}.gltf`, JSON.stringify(fixture));
    }
  }
}
const diffuseFactor = { texture: 1, channel: 0, scale: .5, offset: .25 };
const diffuseScalar = { value: 31 / 255 * diffuseFactor.scale + diffuseFactor.offset };
for (const [light, scope, modes] of [
  ["direct", "ordinary", ["off", "numeric", "packed"]], ["direct", "world", ["off", "numeric", "packed"]],
  ["aliased", "ordinary", ["numeric", "packed"]],
  ["ambient", "ordinary", ["off", "numeric"]], ["metal", "ordinary", ["off", "numeric", "dark"]],
]) {
  for (const mode of modes) {
    const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
    const record = fixture.extras.superspec.lighting;
    if (light === "ambient" || mode === "dark") record.lights = [];
    if (light === "ambient") record.ambient = { intensity: .8 };
    const slab = fixture.materials[0];
    if (light === "aliased") slab.pbrMetallicRoughness.baseColorTexture.index = 1;
    if (light === "metal") {
      Object.assign(slab.pbrMetallicRoughness, { metallicFactor: 1, roughnessFactor: .55 });
      const slabMesh = fixture.meshes.findIndex(mesh => mesh.name === "slab");
      fixture.scenes[0].nodes = [fixture.nodes.findIndex(node => node.mesh === slabMesh)];
    }
    if (mode === "numeric" || mode === "packed") slab.extras = { ...slab.extras, materialSpec: { live: [
      { id: "modulateDiffuse", version: 1, stage: "lighting-composition", arguments: mode === "packed" ? { factor: diffuseFactor, mask: edgeMask } : { factor: diffuseScalar, mask: edgeValue } },
    ] } };
    portableDiffuse.set(`portable-diffuse-${light}-${scope}-${mode}.gltf`, fixture);
  }
}
const floorFixtures = new Map();
const enamelModule = await readFile(libraryPath("@standard/builtin/casement-enamel.material.ts"), "utf8");
const enamel = JSON.parse(enamelModule.split("defineImageMaterial(")[1].trim().slice(0, -2));
const enamelPaths = [enamel.texture, enamel.normalTexture, enamel.metallicRoughnessTexture];
for (const mode of ["off", "constant"]) {
  const fixture = structuredClone(portableEdges.get("portable-edge-world-off.gltf"));
  fixture.images = enamelPaths.map((_, index) => ({ uri: `floor-enamel-${index}.png` }));
  fixture.textures = fixture.images.map((_, source) => ({ source }));
  delete fixture.materials[0].pbrMetallicRoughness.baseColorTexture;
  const duct = fixture.materials.find(material => material.name === "duct");
  const color = Number.parseInt(enamel.emissive.slice(1), 16);
  duct.emissiveFactor = [16, 8, 0].map(shift => (color >> shift & 255) * enamel.emissiveStrength / 255);
  Object.assign(duct.pbrMetallicRoughness, { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 },
    metallicFactor: enamel.metalness, roughnessFactor: enamel.roughness, metallicRoughnessTexture: { index: 2 } });
  duct.normalTexture = { index: 1, scale: enamel.normalScale };
  duct.extras = { ...duct.extras, materialSpec: { version: 1, live: enamel.live.filter(operation => mode === "constant" || operation.id !== "lightFloor") } };
  floorFixtures.set(`light-floor-enamel-${mode}.gltf`, fixture);
}
const floorChannels = { red: 31, green: 209, blue: 128, mask: 255 };
const floorConstants = Object.fromEntries(Object.entries(floorChannels).map(([name, value]) => [name, { value: value / 510 }]));
const floorPacked = Object.fromEntries(Object.keys(floorChannels).map((name, channel) => [name, { texture: 1, channel, scale: .5, offset: 0 }]));
for (const scope of ["ordinary", "world"]) for (const mode of ["off", "constant", "packed", "missing"]) {
  const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
  fixture.extras.superspec.lighting.lights = [];
  let args;
  if (mode === "constant") args = floorConstants;
  else if (mode === "packed") args = floorPacked;
  else if (mode === "missing") args = { ...floorConstants, mask: { ...floorPacked.mask, texture: 99 } };
  const slab = fixture.materials[0];
  if (args) slab.extras = { ...slab.extras, materialSpec: { live: [{ id: "lightFloor", version: 1, stage: "lighting-composition", arguments: args }] } };
  floorFixtures.set(`light-floor-matte-${scope}-${mode}.gltf`, fixture);
}
const environmentFixtures = new Map();
for (const scope of ["ordinary", "world"]) for (const mode of ["off", "neutral", "roughness", "wide", "band", "joint", "packed", "no-env", "no-effect",
  "diffuse", "diffuse-effect", "clearcoat", "clearcoat-effect"]) {
  const fixture = structuredClone(portableEdges.get(`portable-edge-${scope}-off.gltf`));
  const record = fixture.extras.superspec.lighting;
  const hasEnvironment = mode !== "no-env" && mode !== "no-effect";
  if (hasEnvironment) {
    record.lights = [];
    record.environment = { source: "studio", intensity: 1.1, rotation: .6 };
    record.sky = { kind: "gradient", zenith: [.45, .95, .76], horizon: [.8, .13, .04], ground: [.07, .063, .42], intensity: Math.PI };
  }
  const duct = fixture.materials.find(material => material.name === "duct");
  duct.pbrMetallicRoughness = { baseColorFactor: [.7, .58, .65, 1], baseColorTexture: { index: 0 }, metallicFactor: 1, roughnessFactor: .21 };
  duct.extras = { worldSpecSurface: { family: "Fixture", surface: "Metal", recipe: "authored-test" } };
  fixture.images[1].uri = "environment-arguments.png";
  const diffuse = mode.startsWith("diffuse"), coat = mode.startsWith("clearcoat");
  if (diffuse || coat) {
    duct.pbrMetallicRoughness.metallicFactor = 0;
    duct.extensions = { KHR_materials_specular: { specularFactor: 0 } };
    fixture.extensionsUsed = ["KHR_materials_specular"];
    if (coat) {
      duct.extensions.KHR_materials_clearcoat = { clearcoatFactor: 1, clearcoatRoughnessFactor: .24 };
      fixture.extensionsUsed.push("KHR_materials_clearcoat");
    }
  }
  // UNORM endpoints exercise the real texture channels without vendor-specific interior UNORM rounding.
  const packed = (channel, value) => mode === "packed" ? { texture: 1, channel, scale: value, offset: 0 } : { value };
  const operations = [];
  if (mode === "neutral") operations.push({ id: "filterEnvironment", version: 1, stage: "environment-reflection", arguments: { spread: { value: 0 } } });
  if (["roughness", "wide", "joint", "packed", "no-env", "diffuse-effect", "clearcoat-effect"].includes(mode)) operations.push({ id: "filterEnvironment",
    version: 1, stage: "environment-reflection",
    arguments: { roughness: packed(0, .12), spread: packed(2, mode === "roughness" ? 0 : .41) } });
  if (["band", "joint", "packed", "no-env", "diffuse-effect", "clearcoat-effect"].includes(mode)) operations.push({ id: "bandLuminance",
    version: 1, stage: "reflection-response",
    arguments: { spacing: packed(3, .25), softness: { value: .045 }, mask: { value: 1 },
      brightSoftness: { value: .14 }, liftRed: { value: .025 }, liftBlue: { value: .07 } } });
  if (operations.length) duct.extras.materialSpec = { live: operations };
  environmentFixtures.set(`environment-look-${scope}-${mode}.gltf`, fixture);
}
const bloomWorld = structuredClone(styledWorld);
bloomWorld.extensionsUsed = [...(bloomWorld.extensionsUsed ?? []), "KHR_materials_emissive_strength"];
const ductLight = bloomWorld.materials.find(material => material.name === "duct");
ductLight.emissiveFactor = [1, .55, .24];
ductLight.extensions = { ...ductLight.extensions, KHR_materials_emissive_strength: { emissiveStrength: 6 } };
const bloomOrdinary = structuredClone(bloomWorld);
delete bloomOrdinary.scenes[bloomOrdinary.scene ?? 0].extras;
bloomOrdinary.extras.superspec.style = { version: 1, post: ["bloom"] };
const serviceWorld = structuredClone(styledWorld);
serviceWorld.extras.superspec.lighting = {
  ...lighting, lights: [{ ...lighting.lights[0], direction: [-.8, 0, .6], intensity: 3 }],
  ambient: { intensity: .04 }, environment: { source: "none", intensity: 0 }, toneMapping: "none",
};
const serviceDuct = serviceWorld.materials.find(material => material.name === "duct");
serviceDuct.extras = { ...serviceDuct.extras, worldSpecDuct: true };
serviceDuct.pbrMetallicRoughness.metallicFactor = .7;
const serviceEdgeWorld = structuredClone(serviceWorld);
const serviceEdge = serviceEdgeWorld.materials.find(material => material.name === "duct");
const serviceEdgeImage = (serviceEdgeWorld.images ??= []).push({ uri: "edge-arguments.png" }) - 1;
serviceEdge.occlusionTexture = { index: (serviceEdgeWorld.textures ??= []).push({ source: serviceEdgeImage }) - 1, strength: 0 };
serviceEdge.extras.materialSpecEdge = { from: 0.8, to: 0.2, gain: .65 };
const combinedSunEdgeWorld = structuredClone(serviceEdgeWorld);
combinedSunEdgeWorld.materials.find(material => material.name === "duct").extras.materialSpec = { live: [{
  id: "grazingFalloff", version: 1, stage: "shading-normal",
  arguments: { from: { value: .8 }, to: { value: .2 }, mask: { value: 0 } },
}] };
const satinOperations = new Map();
for (const [scope, modes] of [["world", ["typed", "retired", "zero"]], ["ordinary", ["off", "typed", "packed"]]]) {
  for (const mode of modes) {
    const fixture = structuredClone(serviceWorld);
    if (scope === "ordinary") delete fixture.scenes[fixture.scene ?? 0].extras.worldSpec;
    const extras = fixture.materials.find(material => material.name === "duct").extras;
    if (mode === "retired") extras.worldSpecSatin = .85;
    if (mode !== "off" && mode !== "retired") {
      let amount = { value: mode === "zero" ? 0 : .3 };
      if (mode === "packed") {
        const source = (fixture.images ??= []).push({ uri: "environment-arguments.png" }) - 1;
        const texture = (fixture.textures ??= []).push({ source }) - 1;
        amount = { channel: 0, texture, scale: .3, offset: 0 };
      }
      extras.materialSpec = { live: [{ id: "satin", version: 1, stage: "surface-response", arguments: { amount } }] };
    }
    satinOperations.set(`satin-${scope}-${mode}.gltf`, fixture);
  }
}
const specularBandWorlds = new Map();
for (const [surface, metallicFactor] of [["metal", .7], ["dielectric", 0]]) {
  for (const [amount, bands] of [["off", false], ["partial", .45], ["full", true]]) {
    const scene = structuredClone(serviceWorld);
    const duct = scene.materials.find(material => material.name === "duct");
    duct.pbrMetallicRoughness.metallicFactor = metallicFactor;
    if (bands) duct.extras.materialSpec = { live: [{ id: "specularBands", version: 1, stage: "lighting-composition",
      arguments: bands === true ? {} : { amount: { value: bands } } }] };
    specularBandWorlds.set(`specular-${surface}-${amount}.gltf`, scene);
  }
}
const authoredSpecularBands = new Map();
for (const [scope, surface] of [["ordinary", "metal"], ["world", "dielectric"]]) {
  for (const mode of ["off", "numeric", "packed", "default", "zero", "unsupported", ...(scope === "world" ? ["retired", "missing"] : [])]) {
    const fixture = structuredClone(specularBandWorlds.get(`specular-${surface}-off.gltf`));
    if (scope === "ordinary") delete fixture.scenes[fixture.scene ?? 0].extras.worldSpec;
    const extras = fixture.materials.find(material => material.name === "duct").extras;
    if (mode === "retired") extras.worldSpecSpecularBands = true;
    let amount = { value: mode === "zero" ? 0 : .45 };
    if (mode === "packed") {
      const source = (fixture.images ??= []).push({ uri: "environment-arguments.png" }) - 1;
      const texture = (fixture.textures ??= []).push({ source }) - 1;
      amount = { channel: 0, texture, scale: .45, offset: 0 };
    } else if (mode === "missing") {
      amount = { channel: 0, texture: 99, scale: .45, offset: 0 };
    }
    if (mode !== "off" && mode !== "retired") extras.materialSpec = { live: [{ id: "specularBands",
      version: mode === "unsupported" ? 2 : 1, stage: "lighting-composition", arguments: mode === "default" ? {} : { amount },
    }] };
    authoredSpecularBands.set(`specular-authored-${scope}-${mode}.gltf`, fixture);
  }
}
const grainWorld = structuredClone(styledWorld);
grainWorld.images = [{ uri: "concrete-grain.png" }];
grainWorld.textures = [{ source: 0 }];
grainWorld.scenes[grainWorld.scene ?? 0].extras.worldSpecConcreteDetail = {
  version: 1, texture: 0, metersPerTile: .65, mean: .5, strength: .65, micro: { metersPerTile: .025, strength: .45 },
};
const grainTile = new PNG({ width: 16, height: 16 });
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
  const red = 48 + (x * 67 + y * 31 + x * y * 13) % 160;
  grainTile.data.set([red, red, red, 255], 4 * (y * 16 + x));
}
const radialWorld = structuredClone(styledWorld);
radialWorld.extras.superspec.lighting = {
  ...lighting, lights: [{ ...lighting.lights[0], intensity: 0, castsShadow: false }],
  ambient: { intensity: 0 }, environment: { source: "none", intensity: 0 }, toneMapping: "none",
};
radialWorld.images = grainWorld.images;
radialWorld.textures = grainWorld.textures;
const radialDrain = radialWorld.materials.find(material => material.name === "drain");
Object.assign(radialDrain.pbrMetallicRoughness, { baseColorTexture: { index: 0 }, metallicFactor: 1, roughnessFactor: .45 });
radialDrain.extras = { ...radialDrain.extras, materialSpec: { live: [{
  id: "virtualSky", version: 1, stage: "environment-reflection", arguments: { intensity: { value: .75 }, radial: { value: 1.7 } },
}] } };
const drainAttributes = radialWorld.meshes.find(mesh => mesh.name === "drain").primitives[0].attributes;
const drainPositions = radialWorld.accessors[drainAttributes.POSITION];
const drainCenter = drainPositions.min.map((min, axis) => (min + drainPositions.max[axis]) * .5);
const drainOffset = 28 + jsonLength + radialWorld.bufferViews[drainPositions.bufferView].byteOffset;
const drainUv = Buffer.alloc(drainPositions.count * 8);
for (let vertex = 0; vertex < drainPositions.count; vertex++) {
  const x = binary.readFloatLE(drainOffset + vertex * 12);
  const z = binary.readFloatLE(drainOffset + vertex * 12 + 8);
  drainUv.writeFloatLE(.5 + (x - drainCenter[0]) * 5, vertex * 8);
  drainUv.writeFloatLE(.5 + (z - drainCenter[2]) * 5, vertex * 8 + 4);
}
const drainBuffer = radialWorld.buffers.push({ uri: "drain-uv.bin", byteLength: drainUv.length }) - 1;
radialWorld.accessors[drainAttributes.TEXCOORD_0].bufferView = radialWorld.bufferViews.push({
  buffer: drainBuffer, byteOffset: 0, byteLength: drainUv.length, target: 34962,
}) - 1;
const radialControl = structuredClone(radialWorld);
radialControl.materials.find(material => material.name === "drain").extras.materialSpec.live[0].arguments.radial.value = 0;
const wearWorld = structuredClone(serviceWorld);
wearWorld.images = [{ uri: "finish-details.png" }, { uri: "concrete-grain.png" }];
wearWorld.samplers = [{ wrapS: 10497, wrapT: 10497 }];
wearWorld.textures = [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }];
const finishTile = new PNG({ width: 16, height: 16 });
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
  finishTile.data.set([112 + 2 * x, 128, 144 - 2 * y, 64 + 12 * y], 4 * (y * 16 + x));
}
const ductAttrs = wearWorld.meshes.find(mesh => mesh.name === "duct").primitives[0].attributes;
const ductPositions = wearWorld.accessors[ductAttrs.POSITION];
const ductOffset = 28 + jsonLength + wearWorld.bufferViews[ductPositions.bufferView].byteOffset;
const ductUv = Buffer.alloc(ductPositions.count * 8);
for (let vertex = 0; vertex < ductPositions.count; vertex++) {
  const x = binary.readFloatLE(ductOffset + vertex * 12);
  const y = binary.readFloatLE(ductOffset + vertex * 12 + 4);
  const z = binary.readFloatLE(ductOffset + vertex * 12 + 8);
  ductUv.writeFloatLE(x * 2 + y, vertex * 8);
  ductUv.writeFloatLE(z * 2 + y, vertex * 8 + 4);
}
const ductBuffer = wearWorld.buffers.push({ uri: "duct-uv.bin", byteLength: ductUv.length }) - 1;
wearWorld.accessors[ductAttrs.TEXCOORD_0].bufferView = wearWorld.bufferViews.push({
  buffer: ductBuffer, byteOffset: 0, byteLength: ductUv.length, target: 34962,
}) - 1;
const wearDuct = wearWorld.materials.find(material => material.name === "duct");
wearDuct.pbrMetallicRoughness.metallicRoughnessTexture = { index: 1 };
wearDuct.extras.worldSpecSurface = { finish: "test-galvanized", wear: "test-chipped", detailTexture: 0 };
wearWorld.scenes[wearWorld.scene ?? 0].extras.worldSpecFinishes = {
  finishes: { "test-galvanized": {
    coatingResponse: .8, edgeDiffuse: .1, edgeSpecular: .4, edgeWidth: 1, normalPull: .15,
    alignmentThreshold: .7, alignmentFeather: .12, filterMix: .2, brushThreshold: .4,
    brushWidth: .3, brushBrightness: .25, brushScale: .14, skyRed: .7, skyGreen: .8, skyBlue: 1, reflection: 0,
  } },
  wear: { "test-chipped": { chipDepth: .003, chipCoverage: .55, chipScale: .04, chipPolish: .25, chipDiffuse: -.45 } },
};
const noWearWorld = structuredClone(wearWorld);
delete noWearWorld.materials.find(material => material.name === "duct").extras.worldSpecSurface.wear;
const rolledWear = structuredClone(serviceEdgeWorld);
const rolledDuct = rolledWear.materials.find(material => material.name === "duct");
Object.assign(rolledDuct.extras.materialSpecEdge, { width: .38, polish: .17 });
const creasedWear = structuredClone(rolledWear);
const creaseDuct = creasedWear.materials.find(material => material.name === "duct");
Object.assign(creaseDuct.extras.materialSpecEdge, { width: .14, creases: true });
const creaseDistances = Buffer.alloc(ductPositions.count * 16);
const xCenter = (ductPositions.min[0] + ductPositions.max[0]) * .5;
const zCenter = (ductPositions.min[2] + ductPositions.max[2]) * .5;
for (let vertex = 0; vertex < ductPositions.count; vertex++) {
  const x = binary.readFloatLE(ductOffset + vertex * 12);
  const z = binary.readFloatLE(ductOffset + vertex * 12 + 8);
  creaseDistances.writeFloatLE(x - xCenter, vertex * 16);
  creaseDistances.writeFloatLE(z - zCenter, vertex * 16 + 4);
  creaseDistances.writeFloatLE(.5, vertex * 16 + 8);
  creaseDistances.writeFloatLE(-.5, vertex * 16 + 12);
}
const creaseBuffer = creasedWear.buffers.push({ uri: "duct-creases.bin", byteLength: creaseDistances.length }) - 1;
const creaseView = creasedWear.bufferViews.push({ buffer: creaseBuffer, byteOffset: 0, byteLength: creaseDistances.length, target: 34962 }) - 1;
const creaseAccessor = creasedWear.accessors.push({ bufferView: creaseView, componentType: 5126, count: ductPositions.count, type: "VEC4" }) - 1;
creasedWear.meshes.find(mesh => mesh.name === "duct").primitives[0].attributes._MS_CREASE = creaseAccessor;
const arrisWorld = structuredClone(noWearWorld);
delete arrisWorld.scenes[arrisWorld.scene ?? 0].extras.worldSpecFinishes;
arrisWorld.images = [{ uri: "arris-properties.png" }];
arrisWorld.textures = [{ source: 0, sampler: 0 }];
const arrisDuct = arrisWorld.materials.find(material => material.name === "duct");
delete arrisDuct.extras.worldSpecSurface;
arrisDuct.extras.worldSpecScreenArris = 1;
arrisDuct.pbrMetallicRoughness.metallicRoughnessTexture.index = 0;
const arrisTile = new PNG({ width: 32, height: 32 });
for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
  arrisTile.data.set([20 + 14 * Math.abs(15 - x), 185, 165, 255], 4 * (y * 32 + x));
}
const arrisControl = structuredClone(arrisWorld);
delete arrisControl.materials.find(material => material.name === "duct").extras.worldSpecScreenArris;
const horizonWorld = structuredClone(styledWorld);
horizonWorld.scenes[horizonWorld.scene ?? 0].extras.worldSpecRender.style.occlusion = {
  method: "horizon", radius: .45, intensity: 3, thickness: .25, tint: .8,
};
const standaloneHorizon = structuredClone(plain);
standaloneHorizon.extras = { superspec: {
  lighting, style: { version: 1, occlusion: horizonWorld.scenes[horizonWorld.scene ?? 0].extras.worldSpecRender.style.occlusion },
} };
const standaloneEdges = structuredClone(plain);
standaloneEdges.extras = { superspec: {
  lighting: { ...lighting, lights: [{ ...lighting.lights[0], direction: [.6, -.6, Math.sqrt(.28)], intensity: 3 }] },
  style: { version: 1, edges: { light: true }, occlusion: { method: "horizon", intensity: .05 } },
} };
const standaloneCast = structuredClone(standaloneEdges);
standaloneCast.extras.superspec.style = { version: 1, shadow: { look: "physical", cast: "painted" } };
const standalonePhysicalCast = structuredClone(standaloneCast);
standalonePhysicalCast.extras.superspec.style.shadow.cast = "standard";
const standaloneShade = structuredClone(standaloneEdges);
standaloneShade.extras.superspec.style = { version: 1, shadow: {
  look: "illustration", cast: "standard", softness: .045, spread: .12, maxSoftness: .23,
  darkness: .55, tint: [.66, .8, 1], tintAlt: [1, .61, .4], noise: { amount: .08, scale: .42, edge: .02, seed: 71831 },
} };
const shopWorld = structuredClone(styledWorld);
const shopScene = shopWorld.scenes[shopWorld.scene ?? 0];
shopScene.extras.worldSpecRender.style.surfaces = { shop: "paint" };
const shopRoot = shopWorld.nodes.push({ translation: [16, .04, -6.25], children: shopScene.nodes }) - 1;
shopScene.nodes = [shopRoot];
const finishZones = {
  stock: { name: "builtin:grocer-props", z: 8, color: [180, 145, 115], metal: .04 },
  hero: { name: "builtin:market-hero-props", z: 8, color: [105, 200, 180], metal: .04 },
  steel: { name: "builtin:kitchen-metal", z: -6.25, color: [180, 165, 140], metal: .84 },
};
const shopMaterialWorld = (finish, outside = false) => {
  const { name, z, metal } = finishZones[finish];
  const world = structuredClone(wearWorld);
  const scene = world.scenes[world.scene ?? 0];
  delete scene.extras.worldSpecFinishes;
  world.images = [{ uri: `shop-material-${finish}.png` }];
  world.textures = [{ source: 0 }];
  const duct = world.materials.find(material => material.name === "duct");
  duct.name = name;
  delete duct.extras;
  duct.pbrMetallicRoughness = { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 }, metallicFactor: metal, roughnessFactor: .31 };
  scene.nodes = [world.nodes.push({ translation: [outside ? 0 : 16, .04, z], children: scene.nodes }) - 1];
  return world;
};
const stockOutside = shopMaterialWorld("stock", true);
const displayGlassWorld = structuredClone(styledWorld);
const displayDuct = displayGlassWorld.materials.find(material => material.name === "duct");
displayDuct.name = "builtin:display-glass";
displayGlassWorld.scenes[displayGlassWorld.scene ?? 0].extras.shopLightPositions = [[1.25, 2.8, .3]];
displayGlassWorld.extras.superspec.lighting = {
  version: 1, lights: [], ambient: { intensity: .06 }, environment: { source: "none" }, toneMapping: "none",
};
const worktopWorld = structuredClone(radialWorld);
const worktopScene = worktopWorld.scenes[worktopWorld.scene ?? 0];
const worktopDrain = worktopWorld.materials.find(material => material.name === "drain");
worktopDrain.name = "builtin:kitchen-worktop";
delete worktopDrain.extras;
worktopDrain.pbrMetallicRoughness = { baseColorFactor: [.46, .40, .29, 1], metallicFactor: 1, roughnessFactor: .27 };
worktopScene.nodes = [worktopWorld.nodes.push({ translation: [17.06, .936, -4.69], children: worktopScene.nodes }) - 1];
const worktopProbeWorld = structuredClone(worktopWorld);
const worktopReflections = { version: 1, width: 2, height: 2, encoding: "kuwahara-linear-rgb8",
  probes: [{ id: "worktop", min: [17, .6, -5], max: [19, 2, -2.4], center: [18.3, 1.1, -3.7], fade: .1,
    rgb: Buffer.from([240, 62, 32, 240, 62, 32, 240, 62, 32, 240, 62, 32]).toString("base64") }],
};
worktopProbeWorld.materials.find(material => material.name === worktopDrain.name).extras = { materialSpec: {
  live: [{ id: "reflectionProbe", version: 1, stage: "environment-reflection", arguments: { brightness: { value: 1.8 } } }],
} };
const portableReflectionFiles = new Map();
for (const scope of ["ordinary", "world"]) for (const mode of ["off", "local", "unavailable", "legacy"]) {
  const world = structuredClone(worktopProbeWorld);
  const scene = world.scenes[world.scene ?? 0];
  const reflections = worktopReflections;
  scene.extras = { ...(scope === "world" ? { worldSpec: true } : {}),
    worldSpecRender: { version: 1, style: { version: 1 } } };
  if (mode !== "unavailable") scene.extras.superspec = { lighting: { version: 1, reflections } };
  const material = world.materials.find(entry => entry.name === worktopDrain.name);
  material.name = "authored-probe-receiver";
  if (mode === "off") delete material.extras;
  if (mode === "legacy") material.extras = { worldSpecSurface: { reflection: "box" } };
  world.extras.superspec.lighting = { version: 1, lights: [], ambient: { intensity: 0 },
    environment: { source: "none", intensity: 0 }, toneMapping: "none" };
  portableReflectionFiles.set(`/fixtures/reflection-${scope}-${mode}.gltf`, JSON.stringify(world));
}
const outlineWorld = structuredClone(styledWorld);
const outlineScene = outlineWorld.scenes[outlineWorld.scene ?? 0];
outlineScene.extras.worldSpecRender.style.edges = { outline: true };
const outlineOrdinary = structuredClone(outlineWorld);
delete outlineOrdinary.scenes[outlineOrdinary.scene ?? 0].extras;
outlineOrdinary.extras.superspec.style = { version: 1, edges: { outline: true } };
const excludedOutlineOrdinary = structuredClone(outlineOrdinary);
for (const material of excludedOutlineOrdinary.materials) material.extras = { ...material.extras, worldSpecOutline: false };
const excludedOutlineWorld = structuredClone(outlineWorld);
const excludedBench = excludedOutlineWorld.nodes.find(node => node.name === "bench");
excludedBench.extras = { ...excludedBench.extras, worldSpecOutline: false };
const specularOutlineWorld = (intensity) => {
  const world = structuredClone(outlineWorld);
  const style = world.scenes[world.scene ?? 0].extras.worldSpecRender.style;
  style.edges.specularOutlines = true;
  world.extras.superspec.lighting = {
    version: 1, lights: [], toneMapping: "none", ambient: { intensity: 0 },
    environment: { source: "studio", intensity }, sky: { kind: "uniform",
      zenith: [.45, .45, .45], horizon: [.45, .45, .45], ground: [.45, .45, .45], intensity: Math.PI },
  };
  for (const material of world.materials.filter(material => ["duct", "bench"].includes(material.name)))
    material.pbrMetallicRoughness = { baseColorFactor: [.55, .55, .55, 1], metallicFactor: .95, roughnessFactor: .23 };
  return world;
};
const skyWorld = structuredClone(styledWorld);
const sky = { kind: "gradient", zenith: [.9, .1, .16], horizon: [.08, .7, .24], ground: [.1, .18, .95], intensity: Math.PI };
skyWorld.extras.superspec.lighting = { version: 1, sky, lights: [], environment: { source: "none" }, toneMapping: "none" };
const legacySkyWorld = structuredClone(skyWorld);
legacySkyWorld.extras.superspec.lighting.sky = { kind: "gradient", intensity: Math.PI,
  zenith: [.2, .4, .6], horizon: [.6, .4, .2], ground: [.552, .368, .184] };
const reflectionWorld = (color) => {
  const world = structuredClone(skyWorld);
  const record = world.extras.superspec.lighting;
  record.ambient = { intensity: 0 };
  record.environment = { source: "studio", intensity: 1 };
  record.sky = { kind: "uniform", zenith: color, horizon: color, ground: color, intensity: Math.PI };
  world.materials.find(material => material.name === "duct").pbrMetallicRoughness = {
    baseColorFactor: [1, 1, 1, 1], metallicFactor: 1, roughnessFactor: .1,
  };
  return world;
};
const bakedWorld = structuredClone(styledWorld);
const bakedScene = bakedWorld.scenes[bakedWorld.scene ?? 0];
const buffer = bakedWorld.buffers.push({ uri: "light.bin", byteLength: 6 }) - 1;
const transport = bakedWorld.bufferViews.push({ buffer, byteOffset: 0, byteLength: 5 }) - 1;
const shadow = bakedWorld.bufferViews.push({ buffer, byteOffset: 5, byteLength: 1 }) - 1;
const lightmapPage = (transport, shadow) => ({ id: 0, bounds: [[-1, -1, -1], [1, 1, 1]],
  version: 1, transportFormat: "luma-chroma", width: 1, height: 1, transport, shadow, direction: [0, 0, 1], complete: true });
bakedScene.extras.superspec = { lighting: { version: 1, lightmapPages: [lightmapPage(transport, shadow)] } };
for (const mesh of bakedWorld.meshes) for (const part of mesh.primitives)
  if (part.attributes._SUPERSPEC_LIGHT_UV !== undefined) part.extras = { ...part.extras, superspecLightmapPage: 0 };
const paintedWorld = structuredClone(bakedWorld);
paintedWorld.scenes[paintedWorld.scene ?? 0].extras.worldSpecRender.style.shadow = { cast: "painted" };
const probeWorld = structuredClone(styledWorld);
probeWorld.extras.superspec.lighting = {
  version: 1, lights: [], ambient: { intensity: 0 }, environment: { source: "none", intensity: 0 }, toneMapping: "none",
};
for (const material of probeWorld.materials) material.pbrMetallicRoughness.baseColorFactor = [.5, .5, .5, 1];
const probeLevels = [[1, .0625, .125], [.25, .5, .0625], [.125, .0625, .75], [.125, 1, .0625], [.0625, .125, 1], [1, .125, .75]];
const dimensions = [3, 4, 5], originProbe = [0, -2, 0], spacing = .65;
const probeBytes = Buffer.alloc(36 * dimensions.reduce((a, b) => a * b));
const probeLevel = ([x, y, z]) => 1 + x / 8 + y / 16 + z / 32;
let probeOffset = 0;
for (const lobe of probeLevels) for (let z = 0; z < dimensions[2]; z++) {
  for (let y = 0; y < dimensions[1]; y++) for (let x = 0; x < dimensions[0]; x++) {
    for (const channel of lobe) {
      probeBytes.writeUInt16LE(DataUtils.toHalfFloat(channel * probeLevel([x, y, z])), probeOffset);
      probeOffset += 2;
    }
  }
}
const probeBuffer = probeWorld.buffers.push({ uri: "probes.bin", byteLength: probeBytes.byteLength }) - 1;
const probeView = probeWorld.bufferViews.push({ buffer: probeBuffer, byteOffset: 0, byteLength: probeBytes.byteLength }) - 1;
probeWorld.scenes[probeWorld.scene ?? 0].extras.superspec = { lighting: { version: 1,
  probes: { version: 1, encoding: "rgb16f", bufferView: probeView, origin: originProbe, dimensions, spacing } } };
const probeEdge = structuredClone(probeWorld);
const probeMask = new PNG({ width: 1, height: 1 });
probeMask.data.set([255, 160, 0, 255]);
probeEdge.images = [{ uri: "probe-ao.png" }];
probeEdge.textures = [{ source: 0 }];
const probeReceiver = probeEdge.materials[0];
probeReceiver.occlusionTexture = { index: 0 };
probeReceiver.extras.materialSpecEdge = { from: 0, to: 1, gain: 2 };
const atlasProbeEdge = structuredClone(probeEdge);
// The atlas owns this receiver. Its red and blue distinguish it from the volume.
const atlasProbeBuf = Buffer.from([0, 0, 157, 78, 255, 255]);
atlasProbeBuf.writeUInt16LE(DataUtils.toHalfFloat(.2126 + .7152 * .125 + .0722 * .5), 0);
atlasProbeEdge.extras.superspec.lighting.lights = [{ ...lighting.lights[0], intensity: 0, castsShadow: false }];
const atlasReceiver = atlasProbeEdge.meshes[0].primitives[0].attributes;
atlasReceiver._SUPERSPEC_LIGHT_UV = atlasReceiver.TEXCOORD_0;
atlasProbeEdge.meshes[0].primitives[0].extras = { superspecLightmapPage: 0 };
const atlasProbeBuffer = atlasProbeEdge.buffers.push({ uri: "probe-atlas.bin", byteLength: 6 }) - 1;
const atlasProbeTransport = atlasProbeEdge.bufferViews.push({ buffer: atlasProbeBuffer, byteOffset: 0, byteLength: 5 }) - 1;
const atlasProbeShadow = atlasProbeEdge.bufferViews.push({ buffer: atlasProbeBuffer, byteOffset: 5, byteLength: 1 }) - 1;
atlasProbeEdge.scenes[atlasProbeEdge.scene ?? 0].extras.superspec.lighting.lightmapPages = [lightmapPage(atlasProbeTransport, atlasProbeShadow)];
const atlasProbePlain = structuredClone(atlasProbeEdge);
delete atlasProbePlain.materials[0].extras.materialSpecEdge;
const atlasProbePigment = structuredClone(atlasProbePlain);
atlasProbePigment.scenes[atlasProbePigment.scene ?? 0].extras.worldSpecRender.style.indirect = {
  look: "painted", charted: "pigment", strokeMeters: .28, strokeDetail: .8,
};
const probePaintScenarios = [
  ["strokes", {}], ["detail", { strokeDetail: .9 }],
  ["filter", { filter: { strength: 1, width: .42, stroke: .8 } }],
  ["filtered-detail", { strokeDetail: .7, filter: { strength: 1, width: .42, stroke: .8 } }],
].map(([id, options]) => {
  const world = structuredClone(probeWorld);
  // Uncovered strokes change the wall and floor, and the wash leaves emission separate.
  delete world.materials[0].extras.worldSpecConcrete;
  world.materials[0].emissiveFactor = [.022, .016, .032];
  world.scenes[world.scene ?? 0].extras.worldSpecRender.style.indirect = { look: "painted", strokeMeters: .36, ...options };
  const control = options.filter ? { gifilter: "0" } : { gi: "smooth" };
  return { path: `probe-${id}.gltf`, value: JSON.stringify(world), control };
});
const probeFloorScenarios = new Map(["off", "emission", "floor"].map(mode => {
  const world = structuredClone(probeWorld);
  world.scenes[world.scene ?? 0].extras.worldSpecRender.style.indirect = { look: "painted", strokeMeters: .36 };
  const material = world.materials[0];
  const [red, green, blue] = [.03125, .125, .0625];
  delete material.extras.worldSpecConcrete;
  if (mode === "emission") material.emissiveFactor = [red, green, blue];
  if (mode === "floor") material.extras.materialSpec = {
    live: [{ id: "lightFloor", version: 1, stage: "lighting-composition", arguments: { red: { value: red }, green: { value: green }, blue: { value: blue } } }],
  };
  return [`probe-floor-${mode}.gltf`, JSON.stringify(world)];
}));
const graphicsProfile = {
  version: 1, quality: "high", overrides: { cpu: { geometryLodBias: 1 }, gpu: { renderScale: .75, sunShadowSize: 2048 } },
  diagnostics: { lighting: { fixtures: false }, effects: { displayAA: false } },
};
const lawnWorld = structuredClone(styledWorld);
lawnWorld.extras.superspec.lighting = {
  ...lighting, lights: [{ ...lighting.lights[0], castsShadow: false }], environment: { source: "none", intensity: 0 },
};
lawnWorld.scenes[lawnWorld.scene ?? 0].extras.worldSpecRender.style.foliage = { lawn: "strokes" };
const lawnBytes = paintedLawnFixture(lawnWorld);
const staticLawnWorld = structuredClone(lawnWorld);
staticLawnWorld.scenes[staticLawnWorld.scene ?? 0].extras.worldSpecRender.style.foliage.lawn = "tufts";
const illustratedLawnWorld = structuredClone(lawnWorld);
const illustratedLawnStyle = illustratedLawnWorld.scenes[illustratedLawnWorld.scene ?? 0].extras.worldSpecRender.style;
illustratedLawnStyle.shadow = { look: "illustration" };
illustratedLawnStyle.post = ["bloom"];
illustratedLawnWorld.extras.superspec.lighting.lights = [{ ...lighting.lights[0], direction: [.8, 0, .6] }];
illustratedLawnWorld.materials[0].extras = { grassField: true };
illustratedLawnWorld.materials[0].pbrMetallicRoughness.baseColorFactor = [.12, .16, .03, 1];
const illustratedTurfWorld = structuredClone(illustratedLawnWorld);
illustratedTurfWorld.scenes[illustratedTurfWorld.scene ?? 0].extras.worldSpecRender.style.foliage.lawn = "tufts";
const grassRoleControl = structuredClone(illustratedTurfWorld);
delete grassRoleControl.materials[0].extras.grassField;
const crownWorld = structuredClone(styledWorld);
crownWorld.extras.superspec.lighting = { ...lighting, lights: [{ ...lighting.lights[0], intensity: 2, castsShadow: false }],
  ambient: { intensity: 0 }, environment: { source: "none", intensity: 0 }, toneMapping: "none" };
const { geometry: crownGeometry, stamp: crownStamp, material: crownMaterial, mesh: crownMesh, tangent: crownTangent } = paintedCrownFixture(crownWorld);
const crownControl = structuredClone(crownWorld);
delete crownControl.materials[crownMaterial].extras;
const crownNormalMap = new PNG({ width: 1, height: 1 });
crownNormalMap.data.set([181, 172, 237, 255]);
const mappedCrown = structuredClone(crownWorld);
mappedCrown.images.push({ uri: "crown-normal.png" });
mappedCrown.textures.push({ source: 1 });
mappedCrown.materials[crownMaterial].normalTexture = { index: 1 };
const tangentCrown = structuredClone(mappedCrown);
tangentCrown.meshes[crownMesh].primitives[0].attributes.TANGENT = crownTangent;
const fixtures = new Map([
  ["/fixtures/tinted-parts.gltf", JSON.stringify(tintedWorld)],
  ["/fixtures/tinted-parts.bin", tintedGlb.subarray(28 + tintedJsonSize)],
  ["/fixtures/plain.gltf", JSON.stringify(plain)], ["/fixtures/styled.gltf", JSON.stringify(styled)],
  ["/fixtures/standalone-gtao.gltf", JSON.stringify(standaloneGtao)],
  ["/fixtures/legacy-cast.gltf", JSON.stringify(legacyCast)],
  ["/fixtures/world.gltf", JSON.stringify(world)], ["/fixtures/graphics.json", JSON.stringify(graphicsProfile)],
  ["/fixtures/material-edge.gltf", JSON.stringify(materialEdgeWorld)], ["/fixtures/scene-edge.gltf", JSON.stringify(sceneEdgeWorld)],
  ["/fixtures/both-edges.gltf", JSON.stringify(bothEdgesWorld)],
  ...Array.from(portableEdges, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ...Array.from(portableDiffuse, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ...directEdgeDiffuse,
  ...Array.from(floorFixtures, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ...Array.from(environmentFixtures, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ...scaleSpecularFixtures(portableEdges, lighting),
  ...grazingFalloffFixtures(portableEdges, lighting),
  ...await Promise.all(enamelPaths.map(async (path, index) => [`/fixtures/floor-enamel-${index}.png`, await readFile(libraryPath(path))])),
  ["/fixtures/portable-diffuse-profile.json", JSON.stringify({ version: 1, overrides: { gpu: { antialiasing: "none" } } })],
  ["/fixtures/edge-base.png", edgeTexel([255, 255, 255, 255])],
  ["/fixtures/environment-arguments.png", edgeTexel([255, 0, 255, 255])],
  ["/fixtures/edge-arguments.png", edgeTexel([31, 209, 128, 255])],
  ["/fixtures/bloom.gltf", JSON.stringify(bloomWorld)],
  ["/fixtures/bloom-ordinary.gltf", JSON.stringify(bloomOrdinary)],
  ["/fixtures/service-form.gltf", JSON.stringify(serviceWorld)],
  ["/fixtures/service-form-edge.gltf", JSON.stringify(serviceEdgeWorld)],
  ["/fixtures/service-form-linked-edge.gltf", JSON.stringify(combinedSunEdgeWorld)],
  ...Array.from(satinOperations, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ...Array.from(specularBandWorlds, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ...Array.from(authoredSpecularBands, ([name, scene]) => [`/fixtures/${name}`, JSON.stringify(scene)]),
  ["/fixtures/concrete-grain.gltf", JSON.stringify(grainWorld)], ["/fixtures/concrete-grain.png", PNG.sync.write(grainTile)],
  ["/fixtures/radial.gltf", JSON.stringify(radialWorld)], ["/fixtures/radial-control.gltf", JSON.stringify(radialControl)],
  ...virtualSkyFixtures(radialWorld),
  ["/fixtures/drain-uv.bin", drainUv],
  ["/fixtures/finish-wear.gltf", JSON.stringify(wearWorld)], ["/fixtures/no-finish-wear.gltf", JSON.stringify(noWearWorld)],
  ["/fixtures/finish-rolled-wear.gltf", JSON.stringify(rolledWear)], ["/fixtures/finish-creased-wear.gltf", JSON.stringify(creasedWear)],
  ["/fixtures/duct-creases.bin", creaseDistances],
  ["/fixtures/finish-details.png", PNG.sync.write(finishTile)], ["/fixtures/duct-uv.bin", ductUv],
  ["/fixtures/screen-arris.gltf", JSON.stringify(arrisWorld)], ["/fixtures/no-screen-arris.gltf", JSON.stringify(arrisControl)],
  ["/fixtures/arris-properties.png", PNG.sync.write(arrisTile)],
  ["/fixtures/horizon.gltf", JSON.stringify(horizonWorld)],
  ["/fixtures/standalone-horizon.gltf", JSON.stringify(standaloneHorizon)],
  ["/fixtures/standalone-edges.gltf", JSON.stringify(standaloneEdges)],
  ["/fixtures/standalone-cast.gltf", JSON.stringify(standaloneCast)],
  ["/fixtures/standalone-physical-cast.gltf", JSON.stringify(standalonePhysicalCast)],
  ["/fixtures/standalone-shade.gltf", JSON.stringify(standaloneShade)],
  ["/fixtures/shop.gltf", JSON.stringify(shopWorld)],
  ["/fixtures/shop-stock-outside.gltf", JSON.stringify(stockOutside)],
  ["/fixtures/shop-display-glass.gltf", JSON.stringify(displayGlassWorld)], ["/fixtures/shop-worktop.gltf", JSON.stringify(worktopWorld)],
  ["/fixtures/shop-worktop-probe.gltf", JSON.stringify(worktopProbeWorld)],
  ...portableReflectionFiles,
  ["/fixtures/world-outline.gltf", JSON.stringify(outlineWorld)],
  ["/fixtures/ordinary-outline.gltf", JSON.stringify(outlineOrdinary)],
  ["/fixtures/ordinary-outline-excluded.gltf", JSON.stringify(excludedOutlineOrdinary)],
  ["/fixtures/world-outline-exclusion.gltf", JSON.stringify(excludedOutlineWorld)],
  ["/fixtures/world-outline-nonreflective.gltf", JSON.stringify(specularOutlineWorld(0))],
  ["/fixtures/world-outline-reflective.gltf", JSON.stringify(specularOutlineWorld(6))],
  ...Object.entries(finishZones).flatMap(([finish, { color }]) => {
    const tile = new PNG({ width: 2, height: 2 });
    for (let i = 0; i < tile.data.length; i += 4) tile.data.set([...color, 255], i);
    return [[`/fixtures/shop-material-${finish}.gltf`, JSON.stringify(shopMaterialWorld(finish))],
      [`/fixtures/shop-material-${finish}.png`, PNG.sync.write(tile)]];
  }),
  ["/fixtures/sky.gltf", JSON.stringify(skyWorld)], ["/fixtures/legacy-sky.gltf", JSON.stringify(legacySkyWorld)],
  ["/fixtures/sky-reflection-red.gltf", JSON.stringify(reflectionWorld([.8, .13, .05]))],
  ["/fixtures/sky-reflection-blue.gltf", JSON.stringify(reflectionWorld([.05, .13, .8]))],
  ["/fixtures/photoreal.gltf", JSON.stringify(styledWorld)], ["/fixtures/baked-standard.gltf", JSON.stringify(bakedWorld)],
  ["/fixtures/baked-painted.gltf", JSON.stringify(paintedWorld)], ["/fixtures/light.bin", Buffer.from([0, 0, 85, 85, 255, 255])],
  ["/fixtures/probe.gltf", JSON.stringify(probeWorld)], ["/fixtures/probes.bin", probeBytes],
  ["/fixtures/probe-edge.gltf", JSON.stringify(probeEdge)], ["/fixtures/probe-ao.png", PNG.sync.write(probeMask)],
  ["/fixtures/probe-atlas.gltf", JSON.stringify(atlasProbePlain)], ["/fixtures/probe-atlas-edge.gltf", JSON.stringify(atlasProbeEdge)],
  ["/fixtures/probe-atlas-pigment.gltf", JSON.stringify(atlasProbePigment)],
  ["/fixtures/probe-atlas.bin", atlasProbeBuf],
  ...probePaintScenarios.map(({ path, value }) => [`/fixtures/${path}`, value]),
  ...Array.from(probeFloorScenarios, ([name, value]) => [`/fixtures/${name}`, value]),
  ["/fixtures/lawn.gltf", JSON.stringify(lawnWorld)], ["/fixtures/static-lawn.gltf", JSON.stringify(staticLawnWorld)],
  ["/fixtures/painted-lawn.bin", lawnBytes],
  ["/fixtures/illustrated-lawn.gltf", JSON.stringify(illustratedLawnWorld)],
  ["/fixtures/illustrated-turf.gltf", JSON.stringify(illustratedTurfWorld)],
  ["/fixtures/grass-role-control.gltf", JSON.stringify(grassRoleControl)],
  ["/fixtures/crown.gltf", JSON.stringify(crownWorld)], ["/fixtures/crown-control.gltf", JSON.stringify(crownControl)],
  ["/fixtures/crown.bin", crownGeometry], ["/fixtures/crown.png", crownStamp],
  ["/fixtures/mapped-crown.gltf", JSON.stringify(mappedCrown)], ["/fixtures/tangent-crown.gltf", JSON.stringify(tangentCrown)],
  ["/fixtures/crown-normal.png", PNG.sync.write(crownNormalMap)], ...contourFixtures(plain),
  ["/fixtures/test-scene.bin", binary.subarray(28 + jsonLength)], ["/fixtures/malformed.gltf", "{ invalid JSON"],
]);
const bakedScenePath = process.env.WEBGPU_TEST_SCENE ?? process.env.WEBGPU_WASHROOM;
if (bakedScenePath) fixtures.set("/fixtures/baked.glb", await readFile(bakedScenePath));
const counts = new Map();
const server = createServer(async (request, response) => {
  try {
    const name = new URL(request.url, "http://localhost").pathname;
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".gltf": "model/gltf+json",
      ".glb": "model/gltf-binary", ".png": "image/png", ".wasm": "application/wasm", ".json": "application/json" }[extname(name)] ?? "application/octet-stream";
    const path = resolve(root, "." + name);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    const bytes = fixtures.get(name) ?? await readFile(path);
    if (fixtures.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await launchBrowser();
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  const errors = [];
  let expectGpuValidation = false;
  const validationMessages = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => {
    if (expectGpuValidation) validationMessages.push(event.text());
    if (event.type() === "error" && !event.text().includes("Device Lost") &&
      !(expectGpuValidation && /GPUValidationError|usage.*zero/i.test(event.text()))) errors.push(event.text());
  });
  const ready = async (target, verdict) => {
    await target.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status").dataset.state), undefined, { timeout: 120000 });
    const status = await target.locator("#status").evaluate(el => ({ ...el.dataset, text: el.textContent }));
    assert.equal(status.state === "error" ? "error" : status.renderer, verdict, status.text);
    if (verdict !== "error") assert.equal(await target.locator("#viewport canvas").count(), 1);
    return status;
  };
  const open = async (target, asset, renderer, verdict, settings = {}) => {
    const query = new URLSearchParams({ gltf: "/fixtures/" + asset, gpuprobe: "", renderer, ...settings });
    await target.goto(origin + "/native.html?" + query);
    return ready(target, verdict);
  };
  const failed = async (target, status, detail) => {
    assert.match(status.text, detail);
    assert.equal(status.renderer, undefined);
    assert.equal(await target.locator("#viewport canvas").count(), 0, "Failed WebGPU should release its canvas");
  };
  const graphics = () => page.evaluate(() => {
    const view = window.__worldSpecView;
    const { renderer, scene, camera, controls } = view;
    const canvas = renderer.domElement;
    const gl = view.backend === "webgl" ? renderer.getContext() : undefined;
    const shadowMaps = {};
    scene.traverse(light => {
      if (!light.castShadow || (!light.isDirectionalLight && !light.isSpotLight)) return;
      const kind = light.isDirectionalLight ? "sun" : "fixture";
      shadowMaps[kind] = light.shadow.mapSize.x;
    });
    return { settings: view.graphics, css: [canvas.clientWidth, canvas.clientHeight], shadowMaps,
      buffer: gl ? [gl.drawingBufferWidth, gl.drawingBufferHeight] : [canvas.width, canvas.height],
      pose: [...camera.position.toArray(), ...controls.target.toArray()], shadows: renderer.shadowMap.enabled };
  });
  const assertScale = (view, scale) => {
    assert.equal(view.settings.renderScale, scale);
    assert.deepEqual(view.buffer, view.css.map(size => Math.floor(size * scale)));
  };
  const assertPose = (after, before) => {
    assert.ok(after.every((v, i) => Math.abs(v - before[i]) < 1e-7), `Camera shifted from ${before} to ${after}`);
  };
  const recovered = async () => {
    try {
      await page.waitForFunction(() => {
        const { state, renderer } = document.querySelector("#status").dataset;
        return state === "error" || (state === "ready" && renderer === "webgl");
      }, undefined, { timeout: 20000 });
      assert.equal(await page.locator("#status").getAttribute("data-renderer"), "webgl");
    } catch (cause) {
      throw Error(`Failed to recover with WebGL: ${await page.locator("#status").textContent()}; ${[...errors, ...validationMessages].join("\n")}`, { cause });
    }
  };
  const image = async () => PNG.sync.read(await page.locator("#viewport canvas").screenshot());
  const assertImage = async () => {
    const { data } = await image();
    const colors = new Set();
    for (let i = 0; i < data.length; i += 4 * 17) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    assert.ok(colors.size > 25, `Expected lit test scene geometry in the viewport, found ${colors.size} colors.`);
  };
  const noGPU = await browser.newPage();
  await noGPU.addInitScript(() => { Object.defineProperty(navigator, "gpu", { value: undefined, configurable: true }); });
  assert.match((await open(noGPU, "plain.gltf", "auto", "webgl")).text, /unavailable/i);
  await failed(noGPU, await open(noGPU, "plain.gltf", "webgpu", "error"), /unavailable/i);
  await noGPU.close();
  const noAdapter = await browser.newPage();
  await noAdapter.addInitScript(() => {
    Object.defineProperty(navigator.gpu, "requestAdapter", { value: async () => null });
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type === "webgl2") window.__webglContexts = (window.__webglContexts ?? 0) + 1;
      return getContext.call(this, type, ...args);
    };
  });
  const missingAdapter = /Unable to create WebGPU adapter/;
  await failed(noAdapter, await open(noAdapter, "plain.gltf", "webgpu", "error"), missingAdapter);
  assert.equal(await noAdapter.evaluate(() => window.__webglContexts ?? 0), 0, "Explicit WebGPU must never create a fallback context");
  assert.match((await open(noAdapter, "plain.gltf", "auto", "webgl")).text, missingAdapter);
  await noAdapter.close();
  const invalidDevice = await browser.newPage();
  await invalidDevice.addInitScript(() => {
    GPUAdapter.prototype.requestDevice = async () => { throw new TypeError("fixture unsupported required limits"); };
  });
  await failed(invalidDevice, await open(invalidDevice, "plain.gltf", "auto", "error"), /initialization failed.*fixture unsupported required limits/);
  await invalidDevice.close();
  const invalidShader = await browser.newPage();
  await invalidShader.addInitScript(() => {
    const createShaderModule = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (descriptor) {
      const code = document.querySelector("#viewport canvas") ? "invalid_first_frame_wgsl_token" : descriptor.code;
      return createShaderModule.call(this, { ...descriptor, code });
    };
  });
  await failed(invalidShader, await open(invalidShader, "plain.gltf", "auto", "error"), /first frame[\s\S]*invalid_first_frame_wgsl_token/);
  await invalidShader.close();
  await open(page, "world.gltf", "webgl", "webgl");
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").some(r => r.name.includes("/native-webgpu-"))), false);
  const preset = page.getByLabel("Graphics", { exact: true });
  assert.equal(await preset.inputValue(), "medium");
  const medium = await graphics();
  assert.equal(medium.settings.preset, "medium");
  assertScale(medium, 1);
  assert.deepEqual(medium.shadowMaps, { sun: 2048, fixture: 512 });
  const viewerPose = await page.evaluate(() => {
    const { camera, controls } = window.__worldSpecView;
    camera.position.set(5.3, 4.1, 6.2);
    controls.target.set(.8, 1.4, -.75);
    controls.update();
    return [...camera.position.toArray(), ...controls.target.toArray()];
  });
  await Promise.all([page.waitForURL(url => JSON.parse(url.searchParams.get("profile") ?? "{}").preset === "high"),
    preset.selectOption({ label: "High" })]);
  await ready(page, "webgl");
  const veryHigh = await graphics();
  assert.equal(await preset.inputValue(), "high");
  assert.equal(veryHigh.settings.preset, "high");
  assertScale(veryHigh, 1);
  assert.deepEqual(veryHigh.css, medium.css);
  assert.deepEqual(veryHigh.shadowMaps, { sun: 4096, fixture: 512 });
  assertPose(veryHigh.pose, viewerPose);
  await page.getByText("Graphics options", { exact: true }).click();
  await page.getByLabel("Render scale (%)", { exact: true }).fill("80");
  await page.getByLabel("Geometry LOD", { exact: true }).selectOption("medium");
  await page.getByLabel("Material detail", { exact: true }).selectOption("high");
  await page.getByLabel("Shadows", { exact: true }).selectOption("medium");
  await Promise.all([page.waitForURL(url => JSON.parse(url.searchParams.get("profile") ?? "{}").overrides?.renderScale === .8),
    page.getByRole("button", { name: "Apply", exact: true }).click()]);
  await ready(page, "webgl");
  const custom = await graphics();
  assertScale(custom, .8);
  assert.deepEqual(custom.css, medium.css);
  assert.deepEqual(custom.shadowMaps, medium.shadowMaps);
  assert.equal(custom.settings.geometryLodBias, medium.settings.geometryLodBias);
  assert.equal(custom.settings.materialAnisotropy, 8);
  assertPose(custom.pose, viewerPose);
  await open(page, "world.gltf", "webgl", "webgl", { profile: "/fixtures/graphics.json" });
  const fromFile = await graphics();
  assert.equal(fromFile.settings.preset, "high");
  assertScale(fromFile, .75);
  assert.equal(fromFile.settings.materialAnisotropy, 8);
  assert.deepEqual(fromFile.shadowMaps, { sun: 2048 });
  assert.equal(counts.get("/fixtures/graphics.json"), 1);
  await open(page, "world.gltf", "webgl", "webgl", { profile: "/fixtures/graphics.json", fixtures: "on", shadows: "off" });
  const legacy = await graphics();
  assertScale(legacy, .75);
  assert.equal(legacy.shadows, false);
  assert.equal(await page.evaluate(() => !!window.__worldSpecView.scene.getObjectByName("shop-fixture")), true);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.equal(await page.locator("#viewport canvas").count(), 0);
  assert.equal(await page.evaluate(() => window.__worldSpecView), undefined);
  const ordinary = await open(page, "plain.gltf", "auto", "webgpu", { profile: "/fixtures/graphics.json" });
  assert.equal(ordinary.appearance, "standard");
  assertScale(await graphics(), .75);
  const adapter = await page.evaluate(async () => {
    const view = window.__worldSpecView;
    if (!view.renderer.backend.isWebGPUBackend) throw Error("The selected backend is not WebGPU");
    await view.settle();
    const info = view.renderer.backend.device.adapterInfo;
    return info?.description || info?.vendor;
  });
  await assertImage();
  const worldShadow = () => page.evaluate(() => {
    const { scene } = window.__worldSpecView;
    const sun = scene.children.find(node => node.isDirectionalLight);
    let edgeCoverage = false;
    scene.traverse(node => {
      if (node.material?.userData.worldSpecConcrete && node.material.outputNode) edgeCoverage = true;
    });
    return { live: !!sun.shadow.map, painted: !!sun.shadow.filterNode, edgeCoverage };
  });
  for (const [edgeCoverage, control, material] of [
    [false, "photoreal.gltf", "material-edge.gltf"], [true, "scene-edge.gltf", "both-edges.gltf"],
  ]) {
    const expected = { live: true, painted: false, edgeCoverage };
    await open(page, control, "webgpu", "webgpu");
    assert.deepEqual(await worldShadow(), expected);
    const baseline = await image();
    await open(page, material, "webgpu", "webgpu");
    assert.deepEqual(await worldShadow(), expected);
    const glint = await image();
    assert.deepEqual([glint.width, glint.height], [baseline.width, baseline.height]);
    let brighter = 0;
    for (let pixel = 0; pixel < glint.data.length; pixel += 4) {
      if ([0, 1, 2].every(channel => glint.data[pixel + channel] - baseline.data[pixel + channel] >= 8)) brighter++;
    }
    assert.ok(brighter >= 100, `The slab's edge glint should brighten visible pixels with scene edge lighting ${edgeCoverage ? "on" : "off"} (${brighter} lit pixels)`);
    await open(page, material, "webgpu", "webgpu", { paint: "off" });
    assert.ok((await image()).data.equals(glint.data), "A legacy scene-pass link preserves the material's edge glint");
  }
  await open(page, "material-edge.gltf", "webgpu", "webgpu", { edgeboost: "on" });
  assert.deepEqual(await worldShadow(), { live: true, painted: false, edgeCoverage: true });
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", edgeboost: "off", ao: "off", aa: "off" };
    const reference = new Map();
    for (const scope of ["ordinary", "world"]) {
      let neutral;
      for (const mode of ["off", "numeric", "packed", "invalid"]) {
        await open(page, `portable-edge-${scope}-${mode}.gltf`, backend, backend, view);
        const result = (await image()).data;
        if (scope === "ordinary") reference.set(mode, result);
        else assert.ok(result.equals(reference.get(mode)), `${backend} ${mode} edge glint follows the material in both scenes`);
        if (mode === "off") neutral = result;
        if (mode === "packed") assert.ok(result.equals(reference.get("numeric")), `${backend} packed edge mask preserves its decoded scalar`);
        if (mode === "invalid") assert.ok(result.equals(neutral), `${backend} ignores an out-of-range packed channel`);
        if (mode === "numeric") {
          let brighter = 0;
          for (let pixel = 0; pixel < result.length; pixel += 4) if (result[pixel] - neutral[pixel] > 4) brighter++;
          assert.ok(brighter >= 100, `${backend} ${scope} should light the authored edge (${brighter} pixels)`);
        }
      }
    }
    for (const scope of ["ordinary", "world"]) {
      const capture = async mode => {
        await open(page, `packed-uv0-${scope}-${mode}.gltf`, backend, backend, view);
        await page.evaluate(async () => window.__worldSpecView.settle?.());
        return (await image()).data;
      };
      const off = await capture("off"), numeric = await capture("numeric"), packed = await capture("packed");
      assert.ok(!numeric.equals(off), `${backend} ${scope} applies the edge and floor without a color map`);
      assert.ok(packed.equals(numeric), `${backend} ${scope} reads packed parameters from UV0`);
      assert.ok((await capture("missing-uv")).equals(off), `${backend} ${scope} requires UV0 for packed parameters`);
    }
  }
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", edgeboost: "off", ao: "off", aa: "off", profile: "/fixtures/portable-diffuse-profile.json" };
    const diffuse = async (light, scope, mode) => {
      await open(page, `portable-diffuse-${light}-${scope}-${mode}.gltf`, backend, backend, view);
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return (await image()).data;
    };
    const hasGain = (from, to) => {
      let brighter = 0;
      for (let at = 0; at < from.length; at += 4) if (to[at] - from[at] > 4) brighter++;
      return brighter > 100;
    };
    const captureEdge = async (scope, light, mode) => {
      await open(page, `direct-edge-diffuse-${scope}-${light}-${mode}.gltf`, backend, backend, view);
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return (await image()).data;
    };
    for (const scope of ["ordinary", "world"]) {
      const neutral = await captureEdge(scope, "sun", "off");
      const raised = await captureEdge(scope, "sun", "on");
      assert.ok(hasGain(neutral, raised), `${backend} ${scope} brightens the edge in direct light`);
      const ambient = await captureEdge(scope, "ambient", "off");
      assert.ok(ambient.equals(await captureEdge(scope, "ambient", "on")),
        `${backend} ${scope} leaves indirect diffuse unchanged`);
    }
    const direct = await diffuse("direct", "ordinary", "numeric");
    for (const scope of ["ordinary", "world"]) {
      assert.ok(hasGain(direct, await diffuse("direct", scope, "off")), `${backend} ${scope} applies the authored direct diffuse gain`);
      assert.ok(direct.equals(await diffuse("direct", scope, "packed")), `${backend} ${scope} decodes both packed diffuse arguments`);
    }
    assert.ok((await diffuse("aliased", "ordinary", "numeric")).equals(await diffuse("aliased", "ordinary", "packed")),
      `${backend} reads packed diffuse channels without the shared color map's transfer function`);
    assert.ok(hasGain(await diffuse("ambient", "ordinary", "numeric"), await diffuse("ambient", "ordinary", "off")), `${backend} applies the gain to indirect diffuse`);
    const metal = await diffuse("metal", "ordinary", "off");
    assert.ok(hasGain(await diffuse("metal", "ordinary", "dark"), metal), `${backend} the metal fixture draws direct specular`);
    assert.ok(metal.equals(await diffuse("metal", "ordinary", "numeric")), `${backend} leaves specular unchanged`);
  }
  for (const backend of ["webgl", "webgpu"]) {
    const view = { edgeboost: "off", ao: "off", aa: "off", profile: "/fixtures/portable-diffuse-profile.json" };
    const enamelView = { camera: "1.7 -2.5 2.28", target: ".25 .65 2.1", fov: "29", "view-height": "2.4" };
    const matteView = { camera: "4 -4 3", target: "1 -1 1", fov: "42", "view-height": "5.5" };
    const floor = async (asset, projection) => {
      await open(page, `light-floor-${asset}.gltf`, backend, backend, { ...view, ...(asset.startsWith("enamel-") ? enamelView : matteView), projection });
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return (await image()).data;
    };
    const brighter = (dark, lit) => {
      let count = 0;
      for (let at = 0; at < dark.length; at += 4) if (lit[at + 1] - dark[at + 1] > 5) count++;
      return count;
    };
    for (const projection of ["perspective", "orthographic"]) {
      const enamelOff = await floor("enamel-off", projection), enamelOn = await floor("enamel-constant", projection);
      assert.ok(brighter(enamelOff, enamelOn) > 40, `${backend} ${projection} retains the authored enamel floor`);
      const matte = await floor("matte-ordinary-constant", projection);
      for (const scope of ["ordinary", "world"]) {
        const neutral = await floor(`matte-${scope}-off`, projection);
        assert.ok(brighter(neutral, matte) > 100, `${backend} ${projection} ${scope} applies the matte floor without a light field`);
        assert.ok(matte.equals(await floor(`matte-${scope}-packed`, projection)), `${backend} ${scope} decodes the same floor from packed arguments`);
        assert.ok(neutral.equals(await floor(`matte-${scope}-missing`, projection)), `${backend} ${scope} keeps a missing packed floor unapplied`);
      }
    }
  }
  await checkScaleSpecular(page, open, image);
  await checkGrazingFalloff(page, open, image);
  for (const backend of ["webgl", "webgpu"]) for (const scope of ["ordinary", "world"]) {
    const view = { camera: "1.7 -2.5 2.28", target: ".25 .65 2.1", fov: "29", edgeboost: "off", ao: "off", aa: "off",
      profile: "/fixtures/portable-diffuse-profile.json" };
    const reflect = async mode => {
      await open(page, `environment-look-${scope}-${mode}.gltf`, backend, backend, view);
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return (await image()).data;
    };
    const changed = (a, b) => {
      let pixels = 0;
      for (let at = 0; at < a.length; at += 4) {
        if ([0, 1, 2].some(channel => Math.abs(a[at + channel] - b[at + channel]) > 2)) pixels++;
      }
      return pixels;
    };
    const off = await reflect("off"), neutral = await reflect("neutral");
    const roughness = await reflect("roughness"), wide = await reflect("wide"), band = await reflect("band"), joint = await reflect("joint");
    assert.ok(off.equals(neutral), `${backend} ${scope} keeps the ordinary zero-spread, default-roughness reflection`);
    assert.ok(changed(off, roughness) > 100, `${backend} ${scope} samples the authored environment roughness`);
    assert.ok(changed(roughness, wide) > 100, `${backend} ${scope} samples the authored angular spread`);
    assert.ok(changed(off, band) > 100 && changed(wide, joint) > 100, `${backend} ${scope} bands the chosen environment radiance`);
    assert.ok(joint.equals(await reflect("packed")), `${backend} ${scope} reads its packed environment arguments losslessly`);
    assert.ok((await reflect("no-env")).equals(await reflect("no-effect")), `${backend} ${scope} keeps direct light without an environment`);
    const diffuse = await reflect("diffuse"), coat = await reflect("clearcoat");
    assert.ok(changed(diffuse, coat) > 100, `${backend} ${scope} gives the clearcoat its own environment response`);
    assert.ok(diffuse.equals(await reflect("diffuse-effect")), `${backend} ${scope} keeps the diffuse environment contributions`);
    assert.ok(coat.equals(await reflect("clearcoat-effect")), `${backend} ${scope} keeps the clearcoat environment contributions`);
  }
  const bloomReport = {};
  for (const [scope, asset] of [["world", "bloom.gltf"], ["ordinary", "bloom-ordinary.gltf"]]) for (const backend of ["webgl", "webgpu"]) {
    await open(page, asset, backend, backend, { bloom: "off" });
    const unlit = await image();
    const bloomStatus = await open(page, asset, backend === "webgpu" ? "auto" : backend, backend, { bloom: scope === "world" ? "on" : "auto" });
    assert.equal(bloomStatus.appearance, "standard");
    const bloom = await image();
    let brighter = 0, total = 0;
    for (let pixel = 0; pixel < bloom.data.length; pixel += 4) {
      const gain = ((bloom.data[pixel] - unlit.data[pixel]) + (bloom.data[pixel + 1] - unlit.data[pixel + 1])
        + (bloom.data[pixel + 2] - unlit.data[pixel + 2])) / 3;
      if (gain > 4) brighter++;
      total += gain;
    }
    const name = scope + "/" + backend;
    bloomReport[name] = { brighter, mean: total / (bloom.width * bloom.height) };
    assert.ok(brighter >= 100, `${name} bloom should brighten visible highlights (${JSON.stringify(bloomReport[name])})`);
  }
  const horizonReport = {};
  for (const asset of ["horizon.gltf", "standalone-horizon.gltf", "standalone-gtao.gltf"]) {
    const horizonMasks = new Map(), counts = {};
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
    for (const backend of ["webgl", "webgpu"]) {
      await open(page, asset, backend, backend, { ...view, ao: "off" });
      const neutral = await image();
      const ao = await open(page, asset, backend === "webgpu" ? "auto" : backend, backend, view);
      assert.equal(ao.appearance, "standard");
      const shaded = await image();
      const mask = new Uint8Array(shaded.width * shaded.height);
      let darkened = 0, total = 0;
      for (let pixel = 0; pixel < mask.length; pixel++) {
        const gain = [0, 1, 2].reduce((sum, c) => sum + neutral.data[4 * pixel + c] - shaded.data[4 * pixel + c], 0) / 3;
        if (gain > 4) { mask[pixel] = 1; darkened++; }
        total += gain;
      }
      horizonMasks.set(backend, mask);
      counts[backend] = { darkened, mean: total / mask.length };
      assert.ok(darkened >= 500, `${asset} ${backend} AO should darken visible contacts (${JSON.stringify(counts[backend])})`);
    }
    const webglContacts = horizonMasks.get("webgl"), webgpuContacts = horizonMasks.get("webgpu");
    const shared = webglContacts.reduce((count, visible, pixel) => count + visible * webgpuContacts[pixel], 0);
    assert.ok(shared > .6 * Math.min(counts.webgl.darkened, counts.webgpu.darkened),
      `${asset} AO contacts should overlap across backends (${shared} shared pixels, ${JSON.stringify(counts)})`);
    horizonReport[asset] = { ...counts, shared };
  }
  const standaloneEdgeReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const camera = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
    await open(page, "standalone-edges.gltf", backend, backend, { ...camera, edgeboost: "off" });
    const neutral = await image();
    const status = await open(page, "standalone-edges.gltf", backend === "webgpu" ? "auto" : backend, backend, camera);
    assert.equal(status.appearance, "standard");
    const lit = await image();
    let brighter = 0, total = 0;
    for (let pixel = 0; pixel < lit.data.length; pixel += 4) {
      const gain = [0, 1, 2].reduce((sum, c) => sum + lit.data[pixel + c] - neutral.data[pixel + c], 0) / 3;
      brighter += gain > 2 ? 1 : 0;
      total += gain;
    }
    standaloneEdgeReport[backend] = { brighter, mean: total / (lit.width * lit.height) };
    assert.ok(brighter > 25, `${backend} should light edges facing the sun (${JSON.stringify(standaloneEdgeReport[backend])})`);
    await open(page, "standalone-edges.gltf", backend, backend, { ...camera, shadows: "off", edgeboost: "off" });
    const noShadow = await image();
    await open(page, "standalone-edges.gltf", backend, backend, { ...camera, shadows: "off", edgeboost: "on" });
    assert.ok((await image()).data.equals(noShadow.data), `${backend} the edge pass needs a live sun shadow map`);
  }
  const standaloneCastReport = {};
  const standaloneBlurReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const camera = { camera: "4 -4 3", target: "1 -1 1", fov: "42", shadows: "off" };
    await open(page, "standalone-edges.gltf", backend, backend, camera);
    const plain = await image();
    const countFiltered = filtered => {
      let changed = 0;
      for (let i = 0; i < plain.data.length; i += 4) {
        changed += [0, 1, 2].some(channel => Math.abs(plain.data[i + channel] - filtered.data[i + channel]) > 5) ? 1 : 0;
      }
      return changed;
    };
    await open(page, "standalone-edges.gltf", backend, backend, { ...camera, edgeblur: "on", edgethreshold: ".04" });
    const low = countFiltered(await image());
    await open(page, "standalone-edges.gltf", backend, backend, { ...camera, edgeblur: "on", edgethreshold: ".8" });
    const high = countFiltered(await image());
    assert.ok(low > 150 && high < low * .3, `${backend} display filtering should respond to the contrast threshold (${low}, ${high})`);
    standaloneBlurReport[backend] = { low, high };
  }
  for (const backend of ["webgl", "webgpu"]) {
    const camera = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
    await open(page, "standalone-cast.gltf", backend, backend, { ...camera, castshadowfilter: "standard" });
    const plainCast = await image();
    const status = await open(page, "standalone-cast.gltf", backend === "webgpu" ? "auto" : backend, backend, camera);
    assert.equal(status.appearance, "standard");
    const painted = await image();
    let changed = 0;
    for (let pixel = 0; pixel < painted.data.length; pixel += 4) {
      if ([0, 1, 2].some(channel => Math.abs(painted.data[pixel + channel] - plainCast.data[pixel + channel]) > 2)) changed++;
    }
    standaloneCastReport[backend] = changed;
    assert.ok(changed > 50, `${backend} should draw the authored cast filter (${changed} pixels)`);
    await open(page, "standalone-physical-cast.gltf", backend, backend, { ...camera, castshadowfilter: "painted" });
    assert.ok((await image()).data.equals(painted.data), `${backend} applies the requested cast filter with physical shadows`);
  }
  const standaloneShadeReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const camera = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
    await open(page, "standalone-shade.gltf", backend, backend, { ...camera, shadowstyle: "plain" });
    const plainShade = await image();
    const status = await open(page, "standalone-shade.gltf", backend === "webgpu" ? "auto" : backend, backend, camera);
    assert.equal(status.appearance, "standard");
    const shaded = await image();
    let colored = 0, darker = 0;
    for (let pixel = 0; pixel < shaded.data.length; pixel += 4) {
      const r = plainShade.data[pixel] - shaded.data[pixel], g = plainShade.data[pixel + 1] - shaded.data[pixel + 1];
      const b = plainShade.data[pixel + 2] - shaded.data[pixel + 2];
      if (r - b > 4) colored++;
      if (r + g + b > 9) darker++;
    }
    standaloneShadeReport[backend] = { colored, darker };
    assert.ok(colored > 500 && darker > 500, `${backend} should draw the authored shade and hue`);
  }
  const shopReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const inside = { camera: "20 3 3", target: "17.1 5 1.1", fov: "42" };
    const outside = { ...inside, camera: "9 3 3" };
    await open(page, "shop.gltf", backend, backend, { ...outside, shopart: "off" });
    const outsideBase = await image();
    await open(page, "shop.gltf", backend, backend, { ...outside, shopart: "palette" });
    assert.ok((await image()).data.equals(outsideBase.data), `${backend} shop finish is neutral outside the shop view`);
    await open(page, "shop.gltf", backend, backend, { ...inside, shopart: "off" });
    const neutral = await image();
    const looks = new Map();
    shopReport[backend] = {};
    for (const look of ["default", "wash", "brush", "palette"]) {
      const status = await open(page, "shop.gltf", backend === "webgpu" ? "auto" : backend, backend, { ...inside, shopart: look });
      assert.equal(status.appearance, "standard");
      const styled = await image();
      let changed = 0;
      for (let p = 0; p < styled.data.length; p += 4)
        if ([0, 1, 2].some(c => Math.abs(styled.data[p+c] - neutral.data[p+c]) > 2)) changed++;
      assert.ok(changed > 200, `${backend} ${look} shop look should affect the bay (${changed} pixels)`);
      assert.ok([...looks.values()].every(previous => !styled.data.equals(previous)), `${backend} selects each shop look independently`);
      looks.set(look, styled.data);
      shopReport[backend][look] = changed;
    }
    await page.evaluate(async () => {
      const view = window.__worldSpecView;
      view.camera.position.set(9, 3, -3); // glTF coordinates of the outside camera above.
      view.controls.update();
      view.render();
      await view.settle();
    });
    assert.ok((await image()).data.equals(outsideBase.data), `${backend} leaving the shop restores the same frame without a reload`);
  }
  const shopMaterialReport = {};
  const changes = (a, b, threshold = 3) => {
    let pixels = 0;
    for (let i = 0; i < a.data.length; i += 4)
      if ([0, 1, 2].some(c => Math.abs(a.data[i + c] - b.data[i + c]) > threshold)) pixels++;
    return pixels;
  };
  for (const backend of ["webgl", "webgpu"]) {
    const report = shopMaterialReport[backend] = {};
    for (const [finish, zone] of Object.entries(finishZones)) {
      const view = { camera: `18.4 ${-2.6 - zone.z} 2.44`, target: `16.75 ${-.25 - zone.z} 1.94`, fov: "37" };
      await open(page, `shop-material-${finish}.gltf`, backend, backend, { ...view, shopfinish: "off" });
      const plain = await image();
      await open(page, `shop-material-${finish}.gltf`, backend === "webgpu" ? "auto" : backend, backend, view);
      report[finish] = changes(plain, await image());
      assert.ok(report[finish] > 250, `${backend} ${finish} only affected ${report[finish]} pixels`);
    }
    const outside = { camera: "2.4 -10.6 2.44", target: ".75 -8.25 1.94", fov: "37" };
    await open(page, "shop-stock-outside.gltf", backend, backend, { ...outside, shopfinish: "off" });
    const outsidePlain = await image();
    await open(page, "shop-stock-outside.gltf", backend, backend, outside);
    assert.equal(changes(outsidePlain, await image(), 0), 0, `${backend} the stock effect stays in the shop`);
    const display = { camera: "2.4 -2.6 2.4", target: ".75 -.25 1.9", fov: "37", shadows: "off" };
    await open(page, "shop-display-glass.gltf", backend, backend, { ...display, shopfinish: "off" });
    const directLit = await image();
    await open(page, "shop-display-glass.gltf", backend, backend, display);
    report.display = changes(directLit, await image());
    assert.ok(report.display > 700, `${backend} the pane should reject ${report.display} spotlight pixels`);
    const worktop = { camera: "18.58 3.15 1.35", target: "18.31 3.44 .945", fov: "36" };
    await open(page, "shop-worktop.gltf", backend, backend, { ...worktop, worktopreflection: "strip" });
    const strip = await image();
    await open(page, "shop-worktop.gltf", backend, backend, worktop);
    const painted = await image();
    await open(page, "shop-worktop.gltf", backend, backend, { ...worktop, worktopreflection: "raw" });
    const raw = await image();
    report.worktop = changes(strip, painted);
    report.filtered = changes(painted, raw, 0);
    assert.ok(report.worktop > 100, `${backend} needs the box-projected worktop reflection (${report.worktop} pixels)`);
    assert.ok(report.filtered > 100, `${backend} the raw panorama should omit filtering (${report.filtered} pixels)`);
    await open(page, "shop-worktop-probe.gltf", backend, backend, { ...worktop, worktopreflection: "strip" });
    const local = await image();
    await open(page, "shop-worktop-probe.gltf", backend, backend, { ...worktop, worktopreflection: "raw" });
    assert.equal(changes(local, await image(), 0), 0, `${backend} the authored probe overrides the legacy worktop panorama`);
    assert.ok(changes(strip, local) > 100, `${backend} the worktop should read the authored probe`);
  }
  for (const look of Object.keys(shopMaterialReport.webgl)) {
    const ratio = shopMaterialReport.webgpu[look] / shopMaterialReport.webgl[look];
    assert.ok(ratio > .6 && ratio < 1.67, `${look} should reach the same receivers: ${JSON.stringify(shopMaterialReport)}`);
  }
  console.log(JSON.stringify({ shopMaterialReport }));
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "18.58 3.15 1.35", target: "18.31 3.44 .945", fov: "36", edgeboost: "off", ao: "off", aa: "off",
      profile: "/fixtures/portable-diffuse-profile.json" };
    const probes = async (scope, mode, overrides = {}) => {
      await open(page, `reflection-${scope}-${mode}.gltf`, backend, backend, { ...view, ...overrides });
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return image();
    };
    const ordinary = await probes("ordinary", "local");
    for (const scope of ["ordinary", "world"]) {
      const off = await probes(scope, "off");
      assert.ok(changes(off, ordinary) > 100, `${backend} ${scope} draws the authored reflection probe`);
      assert.equal(changes(ordinary, await probes(scope, "local"), 0), 0, `${backend} binds the same probe in ${scope}`);
      assert.equal(changes(off, await probes(scope, "unavailable"), 0), 0, `${backend} preserves the surface without a reflection field`);
      assert.equal(changes(off, await probes(scope, "local", { reflectionprobes: "off" }), 0), 0, `${backend} respects the probe pass setting`);
      const legacy = changes(off, await probes(scope, "legacy"), 0);
      if (scope === "ordinary") assert.equal(legacy, 0, `${backend} uses only explicit material operations in ordinary glTF`);
      else assert.ok(legacy > 100, `${backend} keeps the existing WorldSpec box reflection (${legacy} pixels)`);
    }
  }
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", ao: "off", outline: "debug" };
    await open(page, "ordinary-outline.gltf", backend, backend, view);
    const admitted = await image();
    await open(page, "ordinary-outline-excluded.gltf", backend, backend, view);
    const excluded = await image();
    let visibleInk = 0, excludedInk = 0;
    for (let pixel = 0; pixel < admitted.data.length; pixel += 4) {
      visibleInk += admitted.data[pixel] < 245 ? 1 : 0;
      excludedInk += excluded.data[pixel] < 245 ? 1 : 0;
    }
    assert.ok(visibleInk > 100, `${backend} ordinary authored outline has no visible geometry (${visibleInk})`);
    assert.equal(excludedInk, 0, `${backend} ordinary material outline exclusions`);
  }
  for (const backend of ["webgl", "webgpu"]) for (const scope of ["ordinary", "world"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", "view-height": "5", ao: "off", aa: "off", projection: "orthographic" };
    const asset = scope === "world" ? "world-outline.gltf" : "ordinary-outline.gltf";
    await open(page, asset, backend, backend, { ...view, outline: "off" });
    const off = await image();
    await open(page, asset, backend, backend, view);
    assert.equal(await page.evaluate(() => window.__worldSpecView.camera.isOrthographicCamera), true);
    const changed = changes(off, await image());
    assert.ok(changed > 50, `${backend} ${scope} orthographic outline only changed ${changed} pixels`);
    await open(page, asset, backend, backend, { ...view, outline: "debug" });
    const ink = await image();
    let visible = 0;
    for (let index = 0; index < ink.data.length; index += 4) visible += Number(ink.data[index] < 245);
    assert.ok(visible > 100, `${backend} ${scope} orthographic debug drew only ${visible} ink pixels`);
    if (scope === "ordinary") {
      await open(page, "ordinary-outline-excluded.gltf", backend, backend, { ...view, outline: "debug" });
      assert.ok((await image()).data.every(channel => channel === 255), `${backend} excluded orthographic surfaces drew ink`);
    }
  }
  const outlineReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "2.4 -2.6 2.4", target: ".72 -.56 1.25", fov: "50", ao: "off", aa: "off" };
    await open(page, "world-outline.gltf", backend, backend, { ...view, outline: "off" });
    const noInk = await image();
    await open(page, "world-outline.gltf", backend === "webgpu" ? "auto" : backend, backend, view);
    const colorInk = await image();
    const colored = changes(noInk, colorInk);
    assert.ok(colored > 500, `${backend} has no visible outline in the color pass (${colored})`);
    const debug = { ...view, outline: "debug" };
    await open(page, "world-outline.gltf", backend, backend, debug);
    const ink = await image();
    await open(page, "world-outline-exclusion.gltf", backend, backend, debug);
    const excluded = await image();
    await open(page, "world-outline-exclusion.gltf", backend, backend, { ...debug, exclusiondepth: "full", exclusioncull: "off" });
    assert.equal(changes(excluded, await image(), 0), 0, `${backend} the compact outline depth pass must match full shading`);
    let removed = 0, remaining = 0;
    for (let i = 0; i < ink.data.length; i += 4) {
      if (excluded.data[i] - ink.data[i] > 10) removed++;
      if (excluded.data[i] < 245) remaining++;
    }
    assert.ok(removed > 50 && remaining > 200, `${backend} exclude only the bench's visible outline (${removed}, ${remaining})`);
    await open(page, "world-outline-nonreflective.gltf", backend, backend, debug);
    const dark = await image();
    await open(page, "world-outline-reflective.gltf", backend === "webgpu" ? "auto" : backend, backend, debug);
    const bright = await image();
    let preserved = 0, attenuated = 0;
    for (let i = 0; i < dark.data.length; i += 4) {
      if (bright.data[i] - dark.data[i] > 10) attenuated++;
      if (bright.data[i] < 245) preserved++;
    }
    assert.ok(attenuated > 70 && preserved > 200, `${backend} specular removes ink only on highlights (${attenuated}, ${preserved})`);
    outlineReport[backend] = { colored, removed, remaining, attenuated, preserved };
  }
  for (const term of ["removed", "remaining", "attenuated", "preserved"]) {
    const ratio = outlineReport.webgpu[term] / outlineReport.webgl[term];
    assert.ok(ratio > .8 && ratio < 1.25, `${term} must reach the same outline pixels: ${JSON.stringify(outlineReport)}`);
  }
  console.log(JSON.stringify({ outlineReport }));
  const skyReport = {};
  const encodeSky = value => Math.round(255 * (value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055));
  for (const backend of ["webgl", "webgpu"]) {
    const views = [
      ["sky.gltf", "10 8 11", sky.horizon.map((channel, i) => channel + .6 * (sky.zenith[i] - channel))],
      ["sky.gltf", "10 8 -1", sky.ground],
      ["legacy-sky.gltf", "10 8 -1", legacySkyWorld.extras.superspec.lighting.sky.ground],
    ];
    skyReport[backend] = [];
    for (const [asset, target, radiance] of views) {
      await open(page, asset, backend === "webgpu" ? "auto" : backend, backend, { camera: "10 0 5", target, fov: "30" });
      const { width, height, data } = await image();
      const pixel = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
      const rgb = [...data.subarray(pixel, pixel + 3)], expected = radiance.map(encodeSky);
      assert.ok(rgb.every((value, i) => Math.abs(value - expected[i]) <= 2), `${backend} ${asset} sky reads ${rgb}, expected ${expected}`);
      skyReport[backend].push(rgb);
    }
    for (const [look, dominant, other] of [["red", 0, 2], ["blue", 2, 0]]) {
      await open(page, `sky-reflection-${look}.gltf`, backend === "webgpu" ? "auto" : backend, backend, {
        camera: "3 .58 2.16", target: ".38 .58 2.14", fov: "36",
      });
      assert.ok(await page.evaluate(() => window.__worldSpecView.scene.environment?.image?.width > 0));
      const { width, height, data } = await image();
      const pixel = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
      const rgb = [...data.subarray(pixel, pixel + 3)];
      assert.ok(rgb[dominant] - rgb[other] > 70, `${backend} duct must reflect the ${look} sky (${rgb})`);
      skyReport[backend].push(rgb);
    }
  }
  for (const [asset, paint, expected] of [
    ["baked-standard.gltf", "auto", false], ["baked-standard.gltf", "castShadow:painted", true],
    ["baked-painted.gltf", "auto", true], ["baked-painted.gltf", "castShadow:standard", false],
  ]) {
    await open(page, asset, "webgpu", "webgpu", { paint });
    assert.deepEqual(await worldShadow(), { live: expected, painted: expected, edgeCoverage: false });
  }
  const serviceReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
    await open(page, "service-form.gltf", backend, backend, { ...view, shadowform: "0", shadowformfill: "0" });
    const neutral = await image();
    const status = await open(page, "service-form.gltf", backend === "webgpu" ? "auto" : backend, backend,
      { ...view, shadowform: "1", shadowformfill: "1" });
    assert.equal(status.appearance, "standard");
    const filled = await image();
    let brighter = 0, sum = 0;
    for (let pixel = 0; pixel < filled.data.length; pixel += 4) {
      const gain = [0, 1, 2].reduce((total, channel) => total + filled.data[pixel + channel] - neutral.data[pixel + channel], 0) / 3;
      if (gain > 6) brighter++;
      sum += gain;
    }
    serviceReport[backend] = { brighter, mean: sum / (filled.width * filled.height) };
    assert.ok(brighter > 100, `${backend} service metal should catch form light (${JSON.stringify(serviceReport[backend])})`);
    const edge = async (form, fill) => {
      await open(page, "service-form-edge.gltf", backend, backend, { ...view, shadowform: form, shadowformfill: fill });
      return (await image()).data;
    };
    const neutralEdge = await edge("0", "0"), sunward = await edge("1", "0"), fillward = await edge("0", "1");
    assert.ok(!fillward.equals(neutralEdge) && !sunward.equals(fillward),
      `${backend} uses separate sunward and fill contributions on edged service metal`);
    await open(page, "service-form-linked-edge.gltf", backend, backend, { ...view, shadowform: "0", shadowformfill: "1" });
    assert.ok(fillward.equals((await image()).data), `${backend} binds the sun edge once with both material descriptions`);
  }
  assert.ok(serviceReport.webgpu.brighter > serviceReport.webgl.brighter * .6,
    `Service metal form light should cover the same duct across backends: ${JSON.stringify(serviceReport)}`);
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", ao: "off", aa: "off" };
    await open(page, "service-form.gltf", backend, backend, view);
    const untreated = await image();
    const satinFrame = async (scope, mode) => {
      await open(page, `satin-${scope}-${mode}.gltf`, backend, backend, view);
      return (await image()).data;
    };
    const satin = await satinFrame("world", "typed");
    assert.ok(untreated.data.equals(await satinFrame("world", "retired")), `${backend} ignores the retired satin extra`);
    assert.ok(untreated.data.equals(await satinFrame("world", "zero")), `${backend} explicit zero preserves the untreated material`);
    const ordinary = await satinFrame("ordinary", "typed");
    assert.ok(!ordinary.equals(await satinFrame("ordinary", "off")), `${backend} ordinary glTF executes explicit satin`);
    assert.ok(ordinary.equals(await satinFrame("ordinary", "packed")), `${backend} receives a packed satin amount through UV0`);
    let changed = 0;
    for (let i = 0; i < satin.length; i += 4) {
      if ([0, 1, 2].some(channel => Math.abs(satin[i + channel] - untreated.data[i + channel]) > 1)) changed++;
    }
    assert.ok(changed > 100, `${backend} should draw the authored satin response on the service duct (${changed} pixels)`);
  }
  for (const backend of ["webgl", "webgpu"]) for (const surface of ["metal", "dielectric"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", ao: "off", aa: "off" };
    await open(page, `specular-${surface}-off.gltf`, backend, backend, view);
    const neutral = (await image()).data;
    const deltas = [];
    for (const amount of ["partial", "full"]) {
      await open(page, `specular-${surface}-${amount}.gltf`, backend, backend, view);
      const banded = (await image()).data;
      let difference = 0;
      for (let i = 0; i < neutral.length; i += 4) {
        for (let channel = 0; channel < 3; channel++) difference += Math.abs(banded[i + channel] - neutral[i + channel]);
      }
      deltas.push(difference);
    }
    assert.ok(deltas[0] > 100 && deltas[1] > deltas[0], `${backend} ${surface} should show strength-dependent specular bands (${deltas})`);
  }
  const bandWarnings = new Set();
  const onBandWarning = event => {
    if (event.type() === "warning" && event.text().includes("specularBands")) bandWarnings.add(event.text());
  };
  page.on("console", onBandWarning);
  for (const backend of ["webgl", "webgpu"]) for (const scope of ["ordinary", "world"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", ao: "off", aa: "off" };
    const band = async mode => {
      await open(page, `specular-authored-${scope}-${mode}.gltf`, backend, backend, view);
      await page.evaluate(async () => window.__worldSpecView.settle?.());
      return (await image()).data;
    };
    const neutral = await band("off"), numeric = await band("numeric"), full = await band("default");
    let partialDelta = 0, fullDelta = 0;
    for (let i = 0; i < neutral.length; i += 4) for (let channel = 0; channel < 3; channel++) {
      partialDelta += Math.abs(neutral[i + channel] - numeric[i + channel]);
      fullDelta += Math.abs(neutral[i + channel] - full[i + channel]);
    }
    assert.ok(partialDelta > 100 && fullDelta > partialDelta, `${backend} ${scope} authored specular bands: ${partialDelta}, ${fullDelta}`);
    assert.ok(numeric.equals(await band("packed")), `${backend} ${scope} packed band strength must match its numeric value`);
    assert.ok(neutral.equals(await band("zero")), `${backend} ${scope} zero checked amount is neutral`);
    assert.ok(neutral.equals(await band("unsupported")), `${backend} ${scope} ignores an unsupported portable version`);
    if (scope === "world") {
      await open(page, "specular-dielectric-partial.gltf", backend, backend, view);
      assert.ok(numeric.equals((await image()).data), `${backend} checked bands preserve the dielectric response`);
      assert.ok(neutral.equals(await band("retired")), `${backend} ignores the retired specular bands extra`);
      bandWarnings.clear();
      assert.ok(neutral.equals(await band("missing")), `${backend} a missing packed value leaves the untreated material`);
      assert.ok(bandWarnings.has("MaterialSpec duct: specularBands texture 99 is unavailable."));
    }
    console.log(`${backend} ${scope} authored specular band response ${partialDelta}, ${fullDelta}.`);
  }
  page.off("console", onBandWarning);
  const grainReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
    await open(page, "concrete-grain.gltf", backend, backend, { ...view, grain: "off" });
    const neutral = await image();
    const status = await open(page, "concrete-grain.gltf", backend === "webgpu" ? "auto" : backend, backend, view);
    assert.equal(status.appearance, "standard");
    const textured = await image();
    let changed = 0, magnitude = 0;
    for (let pixel = 0; pixel < textured.data.length; pixel += 4) {
      const gain = [0, 1, 2].reduce((total, channel) => total + Math.abs(textured.data[pixel + channel] - neutral.data[pixel + channel]), 0) / 3;
      if (gain > 3) changed++;
      magnitude += gain;
    }
    grainReport[backend] = { changed, mean: magnitude / (textured.width * textured.height) };
    assert.ok(changed > 100, `${backend} should show the authored concrete grain (${JSON.stringify(grainReport[backend])})`);
  }
  const grainRatio = grainReport.webgpu.changed / grainReport.webgl.changed;
  assert.ok(grainRatio > .6 && grainRatio < 1.67, `Concrete grain should cover the same receiver: ${JSON.stringify(grainReport)}`);
  const radialReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const [x, y, z] = drainCenter;
    const view = { camera: [x + .35, -z - .15, y + .32].join(" "), target: [x, -z, y].join(" "), fov: "35" };
    await open(page, "radial-control.gltf", backend, backend, view);
    const neutral = await image();
    const status = await open(page, "radial.gltf", backend === "webgpu" ? "auto" : backend, backend, view);
    assert.equal(status.appearance, "standard");
    const grooved = await image();
    let brighter = 0, magnitude = 0;
    for (let pixel = 0; pixel < grooved.data.length; pixel += 4) {
      const gain = [0, 1, 2].reduce((total, channel) => total + grooved.data[pixel + channel] - neutral.data[pixel + channel], 0) / 3;
      if (gain > 3) brighter++;
      magnitude += gain;
    }
    radialReport[backend] = { brighter, mean: magnitude / (grooved.width * grooved.height) };
    assert.ok(brighter > 100, `${backend} should show the radial reflection (${JSON.stringify(radialReport[backend])})`);
  }
  const radialRatio = radialReport.webgpu.brighter / radialReport.webgl.brighter;
  assert.ok(radialRatio > .6 && radialRatio < 1.67, `Radial reflection should cover the same receiver: ${JSON.stringify(radialReport)}`);
  const virtualSkyReport = await checkVirtualSky(page, open, image, drainCenter);
  const wearReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "2.4 -2.6 2.4", target: ".75 -.25 1.9", fov: "37" };
    await open(page, "no-finish-wear.gltf", backend, backend, view);
    const plainFinish = await image();
    const status = await open(page, "finish-wear.gltf", backend === "webgpu" ? "auto" : backend, backend, view);
    assert.equal(status.appearance, "standard");
    const worn = await image();
    let changed = 0, magnitude = 0;
    for (let i = 0; i < worn.data.length; i += 4) {
      const delta = [0, 1, 2].map(c => Math.abs(worn.data[i + c] - plainFinish.data[i + c]));
      if (Math.max(...delta) > 3) changed++;
      magnitude += (delta[0] + delta[1] + delta[2]) / 3;
    }
    wearReport[backend] = { changed, mean: magnitude / (worn.width * worn.height) };
    assert.ok(changed > 150, `${backend} should show authored duct wear (${JSON.stringify(wearReport[backend])})`);
  }
  const wearRatio = wearReport.webgpu.changed / wearReport.webgl.changed;
  assert.ok(wearRatio > .6 && wearRatio < 1.67, `Wear should affect the same receiver: ${JSON.stringify(wearReport)}`);
  const metalWearReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const view = { camera: "2.4 -2.6 2.4", target: ".75 -.25 1.9", fov: "37", ao: "off", aa: "off" };
    await open(page, "service-form-edge.gltf", backend, backend, view);
    const thin = (await image()).data;
    const responses = [];
    for (const source of ["finish-rolled-wear.gltf", "finish-creased-wear.gltf"]) {
      await open(page, source, backend, backend, view);
      const wide = (await image()).data;
      let changed = 0;
      for (let i = 0; i < thin.length; i += 4) {
        if ([0, 1, 2].some(channel => Math.abs(thin[i + channel] - wide[i + channel]) > 3)) changed++;
      }
      assert.ok(changed > 100, `${backend} ${source} changed ${changed} pixels`);
      responses.push(changed);
    }
    metalWearReport[backend] = responses;
  }
  console.log(JSON.stringify({ metalWearReport }));
  const arrisReport = [];
  for (const scale of [1, .75]) {
    const profile = JSON.stringify({ version: 1, quality: "medium", overrides: { gpu: { renderScale: scale } } });
    const view = { camera: "2.4 -2.6 2.4", target: ".75 -.25 1.9", fov: "37", profile };
    const bands = new Map();
    for (const backend of ["webgl", "webgpu"]) {
      await open(page, "no-screen-arris.gltf", backend, backend, view);
      const plain = await image();
      const status = await open(page, "screen-arris.gltf", backend === "webgpu" ? "auto" : backend, backend, view);
      assert.equal(status.appearance, "standard");
      assertScale(await graphics(), scale);
      const polished = await image();
      const changed = new Set();
      for (let pixel = 0; pixel < polished.data.length; pixel += 4) {
        if ([0, 1, 2].some(channel => Math.abs(polished.data[pixel + channel] - plain.data[pixel + channel]) > 3)) changed.add(pixel);
      }
      assert.ok(changed.size > 50, `${backend} should show the authored arris at scale ${scale} (${changed.size} pixels)`);
      bands.set(backend, changed);
    }
    const webgl = bands.get("webgl"), webgpu = bands.get("webgpu");
    const shared = [...webgl].filter(pixel => webgpu.has(pixel)).length;
    const coverage = { scale, webgl: webgl.size, webgpu: webgpu.size, shared };
    assert.ok(shared > Math.min(webgl.size, webgpu.size) * .6, JSON.stringify(coverage));
    arrisReport.push(coverage);
  }
  // The unlit Test Scene surfaces isolate irradiance: three differently facing planes,
  // plus a point beyond the volume. The ramp along all three grid axes checks interpolation.
  const receivers = [
    { point: [0, -1.3, .85], axis: [1, 0, 0], lobe: 0 },
    { point: [.63, 0, 1.4], axis: [0, -1, 0], lobe: 3 },
    { point: [1.17, -1.65, 0], axis: [0, 0, 1], lobe: 4 },
    { point: [2.02, -1.65, 0], axis: [0, 0, 1], lobe: 4 },
  ];
  const probeCamera = { camera: "4 -4 3", target: "1 -1 1", fov: "42" };
  const readSceneColors = async (positions, canvas = page.locator("#viewport canvas")) => {
    const points = await page.evaluate(positions => {
      const { camera } = window.__worldSpecView;
      return positions.map(([x, y, z]) => camera.position.clone().set(x, z, -y).project(camera).toArray());
    }, positions);
    const { width, height, data } = PNG.sync.read(await canvas.screenshot());
    return points.map(([nx, ny]) => {
      const x = Math.floor((1 + nx) * .5 * width), y = Math.floor((1 - ny) * .5 * height);
      assert.ok(x > 2 && y > 2 && x < width - 2 && y < height - 2);
      const rgb = [0, 0, 0];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const offset = ((y + dy) * width + x + dx) * 4;
        rgb.forEach((_, channel) => { rgb[channel] += data[offset + channel] / 25; });
      }
      return rgb.map(Math.round);
    });
  };
  const readProbeColors = () => readSceneColors(receivers.map(receiver => receiver.point));
  const tintSamples = [
    [-.9, 5, .25], [-.4, 5, .25], [.4, 5, .25], [.9, 5, .25],
    [-.9, 5, .97], [-.4, 5, .97], [.4, 5, .97], [.9, 5, .97],
  ];
  const tintReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    const status = await open(page, "tinted-parts.gltf", backend === "webgpu" ? "auto" : backend, backend,
      { camera: "0 0 .5", target: "0 5 .5", fov: "30" });
    assert.equal(status.appearance, "standard");
    const [black, bracket, rust, nextBracket, untintedBody, untintedBracket, unmarkedBody, unmarkedBracket] = await readSceneColors(tintSamples);
    assert.ok(black.every(channel => channel < 30), `${backend} the black paint should leave only the dielectric glint (${black})`);
    assert.ok(bracket[2] > 80 && bracket[2] > bracket[0] + 45, `${backend} the bracket should keep its blue (${bracket})`);
    assert.deepEqual(nextBracket, bracket);
    assert.deepEqual(untintedBracket, bracket);
    assert.deepEqual(unmarkedBracket, bracket);
    assert.ok(rust[0] > rust[1] + 50 && Math.abs(rust[2] - black[2]) <= 3, `${backend} the second case should take orange (${rust})`);
    assert.ok(untintedBody.every(channel => channel > 100), `${backend} the untinted body should keep its paint (${untintedBody})`);
    assert.ok(unmarkedBody.every(channel => channel > 100), `${backend} the unmarked body should keep its paint (${unmarkedBody})`);
    tintReport[backend] = [black, bracket, rust, untintedBody, unmarkedBody];
  }
  assert.ok(tintReport.webgpu.every((color, i) => color.every((channel, c) => Math.abs(channel - tintReport.webgl[i][c]) <= 3)),
    JSON.stringify(tintReport));
  const probeReport = {}, probeEdges = { volume: {}, atlas: {} };
  for (const backend of ["webgl", "webgpu"]) {
    await open(page, "probe.gltf", backend, backend, { ...probeCamera, gi: "off" });
    const disabled = await readProbeColors();
    assert.deepEqual(disabled, receivers.map(() => [0, 0, 0]), `${backend} no-light probe control`);
    const status = await open(page, "probe.gltf", backend === "webgpu" ? "auto" : "webgl", backend, probeCamera);
    if (backend === "webgpu") assert.equal(status.appearance, "standard");
    const actual = probeReport[backend] = await readProbeColors();
    receivers.forEach(({ point, axis, lobe }, index) => {
      const p = point.map((value, axisIndex) => (value - originProbe[axisIndex]) / spacing + .48 * axis[axisIndex]);
      const grid = p.map((value, i) => Math.max(0, Math.min(value, dimensions[i] - 1)));
      const falloff = Math.max(0, Math.min(1, .5 + Math.min(...p, ...p.map((value, i) => dimensions[i] - 1 - value))));
      const encode = linear => Math.round(255 * (linear < .0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - .055));
      const expected = probeLevels[lobe].map(channel => encode(.5 / Math.PI * channel * probeLevel(grid) * falloff));
      assert.ok(actual[index].every((channel, i) => Math.abs(channel - expected[i]) <= 3),
        `${backend} probe at ${point} reads ${actual[index]}, expected ${expected}`);
    });
    await open(page, "probe-edge.gltf", backend === "webgpu" ? "auto" : "webgl", backend, probeCamera);
    const edge = (await readProbeColors())[2];
    assert.ok(edge[2] - actual[2][2] >= 20, `${backend} volume edge ${edge} should brighten blue at the receiver`);
    probeEdges.volume[backend] = edge;
    await open(page, "probe-atlas.gltf", backend, backend, probeCamera);
    const atlas = (await readProbeColors())[2];
    const unfiltered = (await image()).data;
    await open(page, "probe-atlas-pigment.gltf", backend, backend, probeCamera);
    const pigment = (await image()).data;
    let pigmentPixels = 0;
    for (let at = 0; at < pigment.length; at += 4)
      if (Math.abs(pigment[at] - unfiltered[at]) >= 3) pigmentPixels++;
    assert.ok(pigmentPixels >= 100, `${backend} paints charted transport (${pigmentPixels} pixels)`);
    await open(page, "probe-atlas-edge.gltf", backend, backend, probeCamera);
    const atlasEdge = (await readProbeColors())[2];
    assert.ok(atlasEdge[0] - atlas[0] >= 20, `${backend} atlas edge ${atlasEdge} should brighten red from ${atlas}`);
    probeEdges.atlas[backend] = atlasEdge.map((channel, i) => channel - atlas[i]);
  }
  for (const [source, readings] of Object.entries(probeEdges))
    assert.ok(readings.webgpu.every((channel, i) => Math.abs(channel - readings.webgl[i]) <= 3),
      `${source} probe edge differs between backends (${JSON.stringify(readings)})`);
  const probePaintReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    let smoothEmission;
    for (const gi of ["smooth", "painted"]) {
      const view = { ...probeCamera, gi, edgeboost: "off", ao: "off", aa: "off", profile: "/fixtures/portable-diffuse-profile.json" };
      const floor = async mode => {
        await open(page, `probe-floor-${mode}.gltf`, backend, backend, view);
        await page.evaluate(async () => window.__worldSpecView.settle?.());
        return (await image()).data;
      };
      const [off, emission, authored] = [await floor("off"), await floor("emission"), await floor("floor")];
      let brighter = 0, painted = 0;
      for (let at = 0; at < off.length; at += 4) {
        if (emission[at + 1] - off[at + 1] > 5) brighter++;
        if (smoothEmission && Math.abs(smoothEmission[at + 1] - emission[at + 1]) > 2) painted++;
      }
      assert.ok(brighter > 100, `${backend} ${gi} probes preserve visible emissive radiance`);
      if (gi === "smooth") smoothEmission = emission;
      else assert.ok(painted > 100, `${backend} painted probes change the underlying lighting`);
      assert.ok(authored.equals(emission), `${backend} ${gi} probe shading treats the authored floor as equivalent emission`);
    }
  }
  for (const { path, control } of probePaintScenarios) {
    const effects = {};
    for (const backend of ["webgl", "webgpu"]) {
      await open(page, path, backend, backend, { ...probeCamera, ...control });
      const baseline = await image();
      const status = await open(page, path, backend === "webgpu" ? "auto" : backend, backend, probeCamera);
      assert.equal(status.appearance, "standard");
      const painted = await image();
      let changed = 0;
      const delta = new Int16Array(3 * painted.width * painted.height);
      for (let pixel = 0; pixel < delta.length / 3; pixel++) {
        let change = 0;
        for (let channel = 0; channel < 3; channel++) {
          const gain = painted.data[4 * pixel + channel] - baseline.data[4 * pixel + channel];
          delta[3 * pixel + channel] = gain;
          change = Math.max(change, Math.abs(gain));
        }
        if (change >= 2) changed++;
      }
      assert.ok(changed >= 100, `${backend} ${path} should change its probe control, found ${changed} pixels`);
      effects[backend] = { changed, delta };
    }
    const { webgpu, webgl } = effects;
    let error = 0;
    for (let i = 0; i < webgpu.delta.length; i++) error += Math.abs(webgpu.delta[i] - webgl.delta[i]);
    const mean = error / webgpu.delta.length;
    assert.ok(mean < .6, `${path} probe effect differs by ${mean.toFixed(3)} RGB levels on average`);
    probePaintReport[path] = { webgpu: webgpu.changed, webgl: webgl.changed, mean };
  }
  console.log(JSON.stringify({ probePaintReport }));
  await page.addInitScript(() => {
    window.__strokeLayouts = [];
    window.__crownLayouts = [];
    if (typeof GPUDevice === "undefined") return;
    for (const name of ["createRenderPipeline", "createRenderPipelineAsync"]) {
      const create = GPUDevice.prototype[name];
      GPUDevice.prototype[name] = function (description) {
        const buffers = description.vertex.buffers ?? [];
        if (buffers.some(buffer => buffer.stepMode === "instance" && buffer.arrayStride === 52)) {
          window.__strokeLayouts.push({ limit: [this.limits.maxVertexBuffers, this.limits.maxVertexAttributes], buffers: [...buffers] });
        }
        const blend = description.fragment?.targets?.[0]?.blend;
        if (blend?.color.srcFactor === "one" && blend.color.dstFactor === "zero" && blend.alpha.dstFactor === "one-minus-src-alpha") {
          window.__crownLayouts.push({ samples: description.multisample?.count ?? 1,
            coverage: description.multisample?.alphaToCoverageEnabled === true, buffers: buffers.length });
        }
        return create.call(this, description);
      };
    }
  });
  const lawnReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    await open(page, "static-lawn.gltf", backend, backend, probeCamera);
    const plain = await image();
    const status = await open(page, "lawn.gltf", backend === "webgpu" ? "auto" : "webgl", backend, probeCamera);
    assert.equal(status.appearance, "standard");
    const painted = await image();
    let drawn = 0;
    for (let i = 0; i < painted.data.length; i += 4) {
      if ([0, 1, 2].some(channel => Math.abs(painted.data[i + channel] - plain.data[i + channel]) > 4)) drawn++;
    }
    assert.ok(drawn > 500, `${backend} should draw the lawn brush layers (${drawn} covered pixels)`);
    lawnReport[backend] = drawn;
  }
  assert.ok(Math.abs(lawnReport.webgpu - lawnReport.webgl) < lawnReport.webgl * .1, JSON.stringify(lawnReport));
  const strokeLayouts = await page.evaluate(() => window.__strokeLayouts);
  assert.ok(strokeLayouts.length >= 3, `Expected a real shader for each brush layer (${strokeLayouts.length})`);
  for (const { limit, buffers } of strokeLayouts) {
    assert.ok(buffers.length <= limit[0]);
    assert.ok(buffers.reduce((sum, buffer) => sum + buffer.attributes.length, 0) <= limit[1]);
    const stream = buffers.find(buffer => buffer.stepMode === "instance" && buffer.arrayStride === 52);
    assert.deepEqual(stream.attributes.map(({ offset, format }) => [offset, format]).sort((a, b) => a[0] - b[0]),
      [[0, "float32x3"], [12, "float32x3"], [24, "float32x3"], [36, "float32x4"]]);
  }
  console.log(JSON.stringify({ lawnReport, strokeLayouts }));
  const grassReport = {};
  for (const backend of ["webgl", "webgpu"]) {
    await open(page, "grass-role-control.gltf", backend, backend, probeCamera);
    const ordinary = (await readProbeColors())[2];
    const turfStatus = await open(page, "illustrated-turf.gltf", backend === "webgpu" ? "auto" : "webgl", backend, probeCamera);
    assert.equal(turfStatus.appearance, "standard");
    const turf = (await readProbeColors())[2], turfImage = await image();
    const shade = turf.map((level, channel) => level - ordinary[channel]);
    assert.ok(shade.some(level => Math.abs(level) > 8), `${backend} should shade the authored turf differently (${shade})`);
    const lawnStatus = await open(page, "illustrated-lawn.gltf", backend === "webgpu" ? "auto" : "webgl", backend, probeCamera);
    assert.equal(lawnStatus.appearance, "standard");
    const strokes = await image();
    let coverage = 0;
    for (let pixel = 0; pixel < strokes.data.length; pixel += 4) {
      if ([0, 1, 2].some(channel => Math.abs(strokes.data[pixel + channel] - turfImage.data[pixel + channel]) > 4)) coverage++;
    }
    assert.ok(coverage > 500, `${backend} should draw shaded lawn strokes (${coverage} pixels)`);
    grassReport[backend] = { turf, shade, coverage };
  }
  assert.ok(grassReport.webgpu.turf.every((level, i) => Math.abs(level - grassReport.webgl.turf[i]) <= 5), JSON.stringify(grassReport));
  assert.ok(Math.abs(grassReport.webgpu.coverage - grassReport.webgl.coverage) < .15 * grassReport.webgl.coverage, JSON.stringify(grassReport));
  console.log(JSON.stringify({ grassReport }));
  const crownReport = {};
  const crownViews = ["4 -1.28 1.55", ".65 -1.28 1.55"].map(camera => ({ camera, target: "1.45 -1.28 1.55", fov: "42" }));
  for (const backend of ["webgl", "webgpu"]) {
    await open(page, "crown-control.gltf", backend, backend, crownViews[1]);
    const [backControl, cutout] = await readSceneColors([crownSolidPoint, crownFringePoint]);
    const crownRenderer = backend === "webgpu" ? "auto" : "webgl";
    const crownStatus = await open(page, "crown.gltf", crownRenderer, backend, crownViews[0]);
    assert.equal(crownStatus.appearance, "standard");
    const [front] = await readSceneColors([crownSolidPoint]);
    await open(page, "crown.gltf", crownRenderer, backend, crownViews[1]);
    const [back, multisampleFringe] = await readSceneColors([crownSolidPoint, crownFringePoint]);
    assert.ok(back[1] - backControl[1] > 40, `${backend} the back of the crown should face its outward light (${back} versus ${backControl})`);
    assert.ok(Math.abs(front[1] - back[1]) <= 12, `${backend} both sides should read the same crown normal (${front} versus ${back})`);
    assert.ok(multisampleFringe[1] - cutout[1] > 10, `${backend} the soft fringe should retain partial coverage (${multisampleFringe} versus ${cutout})`);
    await page.evaluate(async () => {
      const { renderer: source, scene, camera } = window.__worldSpecView;
      const renderer = new source.constructor({ alpha: false, antialias: false });
      if (renderer.init) {
        await renderer.init();
        renderer.library = source.library;
      }
      renderer.outputColorSpace = source.outputColorSpace;
      renderer.toneMapping = source.toneMapping;
      renderer.toneMappingExposure = source.toneMappingExposure;
      const size = source.domElement.getBoundingClientRect();
      renderer.setSize(size.width, size.height);
      renderer.domElement.id = "crown-single-sample";
      Object.assign(renderer.domElement.style, { position: "absolute", inset: "0" });
      document.querySelector("#viewport").append(renderer.domElement);
      window.__disposeCrownSingleSample = async () => { renderer.domElement.remove(); await renderer.dispose(); };
      renderer.render(scene, camera);
      await renderer.backend?.device?.queue.onSubmittedWorkDone();
    });
    try {
      const [solid, singleSampleFringe] = await readSceneColors([crownSolidPoint, crownFringePoint], page.locator("#crown-single-sample"));
      assert.ok(solid.every((value, i) => Math.abs(value - back[i]) <= 3), `${backend} the crown color remains present without MSAA (${solid} versus ${back})`);
      assert.ok(singleSampleFringe.every((value, i) => Math.abs(value - cutout[i]) <= 3), `${backend} without MSAA the authored cutoff selects the fringe (${singleSampleFringe} versus ${cutout})`);
      crownReport[backend] = { front, back, backControl, multisampleFringe, singleSampleFringe };
    } finally { await page.evaluate(() => window.__disposeCrownSingleSample()); }
  }
  const crownLayouts = await page.evaluate(() => window.__crownLayouts);
  assert.ok(crownLayouts.some(layout => layout.samples === 4 && layout.coverage && layout.buffers === 4), JSON.stringify(crownLayouts));
  assert.ok(crownLayouts.some(layout => layout.samples === 1 && !layout.coverage && layout.buffers === 4), JSON.stringify(crownLayouts));
  const crownMaps = {};
  for (const asset of ["mapped-crown.gltf", "tangent-crown.gltf"]) {
    const samples = crownMaps[asset] = {};
    for (const backend of ["webgl", "webgpu"]) {
      samples[backend] = [];
      for (const view of crownViews) {
        await open(page, asset, backend === "webgpu" ? "auto" : "webgl", backend, view);
        const [solid] = await readSceneColors([crownSolidPoint]);
        samples[backend].push(solid);
      }
      assert.ok(samples[backend].some((solid, i) => Math.abs(solid[1] - crownReport[backend][i === 0 ? "front" : "back"][1]) > 3),
        `${backend} ${asset} must preserve normal texture detail`);
    }
    for (const [index, solid] of samples.webgpu.entries()) {
      assert.ok(solid.every((value, i) => Math.abs(value - samples.webgl[index][i]) <= 6),
        `${asset} should match both sides of its WebGL receiving normal (${JSON.stringify(samples)})`);
    }
  }
  console.log(JSON.stringify({ crownReport, crownLayouts, crownMaps }));
  const contourReport = await checkAuthoredContours(page, open, image);
  console.log(JSON.stringify({ contourReport }));
  await open(page, "plain.gltf", "auto", "webgpu", { profile: "/fixtures/graphics.json" });
  const pose = await page.evaluate(() => {
    const { renderer, controls, camera } = window.__worldSpecView;
    controls.target.set(.8, 1.4, -.75);
    camera.position.set(5.3, 4.1, 6.2); controls.update();
    const before = [...camera.position.toArray(), ...controls.target.toArray()];
    renderer.backend.device.destroy();
    return before;
  });
  await recovered();
  assert.equal(await page.locator("#viewport canvas").count(), 1, "A lost device's canvas must be removed");
  const fallback = await graphics();
  assertPose(fallback.pose, pose);
  assertScale(fallback, .75);
  await open(page, "plain.gltf", "webgpu", "webgpu");
  await page.evaluate(() => window.__worldSpecView.renderer.backend.device.destroy());
  await failed(page, await ready(page, "error"), /WebGPU device lost/);
  const buffers = counts.get("/fixtures/test-scene.bin");
  const unregisteredLook = { paint: "castShadow:watercolor" };
  assert.match((await open(page, "legacy-cast.gltf", "auto", "error", unregisteredLook)).text, /diagnostics\.effects\.paint\.castShadow/);
  assert.equal(counts.get("/fixtures/test-scene.bin"), buffers, "Invalid style should fail before loading buffers");
  await open(page, "legacy-cast.gltf", "webgpu", "webgpu");
  await assertImage();
  for (const renderer of ["webgpu", "auto"]) {
    if (renderer === "auto") await open(page, "legacy-cast.gltf", renderer, "webgpu");
    expectGpuValidation = true;
    await page.evaluate(async () => {
      // A read-mappable buffer may only combine MAP_READ with COPY_DST. Combining it
      // with STORAGE must go through the device's uncaptured-error handler.
      const device = window.__worldSpecView.renderer.backend.device;
      device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.STORAGE });
      device.queue.submit([]);
      await device.queue.onSubmittedWorkDone();
    });
    await failed(page, await ready(page, "error"), /WebGPU rendering failed[\s\S]*Map_?Read/i);
    expectGpuValidation = false;
  }
  if (fixtures.has("/fixtures/baked.glb")) {
    await open(page, "baked.glb", "webgpu", "webgpu");
    await page.evaluate(() => window.__worldSpecView.settle());
    await assertImage();
    await open(page, "baked.glb", "auto", "webgpu");
  }
  await open(page, "malformed.gltf", "auto", "error");
  assert.equal(counts.get("/fixtures/malformed.gltf"), 1, "Invalid assets should report their error without a renderer retry");
  assert.equal(await page.locator("#viewport canvas").count(), 0, "Failed open should release its canvas");
  await open(page, "malformed.gltf", "webgl", "error");
  assert.equal(await page.locator("#viewport canvas").count(), 0, "A WebGL parse failure should release its canvas");
  assert.deepEqual(errors, [], "Unexpected browser or GPU errors");
  console.log(JSON.stringify({ passed: true, adapter, bakedWashroom: fixtures.has("/fixtures/baked.glb"), probeReport, probeEdges,
    bloomReport, horizonReport, standaloneEdgeReport, standaloneBlurReport, standaloneCastReport, standaloneShadeReport, shopReport, skyReport, serviceReport, grainReport, radialReport, virtualSkyReport, wearReport, arrisReport }));
} finally { await browser?.close(); await new Promise(done => server.close(done)); }
