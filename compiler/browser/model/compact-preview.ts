import { copyPacketWords, type LocalDraw, type LocalGeometry, type Manifest, type SceneBatch, type SceneMesh,
  type ScenePacket, type SourceLocation } from "./packet.ts";
import { MAX_PREVIEW_INDICES, MAX_PREVIEW_MESHES, MAX_PREVIEW_VERTICES } from "./limits.ts";

export const COMPACT_UPDATE_MAGIC = 0x4c535532;

type SourceKey = [number, number, number, number | null];
export type Change = [0, unknown] | [1, Record<string, Change>] | [2, [number, Change][]]
  /** A list of another length: `[start, removed, inserted]`, the rows outside the span kept. */
  | [3, [number, number, unknown[]]];
type Placement = [string, number[]];
/** A base record by index with new ranges and, when it moved, its new source; or a whole record. */
type MeshRow = [number, number, number, SourceLocation | null] | SceneMesh;
type Ranges = [number, number, number, number | null, number | null];
/** `Kept` (four entries) or `Resized` (six: with a new instance count and bounds), or a whole record. */
type BatchRow = [number, Ranges, number[], SourceLocation | null] | [number, Ranges, number[], SourceLocation | null, number, SceneBatch["bounds"]] | SceneBatch;

/** Rebuilds a batch table whose identities moved (`compact.rs` `Row`). Ranges are checked later by `validatePacketData`. */
function batchRows(rows: BatchRow[], from: readonly SceneBatch[] | undefined): SceneBatch[] {
  if (!Array.isArray(rows) || !from) throw Error("Invalid batch rows.");
  return rows.map(row => {
    if (!Array.isArray(row)) return row;
    const [index, ranges, starts, source] = row;
    const old = from[index];
    if (!old || (row.length !== 4 && row.length !== 6) || !Array.isArray(ranges) || ranges.length !== 5 || !Array.isArray(starts)
      || starts.length !== (old.attributes?.length ?? 0)) throw Error("Invalid kept batch row.");
    const [vertexStart, indexStart, instanceStart, valueStart, tintStart] = ranges;
    if ((valueStart === null) !== (old.valueStart === undefined) || (tintStart === null) !== (old.tintStart === undefined)) throw Error("Invalid kept batch row.");
    const batch: SceneBatch = { ...old, vertexStart, indexStart, instanceStart, source: source ?? old.source };
    if (row.length === 6) { batch.instanceCount = row[4]; batch.bounds = row[5]; }
    if (valueStart !== null) batch.valueStart = valueStart;
    if (tintStart !== null) batch.tintStart = tintStart;
    if (old.attributes) batch.attributes = old.attributes.map((attribute, i) => ({ ...attribute, start: starts[i] }));
    return batch;
  });
}

/**
 * One batch's instance transport (`superspec_model::updates::rows`): `null` travels whole, `[base]` is the base batch's
 * instances, `[base, kept, changed]` copies runs `[new start, base start, count]` and reads each changed row
 * `[new index, replaced base index or null]` from the payload.
 */
export type BatchInstances = null | [number] | [number, [number, number, number][], [number, number | null][]];

export interface CompactHeader {
  manifest: Manifest;
  baseRevision: number | null;
  retainedScene: boolean;
  batchSpans: [number, number][] | null;
  /** Present when batch data is keyed (`superspec_model::updates::batch_meshes`): the meshes the payload carries. */
  batchMeshes?: string[] | null;
  /** With keyed batch data, how each batch's instances travel (`superspec_model::updates::rows`); absent: all whole. */
  batchInstances?: BatchInstances[];
  foliageMassRefs: [number, number][];
  meshRecords: SceneMesh[] | null;
  /** The mesh table by identity (`compact.rs` `MeshRow`), instead of records and positional changes. */
  meshRows?: MeshRow[];
  meshChanges: [number, SceneMesh][];
  sourceChanges: [SourceKey, SourceLocation][];
  geometryLods: Manifest["geometryLods"] | null;
  architecture: Change | null;
  batches: { records: SceneBatch[] | null; sources: [number, SourceLocation][]; changes: [number, SceneBatch][];
    /** Records that differ only in instance count and bounds: index, count, bounds. */
    instances?: [number, number, SceneBatch["bounds"]][]; rows?: BatchRow[] };
  geometryRefs: (number | null)[] | null;
  changedGeometry: [number, number | null][];
  assets: (number | null)[];
  locals: {
    replace: boolean;
    placements: [number, Placement | null][];
    resources: [string, number, number][];
  };
}

/** Copies only changed containers while applying a patch to read-only architectural data. */
export function applyChange(base: unknown, change: Change, depth = 0): unknown {
  if (depth > 256 || !Array.isArray(change) || change.length !== 2) throw Error("Invalid architecture patch.");
  if (change[0] === 0) return change[1];
  if (change[0] === 1 && base && typeof base === "object" && !Array.isArray(base)) {
    const incoming = change[1];
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) throw Error("Invalid architecture fields.");
    const result = { ...(base as Record<string, unknown>) };
    for (const [key, patch] of Object.entries(incoming)) {
      Object.defineProperty(result, key, { value: applyChange(Object.hasOwn(result, key) ? result[key] : undefined, patch, depth + 1),
        writable: true, enumerable: true, configurable: true });
    }
    return result;
  }
  if (change[0] === 2 && Array.isArray(base)) return patchRows(base, change[1], (row, patch) => applyChange(row, patch, depth + 1));
  if (change[0] === 3 && Array.isArray(base)) {
    const [start, removed, inserted] = Array.isArray(change[1]) && change[1].length === 3 ? change[1] : [];
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(removed) || start! < 0 || removed! < 0 || start! + removed! > base.length
      || !Array.isArray(inserted)) throw Error("Invalid architecture splice.");
    return [...base.slice(0, start), ...inserted, ...base.slice(start! + removed!)];
  }
  throw Error("Invalid architecture patch base.");
}

/** Validates ordered row edits and leaves the accepted array intact. */
function patchRows<T, U>(base: readonly T[], changes: readonly [number, U][], merge: (row: T, change: U) => T): T[] {
  if (!Array.isArray(changes)) throw Error("Invalid preview rows.");
  let previous = -1;
  const result = base.slice();
  for (const [index, value] of changes) {
    if (!Number.isSafeInteger(index) || index <= previous || index >= result.length) throw Error("Invalid preview row index.");
    previous = index;
    result[index] = merge(result[index], value);
  }
  return result;
}

function instanceChanges(changes: CompactHeader["batches"]["instances"]): [number, [number, SceneBatch["bounds"]]][] {
  if (changes === undefined) return [];
  if (!Array.isArray(changes) || changes.some(change => !Array.isArray(change) || change.length !== 3)) throw Error("Invalid batch instance changes.");
  return changes.map(([index, count, bounds]) => [index, [count, bounds]]);
}

/** Resolves mesh, source and architecture tables against the exact accepted revision. */
export function compactManifest(header: CompactHeader, base?: ScenePacket) {
  if (!header || !header.manifest || header.baseRevision !== null && base?.manifest.revision !== header.baseRevision) {
    throw Error("Scene update base revision is unavailable.");
  }
  const from = header.baseRevision === null ? undefined : base?.manifest;
  let meshes = header.meshRecords;
  if (header.meshRows) {
    if (!from || !Array.isArray(header.meshRows) || header.meshRows.length > MAX_PREVIEW_MESHES) throw Error("Invalid mesh rows.");
    meshes = header.meshRows.map(row => {
      if (!Array.isArray(row)) return row;
      const [index, vertexStart, indexStart, source] = row;
      const old = from.meshes[index];
      if (!old) throw Error("Invalid kept mesh row.");
      return { ...old, vertexStart, indexStart, source: source ?? old.source };
    });
  } else if (meshes === null) {
    if (!from || !Array.isArray(header.sourceChanges) || header.sourceChanges.length > MAX_PREVIEW_MESHES) throw Error("Invalid mesh patch base.");
    const sources = new Map(header.sourceChanges.map(([before, after]) => [before.join("/"), after]));
    const moves = new Map<SourceLocation, SourceLocation | undefined>();
    meshes = patchRows(from.meshes.map(record => {
      const loc = record.source;
      if (!moves.has(loc)) moves.set(loc, sources.get([loc.offset, loc.line, loc.column, loc.end ?? null].join("/")));
      const source = moves.get(loc);
      return source ? { ...record, source } : record;
    }), header.meshChanges, (_, mesh) => mesh);
  }
  if (!Array.isArray(meshes) || meshes.length > MAX_PREVIEW_MESHES) throw Error("Invalid compact mesh table.");
  const geometryLods = header.geometryLods ?? from?.geometryLods;
  const architecture = (header.architecture === null ? from?.architecture
    : applyChange(from?.architecture, header.architecture)) as Manifest["architecture"] | null;
  const manifest: Manifest = { ...header.manifest, meshes };
  if (geometryLods?.length) manifest.geometryLods = geometryLods;
  if (architecture) manifest.architecture = architecture;
  const rows = header.batches.rows;
  const batches = header.batches.records ?? (rows ? batchRows(rows, from?.batches) : null) ?? patchRows(patchRows(
    patchRows(from?.batches ?? [], header.batches.sources, (batch, source) => ({ ...batch, source })),
    instanceChanges(header.batches.instances), (batch, [instanceCount, bounds]) => ({ ...batch, instanceCount, bounds })),
    header.batches.changes, (_, batch) => batch);
  if (!Array.isArray(batches)) throw Error("Invalid compact batch table.");
  if (batches.length) {
    // Hydration writes only to the new revision, including rows whose indices shifted.
    const hydrated = new Set(header.foliageMassRefs?.map(([to]) => to));
    const supplied = new Set(rows ? rows.flatMap((row, index) => Array.isArray(row) ? [] : [index])
      : header.batches.changes.map(([index]) => index));
    manifest.batches = batches.map((batch, i) => {
      if (!hydrated.has(i) || !batch.foliage) return batch;
      const foliage = { ...batch.foliage };
      if (header.batches.records === null && !supplied.has(i)) delete foliage.mass;
      return { ...batch, foliage };
    });
  }
  const refs = header.geometryRefs ?? patchRows(meshes.map((_, index): number | null => index), header.changedGeometry, (_, reference) => reference);
  return { manifest, refs };
}

/** Admits local geometry payloads and resolves independent placements without expanding them. */
export function compactLocals(view: DataView, start: number, header: CompactHeader["locals"],
  manifest: Manifest, base?: ScenePacket): { end: number; draws: ReadonlyMap<string, LocalDraw> } {
  if (!header || typeof header.replace !== "boolean" || !Array.isArray(header.placements)
    || !Array.isArray(header.resources) || header.resources.length > MAX_PREVIEW_MESHES
    || header.placements.length > manifest.meshes.length) throw Error("Invalid local geometry table.");
  const resources = new Map<string, LocalGeometry>();
  for (const draw of base?.localDraws?.values() ?? []) resources.set(draw.geometry.id, draw.geometry);
  const newIds = new Set<string>();
  let totalVertices = 0, totalIndices = 0;
  for (const [id, vertices, indices] of header.resources) {
    totalVertices += vertices;
    totalIndices += indices;
    if (typeof id !== "string" || !id || id.length > 4096 || resources.has(id) || newIds.has(id)
      || !Number.isSafeInteger(vertices) || vertices < 1 || !Number.isSafeInteger(indices) || indices < 3 || indices % 3
      || totalVertices > MAX_PREVIEW_VERTICES || totalIndices > MAX_PREVIEW_INDICES) throw Error("Invalid local geometry resource.");
    newIds.add(id);
  }
  const end = view.byteLength - 4 * (totalVertices * 11 + totalIndices);
  if (end < start) throw Error("Local geometry exceeds its payload.");
  let cursor = end;
  const read = (count: number, index = false) => {
    const words = index ? new Uint32Array(count) : new Float32Array(count);
    copyPacketWords(view, cursor, words);
    cursor += words.byteLength;
    return words;
  };
  for (const [id, vertices, indices] of header.resources) {
    const positions = read(vertices * 3) as Float32Array, normals = read(vertices * 3) as Float32Array;
    const uvs = read(vertices * 2) as Float32Array, colors = read(vertices * 3) as Float32Array;
    const elements = read(indices, true) as Uint32Array;
    if (!positions.every(Number.isFinite) || !normals.every(Number.isFinite) || !uvs.every(Number.isFinite)
      || !colors.every(value => Number.isFinite(value) && value >= 0) || elements.some(index => index >= vertices)) throw Error("Invalid local geometry channels.");
    resources.set(id, { id, positions, normals, uvs, colors, indices: elements });
  }
  const draws = new Map(header.replace ? undefined : base?.localDraws);
  let last = -1;
  for (const [index, placement] of header.placements) {
    const mesh = manifest.meshes[index];
    if (!Number.isSafeInteger(index) || index <= last || !mesh) throw Error("Invalid local placement index.");
    last = index;
    if (placement === null) { draws.delete(mesh.id); continue; }
    const [id, transform] = placement;
    const geometry = resources.get(id);
    if (!geometry || !Array.isArray(transform) || transform.length !== 16 || !transform.every(Number.isFinite)
      || transform[3] !== 0 || transform[7] !== 0 || transform[11] !== 0 || transform[15] !== 1) throw Error("Invalid local placement.");
    draws.set(mesh.id, { geometry, transform });
  }
  const colliders = new Set(manifest.colliders);
  let used = 0;
  let liveVertices = 0, liveIndices = 0;
  const live = new Set<LocalGeometry>();
  for (const mesh of manifest.meshes) {
    const draw = draws.get(mesh.id);
    if (!draw) {
      if (mesh.visible && mesh.meshArtifactId && mesh.vertexCount === 0 && mesh.indexCount === 0) throw Error("Missing local placement.");
      continue;
    }
    if (!mesh.visible || mesh.vertexCount !== 0 || mesh.indexCount !== 0 || colliders.has(mesh.id)
      || mesh.meshArtifactId !== draw.geometry.id) throw Error("Invalid local placement binding.");
    if (!live.has(draw.geometry)) {
      live.add(draw.geometry);
      liveVertices += draw.geometry.positions.length / 3;
      liveIndices += draw.geometry.indices.length;
    }
    used++;
  }
  if (draws.size !== used) throw Error("Local placement references an unavailable mesh.");
  if (liveVertices + manifest.vertexCount > MAX_PREVIEW_VERTICES || liveIndices + manifest.indexCount > MAX_PREVIEW_INDICES) {
    throw Error("Local geometry exceeds preview allocation limits.");
  }
  return { end, draws };
}
