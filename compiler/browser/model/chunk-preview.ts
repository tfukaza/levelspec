import { copyPacketWords, type LocalDraw, type LocalGeometry, type Manifest, type PacketChunk, type PacketChunks,
  type SceneMesh, type ScenePacket, type SourceLocation } from "./packet.ts";
import { MAX_PREVIEW_INDICES, MAX_PREVIEW_MESHES, MAX_PREVIEW_VERTICES } from "./limits.ts";
import { type MeshAttribute, meshAttributeWords, readMeshAttributes, validateMeshAttributes } from "./mesh-attributes.ts";
import { validateGeometryLods } from "./geometry-lods.ts";
import { applyChange, type Change } from "./compact-preview.ts";

/** `superspec_model::updates::chunks`: a kept scene's parts, each sent only when it was built again. */
export const CHUNKED_UPDATE_MAGIC = 0x4c535533;

type SourceKey = [number, number, number, number | null];
type Kept = [string, number, [SourceKey, SourceLocation][]];
interface Sent {
  key: string; serial: number; vertexCount: number; indexCount: number;
  meshes: SceneMesh[]; colliders: string[]; decals?: string[];
  meshTangents?: Record<string, number[][]>; meshAttributes?: Manifest["meshAttributes"];
  geometryLods?: Manifest["geometryLods"]; assemblyLods?: Manifest["assemblyLods"];
  placements?: [number, string, number[]][];
}
type Versioned = [number] | [number, unknown];
interface Header {
  baseRevision: number | null; revision: number;
  chunks: (Kept | Sent)[];
  sections: Record<string, Versioned>;
  resources: [string, number, number][];
  geometryBytes: number; resourceBytes: number;
  /** The findings and context are the base's until a settle update for this revision. */
  settling?: boolean;
  /** A settle update: no compact update follows, the tail is the base's. */
  keptTail?: boolean;
}

/** The manifest fields each versioned section fills, by section name. */
const SECTION_FIELDS = {
  diagnostics: "diagnostics", reviews: "reviews", openings: "openings", architecture: "architecture",
  gameObjects: "gameObjects", signPlans: "signPlans", groundPlans: "groundPlans", renderVisibility: "renderVisibility",
} as const;

const OMITTED_EMPTY = new Set(["reviews", "signPlans", "groundPlans", "renderVisibility"]);

function integer(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) >= 0; }
function location(value: SourceLocation): boolean {
  return !!value && integer(value.line) && value.line > 0 && integer(value.column) && value.column > 0
    && integer(value.offset) && (value.end === undefined || value.end === null || (integer(value.end) && value.end >= value.offset));
}
function finite(values: Float32Array, nonnegative = false): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i]) || (nonnegative && values[i] < 0)) return false;
  return true;
}

/** Checks one arriving chunk as `validatePacketData` checks a whole scene's meshes, in the chunk's own ranges. */
function validateChunk(chunk: PacketChunk): void {
  const { meshes, positions, normals, uvs, colors, indices } = chunk;
  if (!finite(positions) || !finite(normals)) throw Error(`Nonfinite mesh data in ${chunk.key}.`);
  if (!finite(uvs)) throw Error(`Nonfinite UV data in ${chunk.key}.`);
  if (!finite(colors, true)) throw Error(`Invalid linear vertex color in ${chunk.key}.`);
  const ids = new Set<string>();
  let vertices = 0, elements = 0;
  for (const mesh of meshes) {
    if (!mesh || typeof mesh.id !== "string" || ids.has(mesh.id) || typeof mesh.objectId !== "string" || !mesh.objectId || typeof mesh.visible !== "boolean"
      || (mesh.worldSpecOutline !== undefined && typeof mesh.worldSpecOutline !== "boolean")
      || !location(mesh.source) || !integer(mesh.vertexCount) || !integer(mesh.indexCount)
      || mesh.vertexStart !== vertices || mesh.indexStart !== elements || mesh.indexCount % 3
      || vertices + mesh.vertexCount > chunk.vertexCount || elements + mesh.indexCount > chunk.indexCount
      || (mesh.material !== null && typeof mesh.material !== "string")
      || !Array.isArray(mesh.bounds) || mesh.bounds.length !== 2
      || mesh.bounds.some(point => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) throw Error(`Invalid mesh range or identity in ${chunk.key}.`);
    for (let i = elements; i < elements + mesh.indexCount; i++) if (indices[i] >= mesh.vertexCount) throw Error("Mesh index exceeds its vertex range.");
    vertices += mesh.vertexCount; elements += mesh.indexCount; ids.add(mesh.id);
  }
  if (vertices !== chunk.vertexCount || elements !== chunk.indexCount) throw Error(`Incomplete chunk ${chunk.key}.`);
  if (!Array.isArray(chunk.colliders) || chunk.colliders.some(id => !ids.has(id)) || new Set(chunk.colliders).size !== chunk.colliders.length
    || !Array.isArray(chunk.decals) || chunk.decals.some(id => !ids.has(id))) throw Error(`Invalid colliders or decals in ${chunk.key}.`);
  if (chunk.meshTangents !== undefined) {
    const counts = new Map(meshes.map(mesh => [mesh.id, mesh.vertexCount]));
    if (!chunk.meshTangents || typeof chunk.meshTangents !== "object" || Array.isArray(chunk.meshTangents)) throw Error("Invalid tangent metadata.");
    for (const [id, tangents] of Object.entries(chunk.meshTangents)) {
      if (!Array.isArray(tangents) || tangents.length !== counts.get(id)
        || tangents.some(tangent => !Array.isArray(tangent) || tangent.length !== 4 || !tangent.every(Number.isFinite)
          || Math.abs(tangent[3]) !== 1 || Math.hypot(tangent[0], tangent[1], tangent[2]) < 1e-10)) throw Error("Invalid authored tangent basis.");
    }
  }
}

/** Moves a kept chunk's source ranges (`chunks.rs` `Moves`), keeping its geometry and everything else. */
function moved(chunk: PacketChunk, moves: [SourceKey, SourceLocation][]): PacketChunk {
  if (!Array.isArray(moves)) throw Error("Invalid chunk source moves.");
  if (!moves.length) return chunk;
  const sources = new Map<string, SourceLocation>();
  for (const move of moves) {
    if (!Array.isArray(move) || !Array.isArray(move[0]) || !location(move[1])) throw Error("Invalid chunk source move.");
    sources.set(move[0].join("/"), move[1]);
  }
  const used = new Set<string>();
  const meshes = chunk.meshes.map(mesh => {
    const s = mesh.source, key = [s.offset, s.line, s.column, s.end ?? null].join("/"), to = sources.get(key);
    if (!to) return mesh;
    used.add(key);
    return { ...mesh, source: to };
  });
  // A move names a range the chunk holds; any other means the client and host disagree about the chunk.
  if (used.size !== sources.size) throw Error("Unmatched chunk source move.");
  return { ...chunk, meshes, placed: undefined };
}

/** The chunk's records in the scene's ranges, kept on the chunk while it sits at the same place. */
function placed(chunk: PacketChunk, vertexBase: number, indexBase: number): readonly SceneMesh[] {
  const at = chunk.placed;
  if (at && at.vertexBase === vertexBase && at.indexBase === indexBase) return at.meshes;
  const meshes = vertexBase === 0 && indexBase === 0 ? chunk.meshes
    : chunk.meshes.map(mesh => ({ ...mesh, vertexStart: mesh.vertexStart + vertexBase, indexStart: mesh.indexStart + indexBase }));
  chunk.placed = { vertexBase, indexBase, meshes };
  return meshes;
}

/**
 * Decodes a chunked update (`superspec_model::updates::chunks`) against the last accepted packet. Only the chunks that
 * arrive are read and checked; a kept chunk is the very record (and geometry) of the base, so a renderer can keep its
 * meshes by identity. The scene-wide arrays are joined only if something reads them (`ScenePacket.positions` and the
 * other channels are lazy here). `decodeTail` decodes the compact update of everything else against the base's tail.
 */
export function decodeChunked(buffer: ArrayBuffer, prior: ScenePacket | undefined,
  decodeTail: (bytes: ArrayBuffer, base: ScenePacket | undefined) => ScenePacket, baseError: () => Error): ScenePacket {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8 || view.getUint32(0) !== CHUNKED_UPDATE_MAGIC) throw Error("Invalid chunked update header.");
  const size = view.getUint32(4, true);
  if (size % 4 || size > buffer.byteLength - 8) throw Error("Invalid chunked update metadata length.");
  const header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 8, size))) as Header;
  if (!header || !Array.isArray(header.chunks) || header.chunks.length > MAX_PREVIEW_MESHES || !header.sections || typeof header.sections !== "object"
    || !Array.isArray(header.resources) || !integer(header.geometryBytes) || !integer(header.resourceBytes)
    || (header.settling !== undefined && typeof header.settling !== "boolean")
    || (header.keptTail !== undefined && typeof header.keptTail !== "boolean")) throw Error("Invalid chunked update.");
  const base = header.baseRevision === null ? undefined : prior?.chunks;
  if (header.baseRevision !== null && (!Number.isSafeInteger(header.baseRevision) || !base || prior!.manifest.revision !== header.baseRevision)) throw baseError();
  const geometryStart = 8 + size, resourceStart = geometryStart + header.geometryBytes, tailStart = resourceStart + header.resourceBytes;
  // A settle update keeps the base's tail and sends nothing after its header.
  if (header.keptTail && (!base || header.revision !== header.baseRevision || tailStart !== buffer.byteLength
    || header.chunks.length !== base.list.length || header.chunks.some(entry => !Array.isArray(entry)))) throw Error("Invalid settle update.");
  // Only an update that waits for its findings is settled; any other base is another lineage.
  if (header.keptTail && !base!.settling) throw baseError();
  if (!header.keptTail && tailStart + 8 > buffer.byteLength) throw Error("Chunked update payload is incomplete.");
  const tail = header.keptTail ? base!.tail : decodeTail(buffer.slice(tailStart), base?.tail);
  const tailManifest = tail.manifest;
  if (tailManifest.meshes.length || tailManifest.vertexCount || tailManifest.indexCount) throw Error("A chunked update's tail has meshes of its own.");

  // Local draw resources: the base's live ones, and those that arrive.
  const resources = new Map<string, LocalGeometry>();
  for (const draw of base ? prior!.localDraws?.values() ?? [] : []) resources.set(draw.geometry.id, draw.geometry);
  let cursor = resourceStart;
  const words = (count: number, index = false) => {
    if (cursor + count * 4 > tailStart) throw Error("Local geometry exceeds its payload.");
    const values = index ? new Uint32Array(count) : new Float32Array(count);
    copyPacketWords(view, cursor, values);
    cursor += count * 4;
    return values;
  };
  for (const resource of header.resources) {
    const [id, vertices, indices] = Array.isArray(resource) ? resource : [];
    if (typeof id !== "string" || !id || id.length > 4096 || resources.has(id) || !integer(vertices) || vertices < 1
      || !integer(indices) || indices < 3 || indices % 3 || vertices > MAX_PREVIEW_VERTICES || indices > MAX_PREVIEW_INDICES) throw Error("Invalid local geometry resource.");
    const positions = words(vertices * 3) as Float32Array, normals = words(vertices * 3) as Float32Array;
    const uvs = words(vertices * 2) as Float32Array, colors = words(vertices * 3) as Float32Array, elements = words(indices, true) as Uint32Array;
    if (!finite(positions) || !finite(normals) || !finite(uvs) || !finite(colors, true) || elements.some(index => index >= vertices)) throw Error("Invalid local geometry channels.");
    resources.set(id, { id, positions, normals, uvs, colors, indices: elements });
  }
  if (cursor !== tailStart) throw Error("Local geometry does not fill its payload.");

  // Chunks in scene order: kept ones from the base, the rest from the payload.
  const held = new Map(base?.list.map(chunk => [chunk.key, chunk]));
  const list: PacketChunk[] = [];
  const changed = new Set<string>();
  const keys = new Set<string>();
  cursor = geometryStart;
  const read = <T extends Float32Array | Uint32Array>(target: T): T => {
    if (cursor + target.length * 4 > resourceStart) throw Error("Chunk geometry exceeds its payload.");
    copyPacketWords(view, cursor, target);
    cursor += target.byteLength;
    return target;
  };
  for (const entry of header.chunks) {
    if (Array.isArray(entry)) {
      const [key, serial, moves] = entry;
      const known = held.get(key);
      if (!known || known.serial !== serial || keys.has(key)) throw baseError();
      const chunk = moved(known, moves);
      if (chunk !== known) changed.add(key);
      keys.add(key);
      list.push(chunk);
      continue;
    }
    const sent = entry;
    if (!sent || typeof sent.key !== "string" || keys.has(sent.key) || !integer(sent.serial) || !integer(sent.vertexCount) || !integer(sent.indexCount)
      || !Array.isArray(sent.meshes) || sent.meshes.length > MAX_PREVIEW_MESHES || sent.vertexCount > MAX_PREVIEW_VERTICES || sent.indexCount > MAX_PREVIEW_INDICES) throw Error("Invalid chunk.");
    const n = sent.vertexCount;
    const chunk: PacketChunk = {
      key: sent.key, serial: sent.serial, meshes: sent.meshes, vertexCount: n, indexCount: sent.indexCount,
      positions: read(new Float32Array(n * 3)), normals: read(new Float32Array(n * 3)), uvs: read(new Float32Array(n * 2)),
      colors: read(new Float32Array(n * 3)), indices: read(new Uint32Array(sent.indexCount)),
      colliders: sent.colliders, decals: sent.decals ?? [], meshTangents: sent.meshTangents, meshAttributes: sent.meshAttributes,
      attributes: new Map(), geometryLods: sent.geometryLods ?? [], assemblyLods: sent.assemblyLods ?? [],
      draws: new Map(), materials: new Set(), geometry: {},
    };
    validateChunk(chunk);
    // Named inputs follow the indices, mesh by mesh, as the chunk's layout names them.
    const layout = { meshes: chunk.meshes, meshAttributes: chunk.meshAttributes } as Manifest;
    meshAttributeWords(layout);
    for (const mesh of chunk.meshes) {
      const inputs: MeshAttribute[] = readMeshAttributes(layout, mesh, count => read(new Float32Array(count)));
      if (inputs.length) (chunk.attributes as Map<string, readonly MeshAttribute[]>).set(mesh.id, inputs);
    }
    validateMeshAttributes(layout, chunk.attributes);
    const colliders = new Set(chunk.colliders);
    const draws = chunk.draws as Map<string, LocalDraw>;
    let last = -1;
    for (const placement of sent.placements ?? []) {
      const [index, id, transform] = Array.isArray(placement) ? placement : [];
      const mesh = chunk.meshes[index as number], geometry = resources.get(id as string);
      if (!integer(index) || index <= last || !mesh || !geometry || !Array.isArray(transform) || transform.length !== 16 || !transform.every(Number.isFinite)
        || transform[3] !== 0 || transform[7] !== 0 || transform[11] !== 0 || transform[15] !== 1
        || !mesh.visible || mesh.vertexCount !== 0 || mesh.indexCount !== 0 || colliders.has(mesh.id) || mesh.meshArtifactId !== id) throw Error("Invalid local placement.");
      last = index;
      draws.set(mesh.id, { geometry, transform });
    }
    for (const mesh of chunk.meshes) {
      if (mesh.visible && mesh.meshArtifactId && mesh.vertexCount === 0 && mesh.indexCount === 0 && !draws.has(mesh.id)) throw Error("Missing local placement.");
      if (mesh.material !== null) (chunk.materials as Set<string>).add(mesh.material);
    }
    changed.add(chunk.key);
    keys.add(chunk.key);
    list.push(chunk);
  }
  if (cursor !== resourceStart) throw Error("Chunk geometry does not fill its payload.");

  // The scene's tables: chunk after chunk.
  const meshes: SceneMesh[] = [], colliders: string[] = [], decals: string[] = [];
  const vertexBases: number[] = [], indexBases: number[] = [];
  const meshTangents: Record<string, number[][]> = {}, meshAttributes: NonNullable<Manifest["meshAttributes"]> = {};
  const geometryLods: NonNullable<Manifest["geometryLods"]> = [], assemblyLods: NonNullable<Manifest["assemblyLods"]> = [];
  const inputs = new Map<string, readonly MeshAttribute[]>();
  const localDraws = new Map<string, LocalDraw>();
  const materialIds = new Set(tailManifest.materials.map(material => material.id));
  const ids = new Set<string>();
  let vertexCount = 0, indexCount = 0, tangents = false, named = false;
  for (const chunk of list) {
    vertexBases.push(vertexCount); indexBases.push(indexCount);
    for (const mesh of placed(chunk, vertexCount, indexCount)) {
      if (ids.has(mesh.id)) throw Error(`Chunks repeat mesh identity ${mesh.id}.`);
      ids.add(mesh.id);
      meshes.push(mesh);
    }
    for (const material of chunk.materials) if (!materialIds.has(material)) throw Error(`Chunk ${chunk.key} names unknown material ${material}.`);
    vertexCount += chunk.vertexCount; indexCount += chunk.indexCount;
    for (const id of chunk.colliders) colliders.push(id);
    for (const id of chunk.decals) decals.push(id);
    if (chunk.meshTangents) { tangents = true; Object.assign(meshTangents, chunk.meshTangents); }
    if (chunk.meshAttributes) { named = true; Object.assign(meshAttributes, chunk.meshAttributes); }
    for (const [id, values] of chunk.attributes) inputs.set(id, values);
    for (const group of chunk.geometryLods) geometryLods.push(group);
    for (const group of chunk.assemblyLods) assemblyLods.push(group);
    for (const [id, draw] of chunk.draws) localDraws.set(id, draw);
  }
  if (meshes.length > MAX_PREVIEW_MESHES || vertexCount > MAX_PREVIEW_VERTICES || indexCount > MAX_PREVIEW_INDICES) throw Error("Scene exceeds preview allocation limits.");
  // The tail was checked without the chunks' meshes: a batch must not share an identity with one of them.
  for (const batch of tailManifest.batches ?? []) if (ids.has(batch.id)) throw Error(`A batch repeats mesh identity ${batch.id}.`);
  let liveVertices = 0, liveIndices = 0;
  for (const geometry of new Set([...localDraws.values()].map(draw => draw.geometry))) {
    liveVertices += geometry.positions.length / 3;
    liveIndices += geometry.indices.length;
  }
  if (liveVertices + vertexCount > MAX_PREVIEW_VERTICES || liveIndices + indexCount > MAX_PREVIEW_INDICES) throw Error("Local geometry exceeds preview allocation limits.");

  // Versioned sections: `[version]` keeps the value the base holds at that version; `[version, value]` sends it.
  const sections: Record<string, [number, unknown]> = {};
  const manifest: Manifest = { ...tailManifest, meshes, colliders, vertexCount, indexCount };
  const record = manifest as unknown as Record<string, unknown>;
  for (const [name, field] of Object.entries(SECTION_FIELDS)) {
    const entry = header.sections[name];
    if (!Array.isArray(entry) || entry.length < 1 || entry.length > 2 || !integer(entry[0])) throw Error(`Invalid section ${name}.`);
    const [version, value] = entry;
    const known = base?.sections[name];
    let current: unknown;
    if (entry.length === 1) {
      // A version the base does not hold is another lineage of updates.
      if (!known || known[0] !== version) throw baseError();
      current = known[1];
    } else if (known && known[0] === version) throw Error(`Section ${name} repeats a version the base holds.`);
    else current = name === "architecture" ? applyChange(known?.[1], value as Change) : value;
    sections[name] = [version, current];
    // As a whole manifest has them: these four are left out while empty.
    const omitted = current === null || current === undefined || OMITTED_EMPTY.has(name)
      && (Array.isArray(current) ? !current.length : typeof current === "object" && !Object.keys(current as object).length);
    if (omitted) delete record[field];
    else record[field] = current;
  }
  if (!Array.isArray(manifest.diagnostics)) throw Error("Invalid source diagnostics.");
  for (const diagnostic of manifest.diagnostics) {
    if (typeof diagnostic.code !== "string" || typeof diagnostic.message !== "string" || !location(diagnostic.source)
      || !Array.isArray(diagnostic.objects) || !diagnostic.objects.every(id => typeof id === "string")) throw Error("Invalid source diagnostic.");
  }
  if (decals.length) manifest.decals = decals; else delete manifest.decals;
  if (tangents) manifest.meshTangents = meshTangents; else delete manifest.meshTangents;
  if (named) manifest.meshAttributes = meshAttributes; else delete manifest.meshAttributes;
  if (geometryLods.length) manifest.geometryLods = geometryLods; else delete manifest.geometryLods;
  if (assemblyLods.length) manifest.assemblyLods = assemblyLods; else delete manifest.assemblyLods;
  validateGeometryLods(manifest);

  const chunks: PacketChunks = { list, vertexBases, indexBases, tail, sections, changed, settling: header.settling === true };
  const packet: ScenePacket = { ...tail, manifest, chunks, localDraws, assetIdentities: tail.assetIdentities ?? new Map() };
  delete packet.retainedFrom;
  if (inputs.size) packet.meshAttributes = inputs; else delete packet.meshAttributes;
  // The scene-wide channels, joined on first read.
  const channel = <T extends Float32Array | Uint32Array>(name: "positions" | "normals" | "uvs" | "colors" | "indices", width: number, make: (n: number) => T) => {
    let joined: T | undefined;
    Object.defineProperty(packet, name, {
      enumerable: true, configurable: true,
      get: () => {
        if (!joined) {
          joined = make((name === "indices" ? indexCount : vertexCount) * width);
          list.forEach((chunk, i) => joined!.set(chunk[name], (name === "indices" ? indexBases[i] : vertexBases[i]) * width));
        }
        return joined;
      },
    });
  };
  channel("positions", 3, n => new Float32Array(n));
  channel("normals", 3, n => new Float32Array(n));
  channel("uvs", 2, n => new Float32Array(n));
  channel("colors", 3, n => new Float32Array(n));
  channel("indices", 1, n => new Uint32Array(n));
  return packet;
}

/** The chunk a scene mesh record belongs to and its record in the chunk's own ranges, for reading its geometry without
 * joining the scene's arrays. */
export function chunkOf(packet: ScenePacket, mesh: SceneMesh): { chunk: PacketChunk; vertexStart: number; indexStart: number } | undefined {
  const chunks = packet.chunks;
  if (!chunks) return undefined;
  const bases = chunks.vertexBases;
  // The last chunk that starts at or before the mesh and holds its whole range.
  let low = 0, high = bases.length - 1, found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (bases[mid] <= mesh.vertexStart) { found = mid; low = mid + 1; } else high = mid - 1;
  }
  for (let i = found; i >= 0; i--) {
    const chunk = chunks.list[i], vertexStart = mesh.vertexStart - bases[i], indexStart = mesh.indexStart - chunks.indexBases[i];
    if (vertexStart >= 0 && vertexStart + mesh.vertexCount <= chunk.vertexCount && indexStart >= 0 && indexStart + mesh.indexCount <= chunk.indexCount)
      return { chunk, vertexStart, indexStart };
    if (bases[i] < mesh.vertexStart) break;
  }
  return undefined;
}
