import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Vector3 } from "three";

const catalog = new URL("../../../../materialspec/assets/images/", import.meta.url);
const powerMaterials = new URL("../../../../materialspec/assets/power/", import.meta.url);

export const industrialFinishIds = {
  brushedMetal: "industrial-brushed-metal",
  moldedRubber: "industrial-molded-rubber",
};

export const industrialFinishLabels = {
  [industrialFinishIds.brushedMetal]: "Industrial brushed metal",
  [industrialFinishIds.moldedRubber]: "Industrial molded rubber",
};

// Linear RGB and blend weight for the soft blue fill on the shaded side.
const shadeColor = [0.94, 0.96, 1.52, 0.60];
const metalColor = [0.59, 0.60, 0.61, 1];
const rubberColor = [0.03373134136199951, 0.0300741046667099, 0.04179162532091141, 1];
const cableColor = [0.7677687406539917, 0.10348451137542725, 0.01198708638548851, 1];

const ringPresets = {
  gland: { roughness: 0.40, intensity: 0.70, tint: [0.91, 1.01, 1.10] },
  retaining: { roughness: 0.34, metalness: 0.85, intensity: 1.15, broadReflectionBands: true, tint: [0.95, 1.02, 1.08] },
  receiver: { roughness: 0.36, metalness: 0.80, intensity: 1.00, broadReflectionBands: true, tint: [0.96, 1.01, 1.05] },
};

/** Load the brushed finish and the Industrial rubber detail used by the legacy publisher. */
export async function loadIndustrialFinishMaps(doc, sharp) {
  const texture = (name, image) => doc.createTexture(name).setMimeType("image/png").setImage(image);
  const brushedMetal = async () => {
    const source = (suffix = "") => sharp(fileURLToPath(new URL(`brushed-metal${suffix}.png`, catalog)));
    const { data, info } = await source().greyscale().raw().toBuffer({ resolveWithObject: true });
    const raw = { width: info.width, height: info.height, channels: 1 };
    const soft = await sharp(data, { raw }).blur(4).greyscale().raw().toBuffer();
    const rgb = { ...raw, channels: 3 };
    const pigment = Buffer.from(data.map((value, i) => Math.min(255, 248 + 0.32 * (value - soft[i]))));
    const [color, normal, roughness] = await Promise.all([
      sharp(pigment, { raw }).png().toBuffer(),
      source("-normal").png().toBuffer(),
      source("-properties").extractChannel("green").raw().toBuffer(),
    ]);
    const packed = Buffer.alloc(roughness.length * 3, 255);
    for (let i = 0; i < roughness.length; i++) packed[i * 3 + 1] = 204 + 0.2 * roughness[i];
    const properties = await sharp(packed, { raw: rgb }).png().toBuffer();
    return { color: texture("Clean brushed metal grain", color), normal: texture("Clean brushed metal normal", normal),
      properties: texture("Clean brushed metal roughness", properties) };
  };
  const [metal, [color, normal, properties]] = await Promise.all([
    brushedMetal(),
    Promise.all(["grain", "normal", "roughness"].map(async channel =>
      texture(`Molded rubber ${channel}`, await readFile(new URL(`molded-rubber-${channel}.png`, powerMaterials))))),
  ]);
  metal.edge = doc.createTexture("Octagon bevel mask").setMimeType("image/png").setImage(await sharp(
    Buffer.from([255, 0, 0, 255, 255, 0]), { raw: { width: 2, height: 1, channels: 3 } },
  ).png().toBuffer());
  return { metal, elastomer: { color, normal, properties } };
}

// Recover each flat face's physical boundary
// from the unwelded triangles so both halves of a quad see the same four edges.
function creaseDistances(position) {
  const planes = new Map(), adjacentNormals = new Map(), triangles = [];
  const key = values => values.map(v => Math.round(v * 100000)).join(",");
  for (let i = 0; i < position.getCount(); i += 3) {
    const points = [0, 1, 2].map(j => new Vector3().fromArray(position.getElement(i + j, [])));
    const [a,b,c] = points;
    const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    const plane = key([...normal.toArray(), normal.dot(a)]);
    if (!planes.has(plane)) planes.set(plane, new Map());
    const edges = planes.get(plane);
    for (let j = 0; j < 3; j++) {
      const start = points[j], end = points[(j + 1) % 3];
      const id = [key(start.toArray()), key(end.toArray())].sort().join("|");
      if (!adjacentNormals.has(id)) adjacentNormals.set(id, []);
      adjacentNormals.get(id).push(normal);
      if (edges.has(id)) edges.delete(id);
      else edges.set(id, { start, inward: normal.clone().cross(end.clone().sub(start)).normalize() });
    }
    triangles.push({ points, edges });
  }
  // Slightly warped quad faces can triangulate into two different planes.
  // A shallow change across that diagonal is not a machined crease.
  const creaseCosine = Math.cos(8 * Math.PI / 180);
  for (const edges of planes.values()) {
    for (const id of edges.keys()) {
      const adjacent = adjacentNormals.get(id);
      if (adjacent.length === 2 && adjacent[0].dot(adjacent[1]) > creaseCosine) edges.delete(id);
    }
  }
  const values = new Float32Array(position.getCount() * 4).fill(1);
  triangles.forEach(({ points, edges }, triangle) => {
    const center = points.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(1/3);
    const distance = (edge, p) => edge.inward.dot(p) - edge.inward.dot(edge.start);
    const nearest = [...edges.values()].sort((a,b) => Math.abs(distance(a, center)) - Math.abs(distance(b, center))).slice(0,4);
    points.forEach((p, j) => nearest.forEach((e, k) => { values[(3*triangle+j)*4+k] = distance(e,p); }));
  });
  return values;
}

/** Copy the source finish's pigment and PBR settings, with optional replacement color. */
export function createIndustrialFinishMaterial(asset, maps, id, options = {}) {
  const { original, color, polished = false, specularBands = false } = options;
  if (!Object.hasOwn(industrialFinishLabels, id)) throw new Error(`Unknown Industrial finish ${id}.`);
  const isRubber = id === industrialFinishIds.moldedRubber;
  if (polished && isRubber) throw new Error("Polished crease highlights require brushed metal.");
  if (polished) {
    const finish = asset.createMaterial("Bright gray | polished octagons")
      .setBaseColorFactor(color ?? metalColor).setMetallicFactor(0.82).setRoughnessFactor(0.48)
      .setBaseColorTexture(maps.metal.color).setNormalTexture(maps.metal.normal).setNormalScale(0.16)
      .setMetallicRoughnessTexture(maps.metal.properties).setOcclusionTexture(maps.metal.edge).setOcclusionStrength(0)
      .setExtras({ materialSpecEdge: { from: 0.9, to: 0.2, gain: 1.7, polish: 0.31, width: 0.004, creases: true } });
    finish.getOcclusionTextureInfo().setTexCoord(1);
    return finish;
  }

  const { color: pigment, normal, properties } = isRubber ? maps.elastomer : maps.metal;
  const finish = original ? original.clone() : asset.createMaterial(industrialFinishLabels[id]).setMetallicFactor(0);
  finish.setBaseColorTexture(pigment).setNormalTexture(normal)
    .setMetallicRoughnessTexture(properties).setNormalScale(isRubber ? 0.09 : 0.22)
    .setRoughnessFactor(isRubber ? 0.36 : Math.min(0.60, Math.max(0.39, finish.getRoughnessFactor() + 0.07)))
    .setMetallicFactor(isRubber ? 0 : Math.max(0.52, finish.getMetallicFactor()));
  if (color) finish.setBaseColorFactor(color);
  else if (!original) finish.setBaseColorFactor(isRubber ? (specularBands ? cableColor : rubberColor) : metalColor);
  return finish;
}

/** Add the original live reflection and painted lighting metadata to a PBR finish. */
export function styleIndustrialFinish(material, id, { polished = false, ring, specularBands = false } = {}) {
  let finish = material;
  if (ring) {
    const { roughness, metalness, intensity, tint: [red, green, blue], broadReflectionBands } = ringPresets[ring];
    const arguments_ = Object.fromEntries(Object.entries({ intensity, red, green, blue })
      .map(([key, value]) => [key, { value }]));
    finish = finish.clone().setRoughnessFactor(roughness).setMetallicFactor(metalness ?? finish.getMetallicFactor()).setNormalScale(0.06)
      .setExtras({ materialSpec: { broadReflectionBands, live: [{ id: "virtualSky", arguments: arguments_ }] } });
  }
  return finish.setExtras({ ...finish.getExtras(), worldSpecShadeColor: shadeColor,
    worldSpecPaintedReflection: polished || !!ring, worldSpecSpecularBands: specularBands,
    worldSpecPaintedDiffuse: id === industrialFinishIds.moldedRubber });
}

/** Bind the brush scale and optional crease distances. Cylindrical receivers wrap around their local X axis. */
export function projectIndustrialFinish(asset, primitive, id, { polished = false, wrapBrush = false } = {}) {
  // Project each triangle in the asset's local space at a fixed physical scale.
  const position = primitive.getAttribute("POSITION"), normals = primitive.getAttribute("NORMAL");
  const uv = new Float32Array(position.getCount() * 2);
  const edge = polished ? new Float32Array(uv.length) : undefined;
  const minX = polished ? position.getMin([])[0] : 0;
  const maxX = polished ? position.getMax([])[0] : 0;
  const repeats = id === industrialFinishIds.moldedRubber ? 7 : 5;
  const turn = 2 * Math.PI;
  const repeatsAround = wrapBrush ? Math.max(1, Math.round(turn * position.getMax([])[1] * repeats)) : 0;
  for (let i = 0; i < position.getCount(); i += 3) {
    const n = normals.getElement(i, []).map((v, axis) => v + normals.getElement(i + 1, [])[axis] + normals.getElement(i + 2, [])[axis]);
    const axis = n.map(Math.abs).indexOf(Math.max(...n.map(Math.abs)));
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const first = position.getElement(i, []);
    const startAngle = wrapBrush ? Math.atan2(first[2], first[1]) : 0;
    for (let j = i; j < i + 3; j++) {
      const point = position.getElement(j, []);
      if (wrapBrush) {
        const angle = Math.atan2(point[2], point[1]);
        const continuous = angle - turn * Math.round((angle - startAngle) / turn);
        uv[2 * j] = continuous * repeatsAround / turn;
        uv[2 * j + 1] = point[0] * repeats;
      } else {
        uv[2 * j] = point[u] * repeats;
        uv[2 * j + 1] = point[v] * repeats * (n[axis] < 0 ? -1 : 1);
      }
      if (edge) {
        edge[2 * j] = point[0] - minX;
        edge[2 * j + 1] = maxX - point[0];
      }
    }
  }
  primitive.setAttribute("TEXCOORD_0", asset.createAccessor().setType("VEC2").setArray(uv).setBuffer(position.getBuffer()));
  if (edge) primitive.setAttribute("TEXCOORD_1", asset.createAccessor().setType("VEC2").setArray(edge).setBuffer(position.getBuffer()));
  if (edge) primitive.setAttribute("_MS_CREASE", asset.createAccessor().setType("VEC4")
    .setArray(creaseDistances(position)).setBuffer(position.getBuffer()));
}

/** Apply a Standard finish to an unwelded primitive in a glTF document. */
export function bindIndustrialFinish(asset, maps, primitive, id, options = {}) {
  const finish = styleIndustrialFinish(createIndustrialFinishMaterial(asset, maps, id, options), id, options);
  primitive.setMaterial(finish);
  projectIndustrialFinish(asset, primitive, id, options);
  return finish;
}
