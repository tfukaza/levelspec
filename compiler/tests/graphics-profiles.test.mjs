import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { selectStudioProfile, studioCaptureContext, studioProfileOption, studioRenderProfiles } from "../editor/studio-render-profiles.ts";
import { DEFAULT_GRAPHICS_PLATFORM, GRAPHICS_PLATFORMS, GRAPHICS_PRESETS, GRAPHICS_VARIANTS, defaultGraphicsPreset,
  detectBrowserGraphicsPlatform, detectGraphicsPlatform, graphicsPlatformSignals, graphicsBundlePreset,
  graphicsBundleEntry, graphicsBundleUrl, graphicsDeliveryPreset, graphicsParameterOverrides, graphicsPackSuffix, graphicsPackUrl, isGraphicsPreset, resolveGraphicsParameters,
  createRenderRuntimeProfile, loadRenderProfileFile, resolveGraphicsSettings, resolveRenderDiagnostics, resolveRenderProfile, writeRenderProfile } from "#render-engine/profiles";
import { entityDelivery, readGraphicsDelivery, resolveStudioDeliveryTiers } from "../tools/delivery/graphics-delivery.mjs";
import { prepareEntityVisuals, selectEntityLevels } from "../tools/delivery/profiled-visual.mjs";
import { batchStaticDraws } from "../tools/delivery/static-draws.mjs";
import { streamsPublishedTextures } from "../adapters/three/src/publishedGeometry.ts";

test("every Studio name resolves through a portable version-1 profile file", async () => {
  assert.deepEqual(studioRenderProfiles.map(p => p.name), ["lowest", "very-low", "low", "medium", "high", "very-high", "ultra"]);
  const base = { version: 1, platform: "baseline", lodPolicy: { mode: "distance", distances: [0, 8, 32] } };
  for (const [index, profile] of studioRenderProfiles.entries()) {
    const selected = selectStudioProfile(base, profile.option);
    const loaded = await loadRenderProfileFile(new URL("data:application/json," + encodeURIComponent(JSON.stringify(selected))));
    assert.equal(studioProfileOption(loaded.profile), profile.option);
    assert.equal(loaded.settings.meshLevelOffset, [3, 2, 1, 0, 0, 0, 0][index]);
    assert.equal(loaded.settings.maxTextureDensity, [.125, .125, .25, .5, 1, 1, 1][index]);
    assert.equal(loaded.settings.detailFirst, profile.name === "ultra");
    assert.deepEqual(loaded.settings.lodPolicy.distances, base.lodPolicy.distances);
  }
  const lowest = selectStudioProfile(base, "studio:lowest");
  assert.equal(resolveRenderProfile(lowest).settings.materialLevelOffset, 3);
  const high = selectStudioProfile(lowest, "medium");
  assert.equal(high.meshLevelOffset, undefined);
  assert.equal(high.materialLevelOffset, undefined);
  await assert.rejects(loadRenderProfileFile(new URL("data:application/json,%7B%22version%22:2%7D")), /version/i);
});

test("capture records distinguish Studio labels, saved IDs and the actual capped settings", () => {
  const overrides = { cpu: { drawBudget: 325 }, gpu: { renderScale: 0.75 }, assets: { texelDensity: 0.375 } };
  for (const [index, option] of ["studio:lowest", "very-low", "low", "medium", "high", "very-high", "ultra"].entries()) {
    const selected = selectStudioProfile({ version: 1, platform: "baseline", overrides }, option);
    const live = resolveRenderProfile(selected), applied = { ...live.settings, lodPolicy: { mode: "distance", distances: [0, 12] } };
    const { studioGraphics: saved } = studioCaptureContext(live, applied);
    assert.equal(saved.label, ["Lowest", "Very Low", "Low", "Medium", "High", "Very High", "Ultra"][index]);
    assert.equal(saved.option, option);
    assert.equal(saved.preset, index === 0 ? "very-low" : option);
    assert.deepEqual(saved.settings, applied);
    assert.equal(saved.settings.renderScale, 0.75);
    assert.deepEqual(saved.parameters, live.parameters);
    assert.equal(saved.parameters.cpu.drawBudget, live.drawBudget);
    assert.equal(saved.platform, "baseline");
  }
  const { studioGraphics: capped } = studioCaptureContext(resolveRenderProfile({ version: 1, quality: "high", platform: "phone-wifi" }));
  assert.deepEqual([capped.label, capped.preset, capped.settings.sunShadowMapSize, capped.parameters.gpu.sunShadowSize, capped.variant],
    ["High", "high", 1024, 1024, "reduced"]);
  assert.ok(capped.changed.some(change => change.parameter === "gpu.sunShadowSize" && change.reason === "cap"));
});

test("a link, a profile file or a host selects streamed or upfront asset loading", () => {
  const streamed = resolveRenderProfile(undefined, new URLSearchParams("graphics=high"));
  assert.equal(streamed.diagnostics.loading.assets, "streamed");
  assert.equal(streamsPublishedTextures(streamed.diagnostics), true);
  const linked = resolveRenderProfile(undefined, new URLSearchParams("graphics=high&assets=upfront"));
  const filed = resolveRenderProfile({ version: 1, quality: "high", diagnostics: { loading: { assets: "upfront" } } });
  const host = createRenderRuntimeProfile(streamed.settings, { assets: "upfront" });
  for (const profile of [linked, filed, host]) {
    assert.equal(profile.diagnostics.loading.assets, "upfront");
    assert.equal(streamsPublishedTextures(profile.diagnostics), false);
    assert.equal(profile.diagnostics.visibility.lod, streamed.diagnostics.visibility.lod, "distance levels still switch");
  }
  assert.deepEqual(linked.settings, streamed.settings, "the graphics tier is unchanged");
  assert.throws(() => resolveRenderProfile({ version: 1, diagnostics: { loading: { assets: "eager" } } }), /Invalid diagnostics.loading.assets/);
});

test("explicit host ceilings and metre thresholds survive links, optional pack limits and profile-free setup", () => {
  const host = createRenderRuntimeProfile({
    renderScale: 1, geometryLodBias: 1, materialLodBias: 1, lodBandMergeTriangles: 0,
    meshLevelOffset: 5, materialLevelOffset: 3, maxTextureDensity: 0.625,
    lodPolicy: { mode: "distance", distances: [0, 4, 12] },
  }, { geometryBudgetMiB: 64, textureBudgetMiB: 48, smoothSamples: 1 });
  assert.equal(host.legacyAssetPreset, undefined);
  assert.deepEqual([host.settings.meshLevelLimit, host.settings.textureDensityLimit], [5, 0.625]);
  assert.deepEqual([host.diagnostics.loading.geometryBudgetMiB, host.diagnostics.loading.textureBudgetMiB], [64, 48]);
  assert.throws(() => createRenderRuntimeProfile({ ...host.settings, meshLevelOffset: 9 }), /0 to 8/);
  const named = { version: 1, quality: "low", meshLevelOffset: 0, materialLevelOffset: 8,
    lodPolicy: { mode: "screen", screenCoverage: [0.3, 0.1, 0] } };
  const link = new URLSearchParams({ camera: "1,2,3" });
  writeRenderProfile(link, named);
  const res = resolveRenderProfile(JSON.parse(link.get("profile")));
  assert.deepEqual([link.get("camera"), res.settings.meshLevelOffset, res.settings.materialLevelOffset, res.variant],
    ["1,2,3", 0, 8, "standard"]);
  assert.deepEqual(res.settings.lodPolicy, named.lodPolicy);
  assert.equal(resolveRenderProfile(named, undefined, { platform: "phone-wifi" }).settings.meshLevelOffset, 1);
  assert.throws(() => resolveRenderProfile({ ...named, materialLevelOffset: 2.5 }), /0 to 8/);
  assert.throws(() => resolveRenderProfile({ ...named, lodPolicy: { mode: "distance", distances: [5] } }), /from 0/);
  const raw = { version: 1, tiers: { low: { meshLevelOffset: 6, texelDensity: 0.375 } }, profiles: { default: {} }, entities: {} };
  const low = resolveStudioDeliveryTiers(readGraphicsDelivery(new TextEncoder().encode(JSON.stringify(raw)))).find(t => t.id === "low");
  assert.deepEqual([low.meshLevelOffset, low.texture.sourceDensityFraction, low.mobile], [6, .375, true]);
  // Every tier shares the authored bake unless its project states another.
  const lighting = profile => Object.fromEntries(resolveStudioDeliveryTiers(profile).map(tier => [tier.id, tier.lighting]));
  const unstated = lighting(undefined);
  assert.deepEqual([unstated["very-low"], unstated.low, unstated.medium, unstated.high], [undefined, undefined, undefined, undefined]);
  raw.tiers.low.lighting = { texelsPerMeter: 8 };
  const stated = lighting(readGraphicsDelivery(new TextEncoder().encode(JSON.stringify(raw))));
  assert.deepEqual(stated.low, { texelsPerMeter: 8 });
  assert.deepEqual(stated["very-low"], unstated["very-low"]);
  delete raw.tiers.low.lighting;
  raw.tiers.low.materialLevelOffset = 2;
  assert.throws(() => readGraphicsDelivery(new TextEncoder().encode(JSON.stringify(raw))), /materialLevelOffset belongs in the viewer profile/);
});

test("a production generation can contain only the active application High storage tier", async () => {
  const { initialLightingEntry, latestLighting } = await import("../editor/project-lighting.ts");
  const tiers = { medium: "tiers/medium/scene.glb" };
  const fetchOriginal = globalThis.fetch;
  const record = { version: 1, generation: "builds/ab-12", inputs: { source: "source" }, tiers };
  try {
    globalThis.fetch = async () => Response.json(record);
    assert.deepEqual((await latestLighting("project")).tiers, tiers);
    assert.equal(initialLightingEntry(tiers), tiers.medium);
    const expected = new URL("https://example.com/builds/ab-12/" + tiers.medium);
    for (const preset of ["low", "medium", "high", "ultra"]) {
      assert.equal(graphicsBundleUrl(expected, resolveGraphicsParameters({ preset }), tiers).href, expected.href);
    }
    for (const invalid of [{}, { medium: "../bad.glb" }, { unknown: "tiers/medium/scene.glb" }]) {
      record.tiers = invalid;
      await assert.rejects(() => latestLighting("project"), /Invalid Studio lighting build/);
    }
  } finally { globalThis.fetch = fetchOriginal; }
});

test("Studio graphics bundles select the requested tier or the platform's lighter pack", () => {
  const base = new URL("https://example.org/demo/tiers/very-low/scene.glb?cache=42");
  assert.equal(graphicsBundlePreset(base), "very-low");
  const high = resolveGraphicsParameters({ preset: "medium" });
  const phone = resolveGraphicsParameters({ preset: "medium", platform: "phone-cellular" });
  assert.equal(graphicsBundleUrl(base, high).href, "https://example.org/demo/tiers/medium/scene.glb?cache=42");
  assert.equal(graphicsBundleUrl(base, phone).pathname, "/demo/tiers/low/scene.glb");
  assert.equal(graphicsBundleUrl(new URL("https://example.org/demo/map.glb"), high), undefined);
});

test("Ultra opens its published capture, falls back on an older build, and keeps a distinct playback policy", () => {
  const base = new URL("https://example.org/demo/tiers/high/scene.glb?camera=3");
  const ultra = resolveGraphicsParameters({ preset: "ultra" });
  const capture = graphicsBundleUrl(base, ultra, { high: "tiers/high/scene.glb", ultra: "ultra/scene.glb" });
  assert.equal(capture.href, "https://example.org/demo/ultra/scene.glb?camera=3");
  assert.equal(graphicsBundlePreset(capture), "ultra");
  assert.equal(graphicsBundleUrl(base, ultra, { high: "tiers/high/scene.glb" }).href, base.href);
  assert.equal(graphicsBundleUrl(capture, resolveGraphicsParameters({ preset: "high" })).href, base.href);
  assert.equal(ultra.settings.detailFirst, true);
  assert.equal(resolveGraphicsParameters({ preset: "high" }).settings.detailFirst, false);
});

test("explicit density and mesh ceilings act independently and survive publication on a larger source", () => {
  const base = new URL("https://example.org/demo/tiers/low/scene.glb");
  const raised = resolveGraphicsParameters({ preset: "low", overrides: { assets: { texelDensity: 1 } } });
  assert.deepEqual([raised.settings.maxTextureDensity, raised.settings.meshLevelOffset], [1, 1]);
  assert.equal(graphicsBundleUrl(base, raised).pathname, "/demo/tiers/high/scene.glb");
  const capped = resolveGraphicsParameters({ preset: "medium", platform: "laptop-web" });
  assert.deepEqual([capped.settings.maxTextureDensity, capped.settings.textureDensityLimit], [.5, .5]);
  assert.equal(resolveGraphicsParameters({ preset: "medium" }).settings.textureDensityLimit, undefined);
  assert.equal(resolveGraphicsParameters({ preset: "medium" }).settings.meshLevelLimit, undefined);
  assert.equal(resolveGraphicsParameters({ preset: "medium", platform: "phone-wifi" }).settings.meshLevelLimit, 1);
  assert.equal(resolveGraphicsParameters({ preset: "medium", overrides: { assets: { geometryDetail: 3 } } }).settings.meshLevelLimit, 0);
  assert.equal(graphicsBundleUrl(base, resolveGraphicsParameters({ preset: "low",
    overrides: { assets: { geometryDetail: 3 } } })).pathname, "/demo/ultra/scene.glb");
  assert.equal(resolveRenderProfile({ version: 1, overrides: { delivery: { textureStreaming: "off" } } }).diagnostics.materials.textureLod, false);
});

test("an entity retains its chosen LODs and promotes the first surviving level", () => {
  const json = { scenes: [{ nodes: [0] }], nodes: [
    { name: "near", extras: { objectId: "tree", worldSpecLod: { version: 1, distances: [0, 5, 20, 50] } }, extensions: { MSFT_lod: { ids: [1, 2, 3] } } },
    ...["hidden", "middle", "far"].map(name => ({ name, extras: { objectId: "tree" } })),
  ] };
  const policy = { geometryLevels: [1, 2, 3], omitParts: [/^hidden$/] };
  assert.deepEqual(selectEntityLevels(json, () => policy), { prunedLevels: 2, omittedParts: 1 });
  assert.deepEqual(json.scenes[0].nodes, [2]);
  assert.deepEqual(json.nodes[2].extensions.MSFT_lod.ids, [3]);
  assert.deepEqual(json.nodes[2].extras.worldSpecLod.distances, [0, 50]);
});

test("mesh components inherit their placed prefab's delivery profile and can override it", () => {
  const settings = { version: 1, tiers: {}, profiles: {
    default: { low: {} }, fitting: { low: { simplifyErrorMeters: 0.025 } },
    detail: { low: { simplifyErrorMeters: 0.004 } },
  }, entities: { "*-socket": "fitting", "east-socket/__root/detail": "detail" } };
  const architecture = { objects: [{ id: "east-socket", attributes: { "studiospec-prefab": "socket.prefab.json" } }] };
  const resolve = entityDelivery(settings, "low", architecture);
  assert.equal(resolve("east-socket/__root/model").simplifyErrorMeters, 0.025);
  assert.equal(resolve("east-socket/__root/detail").simplifyErrorMeters, 0.004);
  assert.equal(resolve("unrelated-socket/__root/model").simplifyErrorMeters, undefined);
});

test("building profiles retain useful distance bands on short and long component chains", () => {
  const offset = { skip: 1, keepAtLeast: 2 };
  const definition = { version: 1, tiers: { low: {} },
    profiles: { default: { low: { geometryLevels: [0] } }, building: { low: { geometryLevelOffset: offset } } },
    entities: { "office/*": "building" } };
  const read = input => readGraphicsDelivery(Buffer.from(JSON.stringify(input)));
  const policy = entityDelivery(read(definition), "low");
  assert.deepEqual(policy("office/lobby/door").geometryLevelOffset, offset);
  assert.equal(policy("office/lobby/door").geometryLevels, undefined);
  assert.deepEqual(policy("crate").geometryLevels, [0]);
  const json = { nodes: [], scenes: [{ nodes: [] }] };
  function chain(id, count) {
    const start = json.nodes.length;
    json.scenes[0].nodes.push(start);
    for (let i = 0; i < count; i++) json.nodes.push({ name: id + ":lod:" + i, extras: { objectId: id } });
    if (count > 1) {
      json.nodes[start].extensions = { MSFT_lod: { ids: Array.from({ length: count - 1 }, (_, i) => start + i + 1) } };
      json.nodes[start].extras.worldSpecLod = { version: 1, distances: Array.from({ length: count }, (_, i) => 12 * i) };
    }
  }
  chain("office/entrance", 2); chain("office/interior/desk", 4); chain("office/slab", 1); chain("crate", 3);
  assert.deepEqual(selectEntityLevels(json, policy), { prunedLevels: 3, omittedParts: 0 });
  const roots = json.scenes[0].nodes.map(i => json.nodes[i]);
  assert.deepEqual(roots.map(node => node.name), ["office/entrance:lod:0", "office/interior/desk:lod:1", "office/slab:lod:0", "crate:lod:0"]);
  assert.deepEqual(roots[1].extras.worldSpecLod.distances, [0, 24, 36]);

  const overrides = { ...definition, profiles: { default: { low: { geometryLevelOffset: offset } }, building: { low: { geometryLevels: [1] } } } };
  assert.equal(entityDelivery(read(overrides), "low")("office/window").geometryLevelOffset, undefined);
  definition.profiles.building.low.geometryLevels = [1];
  assert.throws(() => read(definition), /one geometry level policy/);
  delete definition.profiles.building.low.geometryLevels;
  for (const invalid of [{ skip: -1, keepAtLeast: 1 }, { skip: 1, keepAtLeast: 0 }, { skip: 1 }, { ...offset, mystery: 2 }]) {
    definition.profiles.building.low.geometryLevelOffset = invalid;
    assert.throws(() => read(definition), /geometryLevelOffset/);
  }
});

test("AML material IDs select delivery profiles after entity overrides, independently of render materials", async () => {
  const read = definition => readGraphicsDelivery(Buffer.from(JSON.stringify(definition)));
  const record = read({
    version: 1, tiers: {},
    profiles: { default: {}, solid: { low: { surface: "flat", batchStatic: true, batchSpatialMeters: 10 } } },
    entities: { "entry-*": "default", "entry-side": "solid" },
    sourceMaterials: { concrete: "solid" },
  });
  const objects = ["wall", "entry-door", "entry-side"].map(id => ({ id, attributes: { material: "concrete" } }));
  const ids = [...objects.map(o => o.id), "wall/child", "concrete"];
  const scene = {
    extras: { superspec: { architecture: { objects } } },
    scenes: [{ nodes: ids.map((_, i) => i) }],
    nodes: ids.map(objectId => ({ mesh: 0, extras: { objectId } })),
    meshes: [{ primitives: [{ material: 0 }] }],
    materials: [{ name: "concrete", normalTexture: { index: 0 } }],
  };
  await prepareEntityVisuals(scene, "low", record, undefined, undefined, (_json, policy) => {
    assert.equal(policy("wall").batchSpatialMeters, 10);
    assert.equal(policy("entry-door").batchSpatialMeters, 10);
    assert.equal(policy("entry-door").surface, undefined);
    return {};
  });
  const reduced = scene.nodes.filter(node => !scene.materials[scene.meshes[node.mesh].primitives[0].material].normalTexture);
  assert.deepEqual(reduced.map(node => node.extras.objectId), ["wall", "entry-side"]);
  assert.equal(entityDelivery(record, "low")("wall").surface, undefined);
  assert.throws(() => read({ ...record, sourceMaterials: { concrete: "missing" } }), /Invalid profile assignment/);
});

test("an entity can flatten selected parts that share a mesh with authored parts", async () => {
  const record = readGraphicsDelivery(Buffer.from(JSON.stringify({
    version: 1, tiers: {}, profiles: {
      default: {},
      window: { medium: { surface: "flat", surfaceParts: ["*/bead/*"] } },
    }, entities: { window: "window" },
  })));
  assert.ok(entityDelivery(record, "medium")("window").surfaceParts[0].test("window/bead/side"));
  const json = {
    scenes: [{ nodes: [0, 1] }],
    nodes: ["window/frame/side", "window/bead/side"].map(name => ({ name, mesh: 0, extras: { objectId: "window" } })),
    meshes: [{ primitives: [{ material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { roughnessFactor: .5 }, normalTexture: { index: 0 } }],
  };
  const mobile = structuredClone(json);
  await prepareEntityVisuals(json, "medium", record, undefined, undefined, () => ({}));
  const [frame, bead] = json.nodes.map(node => json.materials[json.meshes[node.mesh].primitives[0].material]);
  assert.deepEqual(frame.normalTexture, { index: 0 });
  assert.equal(bead.normalTexture, undefined);
  record.profiles.window.medium.surfaceFallback = "base-color";
  await prepareEntityVisuals(mobile, "medium", record, undefined, undefined, () => ({}));
  const [mobileFrame, mobileBead] = mobile.nodes.map(node => mobile.materials[mobile.meshes[node.mesh].primitives[0].material]);
  assert.equal(mobileFrame.normalTexture, undefined);
  assert.equal(mobileFrame.pbrMetallicRoughness.roughnessFactor, .6);
  assert.equal(mobileBead.pbrMetallicRoughness.roughnessFactor, .5);
});

for (const surface of ["authored", "base-color"]) test(`${surface} static batching retains mesh attributes, material and transparency order`, async () => {
  const bytes = [
    Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer),
    Buffer.from(new Float32Array([1, 0, 0, 2, 0, 0, 1, 1, 0]).buffer),
    Buffer.from([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]),
    Buffer.from(new Uint16Array([0, 32768, 65535, 0, 0, 65535]).buffer),
    Buffer.from(new Uint16Array([0, 1, 2]).buffer),
  ];
  const accessor = (bufferView, type, componentType, extra) => ({ bufferView, type, componentType, count: 3, ...extra });
  const parts = [0, 1, 0, 1].map((position, i) => ({ attributes: { POSITION: position, NORMAL: 2, TEXCOORD_0: 3 },
    material: Number(i > 1), indices: 4 }));
  const json = {
    scenes: [{ nodes: [0, 1, 2, 3] }],
    nodes: parts.map((_, i) => ({ name: `window/part-${i}`, mesh: i, extras: { objectId: "window", meshArtifactId: `source-${i}` } })),
    meshes: parts.map(part => ({ primitives: [part] })),
    materials: [{ normalTexture: { index: 5 }, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { alphaMode: "BLEND", pbrMetallicRoughness: {} }],
    bufferViews: bytes.map((data, i) => ({ byteLength: data.length, ...(i === 2 && { byteStride: 4 }) })),
    accessors: [
      accessor(0, "VEC3", 5126, { min: [0, 0, 0], max: [1, 1, 0] }),
      accessor(1, "VEC3", 5126, { min: [1, 0, 0], max: [2, 1, 0] }),
      accessor(2, "VEC3", 5120, { normalized: true }),
      accessor(3, "VEC2", 5123, { normalized: true }),
      accessor(4, "SCALAR", 5123),
    ],
  };
  const settings = readGraphicsDelivery(Buffer.from(JSON.stringify({ version: 1, tiers: { low: {} }, entities: {},
    profiles: { default: { low: { surface, batchStatic: true } } } })));
  const stats = await prepareEntityVisuals(json, "low", settings, undefined, undefined, (doc, policy, flat) =>
    batchStaticDraws(doc, policy, flat, index => bytes[index], (buffer, view) => {
      bytes.push(buffer);
      return json.bufferViews.push(view) - 1;
    }));
  assert.equal(stats.batchedDraws, 1);
  assert.equal(stats.simplifiedTriangles, 0);
  const [glassA, glassB, batch] = json.scenes[0].nodes;
  assert.deepEqual([glassA, glassB], [2, 3]);
  assert.equal(json.nodes[batch].extras.meshArtifactId, undefined);
  assert.equal(json.nodes[glassA].extras.meshArtifactId, "source-2");
  const [primitive] = json.meshes[json.nodes[batch].mesh].primitives;
  assert.deepEqual(json.materials[primitive.material].pbrMetallicRoughness.baseColorTexture, { index: 0 });
  assert.deepEqual(json.materials[primitive.material].normalTexture, surface === "authored" ? { index: 5 } : undefined);
  const read = index => bytes[json.accessors[index].bufferView];
  assert.deepEqual(read(primitive.indices), Buffer.from(new Uint16Array([0, 1, 2, 3, 4, 5]).buffer));
  assert.deepEqual(json.accessors[primitive.attributes.POSITION].max, [2, 1, 0]);
  assert.deepEqual(read(primitive.attributes.POSITION), Buffer.concat(bytes.slice(0, 2)));
  assert.deepEqual(read(primitive.attributes.NORMAL), Buffer.concat([bytes[2], bytes[2]]));
  assert.deepEqual(read(primitive.attributes.TEXCOORD_0), Buffer.concat([bytes[3], bytes[3]]));
});

test("GI strength preserves zero and fractional overrides in viewer links", () => {
  for (const value of [0, 2.5, 8]) {
    const query = new URLSearchParams({ gistrength: String(value) });
    const resolved = resolveRenderProfile(undefined, query);
    assert.equal(resolved.diagnostics.materials.bounceStrength, value);
    writeRenderProfile(query, resolved.profile);
    assert.equal(resolveRenderProfile(JSON.parse(query.get("profile"))).diagnostics.materials.bounceStrength, value);
  }
  for (const invalid of ["", " ", "Infinity", "-1", "9"]) {
    assert.equal(resolveRenderDiagnostics(undefined, new URLSearchParams({ gistrength: invalid })).materials.bounceStrength, undefined);
  }
});

test("GI stroke contrast is independent from GI strength", () => {
  for (const value of [0, .26, 1]) {
    const query = new URLSearchParams({ gistrength: "2.5", gistrokecontrast: String(value) });
    const resolved = resolveRenderProfile(undefined, query);
    assert.equal(resolved.diagnostics.materials.bounceStrength, 2.5);
    assert.equal(resolved.diagnostics.materials.bounceStrokeContrast, value);
    writeRenderProfile(query, resolved.profile);
    assert.equal(resolveRenderProfile(JSON.parse(query.get("profile"))).diagnostics.materials.bounceStrokeContrast, value);
  }
  assert.equal(resolveRenderDiagnostics(undefined, new URLSearchParams("gistrokecontrast=1.1")).materials.bounceStrokeContrast, undefined);
});

test("GI filter settings round-trip and reject invalid overrides", () => {
  const query = new URLSearchParams("gifilter=0&gifilterwidth=.48&gifilterstroke=.85");
  const resolved = resolveRenderProfile(undefined, query);
  writeRenderProfile(query, resolved.profile);
  const {materials} = resolveRenderProfile(JSON.parse(query.get("profile"))).diagnostics;
  assert.equal(materials.bounceFilterStrength, 0);
  assert.equal(materials.bounceFilterWidth, .48);
  assert.equal(materials.bounceFilterStroke, .85);
  const invalid = resolveRenderDiagnostics(undefined, new URLSearchParams("gifilter=1.1&gifilterwidth=0.01&gifilterstroke=5")).materials;
  assert.equal(invalid.bounceFilterStrength, undefined);
  assert.equal(invalid.bounceFilterWidth, undefined);
  assert.equal(invalid.bounceFilterStroke, undefined);
});

test("named AA links select a coverage mode while older on and off only override display AA", () => {
  for (const profile of [{ version: 1, quality: "medium" }, { version: 1, quality: "medium" }]) {
    for (const mode of ["none", "display", "msaa", "smooth"]) {
      const query = new URLSearchParams({ aa: mode });
      const quoted = resolveRenderProfile(profile, query);
      assert.equal(quoted.parameters.gpu.antialiasing, mode);
      assert.equal(quoted.diagnostics.effects.displayAA, mode !== "none");
      assert.equal(resolveRenderDiagnostics(undefined, query).effects.displayAA, mode !== "none");
      writeRenderProfile(query, quoted.profile);
      assert.equal(query.get("aa"), null);
      const linked = resolveRenderProfile(JSON.parse(query.get("profile")), query);
      assert.deepEqual(linked, quoted);
    }
  }

  const off = resolveRenderProfile(undefined, new URLSearchParams("aa=off"));
  const on = resolveRenderProfile(undefined, new URLSearchParams("graphics=low&aa=on"));
  assert.deepEqual([off.parameters.gpu.antialiasing, off.diagnostics.effects.displayAA], ["display", false]);
  assert.deepEqual([on.parameters.gpu.antialiasing, on.diagnostics.effects.displayAA], ["none", true]);
  const explicit = resolveRenderProfile({ version: 1, overrides: { gpu: { antialiasing: "smooth" } } }, new URLSearchParams("aa=off"));
  assert.deepEqual([explicit.parameters.gpu.antialiasing, explicit.diagnostics.effects.displayAA], ["smooth", false]);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { gpu: { antialiasing: "unknown" } } }), /Invalid overrides.gpu.antialiasing/);
  assert.throws(() => resolveRenderProfile({ version: 1, diagnostics: { effects: { antialiasing: "unknown" } } }), /Invalid diagnostics.effects.antialiasing/);
});

const data = JSON.parse(await readFile(new URL("../adapters/three/src/graphicsProfiles.json", import.meta.url), "utf8"));
const presets = GRAPHICS_PRESETS.map(preset => preset.id);
test("each preset is labelled with its own ID's name and Ultra is available interactively", () => {
  assert.deepEqual(GRAPHICS_PRESETS, [
    { id: "very-low", label: "Very Low" }, { id: "low", label: "Low" },
    { id: "medium", label: "Medium" }, { id: "high", label: "High" }, { id: "very-high", label: "Very High" },
    { id: "ultra", label: "Ultra" },
  ]);
  assert.equal(isGraphicsPreset("very-high"), true);
  assert.equal(isGraphicsPreset("ultra"), true);
});
const at = (parameters, id) => id.split(".").reduce((group, name) => group[name], parameters);
const nested = (id, value) => id.split(".").reduceRight((inner, name) => ({ [name]: inner }), value);

// The budgets and feature defaults as they were written before parameters existed.
const before = {
  "very-low": { renderScale: 1, geometryLodBias: 0.55, materialLodBias: 0.5, materialAnisotropy: 1, sunShadowMapSize: 768, fixtureShadowMapSize: 0 },
  low: { renderScale: 1, geometryLodBias: 0.75, materialLodBias: 0.7, materialAnisotropy: 2, sunShadowMapSize: 1024, fixtureShadowMapSize: 0 },
  medium: { renderScale: 1, geometryLodBias: 1, materialLodBias: 1, materialAnisotropy: undefined, sunShadowMapSize: undefined, fixtureShadowMapSize: undefined },
  high: { renderScale: 1, geometryLodBias: 1.2, materialLodBias: 1.25, materialAnisotropy: 8, sunShadowMapSize: 4096, fixtureShadowMapSize: undefined },
};
// Deliberate changes since: draw-count budgets that follow the preset, not a version 1 override group.
// Low and Very Low spend more triangles to join LOD bands and leave distant window glass out.
const drawBudgets = {
  "very-low": { lodBandMergeTriangles: 16000, glazingDistance: 32 }, low: { lodBandMergeTriangles: 8000, glazingDistance: 16 },
  medium: { lodBandMergeTriangles: 1000, glazingDistance: undefined }, high: { lodBandMergeTriangles: 1000, glazingDistance: undefined },
};
// Deliberate change since: Very High sits between High and Ultra on High's assets with sharper run-time settings.
// Ultra favours fidelity over speed: it keeps Very High's settings, but detail levels change only far away.
before["very-high"] = { renderScale: 1, geometryLodBias: 1.5, materialLodBias: 1.5, materialAnisotropy: 16, sunShadowMapSize: 4096, fixtureShadowMapSize: 1024 };
drawBudgets["very-high"] = { ...drawBudgets.high };
before.ultra = { ...before["very-high"], geometryLodBias: 4, materialLodBias: 4 };
drawBudgets.ultra = { ...drawBudgets.high };
const ceiling = { "very-low": [0.125, 2], low: [0.25, 1], medium: [0.5, 0], high: [1, 0], "very-high": [1, 0], ultra: [1, 0] };
for (const preset of Object.keys(before)) {
  const [maxTextureDensity, meshLevelOffset] = ceiling[preset];
  Object.assign(drawBudgets[preset], { fidelityPreset: preset, maxTextureDensity, meshLevelOffset, detailFirst: preset === "ultra" });
  Object.assign(before[preset], drawBudgets[preset], { artisticDistanceScale: before[preset].materialLodBias });
}
const mobile = preset => preset === "low" || preset === "very-low";
function settingsBefore(preset, overrides = {}) {
  const geometry = before[overrides.geometry ?? preset], materials = before[overrides.materials ?? preset];
  const shadows = before[overrides.shadows ?? preset];
  return { renderScale: overrides.renderScale ?? 1, geometryLodBias: geometry.geometryLodBias, materialLodBias: materials.materialLodBias,
    materialAnisotropy: materials.materialAnisotropy, sunShadowMapSize: shadows.sunShadowMapSize, fixtureShadowMapSize: shadows.fixtureShadowMapSize,
    ...drawBudgets[preset], artisticDistanceScale: materials.materialLodBias };
}
function diagnosticsBefore(preset, overrides = {}) {
  const base = resolveRenderDiagnostics(), materials = overrides.materials ?? preset;
  return {
    ...base,
    visibility: { ...base.visibility, ...(mobile(overrides.geometry ?? preset) ? { occlusionGrid: "coarse" } : {}) },
    materials: { ...base.materials, ...(mobile(materials) ? { grain: false, reflectionProbes: false, shopFinish: materials === "low" } : {}) },
    lighting: { ...base.lighting, ...(mobile(preset) ? { ambientOcclusion: "off", contours: "off" } : {}) },
    effects: { ...base.effects, ...(mobile(preset) ? { bloom: "off", outline: "off", edgeBoost: "off", displayAA: false, shopArt: "off" } : {}) },
    // One deliberate change from before: the first view's shaders are linked ahead of its first
    // frame at every preset. Low and Very Low used to link them inside that frame, because the
    // preparation hung on warmup. Their warm-up after the first frame stays off.
    loading: { ...base.loading, ...(mobile(preset) ? { warmup: false, textureWarmupMiB: 0 } : {}), firstFrameShaders: true },
  };
}

test("the data file declares the adapter's presets, platforms and variants, and only valid values", () => {
  assert.deepEqual(Object.keys(data.presets), presets);
  assert.deepEqual(Object.keys(data.platforms), GRAPHICS_PLATFORMS.map(platform => platform.id));
  assert.deepEqual(Object.keys(data.variants), [...GRAPHICS_VARIANTS]);
  assert.equal(data.defaultPlatform, DEFAULT_GRAPHICS_PLATFORM);
  const { label, defaultPreset, values, caps } = data.platforms.baseline;
  assert.deepEqual({ label, defaultPreset, values, caps }, { label: "Baseline", defaultPreset: "medium", values: {}, caps: {} });
  const valid = (id, value) => {
    const declared = data.parameters[id];
    assert.ok(declared, id + " is declared");
    // Resolving an override runs the adapter's own validation of the declared range.
    assert.equal(at(resolveGraphicsParameters({ overrides: nested(id, value), publishedVariants: GRAPHICS_VARIANTS }).parameters, id), value, id);
  };
  for (const [id, declared] of Object.entries(data.parameters)) {
    assert.equal(typeof declared.consumed, "boolean", id);
    assert.ok(["build", "run"].includes(declared.class), id);
  }
  for (const preset of Object.values(data.presets)) for (const [id, value] of Object.entries(preset.values)) valid(id, value);
  for (const platform of Object.values(data.platforms)) {
    for (const [id, value] of Object.entries(platform.values)) valid(id, value);
    for (const id of Object.keys(platform.caps)) assert.ok(data.parameters[id], id);
    assert.ok(presets.includes(platform.defaultPreset));
  }
  for (const variant of Object.values(data.variants)) for (const id of Object.keys(variant.assets)) assert.ok(data.parameters[id], id);
  for (const ids of Object.values(data.legacyGroups)) for (const id of ids) assert.equal(data.parameters[id].consumed, true, id);
  // Reserved names have no value shape yet, so nothing resolves them.
  for (const id of data.reserved) {
    assert.equal(data.parameters[id], undefined);
    assert.throws(() => resolveGraphicsParameters({ overrides: nested(id, 1) }), /Unknown overrides/);
  }
  const resolved = resolveGraphicsParameters();
  for (const [id, declared] of Object.entries(data.parameters)) assert.equal(at(resolved.parameters, id), data.presets.medium.values[id] ?? declared.default, id);
});

test("every preset and override group resolves to the values it had before parameters", () => {
  assert.equal(defaultGraphicsPreset(), "medium");
  assert.deepEqual(resolveRenderProfile().settings, before.medium);
  const choices = [undefined, ...presets];
  for (const preset of presets) {
    const named = resolveRenderProfile({ version: 1, quality: preset });
    assert.deepEqual(named.settings, before[preset]);
    assert.deepEqual(named.diagnostics, diagnosticsBefore(preset));
    assert.deepEqual(resolveRenderProfile(undefined, new URLSearchParams({ graphics: preset })), named);
    assert.deepEqual([named.platform, named.preset, named.profile], ["baseline", preset, { version: 1, quality: preset }]);
    for (const geometry of choices) for (const materials of choices) for (const shadows of choices) {
      const overrides = { ...(geometry && { geometry }), ...(materials && { materials }), ...(shadows && { shadows }), renderScale: 0.8 };
      const resolved = resolveRenderProfile({ version: 1, quality: preset, overrides: graphicsParameterOverrides(overrides) });
      assert.deepEqual(resolved.settings, settingsBefore(preset, overrides));
      assert.deepEqual(resolved.diagnostics, diagnosticsBefore(preset, overrides));
      assert.deepEqual(resolveGraphicsSettings(preset, overrides), resolved.settings);
    }
  }
  // First-frame shader preparation is its own switch, apart from the warm-up after the first frame.
  for (const platform of GRAPHICS_PLATFORMS) for (const preset of presets) {
    const { loading } = resolveRenderProfile({ version: 1, platform: platform.id, quality: preset }).diagnostics;
    assert.equal(loading.firstFrameShaders, true);
    if (mobile(preset) || platform.id.startsWith("phone-")) assert.deepEqual([loading.warmup, loading.textureWarmupMiB], [false, 0]);
  }
  const unprepared = resolveRenderProfile({ version: 1, quality: "medium", overrides: { cpu: { firstFrameShaders: "off" } } }).diagnostics.loading;
  assert.deepEqual([unprepared.firstFrameShaders, unprepared.warmup], [false, true]);
  const flagged = resolveRenderProfile({ version: 1, quality: "low" }, new URLSearchParams("firstframeshaders=off")).diagnostics.loading;
  assert.deepEqual([flagged.firstFrameShaders, flagged.warmup], [false, false]);
  const warmed = resolveRenderProfile({ version: 1, quality: "low", diagnostics: { loading: { warmup: true } } }).diagnostics.loading;
  assert.deepEqual([warmed.firstFrameShaders, warmed.warmup, warmed.textureWarmupMiB], [true, true, 0]);
  // Draw budgets are individual parameters: a link or a player can state them at any preset.
  const drawn = resolveRenderProfile({ version: 1, quality: "medium", overrides: { cpu: { lodBandMerge: 0, glazingDistance: 25 } } });
  assert.deepEqual([drawn.settings.lodBandMergeTriangles, drawn.settings.glazingDistance], [0, 25]);
  assert.equal(resolveRenderProfile({ version: 1, quality: "low", overrides: { cpu: { glazingDistance: "all" } } }).settings.glazingDistance, undefined);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { cpu: { glazingDistance: -1 } } }), /Invalid overrides.cpu.glazingDistance/);
  // The host-facing settings call still clamps a render scale instead of rejecting it.
  assert.equal(resolveGraphicsSettings("low", { renderScale: 9 }).renderScale, 1.5);
  assert.equal(resolveGraphicsSettings("low", { renderScale: NaN }).renderScale, 1);
});

test("a canonical version 1 profile roundtrips its parameters and link overrides", () => {
  // The plan's example. The phone profile caps nothing here, and Low's own variant is published.
  const example = { version: 1, platform: "phone-wifi", quality: "low",
    overrides: { gpu: { sunShadowSize: 512 }, cpu: { geometryLodBias: 0.9 } }, diagnostics: { visibility: { lod: false } } };
  const resolved = resolveRenderProfile(example);
  assert.deepEqual([resolved.platform, resolved.preset, resolved.variant, resolved.changed], ["phone-wifi", "low", "reduced", []]);
  assert.deepEqual([resolved.settings.sunShadowMapSize, resolved.settings.geometryLodBias, resolved.settings.materialLodBias], [512, 0.9, 0.7]);
  assert.equal(resolved.diagnostics.visibility.lod, false);
  assert.deepEqual(resolved.profile, example);
  assert.deepEqual(resolveRenderProfile(resolved.profile), resolved);

  // A platform without a stated preset starts on its own default; the link's short forms win over the file.
  assert.equal(resolveRenderProfile({ version: 1, platform: "phone-cellular" }).preset, "very-low");
  assert.equal(resolveRenderProfile({ version: 1 }).preset, "medium");
  const linked = resolveRenderProfile(example, new URLSearchParams("graphics=high&platform=desktop-web"));
  assert.deepEqual([linked.platform, linked.preset, linked.profile.platform, linked.profile.quality], ["desktop-web", "high", "desktop-web", "high"]);
  // The host's platform applies only when neither the profile nor the link states one, and is not written back.
  const hosted = resolveRenderProfile({ version: 1, quality: "high" }, undefined, { platform: "phone-wifi" });
  assert.deepEqual([hosted.platform, hosted.profile], ["phone-wifi", { version: 1, quality: "high" }]);
  assert.equal(resolveRenderProfile(example, undefined, { platform: "native-pc" }).platform, "phone-wifi");
  assert.equal(resolveRenderProfile({ version: 1, quality: "high" }, new URLSearchParams("platform=phone-wifi")).platform, "phone-wifi");

  const query = new URLSearchParams("gltf=/town.glb&graphics=low&platform=native-pc");
  writeRenderProfile(query, { version: 1, platform: "phone-wifi", quality: "high" });
  assert.equal(query.toString(), "gltf=%2Ftown.glb&graphics=high&platform=phone-wifi");
  assert.deepEqual(resolveRenderProfile(undefined, query).platform, "phone-wifi");
  writeRenderProfile(query, example);
  assert.deepEqual([...query.keys()], ["gltf", "profile"]);
  assert.deepEqual(resolveRenderProfile(JSON.parse(query.get("profile"))), resolved);
  writeRenderProfile(query, { version: 1, quality: "low" });
  assert.equal(query.toString(), "gltf=%2Ftown.glb&graphics=low");

  assert.throws(() => resolveRenderProfile({ version: 3 }), /version must be 1/);
  assert.throws(() => resolveRenderProfile({ version: 1, preset: "low" }), /Unknown profile.preset/);
  assert.throws(() => resolveRenderProfile({ version: 2, quality: "low" }), /version must be 1/);
  assert.throws(() => resolveRenderProfile({ version: 1, quality: "unknown-tier" }), /Unknown graphics preset/);
  assert.throws(() => resolveRenderProfile({ version: 1, platform: "console" }), /Unknown platform profile/);
  assert.throws(() => resolveRenderProfile(undefined, new URLSearchParams("platform=console")), /Unknown platform profile in viewer link/);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { gpu: { sunShadow: 512 } } }), /Unknown overrides.gpu.sunShadow\./);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { gpu: { renderScale: 0.1 } } }), /Invalid overrides.gpu.renderScale/);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { assets: { maps: { normal: "quarter" } } } }), /Invalid overrides.assets.maps.normal/);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { materials: "high" } }), /Unknown overrides.materials/);
  assert.throws(() => resolveRenderProfile({ version: 1, overrides: { gpu: 1 } }), /overrides.gpu must be an object/);
});

test("retired texture channel overrides use the ordinary renderer", () => {
  const profile = { version: 1 };
  const legacy = { ...profile, diagnostics: { materials: { textureChannels: "full" } } };
  const query = new URLSearchParams("texturechannels=full");
  assert.deepEqual(resolveRenderProfile(legacy, query), resolveRenderProfile(profile));
  assert.throws(() => resolveRenderProfile({ ...profile, diagnostics: { materials: { textureChannels: true } } }),
    /Invalid diagnostics.materials.textureChannels/);
});

test("retired wind shadow overrides use the ordinary renderer", () => {
  const profile = { version: 1 };
  const legacy = { ...profile, diagnostics: { lighting: { publishedWindShadowCache: false, publishedWindShadowCoverage: true } } };
  const query = new URLSearchParams("publishedWindShadowCache=off&publishedWindShadowCoverage=on");
  assert.deepEqual(resolveRenderProfile(legacy, query), resolveRenderProfile(profile));
  assert.throws(() => resolveRenderProfile({ ...profile, diagnostics: { lighting: { publishedWindShadowCoverage: "invalid" } } }),
    /Invalid diagnostics.lighting.publishedWindShadowCoverage/);
});

test("Very High draws High's published delivery and publishes nothing of its own", () => {
  const veryHigh = resolveGraphicsParameters({ preset: "very-high" }), high = resolveGraphicsParameters({ preset: "high" });
  assert.equal(graphicsDeliveryPreset("very-high"), "high");
  assert.equal(graphicsBundleEntry("very-high"), graphicsBundleEntry("high"));
  const base = new URL("https://example.org/demo/tiers/medium/scene.glb");
  assert.equal(graphicsBundleUrl(base, veryHigh).href, graphicsBundleUrl(base, high).href);
  assert.equal(graphicsBundleUrl(base, veryHigh, { high: "tiers/high/scene.glb" }).pathname, "/demo/tiers/high/scene.glb");
  // It is sharper than High at run time and asks for the same assets.
  assert.ok(veryHigh.settings.materialAnisotropy > high.settings.materialAnisotropy);
  assert.ok(veryHigh.settings.geometryLodBias > high.settings.geometryLodBias);
  // Ultra favours fidelity: its levels change farther away than Very High's.
  const ultra = resolveGraphicsParameters({ preset: "ultra" });
  assert.ok(ultra.settings.geometryLodBias > veryHigh.settings.geometryLodBias);
  assert.ok(ultra.settings.materialLodBias > veryHigh.settings.materialLodBias);
  assert.deepEqual([veryHigh.variant, veryHigh.settings.maxTextureDensity, veryHigh.settings.meshLevelOffset],
    [high.variant, high.settings.maxTextureDensity, high.settings.meshLevelOffset]);
  assert.equal(resolveStudioDeliveryTiers(undefined).some(tier => tier.id === "very-high"), false);
  const raw = { version: 1, tiers: { "very-high": { texelDensity: 0.5 } }, profiles: { default: {} }, entities: {} };
  assert.throws(() => readGraphicsDelivery(new TextEncoder().encode(JSON.stringify(raw))), /draws the high delivery/);
  assert.throws(() => resolveRenderProfile({ version: 1, quality: "very-very-high" }), /Unknown graphics preset/);
});

test("platform caps limit presets and overrides alike and are reported", () => {
  for (const preset of presets) assert.deepEqual(resolveGraphicsParameters({ preset }).changed.filter(change => change.reason === "cap"), []);

  const phone = resolveGraphicsParameters({ platform: "phone-wifi", preset: "high" });
  assert.deepEqual(phone.changed, [
    { parameter: "assets.geometryDetail", requested: 0, resolved: 1, reason: "cap" },
    { parameter: "assets.texelDensity", requested: 1, resolved: 0.25, reason: "cap" },
    { parameter: "gpu.sunShadowSize", requested: 4096, resolved: 1024, reason: "cap" },
    { parameter: "gpu.fixtureShadowSize", requested: "authored", resolved: 0, reason: "cap" },
    { parameter: "delivery.variant", requested: "standard", resolved: "reduced", reason: "variant" },
  ]);
  assert.deepEqual([phone.settings.sunShadowMapSize, phone.settings.fixtureShadowMapSize, phone.variant], [1024, 0, "reduced"]);
  // Parameters without a cap keep the preset's values, and the platform's own values come through.
  assert.deepEqual([phone.settings.geometryLodBias, phone.settings.materialAnisotropy], [1.2, 8]);
  assert.deepEqual([phone.parameters.assets.codec, phone.parameters.memory.textureBudgetMB, phone.parameters.cpu.shaderWarmup], ["uastc", 150, "off"]);
  assert.equal(resolveRenderProfile({ version: 1, platform: "phone-wifi", quality: "high" }).diagnostics.loading.warmup, false);

  // A cap meets a scene-authored size at the size the data file says authored stands for.
  const medium = resolveGraphicsParameters({ platform: "phone-wifi", preset: "medium" });
  assert.deepEqual(medium.changed.filter(change => change.parameter.startsWith("gpu.")), [
    { parameter: "gpu.sunShadowSize", requested: "authored", resolved: 1024, reason: "cap" },
    { parameter: "gpu.fixtureShadowSize", requested: "authored", resolved: 0, reason: "cap" },
  ]);
  const laptop = resolveGraphicsParameters({ platform: "laptop-web", preset: "medium" });
  assert.deepEqual([laptop.parameters.gpu.sunShadowSize, laptop.settings.sunShadowMapSize], ["authored", undefined]);

  // An override is a request like any other.
  const asked = resolveGraphicsParameters({ platform: "phone-cellular", preset: "low", overrides: { gpu: { sunShadowSize: 4096, materialLodBias: 1.5 } } });
  assert.deepEqual(asked.changed, [{ parameter: "gpu.sunShadowSize", requested: 4096, resolved: 1024, reason: "cap" }]);
  assert.equal(asked.settings.materialLodBias, 1.5);
  // Diagnostics stay uncapped development switches.
  const forced = resolveRenderProfile({ version: 1, platform: "phone-wifi", quality: "low", diagnostics: { materials: { reflectionProbes: true } } });
  assert.equal(forced.diagnostics.materials.reflectionProbes, true);
});

test("the pack comes from the resolved asset variant", () => {
  const base = new URL("https://example.invalid/maps/stoacity.glb?v=2");
  const pack = resolved => (graphicsPackUrl(base, resolved.variant) ?? base).pathname;
  // The baseline platform requests the packs each preset always did.
  const packs = { "very-low": "/maps/stoacity.very-low.glb", low: "/maps/stoacity.low.glb", medium: "/maps/stoacity.glb",
    high: "/maps/stoacity.glb", "very-high": "/maps/stoacity.glb", ultra: "/maps/stoacity.glb" };
  const variants = { "very-low": "minimal", low: "reduced", medium: "standard", high: "standard", "very-high": "standard", ultra: "standard" };
  for (const preset of presets) {
    const resolved = resolveRenderProfile({ version: 1, quality: preset });
    assert.equal(pack(resolved), packs[preset]);
    assert.deepEqual([resolved.variant, resolved.parameters.delivery.variant], [variants[preset], variants[preset]]);
    // A caller that still passes the preset name gets the same pack.
    assert.equal((graphicsPackUrl(base, preset) ?? base).pathname, packs[preset]);
    assert.deepEqual(resolved.changed, []);
  }
  assert.equal(graphicsPackUrl(base, "reduced").search, "?v=2");
  assert.deepEqual(GRAPHICS_VARIANTS.map(graphicsPackSuffix), [".very-low", ".low", "", undefined]);
  for (const entry of ["stoacity.low.glb", "stoacity.very-low.glb", "stoacity.gltf"])
    assert.equal(graphicsPackUrl(new URL("https://example.invalid/maps/" + entry), "minimal"), undefined);
  assert.equal(graphicsPackUrl(base, "standard"), undefined);
  assert.equal(graphicsPackUrl(base, undefined), undefined);

  // The preset name no longer decides: a phone on High fetches the reduced pack, and a desktop on High the base one.
  assert.equal(pack(resolveRenderProfile({ version: 1, platform: "phone-wifi", quality: "high" })), "/maps/stoacity.low.glb");
  assert.equal(pack(resolveRenderProfile({ version: 1, platform: "desktop-web", quality: "high" })), "/maps/stoacity.glb");
  assert.equal(pack(resolveRenderProfile({ version: 1, platform: "desktop-web", quality: "low" })), "/maps/stoacity.low.glb");
  // Lowering a material ceiling leaves the source mesh available.
  const lighter = resolveRenderProfile({ version: 1, quality: "medium", overrides: { assets: { texelDensity: 0.25 } } });
  assert.deepEqual([lighter.variant, lighter.settings.maxTextureDensity, lighter.settings.meshLevelOffset], ["standard", .25, 0]);
  assert.equal(resolveRenderProfile({ version: 1, quality: "low", overrides: { delivery: { variant: "standard" } } }).variant, "standard");

  // Half-density textures on a laptop can share the authored geometry pack.
  const laptop = resolveGraphicsParameters({ platform: "laptop-web", preset: "medium" });
  assert.deepEqual([laptop.variant, laptop.settings.textureDensityLimit, laptop.changed], ["standard", .5, []]);

  // A host that knows which packs a map has overrides the data file's list.
  const only = (published, options) => resolveGraphicsParameters({ ...options, publishedVariants: published });
  assert.deepEqual(only(GRAPHICS_VARIANTS, { preset: "high" }).changed, []);
  assert.equal(only(GRAPHICS_VARIANTS, { preset: "high" }).variant, "standard");
  assert.equal(only(GRAPHICS_VARIANTS, { overrides: { delivery: { variant: "full" } } }).variant, "full");
  const baseOnly = only(["standard"], { preset: "very-low" });
  assert.deepEqual([baseOnly.variant, baseOnly.changed], ["standard", [
    { parameter: "delivery.variant", requested: "minimal", resolved: "standard", reason: "unpublished" },
  ]]);
  assert.deepEqual([baseOnly.settings.meshLevelOffset, baseOnly.settings.maxTextureDensity], [2, .125]);
  assert.equal(only(["minimal", "standard"], { preset: "low" }).variant, "standard");
  assert.equal(only([], { preset: "low" }).variant, "reduced");

  // The Ultra ID is greater than the reduced IDs, but its geometry is denser than all of them.
  const withUltra = { overrides: { assets: { geometryDetail: 3 }, delivery: { variant: "full" } },
    publishedVariants: ["full", "reduced", "standard"] };
  const desktop = resolveGraphicsParameters(withUltra);
  assert.equal(desktop.variant, "full");
  assert.equal(desktop.parameters.assets.geometryDetail, 3);
  const cappedUltra = resolveGraphicsParameters({ ...withUltra, platform: "phone-wifi" });
  assert.equal(cappedUltra.variant, "reduced");
  assert.deepEqual(cappedUltra.changed[0], { parameter: "assets.geometryDetail", requested: 3, resolved: 1, reason: "cap" });
});

test("parameters that nothing consumes yet change neither the renderer's inputs nor the pack", () => {
  const unconsumed = Object.entries(data.parameters).filter(([, declared]) => !declared.consumed);
  assert.ok(unconsumed.some(([id]) => id === "assets.codec") && unconsumed.some(([id]) => id === "cpu.drawBudget"));
  for (const preset of presets) {
    const { settings, diagnostics, variant } = resolveRenderProfile({ version: 1, quality: preset });
    for (const [id, declared] of unconsumed) {
      const values = declared.values ?? [declared.min, declared.max ?? declared.min + 1];
      for (const value of values) {
        const resolved = resolveRenderProfile({ version: 1, quality: preset, overrides: nested(id, value) });
        assert.deepEqual([resolved.settings, resolved.diagnostics, resolved.variant], [settings, diagnostics, variant], id);
        assert.equal(at(resolved.parameters, id), value);
      }
    }
  }
  // The platform profiles differ from the baseline only through consumed parameters and caps.
  const desktop = resolveRenderProfile({ version: 1, platform: "desktop-web", quality: "high" });
  const baseline = resolveRenderProfile({ version: 1, quality: "high" });
  const { textureBudgetMiB, geometryBudgetMiB, ...desktopLoading } = desktop.diagnostics.loading;
  assert.equal(textureBudgetMiB, 1500);
  assert.equal(geometryBudgetMiB, 600);
  assert.equal(baseline.diagnostics.loading.textureBudgetMiB, undefined);
  assert.deepEqual([desktop.settings, { ...desktop.diagnostics, loading: desktopLoading }, desktop.variant],
    [baseline.settings, baseline.diagnostics, baseline.variant]);
});

test("device and connection signals select a platform profile", () => {
  const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    coarsePointer: true, maxTouchPoints: 5 };
  const android = { mobile: true, userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile Safari/537.36", deviceMemory: 8 };
  const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15" };
  // An iPhone reports neither memory nor connection, so it is a phone on Wi-Fi until someone says otherwise.
  assert.equal(detectGraphicsPlatform(iphone), "phone-wifi");
  assert.equal(detectGraphicsPlatform({ ...iphone, saveData: true }), "phone-cellular");
  assert.equal(detectGraphicsPlatform(android), "phone-wifi");
  // Wi-Fi also reports a 4G effective type, so only a slower one, or the connection's own type, shows cellular.
  assert.equal(detectGraphicsPlatform({ ...android, effectiveType: "4g" }), "phone-wifi");
  assert.equal(detectGraphicsPlatform({ ...android, effectiveType: "4g", connectionType: "cellular" }), "phone-cellular");
  for (const effectiveType of ["slow-2g", "2g", "3g"]) assert.equal(detectGraphicsPlatform({ ...android, effectiveType }), "phone-cellular");
  assert.equal(detectGraphicsPlatform({ ...android, connectionType: "wifi", saveData: true }), "phone-cellular");
  // The client hint is enough without a recognisable user agent, and so is a touch-first device such as an iPad.
  assert.equal(detectGraphicsPlatform({ mobile: true }), "phone-wifi");
  assert.equal(detectGraphicsPlatform({ ...mac, coarsePointer: true, maxTouchPoints: 5 }), "phone-wifi");
  // A touch screen beside a mouse is not a phone, and neither is a coarse pointer without touch.
  assert.equal(detectGraphicsPlatform({ ...mac, coarsePointer: false, maxTouchPoints: 10 }), "desktop-web");
  assert.equal(detectGraphicsPlatform({ ...mac, coarsePointer: true, maxTouchPoints: 0 }), "desktop-web");

  // Desktop unless the device shows it is smaller. A browser that reports nothing stays uncapped.
  assert.equal(detectGraphicsPlatform(), "desktop-web");
  assert.equal(detectGraphicsPlatform(mac), "desktop-web");
  assert.equal(detectGraphicsPlatform({ ...mac, deviceMemory: 8, maxTextureSize: 16384 }), "desktop-web");
  assert.equal(detectGraphicsPlatform({ ...mac, deviceMemory: 4, maxTextureSize: 16384 }), "laptop-web");
  assert.equal(detectGraphicsPlatform({ ...mac, deviceMemory: 8, maxTextureSize: 8192 }), "laptop-web");
  assert.equal(detectGraphicsPlatform({ ...mac, maxTextureSize: 8192 }), "laptop-web");
  // Data saving and connection speed describe a phone's link; they do not shrink a desktop.
  assert.equal(detectGraphicsPlatform({ ...mac, saveData: true, effectiveType: "3g" }), "desktop-web");
  // A native host decides on its own, whatever the embedded browser reports.
  for (const signals of [{}, iphone, { ...android, effectiveType: "2g" }, { deviceMemory: 2 }])
    assert.equal(detectGraphicsPlatform({ ...signals, native: true }), "native-pc");
  assert.equal(detectGraphicsPlatform({ ...iphone, native: false }), "phone-wifi");
});

test("detection is opt-in, the browser's signals are gathered on request, and a stated platform wins", t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const originalMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original); else delete globalThis.navigator;
    if (originalMedia) Object.defineProperty(globalThis, "matchMedia", originalMedia); else delete globalThis.matchMedia;
  });
  const browse = (navigator, coarse = false) => {
    Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true });
    Object.defineProperty(globalThis, "matchMedia", { configurable: true,
      value: query => ({ matches: coarse && query === "(pointer: coarse)" }) });
  };
  browse({ userAgent: "Mozilla/5.0 (Linux; Android 15) Mobile", userAgentData: { mobile: true }, maxTouchPoints: 5, deviceMemory: 4,
    connection: { type: "cellular", effectiveType: "4g", saveData: false } }, true);
  assert.deepEqual(graphicsPlatformSignals(), { mobile: true, userAgent: "Mozilla/5.0 (Linux; Android 15) Mobile", coarsePointer: true,
    maxTouchPoints: 5, deviceMemory: 4, connectionType: "cellular", effectiveType: "4g", saveData: false });
  assert.equal(detectBrowserGraphicsPlatform(), "phone-cellular");
  // What the host states is laid over what the browser reports.
  assert.equal(detectBrowserGraphicsPlatform({ native: true }), "native-pc");
  assert.equal(graphicsPlatformSignals({ maxTextureSize: 4096, saveData: true }).maxTextureSize, 4096);

  // Nothing is detected unless the host asks: on this phone every preset still resolves on the baseline.
  for (const preset of presets) {
    const resolved = resolveRenderProfile({ version: 1, quality: preset });
    assert.equal(resolved.platform, "baseline");
    assert.deepEqual([resolved.settings, resolved.diagnostics], [settingsBefore(preset), diagnosticsBefore(preset)]);
  }
  assert.equal(resolveRenderProfile(undefined, new URLSearchParams("graphics=high")).platform, "baseline");

  // A host that opts in passes the detected platform, and the phone's caps and default preset apply.
  const detected = { platform: detectBrowserGraphicsPlatform() };
  const opted = resolveRenderProfile(undefined, undefined, detected);
  assert.deepEqual([opted.platform, opted.preset, opted.variant], ["phone-cellular", "very-low", "minimal"]);
  const high = resolveRenderProfile({ version: 1, quality: "high" }, undefined, detected);
  assert.deepEqual([high.variant, high.settings.sunShadowMapSize, high.settings.fixtureShadowMapSize], ["reduced", 1024, 0]);
  // A phone goes without shader warm-up and antialiasing at every preset, not only the light ones.
  assert.deepEqual([high.parameters.gpu.antialiasing, high.diagnostics.effects.displayAA, high.diagnostics.loading.warmup,
    high.diagnostics.loading.textureWarmupMiB], ["none", false, false, 0]);
  const desk = resolveRenderProfile({ version: 1, quality: "high" }, undefined, { platform: detectGraphicsPlatform({ deviceMemory: 8 }) });
  assert.deepEqual([desk.platform, desk.parameters.gpu.antialiasing, desk.diagnostics.loading.warmup], ["desktop-web", "msaa", true]);

  // The player's stored choice and a link's platform both win over detection.
  assert.equal(resolveRenderProfile({ version: 1, platform: "desktop-web", quality: "high" }, undefined, detected).platform, "desktop-web");
  assert.equal(resolveRenderProfile({ version: 1, quality: "high" }, new URLSearchParams("platform=laptop-web"), detected).platform, "laptop-web");
  assert.equal(resolveRenderProfile({ version: 1, platform: "baseline", quality: "high" }, undefined, detected).variant, "standard");

  // A desktop browser that exposes nothing, and no browser at all.
  browse({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", maxTouchPoints: 0 });
  assert.equal(detectBrowserGraphicsPlatform(), "desktop-web");
  assert.equal(detectBrowserGraphicsPlatform({ deviceMemory: 4 }), "laptop-web");
  browse(undefined);
  assert.deepEqual(graphicsPlatformSignals({ native: true }), { native: true });
  assert.equal(detectBrowserGraphicsPlatform(), "desktop-web");
});
