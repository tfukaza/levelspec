import type { FindingDiagnostic, ReviewFinding } from "./validation.ts";
import type { MaterialMapping, PublishedMaterialWgsl } from "../../generated/contracts/index.ts";
import { MAX_BATCHES, MAX_BATCH_ATTRIBUTE_FLOATS, MAX_BATCH_INDICES, MAX_BATCH_VERTICES, MAX_INSTANCES, MAX_MATERIAL_LOD_ALTERNATIVES,
  MAX_PREVIEW_INDICES, MAX_PREVIEW_MESHES, MAX_PREVIEW_VERTICES, MAX_SCENE_IMAGES, MAX_SCENE_IMAGE_BYTES } from "./limits.ts";
import { type AssemblyLodGroup, type GeometryLodGroup, validateGeometryLods } from "./geometry-lods.ts";
import { validFoliageWind, type FoliageWind } from "#render-engine";
import { type MeshAttributeLayout, type MeshAttributes, meshAttributeWords, readMeshAttributes, validateMeshAttributes } from "./mesh-attributes.ts";
import { type TextureSamplers, validTextureSamplers } from "./texture-samplers.ts";
import { BATCH_TINT_FLOATS, BATCH_VALUE_FLOATS, BATCH_VERTEX_FLOATS, PLACEMENT_FLOATS, SCENE_MAGIC, SCENE_SCHEMA_VERSION } from "../../generated/contracts/index.ts";
/** Preview data uses Z-up meters, sRGB material colors and linear RGB vertex multipliers. */
export interface SourceLocation { line: number; column: number; offset: number; end?: number }
export interface SceneMesh {
  worldSpecOutline?: boolean;
  meshArtifactId?: string;
  id: string; objectId: string; source: SourceLocation; material: string | null; visible: boolean;
  vertexStart: number; vertexCount: number; indexStart: number; indexCount: number;
  bounds: [number[], number[]];
}
/**
 * An instanced batch (`superspec_model::batches::Batch`): one mesh drawn `instanceCount` times. Its ranges index the
 * packet's batch buffers (`ScenePacket.batches`), never the scene's own vertex and index arrays. `material` is a scene
 * material. `template` names the scene mesh the batch's mesh was taken from, when it was one: per-mesh metadata kept
 * beside the scene (a receiver's atlas layout, its shading inputs) is found under it; the mesh itself is not in the scene.
 * A batch is render-only unless `collision` is `instances`; it is never listed in `Manifest.colliders`.
 */
export interface SceneBatch {
  worldSpecOutline?: boolean;
  meshArtifactId?: string;
  id: string; objectId: string; source: SourceLocation; material: string | null; template?: string; visible: boolean;
  collision: "none" | "instances";
  vertexStart: number; vertexCount: number; indexStart: number; indexCount: number;
  instanceStart: number; instanceCount: number;
  /** Where the batch's `instance` values and tints start, in instances; absent without them. */
  valueStart?: number; tintStart?: number;
  /**
   * Named attributes beyond those: scalars (`components` 1) or vectors (3), one per instance or per vertex of the
   * batch's mesh, from float `start` of `BatchBuffers.attributes`. In a fixed order: instance scalars, instance
   * vectors, vertex scalars, vertex vectors, each ascending by name.
   */
  attributes?: BatchAttribute[];
  /** Bounds of the mesh in its own space, and of every instance in the scene. */
  localBounds: [number[], number[]]; bounds: [number[], number[]];
  /** How a renderer draws the batch as foliage (`superspec_types::batch::Foliage`); absent for every other batch. */
  foliage?: FoliageLook;
  foliageWind?: FoliageWind;
}
/**
 * A batch's foliage look (`superspec_types::batch::Foliage`): one of a fixed set of shader families with parameters,
 * never shader code. Every level of one field of foliage is its own batch with the same `patch`. `material` names a
 * material of the producing project whose painted program colors the instances. Angles are degrees, lengths meters.
 */
export interface FoliageLook {
  family: FoliageFamily; patch: string; level: number; distance: number; keep: number; far: number;
  material?: string; profile: "painted" | "lit";
  bend: { angle: number; randomness: number };
  wind: FoliageWind;
  rejection: { boundary: number; fill: number; grazing: number; grazingKeep: number };
  /** `palette`: highlight grass, four linear colors, one per blade as its tip color (see FoliageTip in batch.rs). */
  tip: { lift: number; highlight: [number, number, number]; amount: number; start: number; palette?: [number, number, number][] };
  /** The plant families' parameters (`superspec_types::batch::FoliageCanopy`); absent for grass. */
  canopy?: FoliageCanopy;
  /** The plant painted as one mass, drawn with this batch in place of its patch's leaves and hull. */
  mass?: FoliageMass;
}
/**
 * A plant's foliage painted as one mass (`superspec_types::batch::FoliageMass`, painted-mass.ts): its leaf clusters
 * (`[x, y, z, size]`) and leafy twigs in the batch mesh's space, the density field's kernel and cell (meters), the
 * painted core's level and the share of cards kept.
 */
export interface FoliageMass {
  sites: [number, number, number, number][]; twigs: [number, number, number][][];
  radius: number; cell: number; level: number; cardKeep: number;
  /** How much each clump's own form lights it, and each card's random light tilt, both 0 to 1. */
  form: number; jitter: number;
  /** Size of the painted leaves against the renderer's own. */
  leafScale: number;
  /** The leaf cards' cut-out edges blended over a pixel instead of cut hard. */
  softEdges: boolean;
  /** Length of the rim's sprays against the renderer's own. */
  sprayScale: number;
  /** The leaf cards' size against the renderer's own (more of smaller cards), the share that are wide and flat, how much they differ in size, and the sparkles per denser card. */
  cardScale: number; shapes: number; variation: number; sparkles: number;
  /** The colours' grade for the scene (`superspec_types::batch::FoliagePalette`; hues in degrees). */
  palette: { hue: number; saturation: number; value: number; shade: number; shadeHue: number; contrast: number; depth: number;
    /** Bands the light steps through (6: the ramp's own six), and the share of the range below the ramp's darkest colour. */
    bands: number; deep: number };
  /** The look that draws the mass: absent or empty for the painted mass, or an illustrated look of anime-tree.ts. */
  look?: string;
}
/** Grass, or a plant's part: bark, leaf clusters, the canopy hull and its shadow proxy (roadmap stage 7). */
export type FoliageFamily = "grass" | "bark" | "leaves" | "hull" | "shadow";
export interface FoliageCanopy {
  facing: number; dab: number; cutout: number; highlights: number; highlight: [number, number, number];
  translucency: number; glint: number; wrap: number;
}
/** What a plant batch without `canopy` is drawn with (the record's defaults). */
export const DEFAULT_CANOPY: FoliageCanopy = { facing: 0.8, dab: 1.25, cutout: 0.4, highlights: 0.18, highlight: [0.62, 0.74, 0.3], translucency: 0.45, glint: 0.2, wrap: 0.5 };
/** Whether a delivered foliage look is one this viewer can draw: the stated family with every parameter finite. */
export function validFoliage(look: unknown): look is FoliageLook {
  const value = look as FoliageLook;
  const numbers = (record: unknown, names: string[]) => typeof record === "object" && record !== null
    && names.every(name => Number.isFinite((record as Record<string, unknown>)[name]));
  const canopy = value?.canopy;
  if (canopy !== undefined && !(numbers(canopy, ["facing", "dab", "cutout", "highlights", "translucency", "glint", "wrap"])
    && Array.isArray(canopy.highlight) && canopy.highlight.length === 3 && canopy.highlight.every(Number.isFinite))) return false;
  const mass = value?.mass;
  const points = (list: unknown, size: number) => Array.isArray(list) && list.every(point => Array.isArray(point) && point.length === size && point.every(Number.isFinite));
  if (mass !== undefined && !(numbers(mass, ["radius", "cell", "level", "cardKeep", "form", "jitter", "leafScale", "sprayScale", "cardScale", "shapes", "variation", "sparkles"]) && mass.radius > 0 && mass.cell > 0
    && numbers(mass.palette, ["hue", "saturation", "value", "shade", "shadeHue", "contrast", "depth", "bands", "deep"])
    && points(mass.sites, 4) && mass.sites.length > 0 && Array.isArray(mass.twigs) && mass.twigs.every(twig => points(twig, 3)))) return false;
  return typeof value === "object" && value !== null && ["grass", "bark", "leaves", "hull", "shadow"].includes(value.family) && typeof value.patch === "string" && value.patch.length > 0
    && Number.isInteger(value.level) && value.level >= 0 && numbers(value, ["distance", "keep", "far"]) && value.keep > 0 && value.far > value.distance
    && (value.material === undefined || typeof value.material === "string") && ["painted", "lit"].includes(value.profile)
    && numbers(value.bend, ["angle", "randomness"]) && numbers(value.wind, ["azimuth", "angle", "scale", "speed", "bias", "flutter"]) && value.wind.scale > 0
    && numbers(value.rejection, ["boundary", "fill", "grazing", "grazingKeep"]) && numbers(value.tip, ["lift", "amount", "start"])
    && Array.isArray(value.tip.highlight) && value.tip.highlight.length === 3 && value.tip.highlight.every(Number.isFinite)
    && (value.tip.palette === undefined || (Array.isArray(value.tip.palette) && value.tip.palette.length === 4
      && value.tip.palette.every(color => Array.isArray(color) && color.length === 3 && color.every(Number.isFinite))));
}
export interface BatchAttribute { name: string; domain: "instance" | "vertex"; components: number; start: number }
export type BatchAttributeInput = Pick<BatchAttribute, "name" | "domain" | "components">;

/** Look up a typed input while allowing other streams to reuse its name or scope. */
export function batchAttributeRecord(batch: SceneBatch, input: BatchAttributeInput): BatchAttribute | undefined {
  return batch.attributes?.find(attribute =>
    attribute.name === input.name && attribute.domain === input.domain && attribute.components === input.components);
}

/** `attributes` counts the floats of named attributes. */
export interface BatchCounts { vertices: number; indices: number; instances: number; values: number; tints: number; attributes?: number }
export { PLACEMENT_FLOATS };
/** The data of every batch, in `Manifest.batches` order (`superspec_model::batches::Buffers`). */
export interface BatchBuffers {
  positions: Float32Array; normals: Float32Array; uvs: Float32Array; colors: Float32Array; indices: Uint32Array;
  placements: Float32Array; values: Float32Array; tints: Float32Array;
  /** Named attributes of every batch, end to end. */
  attributes: Float32Array;
}
/** The values of one named attribute of a batch. */
export function batchAttribute(buffers: BatchBuffers, batch: SceneBatch, attribute: BatchAttribute): Float32Array {
  const count = attribute.domain === "instance" ? batch.instanceCount : batch.vertexCount;
  return buffers.attributes.subarray(attribute.start, attribute.start + count * attribute.components);
}
/** Bytes of a packet's batch section for these counts. */
export function batchByteLength(counts: BatchCounts | undefined): number {
  return counts ? 4 * (counts.vertices * BATCH_VERTEX_FLOATS + counts.indices + counts.instances * PLACEMENT_FLOATS + counts.values * BATCH_VALUE_FLOATS + counts.tints * BATCH_TINT_FLOATS + (counts.attributes ?? 0)) : 0;
}
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Copy little-endian words into an owned numeric buffer, including unaligned payloads after image data. */
export function copyPacketWords(view: DataView, offset: number, target: Float32Array | Uint32Array, start = 0, count = target.length): void {
  if (offset < 0 || offset + count * 4 > view.byteLength) throw new RangeError("Scene words exceed their payload.");
  if (littleEndian) {
    const source = new Uint8Array(view.buffer, view.byteOffset + offset, count * 4);
    new Uint8Array(target.buffer, target.byteOffset + start * 4, source.length).set(source);
  } else {
    for (let i = 0; i < count; i++) target[start + i] = target instanceof Uint32Array ? view.getUint32(offset + i * 4, true) : view.getFloat32(offset + i * 4, true);
  }
}

/** Reads a batch section (little-endian, as `Scene::packet` writes it) starting at `offset`. */
export function readBatches(view: DataView, offset: number, counts: BatchCounts): BatchBuffers {
  let cursor = offset;
  const floats = (count: number): Float32Array => {
    const values = new Float32Array(count);
    copyPacketWords(view, cursor, values);
    cursor += count * 4;
    return values;
  };
  const positions = floats(counts.vertices * 3), normals = floats(counts.vertices * 3), uvs = floats(counts.vertices * 2), colors = floats(counts.vertices * 3);
  const indices = new Uint32Array(counts.indices);
  copyPacketWords(view, cursor, indices);
  cursor += indices.byteLength;
  return { positions, normals, uvs, colors, indices, placements: floats(counts.instances * PLACEMENT_FLOATS), values: floats(counts.values * 4), tints: floats(counts.tints * 3),
    attributes: floats(counts.attributes ?? 0) };
}
export interface Manifest {
  gameObjects?: import("../../studiospec/src/delivery.ts").WorldDelivery;
  geometryLods?: import("./geometry-lods.ts").GeometryLodGroup[];
  assemblyLods?: import("./geometry-lods.ts").AssemblyLodGroup[];
  lighting?: unknown;
  /** The style the lighting record names or states, resolved; absent is photoreal. */
  style?: unknown;
  architecture?: {
    objects?: { id: string; matrix: number[][] }[];
    metadata?: { id: string; kind: string; attributes: Record<string, unknown> }[];
    itemParameters?: Record<string, Record<string, unknown>>;
  };
  schemaVersion: typeof SCENE_SCHEMA_VERSION; revision: number; success: boolean; id: string; name: string;
  units: "meters"; axes: "right-handed-z-up";
  geometryValidation: "not-run" | "checked"; navigationValidation: "not-run" | "sampled";
  diagnostics: FindingDiagnostic[];
  reviews?: ReviewFinding[];
  materials: SceneMaterial[];
  assets: { id: string; mime: "image/png" | "image/jpeg" | "image/ktx2"; byteStart: number; byteLength: number }[];
  assetByteCount: number;
  meshes: SceneMesh[]; colliders: string[];
  /** Meshes that are decals: render-only sheets a few millimeters off their surface, drawn over it; absent without any. */
  decals?: string[];
  /** Instanced batches, ascending by identity, with the lengths of their buffers; both absent without batches. */
  batches?: SceneBatch[]; batchCounts?: BatchCounts;
  /** Template batch owner to source placement IDs in instance order. */
  batchPlacementOwners?: Record<string, string[]>;
  meshTangents?: Record<string, number[][]>;
  meshAttributes?: MeshAttributeLayout;
  vertexCount: number; indexCount: number;
}
export interface SceneMaterial {
  lods?: { screenCoverage?: number; distance?: number; material: SceneMaterial }[];
  id: string; color: string; repeat: number; roughness: number; metalness: number;
  emissive: string | null; emissiveStrength: number | null;
  texture: string | null; normalTexture: string | null; normalScale: number | null;
  metallicRoughnessTexture: string | null; heightTexture: string | null;
  heightScale: number | null; heightOffset: number | null; opacity: number | null; alphaCutoff: number | null;
  emissiveTexture?: string | null; occlusionTexture?: string | null; occlusionStrength?: number | null;
  textureSamplers?: TextureSamplers;
  alphaMode?: "OPAQUE" | "MASK" | "BLEND" | null; doubleSided?: boolean | null;
  castsShadow?: boolean; shadowOnly?: boolean; outline?: boolean;
  /** `shared`: both faces of a double-sided surface keep the authored normal. */
  faces?: { normal: "flipped" | "shared" };
  /** Fractional alpha as MSAA coverage, and a fade between two angles in degrees from face-on. */
  coverage?: { alphaToCoverage?: boolean; grazingFade?: [number, number] };
  bounce?: "full" | "coarse" | "smooth";
  baseColorFactor?: number[] | null; emissiveFactor?: number[] | null;
  /** Live renderer operations applied on top of the baked maps, in order. */
  live?: LiveOperation[];
  /** How the material is drawn; absent is lit. */
  shading?: "lit" | "painted";
  /** A painted material's per-pixel program; the maps above are its fallback (`LiveProgram` in `superspec_types::material`). */
  program?: LiveProgram;
}
/** A delivered per-pixel program: GLSL with `ms_evaluate()`, its uniform values and the render inputs a host binds. */
export interface LiveProgram {
  version: 1; source: string; painted: string; mapping: MaterialMapping; domain: [number, number];
  uniforms: { uniform: string; type: "float" | "vec2" | "vec3" | "bool" | "uint"; value: number[] }[];
  requires: string[];
  inputs: { symbol: string; kind: "uniform" | "instance" | "vertex" | "derived" | "field"; glsl: string; name?: string; fallback?: string }[];
  wgsl?: PublishedMaterialWgsl;
}
/** A live argument: one value, or a channel of a linear texture on UV0 decoded as byte/255 * scale + offset. */
export type LiveScalarArgument = { value: number } | { texture: string; channel: number; scale: number; offset: number };
/** A vector argument, such as a color, holds three scalar components. */
export type LiveArgument = LiveScalarArgument | { components: [LiveScalarArgument, LiveScalarArgument, LiveScalarArgument] };
/** A live renderer operation recorded with a baked material (`extras.materialSpec` in GLB). */
export interface LiveOperation { id: string; version: number; stage: string; requires: string[]; arguments: Record<string, LiveArgument> }
export interface ScenePacket {
  manifest: Manifest; positions: Float32Array; normals: Float32Array; uvs: Float32Array; colors: Float32Array; indices: Uint32Array; assets: Uint8Array;
  /** A compiler-confirmed source-only edit against this exact revision, checked by the delta decoder. */
  retainedFrom?: number;
  assetIdentities?: Map<string, Promise<string>>;
  /** Present exactly when the manifest has batches. */
  batches?: BatchBuffers;
  /** How an update's batches relate to those of the revision it was decoded against (`superspec_model::updates::rows`). */
  batchRows?: BatchRows;
  meshAttributes?: MeshAttributes;
  localDraws?: ReadonlyMap<string, LocalDraw>;
  /** Present on a chunked update (`chunk-preview.ts`): the parts the scene's meshes come from. */
  chunks?: PacketChunks;
}

/**
 * The instance sets an update kept from its base revision. A batch with an entry has its base batch's mesh, material
 * layout and identity; its rows are the base's rows `kept` (runs of `[new start, base start, count]`) and the rows
 * that arrived (`changed`: `[new index, replaced base index or null]`). Base rows neither names were removed.
 */
export interface BatchRows {
  base: number;
  /** Per batch: the base batch's index and instance count, kept runs `[start, from, count]` and changed rows `[row, from | null]`. */
  batches: ({ from: number; before: number; kept: readonly (readonly [number, number, number])[]; changed: readonly (readonly [number, number | null])[] } | undefined)[];
}

/** Batch buffers whose numeric data the decoder already checked: every range came from a checked base or was checked as it arrived. */
export const checkedBatchData = new WeakSet<BatchBuffers>();

export interface LocalGeometry {
  id: string;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

export interface LocalDraw {
  geometry: LocalGeometry;
  transform: readonly number[];
}

/**
 * One part of a chunked scene (`superspec_model::updates::chunks`) with its own geometry and the records of its meshes, in
 * its own ranges. A chunk kept from the base is the base's very record, so `geometry` (an identity token) tells a renderer
 * that its meshes' data did not change; source moves give a new record with the same token.
 */
export interface PacketChunk {
  key: string; serial: number;
  meshes: readonly SceneMesh[]; vertexCount: number; indexCount: number;
  positions: Float32Array; normals: Float32Array; uvs: Float32Array; colors: Float32Array; indices: Uint32Array;
  colliders: readonly string[]; decals: readonly string[];
  meshTangents?: Record<string, number[][]>; meshAttributes?: MeshAttributeLayout; attributes: MeshAttributes;
  geometryLods: readonly GeometryLodGroup[]; assemblyLods: readonly AssemblyLodGroup[];
  /** Local draws by mesh identity. */
  draws: ReadonlyMap<string, LocalDraw>;
  /** The materials its meshes name. */
  materials: ReadonlySet<string>;
  geometry: object;
  /** Its records in the scene's ranges, for the place it last sat at. */
  placed?: { vertexBase: number; indexBase: number; meshes: readonly SceneMesh[] };
}

export interface PacketChunks {
  list: readonly PacketChunk[];
  /** Where each chunk's vertices and indices start in the scene's ranges. */
  vertexBases: readonly number[]; indexBases: readonly number[];
  /** The compact update of everything but the chunks, as decoded against the base's tail. */
  tail: ScenePacket;
  /** Each versioned section's version and value. */
  sections: Readonly<Record<string, readonly [number, unknown]>>;
  /** The keys of chunks whose records arrived or moved in this update. */
  changed: ReadonlySet<string>;
  /** The findings (diagnostics, reviews) and the architecture context are still the base's: a settle update for this
   * revision brings its own. */
  settling?: boolean;
}

/** Checks metadata and allocation limits before decoding either complete packets or updates. */
export function validateManifestHeader(manifest: Manifest): void {
  if (manifest.schemaVersion !== SCENE_SCHEMA_VERSION || manifest.units !== "meters" || manifest.axes !== "right-handed-z-up"
    || !["not-run", "checked"].includes(manifest.geometryValidation) || !["not-run", "sampled"].includes(manifest.navigationValidation)
    || typeof manifest.success !== "boolean" || typeof manifest.id !== "string" || typeof manifest.name !== "string"
    || !integer(manifest.revision) || !integer(manifest.vertexCount) || !integer(manifest.indexCount)
    || !Array.isArray(manifest.meshes) || !Array.isArray(manifest.materials) || !Array.isArray(manifest.colliders)
    || !integer(manifest.assetByteCount) || !Array.isArray(manifest.assets)
    || !Array.isArray(manifest.diagnostics)) throw new Error("Unsupported scene manifest.");
  if (manifest.vertexCount > MAX_PREVIEW_VERTICES || manifest.indexCount > MAX_PREVIEW_INDICES || manifest.assetByteCount > MAX_SCENE_IMAGE_BYTES
    || manifest.meshes.length > MAX_PREVIEW_MESHES || manifest.assets.length > MAX_SCENE_IMAGES) throw new Error("Scene exceeds preview allocation limits.");
  const counts = manifest.batchCounts;
  if ((manifest.batches !== undefined && !Array.isArray(manifest.batches)) || Boolean(manifest.batches?.length) !== (counts !== undefined)
    || (counts !== undefined && (![counts.vertices, counts.indices, counts.instances, counts.values, counts.tints].every(integer)
      || manifest.batches!.length > MAX_BATCHES || counts.vertices > MAX_BATCH_VERTICES || counts.indices > MAX_BATCH_INDICES || counts.instances > MAX_INSTANCES
      || counts.values > counts.instances || counts.tints > counts.instances
      || (counts.attributes !== undefined && (!integer(counts.attributes) || counts.attributes > MAX_BATCH_ATTRIBUTE_FLOATS))))) throw new Error("Unsupported scene batches.");
}

/** Rejects malformed or unsupported packets before any renderer allocations. */
export function decodePacket(buffer: ArrayBuffer, layout?: "rust"): ScenePacket {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0, false) !== SCENE_MAGIC) throw new Error("Invalid scene packet header.");
  const jsonLength = view.getUint32(4, true);
  if (jsonLength % 4 || jsonLength > buffer.byteLength - 8) throw new Error("Invalid manifest length.");
  const manifest: Manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 8, jsonLength)));
  if (manifest.schemaVersion !== SCENE_SCHEMA_VERSION) throw Error("Unsupported scene manifest.");
  if (layout !== "rust") validateManifestHeader(manifest);
  const payload = 8 + jsonLength;
  const batchBytes = batchByteLength(manifest.batchCounts);
  const meshInputBytes = meshAttributeWords(manifest) * Float32Array.BYTES_PER_ELEMENT;
  const meshBytes = (manifest.vertexCount * BATCH_VERTEX_FLOATS + manifest.indexCount) * Float32Array.BYTES_PER_ELEMENT;
  if (payload + meshBytes + meshInputBytes + batchBytes + manifest.assetByteCount !== buffer.byteLength) throw new Error("Scene buffer lengths do not match the manifest.");
  const positions = new Float32Array(manifest.vertexCount * 3);
  const normals = new Float32Array(manifest.vertexCount * 3);
  const uvs = new Float32Array(manifest.vertexCount * 2);
  const colors = new Float32Array(manifest.vertexCount * 3);
  const indices = new Uint32Array(manifest.indexCount);
  let batchOffset = payload;
  for (const channel of [positions, normals, uvs, colors, indices]) {
    copyPacketWords(view, batchOffset, channel);
    batchOffset += channel.byteLength;
  }
  const meshAttributes = meshInputBytes ? new Map(manifest.meshes.flatMap(mesh => {
    const inputs = readMeshAttributes(manifest, mesh, words => {
      const values = new Float32Array(words);
      copyPacketWords(view, batchOffset, values);
      batchOffset += values.byteLength;
      return values;
    });
    return inputs.length ? [[mesh.id, inputs] as const] : [];
  })) : undefined;
  // Mesh inputs and instanced batches lie between the indices and the assets.
  const batches = manifest.batchCounts ? readBatches(view, batchOffset, manifest.batchCounts) : undefined;
  const assets = new Uint8Array(buffer.slice(batchOffset + batchBytes));
  return validatePacketData({ manifest, positions, normals, uvs, colors, indices, assets, ...(batches ? { batches } : {}), ...(meshAttributes ? { meshAttributes } : {}) }, layout);
}

/** Validate a scene packet supplied as decoded arrays. */
export function validatePacket(packet: ScenePacket): ScenePacket {
  validateManifestHeader(packet.manifest);
  return validatePacketData(packet);
}

/** Validate the bindings and channels after transport layout admission. */
export function validatePacketData(packet: ScenePacket, layout?: "rust"): ScenePacket {
  const { manifest, positions, normals, uvs, colors, indices, assets } = packet;
  if (positions.length !== manifest.vertexCount * 3 || normals.length !== positions.length || uvs.length !== manifest.vertexCount * 2
    || colors.length !== positions.length || indices.length !== manifest.indexCount || assets.length !== manifest.assetByteCount) throw new Error("Scene arrays do not match their manifest.");
  if (!finiteChannel(positions) || !finiteChannel(normals)) throw new Error("Nonfinite mesh data.");
  if (!finiteChannel(uvs)) throw new Error("Nonfinite UV data.");
  if (!finiteChannel(colors, true)) throw new Error("Invalid linear vertex color.");
  validateMeshAttributes(manifest, packet.meshAttributes);
  const assetIds = new Set<string>();
  let assetEnd = 0;
  for (const asset of manifest.assets) {
    if (typeof asset.id !== "string" || assetIds.has(asset.id) || !["image/png", "image/jpeg", "image/ktx2"].includes(asset.mime)
      || asset.byteStart !== assetEnd || !integer(asset.byteLength) || asset.byteLength === 0
      || assetEnd + asset.byteLength > assets.length) throw new Error("Invalid asset range or identity.");
    assetEnd += asset.byteLength; assetIds.add(asset.id);
  }
  if (assetEnd !== assets.length) throw new Error("Incomplete asset ranges.");
  const materialIds = new Set<string>();
  const checkMaterial = (material: SceneMaterial, ids: Set<string>, nested = false): void => {
    if (!material || typeof material !== "object" || typeof material.id !== "string" || nested && !material.id || ids.has(material.id) || !/^#[0-9a-f]{6}$/i.test(material.color)
      || !factor(material.roughness) || !factor(material.metalness)) throw new Error("Invalid material.");
    if (!Number.isFinite(material.repeat) || material.repeat <= 0
      || !validTextureSamplers(material.textureSamplers, material)
      || [material.texture, material.normalTexture, material.metallicRoughnessTexture, material.heightTexture, material.emissiveTexture ?? null, material.occlusionTexture ?? null].some(id => id !== null && !assetIds.has(id))
      || (material.occlusionStrength != null && !factor(material.occlusionStrength))
      || (material.alphaMode != null && !["OPAQUE", "MASK", "BLEND"].includes(material.alphaMode))
      || (material.doubleSided != null && typeof material.doubleSided !== "boolean")
      || (material.castsShadow !== undefined && typeof material.castsShadow !== "boolean")
      || (material.shadowOnly !== undefined && typeof material.shadowOnly !== "boolean")
      || (material.faces !== undefined && !["flipped", "shared"].includes(material.faces?.normal))
      || (material.coverage !== undefined && !validCoverage(material))
      || (material.bounce !== undefined && !["full", "coarse", "smooth"].includes(material.bounce))
      || (material.outline !== undefined && typeof material.outline !== "boolean")
      || (material.baseColorFactor != null && (material.baseColorFactor.length !== 3 || !material.baseColorFactor.every(factor)))
      || (material.emissiveFactor != null && (material.emissiveFactor.length !== 3 || !material.emissiveFactor.every(value => Number.isFinite(value) && value >= 0)))
      || (material.emissive !== null && !/^#[0-9a-f]{6}$/i.test(material.emissive))
      || [material.emissiveStrength, material.normalScale, material.heightScale].some(v => v !== null && (!Number.isFinite(v) || v < 0))
      || (material.heightOffset !== null && !Number.isFinite(material.heightOffset))
      || (material.opacity !== null && !factor(material.opacity))
      || (material.alphaCutoff !== null && (material.alphaMode != null ? !Number.isFinite(material.alphaCutoff) || material.alphaCutoff < 0 : !factor(material.alphaCutoff) || material.alphaCutoff === 0 || material.alphaCutoff === 1))) throw new Error("Invalid material channels.");
    if ((material.shading != null && !["lit", "painted"].includes(material.shading))
      || (material.program != null && (material.program.version !== 1 || typeof material.program.source !== "string"
        || !material.program.source.includes("void ms_evaluate()") || typeof material.program.painted !== "string"
        || !Array.isArray(material.program.uniforms) || !material.program.uniforms.every(uniform => Array.isArray(uniform.value) && uniform.value.every(Number.isFinite))
        || !Array.isArray(material.program.inputs)))) throw new Error("Invalid material program.");
    ids.add(material.id);
    if (material.lods !== undefined) {
      if (!Array.isArray(material.lods) || material.lods.length > MAX_MATERIAL_LOD_ALTERNATIVES || nested && material.lods.length)
        throw new Error(`Invalid material LOD list for ${material.id}.`);
      const alternatives = new Set([material.id]); let coverage = 1, distance = 0;
      const hasCoverage = material.lods[0]?.screenCoverage !== undefined;
      const hasDistance = material.lods[0]?.distance !== undefined;
      for (const level of material.lods) {
        if (!level || typeof level !== "object" || (level.screenCoverage !== undefined) !== hasCoverage
            || (level.distance !== undefined) !== hasDistance
            || level.screenCoverage !== undefined && !(level.screenCoverage > 0 && level.screenCoverage < coverage)
            || level.distance !== undefined && !(Number.isFinite(level.distance) && level.distance > distance && level.distance <= 1e6))
          throw new Error(`Invalid material LOD thresholds for ${material.id}.`);
        coverage = level.screenCoverage ?? coverage;
        distance = level.distance ?? distance;
        checkMaterial(level.material, alternatives, true);
      }
    }
  };
  for (const material of manifest.materials) checkMaterial(material, materialIds);
  const meshIds = new Set<string>();
  let vertices = 0, elements = 0;
  for (const mesh of manifest.meshes) {
    if (typeof mesh.id !== "string" || meshIds.has(mesh.id) || typeof mesh.objectId !== "string" || !mesh.objectId || typeof mesh.visible !== "boolean"
      || (mesh.worldSpecOutline !== undefined && typeof mesh.worldSpecOutline !== "boolean")
      || !location(mesh.source) || !integer(mesh.vertexCount) || !integer(mesh.indexCount)
      || mesh.vertexStart !== vertices || mesh.indexStart !== elements || mesh.indexCount % 3
      || vertices + mesh.vertexCount > manifest.vertexCount || elements + mesh.indexCount > manifest.indexCount
      || (mesh.material !== null && !materialIds.has(mesh.material))
      || !Array.isArray(mesh.bounds) || mesh.bounds.length !== 2
      || mesh.bounds.some(point => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) throw new Error("Invalid mesh range or identity.");
    for (let i = elements; i < elements + mesh.indexCount; i++) {
      if (indices[i] >= mesh.vertexCount) throw new Error("Mesh index exceeds its vertex range.");
    }
    vertices += mesh.vertexCount; elements += mesh.indexCount; meshIds.add(mesh.id);
  }
  if (vertices !== manifest.vertexCount || elements !== manifest.indexCount
    || manifest.colliders.some(id => !meshIds.has(id)) || new Set(manifest.colliders).size !== manifest.colliders.length
    || (!manifest.success && (vertices !== 0 || elements !== 0 || manifest.diagnostics.length === 0))) throw new Error("Incomplete scene manifest.");
  validateBatches(packet, meshIds, materialIds);
  if (layout !== "rust") validateGeometryLods(manifest);
  if (manifest.meshTangents !== undefined) {
    if (!manifest.meshTangents || typeof manifest.meshTangents !== "object" || Array.isArray(manifest.meshTangents)) throw new Error("Invalid tangent metadata.");
    const counts = new Map(manifest.meshes.map(mesh => [mesh.id, mesh.vertexCount]));
    for (const [id, tangents] of Object.entries(manifest.meshTangents)) {
      if (!Array.isArray(tangents) || tangents.length !== counts.get(id)
        || tangents.some(tangent => !Array.isArray(tangent) || tangent.length !== 4 || !tangent.every(Number.isFinite)
          || Math.abs(tangent[3]) !== 1 || Math.hypot(tangent[0], tangent[1], tangent[2]) < 1e-10)) throw new Error("Invalid authored tangent basis.");
    }
  }
  for (const diagnostic of manifest.diagnostics) {
    if (typeof diagnostic.code !== "string" || typeof diagnostic.message !== "string" || !location(diagnostic.source)
      || !Array.isArray(diagnostic.objects) || !diagnostic.objects.every(id => typeof id === "string")) throw new Error("Invalid source diagnostic.");
  }
  return packet;
}

/** Batch records and buffers must agree as `superspec_model::batches::check` requires, with valid placements. */
function validateBatches(packet: ScenePacket, meshIds: ReadonlySet<string>, materialIds: ReadonlySet<string>): void {
  const { manifest, batches } = packet;
  const counts = manifest.batchCounts;
  if (manifest.batchPlacementOwners !== undefined) {
    const owners = manifest.batchPlacementOwners;
    if (!owners || typeof owners !== "object" || Array.isArray(owners)) throw new Error("Invalid batch placement owners.");
    const used = new Set<string>();
    for (const b of manifest.batches ?? []) {
      if (!b.template || !Object.hasOwn(owners, b.objectId)) continue;
      const list = owners[b.objectId];
      if (!Array.isArray(list) || list.length !== b.instanceCount) throw new Error("Invalid batch placement owners.");
      if (!used.has(b.objectId) && (list.some(id => typeof id !== "string" || !id) || new Set(list).size !== list.length))
        throw new Error("Invalid batch placement owners.");
      used.add(b.objectId);
    }
    if (used.size !== Object.keys(owners).length) throw new Error("Unknown template batch placement owner.");
  }
  if (!counts) { if (batches) throw new Error("Scene batch data has no manifest."); return; }
  if (!batches || batches.positions.length !== counts.vertices * 3 || batches.normals.length !== counts.vertices * 3
    || batches.uvs.length !== counts.vertices * 2 || batches.colors.length !== counts.vertices * 3 || batches.indices.length !== counts.indices
    || batches.placements.length !== counts.instances * PLACEMENT_FLOATS || batches.values.length !== counts.values * 4
    || batches.tints.length !== counts.tints * 3 || batches.attributes.length !== (counts.attributes ?? 0)) throw new Error("Scene batch arrays do not match their manifest.");
  const checked = checkedBatchData.has(batches);
  if (!checked && (![batches.positions, batches.normals, batches.uvs, batches.placements, batches.values, batches.attributes].every(channel => finiteChannel(channel))
    || !finiteChannel(batches.colors, true) || !finiteChannel(batches.tints, true))) throw new Error("Invalid batch numeric data.");
  let vertices = 0, elements = 0, instances = 0, values = 0, tints = 0, named = 0, previous: string | undefined;
  const bounds = (value: unknown): boolean => Array.isArray(value) && value.length === 2
    && value.every(point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite));
  // A batch may name the stored mesh of an earlier batch with the same artifact (`superspec_model::batches::check`).
  const stored = new Map<string, string>();
  const meshRanges = (batch: SceneBatch) => JSON.stringify([batch.vertexStart, batch.vertexCount, batch.indexStart, batch.indexCount,
    (batch.attributes ?? []).filter(attribute => attribute.domain === "vertex").map(a => [a.name, a.components, a.start])]);
  for (const batch of manifest.batches!) {
    const shared = typeof batch.meshArtifactId === "string" && stored.get(batch.meshArtifactId) === meshRanges(batch);
    if (typeof batch.id !== "string" || !batch.id || meshIds.has(batch.id) || (previous !== undefined && !(previous < batch.id))
      || (batch.worldSpecOutline !== undefined && typeof batch.worldSpecOutline !== "boolean")
      || typeof batch.objectId !== "string" || !batch.objectId || typeof batch.visible !== "boolean" || !location(batch.source)
      || !["none", "instances"].includes(batch.collision) || (batch.material !== null && !materialIds.has(batch.material))
      || (batch.template !== undefined && (typeof batch.template !== "string" || !batch.template))
      || (!shared && (batch.vertexStart !== vertices || batch.indexStart !== elements
        || vertices + batch.vertexCount > counts.vertices || elements + batch.indexCount > counts.indices))
      || batch.instanceStart !== instances
      || !integer(batch.vertexCount) || !integer(batch.indexCount) || !integer(batch.instanceCount)
      || batch.vertexCount === 0 || batch.indexCount === 0 || batch.indexCount % 3 || batch.instanceCount === 0
      || instances + batch.instanceCount > counts.instances
      || (batch.valueStart !== undefined && batch.valueStart !== values) || (batch.tintStart !== undefined && batch.tintStart !== tints)
      || !bounds(batch.localBounds) || !bounds(batch.bounds)) throw new Error("Invalid batch range or identity.");
    if (batch.foliage !== undefined && !validFoliage(batch.foliage)) throw new Error("Invalid batch foliage look.");
    if (batch.attributes !== undefined && (!Array.isArray(batch.attributes) || batch.attributes.length > 24)) throw new Error("Invalid batch attributes.");
    if (batch.foliageWind !== undefined && (!validFoliageWind(batch.foliageWind)
      || !batchAttributeRecord(batch, {name: "windBend", domain: "vertex", components: 1})
      || !batchAttributeRecord(batch, {name: "windPhase", domain: "vertex", components: 1})
      || !batchAttributeRecord(batch, {name: "windPivot", domain: "vertex", components: 3})))
      throw new Error("Invalid portable batch wind.");
    if (!shared && !checked) for (let i = elements; i < elements + batch.indexCount; i++) if (batches.indices[i] >= batch.vertexCount) throw new Error("Batch index exceeds its mesh.");
    if (!checked) for (let i = instances; i < instances + batch.instanceCount; i++) {
      if (!validPlacement(batches.placements, i * PLACEMENT_FLOATS)) throw new Error("Invalid batch placement.");
    }
    const names = new Set<string>();
    for (const attribute of batch.attributes ?? []) {
      const key = `${attribute.domain}:${attribute.name}`;
      if (typeof attribute.name !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(attribute.name) || names.has(key)
        || !["instance", "vertex"].includes(attribute.domain) || ![1, 3].includes(attribute.components)) throw new Error("Invalid batch attributes.");
      names.add(key);
      // A shared mesh's vertex attributes were checked with the batch that stored it.
      if (shared && attribute.domain === "vertex") continue;
      if (attribute.start !== named) throw new Error("Invalid batch attributes.");
      named += attribute.components * (attribute.domain === "instance" ? batch.instanceCount : batch.vertexCount);
    }
    previous = batch.id;
    if (!shared) {
      vertices += batch.vertexCount; elements += batch.indexCount;
      if (typeof batch.meshArtifactId === "string" && !stored.has(batch.meshArtifactId)) stored.set(batch.meshArtifactId, meshRanges(batch));
    }
    instances += batch.instanceCount;
    if (batch.valueStart !== undefined) values += batch.instanceCount;
    if (batch.tintStart !== undefined) tints += batch.instanceCount;
  }
  if (vertices !== counts.vertices || elements !== counts.indices || instances !== counts.instances || values !== counts.values || tints !== counts.tints || named !== (counts.attributes ?? 0)) throw new Error("Batch records do not cover their buffers.");
}

/** A placement at float `at`: a unit rotation and a positive scale (its translation is checked as a finite channel). */
export function validPlacement(p: Float32Array, at: number): boolean {
  return Math.abs(Math.hypot(p[at + 3], p[at + 4], p[at + 5], p[at + 6]) - 1) <= 1e-3 && p[at + 7] > 0 && p[at + 8] > 0 && p[at + 9] > 0;
}

export function finiteChannel(values: Float32Array, nonnegative = false): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i]) || (nonnegative && values[i] < 0)) return false;
  return true;
}

/** Counts and revisions are unsigned, exactly representable integers. */
function integer(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }
/** PBR factors must be finite and normalized. */
function factor(value: number): boolean { return Number.isFinite(value) && value >= 0 && value <= 1; }

/** A grazing fade has angles in [0, 90] degrees at least 0.1 apart and needs masked coverage. */
function validCoverage({ coverage, alphaMode, alphaCutoff }: SceneMaterial): boolean {
  if (typeof coverage !== "object" || coverage === null) return false;
  const { alphaToCoverage, grazingFade: fade } = coverage;
  return (alphaToCoverage === undefined || typeof alphaToCoverage === "boolean")
    && (fade === undefined || Array.isArray(fade) && fade.length === 2 && fade.every(angle => typeof angle === "number")
      && 0 <= fade[0] && fade[0] + .1 <= fade[1] && fade[1] <= 90 && (alphaMode == null || alphaMode === "MASK") && alphaCutoff !== 0);
}
/** Source offsets are UTF-16, while line and column numbers start at one. */
function location(value: SourceLocation): boolean {
  return !!value && integer(value.line) && value.line > 0 && integer(value.column) && value.column > 0
    && integer(value.offset) && (value.end === undefined || (integer(value.end) && value.end >= value.offset));
}
