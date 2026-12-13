import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, open, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";
import { PerspectiveCamera, Vector3 } from "three";
import { requireSmoothGi, root, selectProjects } from "./projects.mjs";
import { latestProjectLighting, matchesProjectLighting } from "../../tools/lighting/project.mjs";
import { tierFidelity } from "../../tools/delivery/fidelity-ladder.mjs";
import { restoreNodeProvenance } from "../../adapters/three/src/nodeProvenance.ts";
import { readWorldProjectSettings, worldProjectSettingsAsset } from "../../browser/model/world-project-settings.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: "string" },
  engine: { type: "string" },
  ui: { type: "string" },
  studio: { type: "string" },
  renderer: { type: "string", default: "webgpu" },
  graphics: { type: "string", multiple: true },
  compare: { type: "boolean" },
} });
const output = resolve(values.out ?? join(root, "../../generated/lighting-builds/industrial-courtyard"));
const engine = resolve(values.engine ?? join(root, "../.."));
const viewer = resolve(values.ui ?? join(engine, "generated/native-viewer"));
const { launchBrowser, waitForFrames } = await import(pathToFileURL(join(engine, "tools/browser.mjs")).href);
const { studioExecutable } = await import(pathToFileURL(join(engine, "tools/native-executable.mjs")).href);
const selectedProjects = selectProjects(positionals);
assert.ok(["webgpu", "webgl"].includes(values.renderer));
const delivery = output, screenshots = join(output, "verification", values.renderer);
await mkdir(screenshots, { recursive: true });
const cameraViews = {};
const daylight = {};
const plugPairs = [["blue", "gold"], ["orange", "red"]];
const presets = ["very-low", "low", "medium", "high"];
const capturePresets = values.graphics ?? presets;
assert.ok(capturePresets.every(preset => presets.includes(preset)), "Choose a stable graphics preset ID.");
const receipts = [];
const entries = new Map();
let physical;

/** Fingerprint the built render programs and their visible page shell. */
async function viewerHash() {
  const files = (await readdir(viewer, { recursive: true })).filter(file => /\.(html|css|js)$/.test(file)).sort();
  const hash = createHash("sha256");
  for (const file of files) {
    const source = join(viewer, file);
    hash.update(relative(viewer, source).replaceAll("\\", "/") + "\0");
    hash.update(createHash("sha256").update(await readFile(source)).digest());
  }
  return hash.digest("hex");
}

/** Sample pane interiors so edge antialiasing and mullion geometry cannot dominate the comparison. */
function medianColor(image, x, y) {
  const values = [[], [], []];
  const centerX = Math.floor(x * image.width);
  const centerY = Math.floor(y * image.height);
  for (let row = centerY - 4; row <= centerY + 4; ++row) {
    for (let column = centerX - 4; column <= centerX + 4; ++column) {
      const offset = 4 * (row * image.width + column);
      for (let channel = 0; channel < 3; ++channel) values[channel].push(image.data[offset + channel]);
    }
  }
  return values.map(channel => channel.sort((a, b) => a - b)[Math.floor(channel.length / 2)]);
}

/** The west gallery has dark rails with narrow highlights at this camera. */
function brightRailShare(image, corners) {
  const xs = corners.map(([x]) => x), ys = corners.map(([, y]) => y);
  const left = Math.ceil(image.width * Math.min(...xs)), right = Math.floor(image.width * Math.max(...xs));
  const top = Math.ceil(image.height * Math.min(...ys)), bottom = Math.floor(image.height * Math.max(...ys));
  let highlights = 0;
  for (let row = top; row < bottom; ++row) {
    for (let column = left; column < right; ++column) {
      const offset = 4 * (row * image.width + column);
      if (Math.min(...image.data.subarray(offset, offset + 3)) > 190) ++highlights;
    }
  }
  return highlights / ((right - left) * (bottom - top));
}

/** Project reference details from the courtyard's Z-up coordinates into the saved image. */
function overviewSample(overview, point) {
  const camera = new PerspectiveCamera(overview.fov, overview.frameAspect, .1, 100);
  const viewPoint = ([x, y, z]) => new Vector3(x, z, -y);
  camera.position.copy(viewPoint(overview.position));
  camera.lookAt(viewPoint(overview.target));
  camera.updateMatrixWorld();
  const projected = viewPoint(point).project(camera);
  return [(1 + projected.x) / 2, (1 - projected.y) / 2];
}

/** Compare matching packed inputs. A stale receipt cannot qualify a current scene. */
async function compareRenderers(report) {
  const projectId = "photographic";
  const overview = report.cameraViews[projectId]?.find(view => view.id === "courtyard-overview");
  assert.ok(overview, "the parity check requires the Photographic project");
  const other = report.renderer === "webgl" ? "webgpu" : "webgl";
  const previous = JSON.parse(await readFile(join(output, "verification", other, "receipt.json"), "utf8"));
  assert.equal(previous.collisionKey, report.collisionKey, "renderer receipts must cover the same courtyard");
  assert.equal(previous.viewerHash, report.viewerHash, "renderer receipts must use the same built viewer");
  assert.deepEqual(previous.cameraViews, report.cameraViews, "renderer receipts must use the same saved cameras");
  assert.ok(report.daylight[projectId] && previous.daylight?.[projectId], "the parity check requires a Photographic Day build");
  assert.equal(previous.entries?.[projectId], report.entries[projectId], "renderer receipts must use the same visual GLB");
  const image = async receipt => {
    const frame = receipt.views.find(view => view.projectId === projectId && view.preset === "high" && view.view === "courtyard-overview");
    assert.ok(frame, `${receipt.renderer} photographic overview at High`);
    return PNG.sync.read(await readFile(frame.screenshot));
  };
  const [active, baseline] = await Promise.all([image(report), image(previous)]);
  assert.deepEqual([active.width, active.height], [baseline.width, baseline.height]);
  for (const [feature, point] of [["west glazing", [-7.08, -.41, 8.65]], ["east glazing", [7.08, -.41, 8.65]]]) {
    const [x, y] = overviewSample(overview, point);
    const a = medianColor(active, x, y);
    const b = medianColor(baseline, x, y);
    assert.ok(a.every((channel, index) => Math.abs(channel - b[index]) <= 16),
      `${feature} differs between ${report.renderer} [${a}] and ${other} [${b}]`);
    console.log(`${feature} RGB medians ${report.renderer} [${a}] and ${other} [${b}]`);
  }
  for (const [renderer, frame] of [[report.renderer, active], [other, baseline]]) {
    const sky = medianColor(frame, ...overviewSample(overview, [0, 4, 15]));
    assert.ok(sky[0] >= 195 && sky[0] <= 225 && sky[2] - sky[0] >= 5,
      `${renderer} daylight opening should keep a pale blue sky, got [${sky}]`);
    const railShare = brightRailShare(frame, [-.7, .4].flatMap(y => [10.65, 11.7].map(z => overviewSample(overview, [-7.08, y, z]))));
    assert.ok(railShare <= .006, `${renderer} west rails have ${(railShare * 100).toFixed(2)}% near-white pixels`);
  }
}

/** Reads the delivered glTF metadata without loading texture, geometry or lighting buffers. */
async function readSceneJson(file) {
  const input = await open(file, "r");
  try {
    const header = Buffer.alloc(20);
    assert.equal((await input.read(header, 0, header.length, 0)).bytesRead, header.length, file);
    assert.equal(header.toString("ascii", 0, 4), "glTF", file);
    assert.equal(header.toString("ascii", 16, 20), "JSON", file);
    const chunk = Buffer.alloc(header.readUInt32LE(12));
    assert.equal((await input.read(chunk, 0, chunk.length, 20)).bytesRead, chunk.length, file);
    const document = JSON.parse(chunk.toString("utf8"));
    restoreNodeProvenance(document);
    return document;
  } finally {
    await input.close();
  }
}

/** Checks the lighting page and the independent glazing and foliage surface data. */
async function verifyDeliveredVisual(file, bake, painterly, delivery, preset) {
  const model = await readSceneJson(file);
  const tier = delivery?.tiers[preset];
  // Positions are quantized only on the geometry choice that asks for it; the reduced rungs quantize attributes.
  const compact = tierFidelity(delivery, preset).geometry === "positions";
  const foliageLod = delivery?.profiles.tree?.[preset]?.geometryLevels?.[0];
  const look = model.extras?.superspec;
  assert.equal(look?.style?.version, 1, `${file} lost the compiled document look`);
  assert.equal(look.legacyMaterialDefaults, undefined, `${file} requested legacy material defaults`);
  requireSmoothGi(look.style, file);
  requireSmoothGi(model.scenes[model.scene ?? 0]?.extras?.worldSpecRender?.style, file);
  const delivered = (plant, part) => model.nodes
    .filter(node => node.name?.startsWith(`${plant}/`) && node.mesh !== undefined
      && (node.name.includes(part) || painterly && part.startsWith("/leaves/")
        && node.name.includes(part.replace("/leaves/", "/patterned-leaves/"))))
    .flatMap(node => model.meshes[node.mesh].primitives);
  const checkPaint = (plant, part, alphaMode) => {
    const draws = delivered(plant, part);
    assert.ok(draws.length, `${file} is missing ${plant} ${part}`);
    for (const { material, attributes } of draws) {
      const surface = model.materials[material];
      assert.equal(surface.alphaMode, alphaMode, `${file} is missing ${plant} ${part} coverage`);
      assert.ok(surface.pbrMetallicRoughness.baseColorTexture && attributes.COLOR_0 !== undefined,
        `${file} is missing ${plant} ${part} pigment or texture`);
    }
  };
  for (const plant of ["tree-a", "tree-b"]) {
    checkPaint(plant, "/leaves/", "MASK");
    for (const { material } of delivered(plant, "/leaves/")) {
      const surface = model.materials[material];
      if (!compact) {
        assert.ok(surface.normalTexture, `${file} is missing ${plant}'s leaf normal map`);
        if (!surface.name?.startsWith("treespec/gaussian/patterned/")) {
          assert.ok(surface.occlusionTexture, `${file} is missing ${plant}'s authored leaf occlusion map`);
        }
      }
      assert.equal(surface.extras?.materialSpec?.faces?.normal, "shared");
      assert.equal(surface.extras?.materialSpec?.castsShadow, false);
      if (painterly) assert.ok(surface.extras?.materialSpec?.live?.find(operation => operation.id === "lightRamp")?.arguments.strength.value > 0);
      else if (!compact) {
        const transmission = surface.extras?.materialSpec?.live?.find(operation => operation.id === "diffuseTransmission");
        assert.equal(transmission?.version, 2, `${file} is missing ${plant}'s leaf transmission`);
        assert.ok(model.textures[transmission.arguments.mask.texture], `${file} is missing ${plant}'s transmission mask`);
      }
    }
    const proxies = delivered(plant, "/shadow");
    assert.equal(proxies.length, 1, `${file} needs one canopy shadow proxy for ${plant}`);
    const proxy = model.materials[proxies[0].material];
    assert.equal(proxy.extras?.materialSpec?.shadowOnly, true);
    assert.equal(proxy.extras?.materialSpec?.castsShadow, true);
    assert.equal(proxy.pbrMetallicRoughness.baseColorFactor[3], 0);
  }
  assert.ok(delivered("grass", "/turf").some(({ attributes }) => attributes.COLOR_0 !== undefined),
    `${file} is missing the painted turf receiver`);
  if (foliageLod !== undefined) {
    assert.equal(delivered("grass", "/soft/lod/").length, 0, `${file} ships blended grass overdraw`);
    for (const plant of ["tree-a", "tree-b"]) {
      assert.ok(delivered(plant, `/leaves/lod${foliageLod}`).length, `${file} needs the authored foliage LOD for this tier`);
      for (const level of [0, 1, 2, 3].filter(level => level !== foliageLod))
        assert.equal(delivered(plant, `/leaves/lod${level}`).length, 0);
    }
  } else checkPaint("grass", "/soft/lod/", "BLEND");
  if (compact) assert.equal(delivered("grass", "/tall/lod/").length, 0, `${file} ships extra grass cards`);
  else checkPaint("grass", "/tall/lod/", "MASK");
  if (painterly) {
    for (const plant of ["tree-a", "tree-b"]) for (const level of foliageLod === undefined ? [2, 3] : [foliageLod]) {
      const shell = delivered(plant, `/hull/lod${level}`);
      assert.ok(shell.length, `${file} is missing ${plant} canopy LOD ${level}`);
      for (const { material, attributes } of shell) {
        if (!compact) assert.ok(model.materials[material].normalTexture && attributes.TEXCOORD_0 !== undefined,
          `${file} is missing ${plant} leaf normals on canopy LOD ${level}`);
      }
    }
  } else {
    for (const plant of ["tree-a", "tree-b"]) {
      const bark = delivered(plant, "/bark/");
      assert.ok(bark.length, `${file} is missing ${plant}'s bark`);
      for (const { material, attributes } of bark) {
        const surface = model.materials[material];
        if (!compact) assert.ok(attributes.TEXCOORD_0 !== undefined && surface.normalTexture
          && surface.pbrMetallicRoughness.baseColorTexture && surface.pbrMetallicRoughness.metallicRoughnessTexture,
        `${file} is missing ${plant}'s bark mapping or MaterialSpec maps`);
      }
      assert.equal(delivered(plant, "/hull/lod0").length + delivered(plant, "/hull/lod1").length, 0,
        `${file} is drawing a shell through ${plant}'s near sprigs`);
      if (foliageLod !== undefined) assert.equal(delivered(plant, "/hull/").length, 0, `${file} ships the distant crown shell up close`);
      else assert.ok(delivered(plant, "/hull/lod2").some(({ material }) => model.materials[material].normalTexture),
        `${file} is missing ${plant}'s leaf normals on the distant crown`);
    }
  }
  assert.equal(bake.materialProfile, "production", `${file} must publish production materials`);
  const lighting = model.scenes[model.scene ?? 0].extras.superspec.lighting;
  const declared = new Map(lighting.lightmapPages.map(page => [page.id, page]));
  for (const page of declared.values()) {
    const expected = bake.lightmapPages.find(baked => baked.id === page.id);
    assert.ok(expected, `${file} refers to an unknown lightmap page`);
    assert.deepEqual([page.width, page.height], [expected.width, expected.height]);
    assert.equal(page.transportFormat, "uastc-hdr-luma-chroma");
    // Every tier compresses its lightmap planes; pages whose planes are all under 1 KiB stay raw.
    if (page.encoding !== undefined) assert.equal(page.encoding, "gzip", `${file} encodes a lightmap page unexpectedly`);
    for (const view of [page.transport, page.chroma, page.sky, page.shadow]) assert.ok(model.bufferViews[view]?.byteLength > 0);
  }
  for (const mesh of model.meshes) for (const primitive of mesh.primitives) {
    const page = primitive.extras?.superspecLightmapPage;
    if (page !== undefined) assert.ok(declared.has(page), `${file} omits a page used for a delivered draw`);
  }
  // A merged draw (a static batch or a material table) names the objects it holds in its sources. A merged level
  // hangs under its chain's level node. A tier's nearest delivered level is the chain's root, whatever its source
  // level; the levels behind it take probe light and are not the near rendition checked here.
  const parents = new Map(model.nodes.flatMap((node, index) => (node.children ?? []).map(child => [child, index])));
  const alternates = new Set(model.nodes.flatMap(node => node.extensions?.MSFT_lod?.ids ?? []));
  const coarse = node => {
    for (let at = model.nodes.indexOf(node); at !== undefined; at = parents.get(at))
      if (alternates.has(at)) return true;
    return false;
  };
  const holds = (node, id) => !coarse(node) && [node.extras?.worldSpecStaticBatch, node.extras?.superspecDrawGroup]
    .some(merged => merged?.sources?.some(source => source.objectId === id));
  // The connected floor and wall returns need surface lighting on both sides of each join.
  const lowerSurfaces = [
    "courtyard-floor", "north-pier-west", "north-pier-center", "north-pier-east", "south-pier-west", "south-pier-east",
    ...["west", "east"].flatMap(side => [1, 2, 3, 4].map(index => `${side}-pier-${index}`)),
    ...["nw", "ne", "sw", "se"].map(corner => `ground-rounded-${corner}/wall`),
  ];
  for (const id of lowerSurfaces) {
    const draws = model.nodes.filter(node => node.mesh !== undefined && !coarse(node)
      && (node.extras?.objectId === id || holds(node, id)))
      .flatMap(node => model.meshes[node.mesh].primitives);
    assert.ok(draws.length && draws.every(draw => Number.isInteger(draw.attributes.TEXCOORD_1)),
      `${file} needs surface lightmaps on ${id}`);
  }
  for (const color of ["orange", "blue", "red", "gold"]) {
    const lead = `${color}-power-lead`;
    const draws = model.nodes.filter(node => node.mesh !== undefined && (node.extras?.objectId === lead || holds(node, lead)))
      .flatMap(node => model.meshes[node.mesh].primitives);
    assert.ok(draws.length, `${file} is missing the ${color} power lead`);
    for (const { attributes, extras } of draws) {
      assert.ok(Number.isInteger(attributes.TEXCOORD_1), `${file} needs surface lightmap UVs on ${lead}`);
      if (extras?.superspecLightmapPages) {
        assert.equal(model.accessors[attributes._SUPERSPEC_LIGHT_UV]?.type, "VEC3",
          `${file} lost the per-vertex lightmap page on ${lead}`);
        assert.ok(extras.superspecLightmapPages.length && extras.superspecLightmapPages.every(id => declared.has(id)),
          `${file} lost a lightmap page used by ${lead}`);
      } else assert.ok(declared.has(extras?.superspecLightmapPage), `${file} needs a lightmap page on ${lead}`);
    }
  }
  assert.deepEqual(lighting.probes.dimensions, bake.probes.dimensions, `${file} lost the published probe grid`);
  assert.equal(lighting.probes.spacing, bake.probes.spacing, `${file} lost the published probe spacing`);
  if (tier?.lighting?.reflections === "off") assert.equal(lighting.reflections, undefined, `${file} should not ship reflection captures`);
  else assert.deepEqual([lighting.reflections.width, lighting.reflections.height, lighting.reflections.probes.length],
    [bake.reflections.width, bake.reflections.height, bake.reflections.count], `${file} lost the published reflection resolution`);
  // Intersect source and material index ranges so the geometry and finish
  // checks cover the same faces after the draw plan has merged owners.
  const windows = [];
  const windowOwner = id => /-window(?:-extension)?$/.test(id);
  for (const node of model.nodes) {
    if (node.mesh === undefined || coarse(node)) continue;
    const sources = node.extras?.superspecDrawGroup?.sources ?? node.extras?.worldSpecStaticBatch?.sources
      ?? [{ objectId: node.extras?.objectId, meshId: node.name }];
    if (!sources.some(source => windowOwner(source.objectId))) continue;
    for (const draw of model.meshes[node.mesh].primitives) {
      const count = model.accessors[draw.indices].count;
      const table = model.extras?.superspecMaterialTables?.tables[draw.extras?.superspecMaterialTable];
      const ranges = draw.extras?.superspecMaterialRanges ?? [[0, count]];
      let start = 0;
      for (const { objectId, meshId, endTriangle } of sources) {
        const end = endTriangle === undefined ? count : endTriangle * 3;
        if (windowOwner(objectId)) {
          let previous = 0;
          for (const [slot, limit] of ranges) {
            const indices = Math.min(end, limit) - Math.max(start, previous);
            if (indices > 0) {
              const material = model.materials[table ? table.materials[slot] : draw.material];
              windows.push({ meshId, draw, indices, material });
            }
            previous = limit;
          }
        }
        start = end;
      }
      assert.equal(start, count, `${file} has incomplete source ranges on ${node.name}`);
    }
  }
  const windowPolicy = delivery?.profiles.window?.[preset];
  if (windowPolicy?.surfaceParts || preset === "high" && windowPolicy?.batchStatic) {
    const draws = new Set(windows.map(part => part.draw)).size;
    const triangles = windows.reduce((sum, part) => sum + part.indices / 3, 0);
    if (preset === "medium") {
      assert.ok(draws < 550 && triangles <= 61000, `${file} exceeds the Medium window budget`);
      assert.ok(windows.every(part => !part.meshId?.includes("/interior-jamb-plug-slot-")), `${file} ships the small plug slots at Medium`);
    } else {
      assert.ok(draws <= 700, `${file} exceeds the High window draw budget`);
      assert.equal(triangles, 66212, `${file} must retain the full window geometry`);
      const beads = windows.filter(part => /\/bead-(?:upright|rail)-/.test(part.meshId));
      assert.ok(beads.length && beads.every(part => part.material.normalTexture),
        `${file} lost the authored glazing bead finish at High`);
    }
    const frames = windows.filter(part => part.meshId?.includes("/shared-mullion-"));
    assert.ok(frames.length && frames.every(part => part.material.normalTexture),
      `${file} lost the authored mullion finish`);
  }
  const panes = windows.filter(({ material }) => material.alphaMode === "BLEND");
  assert.equal(panes.reduce((sum, pane) => sum + pane.indices, 0), 80 * 6, `${file} transparent window panes`);
  if (compact) assert.ok(new Set(panes.map(pane => pane.draw)).size <= 14, `${file} combines panes within each window assembly`);
  const flatGlass = windowPolicy?.surface === "flat" && !windowPolicy.surfaceParts;
  for (const { draw: { attributes }, material } of panes) {
    if (flatGlass) {
      const alpha = material.pbrMetallicRoughness?.baseColorFactor?.[3];
      assert.ok(alpha > 0 && alpha < 1, `${file} needs translucent flat glass`);
    } else {
      assert.ok(material.extras?.materialSpec?.live?.some(operation => operation.id === "reflectionProbe"),
        `${file} window glass is missing its reflection probe`);
      assert.ok(Number.isInteger(attributes.TEXCOORD_0), `${file} window glass is missing its surface UVs`);
    }
    assert.equal(attributes.TEXCOORD_1, undefined, `${file} window glass must bypass opaque lightmap UVs`);
  }
}

/** Checks coverage against a published slab's triangulated top in domain XY. */
function slabCovers(slab, x, y) {
  return slab.triangles.some(triangle => {
    const edges = triangle.map((index, edge) => {
      const [ax, ay] = slab.points[index];
      const [bx, by] = slab.points[triangle[(edge + 1) % 3]];
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    });
    return edges.every(value => value >= 0) || edges.every(value => value <= 0);
  });
}

/** Check for a clear line from the lawn through the edges of the opening. */
function verifyLawnSun(manifest, floors, lawn, sun, projectId) {
  const [dx, dy, dz] = sun.direction;
  assert.deepEqual(sun.direction, [.374, -.62, .69], `${projectId} uses the original sun angle`);
  const [cx, cy, elevation] = lawn.matrix[3];
  const { width, depth } = lawn.attributes;
  const roofs = ["first-gallery", "second-gallery", "gallery-roof", "lightwell-parapet", "lightwell-coping"].map(id => {
    const bounds = manifest.meshes.filter(candidate => candidate.objectId === id && candidate.visible)
      .flatMap(mesh => mesh.bounds.map(([, , height]) => height));
    assert.ok(bounds.length, `${projectId} ${id} has visible slab bounds`);
    return { slab: floors.get(id), distances: [Math.min(...bounds), Math.max(...bounds)]
      .map(height => (height - elevation) / dz) };
  });
  const direct = (x, y) => roofs.every(({ slab, distances }) => distances.every(distance =>
    !slabCovers(slab, x + distance * dx, y + distance * dy)));
  const samples = [-.4, -.2, 0, .2, .4].flatMap(x => [-.46, -.25, 0, .25, .46]
    .map(y => direct(cx + x * width, cy + y * depth)));
  assert.ok(samples.some(Boolean), `${projectId} the daylight opening reaches the lawn`);
  assert.ok(samples.includes(false), `${projectId} part of the lawn has shelter from direct sun`);
}

/** Verifies catalog ownership and the separate canonical physical envelope of each curved piece. */
function verifyCurvedReceivers(manifest, objects, projectId) {
  const columns = ["west", "east"].map(side => [
    `courtyard-column-${side}/shaft`, `courtyard-column-${side}/collision`, "circular-pillar",
  ]);
  const corners = ["nw", "ne", "sw", "se"].map(direction => [
    `ground-rounded-${direction}/wall`, `ground-rounded-${direction}/collision`, "curved-wall",
  ]);
  const colliders = new Set(manifest.colliders);
  for (const [visualId, physicalId, item] of [...columns, ...corners]) {
    const label = `${projectId} ${visualId}`;
    assert.equal(objects.get(visualId)?.attributes.src, `@standard/concrete/${item}.geometry.json`, label);
    const rendered = manifest.meshes.filter(mesh => mesh.objectId === visualId && mesh.visible);
    assert.ok(rendered.length > 0 && rendered.every(mesh => !colliders.has(mesh.id)), label);
    const physical = manifest.meshes.find(mesh => mesh.objectId === physicalId && colliders.has(mesh.id));
    assert.equal(physical?.visible, false, `${label} missing a separate invisible collider`);
    for (const axis of [0, 1, 2]) {
      const min = Math.min(...rendered.map(mesh => mesh.bounds[0][axis]));
      const max = Math.max(...rendered.map(mesh => mesh.bounds[1][axis]));
      assert.ok(Math.abs(min - physical.bounds[0][axis]) <= 0.001, `${label} collision minimum`);
      assert.ok(Math.abs(max - physical.bounds[1][axis]) <= 0.001, `${label} collision maximum`);
    }
  }
}

/** Keeps opaque props above bench height out of the lower window sightlines. */
function verifyLowerWindowClearance(window, manifest, projectId) {
  const { width, bayCount, height } = JSON.parse(window.attributes.parameters);
  const [along, outward, , origin] = window.matrix;
  const clearance = [along, outward].map((direction, axis) => {
    const component = point => direction[0] * (point[0] - origin[0]) + direction[1] * (point[1] - origin[1]);
    const [min, max] = axis === 0 ? [0.08, width * bayCount - 0.08] : [-0.30, -0.08];
    return bounds => {
      const [a, b] = bounds.map(component);
      return Math.min(a, b) < max && Math.max(a, b) > min;
    };
  });
  const transparent = new Set(manifest.materials.filter(m => m.alphaMode === "BLEND").map(m => m.id));
  const blocker = manifest.meshes.find(mesh => mesh.visible && mesh.objectId !== window.id
    && !transparent.has(mesh.material) && mesh.bounds[0][2] < origin[2] + height - 0.12
    && mesh.bounds[1][2] > origin[2] + 0.50 && clearance.every(overlaps => overlaps(mesh.bounds)));
  assert.equal(blocker?.id, undefined, `${projectId} ${window.id} has a blocked glazing opening`);
}

/** Checks that each cubic run clears a conservative rectangle enclosing the raised garden in XY. */
function verifyLeadClearance(declaration, bed, radius) {
  const minX = Math.min(...bed.map(point => point[0]));
  const maxX = Math.max(...bed.map(point => point[0]));
  const minY = Math.min(...bed.map(point => point[1]));
  const maxY = Math.max(...bed.map(point => point[1]));
  const samples = 128;
  let [start] = declaration.attributes.points;
  for (const { attributes: { controls, to } } of declaration.children) {
    const [first, second] = controls;
    const hull = [start, first, second, to];
    const longestEdge = Math.max(...hull.slice(1).map(([x, y], index) =>
      Math.hypot(x - hull[index][0], y - hull[index][1])));
    const samplingBound = 3 * longestEdge / (2 * samples);
    for (let index = 0; index <= samples; ++index) {
      const t = index / samples, u = 1 - t;
      const [x, y] = start.slice(0, 2).map((value, axis) =>
        u ** 3 * value + 3 * u ** 2 * t * first[axis] + 3 * u * t ** 2 * second[axis] + t ** 3 * to[axis]);
      const distance = Math.hypot(Math.max(minX - x, x - maxX, 0), Math.max(minY - y, y - maxY, 0));
      assert.ok(distance >= radius + 0.10 + samplingBound,
        `${declaration.id} must clear the raised bed by 0.10 m at [${x}, ${y}]`);
    }
    start = to;
  }
}

const builtViewer = await viewerHash();
const studio = spawn(values.studio ?? studioExecutable(), ["serve", "--ui", viewer, "--artifacts", delivery],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
const exited = once(studio, "close");
exited.catch(() => {});
let browser;
try {
  const origin = await new Promise((done, fail) => {
    const timeout = setTimeout(() => fail(Error("The native viewer did not start.")), 15000);
    createInterface({ input: studio.stderr }).on("line", line => {
      const address = /^Native Studio listening at (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);
      if (address) { clearTimeout(timeout); done(address[1]); }
      else process.stderr.write(line + "\n");
    });
    exited.then(([code]) => { clearTimeout(timeout); fail(Error(`Native viewer exited ${code}`)); },
      error => { clearTimeout(timeout); fail(error); });
  });
  browser = await launchBrowser();
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 960, height: 540 } });
  const browserErrors = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("console", event => { if (event.type() === "error") browserErrors.push(event.text()); });
  for (const { id: projectId } of selectedProjects) {
    const { project, latest } = await latestProjectLighting(join(delivery, projectId));
    assert.ok(latest, `${projectId} has no published lighting`);
    assert.ok(await matchesProjectLighting(project, latest.inputs), `${projectId} lighting is stale`);
    const settings = readWorldProjectSettings(await readFile(project.assets[worldProjectSettingsAsset]));
    const views = settings.views.filter(view => view.appearance === "full-render");
    const overview = views.find(view => view.id === "courtyard-overview");
    assert.ok(overview);
    for (const view of views) assert.equal(view.frameAspect, 16 / 9, `${view.id} uses a widescreen frame`);
    cameraViews[projectId] = views;
    const path = join(delivery, projectId, latest.generation);
    const publishedUrl = `/artifacts/${projectId}/${latest.generation}`;
    const [game, manifest, collision, published] = await Promise.all([
      readFile(join(path, "game.json"), "utf8").then(JSON.parse),
      readFile(join(path, "receipts/manifest.json"), "utf8").then(JSON.parse),
      readFile(join(path, "collision.glb")),
      readFile(join(path, "receipts/delivery.json"), "utf8").then(JSON.parse),
    ]);
    const routes = manifest.validation.routes.map(({ id, verifiedRoutes, path }) => [id, verifiedRoutes, path]);
    assert.equal(routes.length, 6);
    assert.ok(routes.every(([, verified]) => verified === 1));
    assert.equal(game.markers.length, 6);
    const size = collision.readUInt32LE(12);
    const geometry = JSON.parse(collision.toString("utf8", 20, 20 + size));
    delete geometry.extras;
    for (const node of geometry.nodes) delete node.extras;
    const collisionKey = createHash("sha256").update(JSON.stringify(geometry))
      .update(collision.subarray(28 + size)).digest("hex");
    physical ??= { collisionKey, routes, player: game.player };
    assert.deepEqual({ collisionKey, routes, player: game.player }, physical);
    assert.equal(manifest.lighting.lights.filter(light => light.runtime).length, 2);
    const sun = manifest.lighting.lights.find(light => light.role === "sun");
    daylight[projectId] = Boolean(sun);
    const aml = await readFile(project.source, "utf8");
    const profile = /\blighting-profile\s*=\s*["']([^"']+)/.exec(aml)?.[1];
    const choice = settings.lightingProfiles?.find(option => option.entry === profile);
    if (choice) assert.equal(Boolean(sun), choice.label === "Day");
    requireSmoothGi(manifest.style, projectId);
    const objects = new Map(manifest.architecture.objects.map(object => [object.id, object]));
    const gameObjects = new Map(game.gameObjects.placements.map(placement => [placement.id, placement]));
    verifyCurvedReceivers(manifest, objects, projectId);
    const declarations = new Map(manifest.architecture.declarations.map(declaration => [declaration.id, declaration]));
    const floors = new Map(manifest.architecture.floors.map(floor => [floor.id, floor]));
    const coping = floors.get("lightwell-coping");
    const [, opening] = coping.loops;
    const halfWidth = Math.max(...opening.map(([x]) => x));
    assert.ok(halfWidth * 2 >= 13.2 && Math.min(...opening.map(([x]) => x)) === -halfWidth,
      `${projectId} widened centered lightwell crest`);
    const gallery = floors.get("second-gallery");
    assert.equal(slabCovers(gallery, 0, 6.6), false, `${projectId} lower aperture sightline`);
    assert.equal(slabCovers(gallery, 2, 6.6), true, `${projectId} side of the gallery behind the aperture`);
    const roof = floors.get("gallery-roof");
    assert.equal(slabCovers(roof, 1.5, 6.3), false, `${projectId} offset skylight illuminating the lower aperture`);
    assert.equal(slabCovers(roof, 0, 6.3), true, `${projectId} roof over the upper aperture's sightline`);
    for (const slab of [floors.get("first-gallery"), gallery, roof]) {
      for (const side of [-1, 1]) {
        assert.equal(slabCovers(slab, side * (halfWidth + .04), 0), false, `${projectId} ${slab.id} lightwell edge`);
        assert.equal(slabCovers(slab, side * (halfWidth + .06), 0), true, `${projectId} ${slab.id} projecting nose`);
      }
    }
    const windows = [...objects.values()].filter(({ attributes }) =>
      attributes.src === "@standard/window/courtyard-window.geometry.json");
    const windowRows = windows.map(({ attributes }) => JSON.parse(attributes.parameters));
    assert.equal(windowRows.length, 14, `${projectId} courtyard window runs`);
    for (const [height, bays, count] of [[3.3, 3, 4], [3.3, 6, 2], [3.13, 7, 4], [2.78, 7, 4]]) {
      assert.equal(windowRows.filter(row => row.width === 0.825 && row.height === height && row.bayCount === bays).length, count,
        `${projectId} ${bays}-bay windows at height ${height} m`);
    }
    for (const window of windows) {
      const { id, matrix } = window;
      const [, [nx, ny], , [x, y]] = matrix;
      assert.ok(nx * x + ny * y > 0, `${projectId} ${id} presents the frame front to the court`);
      if (JSON.parse(window.attributes.parameters).height === 3.3) verifyLowerWindowClearance(window, manifest, projectId);
    }
    for (const side of ["west", "east"]) {
      for (const extension of ["", "-extension"]) {
        const middle = objects.get(`${side}-middle-window${extension}`).matrix;
        const upper = objects.get(`${side}-upper-window${extension}`).matrix;
        assert.deepEqual(middle[3].slice(0, 2), upper[3].slice(0, 2), `${projectId} ${side} stacked window anchors`);
        assert.deepEqual(middle.slice(0, 2), upper.slice(0, 2), `${projectId} ${side} stacked mullion grid`);
        assert.ok(Math.abs(Math.abs(middle[3][0]) - halfWidth - .38) < .001,
          `${projectId} ${side} glazing has a 0.33 m gallery overhang`);
      }
      const benchId = `courtyard-bench-${side}/seat`;
      const [[xx, xy]] = objects.get(benchId).matrix;
      assert.ok(Math.abs(xx) < 1e-9 && Math.abs(Math.abs(xy) - 1) < 1e-9,
        `${projectId} ${side} bench runs along its wall`);
      const seat = manifest.meshes.find(mesh => mesh.objectId === benchId && mesh.visible);
      const pierBounds = manifest.meshes.filter(mesh => mesh.objectId === `${side}-pier-4` && mesh.visible)
        .flatMap(mesh => mesh.bounds.map(([x]) => Math.abs(x)));
      assert.ok(pierBounds.length, `${projectId} ${side} bench has an adjacent pier`);
      const wallGap = Math.min(...pierBounds) - Math.max(...seat.bounds.map(([x]) => Math.abs(x)));
      assert.ok(wallGap > 0.02 && wallGap < 0.15, `${projectId} ${side} bench sits next to its pier`);
    }
    const bed = declarations.get("garden-kerb-plan").attributes.points;
    for (const axis of [0, 1]) {
      const coordinates = bed.map(point => point[axis]);
      const min = Math.min(...coordinates), max = Math.max(...coordinates);
      assert.ok(Math.abs(min + max) < 0.05,
        `${projectId} garden must stay centered on the courtyard datum`);
      assert.ok(max - min >= [4, 6][axis], `${projectId} garden has room for both trees and lawn`);
    }
    const cableSection = declarations.get("cable-cross-section").attributes.points;
    const cableRadius = Math.max(...cableSection.map(([x, y]) => Math.hypot(x, y)));
    const wallAxis = declarations.get("power-wall-axis").attributes.points;
    const mainWallY = Math.min(...wallAxis.map(point => point[1]));
    const wallThickness = objects.get("power-wall").attributes.thickness;
    const wallEnds = [Math.min(...wallAxis.map(point => point[0])), Math.max(...wallAxis.map(point => point[0]))];
    const wallSpan = wallEnds[1] - wallEnds[0];
    const slots = wallAxis.slice(0, -1).flatMap(([x, y], index) => {
      const [nextX, nextY] = wallAxis[index + 1];
      return y > mainWallY && y === nextY ? [{ x: (x + nextX) / 2, y, width: Math.abs(nextX - x) - wallThickness }] : [];
    });
    assert.equal(slots.length, 2, `${projectId} two recessed slots`);
    for (const [index, slot] of slots.entries()) {
      const quarterPoint = wallEnds[0] + wallSpan * (index === 0 ? .25 : .75);
      assert.ok(slot.width > 1.5 && slot.width <= 2 && Math.abs(slot.x - quarterPoint) < .02,
        `${projectId} slot must be at the wall quarter point and at most 2 m wide`);
      assert.ok(slot.y - mainWallY >= .25 && slot.y - mainWallY <= .5, `${projectId} shallow slot recess`);
    }
    for (const [west, east] of plugPairs) {
      const positions = [west, east].map((color, index) => {
        const position = objects.get(`${color}-power-plug`).matrix[3];
        assert.deepEqual(objects.get(`${color}-power-socket`).matrix[3], position);
        for (const [part, resource] of [["plug", "courtyard-plug-body"], ["socket", "courtyard-socket"]]) {
          const placement = gameObjects.get(`${color}-power-${part}`);
          assert.ok(placement, `${projectId} game contains the ${color} ${part}`);
          assert.equal(placement.prefab, `@standard/power/${resource}.prefab.json`);
          assert.deepEqual(placement.frame.slice(12, 15), position);
        }
        const [x, y] = position;
        assert.ok(Math.abs(x - slots[index].x) < .005, `${projectId} ${color} plug is centered in its slot`);
        assert.ok(Math.abs(y - (slots[index].y - wallThickness / 2)) < .005,
          `${projectId} ${color} socket is flush with the recessed wall`);
        assert.ok(manifest.meshes.some(mesh => mesh.objectId === `${color}-power-lead` && mesh.visible));
        assert.ok(manifest.meshes.some(mesh => mesh.objectId === `${color}-floor-port` && mesh.visible));
        verifyLeadClearance(declarations.get(`${color}-cable-axis`), bed, cableRadius);
        return position;
      });
      const [[x, y, z], other] = positions;
      assert.deepEqual(other, [-x, y, z], `${projectId} ${west} and ${east} mount positions are mirrored`);
    }
    assert.equal([...objects.values()].filter(object => object.attributes.src === "@standard/power/courtyard-plug-body.geometry.json").length,
      4, `${projectId} four physical plug placements`);
    assert.ok(manifest.batches.some(batch => batch.objectId === "grass" && batch.visible));
    const soilElevation = objects.get("garden-bed").attributes.elevation;
    if (sun) verifyLawnSun(manifest, floors, objects.get("grass"), sun, projectId);
    const [center, front] = ["tree-a", "tree-b"].map(id => objects.get(id).matrix[3]);
    assert.deepEqual(center, [0, 0, soilElevation], `${projectId} main tree is centered in the garden`);
    const [cameraX, cameraY] = overview.target.map((coordinate, axis) => coordinate - overview.position[axis]);
    const [treeX, treeY] = center.map((coordinate, axis) => coordinate - front[axis]);
    assert.ok(treeY > 0 && Math.abs(treeX * cameraY - treeY * cameraX) < 1e-9,
      `${projectId} both tree anchors follow the overview axis`);
    const treeHeights = ["tree-a", "tree-b"].map(id => {
      const [x, y, z] = objects.get(id).matrix;
      assert.ok([x, y, z].every(axis => Math.abs(Math.hypot(...axis) - 1) < 1e-9),
        `${projectId} ${id} uses the dimensions generated by TreeSpec`);
      const batches = manifest.batches.filter(batch => batch.objectId === id && batch.visible);
      const height = Math.max(...batches.map(batch => batch.bounds[1][2])) - soilElevation;
      const [minHeight, maxHeight] = id === "tree-a" ? [5.1, 6.0] : [2.5, 3.4];
      assert.ok(height >= minHeight && height <= maxHeight,
        `${projectId} ${id} draw bounds must stand ${minHeight}–${maxHeight} m above the soil`);
      return height;
    });
    assert.ok(treeHeights[0] > treeHeights[1], `${projectId} the main crown must clear the front tree`);
    if (published.bundles) assert.equal(new Set(Object.values(latest.tiers)).size, presets.length + Number(Boolean(latest.tiers.ultra)));
    for (const preset of presets) {
      const bake = published.bakeByTier?.[preset] ?? (["low", "very-low"].includes(preset) ? published.mobileBake : published.bake);
      await verifyDeliveredVisual(join(path, latest.tiers[preset]), bake, projectId === "painterly", project.graphicsDelivery, preset);
      const limits = project.graphicsDelivery?.tiers[preset];
      if (limits?.maxDeliveryBytes) {
        const report = published.bundles[preset];
        assert.ok(report.deliveryBytes <= limits.maxDeliveryBytes, `${projectId} exceeded the mobile bundle budget`);
        assert.ok(report.prunedLevels > 0 && report.batchedDraws > 0, `${projectId} ships unreduced mobile geometry`);
        assert.ok(bake.settings.texelsPerMeter < published.bakeByTier.medium.settings.texelsPerMeter,
          `${projectId} mobile lighting needs its own bake density`);
      }
    }
    entries.set(projectId, createHash("sha256").update(await readFile(join(path, latest.tiers.medium))).digest("hex"));
    for (const preset of capturePresets) {
      for (const view of views) {
        await page.setViewportSize({ width: 960, height: Math.round(960 / (view.frameAspect ?? 16 / 9)) });
        const expected = `${publishedUrl}/${latest.tiers[preset]}`;
        const responses = new Map();
        const record = response => {
          if (response.request().method() === "GET" && new URL(response.url()).pathname.startsWith("/artifacts/")) {
            responses.set(new URL(response.url()).pathname, response.status());
          }
        };
        page.on("response", record);
        const query = new URLSearchParams({
          gltf: `${publishedUrl}/${game.visual}`,
          camera: view.position.join(","), target: view.target.join(","), fov: String(view.fov),
          platform: "baseline", graphics: preset, renderer: values.renderer, gpuprobe: "",
          warmup: "off", firstframeshaders: "off",
        });
        await page.goto(origin + "/native.html?" + query);
        await page.addStyleTag({ content: "header, .caption { display: none !important; } main.file-preview { height: 100dvh; }" });
        const status = page.locator('#status:is([data-state="ready"], [data-state="error"])');
        await status.waitFor({ state: "attached", timeout: 180000 });
        assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
        assert.equal(await status.getAttribute("data-renderer"), values.renderer, await status.textContent());
        const graphics = await page.evaluate(async () => {
          const view = window.__worldSpecView;
          view.render();
          await view.settle?.();
          const lights = [];
          view.scene.traverse(object => {
            if (object.isSpotLight && object.layers.mask !== 0) lights.push({ name: object.name, casts: object.castShadow });
          });
          return { ...view.graphics, lights };
        });
        await waitForFrames(page);
        assert.equal(graphics.preset, preset);
        assert.equal(graphics.lights.filter(light => light.name.startsWith("service-bay-fixture-")).length, 2);
        assert.equal(responses.get(expected), 200, [...responses.keys()].join(", "));
        assert.ok([...responses].every(([, status]) => status >= 200 && status < 300));
        if (published.bundles) assert.ok([...responses.keys()].every(url => url.startsWith(expected.slice(0, -"scene.glb".length))),
          `${projectId} ${preset} fetched files from another bundle`);
        page.removeListener("response", record);
        const screenshot = join(screenshots, `${projectId}-${preset}-${view.id}.png`);
        await page.locator("#viewport canvas").screenshot({ path: screenshot });
        receipts.push({ projectId, preset, view: view.id, screenshot, resources: [...responses], graphics });
      }
    }
  }
  assert.deepEqual(browserErrors, []);
  assert.equal(await viewerHash(), builtViewer, "the built viewer changed while captures were running");
  const report = { renderer: values.renderer, collisionKey: physical?.collisionKey, routes: physical?.routes.length,
    viewerHash: builtViewer, cameraViews, daylight, entries: Object.fromEntries(entries), views: receipts };
  if (values.compare) await compareRenderers(report);
  await writeFile(join(screenshots, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`Verified ${receipts.length} delivered views and their canonical collision in ${values.renderer}.`);
} finally {
  try { await browser?.close(); }
  finally { studio.kill(); await exited.catch(() => {}); }
}
