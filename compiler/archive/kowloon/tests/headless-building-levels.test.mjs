// The building bake shades a prototype through a project that regenerates the building item
// from parameters derived in editor/city-project.ts. Those must describe the building the
// compiled scene drew, including its graphics detail, or the bake's receivers are another
// building's. Run after `npm run build:headless`; the native half needs STUDIO_CLI (or
// target/release/superspec-studio) built from the same tree.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { bakeInputIdentity } from "../tools/headless/bake-identity.mjs";
import { libraryPath } from "../tools/libraries.mjs";

const cpu = new URL("../generated/headless/cpu.js", import.meta.url);
const built = existsSync(cpu);
const { modelsOf, cityProject, decodePacket, atlasLayouts } = built ? await import(cpu.href) : {};

test("a WebGL map rebuild preserves the native publication key", async t => {
  const generated = new URL("../generated/", import.meta.url);
  await mkdir(generated, { recursive: true });
  const directory = await mkdtemp(fileURLToPath(new URL("headless-bake-identity-", generated)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifacts = new URL(`${pathToFileURL(directory).href}/`);
  const studio = new URL("studio", artifacts);
  const native = new URL("cpu.js", artifacts), webgl = new URL("core.js", artifacts);
  const renderer = { gl: { RENDERER: "renderer", VERSION: "version", getParameter: field => field } };
  await writeFile(studio, "studio compiler fixture");

  const bakeSource = fileURLToPath(new URL("../browser/renderer/bake.ts", import.meta.url)).replaceAll("\\", "/");
  async function bundle(entry, changed) {
    const input = fileURLToPath(new URL(`../tools/headless/${entry}.ts`, import.meta.url));
    const plugins = changed ? [{
      name: "changed-webgl-map",
      enforce: "pre",
      transform(code, id) {
        if (id.replaceAll("\\", "/") !== bakeSource) return;
        const original = 'if (name === "base color") spec.colorSpace = THREE.SRGBColorSpace;';
        assert.ok(code.includes(original), "the WebGL map test must change the GPU route");
        return code.replace(original, 'if (name === "base color") spec.colorSpace = THREE.NoColorSpace;');
      },
    }] : [];
    const result = await build({ configFile: false, logLevel: "error", plugins, build: { ssr: input, write: false } });
    const [artifact] = result.output;
    assert.equal(result.output.length, 1, "all route code is in its hashed artifact");
    return artifact.code;
  }

  await writeFile(native, await bundle("cpu", false));
  const nativeBefore = await bakeInputIdentity(studio, undefined, artifacts);
  await writeFile(webgl, await bundle("core", false));
  const gpuBefore = await bakeInputIdentity(studio, renderer, artifacts);
  await writeFile(native, await bundle("cpu", true));
  await writeFile(webgl, await bundle("core", true));
  assert.equal(await bakeInputIdentity(studio, undefined, artifacts), nativeBefore);
  const gpuAfter = await bakeInputIdentity(studio, renderer, artifacts);
  assert.notEqual(gpuAfter, gpuBefore);

  await appendFile(native, "\nexport const changedCpuInput = true;\n");
  assert.notEqual(await bakeInputIdentity(studio, undefined, artifacts), nativeBefore);
  assert.notEqual(await bakeInputIdentity(studio, renderer, artifacts), gpuAfter);
});

function packetOf(attributes) {
  return {
    manifest: {
      meshes: [{ objectId: "city/prototype" }],
      architecture: { metadata: [{ kind: "city", children: [{ id: "prototype", kind: "building", attributes: { position: [0, 0, 0], ...attributes } }] }] },
    },
  };
}

test("a building's shading model carries its graphics detail and front trade", { skip: !built && "generated/headless/cpu.js is not built" }, () => {
  const parameters = attributes => modelsOf(packetOf(attributes)).models[0].parameters;
  const authored = parameters({ floors: 5, seed: 8 });
  assert.equal("graphicsDetail" in authored, false);
  for (const level of [0, 1, 2]) {
    const { graphicsDetail, ...rest } = parameters({ floors: 5, seed: 8, "graphics-detail": level });
    assert.equal(graphicsDetail, level);
    assert.deepEqual(rest, authored, "the level changes nothing else");
  }
  assert.equal(parameters({ model: "reference-corner", "graphics-detail": 2 }).graphicsDetail, 2);
  assert.equal("variantBudget" in authored, false, "unstated, the budget is the level's own");
  for (const budget of [0, 1, 8, 64]) {
    const { variantBudget, ...rest } = parameters({ floors: 5, seed: 8, "variant-budget": budget });
    assert.equal(variantBudget, budget);
    assert.deepEqual(rest, authored, "the budget changes nothing else");
  }
  const both = parameters({ model: "reference-corner", "graphics-detail": 1, "variant-budget": 16 });
  assert.deepEqual([both.graphicsDetail, both.variantBudget], [1, 16]);
  const traded = parameters({ floors: 5, seed: 8, "front-trade": "grocer" });
  assert.equal(traded.shopPlans[0][0], "open");
  assert.equal(traded.tradePlans[0][0], "grocer");
  assert.deepEqual(parameters({ floors: 5, seed: 8 }), authored, "a front trade leaves the shared families alone");
  const facades = ["shophouse", "verandah", "postwar"].map(facade =>
    parameters({ facade, floors: 5, seed: 8, "graphics-detail": 2, "front-trade": "grocer" }));
  assert.deepEqual(facades.map(p => p.facadeLayout), ["shophouse", "verandah", "postwar"]);
  assert.equal(parameters({ facade: "shophouse", "facade-kit": "shared" }).sharedKit, true);
  assert.equal(parameters({ facade: "postwar", "facade-kit": "shared", projection: "staggered" }).projection, "staggered");
  assert.equal(parameters({ facade: "postwar", "facade-kit": "shared", projection: "overbuild" }).projection, "overbuild");
  assert.equal(facades[0].sharedKit, true);
  assert.equal("sharedKit" in parameters({ facade: "shophouse", "facade-kit": "legacy" }), false);
  assert.equal(new Set(facades.map(p => p.paint)).size, 3);
  for (const p of facades) {
    assert.equal(p.graphicsDetail, 2);
    assert.equal(p.tradePlans[0][0], "grocer");
  }
  for (const detail of [0, 1, 2]) {
    const packet = packetOf({ facade: "shophouse", "graphics-detail": detail });
    const { models } = modelsOf(packet);
    assert.equal(models[0].slots["shared-wall"], detail === 0 ? "render-paint" : undefined);
    assert.equal(models[0].slots["shared-glass"], detail === 0 ? "window-glass" : undefined);
    assert.equal(models[0].slots["shared-trim"], detail === 0 ? "balcony-concrete" : undefined);
    const project = cityProject(models, packet, {});
    const entry = JSON.parse(project.modules[project.models[0].entry]);
    assert.deepEqual(entry.layers["shared-wall"]?.map(layer => [layer.entry, layer.follow]), detail === 0 ?
      entry.layers.wall.map(layer => [layer.entry, layer.follow]) : undefined);
    const facade = JSON.parse(project.modules["@kowloon/building/facade-side.item.json"]);
    assert.deepEqual(entry.layers["shared-trim"], detail === 0 ? facade.layers["suspended-concrete"] : undefined);
  }
});

const host = built ? await import("../tools/headless/host.mjs") : undefined;
const native = host && existsSync(host.studio);

test("the configured headless host identifies its Studio executable", { skip: !native && "the native Studio CLI is not built" }, async () => {
  assert.equal(await host.bakeIdentity(), await bakeInputIdentity(host.studio));
});

test("one material density follows placed ItemSpec geometry in world meters",
  { skip: !native && "the native Studio CLI or generated/headless/cpu.js is not built" }, async () => {
    const wall = "@kowloon/building/wall.item.json", finish = "matte.material.ts";
    const project = cityProject([], { manifest: {} }, {});
    const unit = { kind: "item", entry: wall, slots: { concrete: "matte" },
      parameters: { width: 1, depth: 0.25, height: 1 } };
    const { metadata, layouts } = await host.compile("shade-layouts", {
      ...project, entry: finish, includeScenePacket: false, resolution: 512, texelDensities: { matte: 64 },
      modules: { [wall]: project.modules[wall],
        [finish]: 'import { defineMaterial, vec3 } from "@superspec/material/v1"; export default defineMaterial({ name: "Matte", base: { baseColor: vec3(0.5) } });' },
      models: [{ ...unit, id: "unit" }, { ...unit, id: "scaled",
        transform: [[0, 2, 0], [-3, 0, 0], [0, 0, 1.5], [8, -5, 4]] }],
      materials: [{ id: "matte", entry: finish, parameters: {}, meshes: [] }],
    });
    assert.ok(layouts, metadata.layoutError);
    const expectedExtents = { unit: [1, 0.25, 1], scaled: [0.75, 2, 1.5] };
    const receivers = [...atlasLayouts(layouts).values()];
    assert.equal(receivers.length, 2);
    for (const receiver of receivers) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      assert.equal(receiver.density, 64);
      for (let i = 0; i < receiver.records.length; i += layouts.record) {
        const row = receiver.records.subarray(i, i + layouts.record);
        for (let corner = 0; corner < 3; corner++) {
          const p = 8 + 3 * corner;
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], row[p + axis]);
            max[axis] = Math.max(max[axis], row[p + axis]);
          }
          const next = (corner + 1) % 3, q = 8 + 3 * next;
          const meters = Math.hypot(...[0, 1, 2].map(axis => row[q + axis] - row[p + axis]));
          const u = (row[32 + 2 * next] - row[32 + 2 * corner]) * receiver.width;
          const v = (row[33 + 2 * next] - row[33 + 2 * corner]) * receiver.height;
          assert.ok(Math.abs(Math.hypot(u, v) / meters - 64) < 0.001, receiver.id);
        }
      }
      assert.deepEqual(max.map((value, i) => value - min[i]), expectedExtents[receiver.id.split("/")[0]]);
    }
  });

test("the shading project regenerates the meshes the compiled building delivers at every level",
  { skip: !native && "the native Studio CLI or generated/headless/cpu.js is not built", timeout: 600_000 }, async () => {
    const counts = [];
    // The last case states a budget other than its level's own (2 at level 1): the project must
    // regenerate that building's catalogue picks, not the level's.
    for (const [level, budget, facade, kit] of [[undefined], [1], [2], [1, 16], [3, undefined, "postwar"], [3, undefined, "verandah"],
      [1, undefined, "shophouse", "legacy"], [1, undefined, "verandah", "legacy"],
      [2, undefined, "postwar", "legacy"], [0, undefined, "verandah"]]) {
      const detail = (level === undefined ? "" : ` graphics-detail="${level}"`) + (budget === undefined ? "" : ` variant-budget="${budget}"`);
      const layout = facade ? ` facade="${facade}"${kit ? ` facade-kit="${kit}"` : ""}` : "";
      const storeys = level === 3 && facade === "postwar" ? 'floors="4-5" start-floor="3" balconies="1:3:1:on"' : 'floors="5"';
      const context = level === 3 && facade === "verandah"
        ? ' corner="round" projection="none" street-sides="1 2" front-trade="grocer"' : "";
      const source = `<architecture version="1" id="building-0"><city><building id="prototype" position="0 0 0" ${storeys} seed="8"${detail}${layout}${context} /></city></architecture>`;
      const packet = decodePacket(await host.compile("aml-scene", { source, revision: 1 }));
      assert.ok(packet.manifest.success, JSON.stringify(packet.manifest.diagnostics));
      const { models, owners } = modelsOf(packet);
      assert.equal(models.length, 1);
      assert.equal(models[0].parameters.variantBudget, budget);
      assert.deepEqual(models[0].parameters, packet.manifest.architecture.itemParameters.prototype);
      const project = cityProject(models, packet, {});
      // The bundle carries its own copy of every item definition and recipe, which the project
      // hands to the native compiler. A copy older than the tree regenerates another building.
      if (level === undefined) {
        const bundledModules = cityProject([], packet, {}).modules;
        assert.ok("@kowloon/building/building.item.json" in bundledModules);
        for (const [name, bundled] of Object.entries(bundledModules)) {
          const source = name.startsWith("@") && libraryPath(name);
          assert.ok(source, name);
          assert.equal(bundled, await readFile(source, "utf8"), `${name} changed after generated/headless was built: run npm run build:headless`);
        }
      }
      for (const name of ["concrete-plain.png", "concrete-fine-sand.png"])
        project.assets["textures/" + name] = await readFile(new URL("../crates/engine/src/materialspec/assets/textures/" + name, import.meta.url));
      const { metadata, layouts } = await host.compile("shade-layouts", { ...project, includeScenePacket: false });
      assert.ok(layouts, metadata.layoutError);
      const toWorld = id => { const at = id.indexOf("/"); return owners.get(id.slice(0, at)) + id.slice(at); };
      const delivered = packet.manifest.meshes.filter(mesh => mesh.visible).map(mesh => mesh.id).sort();
      const regenerated = Object.values(metadata.items).flatMap(item => item.parts.flatMap(part => part.meshes)).map(toWorld).sort();
      assert.deepEqual(regenerated, delivered, `level ${level}`);
      if (level === 3 && facade === "verandah") {
        for (const part of ["ultra-roof", "balcony-accessories", "entry-details"]) {
          assert.ok(delivered.some(id => id.includes(`/part/${part}`)), `expected Ultra part ${part}`);
        }
      }
      // Every receiver the bake would shade, balconies, shop rooms and trees included, is a delivered mesh.
      const visible = new Set(delivered);
      assert.deepEqual(Object.keys(metadata.shading).map(toWorld).filter(id => !visible.has(id)), [], `level ${level}`);
      // The bake draws each receiver from its regenerated layout (browser/renderer/atlas.ts), so a
      // layout must hold exactly the triangles the compiled scene delivers for that mesh. This is
      // what tools/kowloon-export/bake-buildings.mjs checks on the balconies after a bake.
      const indexCounts = new Map(packet.manifest.meshes.filter(mesh => mesh.visible).map(mesh => [mesh.id, mesh.indexCount]));
      const charts = atlasLayouts(layouts);
      let receivers = 0, balconies = 0;
      for (const local of Object.keys(metadata.shading)) {
        const chart = charts.get(local);
        if (!chart) continue; // Catalog stock keeps its own texture coordinates and is not charted.
        const id = toWorld(local);
        assert.equal(chart.triangles * 3, indexCounts.get(id), `level ${level}: ${id}`);
        receivers++;
        if (/\/balcony\/balcony\/[^/]+$|\/verandah[^/]*\//.test(id)) balconies++;
      }
      assert.ok(receivers > 50, `level ${level} ${facade ?? "legacy"}: ${receivers} charted receivers`);
      if (facade === "verandah") assert.ok(balconies > 0, `level ${level}: expected balcony receivers`);
      if (budget === undefined && !facade) counts.push(packet.manifest.indexCount);
    }
    assert.ok(counts[0] > counts[1] && counts[1] > counts[2], `index counts by level ${counts}`);
  });
