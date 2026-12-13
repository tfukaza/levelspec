import assert from "node:assert/strict";
import test from "node:test";
import { applyChange, COMPACT_UPDATE_MAGIC, type CompactHeader } from "../../browser/model/compact-preview.ts";
import type { Manifest, SceneMesh } from "../../browser/model/packet.ts";
import { SceneUpdateBaseError, SceneUpdates } from "../../browser/model/updates.ts";
import { SCENE_SCHEMA_VERSION } from "../../generated/contracts/index.ts";

const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
const initial = { line: 2, column: 4, offset: 27, end: 61 };
const translated = { line: 3, column: 4, offset: 38, end: 72 };

/** A single triangle submitted twice, with separate AML owners. */
function mesh(id: string, x: number): SceneMesh {
  return { id, objectId: id, source: initial, meshArtifactId: "panel", material: null, visible: true,
    vertexStart: 0, indexStart: 0, vertexCount: 0, indexCount: 0, bounds: [[x, 0, 0], [x + 1, 1, 0]] };
}

/** Supplies a complete transport envelope around an intentionally tiny scene. */
function update(revision: number, base: number | null, fields: Partial<CompactHeader>, words: readonly number[] = []): ArrayBuffer {
  const manifest = {
    schemaVersion: SCENE_SCHEMA_VERSION, compiler: "test", revision, success: true, id: "city", name: "City",
    units: "meters", axes: "right-handed-z-up", geometryValidation: "not-run", navigationValidation: "not-run",
    diagnostics: [], materials: [], colliders: [], assets: [], assetByteCount: 0, vertexCount: 0, indexCount: 0,
  } as unknown as Manifest;
  const header: CompactHeader = { manifest, baseRevision: base, retainedScene: false, batchSpans: null,
    foliageMassRefs: [], meshRecords: null, meshChanges: [], sourceChanges: [], geometryLods: null, architecture: null,
    batches: { records: null, sources: [], changes: [] },
    geometryRefs: null, changedGeometry: [], assets: [], locals: { replace: false, placements: [], resources: [] }, ...fields };
  const metadata = new TextEncoder().encode(JSON.stringify(header));
  const size = (metadata.length + 3) & ~3;
  const buffer = new ArrayBuffer(8 + size + words.length * 4);
  new Uint8Array(buffer, 8, size).fill(32);
  new Uint8Array(buffer, 8, metadata.length).set(metadata);
  const view = new DataView(buffer);
  view.setUint32(0, COMPACT_UPDATE_MAGIC);
  view.setUint32(4, size, true);
  words.forEach((value, i) => {
    const offset = 8 + size + i * 4;
    if (i < words.length - 3) view.setFloat32(offset, value, true);
    else view.setUint32(offset, value, true);
  });
  return buffer;
}

test("compact updates keep shared buffers and the last published base after a discarded preparation", () => {
  const updates = new SceneUpdates();
  const source = update(1, null, {
    meshRecords: [mesh("a", 0), mesh("b", 2)], geometryRefs: [null, null],
    locals: { replace: true, placements: [[0, ["panel", at(0)]], [1, ["panel", at(2)]]], resources: [["panel", 3, 3]] },
  }, [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, ...Array(9).fill(1), 0, 1, 2]);
  const accepted = updates.decodePreview(source);
  assert.equal(accepted.localDraws?.get("a")?.geometry, accepted.localDraws?.get("b")?.geometry);
  const staged = updates.decodePreview(update(2, 1, {
    meshChanges: [[0, { ...mesh("a", 4), source: translated }]],
    sourceChanges: [[[27, 2, 4, 61], translated]],
    locals: { replace: false, placements: [[0, ["panel", at(4)]]], resources: [] },
  }), undefined, false);
  assert.equal(staged.localDraws?.get("a")?.transform[12], 4);
  assert.equal(staged.localDraws?.get("b"), accepted.localDraws?.get("b"));
  assert.deepEqual(staged.manifest.meshes[1].source, translated);
  assert.deepEqual(accepted.manifest.meshes[1].source, initial);
  assert.equal(accepted.localDraws?.get("a")?.transform[12], 0);
  assert.throws(() => updates.decodePreview(update(3, 2, {})), SceneUpdateBaseError);
  const corrupt = update(3, 1, { locals: { replace: false, placements: [[0, ["unknown", at(5)]]], resources: [] } });
  assert.throws(() => updates.decodePreview(corrupt), /Invalid local placement/);
  assert.equal(updates.revision, 1);
  assert.equal(accepted.localDraws?.get("a")?.transform[12], 0);
  const removed = updates.decodePreview(update(4, 1, {
    meshRecords: [mesh("b", 2)], geometryRefs: [1],
    locals: { replace: true, placements: [[0, ["panel", at(2)]]], resources: [] },
  }));
  assert.equal(removed.localDraws?.get("b")?.geometry, accepted.localDraws?.get("b")?.geometry);
  assert.deepEqual([...removed.localDraws!.keys()], ["b"]);
  assert.equal(updates.decodePreview(source).manifest.revision, 1);
});

/** A compact update whose payload is typed words: floats, or unsigned integers for indices. */
function keyed(revision: number, base: number | null, counts: object, fields: Partial<CompactHeader>, words: (number | { index: number })[]): ArrayBuffer {
  const empty = new Uint8Array(update(revision, base, {}));
  const header = JSON.parse(new TextDecoder().decode(empty.subarray(8, 8 + new DataView(empty.buffer).getUint32(4, true))));
  header.manifest.batchCounts = counts;
  Object.assign(header, fields);
  const metadata = new TextEncoder().encode(JSON.stringify(header));
  const size = (metadata.length + 3) & ~3;
  const buffer = new ArrayBuffer(8 + size + words.length * 4);
  new Uint8Array(buffer, 8, size).fill(32);
  new Uint8Array(buffer, 8, metadata.length).set(metadata);
  const view = new DataView(buffer);
  view.setUint32(0, COMPACT_UPDATE_MAGIC);
  view.setUint32(4, size, true);
  words.forEach((word, i) => typeof word === "number" ? view.setFloat32(8 + size + i * 4, word, true) : view.setUint32(8 + size + i * 4, word.index, true));
  return buffer;
}

test("a keyed batch update copies meshes the client holds by artifact and shares a stored mesh between batches", () => {
  const source = { line: 1, column: 1, offset: 0 };
  const record = (id: string, artifact: string, vertexStart: number, instanceStart: number) => ({
    id, meshArtifactId: artifact, objectId: id, source, material: null, visible: true, collision: "none",
    vertexStart, vertexCount: 3, indexStart: vertexStart, indexCount: 3, instanceStart, instanceCount: 1,
    localBounds: [[0, 0, 0], [1, 1, 0]], bounds: [[0, 0, 0], [9, 1, 0]],
  });
  const triangle = (top: number) => [0, 0, 0, 1, 0, 0, 0, top, 0, ...Array(9).fill(0).map((_, i) => i % 3 === 2 ? 1 : 0),
    0, 0, 1, 0, 0, 1, ...Array(9).fill(1), { index: 0 }, { index: 1 }, { index: 2 }];
  const placement = (x: number) => [x, 0, 0, 0, 0, 0, 1, 1, 1, 1];
  const updates = new SceneUpdates();
  // The base stores one triangle for batch a.
  const accepted = updates.decodePreview(keyed(1, null, { vertices: 3, indices: 3, instances: 1, values: 0, tints: 0, attributes: 0 },
    { meshRecords: [], geometryRefs: [], batches: { records: [record("a", "m1", 0, 0)] as never, sources: [], changes: [] } },
    [...triangle(1), ...placement(0)]));
  // b shares a's mesh and c brings a new one: only c's mesh and every placement travel.
  const next = updates.decodePreview(keyed(2, 1, { vertices: 6, indices: 6, instances: 3, values: 0, tints: 0, attributes: 0 }, {
    batchMeshes: ["m2"],
    batches: { records: null, sources: [], changes: [], rows: [[0, [0, 0, 0, null, null], [], null],
      record("b", "m1", 0, 1) as never, record("c", "m2", 3, 2) as never] },
  }, [...placement(0), ...placement(4), ...triangle(2), ...placement(8)]));
  const [a, b, c] = next.manifest.batches!;
  assert.deepEqual([a.id, b.vertexStart, c.vertexStart], ["a", 0, 3]);
  assert.deepEqual([...next.batches!.positions.subarray(0, 9)], [...accepted.batches!.positions], "copied by artifact");
  assert.equal(next.batches!.positions[16], 2, "the carried mesh");
  assert.deepEqual([...next.batches!.indices], [0, 1, 2, 0, 1, 2]);
  assert.deepEqual([0, 1, 2].map(i => next.batches!.placements[i * 10]), [0, 4, 8]);
  // A mesh neither carried nor held is refused, and the accepted base stays.
  assert.throws(() => updates.decodePreview(keyed(3, 2, { vertices: 9, indices: 9, instances: 1, values: 0, tints: 0, attributes: 0 }, {
    batchMeshes: [], batches: { records: null, sources: [], changes: [], rows: [record("d", "m3", 0, 0) as never] },
  }, placement(0))), /unavailable/);
  assert.equal(updates.revision, 2);
});

test("an architecture splice replaces only its span and refuses one outside the list", () => {
  const base = { objects: [{ id: "a" }, { id: "b" }, { id: "c" }], metadata: [] };
  const added = applyChange(base, [1, { objects: [3, [1, 0, [{ id: "e" }]]] }]) as typeof base;
  assert.deepEqual(added.objects.map(object => object.id), ["a", "e", "b", "c"]);
  assert.equal(added.objects[0], base.objects[0], "kept rows are the base's own");
  assert.equal(added.metadata, base.metadata);
  const removed = applyChange(base, [1, { objects: [3, [0, 2, []]] }]) as typeof base;
  assert.deepEqual(removed.objects.map(object => object.id), ["c"]);
  assert.deepEqual(base.objects.map(object => object.id), ["a", "b", "c"], "the base is left intact");
  assert.throws(() => applyChange(base, [1, { objects: [3, [2, 2, []]] }]), /Invalid architecture splice/);
  assert.throws(() => applyChange(base, [1, { objects: [3, [-1, 0, []]] }]), /Invalid architecture splice/);
  assert.throws(() => applyChange({ objects: {} }, [1, { objects: [3, [0, 0, []]] }]), /Invalid architecture patch base/);
});
