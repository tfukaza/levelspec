import { PNG } from "pngjs";
import { layoutRectangles } from "./rectangle-atlas.mjs";
import { visitVisualNodes } from "./visual-graph.mjs";

const only = (object, keys) => Object.keys(object ?? {}).every((k) => keys.includes(k));
const aligned = (node) => !node.matrix && !node.translation && !node.rotation && !node.scale;
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])])
    );
  return value;
}
export const isSurfaceDecal = (node, material) =>
  node.extras?.worldSpecSurfaceDecal === true ||
  // Native packages predating the explicit marker carry both reserved source identities.
  (node.extras?.collidable === false &&
    typeof node.extras?.meshId === "string" &&
    node.extras.meshId.includes("/decal/") &&
    /^studio\/decal\/material\/[a-f0-9]{64}$/.test(material?.name ?? ""));

// Count intersecting rectangles without enumerating pairs. At each right edge,
// count all Y-overlapping rectangles that have started. Subtract those that
// had already ended before the left edge. Closed intervals include touching
// edges, and every rectangle counts itself once. Both sweeps are O(n log n).
function markOverlaps(rects) {
  if (rects.length < 2) return false;
  const left = [...rects].sort((a, b) => a.low[0] - b.low[0]);
  const right = [...rects].sort((a, b) => a.high[0] - b.high[0]);
  const heights = [...new Set(rects.flatMap(rect => [rect.low[1], rect.high[1]]))].sort((a, b) => a - b);
  const rank = new Map(heights.map((value, index) => [value, index + 1]));
  const lower = new Uint32Array(heights.length + 1), upper = new Uint32Array(heights.length + 1);
  // Fenwick prefix counts keep insertions and Y interval queries logarithmic.
  function insert(tree, index) {
    for (; index < tree.length; index += index & -index) tree[index]++;
  }
  function prefix(tree, index) {
    let count = 0;
    for (; index > 0; index -= index & -index) count += tree[index];
    return count;
  }
  function add(rect) {
    insert(lower, rank.get(rect.low[1]));
    insert(upper, rank.get(rect.high[1]));
  }
  function yOverlaps(rect) {
    return prefix(lower, rank.get(rect.high[1])) - prefix(upper, rank.get(rect.low[1]) - 1);
  }
  let i = 0;
  for (const rect of right) {
    while (i < left.length && left[i].low[0] <= rect.high[0]) add(left[i++]);
    rect.count = yOverlaps(rect);
  }
  lower.fill(0);
  upper.fill(0);
  i = 0;
  for (const rect of left) {
    while (i < right.length && right[i].high[0] < rect.low[0]) add(right[i++]);
    rect.count -= yOverlaps(rect);
  }
  return rects.some(rect => rect.count > 1);
}

/** Group only disjoint axis-aligned patches in one parent coordinate frame. A
 * translucent draw can move in the transparent sort if any other blended surface
 * can interleave. In that case keep its source draw. */
export function inspectSurfaceDecals(json, policyFor) {
  const marks = new Map(),
    planes = new Map(),
    blendPlanes = new Set(),
    moving = new Set();
  const report = { candidates: 0, batchedSources: 0, resultingDraws: 0, pages: 0, pageBytes: 0, rejected: {} };
  const reject = (reason) => {
    report.rejected[reason] = (report.rejected[reason] ?? 0) + 1;
  };
  const parentIds = new Map();
  const animated = new Set(json.animations?.flatMap((a) => a.channels.map((c) => c.target.node)));
  const joints = new Set(json.skins?.flatMap(skin => [...skin.joints, skin.skeleton]));
  let foreignBlend = false;
  visitVisualNodes(json, (node, id, parent) => {
    const dynamic =
      moving.has(parent) ||
      animated.has(id) ||
      joints.has(id) ||
      node.skin !== undefined ||
      node.extras?.dynamic ||
      node.extras?.superspecDynamicInstances;
    if (dynamic) moving.add(node);
    for (const part of json.meshes?.[node.mesh]?.primitives ?? []) {
      const m = json.materials?.[part.material];
      // Transmission uses a separate render pass even on a marked, alpha-opaque patch.
      if (m?.extensions?.KHR_materials_transmission) foreignBlend = true;
      if (!isSurfaceDecal(node, m)) {
        if (m?.alphaMode === "BLEND") foreignBlend = true;
        continue;
      }
      const position = json.accessors[part.attributes.POSITION],
        low = position?.min,
        high = position?.max;
      const axis = low?.findIndex((v, i) => v === high?.[i]);
      const usable =
        parent &&
        aligned(node) &&
        !dynamic &&
        // The comparison uses raw bounds in the parent's coordinate frame.
        // Normalization changes their units, and lines or points can cover
        // pixels outside their footprint. Extensions and morphs may move it.
        !node.extensions?.EXT_mesh_gpu_instancing &&
        !part.extensions &&
        !part.targets?.length &&
        (part.mode ?? 4) === 4 &&
        !position?.normalized &&
        low?.length === 3 && high?.length === 3 &&
        Number.isInteger(axis) &&
        axis >= 0 &&
        low.every((v, i) => Number.isFinite(v) && Number.isFinite(high[i]) && (i === axis || high[i] > v));
      if (!parentIds.has(parent)) parentIds.set(parent, parentIds.size);
      const key = usable && JSON.stringify([parentIds.get(parent), axis, low[axis]]);
      if (m?.alphaMode === "BLEND") {
        if (key) blendPlanes.add(key);
        else foreignBlend = true;
      }
      const policy = policyFor(node.extras?.objectId);
      const enabled = policy.batchSurfaceDecals === true;
      if (enabled) report.candidates++;
      if (!usable) {
        if (enabled) reject("unproven-plane");
        continue;
      }
      const rect = { low: low.filter((_, i) => i !== axis), high: high.filter((_, i) => i !== axis), count: 1 };
      if (!planes.has(key)) planes.set(key, []);
      planes.get(key).push(rect);
      if (enabled) {
        if (!marks.has(node)) marks.set(node, new Map());
        marks.get(node).set(part, { key, rect, material: m, maxEdge: policy.decalAtlasMaxEdge ?? 2048 });
      }
    }
  });
  const mixedPlanes = new Set();
  for (const [key, rects] of planes) if (markOverlaps(rects)) mixedPlanes.add(key);
  for (const placement of marks.values())
    for (const [part, info] of placement) {
      // Blended patches all draw after depth-writing surfaces. On a single known
      // plane, a disjoint patch covers independent pixels from any retained pair.
      // An opaque/masked patch can tie other depth-writing geometry on that wall.
      const blended = info.material?.alphaMode === "BLEND";
      const reason = (blended ? info.rect.count > 1 : mixedPlanes.has(info.key))
        ? "overlap"
        : blended && (foreignBlend || blendPlanes.size !== 1)
          ? "transparent-order"
          : undefined;
      if (reason) {
        reject(reason);
        placement.delete(part);
      }
    }
  return { marks, report, pages: new Map(), materials: new Map() };
}

/** Accept just diffuse artwork. Other bindings may depend on the original UVs. */
export function surfaceDecalSource(json, info, allowPacking) {
  const m = info.material,
    pbr = m?.pbrMetallicRoughness,
    base = pbr?.baseColorTexture;
  if (
    !base ||
    !only(m, ["name", "alphaMode", "alphaCutoff", "doubleSided", "pbrMetallicRoughness", "emissiveFactor"]) ||
    !only(pbr, ["baseColorTexture", "baseColorFactor", "metallicFactor", "roughnessFactor"]) ||
    (base.texCoord ?? 0) !== 0 ||
    !only(base, ["index", "texCoord", "extensions"]) ||
    !only(base.extensions, ["KHR_texture_transform"])
  )
    return;
  const transform = base.extensions?.KHR_texture_transform ?? {};
  if (
    !only(transform, ["offset", "scale", "texCoord", "rotation"]) ||
    (transform.texCoord ?? 0) !== 0 ||
    (transform.rotation ?? 0) !== 0
  )
    return;
  const offset = transform.offset ?? [0, 0],
    scale = transform.scale ?? [1, 1];
  if ([offset, scale].some((v) => !Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite))) return;
  const texture = json.textures?.[base.index],
    sampler = json.samplers?.[texture?.sampler],
    image = json.images?.[texture?.source];
  if (!texture || !only(texture, ["source", "sampler", "name"])) return;
  // Unlimited mip filtering can sample outside any finite gutter. Such artwork
  // may batch on its existing page but never joins a newly generated page.
  const pack = !!(
    allowPacking &&
    info.maxEdge > 0 &&
    image?.mimeType === "image/png" &&
    image.bufferView !== undefined &&
    [9728, 9729].includes(sampler?.minFilter) &&
    [9728, 9729].includes(sampler?.magFilter ?? 9729) &&
    only(sampler, ["name", "wrapS", "wrapT", "minFilter", "magFilter"])
  );
  const { name, ...properties } = m;
  const material = { ...properties, pbrMetallicRoughness: { ...pbr, baseColorTexture: { index: base.index } } };
  const key = JSON.stringify(
    canonical([
      info.key,
      { ...material, pbrMetallicRoughness: { ...pbr, baseColorTexture: null } },
      texture.sampler,
      pack ? ["rectangle", info.maxEdge] : base.index
    ])
  );
  if (![9728, 9729].includes(sampler?.minFilter)) info.pendingReason = "requires-shared-mip-page-and-cell";
  return { key, index: base.index, texture, sampler, image, offset, scale, material, maxEdge: info.maxEdge, record: info };
}

function wrapped(value, size, mode = 10497) {
  if (value >= 0 && value < size) return value;
  if (mode === 10497) return (value + size) % size;
  return Math.max(0, Math.min(size - 1, value)); // mirrored repeat and clamp coincide in the one-pixel border.
}

/** Produce one remapped material/UV stream for each page that really saves a draw.
 * Geometry, normals, vertex colour and each original triangle remain untouched. */
export async function decalPageBatches(json, parts, read, add, readAccessor, cache) {
  const { report } = cache;
  const slots = [...new Map(parts.map((p) => [p.decal.index, p.decal])).values()];
  const batches = [];
  async function bind(members, textureIndex, slotsByTexture) {
    if (members.length < 2) return;
    const first = members[0].decal.material;
    const binding = {
      ...first,
      pbrMetallicRoughness: { ...first.pbrMetallicRoughness, baseColorTexture: { index: textureIndex } }
    };
    const materialKey = JSON.stringify(canonical(binding));
    if (!cache.materials.has(materialKey)) {
      cache.materials.set(materialKey, json.materials.push({ ...binding, name: "surface-decal-page" }) - 1);
    }
    const material = cache.materials.get(materialKey);
    const remapped = [];
    // The merged primitive uses a single accessor layout, including identity rectangles.
    const remapUvs = slotsByTexture !== undefined || members.some(({ decal }) =>
      decal.offset.some((value) => value !== 0) || decal.scale.some((value) => value !== 1)
    );
    for (const entry of members) {
      const { part, decal } = entry,
        rect = slotsByTexture?.get(decal.index);
      const attrs = { ...part.attributes };
      if (remapUvs) {
        const values = await readAccessor(attrs.TEXCOORD_0);
        for (let i = 0; i < values.length; i++) {
          const axis = i % 2,
            original = values[i] * decal.scale[axis] + decal.offset[axis];
          values[i] = rect ? (rect.xy[axis] + original * rect.size[axis]) / rect.page[axis] : original;
        }
        const uvView = add(Buffer.from(values.buffer), { target: 34962 }, { mode: "ATTRIBUTES", stride: 8 });
        attrs.TEXCOORD_0 =
          json.accessors.push({ bufferView: uvView, type: "VEC2", componentType: 5126, count: values.length / 2 }) - 1;
      }
      remapped.push({ ...entry, part: { ...part, material, attributes: attrs } });
    }
    batches.push({ original: members, remapped });
  }
  if (slots.length === 1) {
    await bind(parts, slots[0].index);
    return batches;
  }
  const eligible = [],
    valid = new Set();
  for (const s of slots) {
    const bytes = await read(s.image.bufferView);
    // Avoid allocating a decoder for large, non-RGBA8, colour-profiled or animated PNGs.
    if (bytes.length < 33 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes[24] !== 8 || bytes[25] !== 6) continue;
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    if (!width || !height || width + 2 > s.maxEdge || height + 2 > s.maxEdge) continue;
    let allowed = true,
      srgb = false,
      gamma = false;
    for (let pos = 8; pos + 12 <= bytes.length; pos += bytes.readUInt32BE(pos) + 12) {
      const chunk = bytes.toString("ascii", pos + 4, pos + 8);
      if (chunk === "sRGB") srgb = true;
      else if (chunk === "gAMA" && bytes.readUInt32BE(pos) === 4 && bytes.readUInt32BE(pos + 8) === 45455) gamma = true;
      else if (!["IHDR", "IDAT", "IEND", "pHYs"].includes(chunk)) {
        allowed = false;
        break;
      }
    }
    if (gamma && !srgb) allowed = false;
    if (!allowed) continue;
    eligible.push({ s, bytes, width, height });
    valid.add(s.index);
  }
  const inUnit = new Set();
  for (const entry of parts) {
    const s = entry.decal;
    if (!valid.has(s.index)) continue;
    const uv = await readAccessor(entry.part.attributes.TEXCOORD_0);
    if (
      uv.every((v, i) => {
        const u = v * s.scale[i % 2] + s.offset[i % 2];
        return u >= 0 && u <= 1;
      })
    )
      inUnit.add(entry);
  }
  const byIndex = new Set([...inUnit].map((p) => p.decal.index));
  const selected = eligible.filter((e) => byIndex.has(e.s.index)).sort((a, b) => a.s.index - b.s.index);
  if (selected.length > 0 && selected.length <= 16384) {
    const pages = await layoutRectangles(
      selected.map((s) => ({ width: s.width + 2, height: s.height + 2, class: 0 })),
      slots[0].maxEdge,
      1
    );
    for (const page of pages) {
      if (page.items.length < 2) continue;
      const ids = new Set(page.items.map(({ cell }) => selected[cell].s.index));
      const members = parts.filter((p) => inUnit.has(p) && ids.has(p.decal.index));
      if (members.length < 2) continue;
      const pageKey = JSON.stringify([
        page.width,
        page.height,
        page.items.map(({ cell, x, y }) => [selected[cell].s.index, x, y])
      ]);
      const reused = cache.pages.get(pageKey);
      if (reused) {
        await bind(members, reused.index, reused.rects);
        for (const member of members) inUnit.delete(member);
        continue;
      }
      const pixels = new PNG({ width: page.width, height: page.height }),
        rects = new Map();
      for (const { cell, x, y } of page.items) {
        const { s, bytes, width, height } = selected[cell],
          data = PNG.sync.read(bytes).data;
        for (let v = -1; v <= height; v++)
          for (let u = -1; u <= width; u++) {
            const src = 4 * (wrapped(v, height, s.sampler.wrapT) * width + wrapped(u, width, s.sampler.wrapS));
            data.copy(pixels.data, 4 * ((y + v + 1) * page.width + x + u + 1), src, src + 4);
          }
        rects.set(s.index, { xy: [x + 1, y + 1], size: [width, height], page: [page.width, page.height] });
      }
      const output = PNG.sync.write(pixels),
        bufferView = add(output, {});
      const source = json.images.push({ bufferView, mimeType: "image/png", name: "surface-decal-page" }) - 1;
      const index = json.textures.push({ source, sampler: slots[0].texture.sampler }) - 1;
      cache.pages.set(pageKey, { index, rects });
      report.pages++;
      report.pageBytes += output.length;
      await bind(members, index, rects);
      for (const member of members) inUnit.delete(member);
    }
  }
  const used = new Set(batches.flatMap((b) => b.original));
  for (const s of slots)
    await bind(
      parts.filter((p) => !used.has(p) && p.decal.index === s.index),
      s.index
    );
  return batches;
}
