import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { studioExecutable } from "../../tools/native-executable.mjs";

const root = resolve("generated/edge-glint-brightness");
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, "run-"));
const floats = values => Buffer.from(new Float32Array(values).buffer);
const positions = floats([-1.6,-1,0, 1.6,-1,0, -1.6,1,0, 1.6,1,0]);
const normals = floats([0,0,1, 0,0,1, 0,0,1, 0,0,1]);
const uv = floats([0,0, 1,0, 0,1, 1,1]);
const indices = Buffer.from(new Uint16Array([0,1,2, 2,1,3]).buffer);
const buffer = Buffer.concat([positions, normals, uv, indices]);
const stripe = new PNG({ width: 128, height: 1 });
for (let x = 0; x < stripe.width; x++) {
  const distance = Math.abs((x + .5) / stripe.width - .5) * 9;
  const t = Math.min(1, distance);
  stripe.data[x * 4] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
  stripe.data[x * 4 + 1] = Math.round(255 * Math.min(4, distance) / 4);
  stripe.data[x * 4 + 3] = 255;
}
await writeFile(join(out, "profile.png"), PNG.sync.write(stripe));

const args = { mask: { texture: 0, channel: 0, scale: 1, offset: 0 },
  distance: { texture: 0, channel: 1, scale: 4, offset: 0 }, coverage: { value: 1 }, screenWidth: { value: 2 },
  specular: { value: 0 }, diffuse: { value: .62 }, directDiffuse: { value: .36 } };
const fixture = {
  asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
  materials: [{ name: "Edge brightness witness", pbrMetallicRoughness: {
    baseColorFactor: [.22,.24,.26,1], metallicFactor: 0, roughnessFactor: .76 } }],
  extras: { superspec: { lighting: { version: 1, lights: [{ kind: "directional", role: "sun", direction: [0,-1,0],
    color: [1,1,1], intensity: 1.6, castsShadow: false }], ambient: { intensity: .32 },
    environment: { source: "none", intensity: 0 }, toneMapping: "none" } } },
  textures: [{ source: 0 }], images: [{ uri: "profile.png" }],
  buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${buffer.toString("base64")}` }],
  bufferViews: [positions, normals, uv, indices].map((data, index, fields) => ({ buffer: 0, byteLength: data.length,
    byteOffset: fields.slice(0, index).reduce((sum, field) => sum + field.length, 0) })),
  accessors: [{ type: "VEC3", componentType: 5126, count: 4, bufferView: 0, min: [-1.6,-1,0], max: [1.6,1,0] },
    { type: "VEC3", componentType: 5126, count: 4, bufferView: 1 },
    { type: "VEC2", componentType: 5126, count: 4, bufferView: 2 },
    { type: "SCALAR", componentType: 5123, count: 6, bufferView: 3 }],
};
const brightnesses = { off: null, zero: { value: 0 }, half: { value: .5 }, implicit: undefined, double: { value: 2 },
  packed: { texture: 0, channel: 3, scale: .5, offset: 0 } };
const ambientOnly = { "dark-base": .12, "dark-edge": .12, "bright-base": 1.3, "bright-edge": 1.3 };
for (const [name, brightness] of Object.entries(brightnesses)) {
  const model = structuredClone(fixture);
  if (brightness !== null) model.materials[0].extras = { materialSpec: { version: 2, live: [{ id: "edgeGlint", version: 2,
    stage: "shading-normal", arguments: { ...args, ...(brightness === undefined ? {} : { brightness }) } }] } };
  await writeFile(join(out, `${name}.gltf`), JSON.stringify(model));
}
for (const [name, intensity] of Object.entries(ambientOnly)) {
  const model = structuredClone(fixture);
  model.extras.superspec.lighting.lights[0].intensity = 0.00001;
  model.extras.superspec.lighting.ambient.intensity = intensity;
  if (name.endsWith("edge")) model.materials[0].extras = { materialSpec: { version: 2, live: [{ id: "edgeGlint", version: 2,
    stage: "shading-normal", arguments: args }] } };
  await writeFile(join(out, `${name}.gltf`), JSON.stringify(model));
}

const ui = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
const server = spawn(studioExecutable(), ["serve", "--artifacts", out, "--ui", ui], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
const closed = once(server, "close");
const origin = await new Promise((done, fail) => {
  server.once("error", fail);
  server.once("exit", code => fail(Error(`Native viewer exited ${code}`)));
  server.stderr.on("data", chunk => { const address = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk.toString()); if (address) done(address[0]); });
});
const linear = byte => byte <= 10 ? byte / 255 / 12.92 : ((byte / 255 + .055) / 1.055) ** 2.4;
let browser;
try {
  browser = await launchBrowser({ webgpu: true });
  const page = await browser.newPage({ viewport: { width: 512, height: 320 }, deviceScaleFactor: 1 });
  for (const backend of ["webgl", "webgpu"]) {
    const frames = {};
    for (const name of [...Object.keys(brightnesses), ...Object.keys(ambientOnly)]) {
      const query = new URLSearchParams({ gltf: `/artifacts/${name}.gltf`, renderer: backend, graphics: "high", platform: "baseline",
        gpuprobe: "", camera: "0,-4,0", target: "0,0,0", fov: "42", edgeboost: "off", ao: "off", aa: "none", bloom: "off", warmup: "off" });
      await page.goto(`${origin}/native.html?${query}`);
      await page.addStyleTag({ content: "header,.caption{display:none!important}main.file-preview{height:100dvh}" });
      const status = page.locator('#status:is([data-state="ready"],[data-state="error"])');
      await status.waitFor({ state: "attached", timeout: 30000 });
      assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
      assert.equal(await page.evaluate(() => window.__worldSpecView.backend), backend);
      await page.evaluate(() => window.__worldSpecView.settle?.());
      await waitForFrames(page);
      frames[name] = PNG.sync.read(await page.locator("#viewport canvas").screenshot());
    }
    assert.ok(frames.zero.data.equals(frames.off.data), `${backend} zero retains the ordinary material.`);
    assert.ok(frames.half.data.equals(frames.packed.data), `${backend} packed brightness retains its value.`);
    const { width, height } = frames.implicit;
    const profile = name => Array.from({ length: width }, (_, x) => {
      const at = (Math.floor(height / 2) * width + x) * 4 + 1;
      return linear(frames[name].data[at]) - linear(frames.off.data[at]);
    });
    const full = profile("implicit"), half = profile("half"), double = profile("double");
    const peak = Math.max(...full);
    // WebGL draws plain PBR: the live operation must leave the ordinary material untouched there.
    if (backend === "webgl") {
      assert.ok(peak < .005, `webgl draws the ordinary material without the edge operation. Peak ${peak}.`);
      continue;
    }
    assert.ok(peak > .035, `${backend} draws a measurable edge response. Peak ${peak}.`);
    const normalizedError = (response, scale) => Math.max(...response.map((value, i) => Math.abs(value / scale - full[i]))) / peak;
    assert.ok(normalizedError(half, .5) < .09 && normalizedError(double, 2) < .09,
      `${backend} changing brightness preserves the normalized stripe profile.`);
    const center = frame => linear(frame.data[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 1]);
    const relativeLift = name => center(frames[`${name}-edge`]) / center(frames[`${name}-base`]) - 1;
    assert.ok(relativeLift("bright") > .15 && relativeLift("dark") < relativeLift("bright") * .45,
      `${backend} retains stronger relative gleam on brighter diffuse light. Dark ${center(frames["dark-base"])} + ${relativeLift("dark")}, bright ${center(frames["bright-base"])} + ${relativeLift("bright")}.`);
    console.log(`${backend} preserved the edge profile at half and double brightness and attenuated shadow glint.`);
  }
} finally {
  await browser?.close();
  if (server.exitCode === null) server.kill();
  await closed;
}
