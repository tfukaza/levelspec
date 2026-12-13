import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { COMPACT_UPDATE_MAGIC, type CompactHeader } from "../../browser/model/compact-preview.ts";
import type { Manifest } from "../../browser/model/packet.ts";
import { SceneUpdates } from "../../browser/model/updates.ts";
import { applyBatchRows, batchGeometry, batchInstances, instancedBatch, keptBatches } from "../../browser/renderer/batch.ts";
import { displayedPacket } from "../../browser/runtime/displayed-packet.ts";
import { SCENE_SCHEMA_VERSION } from "../../generated/contracts/index.ts";

/**
 * Row transport of instance sets (`superspec_model::updates::rows`): a keyed update names the base batch that holds a
 * batch's instance set and carries only the rows that changed; the viewer edits the displayed mesh's rows in place.
 */
const source = { line: 1, column: 1, offset: 0 };
const random = { name: "random", domain: "instance", components: 1, start: 0 } as const;
const record = (instanceCount: number) => ({
  id: "trees", meshArtifactId: "m1", objectId: "trees", source, material: null, visible: true, collision: "none",
  vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, instanceStart: 0, instanceCount, attributes: [random],
  localBounds: [[0, 0, 0], [1, 1, 0]], bounds: [[0, 0, 0], [9, 1, 0]],
});
const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0, ...Array(9).fill(0).map((_, i) => i % 3 === 2 ? 1 : 0),
  0, 0, 1, 0, 0, 1, ...Array(9).fill(1), { index: 0 }, { index: 1 }, { index: 2 }];
const placement = (x: number) => [x, 0, 0, 0, 0, 0, 1, 1, 1, 1];
const counts = (instances: number) => ({ vertices: 3, indices: 3, instances, values: 0, tints: 0, attributes: instances });

/** A compact update of one batch table, with a payload of floats and indices. */
function packet(revision: number, base: number | null, instances: number, fields: Partial<CompactHeader>, words: (number | { index: number })[]): ArrayBuffer {
  const manifest = {
    schemaVersion: SCENE_SCHEMA_VERSION, compiler: "test", revision, success: true, id: "park", name: "Park",
    units: "meters", axes: "right-handed-z-up", geometryValidation: "not-run", navigationValidation: "not-run",
    diagnostics: [], materials: [], colliders: [], assets: [], assetByteCount: 0, vertexCount: 0, indexCount: 0,
    batchCounts: counts(instances),
  } as unknown as Manifest;
  const header: CompactHeader = { manifest, baseRevision: base, retainedScene: false, batchSpans: null,
    foliageMassRefs: [], meshRecords: [], meshChanges: [], sourceChanges: [], geometryLods: null, architecture: null,
    batches: { records: null, sources: [], changes: [] }, geometryRefs: [], changedGeometry: [], assets: [],
    locals: { replace: false, placements: [], resources: [] }, ...fields };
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

/** Revision 1: three trees at x = 0, 1, 2 with random values 0, 0.1, 0.2. */
function opened(updates: SceneUpdates) {
  return updates.decodePreview(packet(1, null, 3, { batches: { records: [record(3)] as never, sources: [], changes: [] } },
    [...triangle, ...placement(0), ...placement(1), ...placement(2), 0, .1, .2]));
}

/** Revision 2: tree 1 moves to x = 5 (0.5), tree 2 stays, a tree arrives at x = 7 (0.7); only those two rows travel. */
const grown = (base = 1) => packet(base + 1, base, 4, {
  batchMeshes: [], batchInstances: [[0, [[0, 0, 1], [2, 2, 1]], [[1, 1], [3, null]]]],
  batches: { records: null, sources: [], changes: [], rows: [[0, [0, 0, 0, null, null], [0], null, 4, [[0, 0, 0], [8, 1, 0]]]] },
}, [...placement(5), ...placement(7), .5, .7]);

test("a keyed update carries only an instance set's changed rows and keeps the channels it does not change", () => {
  const updates = new SceneUpdates();
  const accepted = opened(updates);
  const next = updates.decodePreview(grown());
  const batch = next.manifest.batches![0];
  assert.deepEqual([batch.instanceCount, batch.bounds[1][0]], [4, 8]);
  assert.deepEqual([0, 1, 2, 3].map(row => next.batches!.placements[row * 10]), [0, 5, 2, 7]);
  assert.deepEqual([...next.batches!.attributes].map(value => Math.round(value * 10) / 10), [0, .5, .2, .7]);
  // The mesh did not change: its arrays are the accepted packet's own, and the accepted packet is untouched.
  assert.equal(next.batches!.positions, accepted.batches!.positions);
  assert.equal(next.batches!.indices, accepted.batches!.indices);
  assert.deepEqual([0, 1, 2].map(row => accepted.batches!.placements[row * 10]), [0, 1, 2]);
  assert.deepEqual(next.batchRows, { base: 1, batches: [{ from: 0, before: 3, kept: [[0, 0, 1], [2, 2, 1]], changed: [[1, 1], [3, null]] }] });
  // A set the update keeps whole shares every array.
  const same = updates.decodePreview(packet(3, 2, 4, {
    batchMeshes: [], batchInstances: [[0]], batches: { records: null, sources: [], changes: [] },
  }, []));
  assert.equal(same.batches!.placements, next.batches!.placements);
  assert.equal(same.batches!.attributes, next.batches!.attributes);
});

test("row transport refuses rows that miss, repeat or are invalid, and keeps the accepted base", () => {
  const updates = new SceneUpdates();
  opened(updates);
  const rows = (batchInstances: CompactHeader["batchInstances"], words: number[]) => packet(2, 1, 4, {
    batchMeshes: [], batchInstances,
    batches: { records: null, sources: [], changes: [], rows: [[0, [0, 0, 0, null, null], [0], null, 4, [[0, 0, 0], [8, 1, 0]]]] },
  }, words);
  // Row 3 is named by nothing.
  assert.throws(() => updates.decodePreview(rows([[0, [[0, 0, 3]], []]], [])), /Invalid batch instance rows/);
  // Base row 1 is kept and replaced at once.
  assert.throws(() => updates.decodePreview(rows([[0, [[0, 0, 3]], [[3, 1]]]], [...placement(7), .7])), /Invalid batch instance rows/);
  // A row that arrives with a broken number or placement.
  assert.throws(() => updates.decodePreview(rows([[0, [[0, 0, 3]], [[3, null]]]], [...placement(7), NaN])), /numeric data/);
  assert.throws(() => updates.decodePreview(rows([[0, [[0, 0, 3]], [[3, null]]]], [7, 0, 0, 0, 0, 0, 1, 0, 1, 1, .7])), /placement/);
  // A base batch of another set.
  assert.throws(() => updates.decodePreview(rows([[1, [[0, 0, 3]], [[3, null]]]], [...placement(7), .7])), /instance base/);
  assert.equal(updates.revision, 1);
  assert.equal(updates.decodePreview(grown()).manifest.revision, 2);
});

test("the viewer edits a kept batch's rows in place, keeping its geometry, and indices stay the packet's", () => {
  const updates = new SceneUpdates();
  const accepted = opened(updates);
  const geometry = batchGeometry(accepted, accepted.manifest.batches![0]);
  const mesh = instancedBatch(geometry, new THREE.MeshBasicMaterial(), batchInstances(accepted, accepted.manifest.batches![0]), true);
  mesh.name = "trees";
  // Room for added rows: the streams hold more than the drawn count.
  const streams = mesh.instanceMatrix.array;
  assert.equal(mesh.count, 3);
  assert.ok(streams.length > 3 * 16);
  mesh.userData.source = accepted.manifest.batches![0];
  const next = updates.decodePreview(grown());
  const displayed = new Map([["trees", mesh as THREE.Mesh]]);
  // Only an update decoded against the displayed revision keeps the mesh.
  assert.equal(keptBatches(next, 7, displayed).size, 0);
  const kept = keptBatches(next, 1, displayed).get("trees")!;
  assert.equal(kept.mesh, mesh);
  // A displayed batch that does not hold the base's rows is built again.
  mesh.userData.source = { ...accepted.manifest.batches![0], instanceCount: 2 };
  assert.equal(keptBatches(next, 1, displayed).size, 0);
  mesh.userData.source = accepted.manifest.batches![0];
  assert.equal(applyBatchRows(mesh, kept.rows, next, next.manifest.batches![0], kept.before), true);
  assert.equal(mesh.instanceMatrix.array, streams, "the added row fit the room the mesh was built with");
  const matrix = new THREE.Matrix4();
  const xs = () => Array.from({ length: mesh.count }, (_, row) => mesh.getMatrixAt(row, matrix).elements[12]);
  const randoms = () => Array.from({ length: mesh.count }, (_, row) => Math.round(mesh.geometry.getAttribute("msInstance_random").getX(row) * 10) / 10);
  assert.deepEqual(xs(), [0, 5, 2, 7]);
  assert.deepEqual(randoms(), [0, .5, .2, .7]);
  assert.equal(mesh.geometry.getAttribute("position"), geometry.getAttribute("position"), "the batch geometry was not rebuilt");
  assert.ok(mesh.boundingBox!.max.x >= 7, "bounds cover the new row");
  mesh.userData.source = next.manifest.batches![0];
  // Revision 3 drops the first tree: the others keep their rows and close up.
  const dropped = updates.decodePreview(packet(3, 2, 3, {
    batchMeshes: [], batchInstances: [[0, [[0, 1, 3]], []]],
    batches: { records: null, sources: [], changes: [], rows: [[0, [0, 0, 0, null, null], [0], null, 3, [[1, 0, 0], [8, 1, 0]]]] },
  }, []));
  const again = keptBatches(dropped, 2, displayed).get("trees")!;
  applyBatchRows(mesh, again.rows, dropped, dropped.manifest.batches![0], again.before);
  assert.deepEqual(xs(), [5, 2, 7]);
  assert.deepEqual(randoms(), [.5, .2, .7]);
  assert.deepEqual(mesh.userData.instanceRows, [1, 2, 3]);
  // A batch whose look changed is built again.
  mesh.userData.source = { ...dropped.manifest.batches![0], material: "other" };
  assert.equal(keptBatches(dropped, 2, displayed).size, 0);
});

test("batches stay kept when the editor numbers revisions apart from the compiler's packets", () => {
  const updates = new SceneUpdates();
  // Packet 1 is shown as editor revision 5; packet 2 is the next edit, editor revision 6.
  const accepted = opened(updates);
  const mesh = instancedBatch(batchGeometry(accepted, accepted.manifest.batches![0]), new THREE.MeshBasicMaterial(),
    batchInstances(accepted, accepted.manifest.batches![0]), true);
  mesh.name = "trees";
  mesh.userData.source = accepted.manifest.batches![0];
  const displayed = new Map([["trees", mesh as THREE.Mesh]]);
  const next = updates.decodePreview(grown());
  assert.equal(keptBatches(next, 5, displayed).size, 0, "the transport packet names the compiler's base");
  const shown = displayedPacket(next, 6, { packet: 1, revision: 5 });
  assert.equal(shown.manifest.revision, 6);
  assert.equal(shown.batchRows?.base, 5);
  assert.equal(keptBatches(shown, 5, displayed).get("trees")?.mesh, mesh, "the displayed packet keeps the batch");
  // Rows made against a packet that is not on screen keep nothing.
  const elsewhere = displayedPacket(next, 6, { packet: 4, revision: 5 });
  assert.equal(elsewhere.batchRows, undefined);
  assert.equal(keptBatches(elsewhere, 5, displayed).size, 0);
});
