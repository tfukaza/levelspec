import { writeImmutable } from "../delivery/immutable-file.mjs";
// Bake from the packed visual geometry so instance placements, atlas UVs and vertex tints
// match gameplay. The large triangles supply the diffuse reflectors at probe resolution.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Matrix4, Vector3 } from "three";
import sharp from "sharp";
import { entryBytes } from "./city-data-textures.mjs";
import { GeometryReader } from "./geometry-reader.mjs";
import { imageBytes, readCityEntry } from "./city-data-textures.mjs";
import { nativeKtx2Reader } from "./native-texture-codec.mjs";
import { findMaterialsCli, ktx2ReadCommand, materialsCliCandidates } from "../delivery/materials-cli.mjs";
import { faceAlbedo, linear } from "../lighting/albedo.mjs";
import { bakeStage, lightingOf, superspecCli, transform, zUp } from "../lighting/stage.mjs";

async function placements(json, reader, node, base) {
  const attrs = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
  if (!attrs) return [base];
  const rows = {};
  for (const [id, accessor] of Object.entries(attrs)) rows[id] = await reader.read(accessor);
  const count = json.accessors[Object.values(attrs)[0]].count;
  return Array.from({ length: count }, (_, i) =>
    base
      .clone()
      .multiply(
        transform(
          rows.TRANSLATION?.subarray(3 * i, 3 * i + 3),
          rows.ROTATION?.subarray(4 * i, 4 * i + 4),
          rows.SCALE?.subarray(3 * i, 3 * i + 3),
        ),
      ),
  );
}

const donorSize = 128;

/**
 * The map's opaque triangles of at least `minimumReflectorArea` square meters, every placement
 * of each, as one stage mesh in world Z-up meters with its diffuse albedo.
 */
export async function reflectors(json, directory, minimumReflectorArea, { textureCli, geometryCli } = {}) {
  let ktx2;
  try {
    return await collectReflectors(json, directory, minimumReflectorArea, async bytes => {
      if (!ktx2) {
        const candidates = textureCli === undefined ? materialsCliCandidates(geometryCli) : textureCli === "js" ? [] : [textureCli];
        const executable = await findMaterialsCli(undefined, [ktx2ReadCommand], candidates);
        if (!executable) throw Error("KTX2 reflector sampling requires superspec-materials with read-delivery-ktx2. Set SUPERSPEC_MATERIALS to its path.");
        ktx2 = nativeKtx2Reader(executable);
      }
      return ktx2.decode(bytes);
    });
  } finally { await ktx2?.close(); }
}

async function collectReflectors(json, directory, minimumReflectorArea, decodeKtx2) {
  const reader = new GeometryReader(json, directory),
    images = new Map(),
    stage = { positions: [], indices: [], albedo: [] };
  async function imageFor(texture) {
    if (!texture) return;
    const source = json.textures[texture.index];
    const id = source.extensions?.KHR_texture_basisu?.source ?? source.source;
    if (!images.has(id)) {
      const image = json.images[id];
      const bytes = await imageBytes(json, Buffer.alloc(0), directory, image);
      let input;
      if (image.mimeType === "image/ktx2") {
        const { rgba, width, height } = await decodeKtx2(bytes);
        input = sharp(rgba, { raw: { width, height, channels: 4 } });
      } else input = sharp(bytes);
      images.set(
        id,
        await input
          .resize(donorSize, donorSize, { fit: "fill" })
          .removeAlpha()
          .toColourspace("srgb")
          .raw()
          .toBuffer(),
      );
    }
    return images.get(id);
  }
  const byMesh = new Map();
  async function visit(id, parent) {
    const node = json.nodes[id];
    const local = node.matrix ? new Matrix4().fromArray(node.matrix) : transform(node.translation, node.rotation, node.scale);
    const world = parent.clone().multiply(local);
    if (node.mesh !== undefined) {
      if (!byMesh.has(node.mesh)) byMesh.set(node.mesh, []);
      byMesh.get(node.mesh).push(...await placements(json, reader, node, world));
    }
    for (const child of node.children ?? []) await visit(child, world);
  }
  for (const root of json.scenes[json.scene ?? 0].nodes) await visit(root, new Matrix4());
  for (const [mesh, transforms] of byMesh) {
    const largest = Math.max(...transforms.map((m) => m.getMaxScaleOnAxis()));
    for (const prim of json.meshes[mesh].primitives) {
      if ((prim.mode ?? 4) !== 4) continue;
      const mat = json.materials[prim.material];
      if ((mat.alphaMode ?? "OPAQUE") !== "OPAQUE") continue;
      // The grime bands subdivide these structural walls into small triangles.
      const minimumArea = mat.extras?.worldSpecProceduralWall ? 1e-6 : minimumReflectorArea;
      const pos = await reader.read(prim.attributes.POSITION);
      const indices = prim.indices === undefined ? null : await reader.read(prim.indices, Uint32Array);
      const pbr = mat.pbrMetallicRoughness ?? {};
      const tex = pbr.baseColorTexture, metallic = pbr.metallicRoughnessTexture;
      const uvIndex = binding => prim.attributes[
        "TEXCOORD_" + (binding.extensions?.KHR_texture_transform?.texCoord ?? binding.texCoord ?? 0)];
      const colorUvIndex = tex && uvIndex(tex);
      const metalUvIndex = metallic && uvIndex(metallic);
      const uv = tex && await reader.read(colorUvIndex);
      const metalUv = metallic && (metalUvIndex === colorUvIndex ? uv : await reader.read(metalUvIndex));
      const col = prim.attributes.COLOR_0 === undefined ? null : await reader.read(prim.attributes.COLOR_0);
      const material = { factor: pbr.baseColorFactor ?? [1, 1, 1, 1], metalness: pbr.metallicFactor ?? 1,
        color: col && { data: col, width: col.length / (pos.length / 3) }, uv: uv && { data: uv, width: 2 },
        metalUv: metalUv && { data: metalUv, width: 2 } };
      const a = new Vector3(),
        b = new Vector3(),
        c = new Vector3(),
        ab = new Vector3(),
        ac = new Vector3();
      for (let i = 0; i < (indices?.length ?? pos.length / 3); i += 3) {
        const corners = [indices?.[i] ?? i, indices?.[i + 1] ?? i + 1, indices?.[i + 2] ?? i + 2];
        a.fromArray(pos, 3 * corners[0]);
        b.fromArray(pos, 3 * corners[1]);
        c.fromArray(pos, 3 * corners[2]);
        const area = ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() * 0.5;
        if (area * largest * largest < minimumArea) continue;
        if (uv && !material.pigment)
          material.pigment = { pixels: await imageFor(tex), size: donorSize, transform: tex.extensions?.KHR_texture_transform };
        if (metalUv && !material.metal)
          material.metal = { pixels: await imageFor(metallic), size: donorSize, transform: metallic.extensions?.KHR_texture_transform };
        const albedo = faceAlbedo(corners, material);
        for (const matrix of transforms) {
          const start = stage.positions.length;
          for (const point of [a, b, c]) stage.positions.push(zUp(point.clone().applyMatrix4(matrix).toArray()));
          stage.indices.push(start, start + 1, start + 2);
          stage.albedo.push(albedo);
        }
      }
    }
  }
  return stage;
}

export function fixtureLights(lights = [], scale = 1) {
  return lights.filter(light => light.kind === "arcade-batten" || light.kind === "planter-ceiling").map((light, index) => {
    const aim = zUp(light.target.map((v, i) => v - light.position[i]));
    const length = Math.hypot(...aim);
    const rgb = [16, 8, 0].map(shift => linear(((light.color >>> shift) & 255) / 255));
    const peak = Math.max(...rgb, 1e-6);
    return { id: `fixture-${index}`, role: "local", kind: "spot", position: zUp(light.position),
      aim: aim.map(v => v / length), color: rgb.map(v => v / peak), intensity: peak * light.candela * scale,
      range: light.range, innerAngle: light.angle * (1 - light.penumbra), outerAngle: light.angle };
  });
}

export async function attachBounce(destination, entry, lighting, {
  origin = [-48, -48, -4], dimensions = [65, 65, 17], spacing = 1.5, minimumReflectorArea = 0.45,
  spotBounceScale = 1, strength, textureCli, geometryCli,
} = {}) {
  const { json, compactProvenance } = readCityEntry(entry);
  const scene = json.scenes[json.scene ?? 0];
  const extras = scene.extras ??= {};
  if (lighting) ((json.extras ??= {}).superspec ??= {}).lighting = lighting;
  const profile = lightingOf(json);
  if (!profile?.lights?.some((l) => l.role === "sun" && l.kind === "directional")) throw Error("Probe baking requires a directional sun.");
  const mesh = await reflectors(json, dirname(destination), minimumReflectorArea, { textureCli, geometryCli });
  const baked = await bakeStage({
    lighting: { ...profile, lights: [...profile.lights.filter(light => light.role === "sun"), ...fixtureLights(extras.shopLightPositions, spotBounceScale)] },
    meshes: [mesh],
    probes: { origin, dimensions, spacing },
  });
  const bytes = baked.probes.bytes;
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  const uri = basename(destination, ".glb") + "-data/bounce-" + digest + ".bin";
  await writeImmutable(resolve(dirname(destination), uri), bytes);
  const resources = (extras.superspec ??= {}).lighting ??= { version: 1 };
  const previousView = json.bufferViews[resources.probes?.bufferView];
  const previousBuffer = json.buffers[previousView?.buffer];
  // Reduced deliveries pack probe bytes with other geometry. Only replace a dedicated
  // bounce sidecar in place. Mixed buffers retain their bindings and offsets.
  const dedicated = previousBuffer?.uri?.match(/(?:^|\/)bounce-[a-f0-9]+\.bin$/)
    && !previousView.byteOffset && previousView.byteLength === previousBuffer.byteLength;
  const buffer = dedicated ? previousView.buffer : json.buffers.length;
  const bufferView = dedicated ? resources.probes.bufferView : json.bufferViews.length;
  json.buffers[buffer] = { uri, byteLength: bytes.length };
  json.bufferViews[bufferView] = { buffer, byteLength: bytes.length };
  const gain = strength ?? resources.probes?.strength;
  // The record is the baked light; how it is drawn (strokes, filtering) is the style's `indirect`.
  resources.probes = { ...baked.probes.record, bufferView, ...(gain !== undefined ? { strength: gain } : {}) };
  delete resources.probeRegions;
  console.log("WorldSpec bounce:", mesh.albedo.length, "reflectors,", bytes.length, "bytes,", uri);
  return entryBytes(json, Buffer.alloc(0), { compactProvenance });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw Error("Usage: node bounced-light.mjs MAP.glb");
  const destination = resolve(process.argv[2]);
  const source = await readFile(destination);
  const entry = await attachBounce(destination, source, undefined, { geometryCli: superspecCli() });
  const staging = destination + "." + randomUUID() + ".tmp";
  try {
    await writeFile(staging, entry, { flag: "wx" });
    if (!(await readFile(destination)).equals(source)) throw Error("The map changed during the bake. Re-run against the new export.");
    await rename(staging, destination);
  } finally {
    await rm(staging, { force: true });
  }
}
