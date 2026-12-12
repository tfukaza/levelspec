import { type BatchBuffers, type BatchRows, type Manifest, type SceneBatch, type ScenePacket, PLACEMENT_FLOATS, batchByteLength, checkedBatchData, copyPacketWords, decodePacket, readBatches, validPlacement, validateManifestHeader, validatePacketData } from "./packet.ts";
import { SCENE_SCHEMA_VERSION, UPDATE_MAGIC } from "../../generated/contracts/index.ts";
import { type MeshAttribute, meshAttributeWords, readMeshAttributes } from "./mesh-attributes.ts";
import { type BatchInstances, COMPACT_UPDATE_MAGIC, compactLocals, compactManifest, type CompactHeader } from "./compact-preview.ts";
import { CHUNKED_UPDATE_MAGIC, decodeChunked } from "./chunk-preview.ts";

interface Header {
  manifest: Manifest;
  baseRevision: number | null;
  meshes: (number | null)[];
  assets: (number | null)[];
  retainedScene?: boolean;
  batchSpans?: [number, number][];
  foliageMassRefs?: [number, number][];
}

export class SceneUpdateBaseError extends Error {
  constructor() { super("Scene update base revision is unavailable."); }
}
const batchChannels = ["positions", "normals", "uvs", "colors", "indices", "placements", "values", "tints", "attributes"] as const;
type BatchChannel = typeof batchChannels[number];

/** Everything delivered to the renderer, except the edited document identity and AML source ranges. */
function sameSceneMetadata(a: Manifest, b: Manifest): boolean {
  const source = (v: object) => "offset" in v && "line" in v && Object.keys(v).every(k => ["offset", "end", "line", "column"].includes(k));
  function equal(left: unknown, right: unknown, key?: string): boolean {
    // Hydrated canopy references and their potentially large point arrays share identity.
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    if (key === "source" && source(left) && source(right)) return true;
    if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((value, i) => equal(value, right[i]));
    const l = left as Record<string, unknown>, r = right as Record<string, unknown>;
    const keys = Object.keys(l);
    return keys.length === Object.keys(r).length && keys.every(k => Object.hasOwn(r, k) && equal(l[k], r[k], k));
  }
  const { revision: _ar, name: _an, id: _ai, ...left } = a;
  const { revision: _br, name: _bn, id: _bi, ...right } = b;
  return equal(left, right);
}

/** Older producers transfer whole batches. Check their little-endian bits before retaining a displayed revision. */
function sameBatchBytes(view: DataView, offset: number, packet: ScenePacket): boolean {
  if (!packet.batches) return true;
  const b = packet.batches;
  for (const channel of [b.positions, b.normals, b.uvs, b.colors, b.indices, b.placements, b.values, b.tints, b.attributes]) {
    const bits = new Uint32Array(channel.buffer, channel.byteOffset, channel.length);
    for (let i = 0; i < bits.length; i++, offset += 4) if (bits[i] !== view.getUint32(offset, true)) return false;
  }
  return true;
}

/**
 * Batch data keyed by mesh artifact (`superspec_model::updates::batch_meshes`): a mesh the update does not carry is copied
 * from the first batch of the accepted packet with the same artifact. Instances travel whole, or by row where the update
 * names the base batch holding the same instance set (`superspec_model::updates::rows`). A channel no range of which moves
 * or changes stays the accepted packet's own array; one that changes is copied once and patched. Every value read here is
 * checked as it arrives, so `validatePacketData` checks only the records.
 */
function keyedBatches(manifest: Manifest, carried: string[], travel: BatchInstances[] | undefined, prior: ScenePacket | undefined,
  read: (target: Float32Array | Uint32Array, start: number, count: number) => void): { batches: BatchBuffers; rows: BatchRows } {
  const previous = prior?.batches, counts = manifest.batchCounts!, records = manifest.batches ?? [];
  if (!previous || !Array.isArray(carried) || carried.some(id => typeof id !== "string")
    || travel !== undefined && (!Array.isArray(travel) || travel.length !== records.length)) throw new Error("Invalid keyed batch base.");
  const base = prior!.manifest.batches ?? [];
  const sent = new Set(carried);
  const sources = new Map<string, SceneBatch>();
  for (const batch of base) if (!sources.has(batch.meshArtifactId!)) sources.set(batch.meshArtifactId!, batch);
  const lengths: Record<BatchChannel, number> = {
    positions: counts.vertices * 3, normals: counts.vertices * 3, uvs: counts.vertices * 2, colors: counts.vertices * 3, indices: counts.indices,
    placements: counts.instances * PLACEMENT_FLOATS, values: counts.values * 4, tints: counts.tints * 3, attributes: counts.attributes ?? 0,
  };
  // A channel of the same length starts as the accepted array; the first write copies it.
  const batches = { ...previous } as BatchBuffers;
  const inPlace = {} as Record<BatchChannel, boolean>, owned = {} as Record<BatchChannel, boolean>;
  for (const name of batchChannels) {
    inPlace[name] = previous[name].length === lengths[name];
    owned[name] = !inPlace[name];
    if (!inPlace[name]) (batches as Record<BatchChannel, Float32Array | Uint32Array>)[name] = name === "indices" ? new Uint32Array(lengths[name]) : new Float32Array(lengths[name]);
  }
  const target = (name: BatchChannel): Float32Array | Uint32Array => {
    if (!owned[name]) { owned[name] = true; (batches as Record<BatchChannel, Float32Array | Uint32Array>)[name] = previous[name].slice(); }
    return batches[name];
  };
  const copy = (name: BatchChannel, start: number, from: number, count: number) => {
    const source = previous[name], length = lengths[name];
    if (!Number.isSafeInteger(start) || start < 0 || start + count > length || from < 0 || from + count > source.length) throw new Error("Keyed batch range exceeds its buffers.");
    if (!count || inPlace[name] && start === from) return;
    target(name).set(source.subarray(from, from + count), start);
  };
  /** Reads a payload range and checks it: finite, and not negative where the channel is a colour. */
  const arrive = (name: BatchChannel, start: number, count: number) => {
    const values = target(name);
    read(values, start, count);
    if (name === "indices") return;
    const floats = values as Float32Array, nonnegative = name === "colors" || name === "tints";
    for (let i = start; i < start + count; i++) if (!Number.isFinite(floats[i]) || nonnegative && floats[i] < 0) throw new Error("Invalid batch numeric data.");
  };
  const rows: BatchRows = { base: prior!.manifest.revision, batches: [] };
  // The instance set a batch belongs to: its mesh and instance layout.
  const layout = (record: SceneBatch) => JSON.stringify([record.meshArtifactId, record.valueStart === undefined, record.tintStart === undefined,
    (record.attributes ?? []).filter(attribute => attribute.domain === "instance").map(attribute => [attribute.name, attribute.components])]);
  /** The base batch with this identity (records ascend by identity, as `validatePacketData` checked), or -1. */
  const baseIndex = (id: string) => {
    for (let low = 0, high = base.length - 1; low <= high;) {
      const middle = (low + high) >> 1, other = base[middle].id;
      if (other === id) return middle;
      if (other < id) low = middle + 1; else high = middle - 1;
    }
    return -1;
  };
  const filled = new Set<number>();
  for (const [index, batch] of records.entries()) {
    const vertex = (batch.attributes ?? []).filter(attribute => attribute.domain === "vertex");
    const n = batch.vertexCount;
    if (!filled.has(batch.vertexStart)) {
      filled.add(batch.vertexStart);
      if (sent.has(batch.meshArtifactId!)) {
        arrive("positions", batch.vertexStart * 3, n * 3);
        arrive("normals", batch.vertexStart * 3, n * 3);
        arrive("uvs", batch.vertexStart * 2, n * 2);
        arrive("colors", batch.vertexStart * 3, n * 3);
        arrive("indices", batch.indexStart, batch.indexCount);
        const indices = batches.indices;
        for (let i = batch.indexStart; i < batch.indexStart + batch.indexCount; i++) if (indices[i] >= n) throw new Error("Batch index exceeds its mesh.");
        for (const attribute of vertex) arrive("attributes", attribute.start, attribute.components * n);
      } else {
        const from = sources.get(batch.meshArtifactId!);
        if (!from || from.vertexCount !== n || from.indexCount !== batch.indexCount) throw new Error("Keyed batch mesh is unavailable.");
        for (const [name, size] of [["positions", 3], ["normals", 3], ["uvs", 2], ["colors", 3]] as const) copy(name, batch.vertexStart * size, from.vertexStart * size, n * size);
        copy("indices", batch.indexStart, from.indexStart, batch.indexCount);
        const old = (from.attributes ?? []).filter(attribute => attribute.domain === "vertex");
        if (old.length !== vertex.length) throw new Error("Keyed batch mesh attributes differ.");
        vertex.forEach((attribute, i) => {
          if (old[i].name !== attribute.name || old[i].components !== attribute.components) throw new Error("Keyed batch mesh attributes differ.");
          copy("attributes", attribute.start, old[i].start, attribute.components * n);
        });
      }
    }
    // The instance channels in payload order: start (in floats) and width of each, for this batch and its base.
    const channels = (record: SceneBatch): [BatchChannel, number, number][] => [
      ["placements", record.instanceStart * PLACEMENT_FLOATS, PLACEMENT_FLOATS],
      ...record.valueStart === undefined ? [] : [["values", record.valueStart * 4, 4] as [BatchChannel, number, number]],
      ...record.tintStart === undefined ? [] : [["tints", record.tintStart * 3, 3] as [BatchChannel, number, number]],
      ...(record.attributes ?? []).filter(attribute => attribute.domain === "instance")
        .map(attribute => ["attributes", attribute.start, attribute.components] as [BatchChannel, number, number]),
    ];
    const mine = channels(batch), count = batch.instanceCount;
    const checkPlacements = (rowsRead: Iterable<number>) => {
      for (const row of rowsRead) if (!validPlacement(batches.placements as Float32Array, (batch.instanceStart + row) * PLACEMENT_FLOATS)) throw new Error("Invalid batch placement.");
    };
    const entry = travel?.[index] ?? null;
    if (entry === null) {
      for (const [name, start, width] of mine) arrive(name, start, width * count);
      checkPlacements(Array.from({ length: count }, (_, row) => row));
      // A batch of a set the base holds, sent whole, replaces the base's rows by index.
      const from = baseIndex(batch.id), old = base[from];
      rows.batches.push(old && !sent.has(batch.meshArtifactId!) && layout(old) === layout(batch)
        ? { from, before: old.instanceCount, kept: [], changed: Array.from({ length: count }, (_, row) => [row, row < old.instanceCount ? row : null] as const) } : undefined);
      continue;
    }
    if (!Array.isArray(entry) || (entry.length !== 1 && entry.length !== 3)) throw new Error("Invalid batch instance transport.");
    const old = base[entry[0]];
    if (!Number.isSafeInteger(entry[0]) || !old || old.id !== batch.id || sent.has(batch.meshArtifactId!) || layout(old) !== layout(batch)) throw new Error("Invalid batch instance base.");
    const theirs = channels(old);
    const kept: [number, number, number][] = entry.length === 1 ? [[0, 0, count]] : entry[1];
    const changed: [number, number | null][] = entry.length === 1 ? [] : entry[2];
    if (entry.length === 1 && old.instanceCount !== count || !Array.isArray(kept) || !Array.isArray(changed)) throw new Error("Invalid batch instance rows.");
    // Every new row is named once, and every base row at most once.
    const covered = new Uint8Array(count), named = new Uint8Array(old.instanceCount);
    const claim = (row: number, from: number | null) => {
      if (!Number.isSafeInteger(row) || row < 0 || row >= count || covered[row]) throw new Error("Invalid batch instance rows.");
      covered[row] = 1;
      if (from === null) return;
      if (!Number.isSafeInteger(from) || from < 0 || from >= old.instanceCount || named[from]) throw new Error("Invalid batch instance rows.");
      named[from] = 1;
    };
    for (const run of kept) {
      if (!Array.isArray(run) || run.length !== 3 || !run.every(Number.isSafeInteger) || run[2] < 1) throw new Error("Invalid batch instance rows.");
      const [start, from, length] = run;
      for (let k = 0; k < length; k++) claim(start + k, from + k);
      mine.forEach(([name, at, width], c) => copy(name, at + start * width, theirs[c][1] + from * width, length * width));
    }
    for (const row of changed) {
      if (!Array.isArray(row) || row.length !== 2) throw new Error("Invalid batch instance rows.");
      claim(row[0], row[1]);
    }
    if (covered.some(row => !row)) throw new Error("Invalid batch instance rows.");
    for (const [name, at, width] of mine) for (const [row] of changed) arrive(name, at + row * width, width);
    checkPlacements(changed.map(([row]) => row));
    rows.batches.push({ from: entry[0], before: old.instanceCount, kept, changed });
  }
  checkedBatchData.add(batches);
  return { batches, rows };
}

/** Owns the last accepted transport snapshot, independently of the visible scene's lifecycle. */
export class SceneUpdates {
  private previous?: ScenePacket;
  get revision() { return this.previous?.manifest.revision; }

  /** A rejected preview is a diagnostic scene packet and leaves the accepted update baseline intact. */
  decodePreview(buffer: ArrayBuffer, layout?: "rust", commit = true): ScenePacket {
    const magic = buffer.byteLength >= 4 ? new DataView(buffer).getUint32(0) : 0;
    if (magic === CHUNKED_UPDATE_MAGIC) return this.decodeChunked(buffer, commit);
    return magic === UPDATE_MAGIC || magic === COMPACT_UPDATE_MAGIC
      ? this.decode(buffer, layout, commit) : decodePacket(buffer, layout);
  }

  /** A chunked update: its tail is a compact update against the accepted packet's tail, decoded on its own. */
  private decodeChunked(buffer: ArrayBuffer, commit: boolean): ScenePacket {
    const packet = decodeChunked(buffer, this.previous, (bytes, base) => {
      const tail = new SceneUpdates();
      if (base) tail.accept(base);
      return tail.decode(bytes, undefined, false);
    }, () => new SceneUpdateBaseError());
    if (commit) this.accept(packet);
    return packet;
  }

  /** Advances the transport base only after the viewport has accepted this packet. */
  accept(packet: ScenePacket): void { this.previous = packet; }

  /** Reconstructs one coherent revision. Invalid updates leave the prior snapshot available. */
  decode(buffer: ArrayBuffer, layout?: "rust", commit = true): ScenePacket {
    const view = new DataView(buffer);
    const magic = buffer.byteLength >= 8 ? view.getUint32(0) : 0;
    if (magic !== UPDATE_MAGIC && magic !== COMPACT_UPDATE_MAGIC) throw new Error("Invalid scene update header.");
    const size = view.getUint32(4, true);
    if (size % 4 || size > buffer.byteLength - 8) throw new Error("Invalid scene update metadata length.");
    const json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 8, size)));
    if (json?.baseRevision !== null && (!Number.isSafeInteger(json?.baseRevision)
      || this.previous?.manifest.revision !== json.baseRevision)) throw new SceneUpdateBaseError();
    const compact: CompactHeader | undefined = magic === COMPACT_UPDATE_MAGIC ? json : undefined;
    let header: Header = json;
    if (compact) {
      const { manifest, refs } = compactManifest(compact, this.previous);
      header = { ...compact, manifest, meshes: refs, batchSpans: compact.batchSpans ?? undefined,
        foliageMassRefs: compact.foliageMassRefs?.length ? compact.foliageMassRefs : undefined };
      layout = undefined;
    }
    const { manifest } = header;
    if (manifest.schemaVersion !== SCENE_SCHEMA_VERSION) throw Error("Unsupported scene manifest.");
    if (layout !== "rust") validateManifestHeader(manifest);
    meshAttributeWords(manifest);
    const prior = header.baseRevision === null ? undefined : this.previous;
    const local = compact && compactLocals(view, 8 + size, compact.locals, manifest, prior);
    const payloadEnd = local?.end ?? buffer.byteLength;
    if (!Array.isArray(header.meshes) || !Array.isArray(header.assets) || header.meshes.length !== manifest.meshes.length || header.assets.length !== manifest.assets.length) throw new Error("Scene update references are incomplete.");
    if (header.foliageMassRefs !== undefined) {
      const refs = header.foliageMassRefs, batches = manifest.batches, previous = prior?.manifest.batches;
      if (!Array.isArray(refs) || !batches || !previous || refs.length > batches.length) throw new Error("Invalid retained canopy references.");
      for (const ref of refs) {
        if (!Array.isArray(ref) || ref.length !== 2 || !ref.every(Number.isSafeInteger)) throw new Error("Invalid retained canopy reference.");
        const batch = batches[ref[0]], old = previous[ref[1]];
        if (!batch?.foliage || !old?.foliage?.mass || old.id !== batch.id || batch.foliage.mass !== undefined)
          throw new Error("Retained canopy differs from its source batch.");
        batch.foliage.mass = old.foliage.mass;
      }
    }
    const spans = header.batchSpans;
    if (spans !== undefined && (!Array.isArray(spans) || spans.length !== batchChannels.length || !prior?.batches
      || !manifest.batchCounts || JSON.stringify(manifest.batchCounts) !== JSON.stringify(prior.manifest.batchCounts)
      || spans.some((span, i) => !Array.isArray(span) || span.length !== 2 || !span.every(Number.isSafeInteger)
        || span[0] < 0 || span[1] < 0 || span[0] + span[1] > prior.batches![batchChannels[i]].length))) {
      throw new Error("Invalid retained batch spans.");
    }
    const retainedBatches = spans ? spans.every(span => span[1] === 0) && payloadEnd === 8 + size
      : payloadEnd === 8 + size + batchByteLength(manifest.batchCounts);
    if (header.retainedScene === true && prior && manifest.success && prior.manifest.success
      && header.meshes.every((reference, index) => reference === index)
      && header.assets.every((reference, index) => reference === index)
      && (!compact || !compact.locals.placements.length && !compact.locals.resources.length && !compact.locals.replace)
      && retainedBatches && sameSceneMetadata(manifest, prior.manifest) && (spans || sameBatchBytes(view, 8 + size, prior))) {
      const retained = validatePacketData({ ...prior, manifest, retainedFrom: prior.manifest.revision }, layout);
      if (commit) this.accept(retained);
      return retained;
    }
    // A plant or light edit can arrive beside a fully detailed, untouched building.
    // Keep its contiguous CPU buffers when every range still occupies the same slot.
    const sameGeometry = prior && manifest.vertexCount === prior.manifest.vertexCount && manifest.indexCount === prior.manifest.indexCount
      && manifest.meshes.length === prior.manifest.meshes.length && manifest.meshes.every((mesh, i) => {
        const old = prior.manifest.meshes[i];
        return header.meshes[i] === i && old.id === mesh.id && old.vertexStart === mesh.vertexStart
          && old.vertexCount === mesh.vertexCount && old.indexStart === mesh.indexStart && old.indexCount === mesh.indexCount;
      });
    const sameImages = prior && manifest.assetByteCount === prior.manifest.assetByteCount && manifest.assets.length === prior.manifest.assets.length
      && manifest.assets.every((asset, i) => {
        const old = prior.manifest.assets[i];
        return header.assets[i] === i && old.mime === asset.mime && old.byteStart === asset.byteStart && old.byteLength === asset.byteLength;
      });
    const packet: ScenePacket = {
      manifest,
      positions: sameGeometry ? prior.positions : new Float32Array(manifest.vertexCount * 3),
      normals: sameGeometry ? prior.normals : new Float32Array(manifest.vertexCount * 3),
      uvs: sameGeometry ? prior.uvs : new Float32Array(manifest.vertexCount * 2),
      colors: sameGeometry ? prior.colors : new Float32Array(manifest.vertexCount * 3),
      indices: sameGeometry ? prior.indices : new Uint32Array(manifest.indexCount),
      assets: sameImages ? prior.assets : new Uint8Array(manifest.assetByteCount),
      assetIdentities: new Map(),
      localDraws: local?.draws,
    };
    const inputs = new Map<string, readonly MeshAttribute[]>();
    let cursor = 8 + size;
    /** Reads a bounded little-endian payload range into the reconstructed destination. */
    const read = (target: Float32Array | Uint32Array, start: number, count: number): void => {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 0 || count < 0 || start + count > target.length || cursor + count * 4 > payloadEnd) throw new Error("Scene update range exceeds its payload.");
      copyPacketWords(view, cursor, target, start, count);
      cursor += count * 4;
    };
    if (!sameGeometry) for (const [index, mesh] of manifest.meshes.entries()) {
      const reference = header.meshes[index];
      if (reference === null) {
        read(packet.positions, mesh.vertexStart * 3, mesh.vertexCount * 3);
        read(packet.normals, mesh.vertexStart * 3, mesh.vertexCount * 3);
        read(packet.uvs, mesh.vertexStart * 2, mesh.vertexCount * 2);
        read(packet.colors, mesh.vertexStart * 3, mesh.vertexCount * 3);
        read(packet.indices, mesh.indexStart, mesh.indexCount);
        const attributes = readMeshAttributes(manifest, mesh, words => {
          if (cursor + words * 4 > payloadEnd) throw Error("Named mesh inputs exceed the update payload.");
          const values = new Float32Array(words);
          read(values, 0, words);
          return values;
        });
        if (attributes.length) inputs.set(mesh.id, attributes);
      } else {
        if (!Number.isSafeInteger(reference) || reference < 0) throw new Error("Invalid retained mesh reference.");
        const old = prior?.manifest.meshes[reference];
        if (!old || old.id !== mesh.id || old.vertexCount !== mesh.vertexCount || old.indexCount !== mesh.indexCount) throw new Error("Retained mesh shape differs from its source.");
        packet.positions.set(prior!.positions.subarray(old.vertexStart * 3, (old.vertexStart + old.vertexCount) * 3), mesh.vertexStart * 3);
        packet.normals.set(prior!.normals.subarray(old.vertexStart * 3, (old.vertexStart + old.vertexCount) * 3), mesh.vertexStart * 3);
        packet.uvs.set(prior!.uvs.subarray(old.vertexStart * 2, (old.vertexStart + old.vertexCount) * 2), mesh.vertexStart * 2);
        packet.colors.set(prior!.colors.subarray(old.vertexStart * 3, (old.vertexStart + old.vertexCount) * 3), mesh.vertexStart * 3);
        packet.indices.set(prior!.indices.subarray(old.indexStart, old.indexStart + old.indexCount), mesh.indexStart);
        const attributes = prior!.meshAttributes?.get(old.id);
        if (attributes) inputs.set(mesh.id, attributes);
      }
    }
    if (sameGeometry && prior.meshAttributes) packet.meshAttributes = prior.meshAttributes;
    else if (inputs.size) packet.meshAttributes = inputs;
    for (const [index, asset] of manifest.assets.entries()) {
      const reference = header.assets[index];
      if (reference === null) {
        if (cursor + asset.byteLength > payloadEnd) throw new Error("Scene update image exceeds its payload.");
        packet.assets.set(new Uint8Array(buffer, cursor, asset.byteLength), asset.byteStart);
        cursor += asset.byteLength;
      } else {
        if (!Number.isSafeInteger(reference) || reference < 0) throw new Error("Invalid retained asset reference.");
        const old = prior?.manifest.assets[reference];
        if (!old || old.mime !== asset.mime || old.byteLength !== asset.byteLength) throw new Error("Retained asset shape differs from its source.");
        if (!sameImages) packet.assets.set(prior!.assets.subarray(old.byteStart, old.byteStart + old.byteLength), asset.byteStart);
        const identity = prior!.assetIdentities?.get(old.id);
        if (identity) packet.assetIdentities!.set(asset.id, identity);
      }
    }
    if (spans) {
      const previous = prior!.batches!;
      const batches: BatchBuffers = { ...previous };
      batchChannels.forEach((name, index) => {
        const [start, count] = spans[index];
        if (!count) return;
        if (name === "indices") {
          batches.indices = previous.indices.slice();
          read(batches.indices, start, count);
        } else {
          batches[name] = previous[name].slice();
          read(batches[name], start, count);
        }
      });
      packet.batches = batches;
    } else if (compact?.batchMeshes && manifest.batchCounts) {
      const keyed = keyedBatches(manifest, compact.batchMeshes, compact.batchInstances, prior, read);
      packet.batches = keyed.batches;
      packet.batchRows = keyed.rows;
    } else if (manifest.batchCounts) {
      const length = batchByteLength(manifest.batchCounts);
      if (cursor + length > payloadEnd) throw new Error("Scene update batches exceed their payload.");
      packet.batches = readBatches(view, cursor, manifest.batchCounts);
      cursor += length;
    }
    if (cursor !== payloadEnd) throw new Error("Scene update has trailing data.");
    validatePacketData(packet, layout);
    if (commit) this.accept(packet);
    return packet;
  }
}
