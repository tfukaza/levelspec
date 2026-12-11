import assert from "node:assert/strict";
import test from "node:test";
import { findMaterialsCli } from "./materials-cli.mjs";
import { layoutRectangles, rectangleAtlasCommand } from "./rectangle-atlas.mjs";

test("rectangle layout preserves class pages, crop alignment and ordered ties", async () => {
  const cells = [[7, 7, 0], [3, 5, 1], [3, 3, 0], [3, 3, 0], [2, 2, 1], [12, 12, 0]]
    .map(([width, height, pageClass]) => ({ width, height, class: pageClass }));
  const expected = [
    { width: 12, height: 8, items: [{ cell: 0, x: 0, y: 0 }, { cell: 2, x: 7, y: 0 }, { cell: 3, x: 7, y: 3 }] },
    { width: 4, height: 8, items: [{ cell: 1, x: 0, y: 0 }, { cell: 4, x: 0, y: 5 }] },
    { width: 12, height: 12, items: [{ cell: 5, x: 0, y: 0 }] },
  ];
  assert.deepEqual(await layoutRectangles(cells, 12, 4), expected);
  const oversized = [{ width: 13, height: 3, class: 0 }];
  await assert.rejects(layoutRectangles(oversized, 12, 4), /cell 0/);
  await assert.rejects(layoutRectangles(cells, 12, 5), /alignment/);
  const cli = await findMaterialsCli(undefined, [rectangleAtlasCommand]);
  if (cli) {
    assert.deepEqual(await layoutRectangles(cells, 12, 4, cli), expected);
    await assert.rejects(layoutRectangles(oversized, 12, 4, cli), /cell 0/);
    await assert.rejects(layoutRectangles(cells, 12, 5, cli), /alignment/);
  }
});
