// Counts what keeps the draws of a delivered scene apart, up close and with every level of
// detail at its farthest (a view from far above), so grouping work starts from the rule that
// costs the most. See docs/plans/draw-plan.md.
//
//   node tools/delivery/draw-splits.mjs scene.glb [--json]
import { pathToFileURL } from "node:url";
import { drawPlanOf, readSceneDocument } from "./draw-plan.mjs";

const INSTANCING = "EXT_mesh_gpu_instancing";
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a, b) {
  const out = new Array(16);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
    out[column * 4 + row] = sum;
  }
  return out;
}

function local(node) {
  if (node.matrix) return node.matrix;
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = node.scale ?? [1, 1, 1], [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
}

/** A material's structure without its name, the images it binds and how each image's channels
 * decode: what two materials must share to run one program, as the planner's class is. */
function materialClass(material) {
  const strip = value => {
    if (Array.isArray(value)) return value.map(strip);
    if (!value || typeof value !== "object") return value;
    const bound = "texture" in value || "index" in value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => key !== "name" && !(bound && ["texture", "index", "offset", "scale"].includes(key)))
      .map(([key, child]) => [key, strip(child)]));
  };
  return JSON.stringify(strip(material ?? {}));
}

/** Every primitive the scene draws. The far view takes each chain's last level and each
 * cover's last stand-in, the widest cover first as the renderer chooses them. */
function draws(document, far, cellMeters) {
  const found = [], seen = new Set(), standIns = new Map(), claimed = new Set();
  const covers = far ? [...document.extras?.worldSpecAssemblyLods?.groups ?? []]
    .sort((a, b) => b.coveredSourceIds.length - a.coveredSourceIds.length) : [];
  for (const cover of covers) {
    if (cover.coveredSourceIds.some(id => claimed.has(id)) || !cover.levels?.length) continue;
    for (const id of cover.coveredSourceIds) claimed.add(id);
    for (const [at, node] of cover.coveredNodes.entries()) standIns.set(node, at ? [] : cover.levels.at(-1).nodes);
  }
  const walk = (index, parent, standIn = false) => {
    if (seen.has(index)) return;
    seen.add(index);
    if (!standIn && standIns.has(index)) {
      for (const node of standIns.get(index)) walk(node, parent, true);
      return;
    }
    let node = document.nodes[index];
    const world = multiply(parent, local(node));
    const levels = node.extensions?.MSFT_lod?.ids;
    if (far && levels?.length) node = document.nodes[levels.at(-1)];
    const at = node === document.nodes[index] ? world : multiply(world, local(node));
    if (node.mesh !== undefined) for (const primitive of document.meshes[node.mesh].primitives) {
      const material = document.materials?.[primitive.material] ?? {};
      const position = document.accessors[primitive.attributes.POSITION];
      const centre = position.min && position.max ? position.min.map((low, axis) => (low + position.max[axis]) / 2) : [0, 0, 0];
      const point = [0, 1, 2].map(row => at[row] * centre[0] + at[4 + row] * centre[1] + at[8 + row] * centre[2] + at[12 + row]);
      const count = primitive.indices !== undefined ? document.accessors[primitive.indices].count : position.count;
      found.push({
        // An instanced draw is one submission whatever else changes.
        fixed: node.extensions?.[INSTANCING] ? `instances ${found.length}` : "",
        pass: material.alphaMode ?? "OPAQUE", sided: Boolean(material.doubleSided),
        layout: Object.keys(primitive.attributes).sort().join(","),
        material: primitive.material ?? -1, class: materialClass(material),
        page: primitive.extras?.superspecLightmapPage ?? primitive.extras?.superspecLightmapPages?.join("+") ?? -1,
        cell: point.map(value => Math.floor(value / cellMeters)).join(","),
        triangles: Math.floor(count / 3), grouped: Boolean(node.extras?.superspecDrawGroup),
      });
    }
    for (const child of node.children ?? []) walk(child, at, standIn);
  };
  for (const root of document.scenes[document.scene ?? 0].nodes) walk(root, identity);
  return found;
}

function view(found) {
  const count = key => new Set(found.map(draw => draw.fixed || key(draw))).size;
  const kind = draw => [draw.pass, draw.sided, draw.layout].join("|");
  return {
    draws: found.length,
    triangles: found.reduce((sum, draw) => sum + draw.triangles, 0),
    smallDraws: found.filter(draw => draw.triangles <= 64).length,
    groupedDraws: found.filter(draw => draw.grouped).length,
    materials: new Set(found.map(draw => draw.material)).size,
    materialClasses: new Set(found.map(draw => draw.class)).size,
    lightmapPages: new Set(found.map(draw => draw.page)).size,
    cells: new Set(found.map(draw => draw.cell)).size,
    // Each count keeps one fewer rule than the line above it.
    relaxed: {
      "material, page and cell": count(draw => [kind(draw), draw.material, draw.page, draw.cell].join("|")),
      "material and page": count(draw => [kind(draw), draw.material, draw.page].join("|")),
      "material": count(draw => [kind(draw), draw.material].join("|")),
      "material class": count(draw => [kind(draw), draw.class].join("|")),
      "pass and vertex layout": count(kind),
    },
  };
}

/** Draw counts of a delivered scene near and far, and what each grouping rule costs. */
export function drawSplits(document) {
  const cellMeters = drawPlanOf(document)?.cellMeters ?? 16;
  return { cellMeters, near: view(draws(document, false, cellMeters)), far: view(draws(document, true, cellMeters)) };
}

export function describeDrawSplits({ cellMeters, near, far }) {
  const lines = [];
  for (const [name, part] of [["near (every chain at its first level)", near], ["far (every chain at its last level)", far]]) {
    lines.push(`${name}: ${part.draws} draws, ${part.triangles} triangles`,
      `  ${part.smallDraws} draws of 64 triangles or fewer, ${part.groupedDraws} already grouped`,
      `  ${part.materials} materials in ${part.materialClasses} classes, ${part.lightmapPages} lightmap pages, ${part.cells} cells of ${cellMeters} m`,
      "  draws if only these kept them apart:");
    for (const [rule, count] of Object.entries(part.relaxed)) lines.push(`    ${rule.padEnd(24)} ${count}`);
  }
  return lines.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [path, ...rest] = process.argv.slice(2);
  if (!path) throw new Error("Usage: node tools/delivery/draw-splits.mjs scene.glb [--json]");
  const splits = drawSplits(readSceneDocument(path));
  console.log(rest.includes("--json") ? JSON.stringify(splits) : describeDrawSplits(splits));
}
