import assert from "node:assert/strict";
import test from "node:test";
import { COMPACT_UPDATE_MAGIC, type CompactHeader } from "../../browser/model/compact-preview.ts";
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
