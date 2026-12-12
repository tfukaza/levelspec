// Stages a GLB's static geometry in the Rust baker (`superspec bake --stage`) and attaches the
// returned lighting. Authored scenes bake with `superspec bake scene.aml`.
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { Box3, Matrix3, Matrix4, Vector3 } from "three";
import { COMPACT_TRANSPORT_BYTES } from "../adapters/three/src/lighting/sceneRecords.generated.ts";
import { writeImmutable } from "./delivery/immutable-file.mjs";
import { faceAlbedo, faceTransmission } from "./lighting/albedo.mjs";
import { bakeStage, lightingOf, transform, zUp } from "./lighting/stage.mjs";
import { nativeKtx2Reader } from "./world-delivery/native-texture-codec.mjs";
import { findMaterialsCli, ktx2ReadCommand } from "./delivery/materials-cli.mjs";
import { entryBytes, readCityEntry } from "./world-delivery/city-data-textures.mjs";

const sharp = createRequire(new URL("./world-delivery/package.json", import.meta.url))("sharp");
const defaults = new URL("../crates/model/src/lighting.default.json", import.meta.url);
const format = { 5120: [1, "getInt8", 127], 5121: [1, "getUint8", 255], 5122: [2, "getInt16", 32767],
  5123: [2, "getUint16", 65535], 5125: [4, "getUint32", 4294967295], 5126: [4, "getFloat32", 1] };
const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const localUri = (folder, uri) => fileURLToPath(new URL(uri, pathToFileURL(folder + sep)));

function geometry(json, directory, inline) {
  const cache = new Map();
  const external = uri => uri.startsWith("data:") ? Buffer.from(uri.split(",", 2)[1], "base64") : readFile(localUri(directory, uri));
  async function buffer(index) {
    if (!cache.has(index)) {
      const spec = json.buffers[index];
      cache.set(index, spec.uri ? external(spec.uri) : Promise.resolve(inline));
    }
    return await cache.get(index);
  }
  async function view(index) {
    const spec = json.bufferViews[index], bytes = await buffer(spec.buffer);
    if (spec.extensions?.EXT_meshopt_compression || !bytes || (spec.byteOffset ?? 0) + spec.byteLength > bytes.length)
      throw Error(`Unsupported or incomplete buffer view ${index}.`);
    return bytes.subarray(spec.byteOffset ?? 0, (spec.byteOffset ?? 0) + spec.byteLength);
  }
  async function attribute(index) {
    const spec = json.accessors[index];
    if (spec.sparse || spec.bufferView === undefined || !size[spec.type]) throw Error(`Unsupported accessor ${index}.`);
    const bytes = await view(spec.bufferView), [component, getter, divisor] = format[spec.componentType];
    const width = size[spec.type], stride = json.bufferViews[spec.bufferView].byteStride ?? width * component;
    const start = spec.byteOffset ?? 0;
    if (start + (spec.count - 1) * stride + width * component > bytes.length) throw Error(`Truncated accessor ${index}.`);
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const raw = (row, channel) => data[getter](start + row * stride + channel * component, true);
    return { spec, width, component, stride, start, bytes, raw, value(row, channel = 0) {
      const value = raw(row, channel);
      return spec.normalized ? Math.max(-1, value / divisor) : value;
    } };
  }
  return { image: spec => spec.bufferView === undefined ? external(spec.uri) : view(spec.bufferView), attribute, view };
}

async function collect(json, source, stage) {
  const scene = json.scenes[json.scene ?? 0];
  const parts = [], images = new Map(), materials = [];
  const expandedBatches = new Map();
  const probeBounds = new Box3();
  if (scene.extras?.cityLod !== undefined) throw Error("Bake a current WorldSpec GLB with declared geometry LODs.");
  let complete = true;
  const animated = new Set(json.animations?.flatMap(animation => animation.channels.map(channel => channel.target.node)));
  async function textureInput(texture, channel) {
    const binding = texture && json.textures[texture.index];
    const slot = binding?.extensions?.KHR_texture_basisu?.source ?? binding?.source;
    const image = json.images?.[slot];
    const mime = image?.mimeType ?? (/\.png$/i.test(image?.uri ?? "") ? "image/png" : /\.jpe?g$/i.test(image?.uri ?? "") ? "image/jpeg" : "");
    const transform = texture?.extensions?.KHR_texture_transform;
    const uv = transform?.texCoord ?? texture?.texCoord ?? 0;
    if (image && (mime === "image/ktx2" || /\.ktx2$/i.test(image.uri ?? ""))) return { image: slot, uv, transform };
    if (!image || !["image/png", "image/jpeg"].includes(mime)) return;
    const key = `${channel}-${slot}`;
    if (!images.has(key)) {
      const file = resolve(stage, `${key}.${mime === "image/png" ? "png" : "jpg"}`);
      await writeFile(file, await source.image(image));
      images.set(key, file);
    }
    return { file: images.get(key), uv, transform };
  }
  for (const material of json.materials ?? []) {
    const pbr = material.pbrMetallicRoughness ?? {};
    materials.push({ factor: pbr.baseColorFactor ?? [1, 1, 1, 1], metalness: pbr.metallicFactor ?? 1,
      pigment: await textureInput(pbr.baseColorTexture, "pigment"), metal: await textureInput(pbr.metallicRoughnessTexture, "metal") });
  }
  async function visit(nodeId, parent, moving = false) {
    const node = json.nodes[nodeId];
    const world = parent.clone().multiply(node.matrix ? new Matrix4().fromArray(node.matrix) : transform(node.translation, node.rotation, node.scale));
    moving ||= node.extras?.dynamic === true || node.skin !== undefined || animated.has(nodeId) ||
      (scene.extras?.modernIndustrialCableDrag === 1 && /^high-voltage-plug-[123]$/.test(node.extras?.objectId ?? ""));
    if (node.extensions?.MSFT_lod) complete = false;
    if (node.mesh !== undefined) {
      const mesh = json.meshes[node.mesh];
      const instances = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
      const nativeBatch = node.extras?.batchId !== undefined;
      const instanced = !!instances || nativeBatch;
      const expanded = nativeBatch && !instances;
      if (instanced) complete = false;
      const dynamicInstances = new Set(node.extras?.superspecDynamicInstances ?? []);
      let placements;
      const placed = (matrix, tint) => ({ matrix, tint,
        transform: [0, 4, 8, 12].map(offset => zUp(matrix.elements.slice(offset, offset + 3))) });
      async function instancePlacements() {
        if (placements) return placements;
        const attributes = await Promise.all(["TRANSLATION", "ROTATION", "SCALE", "_TINT"].map(name =>
          instances[name] === undefined ? undefined : source.attribute(instances[name])));
        const count = json.accessors[Object.values(instances)[0]]?.count ?? 0;
        const values = (accessor, index) => accessor && Array.from({ length: accessor.width }, (_, axis) => accessor.value(index, axis));
        placements = Array.from({ length: count }, (_, i) => {
          const [t, r, s, tint] = attributes.map(accessor => values(accessor, i));
          return placed(transform(t, r, s).premultiply(world), tint);
        });
        return placements;
      }
      const instanceBounds = new Box3();
      for (let index = 0; index < mesh.primitives.length; index++) {
        const primitive = mesh.primitives[index], material = json.materials?.[primitive.material];
        if (material?.extras?.shadowOnly === true) {
          // The runtime casts this proxy without making it a lightmap receiver.
          complete = false;
          continue;
        }
        if (material?.alphaMode === "BLEND" || material?.extensions?.KHR_materials_transmission) continue;
        if (moving || node.extras?.foliage || node.extras?.superspecFoliage === true
          || (scene.extras?.modernIndustrialCableDrag === 1 && primitive.attributes._CABLE_STATION !== undefined)
          || primitive.targets?.length || (primitive.mode ?? 4) !== 4
          || material?.alphaMode === "MASK" || material?.extensions?.KHR_materials_unlit || primitive.extensions?.KHR_draco_mesh_compression) {
          complete = false;
          const position = json.accessors?.[primitive.attributes.POSITION];
          if (!material?.extensions?.KHR_materials_unlit && position?.min && position?.max) {
            const divisor = position.normalized ? format[position.componentType][2] : undefined;
            const vector = values => new Vector3(...(divisor === undefined ? values : values.map(value => Math.max(-1, value / divisor))));
            const bounds = new Box3(vector(position.min), vector(position.max));
            if (instances) instanceBounds.union(bounds);
            else probeBounds.union(bounds.applyMatrix4(world));
          }
          continue;
        }
        const key = expanded ? `${node.mesh}/${index}` : undefined;
        const expandedPlacement = expanded ? placed(world, node.extras.tint) : undefined;
        const previous = key && expandedBatches.get(key);
        if (previous) {
          const { transform, tint } = expandedPlacement;
          previous.instances.push({ transform, tint });
          continue;
        }
        const bindings = {};
        for (const [name, accessor] of Object.entries(primitive.attributes)) bindings[name] = await source.attribute(accessor);
        const { POSITION: position, NORMAL: normal, COLOR_0: color } = bindings;
        const spec = materials[primitive.material];
        const uv = bindings[`TEXCOORD_${spec?.pigment?.uv ?? 0}`], metal = bindings[`TEXCOORD_${spec?.metal?.uv ?? 0}`];
        const indices = primitive.indices === undefined ? undefined : await source.attribute(primitive.indices);
        const count = indices?.spec.count ?? position.spec.count;
        if (count < 3 || count % 3 !== 0) throw Error("Incomplete receiver triangles.");
        const corners = Uint32Array.from({ length: count }, (_, i) => indices ? indices.value(i) : i);
        if (corners.some(index => index >= position.spec.count)) throw Error("Receiver index is out of range.");
        const copies = instances ? (await instancePlacements()).filter((_, index) => !dynamicInstances.has(index))
          : expandedPlacement ? [expandedPlacement] : undefined;
        if (instances) {
          if (!copies.length || dynamicInstances.size) {
            const localBounds = new Box3();
            const point = new Vector3();
            for (let i = 0; i < position.spec.count; i++) localBounds.expandByPoint(point.set(position.value(i), position.value(i, 1), position.value(i, 2)));
            instanceBounds.union(localBounds);
          }
          if (!copies.length) continue;
        }
        const mirrored = !instanced && world.determinant() < 0;
        if (mirrored) for (let i = 0; i < count; i += 3) [corners[i + 1], corners[i + 2]] = [corners[i + 2], corners[i + 1]];
        const vertices = [], normals = [], colors = [], pigment = [], metalUv = [];
        const vec = new Vector3(), basis = new Matrix3().getNormalMatrix(world);
        for (let i = 0; i < position.spec.count; i++) {
          vec.set(position.value(i), position.value(i, 1), position.value(i, 2));
          vertices.push(...(instanced ? vec : vec.applyMatrix4(world)));
          if (normal) normals.push(...vec.set(normal.value(i), normal.value(i, 1), normal.value(i, 2)).applyMatrix3(basis).normalize());
          if (color) colors.push(color.value(i), color.value(i, 1), color.value(i, 2));
          if (uv) pigment.push(uv.value(i), uv.value(i, 1));
          if (metal) metalUv.push(metal.value(i), metal.value(i, 1));
        }
        const dedicatedLightmap = instanced ? undefined : mesh.extras?.superspecDedicatedLightmap;
        const region = dedicatedLightmap
          ? node.extras?.objectId ?? `node-${nodeId}`
          : primitive.extras?.superspecLightmapRegion ?? node.extras?.superspecLightmapRegion;
        const part = { nodeId, index, primitive, bindings, mirrored,
          receives: !instanced,
          instances: copies && copies.map(({ transform, tint }) => ({ transform, tint })),
          bakedLighting: mesh.extras?.superspecBakedLighting,
          dedicatedLightmap, region,
          input: { vertices, normals, colors, uv: pigment,
             metalUv, corners: [...corners], material: primitive.material ?? -1 } };
        if (key) expandedBatches.set(key, part);
        parts.push(part);
      }
      if (!instanceBounds.isEmpty()) {
        const bounds = new Box3();
        for (const { matrix } of await instancePlacements()) {
          probeBounds.union(bounds.copy(instanceBounds).applyMatrix4(matrix));
        }
      }
    }
    for (const child of node.children ?? []) await visit(child, world, moving);
  }
  for (const node of scene.nodes) await visit(node, new Matrix4());
  if (!parts.length && probeBounds.isEmpty()) throw Error("The GLB contains no supported baked-lighting receivers.");
  const bounds = probeBounds.isEmpty() ? undefined : [probeBounds.min.toArray(), probeBounds.max.toArray()];
  return { parts, complete, materials, probeBounds: bounds && [
    [bounds[0][0], -bounds[1][2], bounds[0][1]], [bounds[1][0], -bounds[0][2], bounds[1][1]],
  ] };
}

function companionBuffer(json, directory, output, label) {
  const buffers = [], views = json.bufferViews ??= [];
  let slot;
  let pos = 0;
  return {
    addView(data, target) {
      slot ??= json.buffers.push({}) - 1;
      const id = views.length;
      views.push({ buffer: slot, byteOffset: pos, byteLength: data.length, ...(target && { target }) });
      const pad = (4 - data.length % 4) % 4;
      buffers.push(data, Buffer.alloc(pad)); pos += data.length + pad;
      return id;
    },
    finish() {
      if (slot === undefined) return;
      const data = Buffer.concat(buffers);
      const name = `${basename(output, ".glb")}-${label}-${digest(data).slice(0, 24)}.bin`;
      json.buffers[slot] = { uri: encodeURIComponent(name), byteLength: data.length };
      return { file: resolve(directory, name), data };
    },
  };
}

function splitReceivers(json, parts, record, buffer) {
  const { addView } = buffer, accessors = json.accessors;
  const replacements = new Map(), shaded = new Map();
  function addIndices(indices, vertexCount) {
    const wide = vertexCount > 65535;
    const data = wide ? new Uint32Array(indices) : new Uint16Array(indices);
    return accessors.push({ bufferView: addView(Buffer.from(data.buffer), 34963), componentType: wide ? 5125 : 5123,
      type: "SCALAR", count: indices.length }) - 1;
  }
  function shade(material) {
    if (!shaded.has(material)) {
      const source = json.materials?.[material] ?? {};
      shaded.set(material, (json.materials ??= []).push({ ...source, extras: { ...source.extras, worldSpecLightmap: 1 } }) - 1);
    }
    return shaded.get(material);
  }
  function restoreWinding(indices, mirrored) {
    // The stage reversed mirrored triangles for world-space tracing. The render node still
    // has its original transform.
    if (mirrored) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    return indices;
  }
  function bakePrimitive(part, triangles, uv, page, sourceFaces) {
    const { primitive, bindings, input, mirrored } = part;
    const corners = triangles.flatMap(triangle => {
      const corner = 3 * triangle;
      return [corner, corner + 1, corner + 2];
    });
    if (page === null && !sourceFaces) {
      if (corners.length === input.corners.length) return primitive;
      const indices = restoreWinding(corners.map(corner => input.corners[corner]), mirrored);
      return { ...primitive, indices: addIndices(indices, bindings.POSITION.spec.count) };
    }
    const unique = new Map(), vertices = [], coords = [], indices = [];
    for (const corner of corners) {
      const face = sourceFaces?.[Math.floor(corner / 3)];
      const weights = face?.weights[corner % 3];
      const original = face ? face.triangle * 3 : 0;
      const exact = weights?.indexOf(1) ?? -1;
      const source = !face ? input.corners[corner] : exact >= 0 ? input.corners[original + exact]
        : { rows: input.corners.slice(original, original + 3), weights };
      const u = uv[corner * 2], v = uv[corner * 2 + 1];
      if (!Number.isFinite(u) || !Number.isFinite(v)) throw Error("Invalid lightmap UV.");
      const identity = typeof source === "number" ? source : `${original}/${weights.join(",")}`;
      const key = `${identity}/${u}/${v}`;
      if (!unique.has(key)) { unique.set(key, vertices.length); vertices.push(source); coords.push(u, v); }
      indices.push(unique.get(key));
    }
    const attributes = {};
    for (const [name, a] of Object.entries(bindings)) {
      const row = a.width * a.component, stride = Math.ceil(row / 4) * 4;
      const data = Buffer.alloc(stride * vertices.length);
      const samples = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const get = format[a.spec.componentType][1], set = get.replace("get", "set");
      const floating = a.spec.componentType === 5126;
      const min = Array(a.width).fill(Infinity), max = Array(a.width).fill(-Infinity);
      for (const [i, source] of vertices.entries()) {
        if (typeof source === "number") {
          const at = a.start + source * a.stride;
          a.bytes.copy(data, i * stride, at, at + row);
        } else {
          for (let axis = 0; axis < a.width; axis++) {
            const value = source.rows.reduce((sum, row, j) => sum + source.weights[j] * a.raw(row, axis), 0);
            samples[set](i * stride + axis * a.component, floating ? value : Math.round(value), true);
          }
        }
        if (a.spec.min || a.spec.max) for (let axis = 0; axis < a.width; axis++) {
          const value = samples[get](i * stride + axis * a.component, true);
          min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value);
        }
      }
      const view = addView(data, 34962);
      if (stride !== row) json.bufferViews[view].byteStride = stride;
      const spec = { ...a.spec, bufferView: view, byteOffset: 0, count: vertices.length };
      if (spec.min) spec.min = min;
      if (spec.max) spec.max = max;
      attributes[name] = accessors.push(spec) - 1;
    }
    const outputIndices = addIndices(restoreWinding(indices, mirrored), vertices.length);
    if (page === null) return { ...primitive, attributes, indices: outputIndices };
    const uvData = Buffer.from(new Float32Array(coords).buffer);
    attributes._SUPERSPEC_LIGHT_UV = accessors.push({ bufferView: addView(uvData, 34962), componentType: 5126,
      type: "VEC2", count: vertices.length }) - 1;
    const lightmapped = { ...primitive, material: shade(primitive.material), attributes,
      indices: outputIndices };
    lightmapped.extras = { ...primitive.extras, superspecLightmapPage: page };
    return lightmapped;
  }
  const pages = new Set(record.pages.map(({ id }) => id));
  if (pages.size !== record.pages.length)
    throw Error("Lightmap receivers or page IDs do not match the stage.");
  for (const { mesh, uv, pages: assignments, sourceFaces } of record.receivers) {
    const part = parts[mesh];
    const sourceCount = part?.input.corners.length / 3;
    if (sourceFaces !== undefined && (!Array.isArray(sourceFaces) || sourceFaces.some(face =>
      !Number.isInteger(face?.triangle) || face.triangle < 0 || face.triangle >= sourceCount ||
      !Array.isArray(face.weights) || face.weights.length !== 3 || face.weights.some(row =>
        !Array.isArray(row) || row.length !== 3 || row.some(value => !Number.isFinite(value) || value < 0 || value > 1)
        || Math.abs(row[0] + row[1] + row[2] - 1) > 1e-6)))) {
      throw Error(`Invalid lightmap source faces on staged receiver ${mesh}.`);
    }
    const count = sourceFaces?.length ?? sourceCount;
    if (!part || !Array.isArray(uv) || uv.length !== count * 6 || assignments?.length !== count)
      throw Error(`Lightmap UVs no longer match staged receiver ${mesh}.`);
    const triangles = new Map();
    for (let face = 0; face < count; face++) {
      const page = assignments[face];
      if (page !== null && !pages.has(page)) throw Error(`Unknown lightmap page on staged receiver ${mesh}.`);
      if (!triangles.has(page)) triangles.set(page, []);
      triangles.get(page).push(face);
    }
    const node = replacements.get(part.nodeId) ?? new Map();
    if (node.has(part.index)) throw Error(`Duplicate staged receiver ${mesh}.`);
    node.set(part.index, [...triangles].map(([page, faces]) => bakePrimitive(part, faces, uv, page, sourceFaces)));
    replacements.set(part.nodeId, node);
  }
  for (const [id, replacementsBySlot] of replacements) {
    const node = json.nodes[id], source = json.meshes[node.mesh];
    const primitives = source.primitives.flatMap((primitive, slot) => replacementsBySlot.get(slot) ?? [primitive]);
    node.mesh = json.meshes.push({ ...source, primitives }) - 1;
  }
}

function lightmapPlanes(buffer, { record, transport, shadow }) {
  const texels = record.width * record.height;
  const format = record.transportFormat;
  const stride = format === "luma-chroma" ? COMPACT_TRANSPORT_BYTES : 0;
  if (![record.width, record.height].every(size => Number.isInteger(size) && size >= 1 && size <= 4096)
    || stride === 0 || transport.length !== texels * stride || shadow.length !== texels)
    throw Error("Lightmap resource bytes do not match their declared dimensions.");
  return { version: 1, width: record.width, height: record.height, complete: record.complete,
    direction: record.direction, transportFormat: format, filterPadding: record.filterPadding,
    transport: buffer.addView(gzipSync(transport)),
    shadow: buffer.addView(gzipSync(shadow)), encoding: "gzip" };
}

async function attach(json, parts, baked, lighting, directory, output, complete) {
  const scene = json.scenes[json.scene ?? 0], extras = scene.extras ??= {};
  const companions = [], geometry = companionBuffer(json, directory, output, "lighting");
  const { lightmap, probes, probeRegions } = baked;
  if (lightmap) splitReceivers(json, parts, lightmap.record, geometry);
  extras.worldSpec = true;
  (json.extras ??= {}).superspec ??= {};
  json.extras.superspec.lighting = lighting;
  const previous = extras.superspec?.lighting;
  const namespace = extras.superspec ??= {};
  const resources = namespace.lighting = { version: 1, lightmapPages: [] };
  for (const { read } of lightmap?.pages ?? []) {
    const page = await read();
    const buffer = companionBuffer(json, directory, output, "lighting-page");
    const { id, bounds, liveCasters } = page.record;
    resources.lightmapPages.push({ id, bounds, ...lightmapPlanes(buffer, page),
      ...((liveCasters || !complete) && { liveCasters: true }) });
    const { file, data } = buffer.finish();
    await writeImmutable(file, data);
    companions.push(file);
  }
  const reflections = baked.reflections ?? previous?.reflections;
  if (reflections) resources.reflections = reflections;
  if (probes || probeRegions?.length) {
    const buffer = companionBuffer(json, directory, output, "lighting-probes");
    if (probes) resources.probes = { ...probes.record, bufferView: buffer.addView(probes.bytes) };
    if (probeRegions?.length) resources.probeRegions = probeRegions.map(({ record, bytes }) =>
      ({ ...record, volume: { ...record.volume, bufferView: buffer.addView(bytes) } }));
    const { file, data } = buffer.finish();
    await writeImmutable(file, data);
    companions.push(file);
  } else {
    const oldProbes = previous?.probes;
    if (oldProbes) resources.probes = oldProbes;
    if (previous?.probeRegions) resources.probeRegions = previous.probeRegions;
  }
  const shared = geometry.finish();
  if (shared) {
    await writeImmutable(shared.file, shared.data);
    companions.unshift(shared.file);
  }
  return companions;
}

const donorSize = 256;

/** The stage's meshes: each receiver in world Z-up meters with its resolved optical response. */
async function stageMeshes(parts, materials, json, readPackedImage) {
  const images = new Map();
  const load = binding => {
    if (!binding) return undefined;
    const key = binding.file ?? binding.image;
    if (!images.has(key)) images.set(key, (async () => {
      let source;
      if (binding.file) source = sharp(binding.file);
      else {
        const { rgba, width, height } = await readPackedImage(binding.image);
        source = sharp(rgba, { raw: { width, height, channels: 4 } });
      }
      return source.resize(donorSize, donorSize, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
    })());
    return images.get(key);
  };
  const live = new Map();
  async function transmissionArguments(material) {
    const operation = material.extras?.materialSpec?.live?.find(operation => operation.id === "diffuseTransmission"
      && operation.version === 2 && operation.stage === "direct-diffuse");
    if (!operation?.arguments?.strength) return;
    const names = ["strength", "color.x", "color.y", "color.z", "mask"];
    // The color vector's components are read as the lanes `color.x`, `color.y` and `color.z`.
    const lanes = Object.entries(operation.arguments).flatMap(([name, input]) => name === "color" && Array.isArray(input?.components)
      && input.components.length === 3 ? input.components.map((component, index) => [`color.${"xyz"[index]}`, component])
      : [[name, input]]);
    return Object.fromEntries(await Promise.all(lanes.map(async ([name, input]) => {
      const invalid = () => Error(`Material ${material.name ?? "(unnamed)"} has an invalid diffuseTransmission ${name}.`);
      if (!names.includes(name) || !input) throw invalid();
      if (Number.isFinite(input.value)) return [name, input];
      if (!Number.isInteger(input.texture) || !Number.isInteger(input.channel) || input.channel < 0 || input.channel > 3
        || !Number.isFinite(input.offset) || !Number.isFinite(input.scale)) throw invalid();
      const texture = json.textures?.[input.texture];
      const id = texture?.extensions?.KHR_texture_basisu?.source ?? texture?.source;
      if (id === undefined || !json.images?.[id]) throw invalid();
      return [name, { ...input, ...json.samplers?.[texture.sampler], image: await readPackedImage(id) }];
    })));
  }
  const fallback = { factor: [1,1,1,1], metalness: 1 };
  return Promise.all(parts.map(async ({ input, bakedLighting, dedicatedLightmap, region, bindings, receives, instances }, index) => {
    const material = materials[input.material] ?? fallback;
    const source = json.materials?.[input.material];
    if (source && !live.has(source)) live.set(source, transmissionArguments(source));
    const [pigment, metal, args] = await Promise.all([load(material.pigment), load(material.metal), live.get(source)]);
    const baseTexture = source?.pbrMetallicRoughness?.baseColorTexture;
    const transform = baseTexture?.extensions?.KHR_texture_transform;
    const opticalUv = bindings[`TEXCOORD_${transform?.texCoord ?? baseTexture?.texCoord ?? 0}`];
    if (args && !opticalUv && Object.values(args).some(input => input.image))
      throw Error(`Material ${source.name ?? input.material}: diffuseTransmission packed arguments require UV coordinates.`);
    const positions = [];
    for (let i = 0; i < input.vertices.length; i += 3) {
      const point = input.vertices.slice(i, i + 3);
      positions.push(instances ? point : zUp(point));
    }
    const albedo = [], transmission = [];
    for (let at = 0; at < input.corners.length; at += 3) {
      const corners = input.corners.slice(at, at + 3);
      const diffuse = faceAlbedo(corners, { factor: material.factor, metalness: material.metalness,
        color: { data: input.colors, width: 3 },
        uv: { data: input.uv, width: 2 }, pigment: pigment && { pixels: pigment, size: donorSize, transform: material.pigment.transform },
        metalUv: { data: input.metalUv, width: 2 }, metal: metal && { pixels: metal, size: donorSize, transform: material.metal.transform } });
      if (args) {
        const split = faceTransmission(corners, opticalUv, transform, diffuse, args);
        albedo.push(split.reflection);
        transmission.push(split.transmission);
      } else albedo.push(diffuse);
    }
    if (albedo.some(color => color.some(channel => !Number.isFinite(channel))))
      throw Error(`Invalid diffuse inputs on lighting receiver ${index} (material ${input.material}).`);
    const strength = source?.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
    const emissive = (source?.emissiveFactor ?? [0, 0, 0]).map(v => v * strength);
    return { positions, indices: input.corners, albedo, receives, instances,
      bakedLighting, dedicatedLightmap, lightmapRegion: region, doubleSided: source?.doubleSided === true,
      ...(transmission.length ? { transmission } : {}),
      ...(emissive.some(v => v > 0) ? { emission: albedo.map(() => emissive) } : {}) };
  }));
}

export async function bakeWorldLighting(input, output, { resolution = 1024, receivers = "hybrid" } = {}) {
  input = resolve(input); output = resolve(output);
  if (input.toLowerCase() === output.toLowerCase()) throw Error("Use a separate output GLB for the baked scene.");
  if (![128, 256, 512, 1024, 2048, 4096].includes(resolution)) throw Error("Invalid lighting bake resolution.");
  if (!["all", "hybrid"].includes(receivers)) throw Error("Lighting bake receivers must be all or hybrid.");
  const { json, tail, compactProvenance } = readCityEntry(await readFile(input));
  const inline = tail.length ? tail.subarray(8) : undefined;
  const scene = json.scenes[json.scene ?? 0];
  const lightingResources = scene.extras?.superspec?.lighting;
  if (lightingResources?.lightmapPages?.length)
    throw Error("Rebake from the original GLB.");
  const lighting = lightingOf(json) ?? JSON.parse(await readFile(defaults));
  const sun = lighting.lights.find(light => light.role === "sun" && light.kind === "directional");
  if (!sun) throw Error("Baked lighting requires a directional sun.");
  const directory = dirname(output), sourceDir = dirname(input);
  const stage = output + `.baking-${randomUUID()}`;
  await mkdir(directory, { recursive: true });
  await mkdir(stage);
  let decoder;
  try {
    const source = geometry(json, sourceDir, inline);
    const { parts, complete, materials, probeBounds } = await collect(json, source, stage);
    const packedImages = new Map();
    const readPackedImage = id => {
      if (!packedImages.has(id)) packedImages.set(id, (async () => {
        const image = json.images[id], bytes = await source.image(image);
        if (image.mimeType === "image/ktx2" || /\.ktx2$/i.test(image.uri ?? "")) {
          decoder ??= findMaterialsCli(undefined, [ktx2ReadCommand]).then(executable => {
            if (!executable) throw Error("KTX2 packed material arguments require superspec-materials with read-delivery-ktx2.");
            return nativeKtx2Reader(executable);
          });
          return (await decoder).decode(bytes);
        }
        const { data, info } = await sharp(bytes).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        return { rgba: data, width: info.width, height: info.height };
      })());
      return packedImages.get(id);
    };
    // Shop lights stay live in the viewer (shopLights.ts), so they are not baked here.
    const meshes = await stageMeshes(parts, materials, json, readPackedImage);
    for (const resource of [...json.buffers, ...(json.images ?? [])])
      if (resource.uri && !resource.uri.startsWith("data:")) resource.uri = relative(directory, localUri(sourceDir, resource.uri)).split(sep).map(encodeURIComponent).join("/");
    const report = await bakeStage({ lighting, meshes, probeBounds, lightmap: resolution, regionalProbes: true }, { receivers }, async baked => {
      const companions = await attach(json, parts, baked, lighting, directory, output, complete);
      const pages = baked.lightmap?.pages ?? [];
      return { output, companions, complete: complete && pages.every(({ record }) => record.complete),
        receivers: baked.lightmap?.record.receivers.length ?? 0, pages: pages.length,
        probeVersion: baked.probes?.record.version ?? baked.probeRegions?.[0]?.record.volume.version };
    });
    await writeFile(resolve(stage, "scene.glb"), entryBytes(json, tail, { compactProvenance }));
    await rename(resolve(stage, "scene.glb"), output);
    return report;
  } finally {
    try { if (decoder) await (await decoder.catch(() => undefined))?.close(); }
    finally { await rm(stage, { recursive: true, force: true }); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [input, output, ...args] = process.argv.slice(2), options = { receivers: "hybrid" };
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = [args[i], args[i + 1]];
    if (!value) throw Error(`Missing value for ${key}.`);
    if (key === "--resolution") options.resolution = Number(value);
    else if (key === "--receivers") options.receivers = value;
    else throw Error(`Invalid option ${key}.`);
  }
  if (!input || !output) throw Error("Usage: node tools/bake-world-lighting.mjs INPUT.glb OUTPUT.glb [--resolution 1024] [--receivers all|hybrid]");
  console.log(await bakeWorldLighting(input, output, options));
}
