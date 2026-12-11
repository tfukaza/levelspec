import * as THREE from "three";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { compile } from "./host.mjs";
import { decodePacket, modelsOf, cityProject, carryTints, atlasLayouts } from "../../generated/headless/cpu.js";

// Publication holds the maps for one complete prototype until its atlas pages
// have been read back. Large Stoa buildings can exceed the interactive budget.
const BUILDING_BAKE_ALLOWANCE_MIB = 8192;

function geometryOf(packet, row) {
  const geometry = new THREE.BufferGeometry();
  for (const [name, values, size] of [["position", packet.positions, 3], ["normal", packet.normals, 3], ["uv", packet.uvs, 2], ["color", packet.colors, 3]])
    geometry.setAttribute(name, new THREE.BufferAttribute(values.subarray(row.vertexStart * size, (row.vertexStart + row.vertexCount) * size), size));
  geometry.setIndex(new THREE.BufferAttribute(packet.indices.subarray(row.indexStart, row.indexStart + row.indexCount), 1));
  return geometry;
}

function meshOf(packet, row, definition) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true });
  if (definition?.baseColorFactor) material.color.fromArray(definition.baseColorFactor);
  else material.color.set(definition?.color ?? "#b9c7d1");
  material.transparent = definition?.alphaMode === "BLEND";
  material.alphaTest = definition?.alphaMode === "MASK" ? definition.alphaCutoff ?? 0.5 : 0;
  const mesh = new THREE.Mesh(geometryOf(packet, row), material);
  mesh.name = row.id;
  return mesh;
}

function receiverKey(spec) {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([spec.features, spec.zones, spec.anchor, spec.objectToWorld, spec.boundsMin, spec.boundsMax]));
  return hash.digest("hex");
}

/** Prepare a WorldSpec prototype with its original receivers and source companions. */
export async function prepareBuildingProject(source) {
  const packet = decodePacket(await compile("aml-scene", { source, revision: 1 }));
  if (!packet.manifest.success) throw Error(JSON.stringify(packet.manifest.diagnostics));
  const { models, owners } = modelsOf(packet);
  if (models.length !== 1) throw Error("Expected one building prototype");
  const project = cityProject(models, packet, {});
  // Source image companions used by the shipped weathering recipes. Catalog images resolve in the native host.
  for (const name of ["concrete-plain.png", "concrete-fine-sand.png"])
    project.assets["textures/" + name] = await readFile(new URL("../../crates/engine/src/materialspec/assets/textures/" + name, import.meta.url));
  return { packet, project, owners };
}

function worldMesh(owners, id) {
  const slash = id.indexOf("/");
  const owner = slash >= 0 ? owners.get(id.slice(0, slash)) : undefined;
  return owner === undefined ? id : owner + id.slice(slash);
}

function assignedReceiver(project, mesh, id) {
  const assignment = project.materials.find(material => material.id === id)
    ?? project.materials.find(material => id.startsWith(material.id + "."));
  if (!assignment) throw Error("Unknown assignment " + id);
  mesh.userData.materialSpecId = assignment.id;
  mesh.userData.materialSpecDensity = project.texelDensities?.[assignment.id];
  return assignment;
}

function requireBakedOrUntextured(definition, name) {
  if ([definition?.texture, definition?.normalTexture, definition?.metallicRoughnessTexture,
    definition?.emissiveTexture, definition?.occlusionTexture, definition?.heightTexture].some(Boolean))
    throw Error("Textured receiver needs a native copy or material bake: " + name);
}

async function decodeAtlasImage(bytes, decodeImage) {
  const image = await decodeImage(bytes);
  const size = image.width * 4;
  const data = new Uint8Array(image.data.length);
  for (let row = 0; row < image.height; row++) {
    data.set(image.data.subarray(row * size, (row + 1) * size), (image.height - row - 1) * size);
  }
  return { ...image, data };
}

/** Read the native bake's own atlas maps into the publisher's lower-left pixel convention. */
export async function bakeBuildingCpu(source, nativeMeshes, decodeImage) {
  const start = performance.now();
  const { packet: original, project, owners } = await prepareBuildingProject(source);
  const originalRows = new Map(original.manifest.meshes.map(row => [row.id, row]));
  const keepReceiverMaps = [];
  for (const [local, owner] of owners) for (const name of nativeMeshes) {
    if (name.startsWith(owner + "/")) keepReceiverMaps.push(local + name.slice(owner.length));
  }
  const assembled = performance.now();
  const result = await compile("project-bake-pixels", { ...project, keepReceiverMaps, withOcclusion: true });
  const baked = performance.now();
  const packet = decodePacket(result.packet);
  const layouts = atlasLayouts(result.layouts);
  const materials = new Map(packet.manifest.materials.map(material => [material.id, material]));
  const images = new Map(packet.manifest.assets.map(asset => [asset.id, asset]));
  const decoded = new Map();
  async function texture(id) {
    if (!id) return null;
    if (!decoded.has(id)) {
      const asset = images.get(id);
      if (!asset) throw Error("Native bake is missing texture " + id);
      const source = packet.assets.subarray(asset.byteStart, asset.byteStart + asset.byteLength);
      decoded.set(id, { name: id, image: await decodeAtlasImage(source, decodeImage) });
    }
    return decoded.get(id);
  }
  const native = new Set(nativeMeshes), meshes = [], publishedLayouts = new Map();
  function close() {
    for (const mesh of meshes) { mesh.geometry.dispose(); mesh.material.dispose(); }
    decoded.clear();
  }
  try {
    for (const row of packet.manifest.meshes) {
      if (!row.visible) continue;
      const definition = materials.get(row.material);
      const mesh = meshOf(packet, row, definition);
      mesh.name = worldMesh(owners, row.id);
      meshes.push(mesh);
      if (native.has(mesh.name)) continue;
      const layout = layouts.get(row.id);
      if (!layout) {
        requireBakedOrUntextured(definition, mesh.name);
        continue;
      }
      assignedReceiver(project, mesh, layout.material);
      const { material, geometry } = mesh;
      material.map = await texture(definition.texture);
      material.normalMap = await texture(definition.normalTexture);
      material.roughnessMap = await texture(definition.metallicRoughnessTexture);
      material.emissiveMap = await texture(definition.emissiveTexture);
      material.emissiveIntensity = definition.emissiveStrength ?? 1;
      material.userData.liveDescriptors = definition.live ?? [];
      const live = new Map();
      for (const effect of material.userData.liveDescriptors) {
        if (effect.id !== "grazingFalloff" && effect.id !== "scaleSpecular") continue;
        for (const input of Object.values(effect.arguments)) {
          if (input.texture && !live.has(input.texture)) live.set(input.texture, await texture(input.texture));
        }
      }
      material.userData.nativeLiveTextures = live;
      if (geometry.index.count !== geometry.getAttribute("position").count
        || !geometry.index.array.every((value, index) => value === index)) {
        throw Error("The native atlas does not have one vertex per corner on " + mesh.name);
      }
      geometry.setIndex(null);
      const originalRow = originalRows.get(mesh.name);
      if (!originalRow) throw Error("Native bake has no original receiver " + mesh.name);
      const sourceGeometry = geometryOf(original, originalRow);
      geometry.deleteAttribute("color");
      material.vertexColors = carryTints(sourceGeometry, geometry);
      sourceGeometry.dispose();
      publishedLayouts.set(mesh.name, layout);
    }
  } catch (error) {
    close();
    throw error;
  }
  const timings = { sourceAssemblyMs: assembled - start, nativeRequestMs: baked - assembled,
    mapDecodeMs: performance.now() - baked, ...result.timings };
  return { meshes, layouts: publishedLayouts, timings, close };
}

/** Bake one unplaced WorldSpec building using its native ItemSpec project and original receiver geometry. */
export async function bakeBuilding(host, source, nativeMeshes, { physicalAtlas = false, openFields, decodeNormals } = {}) {
  const { SceneBaker, programMaterial, gpuBakeUnsupported, uniformOutput } = await import("../../generated/headless/core.js");
  const { packet, project, owners } = await prepareBuildingProject(source);
  const { metadata, layouts } = await compile("shade-layouts", { ...project, includeScenePacket: false,
    ...(physicalAtlas ? { shaderTarget: "glsl-atlas" } : {}) });
  if (!layouts) throw Error(metadata.layoutError || "Missing native building atlas layouts");
  const layout = atlasLayouts(layouts);
  const specs = metadata.shading;
  for (const item of Object.values(metadata.items ?? {}))
    for (const part of item.parts) if (part.anchor)
      for (const id of part.meshes) if (specs[id]) specs[id].anchor = part.anchor;
  const toWorld = id => worldMesh(owners, id);
  const definitions = new Map(packet.manifest.materials.map(m => [m.id, m]));
  const meshes = packet.manifest.meshes.filter(m => m.visible).map(m => meshOf(packet, m, definitions.get(m.material)));
  const byId = new Map(meshes.map(m => [m.name, m]));
  const targets = [], prepared = new Map();
  const keep = new Set(nativeMeshes);
  for (const [local, spec] of Object.entries(specs)) {
    const mesh = byId.get(toWorld(local));
    if (!mesh || keep.has(mesh.name)) continue;
    const assigned = assignedReceiver(project, mesh, spec.material);
    let binding = prepared.get(spec.material);
    if (!binding) {
      const original = metadata.materials[spec.material];
      const material = { ...original, mapping: project.mappings?.[assigned.id] ?? original.mapping };
      const plan = original.plan;
      if (physicalAtlas && original.planError) throw Error(spec.material + ": " + original.planError);
      const use = plan && (physicalAtlas || gpuBakeUnsupported(material, true) || plan.shader.cpuFields?.some(f => f.planes?.length))
        ? { ...material, ...plan } : material;
      binding = { use, uniforms: await host.uniforms(use, assigned.parameters, project.assets), layers: [], channels: material.channels };
      for (const layer of material.layers ?? []) {
        if (!layer.plan) throw Error(layer.entry + ": " + (layer.planError ?? "Missing layer plan"));
        const shading = { ...layer.plan, parameters: layer.metadata?.parameters ?? [], mapping: material.mapping };
        binding.layers.push({ id: layer.id, shading, reads: layer.reads ?? {}, uniforms: await host.uniforms(shading, layer.parameters ?? {}, project.assets) });
      }
      prepared.set(spec.material, binding);
    }
    const shader = programMaterial(binding.use, spec, project.gravity, binding.uniforms, "quad");
    const target = { mesh, material: spec.material, shader, shading: binding.use, uniforms: shader.userData.programUniforms,
      layout: layout.get(local), receiver: receiverKey(spec), extent: project.domain, fieldsId: local };
    if (!target.layout) throw Error("Missing chart for " + local);
    if (binding.layers.length) {
      target.stack = { channels: binding.channels ?? {}, layers: binding.layers.map((layer, i) => {
        const own = { ...spec, features: spec.layerFeatures?.[i] ?? [], zones: spec.layerZones?.[i] };
        const mat = programMaterial(layer.shading, own, project.gravity, layer.uniforms, "quad");
        return { ...layer, uniforms: mat.userData.programUniforms, receiver: receiverKey(own) };
      }) };
    }
    targets.push(target);
  }
  const shaded = new Set(targets.map(target => target.mesh.name));
  for (const row of packet.manifest.meshes) {
    if (!row.visible || keep.has(row.id) || shaded.has(row.id)) continue;
    requireBakedOrUntextured(definitions.get(row.material), row.id);
  }
  host.baker.setSceneAllowance(BUILDING_BAKE_ALLOWANCE_MIB);
  const lane = openFields?.(project, layout);
  const sourceFields = lane ? requests => lane.read(requests) : async requests => {
    const { projectFields } = await compile("project-fields", { ...project, fieldMeshes: requests, withOcclusion: requests.some(r => r.planes.some(p => p.length)) });
    return new Map(projectFields.map(f => [f.mesh, f]));
  };
  const batches = lane ? targets.map(target => [target]) : [targets];
  const bakes = [];
  const normalMaps = [];
  const normalTimings = { receivers: 0, requestMs: 0, decodeMs: 0 };
  const close = () => {
    try { for (const bake of bakes) bake.dispose(); }
    finally { for (const map of normalMaps) map.dispose(); }
  };
  try {
    if (decodeNormals && !lane) throw Error("Exact atlas relief needs the prepared native project.");
    for (const batch of batches) {
      const target = batch[0];
      if (decodeNormals && target) {
        const base = target.shading.shader;
        // Varying height samples beyond chart edges. A layer that writes height can also vary
        // its blend weight across the receiver, even when its own height is constant.
        const needsRelief = base.outputs.includes("height") && !uniformOutput(base, "height")
          || target.stack?.layers.some(layer => layer.shading.shader.outputs.includes("height"));
        if (needsRelief) {
          const start = performance.now();
          const bytes = await lane.normal(target.fieldsId);
          const received = performance.now();
          const { width, height, data } = await decodeAtlasImage(bytes, decodeNormals);
          if (width !== target.layout.width || height !== target.layout.height)
            throw Error("Native normal map does not match the atlas for " + target.fieldsId);
          target.normalMap = new THREE.DataTexture(data, width, height);
          target.normalMap.name = target.fieldsId + " exact normal";
          normalMaps.push(target.normalMap);
          normalTimings.receivers++;
          normalTimings.requestMs += received - start;
          normalTimings.decodeMs += performance.now() - received;
        }
      }
      let status;
      const baking = new SceneBaker({ baker: () => host.baker, style() {}, compile: async () => {}, displayed: () => true, draw() {}, report(value) { status = value; } });
      bakes.push(baking);
      const run = baking.prepare(batch, sourceFields, true);
      await run.ready;
      run.commit(false);
      if (status && Object.keys(status.unsupported).length) throw Error("Unbaked receivers: " + JSON.stringify(status.unsupported));
      if (lane) run.releaseFields();
    }
    await lane?.close();
  } catch (error) {
    try { close(); }
    finally { await lane?.close(true); }
    throw error;
  }
  // The atlas each baked mesh's maps and display triangles follow, for a publisher that re-lays its charts.
  return { meshes, layouts: new Map(targets.map(target => [target.mesh.name, target.layout])),
    timings: decodeNormals ? { normalMaps: normalTimings } : undefined, close };
}
