import assert from "node:assert/strict";
import { paintedCrownFixture } from "./painted-crown.mjs";

export function contourFixtures(base) {
  const styled = structuredClone(base);
  styled.extras = { superspec: {
    lighting: { version: 1, lights: [], ambient: { intensity: 1 }, environment: { source: "none", intensity: 0 }, toneMapping: "none" },
    style: { version: 1, edges: { contours: { enabled: true, strength: 1, width: 2, darken: .25 } } },
  } };
  const excluded = structuredClone(styled);
  for (const node of excluded.nodes) node.extras = { ...node.extras, worldSpecOutline: false };
  const leaves = structuredClone(styled);
  const { geometry, stamp } = paintedCrownFixture(leaves);
  const leaf = leaves.nodes.at(-1);
  leaf.extras = { foliage: true };
  // Expand the crown sheet to cover parts of the station's seams while leaving others visible.
  leaf.scale = [1, 3, 3];
  leaf.translation = [.8, -2.6, -3.5];
  leaves.images[0].uri = "contour-leaf.png";
  leaves.buffers.at(-1).uri = "contour-leaf.bin";
  return [
    ["/fixtures/contours.gltf", JSON.stringify(styled)], ["/fixtures/no-ink.gltf", JSON.stringify(excluded)],
    ["/fixtures/contour-leaf.gltf", JSON.stringify(leaves)], ["/fixtures/contour-leaf.png", stamp], ["/fixtures/contour-leaf.bin", geometry],
  ];
}

function darkened(before, after) {
  return Uint8Array.from({ length: before.width * before.height }, (_, i) =>
    [0, 1, 2].reduce((sum, c) => sum + before.data[4 * i + c] - after.data[4 * i + c], 0) > 18 ? 1 : 0);
}

export async function checkAuthoredContours(page, open, image) {
  const report = {}, lines = {};
  const view = { camera: "4 -4 3", target: "1 -1 1", fov: "42", ao: "off", outline: "off", shadows: "off" };
  await page.addInitScript(() => {
    if (typeof GPUDevice === "undefined") return;
    const createTexture = GPUDevice.prototype.createTexture;
    window.contourTextures = [];
    GPUDevice.prototype.createTexture = function (descriptor) {
      if (descriptor.label) window.contourTextures.push(descriptor.label);
      return createTexture.call(this, descriptor);
    };
  });
  for (const backend of ["webgl", "webgpu"]) {
    const auto = backend === "webgpu" ? "auto" : backend;
    const read = async (asset, settings) => {
      const status = await open(page, asset, auto, backend, { ...view, ...settings });
      assert.equal(status.appearance, "standard");
      return image();
    };
    const off = await read("contours.gltf", { contours: "off" });
    if (backend === "webgpu") assert.deepEqual(await page.evaluate(() =>
      window.contourTextures.filter(label => label === "Contour ink" || label === "output")), [], "Disabled contours keep the direct canvas path");
    const on = await read("contours.gltf");
    if (backend === "webgpu") assert.ok(await page.evaluate(() => window.contourTextures.includes("Contour ink")));
    const excludedOff = await read("no-ink.gltf", { contours: "off" });
    const excluded = await read("no-ink.gltf");
    assert.deepEqual(excludedOff.data, off.data, "Marking a mesh should preserve its shaded draw");
    const mask = lines[backend] = darkened(off, on);
    const count = mask.reduce((sum, ink) => sum + ink, 0);
    const noInk = darkened(excludedOff, excluded).reduce((sum, ink) => sum + ink, 0);
    assert.ok(count > 1000, `${backend} authored contours should draw visible lines (${count} pixels)`);
    assert.equal(noInk, 0, `${backend} outline-ineligible surfaces must still draw without ink`);

    const leafOff = await read("contour-leaf.gltf", { contours: "off" });
    const leafOn = await read("contour-leaf.gltf");
    const leafInk = darkened(leafOff, leafOn);
    const color = leafOff.data, width = leafOff.width;
    const green = i => color[4 * i + 1] > color[4 * i] * 1.7 && color[4 * i + 1] > color[4 * i + 2] * 1.5;
    let occluded = 0, under = 0, outside = 0;
    for (let i = width * 3; i < mask.length - width * 3; i++) {
      const inside = [0, 3, -3, 3 * width, -3 * width].every(offset => green(i + offset));
      if (inside) { occluded += mask[i]; under += leafInk[i]; }
      else outside += leafInk[i];
    }
    assert.ok(occluded > 25 && under < occluded * .08 && outside > 300,
      `${backend} foreground leaf must hide its part of the authored line (${occluded} covered, ${under} leaked, ${outside} outside)`);
    report[backend] = { count, noInk, occluded, under, outside };
  }
  report.shared = lines.webgl.reduce((sum, ink, pixel) => sum + ink * lines.webgpu[pixel], 0);
  assert.ok(report.shared > .65 * Math.min(report.webgl.count, report.webgpu.count), `Contour lines should align across APIs (${JSON.stringify(report)})`);
  return report;
}
