import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { launchBrowser } from "../../tools/browser.mjs";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";

// Bake the actual two-wing office fixture and exercise camera selection through
// the published world controller. A completed bake can be reused for diagnosis.
const root = resolve("generated/building-component-lods");
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, "run-"));
const baked = process.env.COMPONENT_LOD_BAKE ? resolve(process.env.COMPONENT_LOD_BAKE) : join(out, "baked");
if (!process.env.COMPONENT_LOD_BAKE) {
  const cli = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
  const budget = { texelsPerMeter: 1.5, probeSpacing: 4, bounces: 1, maxSamples: 16, probeSamples: 16, reflections: "off" };
  const { stdout } = await promisify(execFile)(cli, ["bake", "crates/engine/src/construction/fixtures/mid-rise-offices.aml",
    "--out", baked, "--resolution", "512", "--receivers", "hybrid", "--bake-budget", JSON.stringify(budget), "--json"],
  { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(JSON.parse(stdout).success, true);
}
const bytes = await readFile(join(baked, "scene.glb"));
const doc = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
const lighting = doc.scenes[doc.scene].extras.superspec.lighting;
assert.ok(lighting.lightmapPages?.length && lighting.probes, "the fixture must exercise the baked receiver path");
const chains = doc.nodes.filter(node => node.name?.startsWith("setback-office/") && node.extensions?.MSFT_lod)
  .map(node => [node.name, ...node.extensions.MSFT_lod.ids.map(id => doc.nodes[id].name)]);
assert.ok(chains.length > 1, "independent chains in a single generated building");
const ui = resolve(process.env.LOD_VIEWER ?? "generated/native-viewer");
const server = spawn(studioExecutable(), ["serve", "--ui", ui, "--artifacts", baked],
  { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
let browser;
try {
  const address = await new Promise((ready, fail) => {
    createInterface({ input: server.stderr }).on("line", line => {
      const match = line.match(/listening at (http:\/\/[^/\s]+)/);
      if (match) ready(match[1]);
    });
    server.once("error", fail);
    server.once("exit", code => fail(Error("Viewer service exited with code " + code)));
  });
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1080, height: 720 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => {
    if (entry.type() === "warning" && /MSFT_lod|unavailable lightmap page/.test(entry.text())) errors.push(entry.text());
  });
  await page.goto(address + "/native.html?gltf=/artifacts/scene.glb&renderer=webgl&graphics=high&gpuprobe&warmup=off");
  await page.locator('#status:is([data-state="ready"],[data-state="error"])').waitFor({ state: "attached", timeout: 180000 });
  assert.equal(await page.locator("#status").getAttribute("data-state"), "ready", await page.locator("#status").textContent());
  const result = await page.evaluate(async chains => {
    const { scene, camera, render, settle, inspectLighting } = window.__worldSpecView;
    const names = new Map();
    scene.traverse(node => names.set(node.userData.name ?? node.name, node));
    const entries = chains.map(levels => {
      const source = names.get(levels[0]);
      let bounds;
      source.traverse(node => {
        if (!node.isMesh) return;
        node.geometry.computeBoundingBox();
        const local = node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld);
        if (bounds) bounds.union(local); else bounds = local;
      });
      return { levels, center: bounds.getCenter(camera.position.clone()) };
    });
    const front = entries.filter(({ levels }) => levels[0].includes("/mass/base/facade/0/0/")
      && levels[0].includes("/office-pressure-cap/")).sort((a, b) => a.center.x - b.center.x);
    const west = front[0], east = front.at(-1);
    const lobby = entries.find(({ levels }) => levels[0].includes("/lobby/") && levels[0].includes("/office-glazed-entry-frame/"));
    if (!west || !east || !lobby) throw Error("Expected two end bays and a lobby on the stepped office");
    const inspectRendition = root => {
      let result;
      root.traverseVisible(object => {
        if (result || !object.isMesh) return;
        const { index, attributes, groups } = object.geometry;
        const materialIndex = groups[0]?.materialIndex ?? 0;
        const material = [object.material].flat()[materialIndex];
        if (!material?.isMeshStandardMaterial || material.transparent) return;
        const first = groups[0]?.start ?? 0;
        const [a, b, c] = [first, first + 1, first + 2].map(i => index ? index.getX(i) : i);
        const [p, q, r] = [a, b, c].map(i => camera.position.clone().fromBufferAttribute(attributes.position, i));
        const normal = q.clone().sub(p).cross(r.clone().sub(p)).normalize();
        const point = p.add(q).add(r).multiplyScalar(1 / 3).applyMatrix4(object.matrixWorld);
        result = inspectLighting({ object, face: { a, b, c, normal, materialIndex }, point,
          barycoord: camera.position.clone().setScalar(1 / 3) });
      });
      return result;
    };
    const samples = [];
    camera.fov = 70; camera.updateProjectionMatrix();
    for (const [pose, witness, distance] of [["lobby", lobby, 3], ["west", west, 3], ["east", east, 3],
      ["across-street", lobby, 150], ["return-west", west, 3]]) {
      camera.position.copy(witness.center); camera.position.z += distance;
      camera.lookAt(witness.center); camera.updateMatrixWorld(); render(); await settle?.(); render();
      const visible = new Map();
      scene.traverseVisible(node => visible.set(node.userData.name ?? node.name, node));
      const active = entry => {
        const levels = entry.levels.flatMap((name, i) => visible.has(name) ? [i] : []);
        if (levels.length > 1) throw Error("Two renditions of " + entry.levels[0] + " are visible");
        return levels[0] ?? -1;
      };
      const counts = {};
      for (const entry of entries) {
        const level = active(entry);
        if (level >= 0) counts[level] = (counts[level] ?? 0) + 1;
      }
      // View culling hides a bay outside the view whole: only a shown bay has lighting to inspect.
      const bayLighting = [west, east].flatMap(entry => {
        const level = active(entry);
        return level < 0 ? [] : [inspectRendition(visible.get(entry.levels[level]))];
      });
      samples.push({ pose, west: active(west), east: active(east), lobby: active(lobby), counts, bayLighting,
        position: camera.position.toArray() });
    }
    return { west: west.levels[0], east: east.levels[0], lobby: lobby.levels[0],
      span: east.center.x - west.center.x, groups: entries.length, samples };
  }, chains);
  await writeFile(join(out, "selection.json"), JSON.stringify(result, null, 2));
  const [lobby, west, east, across, back] = result.samples;
  assert.ok(result.span > 25, "the witnesses occupy opposite ends of the same street elevation");
  assert.equal(lobby.lobby, 0);
  // The far bay never takes the near level: it draws a coarser one, or nothing once view culling hides it.
  for (const sample of [west, back]) assert.ok(sample.west === 0 && sample.east !== 0, JSON.stringify(sample));
  assert.ok(east.west !== 0 && east.east === 0, JSON.stringify(east));
  assert.ok(across.lobby > 0 && across.west > 0 && across.east > 0, JSON.stringify(across));
  for (const sample of [west, east, back]) assert.ok(sample.bayLighting.length > 0, JSON.stringify(sample));
  for (const sample of result.samples) for (const surface of sample.bayLighting) {
    assert.match(surface.indirect, /^Baked (surface lightmap|light probes)$/, JSON.stringify(sample));
  }
  assert.deepEqual(errors, []);
  console.log("Published, baked office component LOD passed", result.groups, "groups", out);
} finally {
  await browser?.close(); server.kill();
}
