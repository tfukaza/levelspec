/** Bake the washroom MaterialSpec in each original structural member's local frame. */
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";

import { resolve } from "node:path";
import { screenArrisPackedGlsl } from "../../../../../../../adapters/three/src/lighting/materialLook.generated.ts";
import streetMaterials from "../assets/materials/city/street-materials.json" with { type: "json" };
import { openArenaArrisReadback } from "./arena-arris.mjs";
import { prepareArenaCpu } from "./arena-cpu.mjs";
import { arcadePavingTexture, pavingRepeat, pavingTexture } from "./arena-paving.mjs";
import { openBaker, compile, bakeIdentity, studio } from "../../../../../../../tools/headless/host.mjs";
import { findMaterialsCli, materialsCliCandidates } from "../../../../../../../tools/delivery/materials-cli.mjs";
import { layoutRectangles, rectangleAtlasCommand } from "../../../../../../../tools/delivery/rectangle-atlas.mjs";
import { concreteProject } from "../../../../../../../tools/concrete-members.mjs";
import { libraryPath } from "../../../../../../../tools/libraries.mjs";

const surfaces = new Set([
  "m-floor",
  "m-concrete",
  "m-white",
  "m-roof",
  "m-shell",
  "m-orange",
  "m-blue",
  "m-teal",
]);
const wallSurfaces = new Set(["builtin:concrete"]);
const { texelDensities } = streetMaterials;
const PAD = 8;
// Authored metres stay in the shader domain. These limits change sampling density only.
const ARENA_PAGE = 2048;
const WALL_PAGE = 4096;
const ARCADE_PAVING = -2;
const PAVING = -1;
const arcadeSoffitEntry = "@kowloon/concrete/arcade-soffit.material.ts";
const arcadeSoffitSource = new URL("../assets/materials/concrete/arcade-soffit.material.ts", import.meta.url);
const clean = (v) => v.map((x) => Math.round(x * 100000) / 100000);
const minus = (a, b) => a.map((x, i) => x - b[i]);
const add = (a, b) => a.map((x, i) => x + b[i]);
const times = (v, s) => v.map((x) => x * s);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => times(a, 1 / Math.hypot(...a));
const hash = (value) => createHash("sha256").update(value).digest("hex");

// Position is Z-up and the bottom of a placed arcade wall is on the upper walkway.
export function arcadeWallPlacement({ position: [x, y, z] }) {
  return Math.abs(x) <= 7.02 && Math.abs(y) <= 9.02 && Math.abs(z - 3.5) < 0.02;
}

function arcadeFinish(member, facing, proceduralWall) {
  if (proceduralWall) return "arcade-wall";
  const { min: lo, max: hi } = member;
  const inLightwell = lo[0] >= -7.31 && hi[0] <= 7.31 && lo[1] >= -9.31 && hi[1] <= 9.31;
  if (!inLightwell) return;
  if (facing < -0.9 && Math.abs(lo[2] - 6.8) < 0.02) return "arcade-soffit";
  if (facing > 0.9 && Math.abs(hi[2] - 3.5) < 0.02) return "arcade-paving";
  // The thin vertical fascia catches more direct light than the soffit.
  if (Math.abs(facing) < 0.2 && Math.abs(lo[2] - 6.8) < 0.02)
    return hi[2] - lo[2] <= 0.45 ? "arcade-fascia" : "arcade-wall";
  if (lo[2] >= 3.49 && hi[2] <= 6.81) return "arcade-wall";
}

function collect(doc, accepted, concreteOnly) {
  const members = new Map();
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const id = node.getExtras().objectId ?? node.getName();
    let member = members.get(id);
    if (!member)
      members.set(
        id,
        (member = {
          id,
          min: [Infinity, Infinity, Infinity],
          max: [-Infinity, -Infinity, -Infinity],
          parts: [],
        }),
      );
    for (const p of mesh.listPrimitives()) {
      if (concreteOnly && !accepted.has(p.getMaterial()?.getName())) continue;
      const pos = p.getAttribute("POSITION");
      const lo = pos.getMin([]),
        hi = pos.getMax([]);
      member.min = member.min.map((x, i) => Math.min(x, lo[i]));
      member.max = member.max.map((x, i) => Math.max(x, hi[i]));
      member.parts.push({ mesh, p });
    }
  }
  return [...members.values()].filter((m) =>
    m.parts.some(({ p }) => accepted.has(p.getMaterial()?.getName())),
  );
}

async function soffitHangers(placements, readPrototype) {
  const mounts = new Map();
  const contacts = [];
  if (!readPrototype) return contacts;
  for (const { prototype, position, heading = 0, scale = 1 } of placements) {
    if (!prototype.startsWith("duct-run-")) continue;
    if (!mounts.has(prototype)) {
      const doc = await readPrototype(prototype);
      const plates = [];
      for (const node of doc.getRoot().listNodes()) {
        if (!node.getName().endsWith("/bracket")) continue;
        for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
          const positions = primitive.getAttribute("POSITION");
          // Each native bracket has a 48-vertex annulus and two 24-vertex
          // prisms. The second prism is the actual mounting plate.
          if (!positions || positions.getCount() % 96 !== 0) continue;
          const matrix = node.getWorldMatrix();
          for (let plate = 72; plate < positions.getCount(); plate += 96) {
            const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
            for (let i = plate; i < plate + 24; i++) {
              const [x, y, z] = positions.getElement(i, []);
              for (let k = 0; k < 3; k++) {
                const coordinate = x * matrix[k] + y * matrix[k + 4] + z * matrix[k + 8] + matrix[k + 12];
                lo[k] = Math.min(lo[k], coordinate);
                hi[k] = Math.max(hi[k], coordinate);
              }
            }
            // Node world space is glTF Y-up. Convert the top face back to
            // the Z-up placement frame before finding its ceiling receiver.
            if (hi[1] - lo[1] < 0.02)
              plates.push([(lo[0] + hi[0]) * 0.5, -(lo[2] + hi[2]) * 0.5, hi[1]]);
          }
        }
      }
      mounts.set(prototype, plates);
    }
    const turn = heading * Math.PI / 180;
    const cos = Math.cos(turn), sin = Math.sin(turn);
    for (const [x, y, z] of mounts.get(prototype)) {
      const point = clean(add(position, times([x * cos - y * sin, x * sin + y * cos, z], scale)));
      if (Math.abs(point[2] - 6.8) < 0.02) contacts.push(point);
    }
  }
  return contacts;
}

async function plan(members, accepted, proceduralWall, ultra, arcade, hangers) {
  const pageLimit = proceduralWall || ultra ? WALL_PAGE : ARENA_PAGE;
  const charts = new Map(),
    assigned = [];
  for (const member of members) {
    const faces = [],
      edges = new Map();
    const size = clean(minus(member.max, member.min));
    for (const { mesh, p } of member.parts) {
      const pos = p.getAttribute("POSITION"),
        indices = p.getIndices();
      const groups = new Map(),
        base = p.getMaterial()?.getName();
      for (let k = 0; k < (indices?.getCount() ?? pos.getCount()); k += 3) {
        const ix = [0, 1, 2].map((j) => (indices ? indices.getScalar(k + j) : k + j));
        const points = ix.map((i) => clean(minus(pos.getElement(i, []), member.min)));
        const n0 = cross(minus(points[1], points[0]), minus(points[2], points[0]));
        if (Math.hypot(...n0) < 1e-9) continue;
        const n = clean(unit(n0)),
          key = [...n, Math.round(dot(n, points[0]) * 10000)].join(",");
        let face = groups.get(key);
        if (!face) {
          face = { n, base, mesh, p, triangles: [] };
          groups.set(key, face);
          if (accepted.has(base)) faces.push(face);
        }
        face.triangles.push({ ix, points });
        for (let i = 0; i < 3; i++) {
          let a = points[i],
            b = points[(i + 1) % 3];
          if (a.join(",") > b.join(",")) [a, b] = [b, a];
          const edgeKey = a.join(",") + ";" + b.join(",");
          let edge = edges.get(edgeKey);
          if (!edge) edges.set(edgeKey, (edge = { a, b, sides: new Map() }));
          edge.sides.set(key, { n, other: points[(i + 2) % 3] });
        }
      }
    }
    const features = [];
    for (const { a, b, sides } of edges.values()) {
      const [first, second] = sides.values();
      if (!second) continue; // Coplanar triangulation and open seams do not form rounded corners.
      const angle = (Math.acos(Math.max(-1, Math.min(1, dot(first.n, second.n)))) * 180) / Math.PI;
      if (angle < 1 || angle > 179) continue;
      const middle = clean(unit(add(first.n, second.n)));
      const concave = dot(minus(second.other, a), first.n) > 0.0001;
      features.push([...a, Number(concave), ...b, angle, ...middle, 1]);
    }
    features.sort((a, b) => a.join(",").localeCompare(b.join(",")));
    const soffitFeatures = hangers
      .filter(point => point.every((v, i) => v >= member.min[i] - 0.02 && v <= member.max[i] + 0.02))
      .map(point => {
        const local = clean(minus(point, member.min));
        // "hanger" is the sole named feature selected by the soffit recipe.
        return [...local, 5, ...local, 0, 0, 0, 0, 0];
      });
    // A seed is appearance, not a texture unique to every placement. Repeated members share variants.
    const variant = parseInt(hash(JSON.stringify(clean(member.min))).slice(0, 2), 16) % 3;
    // MapKit's visible treads stand on its base plane and abut their neighbours along
    // the run. Their top heights differ by one riser; armoured walls and piers do not.
    const tread =
      member.min[2] < -3.9 &&
      members.some((other) => {
        const rise = Math.abs(other.max[2] - member.max[2]);
        if (rise < 0.04 || rise > 0.45 || Math.abs(other.min[2] - member.min[2]) > 0.001) return false;
        return [0, 1].some((axis) => {
          const along = 1 - axis;
          return (
            Math.abs(other.min[along] - member.min[along]) < 0.001 &&
            Math.abs(other.max[along] - member.max[along]) < 0.001 &&
            (Math.abs(other.min[axis] - member.max[axis]) < 0.001 ||
              Math.abs(other.max[axis] - member.min[axis]) < 0.001)
          );
        });
      });
    for (const f of faces) {
      const deck = size[2] <= 0.45 && Math.min(size[0], size[1]) >= 0.6;
      const interior = arcade && arcadeFinish(member, f.n[2], proceduralWall);
      if (
        !proceduralWall && f.n[2] > 0.9 &&
        (f.base === "m-floor" || f.base === "m-roof" || member.id.endsWith("-pavement") || deck || tread)
      ) {
        assigned.push({ face: f, chart: { page: interior === "arcade-paving" ? ARCADE_PAVING : PAVING } });
        continue;
      }
      const u = unit(cross(Math.abs(f.n[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1], f.n)),
        v = unit(cross(f.n, u));
      const points = f.triangles.flatMap((t) => t.points),
        plane = dot(f.n, points[0]);
      const us = points.map((q) => dot(q, u)),
        vs = points.map((q) => dot(q, v));
      const u0 = Math.min(...us),
        v0 = Math.min(...vs),
        width = Math.max(...us) - u0,
        height = Math.max(...vs) - v0;
      if (!(width > 0 && height > 0)) continue;
      const largeGround = Math.abs(f.n[2]) > 0.8 && width * height > 28;
      const buried = dot(f.n, [0, 0, 1]) < -0.8 && member.min[2] < 0.2;
      const wallDensity = proceduralWall ? (ultra ? 640 : 560) : (ultra ? texelDensities["arena-concrete"] : 224);
      // Exposed arcade ceilings sit directly above the player.
      const wideFaceDensity = interior === "arcade-soffit" ? texelDensities[interior] : 96;
      const density = buried ? 32 : largeGround && !proceduralWall ? wideFaceDensity : wallDensity;
      const scale = Math.min(density, (pageLimit - 2 * PAD) / Math.max(width, height));
      const w = Math.max(2, Math.ceil(width * scale)) + 2 * PAD,
        h = Math.max(2, Math.ceil(height * scale)) + 2 * PAD;
      const origin = clean(add(add(times(u, u0), times(v, v0)), times(f.n, plane)));
      const narrow = Math.min(size[0], size[1]), span = Math.max(size[0], size[1]);
      const streetLevel = member.min[2] >= -2.1 && member.min[2] < 1 && member.max[2] >= 1.5;
      const upright = Math.abs(f.n[2]) < 0.2 && size[2] >= 1.6;
      // Some retaining walls rise past the pedestrian level from foundations below it.
      const retaining = ultra && !proceduralWall && upright && member.min[2] < -2.1
        && member.max[2] > 3.5 && narrow <= 4 && span <= 8;
      const recipe = interior && interior !== "arcade-paving" ? interior
        : retaining ? "retaining-wall"
        : f.base === "m-floor" && f.n[2] > 0.8 ? "slab"
        : proceduralWall || member.min[2] > 0.25 ? "elevated" : "wall";
      const domain = {
        width: w,
        height: h,
        gutter: PAD,
        origin,
        u: clean(times(u, width)),
        v: clean(times(v, height)),
        uvOrigin: [0, 0],
        uvU: [1, 0],
        uvV: [0, 1],
        normal: f.n,
        mapping: "world",
        extent: [width, height],
        objectOrigin: [0, 0, 0],
        boundsMin: [0, 0, 0],
        boundsMax: size,
        gravity: [0, 0, -1],
        features: (recipe === "arcade-soffit" ? [...features, ...soffitFeatures] : features).flat(),
      };
      const group = recipe + "-" + variant,
        key = hash(JSON.stringify([group, domain]));
      let chart = charts.get(key);
      if (!chart) charts.set(key, (chart = { key, group, domain, w, h }));
      // Street-level piers and thin wall panels are seen from arm's length. Resolve their
      // top streaks, chipped arrises and damp foot independently of the shared fine aggregate.
      if (!proceduralWall && streetLevel && upright && (span <= 1.6 || (span <= 8 && narrow <= 0.75))) chart.closeConcrete = true;
      if (recipe === "arcade-fascia" || recipe === "retaining-wall") chart.detailDensity = texelDensities[recipe];
      assigned.push({ face: f, chart, u, v, u0, v0, width, height });
    }
  }
  // Bound GPU residency independent of map size. Short pillars and rails keep more texels per
  // metre than large decks and buried undersides. Normal/property atlases use lower densities.
  const tiles = [...charts.values()];
  const priorityTiles = tiles.filter(c => c.detailDensity);
  const priorityBudget = priorityTiles.length ? 6_000_000 : 0;
  const totalPixels = tiles.reduce((sum, c) => sum + c.w * c.h, 0);
  const totalBudget = (ultra ? 145_000_000 : 116_000_000) - priorityBudget;
  const scale = Math.min(1, Math.sqrt(totalBudget / totalPixels));
  for (const c of tiles) {
    c.w = c.domain.width = 2 * PAD + Math.max(2, Math.round((c.w - 2 * PAD) * scale));
    c.h = c.domain.height = 2 * PAD + Math.max(2, Math.round((c.h - 2 * PAD) * scale));
  }
  const close = tiles.filter(c => c.closeConcrete);
  const closePixels = close.reduce((sum, c) => sum + (c.w - 2 * PAD) * (c.h - 2 * PAD), 0);
  // Nearby receivers have a separate budget for the shallow concrete relief.
  const closeBudget = ultra ? 27_000_000 : 20_000_000;
  const gain = Math.min(2.25, Math.sqrt(1 + closeBudget / Math.max(1, closePixels)));
  for (const c of close) {
    const maxGain = (pageLimit - 2 * PAD) / Math.max(c.w - 2 * PAD, c.h - 2 * PAD);
    const fit = Math.min(gain, maxGain);
    c.w = c.domain.width = 2 * PAD + Math.round((c.w - 2 * PAD) * fit);
    c.h = c.domain.height = 2 * PAD + Math.round((c.h - 2 * PAD) * fit);
  }
  // Reserve a bounded share of the Ultra atlas budget for concrete faces the player
  // sees close up. Both axes use the same metric density.
  const priority = priorityTiles.map(c => {
    const [width, height] = c.domain.extent;
    const density = Math.min(c.detailDensity, (pageLimit - 2 * PAD) / Math.max(width, height));
    const w = Math.max(0, Math.floor(width * density) + 2 * PAD - c.w);
    const h = Math.max(0, Math.floor(height * density) + 2 * PAD - c.h);
    return { c, w, h };
  });
  let remainingBudget = priorityBudget;
  // The fascias are a small fraction of the area and fill the frame from
  // below. Fund their charts before distributing the rest to taller walls.
  for (const recipe of ["arcade-fascia", "retaining-wall"]) {
    const group = priority.filter(({ c }) => c.group.startsWith(recipe + "-"));
    const requested = group.reduce((sum, { c, w, h }) => sum + (c.w + w) * (c.h + h) - c.w * c.h, 0);
    const share = Math.min(1, remainingBudget / Math.max(1, requested));
    for (const { c, w, h } of group) {
      const width = c.w + Math.floor(w * share), height = c.h + Math.floor(h * share);
      remainingBudget -= width * height - c.w * c.h;
      c.w = c.domain.width = width;
      c.h = c.domain.height = height;
    }
  }
  const ordered = tiles.sort(
    (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h || a.key.localeCompare(b.key),
  );
  const sheets = await layoutArenaSheets(ordered, pageLimit, proceduralWall);
  return { assigned, sheets };
}

const DETAILED_PAGE = 1, SCREEN_ARRIS_PAGE = 2;
let rectangleAtlasCli;

async function layoutArenaSheets(ordered, limit, proceduralWall) {
  if (!ordered.length) return [];
  const cells = ordered.map(({ w, h, group, closeConcrete }) => ({
    width: w, height: h,
    class: (proceduralWall || closeConcrete || group.startsWith("retaining-wall") ? DETAILED_PAGE : 0)
      | (group.startsWith("arcade-") ? SCREEN_ARRIS_PAGE : 0),
  }));
  rectangleAtlasCli ??= findMaterialsCli(undefined, [rectangleAtlasCommand], materialsCliCandidates(studio));
  // The coarsest channel grid controls the crop shared by the three role images.
  const pages = await layoutRectangles(cells, limit, 4, await rectangleAtlasCli);
  return pages.map(({ width: w, height: h, items }, page) => {
    const pageClass = cells[items[0].cell].class;
    const charts = items.map(({ cell, x, y }) => Object.assign(ordered[cell], { x, y, page }));
    return { w, h, charts, detailed: !!(pageClass & DETAILED_PAGE), screenArris: !!(pageClass & SCREEN_ARRIS_PAGE) };
  });
}

function rebind(doc, assigned, materials, paving, arcadePaving) {
  const pavedMaterials = new Map(), arcadePavedMaterials = new Map(), arcadeConcrete = new Map();
  const buffer = doc.getRoot().listBuffers()[0],
    byPrimitive = new Map();
  for (const assignment of assigned) {
    const { face, chart } = assignment;
    let pages = byPrimitive.get(face.p);
    if (!pages) byPrimitive.set(face.p, (pages = { mesh: face.mesh, groups: new Map() }));
    const natural = chart.group?.startsWith("arcade-");
    const key = natural ? `${chart.page}/arcade` : chart.page;
    let list = pages.groups.get(key);
    if (!list) pages.groups.set(key, (list = []));
    list.push(assignment);
  }
  for (const [p, { mesh, groups }] of byPrimitive) {
    const base = p.getMaterial();
    const tint = { "m-orange": [0.84, 0.48, 0.32], "m-blue": [0.42, 0.6, 0.7], "m-teal": [0.55, 0.69, 0.6] }[
      base.getName()
    ] ?? [1, 1, 1];
    for (const assignments of groups.values()) {
      const { page, group } = assignments[0].chart;
      let material, pageW, pageH;
      if (page < 0) {
        const arcade = page === ARCADE_PAVING;
        const bySource = arcade ? arcadePavedMaterials : pavedMaterials;
        if (!bySource.has(base)) {
          const mat = base
            .clone()
            .setName(base.getName() + (arcade ? "-arcade-paving" : "-paving"))
            .setExtras({ ...base.getExtras(), worldSpecAggregate: true })
            .setBaseColorTexture(arcade ? arcadePaving.color : paving);
          if (["m-white", "m-floor", "m-roof", "m-concrete", "m-shell"].includes(base.getName()))
            mat.setBaseColorFactor([0.88, 0.87, 0.84, 1]);
          if (base.getName() === "m-teal") mat.setBaseColorFactor([0.46, 0.53, 0.47, 1]);
          if (arcade) {
            mat.setNormalTexture(arcadePaving.normal)
              .setMetallicRoughnessTexture(arcadePaving.properties)
              .setMetallicFactor(0).setRoughnessFactor(1);
          }
          bySource.set(base, mat);
        }
        material = bySource.get(base);
      } else {
        ({ material, width: pageW, height: pageH } = materials[page]);
        // Keep the physical micro-bevel and evaluate the varying polish band in the renderer.
        if (group.startsWith("arcade-")) {
          if (!arcadeConcrete.has(material)) arcadeConcrete.set(material, material.clone()
            .setName(material.getName() + " arcade")
            .setMetallicFactor(0)
            .setExtras({ ...material.getExtras(), worldSpecConcreteEdge: false, worldSpecScreenArris: 1 }));
          material = arcadeConcrete.get(material);
        }
      }
      const pos = [],
        norm = [],
        uv = [],
        col = [],
        originalColor = p.getAttribute("COLOR_0");
      for (const { face: f, chart: c, u, v, u0, v0, width, height } of assignments)
        for (const tri of f.triangles) {
          for (let j = 0; j < 3; j++) {
            const index = tri.ix[j],
              q = tri.points[j];
            pos.push(...p.getAttribute("POSITION").getElement(index, []));
            norm.push(...p.getAttribute("NORMAL").getElement(index, []));
            const vertex = originalColor?.getElement(index, []) ?? [1, 1, 1];
            if (page < 0) {
              const xy = p.getAttribute("POSITION").getElement(index, []);
              uv.push(xy[0] / pavingRepeat, xy[1] / pavingRepeat);
              col.push(...vertex.slice(0, 3));
            } else {
              const s = (dot(q, u) - u0) / width,
                t = (dot(q, v) - v0) / height;
              uv.push((c.x + PAD + s * (c.w - 2 * PAD)) / pageW, (c.y + PAD + t * (c.h - 2 * PAD)) / pageH);
              col.push(...tint.map((m, i) => m * vertex[i]));
            }
          }
        }
      const create = (arr, type) =>
        doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(arr));
      mesh.addPrimitive(
        doc
          .createPrimitive()
          .setMaterial(material)
          .setAttribute("POSITION", create(pos, "VEC3"))
          .setAttribute("NORMAL", create(norm, "VEC3"))
          .setAttribute("COLOR_0", create(col, "VEC3"))
          .setAttribute("TEXCOORD_0", create(uv, "VEC2")),
      );
    }
    mesh.removePrimitive(p);
    p.dispose();
  }
}

// Bind the canonical recipe, images, defaults and channel layout through Material Studio.
// The tiny receivers compile the finish roles and seed choices.
// Actual evaluation below supplies each real face and its member's complete set of creases.
async function arenaProject(ultra, surfaceGroups) {
  const { Mesh, writeGlb } = await import("../../../../../../../tests/studio/test-scene/geometry.mjs");
  const ids = [],
    examples = [];
  const groups = ["wall", "elevated", "slab", ...surfaceGroups];
  for (let i = 0; i < groups.length * 3; i++) {
    const mesh = new Mesh("finish-" + i, [1, 1, 1]);
    mesh.quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, -1, 0]);
    examples.push(mesh);
    ids.push(`concrete/node/${i}/mesh/${i}/primitive/0`);
  }
  const project = concreteProject(writeGlb(examples), [ids[0]], {
    elevated: [ids[3]],
    resolution: 64,
    texelDensity: 32,
  });
  const [wall, elevated] = project.materials;
  if (surfaceGroups.includes("arcade-soffit"))
    project.modules[arcadeSoffitEntry] = await readFile(arcadeSoffitSource, "utf8");
  project.materials = ids.map((id, i) => {
    const group = groups[Math.floor(i / 3)];
    const slot = { id: group + "-" + (i % 3), seed: [7, 29, 71][i % 3], meshes: [id] };
    if (group === "arcade-soffit") {
      return { ...slot, entry: arcadeSoffitEntry, parameters: { exportScreenArris: true } };
    }
    const source = ["elevated", "arcade-wall", "arcade-fascia"].includes(group) ? elevated : wall;
    return {
      ...source,
      ...slot,
      // Break up the aggregate transition with source pigment. Keep the dry
      // concrete matte away from mechanically burnished arrises.
      parameters: {
        ...source.parameters, aggregateFinish: 1, flatten: 0.67,
        darknessA: 0.08, darknessB: 0.09, hueAmount: 0.05, mottlingBreakup: 1, jaggedness: 1.02,
        illustration: 0.40, edgeContrast: 0.96,
        ...(ultra
          ? { edgeWidth: 0.031, edgeSpecular: 0.83, intactRoughness: 0.77, pastePolish: 0.08 }
          : { edgeWidth: 0.027, bakedPolishWidth: 0.4, edgeSpecular: 0.74, intactRoughness: 0.79 }),
        ...(group === "slab" ? { ground: true } : {}),
        ...(group === "arcade-wall" ? {
          brushStrokes: 0, illustration: 0.12, chipAmount: 0.25, chipRelief: 0.0026,
          edgeWidth: 0.025, edgeChipping: 0.66, edgeContrast: 0.88, edgeSpecular: 0.54, brokenArrises: true,
          exportScreenArris: true,
        } : {}),
        ...(group === "arcade-fascia" ? {
          brushStrokes: 0, illustration: 0.12, chipAmount: 0.15, chipRelief: 0.0013,
          formworkRelief: 0.16, edgeRelief: 0.28, edgeWidth: 0.025, edgeChipping: 0.42,
          edgeContrast: 0.52, edgeSpecular: 0.26, brokenArrises: true, exportScreenArris: true,
          intactRoughness: 0.84, pastePolish: 0.03,
        } : {}),
        ...(group === "retaining-wall" ? {
          formworkRelief: 0.27, edgeRelief: 0.43, edgeSpecular: 0.47,
          chipAmount: 0.18, chipRelief: 0.0011,
        } : {}),
      },
    };
  });
  return project;
}

async function bindMaterials(host, ultra, surfaceGroups) {
  const project = await arenaProject(ultra, surfaceGroups);
  const { metadata } = await compile("shade", { ...project, includeScenePacket: false });
  const recipes = new Map();
  for (const slot of project.materials) {
    const material = metadata.materials[slot.id];
    recipes.set(slot.id, { material, uniforms: await host.uniforms(material, slot.parameters, project.assets) });
  }
  return recipes;
}

async function bakeSheet(host, recipes, sheet, ultra, read = bake => host.baker.readBack(bake, { height: false })) {
  // WebGL readBack starts at the bottom. Ultra binds its top row first.
  async function* charts() {
    for (const chart of sheet.charts) {
      const recipe = recipes.get(chart.group);
      const baked = await host.baker.bake(recipe.material, recipe.uniforms, chart.domain);
      if (!baked) throw Error("Interrupted arena chart " + chart.key);
      yield [chart, read(baked)];
    }
  }
  return assembleSheet(sheet, ultra, charts());
}

async function assembleSheet(sheet, reverseRows, shadedCharts) {
  const roles = ["baseColor", "normal", "properties"];
  const defaults = [[164,162,154,255], [128,128,255,255], [255,205,0,255]];
  const pages = defaults.map(rgba => Buffer.alloc(sheet.w * sheet.h * 4, Buffer.from(rgba)));
  for await (const [chart, pixels] of shadedCharts) {
    for (const [i, role] of roles.entries()) {
      const src = pixels[role], stride = chart.w * 4;
      if (src.length !== stride * chart.h) throw Error("Invalid " + role + " map for Arena chart " + chart.key);
      for (let row = 0; row < chart.h; row++) {
        const input = (reverseRows ? chart.h - 1 - row : row) * stride;
        pages[i].set(src.subarray(input, input + stride), ((chart.y + row) * sheet.w + chart.x) * 4);
      }
    }
  }
  return pages;
}

export async function finishArena(doc, directory, {
  sharp, proceduralWall = false, ultra = false, arcade = false, placements = [], readPrototype, cpu = false,
}) {
  if (cpu && proceduralWall) throw Error("The native planar candidate requires the authored Arena.");
  const accepted = proceduralWall ? wallSurfaces : surfaces;
  const hangers = ultra && arcade && !proceduralWall ? await soffitHangers(placements, readPrototype) : [];
  const { assigned, sheets } = await plan(collect(doc, accepted, proceduralWall), accepted, proceduralWall, ultra, ultra && arcade, hangers),
    materials = [];
  const surfaceGroups = ["arcade-wall", "arcade-soffit", "arcade-fascia", "retaining-wall"].filter(group =>
    sheets.some(sheet => sheet.charts.some(chart => chart.group.startsWith(group + "-"))));
  if (proceduralWall && !assigned.length) throw Error("Procedural wall has no concrete receiver");
  const cache = resolve(directory, "arena-surface-cache");
  await mkdir(cache, { recursive: true });
  const dependencies = [
    new URL("./arena-finish.mjs", import.meta.url),
    new URL("./arena-paving.mjs", import.meta.url),
    new URL("../../../../../../../tools/concrete-members.mjs", import.meta.url),
    libraryPath("@standard/concrete/weathered.material.ts"),
    ...["textures/concrete-plain.png", "textures/concrete-fine-sand.png", "modules/noise.material.ts"].map(
      (n) => new URL("../../../../materialspec/assets/" + n, import.meta.url),
    ),
    new URL(
      "../assets/materials/city/street-materials.json",
      import.meta.url,
    ),
    cpu ? new URL("./arena-cpu.mjs", import.meta.url)
      : new URL("../../../../../../../browser/renderer/bake.ts", import.meta.url),
  ];
  if (surfaceGroups.includes("arcade-soffit")) dependencies.push(arcadeSoffitSource);
  const arrisCharts = sheets.filter(sheet => sheet.screenArris).flatMap(sheet => sheet.charts);
  const arrisKey = arrisCharts.length && !cpu ? hash(JSON.stringify([screenArrisPackedGlsl,
    hash(await readFile(new URL("./arena-arris.mjs", import.meta.url)))])) : undefined;
  const native = cpu ? await prepareArenaCpu(await arenaProject(ultra, surfaceGroups)) : undefined;
  const host = native ? undefined : await openBaker();
  let arris;
  try {
    const recipes = host ? await bindMaterials(host, ultra, surfaceGroups) : undefined;
    const inputs = native ? ["cpu-planar-arena-v1", native.identity] : [await bakeIdentity(host), [...host.inputs].sort()];
    const version = hash(JSON.stringify([ultra, ...inputs, ...await Promise.all(dependencies.map(async p => hash(await readFile(p))))]));
    console.log(
      "Arena concrete:",
      assigned.length,
      "faces,",
      sheets.reduce((sum, s) => sum + s.charts.length, 0),
      "distinct charts,",
      sheets.length,
      "sheets",
      ...(native ? ["(native planar candidate)"] : []),
    );
    for (const [i, sheet] of sheets.entries()) {
      const key = hash(
        JSON.stringify([version, sheet.w, sheet.h, sheet.charts.map((c) => [c.key, c.x, c.y, c.w, c.h]),
          ...(sheet.screenArris ? [arrisKey] : [])]),
      );
      const formats = ["jpeg", "jpeg", sheet.screenArris ? "png" : "jpeg"];
      const files = ["albedo", "normal", "properties"].map((role, channel) =>
        resolve(cache, key + "-" + role + "." + formats[channel]),
      );
      let images;
      try {
        images = await Promise.all(files.map((f) => readFile(f)));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        let pages;
        if (native) {
          // Native PlanarChart starts at the top. Keep published row order in each tier.
          pages = await assembleSheet(sheet, !ultra, native.bake(sheet.charts, !!sheet.screenArris));
        } else {
          if (sheet.screenArris && !arris) arris = openArenaArrisReadback(host.renderer,
            Math.max(...arrisCharts.map(chart => chart.w)), Math.max(...arrisCharts.map(chart => chart.h)), PAD);
          pages = await bakeSheet(host, recipes, sheet, ultra, sheet.screenArris ? arris.read : undefined);
        }
        // Preserve the normal and roughness transitions on the visible Ultra arcade edges.
        const divisors = [1, sheet.detailed || sheet.screenArris ? 1 : 2,
          sheet.screenArris ? 1 : ultra ? (sheet.detailed ? 1 : 2) : (sheet.detailed ? 2 : 4)];
        images = await Promise.all(
          pages.map((rgba, j) => {
            let image = sharp(rgba, { raw: { width: sheet.w, height: sheet.h, channels: 4 } }).removeAlpha();
            if (divisors[j] > 1)
              image = image.resize(
                Math.max(1, Math.round(sheet.w / divisors[j])),
                Math.max(1, Math.round(sheet.h / divisors[j])),
                { fit: "fill" },
              );
            return (formats[j] === "png"
              ? image.png({ compressionLevel: 9, adaptiveFiltering: true })
              : image.jpeg({ quality: 93, chromaSubsampling: "4:4:4" })).toBuffer();
          }),
        );
        for (let j = 0; j < 3; j++) {
          const temporary = files[j] + "." + process.pid + ".tmp";
          await writeFile(temporary, images[j]);
          await rename(temporary, files[j]);
        }
      }
      const [color, normal, properties] = images.map((data, j) =>
        doc
          .createTexture(`Washroom concrete ${i} ${["color", "normal", "properties"][j]}`)
          .setMimeType("image/" + formats[j])
          .setImage(data),
      );
      const material = doc
        .createMaterial((proceduralWall ? "Procedural wall concrete " : "Arena concrete ") + i)
        .setBaseColorTexture(color)
        .setNormalTexture(normal)
        .setMetallicRoughnessTexture(properties)
        .setMetallicFactor(1)
        .setRoughnessFactor(1);
      material.setExtras({
        worldSpecConcrete: true,
        worldSpecConcreteEdge: true,
        ...(proceduralWall ? { worldSpecProceduralWall: true } : {}),
      });
      materials.push({ material, width: sheet.w, height: sheet.h });
      console.log("Arena concrete sheet", i + 1, "/", sheets.length);
    }
  } finally {
    try { arris?.dispose(); }
    finally {
      host?.close();
      await native?.close();
    }
  }
  const arcadePaving = assigned.some(({ chart }) => chart.page === ARCADE_PAVING)
    ? await arcadePavingTexture(doc, sharp)
    : undefined;
  rebind(doc, assigned, materials, proceduralWall ? null : await pavingTexture(doc, sharp), arcadePaving);
}
