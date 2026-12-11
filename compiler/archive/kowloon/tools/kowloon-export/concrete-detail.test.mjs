import assert from "node:assert/strict";
import test from "node:test";
import { Document } from "@gltf-transform/core";
import { markConcrete } from "../../crates/engine/src/worldspec/themes/kowloon/authoring/concrete-detail.mjs";

const balcony = "city/prototype/part/balcony/balcony/concrete";

function addBalcony(document) {
  const position = document.createAccessor("position", document.createBuffer())
    .setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const material = document.createMaterial("Concrete");
  const primitive = document.createPrimitive().setAttribute("POSITION", position).setMaterial(material);
  document.createNode(balcony).setMesh(document.createMesh().addPrimitive(primitive));
  return primitive;
}

test("catalog balcony receivers can be copied after marking baked concrete", () => {
  const native = new Document();
  const baked = new Document();
  addBalcony(native);

  markConcrete(baked, native, new Set([balcony]));
  assert.throws(() => markConcrete(baked, native, new Set()), /Expected one baked balcony receiver/);

  const receiver = addBalcony(baked);
  markConcrete(baked, native, new Set());
  assert.equal(receiver.getMaterial().getExtras().worldSpecConcrete, true);
});
