import assert from "node:assert/strict";
import { test } from "node:test";
import { StudioPreview } from "../../browser/runtime/studio-preview.ts";

test("automatic preview waits for the draft before refining in the background", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const preview = new StudioPreview(50);
  const requests: [boolean, number][] = [];
  preview.request(3, "automatic", 10, (draft, packet) => requests.push([draft, packet]));
  context.mock.timers.tick(10);
  assert.deepEqual(requests, [[true, 6]]);
  assert.equal(preview.stage(6), "draft");
  context.mock.timers.tick(200);
  assert.deepEqual(requests, [[true, 6]]);
  assert.equal(preview.displayed(3), true);
  context.mock.timers.tick(50);
  assert.equal(preview.stage(6), undefined);
  assert.equal(preview.stage(7), "refinement");
  assert.deepEqual(requests, [[true, 6], [false, 7]]);
  assert.equal(preview.displayed(3), false);
});

test("a new revision supersedes queued refinement and explicit modes compile once", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const preview = new StudioPreview(50);
  const requests: [number, boolean][] = [];
  preview.request(1, "automatic", 0, draft => requests.push([1, draft]));
  preview.displayed(1);
  preview.request(2, "draft", 0, draft => requests.push([2, draft]));
  assert.equal(preview.stage(2), undefined);
  assert.equal(preview.displayed(1), false);
  assert.equal(preview.displayed(2), false);
  preview.request(3, "finished", 0, draft => requests.push([3, draft]));
  preview.displayed(3);
  context.mock.timers.tick(100);
  assert.deepEqual(requests, [[1, true], [2, true], [3, false]]);
});
