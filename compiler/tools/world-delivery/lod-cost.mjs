import { readFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import sharp from "sharp";
import { availableLod } from "../../adapters/three/src/lodSelection.ts";
import { materialResources, textureImage } from "../delivery/material-resources.mjs";
import { imageBytes, readCityEntry } from "./city-data-textures.mjs";

function addTextureImages(material, textures, images) {
  function visit(record) {
    for (const [key, value] of Object.entries(record)) {
      if (key === "extras" || !value || typeof value !== "object") continue;
      if (key.endsWith("Texture") && Number.isInteger(value.index)) images.add(textureImage(textures[value.index]));
      else visit(value);
    }
  }
  visit(material);
  const spec = materialResources(material);
  for (const arg of spec.textures) images.add(textureImage(textures[arg.texture]));
  return spec.views;
}

// Count each selected placement, including fixed geometry outside a LOD tree.
// A primitive in an instanced mesh submits once and executes its triangles per instance.
export async function measureAsset(file, {sceneIndex, leaves = false, materialLevel} = {}) {
  const bytes = await readFile(file);
  const {json, tail} = extname(file).toLowerCase() === ".gltf"
    ? {json:JSON.parse(bytes), tail:Buffer.alloc(0)} : readCityEntry(bytes);
  if (json.asset?.version !== "2.0") throw Error("Expected glTF 2.0.");
  const scene = json.scenes[sceneIndex ?? json.scene ?? 0];
  if (!scene) throw Error("Scene index is outside the file.");
  const nodes = json.nodes ?? [], materials = json.materials ?? [];
  const assemblies = json.extras?.worldSpecAssemblyLods?.groups ?? [];
  const membership = new Map();
  for (const group of assemblies) for (const id of group.coveredNodes) {
    if (membership.has(id)) throw Error("Overlapping assembly sources in " + file);
    membership.set(id, group);
  }
  const embeddedSizes = new Map();
  async function sizeOf(imageIndex) {
    if (embeddedSizes.has(imageIndex)) return embeddedSizes.get(imageIndex);
    const image = json.images?.[imageIndex];
    if (!image) throw Error("Selected texture has no resolvable image.");
    const data = await imageBytes(json, tail, dirname(file), image);
    let width, height;
    if (data.subarray(0, 12).equals(Buffer.from("ab4b5458203230bb0d0a1a0a", "hex"))) {
      width = data.readUInt32LE(20); height = data.readUInt32LE(24);
    } else {
      ({width, height} = await sharp(data).metadata());
    }
    const result = {texels:width * height, bytes:data.length};
    embeddedSizes.set(imageIndex, result);
    return result;
  }
  let maxLevel = 0;
  for (const record of [...nodes, ...materials]) {
    maxLevel = Math.max(maxLevel, record.extensions?.MSFT_lod?.ids.length ?? 0,
      record.extras?.worldSpecGeometrySourceLevels?.at(-1) ?? 0);
  }
  for (const g of assemblies) maxLevel = Math.max(maxLevel, g.levels.length);
  const rows = [];
  for (let level = 0; level <= Math.min(8, maxLevel); level++) {
    const selectedGroups = new Set(), bindings = new Set(), stack = new Set();
    let primitives = 0, triangles = 0, shadowOnlyPrimitives = 0;
    function visit(id) {
      if (stack.has(id)) throw Error("Cyclic node or assembly graph in " + file);
      stack.add(id);
      const group = membership.get(id);
      if (!leaves && level && group?.levels.length) {
        if (!selectedGroups.has(group)) {
          selectedGroups.add(group);
          for (const root of group.levels[Math.min(level, group.levels.length) - 1].nodes) visit(root);
        }
      } else {
        const ids = [id, ...(nodes[id].extensions?.MSFT_lod?.ids ?? [])];
        const node = nodes[ids[availableLod(level, ids.length, nodes[id].extras?.worldSpecGeometrySourceLevels)]];
        if (node.mesh !== undefined) {
          const instanceAttributes = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
          const instances = instanceAttributes ? json.accessors[Object.values(instanceAttributes)[0]].count : 1;
          for (const p of json.meshes[node.mesh].primitives) {
            const chain = [p.material, ...(materials[p.material]?.extensions?.MSFT_lod?.ids ?? [])];
            const binding = chain[Math.min(materialLevel ?? level, chain.length - 1)];
            if (materials[binding]?.extras?.materialSpec?.shadowOnly) { shadowOnlyPrimitives++; continue; }
            bindings.add(binding);
            primitives++;
            const count = json.accessors[p.indices ?? p.attributes.POSITION].count;
            const mode = p.mode ?? 4;
            const perInstance = mode === 4 ? Math.floor(count / 3) : (mode === 5 || mode === 6) ? Math.max(0, count - 2) : 0;
            triangles += instances * perInstance;
          }
        }
        for (const child of node.children ?? []) visit(child);
      }
      stack.delete(id);
    }
    for (const root of scene.nodes ?? []) visit(root);
    const images = new Set(), shaderViews = new Set();
    for (const binding of bindings) if (binding !== undefined) {
      for (const view of addTextureImages(materials[binding], json.textures ?? [], images)) shaderViews.add(view.bufferView);
    }
    let texels = 0, imageBytesTotal = 0;
    for (const image of images) {
      const cost = await sizeOf(image);
      texels += cost.texels; imageBytesTotal += cost.bytes;
    }
    rows.push({level, materialLevel:materialLevel ?? level, activeAssemblies:selectedGroups.size, primitives,
      triangles, materialBindings:bindings.size, images:images.size, topMipTexels:texels, encodedImageBytes:imageBytesTotal,
      shaderImageViewBytes:[...shaderViews].reduce((n, id) => n + json.bufferViews[id].byteLength, 0), shadowOnlyPrimitives});
  }
  return {file, scene:sceneIndex ?? json.scene ?? 0, fileBytes:bytes.length, leaves, rows,
    deferredGeometry:!!scene.extras?.worldSpecGeometryPages,
    note:"Static selected geometry before frustum culling, streaming and render passes. Image totals count selected image records."};
}
