import assert from "node:assert/strict";

function unpack(bytes) {
  const end = 20 + bytes.readUInt32LE(12);
  return {doc: JSON.parse(bytes.subarray(20, end)), tail: bytes.subarray(end)};
}

// ItemSpec deduplicates materials by portable PBR content. A metal part and
// an interior part may therefore share a native material despite having
// different live finishes. Recover the authored assignment by source primitive.
export function publishTramFinish(companion, compiled) {
  const {doc: source} = unpack(companion);
  const {doc, tail} = unpack(compiled);
  const library = source.scenes[source.scene ?? 0].extras?.worldSpecFinishes;
  if (library) {
    const scene = doc.scenes[doc.scene ?? 0];
    scene.extras = {...scene.extras, worldSpecFinishes: library};
  }
  const original = doc.materials.slice();
  const variants = new Map(), meshFinishes = new Map();
  for (const node of doc.nodes) {
    if (node.mesh === undefined) continue;
    const match = /\/node\/(\d+)\/mesh\/(\d+)\/primitive\/(\d+)$/.exec(node.extras?.meshId);
    assert.ok(match, "Missing ItemSpec source primitive for " + node.name);
    const [n, m, p] = match.slice(1).map(Number);
    assert.equal(source.nodes[n].mesh, m);
    const origin = source.materials[source.meshes[m].primitives[p].material];
    const primitives = doc.meshes[node.mesh].primitives;
    assert.equal(primitives.length, 1);
    const primitive = primitives[0];
    const extras = origin.extras?.worldSpecPaintedReflection === true ? {
      materialSpec: origin.extras.materialSpec,
      worldSpecPaintedReflection: true,
      worldSpecSurface: origin.extras.worldSpecSurface,
    } : undefined;
    if (extras?.worldSpecSurface?.finish) assert.ok(library?.finishes?.[extras.worldSpecSurface.finish]);
    const key = JSON.stringify(extras ?? null);
    if (meshFinishes.has(node.mesh)) {
      assert.equal(meshFinishes.get(node.mesh), key, "A shared tram mesh has conflicting finishes");
      continue;
    }
    meshFinishes.set(node.mesh, key);
    const id = primitive.material;
    if (!variants.has(id)) variants.set(id, new Map());
    const finishes = variants.get(id);
    if (!finishes.has(key)) {
      const material = {...original[id]};
      if (extras) material.extras = {...material.extras, ...extras};
      const assigned = finishes.size ? doc.materials.length : id;
      doc.materials[assigned] = material;
      finishes.set(key, assigned);
    }
    primitive.material = finishes.get(key);
  }
  assert.ok(doc.materials.some(m => m.extras?.worldSpecPaintedReflection), "Missing authored tram reflections");
  const json = Buffer.from(JSON.stringify(doc));
  const length = Math.ceil(json.length / 4) * 4;
  const header = Buffer.from(compiled.subarray(0, 20));
  header.writeUInt32LE(20 + length + tail.length, 8);
  header.writeUInt32LE(length, 12);
  return Buffer.concat([header, json, Buffer.alloc(length - json.length, 0x20), tail]);
}
