import { readDecodedGeometryView } from "./geometry-reader.mjs";
import { border } from "./imported-page-image.mjs";

export class UnsupportedTexturePaging extends Error {}

const formats = new Map([
  [5120, ["getInt8", 1, 127]], [5121, ["getUint8", 1, 255]],
  [5122, ["getInt16", 2, 32767]], [5123, ["getUint16", 2, 65535]],
  [5125, ["getUint32", 4, 4294967295]], [5126, ["getFloat32", 4, 1]],
]);
const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

// Keep generated vertices in fixed-size numeric blocks. A dense source can cut
// across many pages; per-vertex JS objects and nested arrays cost more than
// the finished mesh and exhaust the heap before the triangle allowance.
class PageVertices {
  length = 0;
  blocks = [];
  push(ids, weights, u, v) {
    const offset = this.length % 256;
    if (!offset) this.blocks.push(new Float64Array(7 * 256));
    const data = this.blocks.at(-1), base = 7 * offset;
    for (let i = 0; i < 3; i++) data[base+i] = ids[i];
    data[base+3] = weights[0]; data[base+4] = weights[1];
    data[base+5] = u; data[base+6] = v;
    this.length++;
  }
  *entries() {
    for (let i = 0; i < this.length; i++) {
      const block = this.blocks[Math.floor(i / 256)], base = (i % 256) * 7;
      const a = block[base+3], b = block[base+4];
      yield [i, { ids: block.subarray(base,base+3), w:[a,b,1-a-b], uv:block.subarray(base+5,base+7) }];
    }
  }
}

async function reader(json, tail, directory, id, cache) {
  const a = json.accessors[id], view = json.bufferViews[a?.bufferView];
  if (!view || a.sparse || Object.keys(view.extensions ?? {}).some(k=>k!=="EXT_meshopt_compression") || !formats.has(a.componentType) || !components[a.type])
    throw new UnsupportedTexturePaging("requires ordinary dense vertex and index accessors");
  if (!cache.has(a.bufferView))
    cache.set(a.bufferView, await readDecodedGeometryView(json,tail,directory,a.bufferView));
  const bytes = cache.get(a.bufferView);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [method, size, divisor] = formats.get(a.componentType), width = components[a.type];
  const stride = view.byteStride ?? size * width, offset = a.byteOffset ?? 0;
  if (offset + (a.count - 1) * stride + size * width > data.byteLength)
    throw Error("accessor exceeds its buffer view");
  return { width, type: a.type, count: a.count, componentType: a.componentType, normalized: a.normalized,
    read(i, c) {
      if (!Number.isInteger(i) || i < 0 || i >= a.count) throw Error("index exceeds source geometry");
      const value = data[method](offset + stride * i + size * c, true);
      return a.normalized ? Math.max(-1, value / divisor) : value;
    } };
}

function clip(polygon, axis, boundary, sign) {
  const result = [];
  let prev = polygon.at(-1);
  for (const p of polygon) {
    const a = sign * (prev.uv[axis] - boundary), b = sign * (p.uv[axis] - boundary);
    if (a * b < 0) {
      const t = a / (a - b);
      const uv = p.uv.map((v, i) => prev.uv[i] + (v - prev.uv[i]) * t);
      uv[axis] = boundary;
      result.push({ uv, w: p.w.map((v, i) => prev.w[i] + (v - prev.w[i]) * t) });
    }
    if (b >= 0) result.push(p);
    prev = p;
  }
  return result;
}

// Clip in the original continuous UV plane, then map each interval into the
// authored sampler's period. Repeated periods share the same cropped image.
function cells(polygon, axis, size, edge, mode) {
  const values = polygon.map(v => v.uv[axis]);
  const low = Math.min(...values), high = Math.max(...values), spans = [];
  const clamped = mode === 33071;
  if (clamped && low < 0) spans.push({ min:low, max:0, cell:0, step:0, bias:0 });
  const lastCell = Math.ceil(size / edge) - 1;
  const firstPeriod = clamped ? 0 : Math.floor(low / size);
  const lastPeriod = clamped ? 0 : Math.max(firstPeriod, Math.ceil(high / size) - 1);
  if (lastPeriod - firstPeriod > 4096) throw new UnsupportedTexturePaging("source triangle crosses more than 4096 texture periods");
  for (let period = firstPeriod; period <= lastPeriod; period++) {
    const start = period * size;
    if (high < start || low > start + size) continue;
    const mirror = mode === 33648 && Math.abs(period % 2) === 1;
    const step = mirror ? -1 : 1, bias = mirror ? start + size : -start;
    const a = low * step + bias, b = high * step + bias;
    const begin = Math.max(0, Math.min(lastCell, Math.floor(Math.min(a,b)/edge)));
    const end = Math.max(begin, Math.min(lastCell, Math.ceil(Math.max(a,b)/edge)-1));
    for (let cell = begin; cell <= end; cell++) {
      const x = cell * edge, y = Math.min(size, x + edge);
      const from = (x - bias) * step, to = (y - bias) * step;
      spans.push({ min:Math.min(from,to), max:Math.max(from,to), cell, step, bias });
    }
  }
  if (clamped && high > size) spans.push({ min:size, max:high, cell:lastCell, step:0, bias:size });
  return spans;
}

function transformUV(uv, info) {
  const { scale = [1,1], offset = [0,0], rotation = 0 } = info;
  const u = uv[0] * scale[0], v = uv[1] * scale[1];
  return [offset[0] + Math.cos(rotation) * u - Math.sin(rotation) * v,
    offset[1] + Math.sin(rotation) * u + Math.cos(rotation) * v];
}

/** Keep original attributes for untouched texture slots and the independent
 * lighting UVs. An additional UV set maps only the cropped texture bindings. */
export async function partitionImportedPrimitive(json, tail, directory, primitive, grid, edge) {
  if ((primitive.mode ?? 4) !== 4 || primitive.targets || primitive.extensions)
    throw new UnsupportedTexturePaging("requires a static triangle list with ordinary primitive semantics");
  const cache = new Map(), attributes = {};
  for (const [key, id] of Object.entries(primitive.attributes)) {
    if (/^(JOINTS|WEIGHTS)_/.test(key)) throw new UnsupportedTexturePaging("skinned vertex attributes require the original layout");
    const attr = await reader(json, tail, directory, id, cache);
    if (key.startsWith("_") && attr.componentType !== 5126 && !attr.normalized)
      throw new UnsupportedTexturePaging("custom integer vertex attributes require the original layout");
    attributes[key] = attr;
  }
  const uv = attributes["TEXCOORD_" + grid.texCoord];
  if (!uv || uv.width !== 2 || !attributes.POSITION) throw Error("missing the authored position or texture coordinates");
  const indices = primitive.indices === undefined ? null : await reader(json, tail, directory, primitive.indices, cache);
  const count = indices?.count ?? attributes.POSITION.count;
  if (count % 3) throw Error("incomplete imported triangle list");
  const coords = Array.from({length: uv.count}, (_, i) =>
    transformUV([uv.read(i, 0), uv.read(i, 1)], grid.transform).map((v, k) => v * [grid.width, grid.height][k]));
  if (coords.some(point => point.some(x => !Number.isFinite(x) || Math.abs(x) > Number.MAX_SAFE_INTEGER / 2)))
    throw Error("texture transform exceeds the supported coordinate precision");
  const used = Object.keys(attributes).filter(k => k.startsWith("TEXCOORD_")).map(k => Number(k.slice(9)));
  const channel = Math.max(-1, ...used) + 1;
  if (channel > 3) throw new UnsupportedTexturePaging("requires an available texture coordinate channel supported by the renderer");
  const pages = new Map();
  let triangles = 0;
  for (let base = 0; base < count; base += 3) {
    const ids = [0, 1, 2].map(k => indices ? indices.read(base + k, 0) : base + k);
    const source = ids.map((id, i) => ({ uv: coords[id], w: ids.map((_, j) => Number(i === j)) }));
    for (const u of cells(source, 0, grid.width, edge, grid.wrapS)) {
      const x = u.cell * edge;
      const strip = clip(clip(source, 0, u.min, 1), 0, u.max, -1);
      if (!strip.length) continue;
      for (const v of cells(strip, 1, grid.height, edge, grid.wrapT)) {
        const y = v.cell * edge;
        const polygon = clip(clip(strip, 1, v.min, 1), 1, v.max, -1);
        for (let k = 1; k + 1 < polygon.length; k++) {
          const face = [polygon[0], polygon[k], polygon[k + 1]];
          const [[a,b],[c,d],[e,f]] = face.map(p => p.w);
          if ((c-a)*(f-b) === (d-b)*(e-a)) continue;
          const key = u.cell + "/" + v.cell;
          let page = pages.get(key);
          if (!page) pages.set(key, page = { x, y, width: Math.min(edge, grid.width-x), height: Math.min(edge, grid.height-y), vertices: new PageVertices() });
          for (const p of face) page.vertices.push(ids, p.w, p.uv[0]*u.step+u.bias, p.uv[1]*v.step+v.bias);
          if (++triangles > 1000000) throw new UnsupportedTexturePaging("clipping exceeds one million triangles per source primitive");
        }
      }
    }
  }
  if (!pages.size) throw Error("source has no drawable triangles");
  return { pages: [...pages.values()], attributes, channel };
}

export async function writePageGeometry(json, store, source, page) {
  const records = [], chunks = [];
  let bytes = 0;
  for (const [name, a] of [...Object.entries(source.attributes), ["TEXCOORD_" + source.channel, { type: "VEC2", width: 2 }]]) {
    const values = Buffer.alloc(page.vertices.length * a.width * 4), min = Array(a.width).fill(Infinity), max = min.map(() => -Infinity);
    for (const [i, p] of page.vertices.entries()) {
      const v = a.read ? Array.from({length:a.width}, (_, c) => p.w.reduce((sum,w,k) => sum + w * a.read(p.ids[k], c), 0))
        : [(p.uv[0] - page.x + border) / (page.width + 2 * border), (p.uv[1] - page.y + border) / (page.height + 2 * border)];
      if (name === "NORMAL" || name === "TANGENT") {
        const magnitude = Math.hypot(...v.slice(0, 3));
        if (magnitude) for (let c = 0; c < 3; c++) v[c] /= magnitude;
        if (name === "TANGENT") v[3] = v[3] < 0 ? -1 : 1;
      }
      for (let c = 0; c < a.width; c++) {
        const value = Math.fround(v[c]);
        values.writeFloatLE(value, (i * a.width + c) * 4);
        min[c] = Math.min(min[c], value); max[c] = Math.max(max[c], value);
      }
    }
    records.push({ name, type: a.type, offset: bytes, length: values.length, min, max });
    chunks.push(values); bytes += values.length;
  }
  const uri = await store(Buffer.concat(chunks), "bin");
  const buffer = json.buffers.push({ uri, byteLength: bytes }) - 1, attributes = {};
  for (const r of records) {
    const bufferView = json.bufferViews.push({ buffer, byteOffset: r.offset, byteLength: r.length, target: 34962 }) - 1;
    attributes[r.name] = json.accessors.push({ bufferView, componentType: 5126, count: page.vertices.length, type: r.type,
      ...(r.name === "POSITION" && { min: r.min, max: r.max }) }) - 1;
  }
  return attributes;
}
