import { visitVisualNodes } from "./visual-graph.mjs";
export { visitVisualNodes } from "./visual-graph.mjs";
import { selectEntityLevels, surfaceFor } from "superspec/tools/publication/level-selection.mjs";
export { selectEntityLevels } from "superspec/tools/publication/level-selection.mjs";
import { entityDelivery } from "./graphics-delivery.mjs";
import { textureImage } from "./material-resources.mjs";

const srgb = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;

export async function prepareEntityVisuals(json, preset, record, read, sharp, batch,
  policyFor = entityDelivery(record, preset, json.extras?.superspec?.architecture), { minimumSourceLevel = 0 } = {}) {
  const levels = selectEntityLevels(json, policyFor, { minimumSourceLevel });
  const reducedMaterials = new Map(), sampled = new Map(), variants = new Map();
  const flatMaterials = new Set();
  function mean(info, pigment) {
    if (!info) return;
    const image = textureImage(json.textures[info.index]);
    const key = `${image}/${pigment}`;
    if (!sampled.has(key)) sampled.set(key, (async () => {
      const bytes = await read(json.images[image].bufferView);
      const data = await sharp(bytes).resize(8, 8, { fit: "fill" }).ensureAlpha().raw().toBuffer();
      const sum = [0, 0, 0, 0];
      for (let offset = 0; offset < data.length; offset++) {
        const channel = offset % 4, value = data[offset] / 255;
        sum[channel] += pigment && channel < 3 ? srgb(value) : value;
      }
      return sum.map(value => value / 64);
    })());
    return sampled.get(key);
  }
  function reduced(id, requested) {
    const key = `${id}/${requested}`;
    if (!reducedMaterials.has(key)) {
      const material = structuredClone(json.materials[id]);
      const next = json.materials.push(material) - 1;
      const pbr = material.pbrMetallicRoughness ??= {};
      // Preserve the alpha cutout that defines leaves and grass.
      const flat = requested === "flat" && material.alphaMode !== "MASK";
      const chain = material.extensions?.MSFT_lod;
      const alternatives = chain && Promise.all(chain.ids.map(other => reduced(other, requested)));
      reducedMaterials.set(key, (async () => {
        // The portable glTF finish is already baked to the receiver UVs. Omit
        // its optional runtime program without filtering any shader operands.
        if (material.extras) delete material.extras.materialSpec;
        if (requested === "baked-pbr") {
          if (chain) chain.ids = await alternatives;
          return next;
        }
        if (flat) {
          const [rgb, factors] = await Promise.all([mean(pbr.baseColorTexture, true), mean(pbr.metallicRoughnessTexture, false)]);
          if (rgb) pbr.baseColorFactor = (pbr.baseColorFactor ?? [1, 1, 1, 1]).map((value, index) => value * rgb[index]);
          if (pbr.baseColorFactor && material.alphaMode !== "BLEND") pbr.baseColorFactor[3] = 1;
          if (factors) {
            pbr.metallicFactor = (pbr.metallicFactor ?? 1) * factors[2];
            pbr.roughnessFactor = (pbr.roughnessFactor ?? 1) * factors[1];
          }
          delete pbr.baseColorTexture;
        } else {
          pbr.metallicFactor = 0;
          pbr.roughnessFactor = Math.max(.6, pbr.roughnessFactor ?? 1);
        }
        delete pbr.metallicRoughnessTexture;
        delete material.normalTexture;
        delete material.occlusionTexture;
        if (material.extras) {
          delete material.extras.materialSpecEdge;
          if (material.extras.worldSpecSurface) delete material.extras.worldSpecSurface.detailTexture;
        }
        if (chain) chain.ids = await alternatives;
        if (flat) flatMaterials.add(next);
        return next;
      })());
    }
    return reducedMaterials.get(key);
  }
  const materialJobs = [];
  visitVisualNodes(json, node => {
    if (node.mesh === undefined) return;
    const policy = policyFor(node.extras?.objectId);
    const surface = surfaceFor(node, policy);
    if (!surface || surface === "authored") return;
    const key = `${node.mesh}/${surface}`;
    if (!variants.has(key)) {
      const mesh = structuredClone(json.meshes[node.mesh]);
      variants.set(key, json.meshes.push(mesh) - 1);
      for (const part of mesh.primitives) if (part.material !== undefined)
        materialJobs.push(reduced(part.material, surface).then(id => { part.material = id; }));
    }
    node.mesh = variants.get(key);
  });
  await Promise.all(materialJobs);
  return { ...levels, ...await batch(json, policyFor, flatMaterials) };
}
