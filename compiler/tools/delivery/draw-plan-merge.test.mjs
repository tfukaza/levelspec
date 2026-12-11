import test from "node:test";
import assert from "node:assert/strict";
import { mergeDrawGroups, mergeDrawGroupsInGlb } from "./draw-plan-merge.mjs";

/** A scene of unit triangles: one node per `[meshId, objectId, node fields]`, all planned as one group. */
function scene(placements, { members = placements.map(([id]) => id), extras = {} } = {}) {
  const positions = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const normals = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer);
  const indices = Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer);
  const views = [positions, normals, indices];
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [placements.length] }],
    buffers: [{ byteLength: 0 }],
    bufferViews: views.map(view => ({ buffer: 0, byteLength: view.length })),
    accessors: [
      { bufferView: 0, type: "VEC3", componentType: 5126, count: 3, min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, type: "VEC3", componentType: 5126, count: 3 },
      { bufferView: 2, type: "SCALAR", componentType: 5123, count: 3 },
    ],
    materials: [{ name: "paint" }],
    meshes: placements.map(() => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] })),
    nodes: [
      ...placements.map(([meshId, objectId, fields], mesh) => ({ name: meshId, mesh, extras: { meshId, objectId, collidable: false }, ...fields })),
      { name: "root", children: placements.map((_, index) => index) },
    ],
    extras: {
      ...extras,
      superspecDrawPlan: { version: 1, cellMeters: 16, summary: { owners: [] },
        groups: [{ id: "draw-0", strategy: "merged", pass: "opaque", materialClass: "c", members, triangles: members.length,
          bounds: [[0, 0, 0], [1, 1, 1]] }] },
    },
  };
  const read = view => views[view];
  const add = (data, view) => {
    views.push(data);
    return json.bufferViews.push({ buffer: 0, byteLength: data.length, ...view }) - 1;
  };
  const floats = accessor => {
    const { bufferView, count, type } = json.accessors[accessor], bytes = views[bufferView];
    const width = { VEC2: 2, VEC3: 3, SCALAR: 1 }[type], stride = json.bufferViews[bufferView].byteStride ?? width * 4;
    return Array.from({ length: count * width }, (_, i) => bytes.readFloatLE(Math.floor(i / width) * stride + i % width * 4) + 0);
  };
  const shorts = accessor => Array.from({ length: json.accessors[accessor].count }, (_, i) => views[json.accessors[accessor].bufferView].readUInt16LE(i * 2));
  return { json, read, add, floats, shorts, views };
}
const drawn = json => json.nodes[json.nodes.findIndex(node => node.name === "root")].children.map(index => json.nodes[index]);

test("members become one draw with their placements baked and their owners recorded", async () => {
  const { json, read, add, floats, shorts } = scene([
    ["wall/a", "wall", {}],
    ["wall/b", "wall", { translation: [10, 0, 0] }],
    ["sign", "sign", { matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1] }],
  ]);
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.groups, report.sourceDraws, report.kept], [1, 3, {}]);
  const [merged, ...rest] = drawn(json);
  assert.equal(rest.length, 0);
  const [primitive] = json.meshes[merged.mesh].primitives;
  assert.equal(primitive.material, 0);
  assert.deepEqual(floats(primitive.attributes.POSITION), [0, 0, 0, 1, 0, 0, 0, 1, 0, 10, 0, 0, 11, 0, 0, 10, 1, 0, 0, 5, 0, -1, 5, 0, 0, 6, 0]);
  assert.deepEqual(json.accessors[primitive.attributes.POSITION].min, [-1, 0, 0]);
  assert.deepEqual(json.accessors[primitive.attributes.POSITION].max, [11, 6, 0]);
  // The mirrored placement keeps its facing: winding reverses and the normal still points up.
  assert.deepEqual(shorts(primitive.indices), [0, 1, 2, 3, 4, 5, 6, 8, 7]);
  assert.deepEqual(floats(primitive.attributes.NORMAL).slice(18), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(merged.extras.superspecDrawGroup.sources.map(source => [source.meshId, source.endTriangle]), [["wall/a", 1], ["wall/b", 2], ["sign", 3]]);
  assert.deepEqual(merged.extras.worldSpecStaticBatch.sources, [{ objectId: "wall", endTriangle: 1 }, { objectId: "wall", endTriangle: 2 }, { objectId: "sign", endTriangle: 3 }]);
  assert.equal(merged.extras.collidable, false);
});

test("a planned member the delivery cannot merge stays as it was", async () => {
  const { json, read, add } = scene([["a", "a", {}], ["b", "b", {}], ["moving", "moving", {}], ["lit", "lit", {}]]);
  json.animations = [{ channels: [{ target: { node: 2, path: "translation" } }], samplers: [] }];
  json.nodes[3].extras.superspecBakedLighting = "probes";
  const report = await mergeDrawGroups(json, read, add);
  assert.equal(report.sourceDraws, 2);
  assert.deepEqual(report.kept, { "node-state": 1, "alone-in-delivery": 1 });
  const names = drawn(json).map(node => node.name);
  assert.deepEqual(names, ["draw-0", "moving", "lit"]);
});

test("an assembly level that covered the members covers their merged draw", async () => {
  const { json, read, add } = scene([["a", "a", {}], ["b", "b", {}], ["c", "c", {}]],
    { extras: { worldSpecAssemblyLods: { groups: [{ coveredNodes: [0, 1] }] } } });
  const report = await mergeDrawGroups(json, read, add);
  // The uncovered member has nothing left to join.
  assert.deepEqual([report.groups, report.sourceDraws, report.kept], [1, 2, { "alone-in-delivery": 1 }]);
  const merged = json.nodes.findIndex(node => node.name === "draw-0");
  assert.deepEqual(json.extras.worldSpecAssemblyLods.groups[0].coveredNodes, [merged]);
});

test("a binary scene keeps every buffer view index and drops the merged members' bytes", async () => {
  const { json, views } = scene([["a", "a", {}], ["b", "b", { translation: [0, 0, 2] }]]);
  let offset = 0;
  json.bufferViews.forEach((view, index) => { view.byteOffset = offset; offset += views[index].length; });
  json.buffers[0].byteLength = offset;
  const text = Buffer.from(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4));
  const header = Buffer.alloc(20), chunk = Buffer.alloc(8);
  header.write("glTF", 0, "latin1"); header.writeUInt32LE(2, 4); header.writeUInt32LE(text.length, 12); header.write("JSON", 16, "latin1");
  chunk.writeUInt32LE(offset, 0); chunk.write("BIN\0", 4, "latin1");
  const { bytes, report, json: out } = await mergeDrawGroupsInGlb(Buffer.concat([header, text, chunk, ...views]));
  assert.equal(report.sourceDraws, 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(out.bufferViews.length, 3 + 3);
  assert.equal(out.meshes.length, 1);
  for (const view of out.bufferViews) assert.ok(view.byteOffset + view.byteLength <= out.buffers[0].byteLength);
  const again = await mergeDrawGroupsInGlb(bytes);
  assert.equal(again.report.sourceDraws, 0, "a merged scene has nothing left to merge");
});

test("a delivery stage keeps opted-out entities apart and joins profiled ones only with themselves", async () => {
  const { json, read, add } = scene([
    ["a/1", "a", {}], ["a/2", "a", {}], ["b/1", "b", {}], ["b/2", "b", {}], ["kept/1", "kept", {}], ["kept/2", "kept", {}],
  ]);
  const report = await mergeDrawGroups(json, read, add, { prune: true, partition: node =>
    node.extras.objectId !== "kept" && `owner:${node.extras.objectId}` });
  assert.deepEqual([report.groups, report.sourceDraws, report.kept], [2, 4, { "delivery-policy": 2 }]);
  const nodes = drawn(json);
  assert.deepEqual(nodes.map(node => node.extras.objectId).sort(), ["a", "b", "kept", "kept"]);
  // One owner's merged geometry may be reordered later, so it carries no triangle ranges.
  for (const node of nodes.filter(node => node.extras.superspecDrawGroup)) {
    assert.equal(node.extras.superspecDrawGroup.sourceDraws, 2);
    assert.equal(node.extras.worldSpecStaticBatch, undefined);
  }
  assert.equal(json.extras.superspecDrawPlan.groups, undefined);
  assert.deepEqual(json.scenes[0].extras.worldSpecDrawGroups, { version: 1, groups: 2, sourceDraws: 4, kept: { "delivery-policy": 2 } });
});

test("placements of one shared mesh become one instanced draw that names each owner", async () => {
  const quarterTurn = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 2, 0, 4, 5, 6, 1];
  const { json, read, add, views } = scene([
    ["bolt/a", "bracket-a", { translation: [1, 2, 3] }],
    ["bolt/b", "bracket-b", { matrix: quarterTurn }],
    ["bolt/mirrored", "bracket-c", { scale: [-1, 1, 1] }],
    ["other", "other", {}],
  ]);
  for (const node of json.nodes.slice(0, 3)) node.mesh = 0;
  Object.assign(json.extras.superspecDrawPlan.groups[0], { strategy: "instanced", members: ["bolt/a", "bolt/b", "bolt/mirrored"] });
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.instancedNodes, report.sourceDraws, report.kept], [1, 2, { transform: 1 }]);
  const nodes = drawn(json);
  assert.deepEqual(nodes.map(node => node.name), ["draw-0", "bolt/mirrored", "other"]);
  const [instanced] = nodes;
  assert.equal(instanced.mesh, 0);
  assert.deepEqual(instanced.extras.batchPlacementOwners, ["bracket-a", "bracket-b"]);
  assert.equal(instanced.extras.instances, 2);
  assert.ok(json.extensionsRequired.includes("EXT_mesh_gpu_instancing"));
  // Rebuilding each placement from its translation, rotation and scale gives the node's matrix.
  const { TRANSLATION, ROTATION, SCALE } = instanced.extensions.EXT_mesh_gpu_instancing.attributes;
  const column = (accessor, width) => {
    const bytes = views[json.accessors[accessor].bufferView];
    return Array.from({ length: json.accessors[accessor].count }, (_, i) =>
      Array.from({ length: width }, (_, lane) => bytes.readFloatLE((i * width + lane) * 4)));
  };
  const [t, r, s] = [column(TRANSLATION, 3), column(ROTATION, 4), column(SCALE, 3)];
  const rebuilt = i => {
    const [x, y, z, w] = r[i], [sx, sy, sz] = s[i];
    return [
      (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
      2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
      2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
      ...t[i], 1,
    ];
  };
  const close = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-6, `${actual} != ${expected}`));
  close(rebuilt(0), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
  close(rebuilt(1), quarterTurn);
});

test("members on several baked-light pages become one draw per page and keep what stays alone", async () => {
  const { json, read, add, floats } = scene([
    ["wall/a", "wall", {}],
    ["wall/b", "wall", { translation: [10, 0, 0] }],
    ["wall/c", "wall", { translation: [20, 0, 0] }],
  ]);
  const paged = pages => ({ primitives: pages.map(page => ({ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0,
    extras: { superspecLightmapPage: page } })) });
  json.meshes = [paged([0, 1]), paged([0, 1]), paged([0, 2])];
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.groups, report.sourceDraws, report.kept], [2, 5, { "alone-in-delivery": 1 }]);
  const parts = drawn(json).map(node => ({ node, primitives: json.meshes[node.mesh].primitives }));
  assert.deepEqual(parts.map(({ primitives }) => primitives.map(part => part.extras.superspecLightmapPage)).sort(), [[0], [1], [2]]);
  const on = page => parts.find(({ primitives }) => primitives[0].extras.superspecLightmapPage === page);
  assert.deepEqual(floats(on(0).primitives[0].attributes.POSITION).filter((_, i) => i % 9 === 0), [0, 10, 20]);
  assert.deepEqual(floats(on(1).primitives[0].attributes.POSITION).filter((_, i) => i % 9 === 0), [0, 10]);
  assert.equal(on(2).node.name, "wall/c");
  assert.deepEqual(on(2).node.translation, [20, 0, 0]);
});

test("pages of one layer size share a draw whose light coordinates carry the page; another size keeps its own", async () => {
  const { json, read, add, floats, views } = scene([
    ["wall/a", "wall", {}],
    ["wall/b", "wall", { translation: [10, 0, 0] }],
    ["wall/c", "wall", { translation: [20, 0, 0] }],
  ]);
  views.push(Buffer.from(new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]).buffer));
  json.bufferViews.push({ buffer: 0, byteLength: 24 });
  const light = json.accessors.push({ bufferView: 3, type: "VEC2", componentType: 5126, count: 3 }) - 1;
  json.scenes[0].extras = { superspec: { lighting: { lightmapPages: [
    { id: 0, width: 1000, height: 900 }, { id: 1, width: 1024, height: 1024 }, { id: 2, width: 2048, height: 1500 }] } } };
  const lit = page => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_1: light, _SUPERSPEC_LIGHT_UV: light },
    indices: 2, material: 0, extras: { superspecLightmapPage: page } }] });
  json.meshes = [lit(0), lit(1), lit(2)];
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.groups, report.kept], [1, { "alone-in-delivery": 1 }]);
  const parts = drawn(json).map(node => json.meshes[node.mesh].primitives[0]);
  const merged = parts.find(part => part.extras.superspecLightmapPages);
  assert.deepEqual(merged.extras.superspecLightmapPages, [0, 1]);
  assert.equal(merged.extras.superspecLightmapPage, undefined);
  const uv = json.accessors[merged.attributes._SUPERSPEC_LIGHT_UV];
  assert.equal(uv.type, "VEC3");
  const values = floats(merged.attributes._SUPERSPEC_LIGHT_UV).map(v => Math.round(v * 100) / 100);
  assert.deepEqual(values, [0.1, 0.2, 0, 0.3, 0.4, 0, 0.5, 0.6, 0, 0.1, 0.2, 1, 0.3, 0.4, 1, 0.5, 0.6, 1]);
  // The material's own second coordinates stay two-wide.
  assert.equal(json.accessors[merged.attributes.TEXCOORD_1].type, "VEC2");
  assert.deepEqual(parts.find(part => part !== merged).extras, { superspecLightmapPage: 2 });
  // Without page arrays, every page keeps its own draw.
  const plain = scene([["wall/a", "wall", {}], ["wall/b", "wall", {}]]);
  plain.views.push(Buffer.from(new Float32Array(6).buffer));
  plain.json.bufferViews.push({ buffer: 0, byteLength: 24 });
  const uv2 = plain.json.accessors.push({ bufferView: 3, type: "VEC2", componentType: 5126, count: 3 }) - 1;
  plain.json.scenes[0].extras = json.scenes[0].extras;
  plain.json.meshes = [0, 1].map(page => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, _SUPERSPEC_LIGHT_UV: uv2 }, indices: 2,
    material: 0, extras: { superspecLightmapPage: page } }] }));
  assert.equal((await mergeDrawGroups(plain.json, plain.read, plain.add, { pageArrays: false })).groups, 0);
});

test("a merged member brings only the vertices its triangles use", async () => {
  const { json, read, add, views } = scene([["wall/a", "wall", {}], ["wall/b", "wall", {}]]);
  // Each mesh's stream holds a second triangle that its primitive never draws.
  views[0] = Buffer.concat([views[0], views[0]]);
  views[1] = Buffer.concat([views[1], views[1]]);
  for (const accessor of [0, 1]) json.accessors[accessor].count = 6;
  await mergeDrawGroups(json, read, add);
  const [merged] = drawn(json);
  assert.equal(json.accessors[json.meshes[merged.mesh].primitives[0].attributes.POSITION].count, 6);
});

test("placements whose levels of detail switch by one rule share a draw and a chain of their own", async () => {
  // Two windows, each a near and a far level holding a frame; the second window stands 10 m along.
  const { json, read, add, floats } = scene([
    ["a/near", "a", {}], ["a/far", "a", {}], ["b/near", "b", {}], ["b/far", "b", {}], ["a/sill", "a", {}],
  ], { members: ["a/near", "b/near"] });
  json.extras.superspecDrawPlan.groups.push({ ...json.extras.superspecDrawPlan.groups[0], id: "draw-1", members: ["a/far", "b/far"] });
  const rule = { worldSpecLod: { version: 1, distances: [0, 12] } };
  const chain = (name, near, far, x) => {
    const alternate = json.nodes.push({ name: `${name}:lod:1`, children: far, translation: [x, 0, 0] }) - 1;
    return json.nodes.push({ name: `${name}:lod:0`, children: near, translation: [x, 0, 0], extras: structuredClone(rule),
      extensions: { MSFT_lod: { ids: [alternate] } } }) - 1;
  };
  const root = json.nodes.find(node => node.name === "root");
  root.children = [chain("a", [0, 4], [1], 0), chain("b", [2], [3], 10)];
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.groups, report.sharedLodChains, report.kept], [2, 1, {}]);
  const chains = root.children.map(index => json.nodes[index]);
  // The first window keeps the sill nobody shares; the second has nothing left to switch.
  assert.deepEqual(chains.map(node => node.name), ["a:lod:0", "a:lod:0+1:lod:0"]);
  assert.deepEqual(chains[0].children.map(index => json.nodes[index].name), ["a/sill"]);
  const shared = chains[1], far = json.nodes[shared.extensions.MSFT_lod.ids[0]];
  assert.deepEqual(shared.extras, rule);
  assert.equal(shared.translation ?? shared.matrix, undefined);
  for (const level of [shared, far]) {
    assert.equal(level.children.length, 1);
    const [primitive] = json.meshes[json.nodes[level.children[0]].mesh].primitives;
    assert.deepEqual(floats(primitive.attributes.POSITION), [0, 0, 0, 1, 0, 0, 0, 1, 0, 10, 0, 0, 11, 0, 0, 10, 1, 0]);
  }
});

test("a draw an earlier stage gathered stands in for the planned meshes it holds", async () => {
  const { json, read, add } = scene([["a/gathered", "a", {}], ["b/gathered", "b", {}], ["b/2", "b", {}]],
    { members: ["a/1", "a/2", "b/1", "b/2"] });
  const combined = new Map([[0, ["a/1", "a/2"]], [1, ["b/1", "b/2"]]]);
  const report = await mergeDrawGroups(json, read, add, { combined });
  // Each gathered draw joins once; a planned mesh the scene still draws answers for itself.
  assert.deepEqual([report.groups, report.sourceDraws, report.kept], [1, 3, {}]);
  const [merged, ...rest] = drawn(json);
  assert.equal(rest.length, 0);
  assert.deepEqual(merged.extras.worldSpecStaticBatch.sources, [
    { objectId: "a", endTriangle: 1 }, { objectId: "b", endTriangle: 2 }, { objectId: "b", endTriangle: 3 }]);
});

test("a member no scene draws is left out of its group", async () => {
  // A reduced tier deselects a detail level and leaves its node in the document, unplaced.
  const { json, read, add } = scene([["a", "a", {}], ["b", "b", {}], ["dropped", "dropped", {}]]);
  const root = json.nodes.find(node => node.name === "root");
  root.children = [0, 1];
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.groups, report.sourceDraws, report.kept], [1, 2, { "not-delivered": 1 }]);
  assert.equal(drawn(json).length, 1);
  assert.equal(json.nodes[2].name, "dropped");
  assert.notEqual(json.nodes[2].mesh, undefined);
});

const cluster = (members, fields = {}) => ({ id: "cluster-0", tier: 1, cell: [0, 0, 0], bounds: [[0, 0, 0], [64, 1, 1]], distance: 64,
  draws: 1, triangles: 4, members, ...fields });

test("a far cluster becomes one detached draw and a cover over the groups it stands in for", async () => {
  const { json, read, add, floats } = scene([["a", "a", {}], ["b", "b", { translation: [1, 0, 0] }],
    ["c", "c", { translation: [40, 0, 0] }], ["d", "d", { translation: [41, 0, 0] }]], { members: ["a", "b"] });
  const plan = json.extras.superspecDrawPlan;
  plan.groups.push({ ...plan.groups[0], id: "draw-1", members: ["c", "d"] });
  plan.clusters = [cluster(["draw-0", "draw-1"])];
  const report = await mergeDrawGroups(json, read, add, { prune: true });
  assert.deepEqual([report.groups, report.clusters, report.clusterDraws, report.clusterSources, report.keptClusters], [2, 1, 1, 2, {}]);
  // Up close the two groups draw as planned.
  assert.deepEqual(drawn(json).map(node => node.name), ["draw-0", "draw-1"]);
  const [cover] = json.extras.worldSpecAssemblyLods.groups;
  assert.deepEqual(cover.coveredNodes.map(index => json.nodes[index].name), ["draw-0", "draw-1"]);
  assert.deepEqual(cover.coveredSourceIds, ["draw-0", "draw-1"]);
  assert.equal(cover.levels.length, 1);
  assert.equal(cover.levels[0].distance, 64);
  // The stand-in holds every member's triangles and hangs from no scene.
  const [standIn] = cover.levels[0].nodes;
  assert.ok(json.nodes.every(node => !node.children?.includes(standIn)) && !json.scenes[0].nodes.includes(standIn));
  const [primitive] = json.meshes[json.nodes[standIn].mesh].primitives;
  assert.deepEqual(floats(primitive.attributes.POSITION).filter((_, i) => i % 9 === 0), [0, 1, 40, 41]);
  assert.equal(json.nodes[standIn].extras.superspecDrawCluster.id, "cluster-0");
  assert.equal(plan.clusters, undefined);
  assert.equal(json.scenes[0].extras.worldSpecDrawGroups.clusters, 1);
});

test("a cluster draws its members' farthest level and leaves a chain it only partly names", async () => {
  const build = clusters => {
    const made = scene([["a/near", "a", {}], ["a/far", "a", {}], ["b/near", "b", {}], ["b/far", "b", {}], ["post", "post", { translation: [30, 0, 0] }]],
      { members: ["a/near", "b/near"] });
    const plan = made.json.extras.superspecDrawPlan;
    plan.groups.push({ ...plan.groups[0], id: "draw-1", members: ["a/far", "b/far"] },
      { ...plan.groups[0], id: "draw-2", strategy: "single", members: ["post"] });
    plan.clusters = clusters;
    const chain = (name, near, far, x) => {
      const alternate = made.json.nodes.push({ name: `${name}:lod:1`, children: far, translation: [x, 0, 0] }) - 1;
      return made.json.nodes.push({ name: `${name}:lod:0`, children: near, translation: [x, 0, 0],
        extras: { worldSpecLod: { version: 1, distances: [0, 12] } }, extensions: { MSFT_lod: { ids: [alternate] } } }) - 1;
    };
    made.json.nodes.find(node => node.name === "root").children = [chain("a", [0], [1], 0), chain("b", [2], [3], 10), 4];
    return made;
  };
  const whole = build([cluster(["draw-0", "draw-1", "draw-2"])]);
  const report = await mergeDrawGroups(whole.json, whole.read, whole.add);
  assert.deepEqual([report.clusters, report.clusterDraws, report.keptClusters], [1, 1, {}]);
  const [cover] = whole.json.extras.worldSpecAssemblyLods.groups;
  // The chain the two windows share switches as one unit beside the post.
  assert.deepEqual(cover.coveredNodes.map(index => whole.json.nodes[index].name), ["a:lod:0+1:lod:0", "post"]);
  const [primitive] = whole.json.meshes[whole.json.nodes[cover.levels[0].nodes[0]].mesh].primitives;
  assert.deepEqual(whole.floats(primitive.attributes.POSITION).filter((_, i) => i % 9 === 0), [0, 10, 30]);

  // Naming the far level alone would hide the near draws that share its chain.
  const partial = build([cluster(["draw-1", "draw-2"])]);
  const kept = await mergeDrawGroups(partial.json, partial.read, partial.add);
  assert.equal(kept.clusters, 0);
  assert.deepEqual(kept.keptClusters, { "shares-its-chain": 1, "nothing-gained": 1 });
  assert.equal(partial.json.extras.worldSpecAssemblyLods, undefined);
});

test("a cluster joins only draws of one material and leaves an authored cover's members alone", async () => {
  const { json, read, add } = scene([["a", "a", {}], ["b", "b", { translation: [20, 0, 0] }], ["c", "c", { translation: [40, 0, 0] }],
    ["d", "d", { translation: [60, 0, 0] }]], { members: ["a"], extras: { worldSpecAssemblyLods: { version: 1, groups: [
    { id: "authored", coveredSourceIds: ["d"], coveredNodes: [3], levels: [{ distance: 30, nodes: [] }] }] } } });
  json.materials.push({ name: "brick" });
  json.meshes[2].primitives[0].material = 1;
  const plan = json.extras.superspecDrawPlan;
  plan.groups = ["a", "b", "c", "d"].map((member, index) => ({ ...plan.groups[0], id: `draw-${index}`, strategy: "single", members: [member] }));
  plan.clusters = [cluster(plan.groups.map(group => group.id))];
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.clusters, report.clusterDraws, report.clusterSources, report.keptClusters], [1, 2, 3, { "node-state": 1 }]);
  const cover = json.extras.worldSpecAssemblyLods.groups.at(-1);
  assert.deepEqual(cover.coveredNodes, [0, 1, 2]);
  assert.deepEqual(cover.levels[0].nodes.map(index => json.meshes[json.nodes[index].mesh].primitives[0].material), [0, 1]);
});

test("an authored cover of chains covers the chain their merged draws share, and only theirs", async () => {
  const { json, read, add } = scene([["a/near", "a", {}], ["a/far", "a", {}], ["b/near", "b", {}], ["b/far", "b", {}],
    ["c/near", "c", {}], ["c/far", "c", {}]], { members: ["a/near", "b/near", "c/near"] });
  json.extras.superspecDrawPlan.groups.push({ ...json.extras.superspecDrawPlan.groups[0], id: "draw-1", members: ["a/far", "b/far", "c/far"] });
  const chain = (name, near, far, x) => {
    const alternate = json.nodes.push({ name: `${name}:lod:1`, children: far, translation: [x, 0, 0] }) - 1;
    return json.nodes.push({ name: `${name}:lod:0`, children: near, translation: [x, 0, 0],
      extras: { worldSpecLod: { version: 1, distances: [0, 12] } }, extensions: { MSFT_lod: { ids: [alternate] } } }) - 1;
  };
  const roots = [chain("a", [0], [1], 0), chain("b", [2], [3], 10), chain("c", [4], [5], 20)];
  json.nodes.find(node => node.name === "root").children = roots;
  json.extras.worldSpecAssemblyLods = { version: 1, groups: [
    { id: "facade", coveredSourceIds: ["a", "b"], coveredNodes: roots.slice(0, 2), levels: [{ distance: 40, nodes: [] }] }] };
  const report = await mergeDrawGroups(json, read, add);
  // The covered pair shares draws; the window outside the cover keeps its own.
  assert.deepEqual([report.groups, report.sharedLodChains, report.kept], [2, 1, { "alone-in-delivery": 2 }]);
  const covered = json.extras.worldSpecAssemblyLods.groups[0].coveredNodes.map(index => json.nodes[index].name);
  assert.deepEqual(covered, ["a:lod:0+1:lod:0"]);
  assert.deepEqual(drawn(json).map(node => node.name), ["a:lod:0+1:lod:0", "c:lod:0"]);
});

test("a far cluster leaves out what its stage still changes and takes the rest across the stage's own partitions", async () => {
  const { json, read, add, floats } = scene([["a", "a", {}], ["b", "b", { translation: [1, 0, 0] }],
    ["c", "c", { translation: [40, 0, 0] }], ["d", "d", { translation: [41, 0, 0] }]], { members: ["a"] });
  const plan = json.extras.superspecDrawPlan;
  for (const [index, name] of ["b", "c", "d"].entries()) plan.groups.push({ ...plan.groups[0], id: `draw-${index + 1}`, members: [name] });
  plan.clusters = [cluster(plan.groups.map(group => group.id))];
  const named = node => node.extras?.objectId ?? node.name;
  const report = await mergeDrawGroups(json, read, add, { partition: node => `owner:${named(node)}`, finished: node => named(node) !== "d" });
  assert.deepEqual([report.clusters, report.clusterDraws, report.clusterSources, report.keptClusters], [1, 1, 3, { "delivery-policy": 1 }]);
  const [cover] = json.extras.worldSpecAssemblyLods.groups;
  assert.equal(cover.coveredNodes.length, 3);
  const [primitive] = json.meshes[json.nodes[cover.levels[0].nodes[0]].mesh].primitives;
  assert.deepEqual(floats(primitive.attributes.POSITION).filter((_, i) => i % 9 === 0), [0, 1, 40]);
});

test("a later stage that finds the plan executed leaves its record as it was", async () => {
  const { json, read, add } = scene([["a", "a", {}], ["b", "b", { translation: [1, 0, 0] }]], { members: ["a", "b"] });
  await mergeDrawGroups(json, read, add, { prune: true });
  const record = structuredClone(json.scenes[0].extras.worldSpecDrawGroups);
  assert.equal(record.groups, 1);
  const again = await mergeDrawGroups(json, read, add, { prune: true });
  assert.equal(again.groups, 0);
  assert.deepEqual(json.scenes[0].extras.worldSpecDrawGroups, record);
});

/** Three walls planned per material, as the planner groups them: two of `paint`, one of `stain` alone. */
function tabled({ stain = { name: "stain", pbrMetallicRoughness: { roughnessFactor: .3 } } } = {}) {
  const fixture = scene([["a", "a", {}], ["b", "b", { translation: [2, 0, 0] }], ["c", "c", { translation: [4, 0, 0] }]]);
  const { json } = fixture;
  json.materials = [{ name: "paint", pbrMetallicRoughness: { roughnessFactor: .8 } }, stain];
  json.meshes[2].primitives[0].material = 1;
  json.extras.superspecDrawPlan.groups = [
    { id: "draw-0", strategy: "merged", pass: "opaque", materialClass: "c", members: ["a", "b"], triangles: 2, cell: [0, 0, 0], bounds: [[0, 0, 0], [3, 1, 0]] },
    { id: "draw-1", strategy: "single", pass: "opaque", materialClass: "c", members: ["c"], triangles: 1, cell: [0, 0, 0], blocker: "unique-material",
      bounds: [[4, 0, 0], [5, 1, 0]] },
  ];
  return fixture;
}

test("with material tables, groups that differ only by material values draw as one table", async () => {
  const plain = tabled();
  await mergeDrawGroups(plain.json, plain.read, plain.add);
  assert.equal(drawn(plain.json).length, 2, "without tables each material keeps its draw");

  const { json, read, add, floats } = tabled();
  await mergeDrawGroups(json, read, add, { materialTables: {} });
  const [merged, ...rest] = drawn(json);
  assert.equal(rest.length, 0);
  const [primitive] = json.meshes[merged.mesh].primitives;
  assert.equal(primitive.extras.superspecMaterialTable, 0);
  assert.deepEqual(json.extras.superspecMaterialTables.tables, [{ materials: [0, 1] }]);
  assert.deepEqual(primitive.extras.superspecMaterialRanges, [[0, 6], [1, 9]], "each material's triangles end where its slot says");
  assert.equal(primitive.material, 0);
  // Each vertex names its member's material by its place in the table.
  assert.deepEqual(floats(primitive.attributes._SUPERSPEC_MATERIAL_SLOT), [0, 0, 0, 0, 0, 0, 1, 1, 1]);
});

test("a table joins only materials of one structure and one texture size per lane", async () => {
  const textured = { name: "stain", pbrMetallicRoughness: { roughnessFactor: .3, baseColorTexture: { index: 0 } } };
  const lone = tabled({ stain: textured });
  lone.json.textures = [{ source: 0 }];
  await mergeDrawGroups(lone.json, lone.read, lone.add, { materialTables: {} });
  assert.equal(drawn(lone.json).length, 2, "a textured material does not join an untextured one");

  const sized = (key) => {
    const fixture = tabled({ stain: textured });
    fixture.json.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 1 };
    fixture.json.textures = [{ source: 0 }, { source: 1 }];
    return fixture;
  };
  const same = sized();
  await mergeDrawGroups(same.json, same.read, same.add, { materialTables: { textureKey: () => "512x512" } });
  assert.equal(drawn(same.json).length, 1, "different textures of one size share a table");
  const mixed = sized();
  await mergeDrawGroups(mixed.json, mixed.read, mixed.add, { materialTables: { textureKey: texture => texture ? "512x512" : "256x256" } });
  assert.equal(drawn(mixed.json).length, 2, "textures of different sizes keep their tables apart");
});

test("a table keeps each material's triangles together even when its members interleave", async () => {
  const { json, read, add, floats } = tabled();
  // Plan order alternates the materials: a (paint), c (stain), b (paint).
  json.extras.superspecDrawPlan.groups = [{ id: "draw-0", strategy: "merged", pass: "opaque", materialClass: "c", members: ["a", "c", "b"],
    triangles: 3, cell: [0, 0, 0], bounds: [[0, 0, 0], [5, 1, 0]] }];
  await mergeDrawGroups(json, read, add, { materialTables: {} });
  const [primitive] = json.meshes[drawn(json)[0].mesh].primitives;
  assert.deepEqual(floats(primitive.attributes._SUPERSPEC_MATERIAL_SLOT), [0, 0, 0, 0, 0, 0, 1, 1, 1]);
  assert.deepEqual(primitive.extras.superspecMaterialRanges, [[0, 6], [1, 9]]);
});

test("batches of one mesh from several objects become one batch placing every instance", async () => {
  const { json, read, add, floats, views } = scene([["a", "a", {}], ["b", "b", {}], ["c", "c", {}]]);
  const column = (values, type) => {
    views.push(Buffer.from(new Float32Array(values).buffer));
    json.bufferViews.push({ buffer: 0, byteLength: values.length * 4 });
    return json.accessors.push({ bufferView: views.length - 1, type, componentType: 5126, count: values.length / { VEC3: 3, VEC4: 4 }[type] }) - 1;
  };
  const batch = (node, translations) => {
    const count = translations.length / 3;
    const { meshId, ...extras } = node.extras;
    Object.assign(node, { extras: { ...extras, batchId: `${node.name}/shadow`, instances: count, meshArtifactId: "shadow" },
      extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: column(translations, "VEC3"),
        ROTATION: column(Array(count).fill([0, 0, 0, 1]).flat(), "VEC4"), SCALE: column(Array(count * 3).fill(1), "VEC3") } } } });
  };
  // Each object's mesh record is named for its object.
  json.meshes.forEach((mesh, index) => { mesh.name = `${json.nodes[index].name}/shadow`; });
  batch(json.nodes[0], [0, 0, 0]);
  batch(json.nodes[1], [5, 0, 0, 6, 0, 0]);
  batch(json.nodes[2], [9, 0, 0]);
  // A batch with a transform of its own would need its instances moved: it stays.
  json.nodes[2].translation = [1, 0, 0];
  json.extras.superspecDrawPlan.groups = [{ id: "draw-0", strategy: "batch", pass: "opaque", materialClass: "c",
    members: ["a/shadow", "b/shadow", "c/shadow"], triangles: 4, bounds: [[0, 0, 0], [10, 1, 1]] }];

  const report = await mergeDrawGroups(json, read, add);
  assert.equal(report.batchNodes, 1);
  assert.deepEqual(report.kept, { transform: 1 });
  const nodes = drawn(json), joined = nodes.find(node => node.extras?.superspecDrawGroup);
  assert.equal(nodes.length, 2);
  const { attributes } = joined.extensions.EXT_mesh_gpu_instancing;
  assert.deepEqual(floats(attributes.TRANSLATION), [0, 0, 0, 5, 0, 0, 6, 0, 0]);
  assert.equal(json.accessors[attributes.ROTATION].count, 3);
  assert.deepEqual(joined.extras.batchPlacementOwners, ["a", "b", "b"]);
  assert.equal(joined.extras.instances, 3);
  assert.equal(joined.extras.meshArtifactId, "shadow");
  assert.ok(nodes.includes(json.nodes[2]), "the moved batch keeps its own node");
});

/** Objects a and b, five metres apart, each with a two-level detail chain of one-instance batches; both
 * chains switch at the same distances, and the plan joins each level. */
function chainedBatches() {
  const { json, read, add, floats, views } = scene([["a/near", "a", {}], ["a/far", "a", {}], ["b/near", "b", {}], ["b/far", "b", {}]]);
  const column = (values, type) => {
    views.push(Buffer.from(new Float32Array(values).buffer));
    json.bufferViews.push({ buffer: 0, byteLength: values.length * 4 });
    return json.accessors.push({ bufferView: views.length - 1, type, componentType: 5126, count: values.length / { VEC3: 3, VEC4: 4 }[type] }) - 1;
  };
  json.nodes.slice(0, 4).forEach((node, index) => {
    const { meshId, ...extras } = node.extras;
    Object.assign(node, { extras: { ...extras, batchId: node.name, instances: 1 }, extensions: { EXT_mesh_gpu_instancing: { attributes: {
      TRANSLATION: column([index < 2 ? 0 : 5, 0, 0], "VEC3"), ROTATION: column([0, 0, 0, 1], "VEC4"), SCALE: column([1, 1, 1], "VEC3") } } } });
  });
  // Each object's batches are the two levels of its own chain; both chains switch at the same distances.
  const lod = { worldSpecLod: { version: 1, distances: [0, 30] } };
  const chain = (near, far) => {
    const farLevel = json.nodes.push({ name: "far", children: [far] }) - 1;
    return json.nodes.push({ name: "near", children: [near], extras: lod, extensions: { MSFT_lod: { ids: [farLevel] } } }) - 1;
  };
  const root = json.nodes.find(node => node.name === "root");
  root.children = [chain(0, 1), chain(2, 3)];
  const level = (id, members) => ({ id, strategy: "batch", pass: "opaque", materialClass: "c", members, triangles: 2, bounds: [[0, 0, 0], [6, 1, 1]] });
  json.extras.superspecDrawPlan.groups = [level("draw-0", ["a/near", "b/near"]), level("draw-1", ["a/far", "b/far"])];
  return { json, read, add, floats, root, lod };
}

test("levels of chains that switch by one rule join level by level under a chain of their own", async () => {
  const { json, read, add, floats, root, lod } = chainedBatches();
  const report = await mergeDrawGroups(json, read, add);
  assert.deepEqual([report.batchNodes, report.sharedLodChains, report.kept], [2, 1, {}]);
  const [shared] = root.children.map(index => json.nodes[index]);
  assert.equal(root.children.length, 1, "the objects' own chains retire once every level is taken");
  const levels = [shared, ...shared.extensions.MSFT_lod.ids.map(id => json.nodes[id])];
  assert.deepEqual(shared.extras, lod);
  for (const [at, owners] of [[0, ["a", "b"]], [1, ["a", "b"]]]) {
    const [joined] = levels[at].children.map(index => json.nodes[index]);
    assert.equal(levels[at].children.length, 1);
    assert.deepEqual(joined.extras.batchPlacementOwners, owners);
    assert.deepEqual(floats(joined.extensions.EXT_mesh_gpu_instancing.attributes.TRANSLATION), [0, 0, 0, 5, 0, 0]);
  }
});

test("a tier's finer detail cell keeps chains farther apart than the cell switching alone", async () => {
  const { json, read, add, root } = chainedBatches();
  const report = await mergeDrawGroups(json, read, add, { detailBatchCell: 4 });
  assert.equal(report.batchNodes, 0);
  assert.deepEqual(report.kept, { "alone-in-delivery": 4 });
  assert.equal(root.children.length, 2, "each object keeps its own chain");
  const wide = chainedBatches();
  assert.equal((await mergeDrawGroups(wide.json, wide.read, wide.add, { detailBatchCell: 16 })).batchNodes, 2);
});
