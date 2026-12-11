import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { launchBrowser } from "../../tools/browser.mjs";

const root = new URL("../../", import.meta.url);
const sources = new Map([
  ["/three.module.js", "node_modules/three/build/three.module.js"],
  ["/three.core.js", "node_modules/three/build/three.core.js"],
  ["/arena-arris.mjs", "crates/engine/src/worldspec/themes/kowloon/authoring/arena-arris.mjs"],
  ["/adapters/three/src/lighting/materialLook.generated.ts", "adapters/three/src/lighting/materialLook.generated.ts"],
]);
const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  await page.route("http://arena-arris.test/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body:
      '<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>' });
    const file = sources.get(path);
    if (!file) return route.fulfill({ status: 204 });
    const source = await readFile(new URL(file, root), "utf8");
    const body = file.endsWith(".ts") ? stripTypeScriptTypes(source) : source;
    return route.fulfill({ contentType: "text/javascript", body });
  });
  await page.goto("http://arena-arris.test/");
  const result = await page.evaluate(async () => {
    const THREE = await import("/three.module.js");
    const { openArenaArrisReadback } = await import("/arena-arris.mjs");
    const renderer = new THREE.WebGLRenderer();
    const padding = 8, edge = 256 + 2 * padding;
    const color = new THREE.WebGLRenderTarget(edge, edge), previous = new THREE.WebGLRenderTarget(1, 1);
    const packer = openArenaArrisReadback(renderer, edge, edge, padding);
    renderer.setRenderTarget(color);
    renderer.setClearColor(0, 1);
    renderer.clear();
    renderer.setRenderTarget(previous);
    const continued = (distance, inward, offset) => {
      const rise = inward - distance;
      return offset && rise > 0 && distance <= rise ? distance - Math.abs(offset) * rise : distance;
    };
    try {
      for (const [mode, size] of [["red", edge], ["blue", edge], ["halo", edge], ["single", 2 * padding + 1]]) {
        const raw = new Uint16Array(size * size * 4), original = new Uint8Array(raw.length);
        let seed = 12409413;
        const half = () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 16;
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
          const at = 4 * (y * size + x);
          original[at + 1] = (x + 3 * y) % 256;
          original[at + 3] = (5 * x + 8 * y) % 256;
          if (mode === "red" || mode === "blue") {
            raw[at + 2] = 0x3800;
            if (x >= padding && y >= padding && x < size - padding && y < size - padding)
              raw[at + (mode === "blue" ? 2 : 0)] = (y - padding) * 256 + x - padding;
          } else {
            raw[at] = half();
            raw[at + 2] = half();
          }
        }
        const signed = (x, y) => 2 * THREE.DataUtils.fromHalfFloat(raw[(y * size + x) * 4]);
        const expected = original.slice();
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
          const at = 4 * (y * size + x);
          const cx = Math.max(padding, Math.min(size - padding - 1, x));
          const cy = Math.max(padding, Math.min(size - padding - 1, y));
          const dx = cx - x, dy = cy - y, from = signed(cx, cy);
          const distance = Math.min(continued(from, signed(cx + Math.sign(dx), cy), dx),
            continued(from, signed(cx, cy + Math.sign(dy)), dy));
          expected[at] = Math.round(102 * (Math.max(-0.5, distance) + 0.5));
          expected[at + 2] = signed(x, y) < 2 ? Math.round(255 * THREE.DataUtils.fromHalfFloat(raw[at + 2])) : 0;
        }
        const properties = new THREE.DataTexture(original, size, size);
        const emissive = new THREE.DataTexture(raw, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
        properties.needsUpdate = emissive.needsUpdate = true;
        try {
          const maps = packer.read({ width: size, height: size, baseColor: color.texture, normal: color.texture, properties, emissive });
          if (renderer.getRenderTarget() !== previous || !renderer.autoClear) throw Error("Arena altered the caller's render state");
          if (maps.baseColor[3] !== 255 || maps.normal[3] !== 255) throw Error("Arena lost the ordinary map readback");
          for (const [at, value] of maps.properties.entries()) {
            if (value !== expected[at]) throw Error(`${mode} byte ${at}: ${value} instead of ${expected[at]}`);
          }
        } finally {
          properties.dispose();
          emissive.dispose();
        }
      }
      const gl = renderer.getContext(), info = gl.getExtension("WEBGL_debug_renderer_info");
      return { error: gl.getError(), device: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL) };
    } finally {
      renderer.setRenderTarget(null);
      packer.dispose();
      color.dispose();
      previous.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    }
  });
  assert.equal(result.error, 0);
  console.log(`Arena arris packed all binary16 encodings and preserved halo, roughness and alpha on ${result.device}`);
} finally {
  await browser.close();
}
