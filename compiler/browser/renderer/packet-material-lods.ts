import * as THREE from "three";
import type { NodeMaterial } from "three/webgpu";
import type { LiveOperation, SceneMaterial } from "../model/packet.ts";
import { TEXTURE_SAMPLER_CHANNELS, type TextureSampler, type TextureSamplerRole } from "../model/texture-samplers.ts";
import { configureShadowOnlyMaterial, selectRepresentationLod, type AuthoredLodHint, type LodDebugMark, type LodSelectionPolicy } from "#render-engine";
import { applyFoliageCrown } from "#render-engine/webgl";

export const PACKET_MATERIAL_MAPS = [
  ["baseColor", true, "map"],
  ["normal", false, "normalMap"],
  ["metallicRoughness", false, "roughnessMap"],
  ["emissive", true, "emissiveMap"],
  ["occlusion", false, "aoMap"],
] as const satisfies readonly (readonly [TextureSamplerRole, boolean, keyof THREE.MeshStandardMaterial])[];

/** The camera color and shadow cutouts must agree on the same coverage. */
export function exactPacketMap(definition: SceneMaterial, role: TextureSamplerRole): boolean {
  return role === "baseColor" && (definition.alphaMode === "MASK" || definition.alphaMode == null && (definition.alphaCutoff ?? 0) > 0);
}

export type PacketMaterialContext = {
  batch: boolean; visible: boolean; wireframe: boolean;
  texture(id: string | null, color: boolean, sampler?: TextureSampler, exact?: boolean): Promise<THREE.Texture | null>;
  lookup(id: string): THREE.Texture | undefined;
};

/** The same delivered-channel binding is used for both original and LOD looks. */
export async function configurePacketMaterial(material: THREE.MeshStandardMaterial, definition: SceneMaterial | undefined,
  context: PacketMaterialContext): Promise<void> {
  material.vertexColors = true; material.wireframe = context.wireframe;
  if (definition?.baseColorFactor) material.color.fromArray(definition.baseColorFactor);
  else material.color.set(definition?.color ?? (context.batch ? "#ffffff" : "#b9c7d1"));
  material.roughness = definition?.roughness ?? (context.batch ? .9 : .8);
  material.metalness = definition?.metalness ?? 0;
  if (!definition || !context.visible) return;
  material.userData.castsShadow = definition.castsShadow;
  material.userData.shadowOnly = definition.shadowOnly;
  // The adapter reads these record fields as a glTF carries them; the foliage crown draws the light ramp.
  // The WebGPU look registers `liveSource` with the renderer's operation set. WebGL draws plain PBR.
  material.userData.materialSpec = { faces: definition.faces, coverage: definition.coverage, bounce: definition.bounce,
    live: definition.live?.filter(operation => operation.id === "lightRamp") };
  material.userData.liveSource = { operations: definition.live ?? [], lookup: context.lookup } satisfies LiveSource;
  material.userData.worldSpecOutline = definition.outline;
  if (definition.emissiveFactor) material.emissive.fromArray(definition.emissiveFactor);
  else material.emissive.set(definition.emissive ?? "#000000");
  material.emissiveIntensity = definition.emissiveStrength ?? 1;
  material.opacity = definition.alphaMode === "OPAQUE" ? 1 : definition.opacity ?? 1;
  material.transparent = definition.alphaMode == null ? material.opacity < 1 : definition.alphaMode === "BLEND";
  material.depthWrite = !material.transparent;
  material.side = definition.doubleSided == null ? (material.transparent ? THREE.FrontSide : THREE.DoubleSide)
    : definition.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
  material.alphaTest = definition.alphaMode == null ? definition.alphaCutoff ?? 0
    : definition.alphaMode === "MASK" ? definition.alphaCutoff ?? .5 : 0;
  material.alphaToCoverage = material.alphaTest > 0; material.polygonOffset = material.alphaTest > 0;
  material.polygonOffsetFactor = -1; material.polygonOffsetUnits = -2;
  for (const [role, color, target] of PACKET_MATERIAL_MAPS) {
    material[target] = await context.texture(definition[TEXTURE_SAMPLER_CHANNELS[role]] ?? null, color,
      definition.textureSamplers?.[role], exactPacketMap(definition, role));
  }
  material.normalScale.setScalar(definition.normalScale ?? 1);
  material.metalnessMap = material.roughnessMap;
  material.aoMapIntensity = definition.occlusionStrength ?? 1;
  configureShadowOnlyMaterial(material, "webgl");
  applyFoliageCrown(material);
}

/** Texture identities a material's live operations sample, vector components included. */
export function liveTextures(operations: readonly LiveOperation[] | undefined): string[] {
  return (operations ?? []).flatMap(operation => Object.values(operation.arguments))
    .flatMap(argument => "components" in argument ? argument.components : [argument])
    .flatMap(argument => "texture" in argument ? [argument.texture] : []);
}

/** A packet material's live operations and the lookup for the textures they name. */
export type LiveSource = { operations: LiveOperation[]; lookup(id: string): THREE.Texture | null | undefined };

export type PreparedPacketMaterialLod = { mesh: THREE.Mesh; levels: THREE.Material[]; screenCoverage?: number[]; distances?: number[];
  /** A node binds a dressed PBR rendition; null uses its ordinary PBR binding. Undefined retains the canonical shader. */
  gpuLevels?: (NodeMaterial | null | undefined)[] };
type Entry = PreparedPacketMaterialLod & { near: THREE.Material; geometry: THREE.BufferGeometry; level: number;
  hint?: AuthoredLodHint;
  applied?: THREE.Material; raycast: THREE.Mesh["raycast"]; wrapper: THREE.Mesh["raycast"] };

/** Source texture leases remain owned by RustScene's existing pool. This owns
 * only alternate material objects; geometry, near looks and picking stay intact. */
export class PacketMaterialLods {
  private readonly entries: Entry[] = [];
  private readonly bounds = new THREE.Box3();
  private disposed = false;
  private gpuNear?: ReadonlyMap<THREE.Mesh, NodeMaterial>;
  private gpuDraw?: Map<THREE.Mesh, NodeMaterial>;

  constructor(prepared: readonly PreparedPacketMaterialLod[]) {
    for (const source of prepared) {
      if (!source.levels.length || source.screenCoverage && source.levels.length !== source.screenCoverage.length
        || source.distances && source.levels.length !== source.distances.length || Array.isArray(source.mesh.material)) continue;
      const entry = { ...source, near: source.mesh.material, geometry: source.mesh.geometry,
        level: 0, hint: source.screenCoverage ? { kind: "coverage", values: [...source.screenCoverage, 0],
          distances: source.distances && [0, ...source.distances] }
          : source.distances ? { kind: "distance", values: [0, ...source.distances] } : undefined, raycast: source.mesh.raycast } as Entry;
      entry.wrapper = (raycaster, hits) => {
        const material = entry.mesh.material; entry.mesh.material = entry.near;
        try { return entry.raycast.call(entry.mesh, raycaster, hits); } finally { entry.mesh.material = material; }
      };
      entry.mesh.raycast = entry.wrapper; this.entries.push(entry);
    }
  }

  get size(): number { return this.entries.length; }
  visitDebugLevels(mark: LodDebugMark): void {
    for (const { mesh, geometry, levels, near } of this.entries) {
      if (!mesh.visible || mesh.geometry !== geometry || Array.isArray(mesh.material)) continue;
      if (mesh.material === near) mark(mesh, 0);
      else {
        const index = levels.indexOf(mesh.material);
        if (index >= 0) mark(mesh, index + 1);
      }
    }
  }
  get fieldReads(): string[] { return this.entries.flatMap(entry => entry.levels.flatMap(material => material.userData.sceneFields ?? [])); }

  restore(): void {
    for (const entry of this.entries) {
      if (entry.applied && this.gpuDraw) {
        const canonical = this.gpuNear?.get(entry.mesh);
        if (canonical) this.gpuDraw.set(entry.mesh, canonical);
        else this.gpuDraw.delete(entry.mesh);
      }
      if (entry.applied && entry.mesh.material === entry.applied) entry.mesh.material = entry.near;
      else if (!Array.isArray(entry.mesh.material)) entry.near = entry.mesh.material;
      entry.applied = undefined;
    }
  }

  gpuBindings(near: ReadonlyMap<THREE.Mesh, NodeMaterial>): ReadonlyMap<THREE.Mesh, NodeMaterial> {
    return this.gpuNear === near && this.gpuDraw ? this.gpuDraw : near;
  }

  frame(camera: THREE.Camera, height: number, editing: boolean, policy?: LodSelectionPolicy, materialOffset = 0,
    gpuNear?: ReadonlyMap<THREE.Mesh, NodeMaterial>): void {
    this.restore();
    if (this.gpuNear !== gpuNear) { this.gpuNear = gpuNear; this.gpuDraw = undefined; }
    if (this.disposed || editing || !this.entries.length) return;
    camera.updateWorldMatrix(true, false);
    for (const entry of this.entries) {
      if (!entry.mesh.visible || entry.mesh.geometry !== entry.geometry || entry.mesh.material !== entry.near) continue;
      entry.mesh.updateWorldMatrix(true, false);
      if (entry.mesh instanceof THREE.InstancedMesh) {
        if (!entry.mesh.boundingBox) entry.mesh.computeBoundingBox();
        this.bounds.copy(entry.mesh.boundingBox!);
      } else {
        if (!entry.geometry.boundingBox) entry.geometry.computeBoundingBox();
        this.bounds.copy(entry.geometry.boundingBox!);
      }
      this.bounds.applyMatrix4(entry.mesh.matrixWorld);
      entry.level = selectRepresentationLod(this.bounds, camera, height, entry.levels.length + 1,
        entry.level, entry.hint, policy);
      const shown = Math.max(entry.level, Math.min(materialOffset, entry.levels.length));
      if (!shown) continue;
      if (gpuNear) {
        const gpu = entry.gpuLevels?.[shown - 1];
        if (gpu === undefined) continue;
        if (gpu || gpuNear.has(entry.mesh)) {
          this.gpuDraw ??= new Map(gpuNear);
          if (gpu) this.gpuDraw.set(entry.mesh, gpu);
          else this.gpuDraw.delete(entry.mesh);
        }
      }
      entry.mesh.material = entry.applied = entry.levels[shown - 1];
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.restore(); this.disposed = true;
    const retained = new Set(this.entries.map(entry => entry.near));
    for (const entry of this.entries) if (entry.mesh.raycast === entry.wrapper) entry.mesh.raycast = entry.raycast;
    for (const material of new Set(this.entries.flatMap(entry => entry.levels))) if (!retained.has(material)) material.dispose();
    for (const material of new Set(this.entries.flatMap(entry => entry.gpuLevels ?? []))) material?.dispose();
    this.gpuDraw = undefined;
    this.gpuNear = undefined;
    this.entries.length = 0;
  }
}
