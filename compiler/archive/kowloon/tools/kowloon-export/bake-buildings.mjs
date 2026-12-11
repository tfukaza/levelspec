/** Publish the MaterialSpec bake on the original WorldSpec triangles. Each page contains
 * mesh-local UV charts. The game can light and view all the original surfaces independently. */
import { readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Document, NodeIO, TextureInfo } from "@gltf-transform/core";
import { KHRMaterialsEmissiveStrength } from "@gltf-transform/extensions";
import sharp from "sharp";
import { buildingEmission, nativeBuildingPixels, webGlBuildingPixels } from "./building-pixels.mjs";
import { chartPages } from "./chart-pages.mjs";
import { bakeKey, bakeSettings, chartPlacement, dielectricFinish, filterChart, keptFinish, packReceiverGroups, receiverCharts, scaledEdge,
  tierDensities } from "./chart-atlas.mjs";
import { findMaterialsCli, materialsCliCandidates } from "../delivery/materials-cli.mjs";
import { readPrototypeJson } from "./prototype-json.mjs";
import { bakedReceiverDetails, geometryDetailExtras } from "./geometry-detail.mjs";
import { receiverChartCommand, receiverChartLimits, receiverChartPainter } from "./receiver-chart-pixels.mjs";
import { graphicsAllows } from "../../adapters/three/src/graphicsVisibility.ts";
import { openBaker, createCanvas, ImageData, bakeIdentity, studio } from "../../tools/headless/host.mjs";
import { bakeBuilding, bakeBuildingCpu } from "../../tools/headless/building.mjs";
import { parseArgs } from "node:util";

const { values: options, positionals: [directory, only, ...excess] } = parseArgs({ allowPositionals: true,
  options: { density: { type: "string" }, "page-limit": { type: "string" }, layout: { type: "string" },
    "atlas-cli": { type: "string" }, pixels: { type: "string" }, publish: { type: "boolean" } } });
if (!directory || excess.length) throw Error("Usage: node bake-buildings.mjs directory [prototype]\n"
  + "  [--density ultra|medium|low|very-low|FRACTION]  texel density as a fraction of the authored density (ultra and medium, 1)\n"
  + "  [--page-limit TEXELS]                     longest page side (4096)\n"
  + "  [--layout charts|receivers]               pack single charts (default) or whole receiver atlases on 2048 pages\n"
  + "  [--atlas-cli PATH|js]                     receiver chart tool (native when available)\n"
  + "  [--pixels cpu|webgl|webgl-atlas|webgl-atlas-relief]  write a comparison beside the standard native bake\n"
  + "  [--publish]                               publish the standard entry when explicitly selecting --pixels cpu");
if (options.pixels !== undefined && !["cpu", "webgl", "webgl-atlas", "webgl-atlas-relief"].includes(options.pixels))
  throw Error("Unknown pixel source " + options.pixels);
const cpuPixels = options.pixels === undefined || options.pixels === "cpu";
if (options.publish && options.pixels !== "cpu") throw Error("--publish requires --pixels cpu.");
const publish = options.pixels === undefined || options.publish;
const exactRelief = options.pixels === "webgl-atlas-relief";
const physicalAtlas = exactRelief || options.pixels === "webgl-atlas";
// The tier's density and page layout are part of every bake's key below: a bake at one
// density is never taken for another.
const settings = bakeSettings({
  density: options.density === undefined ? undefined : tierDensities[options.density] ?? Number(options.density),
  pageLimit: options["page-limit"] === undefined ? undefined : Number(options["page-limit"]),
  layout: options.layout,
});
const atlasCli = settings.layout === "charts" ? await findMaterialsCli(options["atlas-cli"], ["layout-receiver-atlas"],
  materialsCliCandidates(studio)) : undefined;
const painterCli = cpuPixels && settings.density === 1 && atlasCli
  ? await findMaterialsCli(undefined, [receiverChartCommand], [atlasCli]) : undefined;
const painterLimits = painterCli && await receiverChartLimits(painterCli);
const ultra = options.density === "ultra";
const curvedConcreteDensity = ultra ? 128 : 0;
const placements = JSON.parse(
  await readFile(resolve(directory, "placements.json")),
);
function curvedBalcony(name) {
  return name.includes("/kit-curve-") && name.includes("/verandah-");
}

function verandahConcrete(name) {
  return name.includes("/part/kit-verandah-") || curvedBalcony(name);
}

function sharedSuspendedConcrete(name) {
  return verandahConcrete(name) ||
    /\/part\/kit-\d+\/.+\/part\/(?:balcony\/balcony|projection-support|cantilever-slab-\d+|overbuild-soffit|projected-slab-\d+|storey-band-\d+|stepped-storey-band-\d+-\d+|roof-eave)\//.test(name);
}

// Keep original UVs and textures for catalog stock. Resolve the exact mesh IDs from
// the native prototype so a newly used catalog item follows the same export path.
async function nativeReceivers(name) {
  const json = await readPrototypeJson(resolve(directory, name + ".glb"));
  const sharedWall = name => name?.startsWith("builtin:plaster-") ||
    name === "builtin:render-weathered-medium-postwar" ||
    name?.startsWith("builtin:render-weathered-medium-postwar-tint-");
  const sharedWeathering = json.materials.some(material => sharedWall(material.name));
  const nativeMeshes = json.nodes.filter((node) => node.mesh !== undefined && (
    node.name.endsWith("/lettering") ||
    json.meshes[node.mesh].primitives.every((primitive) => {
      const mat = json.materials[primitive.material];
      if (sharedWall(mat?.name) && !node.name.includes("/spandrel-patch/")) return false;
      if (sharedWeathering && mat?.name === "builtin:display-glass" && node.name.includes("/wall-bay-")) return false;
      if (sharedWeathering && mat?.name === "builtin:concrete" && sharedSuspendedConcrete(node.name)) return false;
      return mat?.name === "builtin:display-glass" ||
        (mat?.name?.startsWith("builtin:") && !!mat.pbrMetallicRoughness?.baseColorTexture);
    })
  )).map((node) => node.name);
  const balconies = json.nodes.filter(node => node.mesh !== undefined && /\/balcony\/balcony\/[^/]+$/.test(node.name))
    .map(node => ({
      id: node.name,
      count: json.meshes[node.mesh].primitives.reduce((n, p) => n + json.accessors[p.indices ?? p.attributes.POSITION].count, 0),
    }));
  const parents = new Map();
  for (const [id, node] of json.nodes.entries()) for (const child of node.children ?? []) parents.set(child, id);
  const visibility = json.nodes.flatMap((node, id) => {
    if (node.mesh === undefined) return [];
    let minimum;
    for (let owner = id; owner !== undefined; owner = parents.get(owner)) {
      const tier = json.nodes[owner].extras?.worldSpecMinGraphics;
      if (tier !== undefined) {
        graphicsAllows(tier, tier);
        if (minimum === undefined || graphicsAllows(minimum, tier)) minimum = tier;
      }
    }
    return minimum === undefined ? [] : [[node.name, minimum]];
  });
  const geometryDetails = bakedReceiverDetails(json, new Set(nativeMeshes), name + ".glb");
  return { nativeMeshes, balconies, ...(visibility.length ? { visibility } : {}), ...(geometryDetails.length ? { geometryDetails } : {}) };
}
function atlasPages(meshesIn, layouts, { nativeMeshes, balconies, visibility, geometryDetails }, pixelSource) {
  const visible = meshesIn;
  const visibleNames = new Set(visible.map((m) => m.name));
  for (const { id, count } of balconies) {
    const boundId = id.replace(/\/concrete$/, "/suspended-concrete");
    const mesh = visible.find(m => m.name === id || m.name === boundId);
    if (!mesh || (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) !== count)
      throw Error("Balcony receiver lost original triangles: " + id);
  }
  for (const name of nativeMeshes)
    if (!visibleNames.has(name)) throw Error("Native mesh missing in bake: " + name);
  for (const [name] of geometryDetails ?? [])
    if (!visibleNames.has(name)) throw Error("Geometry detail receiver missing in bake: " + name);
  const native = new Set(nativeMeshes);
  const meshes = visible.filter((m) => !native.has(m.name));
  const protectVerandahDensity = curvedConcreteDensity > 0 && meshes.some(m => curvedBalcony(m.name));
  const pad = 2;
  const { pixels, edges: edgePixels, reset } = pixelSource;
  function image({ data, width, height }) {
    const canvas = createCanvas(width, height);
    canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height), 0, 0);
    return canvas;
  }
  function edgeImage(item) {
    const { data, width, height } = edgePixels(item);
    const canvas = createCanvas(width, height);
    canvas.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
    return canvas;
  }
  const minimumByMesh = new Map(visibility);
  const detailsByMesh = new Map(geometryDetails);
  const items = meshes
    .map((m) => {
      const mat = m.material,
        tex = mat.map,
        g = m.geometry;
      if (mat.isShaderMaterial)
        throw Error("Unbaked shader on " + m.name);
      let max = 384;
      if (["bench-wood", "aircon-casing", "rusted-pipe"].includes(m.userData.materialSpecId)) max = 768;
      if (m.userData.materialSpecId === "poster-print" || /\/(front|wall|glass|board|tile|dado|plaster|tarp)$/.test(m.name)) max = 1536;
      if (/\/duct(?:-\d+)?\/|\/(?:vent-metal|vent-edge|galvanized)$/.test(m.name)) max = Infinity;
      if (m.name.includes("/wall/") || /\/(wall|wall-round|concrete|suspended-concrete|plinth|trim)$/.test(m.name)) max = Infinity;
      // A world-meter finish already has a bounded receiver atlas. Keep its density
      // when the same plaster is on a tall jamb as when it is on a wall panel.
      if (ultra && m.userData.materialSpecDensity !== undefined) max = Infinity;
      const live = mat.userData.liveDescriptors ?? [];
      const grazing = live.find((op) => op.id === "grazingFalloff")?.arguments;
      const specular = live.find((op) => op.id === "scaleSpecular")?.arguments;
      // Preserve the same density across the curved fascia and its straight
      // returns, even when their narrow charts make long receiver pages.
      const sourceDensity = layouts.get(m.name)?.density ?? 0;
      const minimumScale = protectVerandahDensity && sourceDensity > 0
        && m.userData.materialSpecId === "balcony-concrete" && verandahConcrete(m.name)
        ? curvedConcreteDensity / sourceDensity : 0;
      const scale = tex ? Math.min(1, Math.max(minimumScale, max / Math.max(tex.image.width, tex.image.height))) : 1;
      // A window without a modeled room reuses the tube-light slot for its flat
      // back panel. Only the recessed room has a physical fluorescent fixture.
      const flatWindow = m.name.endsWith("/window/window/tube-light") &&
        !visibleNames.has(m.name.replace(/tube-light$/, "room-lit"));
      const emission = flatWindow ? undefined : buildingEmission(mat, pixels, m.name);
      // An imported unwrapped UV can reach outside its allocated chart. Preserve
      // the original neighborhood for such receivers, including the page edges.
      const uv = g.getAttribute("uv");
      let confined = true;
      for (let i = 0; uv && confined && i < uv.count; i++) {
        const u = uv.getX(i), v = uv.getY(i);
        confined = u >= 0 && u <= 1 && v >= 0 && v <= 1;
      }
      return {
        m,
        minimum: minimumByMesh.get(m.name),
        geometryDetail: detailsByMesh.get(m.name),
        mat,
        g,
        emitter: emission !== undefined,
        emission: emission?.image,
        strength: emission?.strength ?? 0,
        grazing, specular, edge: null, hasEdge: !!(grazing && specular),
        scale, confined, small: max <= 768,
        repack: confined && !mat.transparent && !mat.alphaTest,
        w: tex ? Math.max(4, Math.round(tex.image.width * scale)) : 4,
        h: tex ? Math.max(4, Math.round(tex.image.height * scale)) : 4,
      };
    })
    .sort((a, b) => b.h - a.h);
  if (settings.layout === "charts") return chartAtlas(items);
  // The texels a receiver's own charts cover on its page, for comparison with the chart layout.
  const chartTexels = items.reduce((total, item) => {
    const layout = layouts.get(item.m.name), found = layout && receiverCharts(layout);
    return total + (found ? found.charts.reduce((n, c) => n + c.w * c.h, 0) * item.scale ** 2 : item.w * item.h);
  }, 0);
  const limit = Math.max(2048, ...items.map(({ w, h }) => Math.max(w, h) + 2 * pad));
  // Keep an optional tier on its own pages so its charts can leave the
  // download along with its geometry.
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.minimum)) groups.set(item.minimum, []);
    groups.get(item.minimum).push(item);
  }
  const pages = [...groups.values()].flatMap(group => chartPages(group, limit, pad));
  const exportPage = (idx) => {
    const { items, width, height } = pages[idx];
    const keys = ["map", "normalMap", "roughnessMap"];
    if (items.some((item) => item.emitter)) keys.push("emissiveMap");
    if (items.some((item) => item.grazing && item.specular)) keys.push("edge");
    const opaque = items.every(({ mat }) => !mat.transparent && !mat.alphaTest);
    const maps = keys.map(async (key, k) => {
      const atlas = createCanvas(width, height),
        ctx = atlas.getContext("2d");
      ctx.fillStyle = ["#ffffff", "#8080ff", "#00ff00"][k] ?? "#000000";
      ctx.fillRect(0, 0, width, height);
      for (const item of items) {
        const tex = item.mat[key];
        if (key === "edge" ? !(item.grazing && item.specular) : !tex || (key === "emissiveMap" && !item.emitter)) continue;
        const tile = key === "edge" ? edgeImage(item)
          : image(key === "emissiveMap" ? item.emission : pixels(tex, null, key === "normalMap")),
          { x, y, w, h } = item;
        if (key === "emissiveMap") item.emission = undefined;
        ctx.clearRect(x - pad, y - pad, w + 2 * pad, h + 2 * pad);
        ctx.drawImage(tile, x, y, w, h);
        for (const [sx, dx] of [
          [0, x - pad],
          [tile.width - 1, x + w],
        ])
          ctx.drawImage(tile, sx, 0, 1, tile.height, dx, y, pad, h);
        for (const [sy, dy] of [
          [0, y - pad],
          [tile.height - 1, y + h],
        ])
          ctx.drawImage(tile, 0, sy, tile.width, 1, x, dy, w, pad);
      }
      // Keep one page in flight. Native codecs can encode each finished channel
      // while the GPU and JS thread assemble the next channel of this page.
      if (key === "roughnessMap" || (key === "map" && opaque)) {
        const { data } = ctx.getImageData(0, 0, width, height);
        const image = sharp(data, { raw: { width, height, channels: 4 } })
          .removeAlpha().jpeg({ quality: 90, chromaSubsampling: "4:4:4" });
        return { data: await image.toBuffer(), mime: "image/jpeg" };
      }
      return { data: await atlas.encode("png"), mime: "image/png" };
    });
    reset();
    const parts = items.map(({ m, mat, g, x, y, w, h, strength, edge, minimum, geometryDetail }) => {
      const geom = g.clone().applyMatrix4(m.matrixWorld);
      const pos = geom.getAttribute("position"),
        norm = geom.getAttribute("normal"),
        uv = geom.getAttribute("uv"),
        col = mat.vertexColors ? geom.getAttribute("color") : null;
      const pts = new Float32Array(pos.count * 3),
        normals = new Float32Array(pts.length),
        tex = new Float32Array(pos.count * 2),
        colors = new Uint8Array(pts.length);
      for (let i = 0; i < pos.count; i++) {
        pts.set([pos.getX(i), pos.getY(i), pos.getZ(i)], 3 * i);
        normals.set([norm.getX(i), norm.getY(i), norm.getZ(i)], 3 * i);
        tex.set(
          [
            (x + (uv ? uv.getX(i) : 0.5) * w) / width,
            (y + (uv ? uv.getY(i) : 0.5) * h) / height,
          ],
          2 * i,
        );
        for (let c = 0; c < 3; c++)
          colors[3 * i + c] = Math.round(
            255 *
              Math.min(
                1,
                (col ? col.getComponent(i, c) : 1) *
                  [mat.color.r, mat.color.g, mat.color.b][c],
              ),
          );
      }
      const indexes = geom.index
        ? new Uint32Array(geom.index.array)
        : null;
      geom.dispose();
      return {
        sourceFinish: m.name.split("/").slice(-2).join(" / "),
        concrete: m.userData.materialSpecId === "balcony-concrete" && sharedSuspendedConcrete(m.name),
        minimum, geometryDetail,
        pos: pts,
        shopFitting: /\/part\/(?:stock\/stock|clutter\/clutter)\//.test(m.name)
          || /\/part\/(?:room\/room|bay\/bay)\/(?:paint|metal|timber|shop-timber)$/.test(m.name),
        norm: normals,
        uv: tex,
        color: colors,
        index: indexes,
        strength,
        edge,
        aspect: new Float32Array(pos.count).fill((w / width) / (h / height)),
        alpha: mat.transparent
          ? "BLEND"
          : mat.alphaTest
            ? "MASK"
            : "OPAQUE",
      };
    });
    return { maps, keys, parts };
  };
  const report = () => ({ chartTexels: Math.round(chartTexels), pages: pages.map(({ items, width, height }) => ({ width, height,
    maps: 3 + Number(items.some(item => item.emitter)) + Number(items.some(item => item.grazing && item.specular)), charts: items.length,
    placedTexels: items.reduce((n, { w, h }) => n + (w + 2 * pad) * (h + 2 * pad), 0) })) });
  return { count: pages.length, exportPage, prepare: async () => {}, report };

  /** Pages of single charts at the tier's density: each chart is filtered from its receiver's
   * baked atlas into a rectangle of its own with a gutter at the page's resolution. */
  async function chartAtlas(items) {
    const { density, pageLimit } = settings;
    const kinds = { map: "color", normalMap: "normal", roughnessMap: "data", emissiveMap: "color", edge: "data" };
    const fills = { map: [255, 255, 255, 255], normalMap: [128, 128, 255, 255], roughnessMap: [0, 255, 0, 255] };
    // Charts share a page only with charts that need the same maps and encoding, so one lamp
    // does not give a page of walls an emissive map and one pane does not make it lossless.
    // An optional tier keeps its own pages so its charts can leave the download with its geometry.
    // A page's material is also what the publisher and the viewer decide by: one with metal is
    // building hardware, with distance levels and culling, unless it holds a sign or a lamp. So
    // small parts and anything with metal texels stay apart from the shell's plain surfaces,
    // and the finishes that are kept whole stay apart from both.
    const metallic = item => {
      if (!item.mat.roughnessMap) return false;
      const { data } = pixels(item.mat.roughnessMap);
      for (let i = 2; i < data.length; i += 4) if (data[i] > 14) return true;
      return false;
    };
    const classes = new Map();
    for (const item of items) {
      const tex = item.mat.map, width = tex ? tex.image.width : 4, height = tex ? tex.image.height : 4;
      const layout = layouts.get(item.m.name), scale = item.scale * density;
      const own = tex && item.confined && layout && !item.g.index && layout.width === width && layout.height === height
        && item.g.getAttribute("position").count === layout.triangles * 3 ? receiverCharts(layout) : undefined;
      item.size = [width, height];
      item.owner = own?.owner;
      // Atlas rows count from the upper edge; a readback's first row is the lowest.
      item.charts = own
        ? own.charts.map(c => ({ item, source: { x: c.x, y: height - c.y - c.h, w: c.w, h: c.h, gutter: layout.gutter },
          w: scaledEdge(c.w - 2 * layout.gutter, scale), h: scaledEdge(c.h - 2 * layout.gutter, scale) }))
        : [{ item, source: { x: 0, y: 0, w: width, h: height, gutter: 0 },
          w: Math.max(4, Math.round(width * scale)), h: Math.max(4, Math.round(height * scale)) }];
      const opaque = !item.mat.transparent && !item.mat.alphaTest, finish = item.m.name.split("/").slice(-2).join(" / ");
      // Roof tiles are small charts but part of the building's mass: pages of their own, which the viewer never culls.
      const mass = / \/ roof-tile$/.test(finish);
      const hardware = !mass && (item.small || (!dielectricFinish(finish) && metallic(item))), kept = keptFinish(finish);
      const confined = item.confined || !tex;
      const key = JSON.stringify([item.minimum ?? null, opaque, confined, item.emitter, item.hasEdge, hardware, kept, mass]);
      if (!classes.has(key)) classes.set(key, { opaque, confined, emitter: item.emitter, edge: item.hasEdge, hardware, kept, mass, items: [] });
      classes.get(key).items.push(item);
    }
    reset();
    const groups = [...classes.values()], pages = [];
    // Coarse distance levels can collapse across adjacent charts. Keep a hardware
    // receiver's own charts together to retain its mip colours across those seams.
    const packed = await packReceiverGroups(groups.map(({ items, hardware }) =>
      ({ receivers: items.map(item => item.charts), grouped: hardware })), pageLimit, pad, atlasCli);
    for (const [index, { opaque, confined, emitter, edge, hardware, kept, mass }] of groups.entries()) {
      for (const page of packed[index]) {
        let charts = 0, placedTexels = 0;
        for (const { chart, x, y } of page.items) {
          Object.assign(chart, { page: pages.length, x, y });
          chart.place = chartPlacement(chart.source, chart);
          charts++;
          placedTexels += (chart.w + 2 * pad) * (chart.h + 2 * pad);
        }
        pages.push({ width: page.width, height: page.height, opaque, confined, hardware, kept, mass, charts, placedTexels,
          keys: ["map", "normalMap", "roughnessMap", ...(emitter ? ["emissiveMap"] : []), ...(edge ? ["edge"] : [])], maps: [], parts: [] });
      }
    }
    async function prepare() {
      const painter = painterCli && receiverChartPainter(painterCli, painterLimits, pad);
      let abort = true;
      try {
        await paintPages(painter);
        abort = false;
      } finally {
        await painter?.close(abort);
      }
      bindParts();
    }
    async function paintPages(painter) {
      for (const key of ["map", "normalMap", "roughnessMap", "emissiveMap", "edge"]) {
        // One channel of every page is in memory at a time, so a receiver is read back once per channel.
        const fill = Buffer.from(fills[key] ?? [0, 0, 0, 255]);
        const targets = pages.map(page => page.keys.includes(key) ? Buffer.alloc(page.width * page.height * 4, fill) : null);
        for (const item of items) {
          if (!targets[item.charts[0].page]) continue;
          const tex = item.mat[key];
          if (key === "edge" ? !(item.grazing && item.specular) : !tex || (key === "emissiveMap" && !item.emitter)) continue;
          const tile = key === "edge" ? edgePixels(item)
            : key === "emissiveMap" ? item.emission : pixels(tex, null, key === "normalMap");
          if (key === "emissiveMap") item.emission = undefined;
          const same = tile.width === item.size[0] && tile.height === item.size[1];
          if (!same && tile.width * tile.height !== 1) throw Error("A map of " + item.m.name + " is not laid out as its base color.");
          const unit = { x: 0, y: 0, w: 1, h: 1, gutter: 0 };
          if (painter) await painter.paint(tile, same ? item.charts : item.charts.map(chart => ({ ...chart, source: unit })),
            targets, pages, kinds[key], item.m.name);
          else for (const chart of item.charts)
            filterChart(tile.data, tile.width, same ? chart.source : unit, targets[chart.page],
              pages[chart.page].width, { x: chart.x, y: chart.y, w: chart.w, h: chart.h, pad }, kinds[key]);
        }
        reset();
        await Promise.all(pages.map(async (page, index) => {
          const data = targets[index];
          if (!data) return;
          const image = sharp(data, { raw: { width: page.width, height: page.height, channels: 4 } });
          page.maps[page.keys.indexOf(key)] = key === "roughnessMap" || (key === "map" && page.opaque)
            ? { data: await image.removeAlpha().jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer(), mime: "image/jpeg" }
            : { data: await image.png({ compressionLevel: 3 }).toBuffer(), mime: "image/png" };
          targets[index] = null;
        }));
      }
    }
    function bindParts() {
      for (const item of items) {
        const { m, mat, g, strength, edge, minimum, geometryDetail, owner } = item, [width, height] = item.size;
        const geom = g.clone().applyMatrix4(m.matrixWorld);
        const pos = geom.getAttribute("position"), norm = geom.getAttribute("normal"), uv = geom.getAttribute("uv"),
          col = mat.vertexColors ? geom.getAttribute("color") : null;
        // A mesh without maps shows its vertex colour alone. Its own coordinates address nothing here, so
        // every corner reads the middle of its plain chart, whichever charts lie beside it.
        const plain = !uv || !mat.map;
        // A receiver's charts can lie on several pages: each page draws the triangles whose chart it holds.
        const onPage = new Map();
        if (owner) for (let triangle = 0; triangle < owner.length; triangle++) {
          const page = item.charts[owner[triangle]].page;
          if (!onPage.has(page)) onPage.set(page, []);
          onPage.get(page).push(triangle);
        } else onPage.set(item.charts[0].page, null);
        for (const [index, triangles] of onPage) {
          const page = pages[index], count = triangles ? triangles.length * 3 : pos.count;
          const pts = new Float32Array(count * 3), normals = new Float32Array(count * 3), tex = new Float32Array(count * 2),
            colors = new Uint8Array(count * 3), aspect = new Float32Array(count);
          for (let k = 0; k < count; k++) {
            const i = triangles ? triangles[(k - k % 3) / 3] * 3 + k % 3 : k;
            const { sx, sy, ox, oy } = item.charts[owner ? owner[(i - i % 3) / 3] : 0].place;
            pts.set([pos.getX(i), pos.getY(i), pos.getZ(i)], 3 * k);
            normals.set([norm.getX(i), norm.getY(i), norm.getZ(i)], 3 * k);
            tex[2 * k] = ((plain ? 0.5 : uv.getX(i)) * width * sx + ox) / page.width;
            tex[2 * k + 1] = ((plain ? 0.5 : uv.getY(i)) * height * sy + oy) / page.height;
            aspect[k] = (sx * width / page.width) / (sy * height / page.height);
            for (let c = 0; c < 3; c++)
              colors[3 * k + c] = Math.round(255 * Math.min(1, (col ? col.getComponent(i, c) : 1) * [mat.color.r, mat.color.g, mat.color.b][c]));
          }
          page.parts.push({
            sourceFinish: m.name.split("/").slice(-2).join(" / "), minimum, geometryDetail, pos: pts, norm: normals, uv: tex, color: colors, aspect,
            concrete: m.userData.materialSpecId === "balcony-concrete" && sharedSuspendedConcrete(m.name),
            shopFitting: /\/part\/(?:stock\/stock|clutter\/clutter)\//.test(m.name)
              || /\/part\/(?:room\/room|bay\/bay)\/(?:paint|metal|timber|shop-timber)$/.test(m.name),
            index: !triangles && geom.index ? new Uint32Array(geom.index.array) : null,
            strength, edge, kept: page.kept, mass: page.mass, alpha: mat.transparent ? "BLEND" : mat.alphaTest ? "MASK" : "OPAQUE",
          });
        }
        geom.dispose();
      }
    }
    const report = () => ({ chartTexels: pages.reduce((n, page) => n + page.placedTexels, 0),
      pages: pages.map(({ width, height, keys, charts, placedTexels, opaque, confined, hardware, kept }) =>
        ({ width, height, maps: keys.length, charts, placedTexels, opaque, confined, hardware, kept })) });
    return { count: pages.length, prepare, report, exportPage: index => pages[index] };
  }
}

const names = new Set(placements.map(p => p.prototype).filter(n => n.startsWith("building-")));
if (only && !names.has(only)) throw Error("Unknown building prototype " + only);
async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
}
async function producerIdentity(host) {
  const dependencies = [import.meta.url, "./chart-pages.mjs", "./chart-atlas.mjs", "./material-edges.mjs", "./building-pixels.mjs", "./prototype-json.mjs", "./geometry-detail.mjs", "./package-lock.json",
    "../../adapters/three/src/cityGeometryDetail.ts",
    "../headless/building.mjs", "../../crates/engine/src/materialspec/assets/textures/concrete-plain.png",
    "../../crates/engine/src/materialspec/assets/textures/concrete-fine-sand.png"];
  const hashes = [];
  if (atlasCli) hashes.push(["native-receiver-layout", await fileDigest(resolve(atlasCli))]);
  if (painterCli) dependencies.push("./receiver-chart-pixels.mjs", "../delivery/native-delivery-lane.mjs");
  if (physicalAtlas) dependencies.push("./material-fields.mjs", "../delivery/native-delivery-lane.mjs");
  for (const path of dependencies) hashes.push(await fileDigest(new URL(path, import.meta.url)));
  const library = fileURLToPath(new URL("../../crates/engine/src/materialspec/assets/images/", import.meta.url));
  for (const directory of new Set([library, resolve(dirname(studio), "materials")])) {
    let files;
    try { files = await readdir(directory); }
    catch (error) { if (error.code === "ENOENT" && directory !== library) continue; throw error; }
    for (const file of files.sort()) hashes.push([file, await fileDigest(resolve(directory, file))]);
  }
  return [await bakeIdentity(host), process.version, process.platform, process.arch, sharp.versions, hashes];
}
async function matchesBake(target, key) {
  try {
    const receipt = await readFile(target + ".sha256", "utf8");
    const [input, output] = receipt.split(" ");
    return input === key && output === await fileDigest(target);
  } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}
let producer;
async function decodeImage(bytes) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
for (const name of only ? [only] : names) {
  const receivers = await nativeReceivers(name);
  const { nativeMeshes } = receivers;
  let host, baked, pixels;
  try {
    const source = await readFile(resolve(directory, name + ".aml"), "utf8");
    if (!producer) {
      if (!cpuPixels) host = await openBaker();
      producer = await producerIdentity(host);
    }
    const authoredProducer = exactRelief ? [producer, "glsl-atlas", "native-relief"]
      : physicalAtlas ? [producer, "glsl-atlas"] : producer;
    const key = bakeKey(curvedConcreteDensity ? [authoredProducer, curvedConcreteDensity] : authoredProducer, source, receivers, settings);
    const suffix = publish ? "-pbr.glb" : cpuPixels ? "-cpu-pbr.glb" : exactRelief ? "-atlas-relief-pbr.glb"
      : physicalAtlas ? "-atlas-pbr.glb" : "-webgl-pbr.glb";
    const target = resolve(directory, name + suffix);
    if (await matchesBake(target, key)) {
      console.log(name, "reused verified material bake");
      continue;
    }
    if (!cpuPixels) host ??= await openBaker();
    const fields = physicalAtlas ? (await import("./material-fields.mjs")).preparedProjectFields : undefined;
    const started = performance.now();
    baked = cpuPixels ? await bakeBuildingCpu(source, nativeMeshes, decodeImage)
      : await bakeBuilding(host, source, nativeMeshes, { physicalAtlas, decodeNormals: exactRelief ? decodeImage : undefined,
      openFields: fields });
    const rastered = performance.now();
    pixels = cpuPixels ? nativeBuildingPixels : webGlBuildingPixels(host);
    const { count, exportPage, prepare, report } = await atlasPages(baked.meshes, baked.layouts, receivers, pixels);
    await prepare();
    const doc = new Document(),
      buffer = doc.createBuffer(),
      scene = doc.createScene().setExtras({ nativeMeshes, worldSpecBake: settings });
    const emissiveStrength = doc.createExtension(KHRMaterialsEmissiveStrength);
    const root = doc
      .createNode("Z-up")
      .setRotation([-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
    scene.addChild(root);
    const mesh = doc.createMesh(name);
    root.addChild(doc.createNode(name).setMesh(mesh));
    let tris = 0, emitters = 0;
    for (let i = 0; i < count; i++) {
      const { maps, keys, parts } = exportPage(i);
      const encoded = await Promise.all(maps);
      const textures = encoded.map(({ data, mime }) => doc.createTexture().setImage(data).setMimeType(mime));
      const materials = {};
      function attr(data, type) {
        return doc.createAccessor().setBuffer(buffer).setType(type).setArray(data);
      }
      for (const part of parts) {
        if (part.strength > 0) emitters++;
        // Keep the shop fittings distinct through the packer's material-based join.
        const materialKey = [part.alpha, part.strength, part.edge, part.shopFitting, !!part.kept, !!part.mass, part.concrete, part.geometryDetail?.profile].join("-");
        const mat = (materials[materialKey] ??= doc
          .createMaterial("ItemSpec " + part.alpha)
          // The fraction of the authored texel density these pages hold, for a delivery that scales textures by tier.
          // A page of signs, posters and lamps keeps its geometry and its full textures at every distance.
          .setExtras({ materialSpecNormalFrame: true, worldSpecTexelDensity: settings.density, ...(part.concrete ? { worldSpecConcrete: true } : {}), ...(part.kept || part.mass ? { cityDetailKeep: true } : {}),
            // Roof tiles have metal texels, so their pages read as weathered-steel hardware, which the viewer
            // culls once each piece is a few pixels. They are the roof's colour from across the city, so their
            // pages are kept: never culled, and every tile kept at every level (city-lod.mjs keepsEveryTriangle).
            ...(part.mass ? { worldSpecMass: true } : {}),
            ...(part.shopFitting ? { worldSpecOutline: false } : {}),
            ...(part.geometryDetail ? geometryDetailExtras({}, part.geometryDetail) : {}) })
          .setDoubleSided(true)
          .setAlphaMode(part.alpha)
          .setBaseColorTexture(textures[0])
          .setNormalTexture(textures[1])
          .setMetallicRoughnessTexture(textures[2]));
        const sources = mat.getExtras().sourceFinishes ?? [];
        if (!sources.includes(part.sourceFinish)) mat.setExtras({ ...mat.getExtras(), sourceFinishes: [...sources, part.sourceFinish].sort() });
        if (part.strength > 0 && !mat.getEmissiveTexture()) {
          mat.setEmissiveTexture(textures[keys.indexOf("emissiveMap")]).setEmissiveFactor([1, 1, 1]);
          if (part.strength > 1) mat.setExtension("KHR_materials_emissive_strength",
            emissiveStrength.createEmissiveStrength().setEmissiveStrength(part.strength));
        }
        if (part.edge && !mat.getOcclusionTexture()) {
          // A zero-strength occlusion texture carries two linear data channels.
          // Readers without the MaterialSpec shader see ordinary glTF PBR.
          mat.setOcclusionTexture(textures[keys.indexOf("edge")]).setOcclusionStrength(0);
          mat.setExtras({ ...mat.getExtras(), materialSpecEdge: { from: part.edge[0], to: part.edge[1] } });
        }
        for (const info of [mat.getBaseColorTextureInfo(), mat.getNormalTextureInfo(),
          mat.getMetallicRoughnessTextureInfo(), mat.getEmissiveTextureInfo(), mat.getOcclusionTextureInfo()]) {
          info?.setMinFilter(TextureInfo.MinFilter.LINEAR_MIPMAP_LINEAR);
        }
        const pos = attr(part.pos, "VEC3");
        const prim = doc
          .createPrimitive()
          .setMaterial(mat)
          .setAttribute("POSITION", pos)
          .setAttribute("NORMAL", attr(part.norm, "VEC3"))
          .setAttribute("_MS_ASPECT", doc.createAccessor().setType("SCALAR").setBuffer(buffer).setArray(part.aspect))
          .setAttribute("TEXCOORD_0", attr(part.uv, "VEC2"))
          .setAttribute(
            "COLOR_0",
            attr(part.color, "VEC3").setNormalized(true),
          );
        if (part.minimum !== undefined) prim.setExtras({ worldSpecMinGraphics: part.minimum });
        if (part.index)
          prim.setIndices(attr(part.index, "SCALAR"));
        mesh.addPrimitive(prim);
        tris += (prim.getIndices() ?? pos).getCount() / 3;
      }
    }
    const temporary = target + "." + randomUUID() + ".tmp.glb";
    try {
      await new NodeIO().registerExtensions([KHRMaterialsEmissiveStrength]).write(temporary, doc);
      await writeFile(temporary + ".sha256", key + " " + await fileDigest(temporary));
      await rename(temporary, target);
      await rename(temporary + ".sha256", target + ".sha256");
    } finally {
      await rm(temporary, { force: true });
      await rm(temporary + ".sha256", { force: true });
    }
    console.log(name, tris, "triangles", count, "texture pages", emitters, "emissive charts", nativeMeshes.length, "native mesh groups");
    // What the layout cost, beside the bake: pages, the texels charts occupy on them, and where the time went.
    const pages = report();
    const pageTexels = pages.pages.reduce((n, page) => n + page.width * page.height, 0);
    const summary = { name, ...settings, triangles: tris, pageCount: count, pageTexels,
      mapTexels: pages.pages.reduce((n, page) => n + page.width * page.height * page.maps, 0),
      fill: pages.pages.reduce((n, page) => n + page.placedTexels, 0) / pageTexels, chartFill: pages.chartTexels / pageTexels,
      rasterSeconds: (rastered - started) / 1000, pageSeconds: (performance.now() - rastered) / 1000,
      nativePhases: baked.timings, ...pages };
    await writeFile(target.slice(0, -4) + ".pages.json", JSON.stringify(summary));
    console.log(name, "pages", count, "texels", pageTexels, "fill", summary.fill.toFixed(3), "charts", summary.chartFill.toFixed(3),
      "raster", summary.rasterSeconds.toFixed(0) + " s", "pages", summary.pageSeconds.toFixed(0) + " s");
  } finally {
    pixels?.close();
    baked?.close();
    host?.close();
  }
}
