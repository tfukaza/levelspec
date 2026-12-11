import assert from "node:assert/strict";
import test from "node:test";
import { buildingDelivery } from "./building-delivery.mjs";
import { entityDelivery } from "./graphics-delivery.mjs";
import { selectEntityLevels, visitVisualNodes } from "./profiled-visual.mjs";

const assembly = {
  id: "east/site", kind: "assembly", attributes: { "building-role": "building" },
};
const part = (id, role, collidable = false) => ({
  id, kind: "box", assemblies: ["district", assembly.id], attributes: { "building-role": role, collidable },
});
const architecture = { objects: [
  assembly,
  part("pane"),
  part("backing"),
  part("stair", "interior-furniture", true),
  part("light", "interior-fixture"),
  part("desk", "interior-furniture"),
  part("plant", "interior-decoration"),
  { ...part("east/site/interior/planter/pot", "interior-decoration"), assemblies: ["district"] },
] };

test("automatic building policy follows expanded assembly membership and preserves structure", () => {
  const policies = buildingDelivery(architecture, "very-low");
  assert.equal(policies.has("east/site/interior/planter/pot"), false);
  for (const name of ["pane", "backing", "stair"]) {
    assert.equal(policies.get(name).omitParts, undefined);
    assert.equal(policies.get(name).batchSpatialMeters, 16);
  }
  for (const tier of ["medium", "high"])
    assert.equal(buildingDelivery(architecture, tier).size, 0);
  assert.equal(buildingDelivery({ objects: architecture.objects.slice(1) }, "low").size, 0);
});

test("explicit membership applies the building policy to manually authored objects", () => {
  const wall = { id: "podium/wall", kind: "wall", attributes: { "building-id": "mixed-office" } };
  const plaza = { id: "street", kind: "slab", attributes: {} };
  const policies = buildingDelivery({ objects: [wall, plaza] }, "low");
  assert.equal(policies.get(wall.id).batchSpatialMeters, 16);
  assert.equal(policies.get(wall.id).omitParts, undefined);
  assert.equal(policies.has(plaza.id), false);
});

test("mobile selection uses the authored furniture silhouette and omits decorative interiors", () => {
  const record = { version: 1, tiers: {}, profiles: { default: {} }, entities: {} };
  function visible(tier) {
    const nodes = ["pane", "stair", "light", "plant", "desk", "desk", "desk"]
      .map((objectId, mesh) => ({ mesh, extras: { objectId } }));
    nodes.push({ children: [4], extensions: { MSFT_lod: { ids: [8, 9] } } },
      { children: [5] }, { children: [6] });
    const json = { nodes, scenes: [{ nodes: [0, 1, 2, 3, 7] }] };
    selectEntityLevels(json, entityDelivery(record, tier, architecture));
    const retained = [];
    visitVisualNodes(json, node => {
      if (node.mesh !== undefined) retained.push(node.mesh);
    });
    return retained;
  }
  assert.deepEqual(visible("very-low"), [0, 1]);
  assert.deepEqual(visible("low"), [0, 1, 2, 6]);
  assert.deepEqual(visible("medium"), [0, 1, 2, 3, 4, 5, 6]);
});

test("a mixed structural and furnishing chain retains all levels when automatic selections disagree", () => {
  const nodes = [0, 1, 2].map(i => ({ children: [3 + 2 * i, 4 + 2 * i] }));
  nodes[0].extensions = { MSFT_lod: { ids: [1, 2] } };
  for (let level = 0; level < 3; level++) {
    nodes.push({ mesh: level, extras: { objectId: "pane" } }, { mesh: level + 3, extras: { objectId: "desk" } });
  }
  const json = { nodes, scenes: [{ nodes: [0] }] };
  const record = { profiles: { default: {} }, entities: {} };
  const { prunedLevels } = selectEntityLevels(json, entityDelivery(record, "low", architecture));
  assert.equal(prunedLevels, 0);
  assert.deepEqual(nodes[0].extensions.MSFT_lod.ids, [1, 2]);
});

test("explicit part filters can select a near-only part on an optional member", () => {
  const record = { profiles: { default: {}, hero: { "very-low": { keepParts: ["near"], batchStatic: false } } },
    entities: { desk: "hero" } };
  const select = entityDelivery(record, "very-low", architecture);
  assert.equal(select("desk").batchStatic, false);
  const nodes = ["near", "far"].map((name, mesh) => ({ name, mesh, extras: { objectId: "desk" } }));
  nodes[0].extensions = { MSFT_lod: { ids: [1] } };
  const json = { nodes, scenes: [{ nodes: [0] }] };
  selectEntityLevels(json, select);
  assert.deepEqual(json.scenes[0].nodes, [0]);
  assert.equal(nodes[0].extensions.MSFT_lod, undefined);
});

test("a merged table set only survives delivery with its full source rendition and matching finish", () => {
  function pack(policy) {
    const nodes = [
      { name: "seat", mesh: 0, extras: { objectId: "chair" }, extensions: { MSFT_lod: { ids: [1] } } },
      { children: [2, 3] },
      { name: "shell", mesh: 1, extras: { objectId: "chair" } },
      { name: "hardware", mesh: 2, extras: { objectId: "chair" } },
      { name: "set/far", mesh: 3, extras: { objectId: "merged" } },
    ];
    const record = { version: 1, groups: [{ coveredNodes: [0], levels: [{ memberLevel: 1, nodes: [4], distance: 18 }] }] };
    const json = { nodes, scenes: [{ nodes: [0] }], extras: { worldSpecAssemblyLods: record } };
    selectEntityLevels(json, policy);
    return { record, nodes, roots: json.scenes[0].nodes };
  }
  assert.equal(pack(() => ({})).record.groups.length, 1);
  const allowed = pack(() => ({ geometryLevels: [1] }));
  assert.deepEqual(allowed.record.groups[0].coveredNodes, [1]);
  const omitted = pack(() => ({ omitParts: [/^hardware$/] }));
  assert.deepEqual(omitted.record.groups, []);
  assert.deepEqual(omitted.nodes[1].children, [2]);
  assert.deepEqual(pack(() => ({ geometryLevels: [0] })).record.groups, []);
  assert.deepEqual(pack(id => ({ surface: id === "chair" ? "flat" : "authored" })).record.groups, []);
});
