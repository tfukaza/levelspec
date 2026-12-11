import { Box3, Matrix4, Quaternion, Vector3 } from "three";
import { partitionRegions } from "../../adapters/three/src/regionIndex.ts";

/** Bounds in the glTF scene's local coordinates. Parent transforms and
 * multi-storey placements participate in exactly the same spatial index. */
export function geometryRegions(json, groups) {
  const active = new Map();
  for (const g of groups) if (g.levels.length > 1 || g.overview) for (const id of g.nodes) active.set(id, g);
  const bounds = [];
  function visit(id, parent) {
    const n = json.nodes[id];
    const local = n.matrix ? new Matrix4().fromArray(n.matrix) : new Matrix4().compose(
      new Vector3(...(n.translation ?? [0, 0, 0])), new Quaternion(...(n.rotation ?? [0, 0, 0, 1])),
      new Vector3(...(n.scale ?? [1, 1, 1])));
    const world = local.premultiply(parent);
    const g = active.get(id);
    if (g) {
      const box = new Box3();
      for (const { mesh } of g.levels) {
        const a = json.accessors[json.meshes[mesh].primitives[0].attributes.POSITION];
        if (!a.min || !a.max) return false;
        const div = !a.normalized ? 1 : ({ 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] ?? 1);
        box.union(new Box3(new Vector3(...a.min).divideScalar(div), new Vector3(...a.max).divideScalar(div)).applyMatrix4(world));
      }
      bounds.push({ id, box, center: box.getCenter(new Vector3()) });
    }
    return (n.children ?? []).every(child => visit(child, world));
  }
  if (!json.scenes[json.scene ?? 0].nodes.every(id => visit(id, new Matrix4())) || !bounds.length) return;
  return partitionRegions(bounds);
}
