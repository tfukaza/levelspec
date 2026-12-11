import test from "node:test";
import assert from "node:assert/strict";
import { describeDrawSplits, drawSplits } from "./draw-splits.mjs";

/** A scene of one-triangle draws: `[x, material, page]` each, plus chains of `[x, near, far]`. */
function scene(placed, chains = []) {
  const document = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [],
    accessors: [{ count: 3, min: [0, 0, 0], max: [1, 1, 0] }, { count: 300, min: [0, 0, 0], max: [1, 1, 0] }],
    materials: [{ name: "wall-a", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { name: "wall-b", pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
      { name: "glass", alphaMode: "BLEND" }] };
  const draw = (x, material, page, accessor = 0) => {
    const mesh = document.meshes.push({ primitives: [{ attributes: { POSITION: accessor }, material,
      ...(page === undefined ? {} : { extras: { superspecLightmapPage: page } }) }] }) - 1;
    return document.nodes.push({ mesh, translation: [x, 0, 0] }) - 1;
  };
  for (const [x, material, page] of placed) document.scenes[0].nodes.push(draw(x, material, page));
  for (const [x, near, far] of chains) {
    const last = document.nodes.push({ children: far.map(material => draw(x, material)) }) - 1;
    document.scenes[0].nodes.push(document.nodes.push({ children: near.map(material => draw(x, material, undefined, 1)),
      extensions: { MSFT_lod: { ids: [last] } } }) - 1);
  }
  return document;
}

test("each grouping rule is counted by the draws it alone would leave", () => {
  // Two cells, two lightmap pages and two materials of one class, plus one blended draw.
  const { near } = drawSplits(scene([[0, 0, 0], [1, 0, 1], [2, 1, 0], [40, 0, 0], [41, 1, 1], [42, 2]]));
  assert.equal(near.draws, 6);
  assert.equal(near.materialClasses, 2);
  assert.deepEqual(Object.values(near.relaxed), [6, 5, 3, 2, 2]);
});

test("the far view takes each chain's last level and leaves unchained draws as they are", () => {
  const splits = drawSplits(scene([[0, 0, 0]], [[4, [0, 1, 0], [0]], [8, [0, 1], [1]]]));
  assert.equal(splits.near.draws, 6);
  assert.equal(splits.far.draws, 3);
  assert.ok(splits.far.triangles < splits.near.triangles);
  assert.equal(splits.far.smallDraws, 3);
  assert.match(describeDrawSplits(splits), /far \(every chain at its last level\): 3 draws/);
});

test("an instanced draw stays one submission under every rule", () => {
  const document = scene([[0, 0, 0], [1, 0, 0]]);
  for (const index of document.scenes[0].nodes) document.nodes[index].extensions = { EXT_mesh_gpu_instancing: { attributes: {} } };
  assert.deepEqual(Object.values(drawSplits(document).near.relaxed), [2, 2, 2, 2, 2]);
});

test("the far view draws a cover's stand-in for what it covers, the widest cover first", () => {
  const document = scene([[0, 0, 0], [1, 0, 0], [2, 1, 0], [90, 0, 0]], [[3, [0, 1], [0]]]);
  const [a, b, c, , chain] = document.scenes[0].nodes;
  const standIn = material => document.nodes.push({ mesh: document.meshes.push({ primitives: [{ attributes: { POSITION: 0 }, material }] }) - 1 }) - 1;
  document.extras = { worldSpecAssemblyLods: { version: 1, groups: [
    { id: "pair", coveredSourceIds: ["a", "b"], coveredNodes: [a, b], levels: [{ distance: 40, nodes: [standIn(0)] }] },
    { id: "block", coveredSourceIds: ["a", "b", "c", "chain"], coveredNodes: [a, b, c, chain],
      levels: [{ distance: 90, nodes: [standIn(0), standIn(1)] }] }] } };
  const splits = drawSplits(document);
  // Up close nothing is covered. Far off the block's two draws and the draw outside it remain.
  assert.equal(splits.near.draws, 6);
  assert.equal(splits.far.draws, 3);
});
