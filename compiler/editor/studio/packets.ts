import { type ScenePacket } from "../../browser/model/packet.ts";
import type { Receiver } from "../../browser/runtime/authoring.ts";

/** Extracts selected render receivers with mesh-local indices; the accepted base packet stays immutable. */
export function receivers(packet: ScenePacket, ids: ReadonlySet<string>): Receiver[] {
  return packet.manifest.meshes.filter(mesh => mesh.visible && ids.has(mesh.id)).map(mesh => ({
    id: mesh.id,
    objectId: mesh.objectId,
    positions: Array.from(packet.positions.slice(mesh.vertexStart * 3, (mesh.vertexStart + mesh.vertexCount) * 3)),
    normals: Array.from(packet.normals.slice(mesh.vertexStart * 3, (mesh.vertexStart + mesh.vertexCount) * 3)),
    uvs: Array.from(packet.uvs.slice(mesh.vertexStart * 2, (mesh.vertexStart + mesh.vertexCount) * 2)),
    indices: Array.from(packet.indices.slice(mesh.indexStart, mesh.indexStart + mesh.indexCount)),
  }));
}
