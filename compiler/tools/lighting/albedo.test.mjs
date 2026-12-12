import assert from "node:assert/strict";
import test from "node:test";
import { faceTransmission } from "./albedo.mjs";

test("staged transmission reads the linear packed channel over transformed UVs", () => {
  const mask = { image: { rgba: Uint8Array.of(255, 255, 255, 0, 0, 0, 0, 255), width: 2, height: 1 },
    channel: 3, scale: 1, offset: 0 };
  const uv = { value: (_, axis) => axis === 0 ? 0.25 : 0.5 };
  const args = { strength: { value: 0.5 }, "color.x": { value: 0.25 }, "color.y": { value: 1 }, "color.z": { value: 0 }, mask };
  const diffuse = [0.8, 0.6, 0.4];
  const left = faceTransmission([0, 1, 2], uv, undefined, diffuse, args);
  const right = faceTransmission([0, 1, 2], uv, { offset: [0.5, 0] }, diffuse, args);
  assert.deepEqual(left, { reflection: diffuse, transmission: [0, 0, 0] });
  assert.deepEqual(right, { reflection: [0.4, 0.3, 0.2], transmission: [0.1, 0.3, 0] });
});
