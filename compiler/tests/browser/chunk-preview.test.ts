import assert from "node:assert/strict";
import test from "node:test";
import { CHUNKED_UPDATE_MAGIC, chunkOf } from "../../browser/model/chunk-preview.ts";
import { COMPACT_UPDATE_MAGIC, type CompactHeader } from "../../browser/model/compact-preview.ts";
import type { Manifest, SceneMesh, SourceLocation } from "../../browser/model/packet.ts";
import { SceneUpdateBaseError, SceneUpdates } from "../../browser/model/updates.ts";
import { SCENE_SCHEMA_VERSION } from "../../generated/contracts/index.ts";

/** A header and payload in the transport's framing: magic, header length, padded JSON, then words. */
function framed(magic: number, header: unknown, payload: Uint8Array = new Uint8Array()): Uint8Array {
  const metadata = new TextEncoder().encode(JSON.stringify(header));
  const size = (metadata.length + 3) & ~3;
  const bytes = new Uint8Array(8 + size + payload.length);
  bytes.fill(32, 8, 8 + size);
  bytes.set(metadata, 8);
  bytes.set(payload, 8 + size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, magic);
  view.setUint32(4, size, true);
  return bytes;
}

/** The compact update of everything but the chunks: no meshes of its own, one material. */
function tail(revision: number, base: number | null): Uint8Array {
  const manifest = {
    schemaVersion: SCENE_SCHEMA_VERSION, compiler: "test", revision, success: true, id: "park", name: "Park",
    units: "meters", axes: "right-handed-z-up", geometryValidation: "not-run", navigationValidation: "not-run",
    diagnostics: [], materials: [{ id: "paint", color: "#ffffff", repeat: 1, roughness: 1, metalness: 0, emissive: null, emissiveStrength: null,
      texture: null, normalTexture: null, normalScale: null, metallicRoughnessTexture: null, heightTexture: null, heightScale: null,
      heightOffset: null, opacity: null, alphaCutoff: null }],
    colliders: [], assets: [], assetByteCount: 0, vertexCount: 0, indexCount: 0,
  } as unknown as Manifest;
  const header: CompactHeader = { manifest, baseRevision: base, retainedScene: false, batchSpans: null,
    foliageMassRefs: [], meshRecords: base === null ? [] : null, meshChanges: [], sourceChanges: [], geometryLods: null, architecture: null,
    batches: { records: null, sources: [], changes: [] },
    geometryRefs: base === null ? [] : null, changedGeometry: [], assets: [], locals: { replace: false, placements: [], resources: [] } };
  return framed(COMPACT_UPDATE_MAGIC, header);
}

const at = (offset: number): SourceLocation => ({ line: 1, column: offset + 1, offset, end: offset + 4 });

/** A chunk of one triangle at `x`, written at `offset`, collidable. */
function sent(key: string, serial: number, x: number, offset: number) {
  const mesh: SceneMesh = { id: `${key}/floor`, objectId: key || "site", source: at(offset), material: "paint", visible: true,
    vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, bounds: [[x, 0, 0], [x + 1, 1, 0]] };
  const words = new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0, ...Array(9).fill(0).map((_, i) => i % 3 === 2 ? 1 : 0),
    0, 0, 1, 0, 0, 1, ...Array(9).fill(1)]);
  const indices = new Uint32Array([0, 1, 2]);
  const payload = new Uint8Array(words.byteLength + indices.byteLength);
  payload.set(new Uint8Array(words.buffer), 0);
  payload.set(new Uint8Array(indices.buffer), words.byteLength);
  return { entry: { key, serial, vertexCount: 3, indexCount: 3, meshes: [mesh], colliders: [mesh.id] }, payload };
}

type Entry = ReturnType<typeof sent> | ReturnType<typeof lamp> | [string, number, unknown[]];

/** Every section as the client holds it at `version`. */
const quiet = (version: number) => Object.fromEntries(["diagnostics", "reviews", "openings", "architecture", "gameObjects", "signPlans",
  "groundPlans", "renderVisibility"].map(name => [name, [version]]));
/** Every section sent, empty. */
const opening = {
  diagnostics: [1, []], reviews: [1, []], openings: [1, []], architecture: [1, [0, null]],
  gameObjects: [1, null], signPlans: [1, []], groundPlans: [1, []], renderVisibility: [1, {}],
};

/** A chunk whose one mesh draws the shared local mesh `post` at `x`. */
function lamp(key: string, serial: number, x: number, offset: number) {
  const mesh: SceneMesh = { id: `${key}/post`, objectId: key, source: at(offset), material: "paint", visible: true, meshArtifactId: "post",
    vertexStart: 0, vertexCount: 0, indexStart: 0, indexCount: 0, bounds: [[x, 0, 0], [x + 1, 1, 0]] };
  const transform = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
  return { entry: { key, serial, vertexCount: 0, indexCount: 0, meshes: [mesh], colliders: [], placements: [[0, "post", transform]] }, payload: new Uint8Array() };
}

/** The local mesh `post` as a resource payload: one triangle. */
function post(): Uint8Array {
  const bytes = new Uint8Array(sent("r", 0, 0, 0).payload);
  return bytes;
}

function chunked(revision: number, base: number | null, entries: Entry[], sections: Record<string, unknown> = {}, resources: string[] = [],
  extra: Record<string, unknown> = {}): ArrayBuffer {
  const chunks = entries.map(entry => Array.isArray(entry) ? entry : entry.entry);
  const payloads = entries.flatMap(entry => Array.isArray(entry) ? [] : [entry.payload]);
  const geometryBytes = payloads.reduce((sum, bytes) => sum + bytes.length, 0);
  const resourcePayloads = resources.map(() => post());
  const resourceBytes = resourcePayloads.reduce((sum, bytes) => sum + bytes.length, 0);
  const inner = tail(revision, base);
  const payload = new Uint8Array(geometryBytes + resourceBytes + inner.length);
  let cursor = 0;
  for (const bytes of [...payloads, ...resourcePayloads]) { payload.set(bytes, cursor); cursor += bytes.length; }
  payload.set(inner, cursor);
  const header = { baseRevision: base, revision, chunks, sections: { ...(base === null ? opening : quiet(1)), ...sections },
    resources: resources.map(id => [id, 3, 3]), geometryBytes, resourceBytes, ...extra };
  const bytes = framed(CHUNKED_UPDATE_MAGIC, header, payload);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

test("a chunked update keeps the chunks it names and reads only those it sends", () => {
  const updates = new SceneUpdates();
  const first = updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0), sent("north", 2, 10, 20)]));
  assert.deepEqual(first.manifest.meshes.map(mesh => [mesh.id, mesh.vertexStart, mesh.indexStart]), [["/floor", 0, 0], ["north/floor", 3, 3]]);
  assert.deepEqual(first.manifest.colliders, ["/floor", "north/floor"]);
  assert.equal(first.manifest.vertexCount, 6);
  // The scene's arrays, when read, are the chunks' in order.
  assert.deepEqual([...first.positions.subarray(9, 12)], [10, 0, 0]);
  assert.deepEqual([...first.indices], [0, 1, 2, 0, 1, 2]);

  const second = updates.decodePreview(chunked(2, 1, [["", 1, []], sent("north", 3, 11, 20)]));
  const [rest, north] = second.chunks!.list;
  assert.equal(rest, first.chunks!.list[0], "a kept chunk is the base's own record and data");
  assert.notEqual(north.geometry, first.chunks!.list[1].geometry);
  assert.deepEqual([...second.chunks!.changed], ["north"]);
  assert.deepEqual(second.manifest.diagnostics, [], "a section at the base's version keeps the base's value");
  const found = chunkOf(second, second.manifest.meshes[1]);
  assert.equal(found?.chunk, north);
  assert.deepEqual([found?.vertexStart, found?.indexStart], [0, 0]);

  // Reordered and with moved text: records follow, data stays.
  const third = updates.decodePreview(chunked(3, 2, [["north", 3, [[[20, 1, 21, 24], at(30)]]], ["", 1, []]]));
  assert.deepEqual(third.manifest.meshes.map(mesh => [mesh.id, mesh.vertexStart]), [["north/floor", 0], ["/floor", 3]]);
  assert.deepEqual(third.manifest.meshes[0].source, at(30));
  assert.equal(third.chunks!.list[0].geometry, north.geometry, "moved text keeps the chunk's data");
  assert.deepEqual([...third.positions.subarray(0, 3)], [11, 0, 0]);
});

test("a chunked update against a base the client does not hold is refused and leaves the base", () => {
  const updates = new SceneUpdates();
  updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0), sent("north", 2, 10, 20)]));
  assert.throws(() => updates.decodePreview(chunked(2, 7, [["", 1, []]])), SceneUpdateBaseError);
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["south", 4, []]])), SceneUpdateBaseError);
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["north", 9, []]])), SceneUpdateBaseError);
  assert.equal(updates.revision, 1);
  // A standalone update needs no base.
  assert.equal(new SceneUpdates().decodePreview(chunked(5, null, [sent("", 8, 0, 0)])).manifest.revision, 5);
});

test("an arriving chunk and its sections are checked before anything is accepted", () => {
  const updates = new SceneUpdates();
  updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0)]));
  const broken = sent("north", 2, 10, 20);
  new DataView(broken.payload.buffer).setUint32(broken.payload.length - 4, 7, true);
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["", 1, []], broken])), /index exceeds/);
  const unknown = sent("north", 2, 10, 20);
  unknown.entry.meshes[0] = { ...unknown.entry.meshes[0], material: "missing" };
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["", 1, []], unknown])), /unknown material/);
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["", 1, []]], { diagnostics: [1, []] })), /repeats a version/);
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["", 1, []]], { reviews: [9] })), SceneUpdateBaseError);
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["", 1, []], sent("other", 3, 4, 40)].concat([sent("other", 3, 4, 40)]))), /Invalid chunk/);
  assert.equal(updates.revision, 1);
  // A changed section travels with its new version.
  const finding = { severity: "warning", code: "REVIEW", message: "Check", objects: [], source: at(0) };
  const reviewed = updates.decodePreview(chunked(2, 1, [["", 1, []]], { diagnostics: [2, [finding]] }));
  assert.equal(reviewed.manifest.diagnostics[0].code, "REVIEW");
  assert.equal(reviewed.chunks!.sections.diagnostics[0], 2);
});

test("source moves follow a chunk that already moved, and a reorder after a move keeps the moved ranges", () => {
  const updates = new SceneUpdates();
  const first = updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0), sent("north", 2, 10, 20)]));
  const data = first.chunks!.list[1].geometry;
  updates.decodePreview(chunked(2, 1, [["", 1, []], ["north", 2, [[[20, 1, 21, 24], at(30)]]]]));
  // The second move names the range the chunk holds now, not the one it was sent with.
  const twice = updates.decodePreview(chunked(3, 2, [["", 1, []], ["north", 2, [[[30, 1, 31, 34], at(45)]]]]));
  assert.deepEqual(twice.manifest.meshes[1].source, at(45));
  assert.throws(() => updates.decodePreview(chunked(4, 3, [["", 1, []], ["north", 2, [[[20, 1, 21, 24], at(50)]]]])), /source move/);
  // Reordered with no moves of its own: the chunk keeps its moved range and its data.
  const reordered = updates.decodePreview(chunked(4, 3, [["north", 2, []], ["", 1, []]]));
  assert.deepEqual(reordered.manifest.meshes.map(mesh => [mesh.id, mesh.vertexStart, mesh.source.offset]), [["north/floor", 0, 45], ["/floor", 3, 0]]);
  assert.equal(reordered.chunks!.list[0].geometry, data);
  assert.deepEqual([...reordered.positions.subarray(0, 3)], [10, 0, 0]);
});

test("a section keeps the value the client holds for as long as its version is named", () => {
  const updates = new SceneUpdates();
  updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0)]));
  const finding = { severity: "warning", code: "REVIEW", message: "Check", objects: [], source: at(0) };
  updates.decodePreview(chunked(2, 1, [["", 1, []]], { diagnostics: [7, [finding]] }));
  for (const revision of [3, 4, 5]) {
    const held = updates.decodePreview(chunked(revision, revision - 1, [["", 1, []]], { diagnostics: [7] }));
    assert.equal(held.manifest.diagnostics[0].code, "REVIEW");
  }
  // Back to no findings, then the old version is no longer held.
  const cleared = updates.decodePreview(chunked(6, 5, [["", 1, []]], { diagnostics: [8, []] }));
  assert.deepEqual(cleared.manifest.diagnostics, []);
  assert.throws(() => updates.decodePreview(chunked(7, 6, [["", 1, []]], { diagnostics: [7] })), SceneUpdateBaseError);
});

test("a local draw resource no kept chunk draws is dropped and must be sent again", () => {
  const updates = new SceneUpdates();
  const first = updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0), lamp("lamp", 2, 5, 40)], {}, ["post"]));
  assert.equal(first.localDraws?.get("lamp/post")?.geometry.id, "post");
  // A resource the client holds is not sent again.
  assert.throws(() => updates.decodePreview(chunked(2, 1, [["", 1, []], ["lamp", 2, []]], {}, ["post"])), /local geometry resource/);
  const removed = updates.decodePreview(chunked(2, 1, [["", 1, []]]));
  assert.equal(removed.localDraws?.size, 0);
  // Drawn again: without its resource the placement is refused; with it the draw is back.
  assert.throws(() => updates.decodePreview(chunked(3, 2, [["", 1, []], lamp("lamp", 3, 6, 40)])), /Invalid local placement/);
  const back = updates.decodePreview(chunked(3, 2, [["", 1, []], lamp("lamp", 3, 6, 40)], {}, ["post"]));
  assert.equal(back.localDraws?.get("lamp/post")?.transform[12], 6);
});

test("a batch may not share an identity with a chunk's mesh", () => {
  const updates = new SceneUpdates();
  const decoded = updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0)]));
  assert.equal(decoded.manifest.batches, undefined);
});

/** A settle update (`chunks.rs` `encode_settled`): every chunk kept, the tail kept, and only the sections that settled. */
function settle(revision: number, keys: [string, number][], sections: Record<string, unknown>, extra: Record<string, unknown> = {}): ArrayBuffer {
  const header = { baseRevision: revision, revision, chunks: keys.map(([key, serial]) => [key, serial, []]),
    sections: { ...quiet(1), ...sections }, resources: [], geometryBytes: 0, resourceBytes: 0, keptTail: true, ...extra };
  const bytes = framed(CHUNKED_UPDATE_MAGIC, header);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

test("a settling update keeps the base's findings until the settle update of its revision", () => {
  const updates = new SceneUpdates();
  const finding = { severity: "warning", code: "REVIEW", message: "Gap", objects: ["north"], source: at(20) };
  const first = updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0), sent("north", 2, 10, 20)],
    { diagnostics: [1, [finding]] }));
  assert.equal(first.chunks!.settling, false);
  // The edit's geometry arrives; its findings and context are still the base's.
  const header = (buffer: ArrayBuffer) => {
    const size = new DataView(buffer).getUint32(4, true);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
  };
  const settlingBytes = (() => {
    const plain = chunked(2, 1, [["", 1, []], sent("north", 3, 11, 20)]);
    const parsed = header(plain);
    const size = new DataView(plain).getUint32(4, true);
    const bytes = framed(CHUNKED_UPDATE_MAGIC, { ...parsed, settling: true }, new Uint8Array(plain, 8 + size));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  })();
  const settling = updates.decodePreview(settlingBytes);
  assert.equal(settling.chunks!.settling, true);
  assert.deepEqual(settling.manifest.diagnostics, [finding], "the base's findings stay until they settle");
  assert.equal(settling.manifest.meshes[1].bounds[0][0], 11, "the geometry is the edit's");

  // The settle update: the same revision, every chunk and the tail kept, the new findings.
  const settled = updates.decodePreview(settle(2, [["", 1], ["north", 3]], { diagnostics: [7, []] }));
  assert.equal(settled.chunks!.settling, false);
  assert.deepEqual(settled.manifest.diagnostics, []);
  assert.equal(settled.manifest.revision, 2);
  assert.equal(settled.chunks!.list[1], settling.chunks!.list[1], "a settle keeps the chunks' records and data");
  assert.equal(settled.chunks!.tail, settling.chunks!.tail, "and the tail");
  assert.equal(settled.manifest.materials, settling.manifest.materials);
  // The next update is made against the settled findings.
  const next = updates.decodePreview(chunked(3, 2, [["", 1, []], ["north", 3, []]], { diagnostics: [7] }));
  assert.deepEqual(next.manifest.diagnostics, []);
});

test("a settle update is refused for another revision, with a payload, short of chunks or for a settled base", () => {
  const settled = new SceneUpdates();
  settled.decodePreview(chunked(1, null, [sent("", 1, 0, 0)]));
  assert.throws(() => settled.decodePreview(settle(1, [["", 1]], {})), SceneUpdateBaseError, "only a settling update is settled");
  const updates = new SceneUpdates();
  updates.decodePreview(chunked(1, null, [sent("", 1, 0, 0), sent("north", 2, 10, 20)], {}, [], { settling: true }));
  assert.throws(() => updates.decodePreview(settle(1, [["", 1]], {})), /Invalid settle update/, "a settle names every chunk");
  const both: [string, number][] = [["", 1], ["north", 2]];
  assert.throws(() => updates.decodePreview(settle(2, both, {})), SceneUpdateBaseError, "a settle names the base it settles");
  assert.throws(() => updates.decodePreview(settle(1, both, {}, { revision: 2 })), /Invalid settle update/);
  const padded = new Uint8Array(new Uint8Array(settle(1, both, {})).length + 8);
  padded.set(new Uint8Array(settle(1, both, {})));
  assert.throws(() => updates.decodePreview(padded.buffer), /Invalid settle update/);
  // A settle for a section version the base does not hold is another lineage.
  assert.throws(() => updates.decodePreview(settle(1, both, { reviews: [99] })), SceneUpdateBaseError);
  const kept = updates.decodePreview(settle(1, both, {}));
  assert.equal(kept.manifest.revision, 1);
  assert.equal(kept.chunks!.settling, false);
});
