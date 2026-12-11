import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { flattenStaticInstances } from "./packet-static-instances.ts";
import type { GeometryLodGroup } from "../model/geometry-lods.ts";
import type { SceneMaterial, SceneMesh } from "../model/packet.ts";

type Source = {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  version: number;
  attributes: THREE.BufferAttribute[];
  versions: number[];
  indexCount: number;
  placements?: { mesh: THREE.InstancedMesh; count: number; matrices: THREE.InstancedBufferAttribute;
    tint: THREE.InstancedBufferAttribute | null; matrixVersion: number; tintVersion?: number };
};
type Batch = { mesh: THREE.Mesh; sources: Source[]; checkedRevision?: number; materialRevisionDelta?: number; compatible?: boolean; indices?: VisibleIndices };

/** Keep vertices resident and upload only the selected source triangle indices when their LOD changes. */
class VisibleIndices {
  private readonly visibility: Uint8Array;
  private complete?: Uint16Array | Uint32Array;

  constructor(private readonly geometry: THREE.BufferGeometry, private readonly sources: Source[]) {
    this.visibility = new Uint8Array(sources.length).fill(1);
    // Three uploads dynamic attributes even at a stable version. Only LOD changes dirty these indices.
  }

  update(): number {
    let change = false;
    for (let i = 0; i < this.sources.length; i++) {
      const visible = this.sources[i].mesh.visible ? 1 : 0;
      if (this.visibility[i] !== visible) { this.visibility[i] = visible; change = true; }
    }
    if (!change) return 0;
    const index = this.geometry.index!;
    const output = index.array as Uint16Array | Uint32Array;
    this.complete ??= output.slice();
    let read = 0, write = 0;
    for (let i = 0; i < this.sources.length; i++) {
      const count = this.sources[i].indexCount;
      if (this.visibility[i]) {
        output.set(this.complete.subarray(read, read + count), write);
        write += count;
      }
      read += count;
    }
    this.geometry.setDrawRange(0, write);
    index.clearUpdateRanges();
    index.addUpdateRange(0, write);
    index.needsUpdate = true;
    return write * output.BYTES_PER_ELEMENT;
  }
}
const channels = ["position", "normal", "uv", "color"];

function identity(mesh: THREE.Mesh) {
  return mesh.matrixAutoUpdate && mesh.matrixWorldAutoUpdate && mesh.position.lengthSq() === 0
    && mesh.quaternion.w === 1 && mesh.quaternion.x === 0 && mesh.quaternion.y === 0 && mesh.quaternion.z === 0
    && mesh.scale.x === 1 && mesh.scale.y === 1 && mesh.scale.z === 1;
}

// Receiver programs and per-object lighting own their uniforms and UV layouts.
function plain(definition: SceneMaterial) {
  return (!definition.alphaMode || definition.alphaMode === "OPAQUE") && (definition.opacity ?? 1) === 1
    && !definition.alphaCutoff && !definition.program && !definition.lods?.length && !definition.live?.length
    && !definition.texture && !definition.heightTexture && !definition.normalTexture && !definition.metallicRoughnessTexture
    && !definition.emissiveTexture && !definition.occlusionTexture && !definition.shadowOnly && !definition.waxFlipbook
    && !definition.foliageLighting && !definition.foliageAngleFade && !definition.foliagePaintCoverage && !definition.foliageClusterNormals;
}

export function eligibleGeometry(mesh: THREE.Mesh) {
  // InstancedMesh inherits the "Mesh" type string. Its placements live in instanceMatrix.
  return mesh.constructor === THREE.Mesh && rigidLayout(mesh);
}

function rigidLayout(mesh: THREE.Mesh) {
  const g = mesh.geometry;
  return !(g instanceof THREE.InstancedBufferGeometry) && !mesh.occlusionTest && !mesh.children.length && identity(mesh) && mesh.frustumCulled
    && !mesh.morphTargetInfluences && !Object.keys(g.morphAttributes).length
    && !g.groups.length && g.drawRange.start === 0 && g.drawRange.count >= (g.index?.count ?? Infinity)
    && g.index && g.boundingBox && mesh.onBeforeRender === THREE.Object3D.prototype.onBeforeRender
    && mesh.onAfterRender === THREE.Object3D.prototype.onAfterRender
    && channels.every(name => g.getAttribute(name) instanceof THREE.BufferAttribute)
    && Object.keys(g.attributes).length === channels.length;
}

// Uniform edits such as material.color.set() do not increment Three's material.version.
// These plain packet materials have no independently bound textures or live shader inputs.
export function sameFinish(a: THREE.MeshStandardMaterial, b: THREE.MeshStandardMaterial, packedTint = false): boolean {
  return a === b || ((packedTint || a.color.equals(b.color) && a.opacity === b.opacity) && a.emissive.equals(b.emissive)
    && a.roughness === b.roughness && a.metalness === b.metalness && a.emissiveIntensity === b.emissiveIntensity
    && a.transparent === b.transparent && a.alphaTest === b.alphaTest
    && a.side === b.side && a.visible === b.visible && a.vertexColors === b.vertexColors && a.wireframe === b.wireframe
    && a.flatShading === b.flatShading && a.toneMapped === b.toneMapped && a.fog === b.fog
    && a.depthTest === b.depthTest && a.depthWrite === b.depthWrite && a.colorWrite === b.colorWrite
    && a.map === b.map && a.normalMap === b.normalMap && a.emissiveMap === b.emissiveMap
    && a.roughnessMap === b.roughnessMap && a.metalnessMap === b.metalnessMap && a.envMap === b.envMap);
}

function unchanged(entry: Source, proxy: THREE.Mesh, materialRevisionDelta: number) {
  const mesh = entry.mesh;
  const p = entry.placements;
  if (p && (p.mesh.count !== p.count || p.mesh.instanceMatrix !== p.matrices || p.matrices.version !== p.matrixVersion
      || p.mesh.instanceColor !== p.tint || p.tint?.version !== p.tintVersion)) return false;
  if (mesh.geometry !== entry.geometry || mesh.material !== entry.material || entry.material.version - entry.version !== materialRevisionDelta
    || mesh.layers.mask !== proxy.layers.mask || mesh.receiveShadow !== proxy.receiveShadow || mesh.castShadow !== proxy.castShadow
    || mesh.renderOrder !== proxy.renderOrder || mesh.parent !== proxy.parent || mesh.children.length || !mesh.frustumCulled
    || mesh.userData.worldSpecOutline !== proxy.userData.worldSpecOutline
    || mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || mesh.onAfterRender !== THREE.Object3D.prototype.onAfterRender
    || !identity(mesh) || !sameFinish(entry.material, proxy.material as THREE.MeshStandardMaterial)
    || entry.geometry.groups.length || entry.geometry.drawRange.start !== 0
    || entry.geometry.drawRange.count < entry.attributes[0].count) return false;
  if (entry.geometry.index !== entry.attributes[0] || entry.attributes[0].version !== entry.versions[0]) return false;
  for (let i = 0; i < channels.length; i++) {
    const a = entry.attributes[i + 1];
    if (entry.geometry.getAttribute(channels[i]) !== a || a.version !== entry.versions[i + 1]) return false;
  }
  return true;
}

/** A camera-color representation of rigid packet triangles in their parent's coordinate frame.
 * The synchronous pass restores canonical children before picking, LOD, shadows or edits.
 */
export class PacketStaticBatches {
  private sourceRevision = 0;
  private preparedSources = -1;
  private preparedVisibility?: number;
  private hierarchyChanged = false;
  private readonly invalidateHierarchy = () => { this.hierarchyChanged = true; };
  private readonly batches: Batch[] = [];
  private readonly ordinary: THREE.Object3D[] = [];
  private readonly children: THREE.Object3D[] = [];
  readonly stats = { eligible: 0, groups: 0, active: 0, replaced: 0, eligibleInstanceBatches: 0, selectedInstanceBatches: 0, indexBytesUpdated: 0 };

  constructor(private readonly models: THREE.Group, definitions: readonly SceneMaterial[],
    lods: readonly GeometryLodGroup[], gpuMaterials: ReadonlyMap<THREE.Mesh, THREE.Material>, cellMeters = 8, compactLevels = false, maxSources = 256, includeInstances = false) {
    if (!Number.isFinite(cellMeters) || cellMeters <= 0 || !Number.isSafeInteger(maxSources) || maxSources < 2) {
      throw Error("Packet batch cell size must be positive and source capacity must be an integer of at least two.");
    }
    const plainIds = new Set(definitions.filter(plain).map(material => material.id));
    const level = new Map<string, number>();
    let partition = 0;
    if (!compactLevels) for (const group of lods) for (const rendition of group.levels) {
      ++partition;
      for (const id of rendition.meshes ?? []) level.set(id, partition);
    }
    const groups = new Map<string, Source[]>();
    const expanded = new Map<THREE.Mesh, THREE.BufferGeometry>();
    for (const child of models.children) {
      const mesh = child as THREE.Mesh;
      const source = mesh.userData.source as SceneMesh | undefined;
      if (!mesh.isMesh || !source?.visible || !source.material || !plainIds.has(source.material)
        || gpuMaterials.has(mesh) || mesh.userData.decal || mesh.userData.foliage || mesh.userData.liveOperations?.length
        || !(mesh.material instanceof THREE.MeshStandardMaterial) || mesh.material.type !== "MeshStandardMaterial"
        || mesh.material.transparent || !mesh.material.depthWrite || !mesh.material.depthTest || !rigidLayout(mesh)) {
        this.ordinary.push(child);
        continue;
      }
      let placements: Source["placements"];
      let packingGeometry = mesh.geometry;
      if (mesh.constructor !== THREE.Mesh) {
        const placed = mesh as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
        const flat = includeInstances && placed.constructor === THREE.InstancedMesh && !placed.morphTexture
          && !mesh.customDepthMaterial && !mesh.customDistanceMaterial && placed.count > 0 && placed.count <= 4
          && placed.count * placed.geometry.getAttribute("position").count <= 16384
          && (!placed.instanceColor || placed.instanceColor.itemSize === 3 && !placed.instanceColor.normalized)
          && flattenStaticInstances(placed);
        if (!flat) { this.ordinary.push(child); continue; }
        flat.computeBoundingBox();
        expanded.set(mesh, flat);
        packingGeometry = flat;
        placements = { mesh: placed, count: placed.count, matrices: placed.instanceMatrix, tint: placed.instanceColor,
          matrixVersion: placed.instanceMatrix.version, tintVersion: placed.instanceColor?.version };
      }
      const { min, max } = packingGeometry.boundingBox!;
      const cell = [min.x + max.x, min.y + max.y, min.z + max.z].map(sum => Math.floor(sum / (2 * cellMeters)));
      const key = JSON.stringify([cell, source.material, level.get(source.id), mesh.renderOrder, mesh.layers.mask,
        mesh.castShadow, mesh.receiveShadow, mesh.userData.worldSpecOutline]);
      const attributes = [mesh.geometry.index!, ...channels.map(name => mesh.geometry.getAttribute(name))] as THREE.BufferAttribute[];
      const entry = { mesh, geometry: mesh.geometry, material: mesh.material, version: mesh.material.version,
        attributes, versions: attributes.map(attribute => attribute.version), indexCount: packingGeometry.index!.count, placements };
      const group = groups.get(key);
      if (group) group.push(entry);
      else groups.set(key, [entry]);
    }
    for (const group of groups.values()) for (let start = 0; start < group.length; start += maxSources) {
      const sources = group.slice(start, start + maxSources), first = sources[0].mesh;
      const geometry = sources.length >= 2 ? mergeGeometries(sources.map(source => expanded.get(source.mesh) ?? source.geometry)) : null;
      if (!geometry) { for (const entry of sources) this.ordinary.push(entry.mesh); continue; }
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, first.material);
      mesh.name = "packet-static/" + first.name;
      mesh.layers.mask = first.layers.mask;
      mesh.receiveShadow = first.receiveShadow; mesh.castShadow = first.castShadow;
      mesh.renderOrder = first.renderOrder; mesh.userData.worldSpecOutline = first.userData.worldSpecOutline;
      mesh.parent = models;
      this.batches.push({ mesh, sources, indices: compactLevels ? new VisibleIndices(geometry, sources) : undefined });
      this.stats.eligible += sources.length;
      this.stats.eligibleInstanceBatches += sources.filter(source => source.placements).length;
    }
    for (const geometry of expanded.values()) geometry.dispose();
    this.stats.groups = this.batches.length;
    models.addEventListener("childadded", this.invalidateHierarchy);
    models.addEventListener("childremoved", this.invalidateHierarchy);
  }

  get hierarchyFallback(): boolean { return this.hierarchyChanged; }

  /** The owning scene calls this after edits to compiled source meshes or finishes. */
  invalidateSources(): void { this.sourceRevision++; }

  draw(render: () => void, cacheSources = false, visibilityRevision?: number): void {
    this.stats.indexBytesUpdated = 0;
    if (!this.batches.length || this.hierarchyChanged) {
      this.stats.active = this.stats.replaced = this.stats.selectedInstanceBatches = 0;
      render();
      return;
    }
    if (!cacheSources || visibilityRevision === undefined || this.preparedSources !== this.sourceRevision
      || this.preparedVisibility !== visibilityRevision) {
      this.refreshChildren(cacheSources);
      this.preparedSources = this.sourceRevision;
      this.preparedVisibility = visibilityRevision;
    }
    const original = this.models.children;
    this.models.children = this.children;
    try { render(); } finally { this.models.children = original; }
  }

  private refreshChildren(cacheSources: boolean): void {
    this.stats.active = this.stats.replaced = this.stats.selectedInstanceBatches = 0;
    this.children.length = 0;
    for (const object of this.ordinary) if (object.visible) this.children.push(object);
    for (const batch of this.batches) {
      // Applying a scene-wide shadow or style program invalidates every packet material together.
      const lead = batch.sources[0];
      const materialRevisionDelta = lead.material.version - lead.version;
      batch.mesh.castShadow = lead.mesh.castShadow;
      batch.mesh.receiveShadow = lead.mesh.receiveShadow;
      if (cacheSources && (batch.checkedRevision !== this.sourceRevision || batch.materialRevisionDelta !== materialRevisionDelta)) {
        batch.compatible = batch.sources.every(entry => unchanged(entry, batch.mesh, materialRevisionDelta));
        batch.checkedRevision = this.sourceRevision;
        batch.materialRevisionDelta = materialRevisionDelta;
      }
      let shown = 0, instances = 0, eligible = !cacheSources || !!batch.compatible;
      for (const entry of batch.sources) {
        if (!entry.mesh.visible) continue;
        ++shown;
        if (entry.placements) instances++;
        if (!cacheSources && eligible && !unchanged(entry, batch.mesh, materialRevisionDelta)) eligible = false;
      }
      if (!shown) continue;
      if (eligible && (batch.indices || shown === batch.sources.length)) {
        if (batch.indices) this.stats.indexBytesUpdated += batch.indices.update();
        this.children.push(batch.mesh);
        this.stats.active++; this.stats.replaced += shown;
        this.stats.selectedInstanceBatches += instances;
      } else for (const { mesh } of batch.sources) if (mesh.visible) this.children.push(mesh);
    }
  }

  dispose(): void {
    this.models.removeEventListener("childadded", this.invalidateHierarchy);
    this.models.removeEventListener("childremoved", this.invalidateHierarchy);
    for (const batch of this.batches) { batch.mesh.parent = null; batch.mesh.geometry.dispose(); }
    this.batches.length = this.children.length = this.ordinary.length = 0;
  }
}
