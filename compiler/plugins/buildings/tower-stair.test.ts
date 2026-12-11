import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildExternalStair } from "./external-stair.ts";
import { buildTealTower } from "./teal-tower.ts";
import { cleanOutline } from "./teal-plan.ts";
import { modelKey, modelSources, readModel } from "../../studiospec/src/model.ts";
import { checkPrefab } from "../../studiospec/src/prefab.ts";
import type { ObjectDefinition } from "../../studiospec/src/prefab.ts";

const build = (parameters: Record<string, unknown> = {}, seed = 0, context: Record<string, unknown> = {}) => ({
  parameters,
  context,
  seed,
  signal: new AbortController().signal,
});
const saved = (file: string) =>
  JSON.parse(readFileSync(new URL("../../crates/engine/src/studiospec/" + file, import.meta.url), "utf8"));
function part(root: ObjectDefinition, id: string) {
  const node = root.children?.find((p) => p.id === id);
  assert.ok(node, id);
  return node;
}
function model(root: ObjectDefinition, id: string) {
  return readModel(part(root, id).components?.[0].config ?? {});
}

test("Stock and edited stair placements reconstruct the published kit, independently sized approach, switchbacks and roof", () => {
  const stock = buildExternalStair(build()),
    tall = buildExternalStair(build({ floors: 10, roofUnit: "paired-vents" }));
  for (const [prefab, file] of [
    [stock, "assets/external-stair-block.prefab.json"],
    [tall, "fixtures/external-stair/tall.prefab.json"],
    [
      buildExternalStair(build({ floors: 5, shell: "upper-storeys" })),
      "fixtures/external-stair/upper.prefab.json",
    ],
    ...[4, 5].map((n) => [
      buildExternalStair(build({ floors: n, collidable: false })),
      "fixtures/external-stair/" + n + ".prefab.json",
    ]),
  ] as const) {
    checkPrefab(prefab);
    assert.deepEqual(prefab, saved(String(file)));
  }
  assert.deepEqual(stock, buildExternalStair(build({ height: 37.28 })));
  assert.equal(model(tall.root, "ground-stair-approach").repeat?.count, 2);
  assert.deepEqual(model(tall.root, "ground-stair-approach").repeat?.step, [9.53, 0, 0]);
  assert.deepEqual(model(stock.root, "upper-riser-slim-course").repeat, { count: 5, step: [0, 0, 4.25] });
  assert.deepEqual(model(stock.root, "terminal-riser-course").parameters, { lastCourse: true });
  assert.deepEqual(part(tall.root, "roof-main-unit").transform?.position, [-6.46, -3.97, 47.45]);
  assert.match(model(tall.root, "roof-main-unit").src, /paired-roof-vents/);
  assert.match(model(tall.root, "roof-secondary-unit").src, /roof-chiller/);
  assert.throws(() => buildExternalStair(build({ height: 37.27 })));
  assert.throws(() => buildExternalStair(build({ floors: 2 })));
  assert.throws(() => buildExternalStair(build({ width: 15.71 })));
});

test("Analytic Teal wings grow around the entry, maintain glazing pitch, and retain an independent terminal replacement", () => {
  const stock = buildTealTower(build()),
    wide = buildTealTower(
      build({ width: 65.06, depth: 43.03, floors: 25, roofUnit: "paired-vents", planter: "reception" }, 3),
    );
  for (const [prefab, file] of [
    [stock, "assets/teal-tower.prefab.json"],
    [wide, "fixtures/teal/wide.prefab.json"],
    [buildTealTower(build({ floors: 39, shell: "upper-storeys" })), "fixtures/teal/full-height-upper.prefab.json"],
    [
      buildTealTower(build({ floors: 19, shell: "upper-storeys", roofUnit: "paired-vents" }, 5)),
      "fixtures/teal/upper.prefab.json",
    ],
  ] as const) {
    checkPrefab(prefab);
    assert.deepEqual(prefab, saved(file));
  }
  for (const [root, x, courses] of [
    [stock.root, -31, 38],
    [wide.root, -32.53, 24],
  ] as const) {
    const facade = model(root, "west-office");
    assert.deepEqual(facade.guide?.start, [x, -17]);
    assert.equal(facade.guide?.segments.filter((s) => s.controls).length, 3);
    assert.equal(facade.parameters.courses, courses);
    assert.equal(facade.parameters.courseHeight, 3.72);
    assert.deepEqual(part(root, "podium").transform?.position, [0, 0, 0]);
    const lod = root.components![0].config!;
    assert.equal(lod.distance, 700);
    assert.ok((lod.near as string[]).includes("west-office"));
    assert.ok(!(lod.near as string[]).includes("physics"));
    assert.equal((lod.near as string[]).includes("roof-main-unit"), root === stock.root);
    const terminal = model(root, "terminal-envelope").parameters;
    for (const [wing, l, r, y] of [
      ["west", -22.29, -13.84, -14.8],
      ["east", 10.99, 17.01, -13.55],
    ] as const) {
      const portal = terminal[wing + "Entrance"] as number[][];
      assert.equal(portal.filter(([x, z]) => (x === l || x === r) && z === y).length, 2);
    }
  }
  assert.notEqual(modelKey(model(stock.root, "west-office")), modelKey(model(stock.root, "east-office")));
  assert.ok(modelSources(stock).size < stock.root.children!.length);
  assert.throws(() => buildTealTower(build({ width: 65 })));
  assert.throws(() => buildTealTower(build({ floors: 3 })));
  assert.throws(() => buildTealTower(build({ floors: 39, height: 176.43 })));
  assert.throws(() =>
    readModel({ src: "kit", guide: { start: [0, 0], closed: true, segments: [{ to: [1, 0] }] } }),
  );
  assert.deepEqual(
    cleanOutline([
      [-2, -2],
      [0.995, -2],
      [1, -2],
      [1, 0],
      [3, 0],
      [3, -2],
      [5, -2],
      [5, 2],
      [-2, 2],
    ]),
    [
      [-2, -2],
      [1, -2],
      [1, 0],
      [3, 0],
      [3, -2],
      [5, -2],
      [5, 2],
      [-2, 2],
    ],
  );
});
