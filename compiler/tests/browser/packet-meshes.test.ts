import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { LocalGeometryPool, disposePacketMesh, publishPacketMeshes } from "../../browser/renderer/packet-meshes.ts";
import type { LocalGeometry } from "../../browser/model/packet.ts";

test("a full rebuild retains unchanged parents and publishes replacements in packet order", () => {
  const group = new THREE.Group();
  const left = new THREE.Mesh(), right = new THREE.Mesh();
  const retired = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 2);
  const replacement = new THREE.Mesh();
  retired.name = replacement.name = "support";
  group.add(left, retired, right);
  const events: string[] = [];
  for (const mesh of [left, right]) {
    mesh.addEventListener("added", () => events.push("reattached"));
    mesh.addEventListener("removed", () => events.push("detached"));
    mesh.geometry.addEventListener("dispose", () => events.push("disposed survivor"));
  }
  retired.geometry.addEventListener("dispose", () => events.push("geometry"));
  retired.material.addEventListener("dispose", () => events.push("material"));
  retired.addEventListener("dispose", () => events.push("instances"));
  publishPacketMeshes(group, [right, replacement, left]);
  publishPacketMeshes(group, [right, replacement, left]);
  assert.deepEqual(events.sort(), ["geometry", "instances", "material"]);
  assert.equal(retired.parent, null);
  assert.deepEqual(group.children.map(mesh => mesh.uuid), [right.uuid, replacement.uuid, left.uuid]);
  for (const mesh of group.children) assert.equal(mesh.parent, group);
});

test("rotated and translated placements share vertex buffers and release them with the last mesh", () => {
  const pool = new LocalGeometryPool();
  const resource: LocalGeometry = {
    id: "window", positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]), colors: new Float32Array(9).fill(1), indices: new Uint32Array([0, 1, 2]),
  };
  const meshAt = (matrix: THREE.Matrix4) => {
    const lease = pool.acquire(resource);
    const mesh = new THREE.Mesh(lease.geometry, new THREE.MeshBasicMaterial());
    mesh.userData.releaseLocalGeometry = lease.release;
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(matrix);
    mesh.matrixWorldNeedsUpdate = true;
    return mesh;
  };
  const rotated = meshAt(new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(10, 0, 0));
  const translated = meshAt(new THREE.Matrix4().makeTranslation(4, 0, 0));
  assert.equal(rotated.geometry, translated.geometry);
  const bounds = new THREE.Box3().setFromObject(rotated);
  assert.deepEqual(bounds.min.toArray(), [9, 0, 0]);
  assert.deepEqual(bounds.max.toArray(), [10, 2, 0]);
  let released = 0;
  rotated.geometry.addEventListener("dispose", () => released++);
  disposePacketMesh(rotated);
  assert.equal(released, 0);
  translated.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(4.25, .25, 2), new THREE.Vector3(0, 0, -1));
  assert.equal(ray.intersectObject(translated)[0].object, translated);
  disposePacketMesh(translated);
  assert.equal(released, 1);
});
