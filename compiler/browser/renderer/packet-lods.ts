import * as THREE from "three";
import type { AssemblyLodGroup, GeometryLodGroup } from "../model/geometry-lods.ts";
import { AssemblyLods, FoliagePool, assemblyHint, assemblyMemberLods, selectRepresentationLod, type AuthoredLodHint, type LodDebugMark, type LodSelectionPolicy } from "#render-engine";

type Assembly = AssemblyLods["choices"][number];
/** Metres around the view in which pooled plants stay drawn, so ones just outside still cast into it. */
const POOL_SHADOW_MARGIN = 12;
type Group = { levels: THREE.Mesh[][]; reduced: THREE.Mesh[][]; members: Set<THREE.Mesh>; hint?: AuthoredLodHint; level: number; active?: THREE.Mesh[]; stableBounds?: THREE.Box3; assembly?: Assembly };
export type PacketLodMaterials = {
  restoreMaterials?: () => void;
  frameMaterials?: (camera: THREE.Camera, height: number, editing: boolean) => void;
};

/** Flat packet geometry stays addressable by its compiler ID for baking, edits,
 * collision and canonical picking. Only camera visibility selects alternatives. */
export class PacketLods {
  private readonly groups: Group[] = [];
  private selectionRevision = 0;
  /** Assemblies have their own visibility controller. Their members use per-frame visibility checks. */
  get cameraVisibilityRevision(): number | undefined {
    return this.assemblies.choices.length || this.pools.length || this.placementEditing ? undefined : this.selectionRevision;
  }
  /** Instanced plant levels sharing rows: Super Render's pool picks a level per row. */
  private readonly pools: FoliagePool[] = [];
  private readonly pooled = new Set<THREE.Object3D>();
  /** Pools show every row while a drag edits placements, then read them again. */
  private poolsPaused = false;
  private readonly canonical = new Map<THREE.Object3D, Group | Assembly>();
  private readonly raycasts = new Map<THREE.Mesh, THREE.Mesh["raycast"]>();
  private readonly sourceVisibility = new Map<THREE.Mesh, boolean>();
  private readonly bounds = new THREE.Box3();
  private readonly part = new THREE.Box3();
  private placementEditing = false;
  private readonly identity = new THREE.Matrix4();
  private readonly before: THREE.Mesh;
  private readonly after: THREE.Mesh;
  private camera?: THREE.Camera;
  private height = 1080;
  private materialHeight = 1080;
  private editing = false;
  private reduced = false;
  private meshLevelOffset = 0;
  private policy?: LodSelectionPolicy;
  private readonly assemblies: AssemblyLods;
  private readonly assemblyVisibility = new Map<THREE.Mesh, boolean>();

  constructor(scene: THREE.Scene, private readonly models: THREE.Object3D, definitions: readonly GeometryLodGroup[],
    private readonly materials: PacketLodMaterials = {}, assemblyDefinitions: readonly AssemblyLodGroup[] = [],
    batchOwners: Record<string, string[]> = {}, private readonly cacheStaticBounds = false) {
    this.assemblies = new AssemblyLods(models, false);
    const objects = new Map(models.children.filter((object): object is THREE.Mesh => object instanceof THREE.Mesh).map(object => [object.name, object]));
    // An assembly hides what it covers; a pool would show it again, so covered sources are not pooled.
    const assembled = new Set(assemblyDefinitions.flatMap(definition => definition.coveredSourceIds));
    const ownedByAssembly = (mesh: THREE.Mesh) => (batchOwners[mesh.name]?.length ? batchOwners[mesh.name] : [mesh.userData.source?.objectId ?? mesh.name])
      .some(id => assembled.has(id));
    for (const definition of definitions) {
      const levels = definition.levels.map(level => [...(level.meshes ?? []), ...(level.batches ?? [])].map(id => objects.get(id)!));
      const reduced = definition.levels.map((level, index) => level.reducedBatches
        ? [...(level.meshes ?? []), ...level.reducedBatches].map(id => objects.get(id)!) : levels[index]);
      if ([...levels, ...reduced].some(level => !level.length || level.some(object => !object))) continue;
      // TreeSpec's existing foliage controller already selects its own complete
      // per-tile levels, including independent canopy shadow proxies.
      if (levels.every(level => level.every(object => object.userData.foliage))) continue;
      const coverage = definition.levels.every(level => level.screenCoverage !== undefined);
      const members = new Set([...levels.flat(), ...reduced.flat()]);
      const distances = !definition.useProjectDistance && definition.levels.every(level => level.distance !== undefined);
      const metres = distances ? definition.levels.map(l => l.distance) : undefined;
      const hint: AuthoredLodHint | undefined = coverage
        ? { kind: "coverage", values: definition.levels.map(l => l.screenCoverage!), distances: metres, useProjectDistance: definition.useProjectDistance }
        : metres ? { kind: "distance", values: metres } : undefined;
      if (levels.some(level => level.some(object => object.userData.foliage))) {
        for (const object of members) object.userData.foliageLodSelection = { hint };
        continue;
      }
      // Instanced levels with shared rows choose per row, not as one mesh.
      if (!definition.levels.some(level => level.reducedBatches)
        && levels.every(level => level.every(object => object instanceof THREE.InstancedMesh
          && (object.userData.source?.visible ?? object.visible) && !ownedByAssembly(object)))) {
        const pool = FoliagePool.create(levels as THREE.InstancedMesh[][], { hint, shadowMargin: POOL_SHADOW_MARGIN,
          shown: mesh => mesh.userData.source?.visible !== false });
        if (pool) {
          this.pools.push(pool);
          for (const object of levels[0]) this.pooled.add(object);
          continue;
        }
      }
      const group = { levels, reduced, members, level: 0, hint };
      this.groups.push(group);
      levels[0].forEach(object => this.canonical.set(object, group));
      for (const object of members) {
        this.sourceVisibility.set(object, object.userData.source?.visible ?? object.visible);
        if (!this.canonical.has(object)) { this.raycasts.set(object, object.raycast); object.raycast = () => {}; }
      }
    }
    const meshesByOwner = new Map<string, THREE.Mesh[]>();
    if (assemblyDefinitions.length) {
      for (const mesh of objects.values()) {
        if (mesh.userData.source?.visible === false) continue;
        const owners = batchOwners[mesh.name];
        for (const id of owners?.length ? new Set(owners) : [mesh.userData.source?.objectId ?? mesh.name]) {
          let list = meshesByOwner.get(id);
          if (!list) meshesByOwner.set(id, list = []);
          list.push(mesh);
        }
      }
    }
    for (const definition of assemblyDefinitions) {
      const levels = definition.levels.map(l => [...(l.meshes ?? []), ...(l.batches ?? [])].map(id => objects.get(id)));
      for (const level of levels) for (const mesh of level) if (mesh) {
        this.assemblyVisibility.set(mesh, mesh.visible);
        mesh.visible = false;
        this.raycasts.set(mesh, mesh.raycast);
        mesh.raycast = () => {};
      }
      if (levels.some(level => !level.length || level.some(mesh => !mesh))) continue;
      const ids = new Set(definition.coveredSourceIds);
      if (definition.coveredSourceIds.some(id => !meshesByOwner.has(id))) continue;
      const canonical = new Set(definition.coveredSourceIds.flatMap(id => meshesByOwner.get(id) ?? []));
      // A draw straddling two assemblies cannot be hidden independently.
      if (!canonical.size || [...canonical].some(mesh => batchOwners[mesh.name]?.some(owner => !ids.has(owner)))) continue;
      const covered = new Set(canonical);
      const children = [...new Set([...canonical].map(mesh => this.canonical.get(mesh)).filter((owner): owner is Group => !!owner && "members" in owner))];
      if (children.some(group => group.levels[0].some(mesh => !canonical.has(mesh)))) continue;
      for (const group of children) {
        for (const mesh of group.members) covered.add(mesh);
        for (const mesh of group.members) if (!this.canonical.has(mesh)) canonical.delete(mesh);
      }
      const independent = [...canonical].filter(mesh => !this.canonical.has(mesh));
      const replacements = levels as THREE.Mesh[][];
      const bounds = [...canonical].map(root => {
        if (root instanceof THREE.InstancedMesh) {
          if (!root.boundingBox) root.computeBoundingBox();
          return { root, local: root.boundingBox!.clone() };
        }
        if (!root.geometry.boundingBox) root.geometry.computeBoundingBox();
        return { root, local: root.geometry.boundingBox!.clone() };
      });
      const hostBounds = new THREE.Box3();
      for (const { root, local } of bounds) {
        if (root.matrixAutoUpdate) root.updateMatrix();
        hostBounds.union(this.part.copy(local).applyMatrix4(root.matrix));
      }
      const canReplace = () => independent.every(mesh => mesh.visible && mesh.parent === models)
        && children.every(group => (group.active ?? group.levels[0]).every(mesh => mesh.visible && mesh.parent === models));
      const memberLods = assemblyMemberLods(definition.levels, children.map(child => ({ count: child.levels.length })));
      const resumeMembers = (level: number) => {
        for (const group of children) group.level = Math.min(level, group.levels.length - 1);
      };
      const assembly = this.assemblies.add({ id: definition.id, host: models, coveredSourceIds: [...ids], covered: [...covered], bounds, hostBounds, replacements, canReplace, memberLods,
        cameraOnly: definition.cameraOnly, resumeMembers, hint: assemblyHint(definition.levels), requested: 0, resident: 0 });
      for (const group of children) group.assembly = assembly;
      for (const mesh of independent) this.canonical.set(mesh, assembly);
    }
    // Three traverses shadow casters in scene child order. These zero-area draws
    // restore full casters for every light, then restore the selected camera view.
    const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(9), 3));
    const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    this.before = new THREE.Mesh(geometry, material); this.after = new THREE.Mesh(geometry, material);
    for (const marker of [this.before, this.after]) { marker.castShadow = true; marker.frustumCulled = false; marker.raycast = () => {}; marker.layers.enableAll(); }
    // Pools keep the camera's rows for shadows (see POOL_SHADOW_MARGIN).
    this.before.onBeforeShadow = () => this.restoreGroups();
    this.after.onBeforeShadow = () => { if (this.camera) this.frame(this.camera, this.height, this.editing, this.materialHeight, this.reduced, this.meshLevelOffset, this.policy); };
    if (this.groups.length || this.pools.length || this.assemblies.choices.length || materials.restoreMaterials || materials.frameMaterials) {
      scene.add(this.before, this.after);
      scene.children.splice(scene.children.indexOf(this.before), 1); scene.children.unshift(this.before);
    }
    this.restore();
  }

  isCanonical(object: THREE.Object3D): boolean { return this.canonical.has(object) || this.pooled.has(object); }
  /** A source hidden by the user's edit stays unpickable; a displayed substitute delegates to its source. */
  canPick(object: THREE.Object3D): boolean {
    // A pool's level 0 picks every row, whichever level draws it.
    if (object.visible || this.pooled.has(object) && object.userData.source?.visible !== false) return true;
    const owner = this.canonical.get(object);
    if (!owner) return false;
    if ("members" in owner) return !!owner.assembly?.resident || !!owner.active && !owner.active.includes(object as THREE.Mesh);
    return owner.resident > 0;
  }
  assemblyStats() { return this.assemblies.choices.map(({ id, requested, resident }) => ({ id, requested, resident })); }

  /** A compiled parent no longer describes a chair being dragged out of its set. */
  setEditingSources(owners: ReadonlySet<string>): void {
    // Scene-owned packet coordinates stay fixed between published revisions. A drag
    // changes those coordinates before its next frame, including on rollback.
    if (owners.size && !this.poolsPaused) {
      this.poolsPaused = true;
      for (const pool of this.pools) pool.restore();
    } else if (!owners.size && this.poolsPaused) {
      this.poolsPaused = false;
      for (const pool of this.pools) pool.resnapshot();
    }
    if (this.cacheStaticBounds && (owners.size || this.placementEditing)) {
      this.placementEditing = owners.size > 0;
      for (const group of this.groups) group.stableBounds = undefined;
    }
    if (!this.assemblies.choices.length) return;
    this.assemblies.restore();
    for (const assembly of this.assemblies.choices) {
      assembly.editing = assembly.coveredSourceIds.some(id => owners.has(id));
      if (assembly.editing) assembly.lastCameraMember = undefined;
    }
    for (const group of this.groups) if (group.assembly?.editing) this.select(group, 0, false);
  }

  visitDebugLevels(mark: LodDebugMark): void {
    // An assembly's full representation can contain children with independent chains.
    // Mark the base first so the displayed child level takes precedence.
    for (const choice of this.assemblies.choices) {
      if (!choice.resident) for (const { root } of choice.bounds) if (root.visible) mark(root, 0);
    }
    for (const group of this.groups) {
      // Visibility includes graphics ceilings, reduced batches and editing pins.
      // group.level alone retains the requested camera level across those overrides.
      if (!group.active) continue;
      const index = Math.max(group.levels.indexOf(group.active), group.reduced.indexOf(group.active));
      if (index >= 0) for (const mesh of group.active) if (mesh.visible) mark(mesh, index);
    }
    for (const pool of this.pools) pool.forEachLevel((mesh, level) => { if (mesh.visible) mark(mesh, level); });
    for (const choice of this.assemblies.choices) {
      if (choice.resident) for (const root of choice.replacements[choice.resident - 1]) {
        if (root.visible) mark(root, choice.resident);
      }
    }
  }

  frame(camera: THREE.Camera, height: number, editing = false, materialHeight = height, reduced = false,
    meshLevelOffset = 0, policy?: LodSelectionPolicy): void {
    if (editing && !this.editing && this.cacheStaticBounds) for (const group of this.groups) group.stableBounds = undefined;
    this.camera = camera; this.height = height; this.editing = editing; this.materialHeight = materialHeight;
    this.reduced = reduced;
    this.meshLevelOffset = meshLevelOffset;
    this.policy = policy;
    if (editing) {
      this.restore();
      for (const assembly of this.assemblies.choices) assembly.lastCameraMember = undefined;
      if (reduced) for (const group of this.groups) this.select(group, 0, true);
      this.materials.frameMaterials?.(camera, materialHeight, editing);
      return;
    }
    this.materials.restoreMaterials?.();
    camera.updateWorldMatrix(true, false);
    this.models.updateWorldMatrix(true, false);
    this.assemblies.frame(camera, height, meshLevelOffset, policy);
    if (!this.poolsPaused) for (const pool of this.pools) pool.frame(camera, height, { policy, minLevel: meshLevelOffset });
    const worldSpace = this.models.matrixWorld.equals(this.identity);
    for (const group of this.groups) {
      if (group.assembly?.resident || group.assembly?.editing) continue;
      const canCache = this.cacheStaticBounds && worldSpace && !this.placementEditing;
      const bounds = canCache && group.stableBounds || this.measureBounds(group, worldSpace, canCache);
      group.level = selectRepresentationLod(bounds, camera, height, group.levels.length, group.level, group.hint, policy);
      this.select(group, Math.max(group.level, Math.min(meshLevelOffset, group.levels.length - 1)), reduced);
    }
    this.materials.frameMaterials?.(camera, materialHeight, editing);
  }

  private measureBounds(group: Group, worldSpace: boolean, canCache: boolean): THREE.Box3 {
    this.bounds.makeEmpty();
    for (const object of group.levels[0]) {
      canCache &&= object.parent === this.models;
      let local: THREE.Box3;
      if (object instanceof THREE.InstancedMesh) {
        if (!object.boundingBox) object.computeBoundingBox();
        local = object.boundingBox!;
      } else {
        if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
        local = object.geometry.boundingBox!;
      }
      // Most packet surfaces already store vertices in world coordinates.
      // Check current transforms so moving, reparenting or editing a part
      // immediately returns it to the full world-space bounds calculation.
      if (worldSpace && object.parent === this.models && object.matrixAutoUpdate && object.matrixWorldAutoUpdate
          && object.position.lengthSq() === 0 && object.quaternion.w === 1
          && object.quaternion.x === 0 && object.quaternion.y === 0 && object.quaternion.z === 0
          && object.scale.x === 1 && object.scale.y === 1 && object.scale.z === 1
          && object.matrixWorld.equals(this.identity)) {
        this.bounds.union(local);
      } else {
        object.updateWorldMatrix(object.parent !== this.models, false);
        this.bounds.union(this.part.copy(local).applyMatrix4(object.matrixWorld));
      }
    }
    if (canCache) group.stableBounds = this.bounds.clone();
    return this.bounds;
  }

  restore(): void {
    this.restoreGroups();
    for (const pool of this.pools) pool.restore();
  }

  private restoreGroups(): void {
    this.assemblies.restore();
    this.materials.restoreMaterials?.();
    for (const group of this.groups) this.select(group, 0, false);
  }

  private select(group: Group, index: number, reduced: boolean): void {
    const next = (reduced ? group.reduced : group.levels)[index];
    if (group.active === next) return;
    this.selectionRevision++;
    // The first selection hides every inactive mesh. Subsequent switches only
    // release the previous rendition. Assembly overrides are restored first.
    for (const object of group.active ?? group.members) object.visible = false;
    for (const object of next) object.visible = this.sourceVisibility.get(object)!;
    group.active = next;
  }

  dispose(): void {
    this.restore();
    for (const [mesh, original] of this.assemblyVisibility) mesh.visible = original;
    for (const [object, raycast] of this.raycasts) object.raycast = raycast;
    for (const pool of this.pools) pool.dispose();
    this.pools.length = 0; this.pooled.clear();
    this.before.removeFromParent(); this.after.removeFromParent();
    this.before.geometry.dispose(); (this.before.material as THREE.Material).dispose();
    this.groups.length = 0; this.canonical.clear(); this.raycasts.clear(); this.sourceVisibility.clear();
  }
}
