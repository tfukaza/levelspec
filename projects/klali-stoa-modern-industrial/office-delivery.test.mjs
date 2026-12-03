import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { entityDelivery, readGraphicsDelivery } from "../../../superspec/tools/delivery/graphics-delivery.mjs";
import { selectEntityLevels, visitVisualNodes } from "../../../superspec/tools/delivery/profiled-visual.mjs";

const profile = readGraphicsDelivery(readFileSync(new URL(".superspec-graphics-delivery.json", import.meta.url)));

test("mobile office dressing keeps a furnished Low tier and an enclosed Very Low tier", () => {
  const aml = readFileSync(new URL("scene.aml", import.meta.url), "utf8");
  const buildings = [...aml.matchAll(/<building\b[^>]*\bid="([^"]+)"/g)];
  assert.ok(buildings.length > 0);
  for (const [, building] of buildings) {
    const objects = {
      glazing: "facade/0/0/glass/1/pane",
      stairs: "interior/stair/0/part/cast-tread-2/cast-tread-2/top",
      backing: "interior/0/0/partition",
      table: "interior/0/1/worktable/part/worktop/worktop/top",
      monitor: "interior/0/1/worktable/part/display-0/display-0/side",
      chair: "interior/0/1/worktable/part/chair-back-0-0/chair-back-0-0/side",
      tree: "interior/planter/tree/courtyard-birch-young/leaves/lod0",
    };
    for (const tier of ["very-low", "low", "medium", "high"]) {
      const policy = entityDelivery(profile, tier);
      const nodes = Object.values(objects).map(path => {
        const name = building + "/" + path;
        return { name, mesh: 0, extras: { objectId: name.split("/part/")[0] } };
      });
      const scene = { nodes, scenes: [{ nodes: nodes.map((_, index) => index) }] };
      selectEntityLevels(scene, policy);
      const names = new Set();
      visitVisualNodes(scene, node => names.add(node.name));
      const mobile = tier === "very-low" || tier === "low";
      for (const [role, path] of Object.entries(objects)) {
        const retained = !mobile || ["glazing", "stairs", "backing"].includes(role)
          || tier === "low" && ["table", "monitor"].includes(role);
        assert.equal(names.has(building + "/" + path), retained, `${tier} ${building} ${role}`);
      }
      if (mobile) {
        const facade = policy(building + "/" + objects.glazing);
        assert.equal(facade.batchStatic, true);
        assert.equal(facade.batchSpatialMeters, 16);
        if (tier === "very-low") assert.equal(facade.geometryLevelOffset.keepAtLeast, 1);
        assert.equal(facade.surfaceFallback, "base-color");
        assert.equal(facade.surfaceParts.some(pattern => pattern.test(building + "/" + objects.glazing)), false);
        assert.equal(facade.surfaceParts.some(pattern => pattern.test(building + "/facade/0/0/glass/0/slab-edge")), true);
      }
    }
  }
});

test("arena concrete is batched by source finish while fixtures and trim keep their own policies", () => {
  const objects = Object.entries({
    "brush-0": "m-floor", "brush-5": "m-pave", "brush-88": "m-lamp", "brush-55-kerb-west": "m-white",
  }).map(([id, material]) => ({ id, attributes: { material } }));
  for (const tier of ["low", "very-low"]) {
    const policy = entityDelivery(profile, tier, { objects });
    assert.equal(policy("brush-0").batchSpatialMeters, 10);
    assert.equal(policy("brush-0").surface, "flat");
    for (const id of ["brush-5", "brush-88", "brush-55-kerb-west", "item/upper-hall-pendant-north", "item/upper-hall-outlet-orange"]) {
      assert.equal(policy(id).surface, "base-color", id);
    }
    assert.equal(policy("item/upper-hall-pendant-north").geometryLevelOffset.keepAtLeast, 2);
    for (const id of ["item/upper-hall-outlet-orange", "brush-417-factory-wall"]) {
      assert.deepEqual(policy(id).geometryLevelOffset, { skip: 2, keepAtLeast: 1 }, id);
    }
  }
});
