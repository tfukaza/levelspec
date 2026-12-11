import * as THREE from "three";
import type { LocalGeometry } from "../model/packet.ts";

/** Shares immutable vertex buffers for the lifetime of all their draw placements. */
export class LocalGeometryPool {
  private readonly records = new WeakMap<LocalGeometry, { geometry: THREE.BufferGeometry; count: number }>();

  /** Acquires one geometry lease for a packet mesh. */
  acquire(resource: LocalGeometry): { geometry: THREE.BufferGeometry; release: () => void } {
    let held = this.records.get(resource);
    if (!held) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(resource.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(resource.normals, 3));
      geometry.setAttribute("uv", new THREE.BufferAttribute(resource.uvs, 2));
      geometry.setAttribute("color", new THREE.BufferAttribute(resource.colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(resource.indices, 1));
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      held = { geometry, count: 0 };
      this.records.set(resource, held);
    }
    held.count++;
    const lease = held;
    return { geometry: lease.geometry, release: () => {
      if (--lease.count !== 0) return;
      this.records.delete(resource);
      lease.geometry.dispose();
    } };
  }
}

/** Shares one simple Draft material among local draws with the same texture and render settings. */
export class LocalMaterialPool {
  private readonly records = new Map<string, { material: THREE.MeshStandardMaterial; ready: Promise<string[]>; count: number }>();

  /** Acquires a material and waits for its first caller to finish configuring it. */
  acquire(signature: string, configure: (material: THREE.MeshStandardMaterial) => Promise<string[]>) {
    let held = this.records.get(signature);
    if (!held) {
      const material = new THREE.MeshStandardMaterial();
      held = { material, ready: configure(material), count: 0 };
      this.records.set(signature, held);
    }
    held.count++;
    const lease = held;
    return { material: lease.material, ready: lease.ready, release: () => {
      if (--lease.count !== 0) return;
      this.records.delete(signature);
      lease.material.dispose();
    } };
  }
}

/** Releases the private geometry, materials and instance buffers owned by a packet mesh. */
export function disposePacketMesh(mesh: THREE.Mesh): void {
  if (mesh.userData.releaseLocalGeometry) {
    const release: () => void = mesh.userData.releaseLocalGeometry;
    delete mesh.userData.releaseLocalGeometry;
    release();
  } else mesh.geometry.dispose();
  if (mesh.userData.releaseLocalMaterial) {
    const release: () => void = mesh.userData.releaseLocalMaterial;
    delete mesh.userData.releaseLocalMaterial;
    release();
  } else for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
  const batch = mesh as THREE.InstancedMesh;
  if (batch.isInstancedMesh) batch.dispose();
}

/** Publishes the complete packet order. Surviving meshes keep their parent and GPU resources. */
export function publishPacketMeshes(models: THREE.Group, ordered: THREE.Mesh[]): void {
  const incoming = new Set<THREE.Object3D>(ordered);
  const retired = (models.children as THREE.Mesh[]).filter(mesh => !incoming.has(mesh));
  if (retired.length) models.children = models.children.filter(mesh => incoming.has(mesh));
  for (const mesh of retired) {
    mesh.parent = null;
    mesh.dispatchEvent({ type: "removed" });
    models.dispatchEvent({ type: "childremoved", child: mesh });
    disposePacketMesh(mesh);
  }
  for (const mesh of ordered) {
    if (mesh.parent !== models) models.add(mesh);
  }
  models.children = ordered;
}
