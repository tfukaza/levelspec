// For each mesh instance in a GLB: is its world transform mirrored, and how many triangles are
// wound against their authored vertex normals (in world space)?
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { Matrix3, Matrix4, Vector3 } from "three";

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
let mirrored = 0, instances = 0, against = 0, total = 0, againstMirrored = 0, noNormals = 0;
const byMaterial = new Map();
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const world = new Matrix4().fromArray(node.getWorldMatrix());
  const det = world.determinant();
  instances++;
  if (det < 0) mirrored++;
  const normalMatrix = new Matrix3().getNormalMatrix(world);
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute("POSITION"), nor = prim.getAttribute("NORMAL");
    if (!pos) continue;
    if (!nor) { noNormals++; continue; }
    const idx = prim.getIndices();
    const count = idx ? idx.getCount() : pos.getCount();
    const at = i => (idx ? idx.getScalar(i) : i);
    let bad = 0;
    for (let t = 0; t < count; t += 3) {
      const p = [0, 1, 2].map(k => new Vector3().fromArray(pos.getElement(at(t + k), [])).applyMatrix4(world));
      const g = new Vector3().subVectors(p[1], p[0]).cross(new Vector3().subVectors(p[2], p[0]));
      const n = new Vector3();
      for (let k = 0; k < 3; k++) n.add(new Vector3().fromArray(nor.getElement(at(t + k), [])).applyMatrix3(normalMatrix));
      if (g.dot(n) < 0) bad++;
      total++;
    }
    against += bad;
    if (det < 0) againstMirrored += bad;
    const name = prim.getMaterial()?.getName() ?? "(none)";
    const entry = byMaterial.get(name) ?? { bad: 0, total: 0, mirroredInstances: 0 };
    entry.bad += bad; entry.total += count / 3; entry.mirroredInstances += det < 0 ? 1 : 0;
    byMaterial.set(name, entry);
  }
}
console.log({ instances, mirrored, triangles: total, woundAgainstNormals: against, ofThoseMirrored: againstMirrored, primitivesWithoutNormals: noNormals });
for (const [name, entry] of [...byMaterial].filter(([, e]) => e.bad).sort((a, b) => b[1].bad - a[1].bad).slice(0, 15))
  console.log(`${entry.bad}/${entry.total} against, ${entry.mirroredInstances} mirrored instances: ${name}`);
