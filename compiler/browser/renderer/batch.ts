import * as THREE from "three";
import { PLACEMENT_FLOATS, batchAttribute, type BatchRows, type SceneBatch, type ScenePacket } from "../model/packet.ts";
import { BATCH_INPUTS } from "../../generated/contracts/index.ts";
import { InstanceSet, batchAttributeName, batchShaderAttribute, glslAttribute, type InstanceId } from "#render-engine";

/**
 * Instanced batches in the viewer (`superspec_model::batches`): one geometry, one material and one `InstancedMesh` per
 * batch, so a batch is one draw call per pass whatever its instance count. The batch's mesh stays in its own space
 * (the space its material is baked in); each instance's placement is its instance matrix.
 *
 * Per-instance attributes: tints are three.js's instance colors (they multiply the base color of every look, baked or
 * per pixel, and are never part of a bake); `instance` values are the instanced attribute `msInstance`, which a
 * per-pixel program material passes to its fragment shader (shade.ts). Named attributes (`SceneBatch.attributes`) are
 * bound under `batchAttributeName`: per-vertex ones as attributes of the batch's geometry, per-instance ones as instanced
 * attributes, for materials that read them (no program does yet).
 */

/** The instanced vertex attribute that holds a batch's `instance` values (four floats per instance). */
export const INSTANCE_ATTRIBUTE = "msInstance";

/** A batch's mesh as a geometry, in the batch's own space. */
export function batchGeometry(packet: ScenePacket, batch: SceneBatch): THREE.BufferGeometry {
  const data = packet.batches!;
  const vertices = (array: Float32Array, size: number) => new THREE.BufferAttribute(array.slice(batch.vertexStart * size, (batch.vertexStart + batch.vertexCount) * size), size);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", vertices(data.positions, 3));
  geometry.setAttribute("normal", vertices(data.normals, 3));
  geometry.setAttribute("uv", vertices(data.uvs, 2));
  geometry.setAttribute("color", vertices(data.colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices.slice(batch.indexStart, batch.indexStart + batch.indexCount), 1));
  for (const attribute of batch.attributes ?? []) {
    if (attribute.domain === "vertex") geometry.setAttribute(batchAttributeName("vertex", attribute.name), new THREE.BufferAttribute(batchAttribute(data, batch, attribute).slice(), attribute.components));
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** What a batch's instances are drawn from: placements (`PLACEMENT_FLOATS` each) and the optional per-instance attributes. */
export interface BatchInstances { count: number; placements: Float32Array; values?: Float32Array; tints?: Float32Array;
  /** Named per-instance attributes (not carried by `stressInstances`). */
  named?: { name: string; components: number; values: Float32Array }[] }

/** A batch's own instances, as its packet holds them. */
export function batchInstances(packet: ScenePacket, batch: SceneBatch): BatchInstances {
  const data = packet.batches!, count = batch.instanceCount;
  const slice = (array: Float32Array, start: number, size: number) => array.slice(start * size, (start + count) * size);
  return {
    count, placements: slice(data.placements, batch.instanceStart, PLACEMENT_FLOATS),
    values: batch.valueStart === undefined ? undefined : slice(data.values, batch.valueStart, 4),
    tints: batch.tintStart === undefined ? undefined : slice(data.tints, batch.tintStart, 3),
    named: (batch.attributes ?? []).filter(attribute => attribute.domain === "instance")
      .map(attribute => ({ name: attribute.name, components: attribute.components, values: batchAttribute(data, batch, attribute).slice() })),
  };
}

/**
 * TEST ONLY (`?batchstress=N`): `count` instances made from a batch's own, for measuring how the viewer draws many.
 * Instance `i` has the rotation, scale and attributes of the batch's instance `i mod n` and stands on a regular lattice
 * that fills `volume` (the scene's bounds), so every instance is in view. `center` is the middle of the batch's mesh
 * in its own space: placements move the mesh, whose own positions need not be around its origin.
 */
export function stressInstances(source: BatchInstances, count: number, volume: THREE.Box3, center: THREE.Vector3): BatchInstances {
  const placements = new Float32Array(count * PLACEMENT_FLOATS);
  const values = source.values && new Float32Array(count * 4), tints = source.tints && new Float32Array(count * 3);
  const side = Math.ceil(Math.cbrt(count)), size = volume.getSize(new THREE.Vector3());
  const rotation = new THREE.Quaternion(), offset = new THREE.Vector3();
  for (let index = 0; index < count; index++) {
    const from = index % source.count, at = index * PLACEMENT_FLOATS;
    placements.set(source.placements.subarray(from * PLACEMENT_FLOATS, (from + 1) * PLACEMENT_FLOATS), at);
    const cell = [index % side, Math.floor(index / side) % side, Math.floor(index / (side * side))];
    // The mesh's middle lands on the lattice point: translation = point - R (S center).
    rotation.set(placements[at + 3], placements[at + 4], placements[at + 5], placements[at + 6]);
    offset.set(center.x * placements[at + 7], center.y * placements[at + 8], center.z * placements[at + 9]).applyQuaternion(rotation);
    placements[at] = volume.min.x + (cell[0] + 0.5) / side * size.x - offset.x;
    placements[at + 1] = volume.min.y + (cell[1] + 0.5) / side * size.y - offset.y;
    placements[at + 2] = volume.min.z + (cell[2] + 0.5) / side * size.z - offset.z;
    values?.set(source.values!.subarray(from * 4, from * 4 + 4), index * 4);
    tints?.set(source.tints!.subarray(from * 3, from * 3 + 3), index * 3);
  }
  return { count, placements, values, tints };
}

/**
 * The instanced mesh of a batch: `geometry` drawn once per placement. The mesh's bounding box and sphere cover every
 * instance (three.js derives them from the instance matrices), so frustum culling, shadow fitting and camera framing
 * see the whole batch.
 */
export function instancedBatch(geometry: THREE.BufferGeometry, material: THREE.Material, instances: BatchInstances, rows = false): THREE.InstancedMesh {
  // A batch that may take rows from later updates (`applyBatchRows`) gets room for more instances, so adding one does not
  // reallocate its instance streams; the spare rows are not drawn (`count`).
  const capacity = rows ? instances.count + Math.max(8, Math.ceil(instances.count / 4)) : instances.count;
  const roomy = (values: Float32Array, width: number) => {
    if (capacity === instances.count) return values;
    const array = new Float32Array(capacity * width);
    array.set(values.subarray(0, instances.count * width));
    return array;
  };
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.count = instances.count;
  const matrix = new THREE.Matrix4(), translation = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  const p = instances.placements;
  for (let index = 0; index < instances.count; index++) {
    const at = index * PLACEMENT_FLOATS;
    translation.set(p[at], p[at + 1], p[at + 2]);
    rotation.set(p[at + 3], p[at + 4], p[at + 5], p[at + 6]);
    scale.set(p[at + 7], p[at + 8], p[at + 9]);
    matrix.compose(translation, rotation, scale).toArray(mesh.instanceMatrix.array, index * 16);
  }
  mesh.instanceMatrix.needsUpdate = true;
  // Tints are linear RGB multipliers, as vertex colors are.
  if (instances.tints) mesh.instanceColor = new THREE.InstancedBufferAttribute(roomy(instances.tints, 3), 3);
  if (instances.values) geometry.setAttribute(INSTANCE_ATTRIBUTE, new THREE.InstancedBufferAttribute(roomy(instances.values, 4), 4));
  for (const attribute of instances.named ?? []) geometry.setAttribute(batchAttributeName("instance", attribute.name), new THREE.InstancedBufferAttribute(roomy(attribute.values, attribute.components), attribute.components));
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return mesh;
}

/** The named per-instance vector a batch without a material is lit by, when it has one (foliage's shade normal). */
export const SHADE_NORMAL = BATCH_INPUTS.instance.shadeNormal.name;

/**
 * Lights a batch's instances by their per-instance `shadeNormal` (a direction in the scene's space, the same for every
 * vertex of an instance) instead of the mesh's normals: what a leaf cluster's painted material will do, done here for
 * the standard material a batch without a material is shown with. Chains onto what is installed (the shadow style).
 */
export function lightByShadeNormal(material: THREE.Material): void {
  const shade = batchShaderAttribute(BATCH_INPUTS.instance.shadeNormal);
  const previous = material.onBeforeCompile, key = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${glslAttribute(shade)}`)
      // The mesh normal that the instance's placement takes to the shade normal, for everything that reads the normal.
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>\n  objectNormal = transpose(mat3(instanceMatrix)) * ${shade.symbol};`)
      .replace("#include <defaultnormal_vertex>", `#include <defaultnormal_vertex>\n  transformedNormal = normalize(normalMatrix * ${shade.symbol});`);
  };
  material.customProgramCacheKey = () => `${key.call(material)}|shadeNormal`;
}

/** Gives `target` the per-instance attributes of `source`: another geometry the same instances are drawn with. */
export function shareInstanceAttributes(source: THREE.BufferGeometry, target: THREE.BufferGeometry): void {
  for (const [name, attribute] of Object.entries(source.attributes)) {
    if ((attribute as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) target.setAttribute(name, attribute);
  }
}

/** One batch's rows as an update keeps them from its base (`ScenePacket.batchRows`). */
export type BatchRowChange = NonNullable<BatchRows["batches"][number]>;

/** Whether two records of one batch draw alike: everything but storage ranges, source, instance count and bounds. */
export function sameBatchDraw(a: SceneBatch, b: SceneBatch): boolean {
  const { source: _s, vertexStart: _v, indexStart: _i, instanceStart: _n, valueStart, tintStart, attributes, instanceCount: _c, bounds: _b, ...rest } = a;
  const { source: _s2, vertexStart: _v2, indexStart: _i2, instanceStart: _n2, valueStart: value2, tintStart: tint2, attributes: attributes2, instanceCount: _c2, bounds: _b2, ...other } = b;
  const layout = (list: SceneBatch["attributes"]) => JSON.stringify((list ?? []).map(({ name, domain, components }) => [name, domain, components]));
  return (valueStart === undefined) === (value2 === undefined) && (tintStart === undefined) === (tint2 === undefined)
    && layout(attributes) === layout(attributes2) && JSON.stringify(rest) === JSON.stringify(other);
}

/**
 * The batches of an update whose drawn meshes stay: the update was decoded against the displayed revision, and the batch
 * keeps its base's mesh, look and instance layout (`superspec_model::updates::rows`). Foliage looks are left to their own
 * reuse (plant-reuse.ts). A batch whose rows changed is kept only where its rows can be edited in place: not drawn
 * through a baked look's own geometry.
 */
export function keptBatches(packet: ScenePacket, displayed: number | undefined, previous: ReadonlyMap<string, THREE.Mesh>):
  Map<string, { mesh: THREE.InstancedMesh; rows: BatchRowChange; before: number }> {
  const kept = new Map<string, { mesh: THREE.InstancedMesh; rows: BatchRowChange; before: number }>();
  const reuse = packet.batchRows, batches = packet.manifest.batches ?? [];
  if (!reuse || displayed === undefined || reuse.base !== displayed || reuse.batches.length !== batches.length) return kept;
  batches.forEach((batch, index) => {
    const rows = reuse.batches[index], mesh = previous.get(batch.id) as THREE.InstancedMesh | undefined;
    const old = mesh?.userData.source as SceneBatch | undefined;
    if (!rows || !mesh?.isInstancedMesh || batch.foliage || !old || old.id !== batch.id || old.instanceCount === undefined || !sameBatchDraw(old, batch)) return;
    // The rows name the base's rows: a displayed batch with another count is not that base, so it is built again.
    if (rows.before !== old.instanceCount) return;
    const changed = rows.changed.length > 0 || batch.instanceCount !== old.instanceCount || rows.kept.length !== 1 || rows.kept[0][1] !== 0;
    const baked = mesh.userData.sourceGeometry && mesh.userData.sourceGeometry !== mesh.geometry;
    if (changed && (baked || mesh.userData.paintedMass || InstanceSet.refusal([mesh]))) return;
    kept.set(batch.id, { mesh, rows, before: old.instanceCount });
  });
  return kept;
}

/**
 * Applies a kept batch's row changes to its displayed mesh through Super Render's instance store: the rows the update
 * replaced are upserted under their ids, new rows are added, rows it dropped are removed, and the rows are then laid out
 * in the batch's new order, so instance indices stay the packet's (picking, placement owners and LOD pools read them).
 * The mesh must hold its base rows, in order: call this once LOD pools and drag previews have given its rows back.
 */
export function applyBatchRows(mesh: THREE.InstancedMesh, rows: BatchRowChange, packet: ScenePacket, batch: SceneBatch, before: number): boolean {
  if (rows.before !== before) throw Error(`Batch ${batch.id} rows name ${rows.before} base rows; the mesh holds ${before}.`);
  const unchanged = rows.changed.length === 0 && batch.instanceCount === before && rows.kept.length === 1 && rows.kept[0][1] === 0;
  if (unchanged) return false;
  const ids: InstanceId[] = (mesh.userData.instanceRows as InstanceId[] | undefined)?.length === before
    ? mesh.userData.instanceRows : Array.from({ length: before }, (_, row) => row);
  let next = Math.max(before, (mesh.userData.nextInstanceRow as number | undefined) ?? 0);
  mesh.count = before;
  const set = new InstanceSet([[mesh]], { ids, ordered: true });
  const order: InstanceId[] = new Array(batch.instanceCount), named = new Uint8Array(before);
  for (const [start, from, count] of rows.kept) for (let k = 0; k < count; k++) { order[start + k] = ids[from + k]; named[from + k] = 1; }
  const data = packet.batches!, matrix = new THREE.Matrix4(), translation = new THREE.Vector3(), rotation = new THREE.Quaternion(), scale = new THREE.Vector3();
  const instanceLanes = (batch.attributes ?? []).filter(attribute => attribute.domain === "instance");
  for (const [row, from] of rows.changed) {
    const id = from === null ? next++ : ids[from];
    if (from !== null) named[from] = 1;
    order[row] = id;
    const p = data.placements, at = (batch.instanceStart + row) * PLACEMENT_FLOATS;
    matrix.compose(translation.set(p[at], p[at + 1], p[at + 2]), rotation.set(p[at + 3], p[at + 4], p[at + 5], p[at + 6]), scale.set(p[at + 7], p[at + 8], p[at + 9]));
    const lanes: Record<string, ArrayLike<number>> = {};
    if (batch.valueStart !== undefined) lanes[INSTANCE_ATTRIBUTE] = data.values.subarray((batch.valueStart + row) * 4, (batch.valueStart + row + 1) * 4);
    for (const attribute of instanceLanes) lanes[batchAttributeName("instance", attribute.name)] = data.attributes.subarray(attribute.start + row * attribute.components, attribute.start + (row + 1) * attribute.components);
    const color = batch.tintStart === undefined ? undefined : data.tints.subarray((batch.tintStart + row) * 3, (batch.tintStart + row + 1) * 3);
    set.upsert(id, { matrix, lanes, ...(color ? { color } : {}) });
  }
  for (let row = 0; row < before; row++) if (!named[row]) set.remove(ids[row]);
  set.arrange(order);
  set.dispose();
  mesh.userData.instanceRows = order;
  mesh.userData.nextInstanceRow = next;
  // Culling and shadow fitting read bounds that cover every instance.
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return true;
}
