import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Matrix4, Quaternion, Vector3, Euler } from "three";
import { createProject, importAssetPack, resolveProjectPrefab } from "@superspec/studio/project";
import { openGlb } from "./glb.mjs";

/** Compare an independently compiled level with the near geometry in its imported project. */
export async function compareDelivery(packFile, visualFile, collisionFile, navigationFile) {
  const {project,entries} = await importAssetPack(createProject("consumer"), await readFile(packFile));
  const assets = new Map(project.assets.map(a => [a.id,a]));
  const source = resolveProjectPrefab(project,entries[0]);
  const inputs = [await readFile(visualFile),await readFile(collisionFile)].map(openGlb);
  let expected = [[],[]], found = [[],[]], level = 0, reduced = false;
  const identity = new Matrix4();
  const modelCache = new Map(), point = new Vector3();
  const axis = new Matrix4().makeRotationX(Math.PI/2);
  function transform(node) {
    if (node.frame || node.matrix) return new Matrix4().fromArray(node.frame ?? node.matrix);
    const t = node.transform ?? node;
    const q = new Quaternion();
    if (t.rotation?.length===4) q.fromArray(t.rotation);
    else if (t.rotation) q.setFromEuler(new Euler(...t.rotation.map(n=>n*Math.PI/180),"ZYX"));
    return new Matrix4().compose(new Vector3(...t.position ?? t.translation ?? [0,0,0]),q,new Vector3(...t.scale ?? [1,1,1]));
  }
  /** Geometry is compared in world metres; editor meshes may be split or relocated in buffers. */
  function visitMesh(input, frame, out) {
    const {doc,binary} = input;
    const data = new DataView(binary.buffer,binary.byteOffset,binary.byteLength);
    function visit(index, parent) {
      const choices = doc.nodes[index].extensions?.MSFT_lod?.ids;
      const selected = level > 0 && choices?.length ? choices[Math.min(level,choices.length)-1] : index;
      const n = doc.nodes[selected], world = parent.clone().multiply(transform(n));
      if (n.mesh !== undefined) for (const p of doc.meshes[n.mesh].primitives) {
        const a = doc.accessors[p.attributes.POSITION], view = doc.bufferViews[a.bufferView];
        const start = (a.byteOffset ?? 0) + (view.byteOffset ?? 0);
        const verts = new Int32Array(a.count*3);
        for (let i=0;i<a.count;i++) {
          const at = start + i*(view.byteStride ?? 12);
          point.set(data.getFloat32(at,true),data.getFloat32(at+4,true),data.getFloat32(at+8,true)).applyMatrix4(world);
          verts.set(point.toArray().map(n=>Math.round(n*1000)),i*3);
        }
        const hash = createHash("sha256").update(new Uint8Array(verts.buffer)).digest("hex");
        out.push([doc.materials?.[p.material]?.name ?? "",doc.accessors[p.indices].count/3, hash]);
      }
      const children = reduced ? (n.extras?.worldSpecReducedChildren ?? n.children) : n.children;
      for (const child of children ?? []) visit(child,world);
    }
    for (const n of doc.scenes[doc.scene].nodes) visit(n, frame.clone().multiply(axis));
  }
  function visitObject(n,parent) {
    const matrix = parent.clone().multiply(transform(n));
    for (const c of n.components ?? []) {
      const role = ["render.model","collision.model"].indexOf(c.type);
      if (role < 0) continue;
      const asset = assets.get(c.config.asset);
      if (!modelCache.has(asset.id)) modelCache.set(asset.id,openGlb(asset.files[asset.entry]));
      visitMesh(modelCache.get(asset.id),matrix,found[role]);
    }
    for (const child of n.children ?? []) visitObject(child,matrix);
  }
  function compare() {
    expected = [[],[]]; found = [[],[]];
    inputs.forEach((doc,i) => visitMesh(doc,identity,expected[i]));
    visitObject(source.root,identity);
    return found.map((rows,index) => {
    const wanted = expected[index];
    const role = index === 0 ? "visual" : "collision";
    const labels = rows => rows.map(row=>JSON.stringify(row)).sort();
    const actual = labels(rows), original = labels(wanted);
    const diff = actual.filter((x,i)=>x!==original[i]).length;
    assert.equal(rows.length,wanted.length,role + " draws");
    assert.equal(diff,0,role + " draw geometry, materials and transforms, compared at millimetre precision");
      return {role,draws:rows.length,triangles:rows.reduce((n,r)=>n+r[1],0)};
    });
  }
  const counts = compare();
  const maxLevel = inputs[0].doc.nodes.reduce((m,n)=>Math.max(m,n.extensions?.MSFT_lod?.ids?.length ?? 0),0);
  const geometryLods = [];
  for (level=1;level<=maxLevel;level++) geometryLods.push(compare()[0].triangles);
  if (inputs[0].doc.nodes.some(node=>node.extras?.worldSpecReducedChildren)) {
    reduced = true;
    for (level=0;level<=maxLevel;level++) compare();
  }
  if (navigationFile) {
    const baseline = JSON.parse(await readFile(navigationFile,"utf8"));
    const nav = assets.get(source.root.components.find(c=>c.type==="navigation.mesh").config.asset);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(nav.files[nav.entry])),baseline.report.navigation);
  }
  return {assets:project.assets.length, ...Object.fromEntries(counts.map(({role,...v})=>[role,v])),geometryLods};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length < 3 || args.length > 4) {
    console.error("Usage: compare-delivery <level.sspack> <reference.glb> <collision.glb> [validation.json]");
    process.exitCode = 2;
  } else {
    console.log(JSON.stringify(await compareDelivery(...args)));
  }
}
