/** A dense triangle soup can carry independent UVs on every face. If those
 * borders make decimation unsafe, reduce vertex shading precision alone.
 * Positions, indices, UVs and physical silhouette stay exact at this level. */
export async function packShadingLevel(json, p, inputs, store) {
  const compact = structuredClone(p), chunks = [], entries = [];
  let stored = 0, original = 0;
  for (const [name, id] of Object.entries(p.attributes)) {
    const { a, v, data } = inputs.get(id);
    if (a.componentType !== 5126 || !["NORMAL", "TANGENT", "COLOR_0"].includes(name)) continue;
    const w = { VEC3: 3, VEC4: 4 }[a.type];
    if (!w) continue;
    const color = name === "COLOR_0", out = Buffer.alloc(4 * a.count), extent = color ? 255 : 127;
    let ok = true;
    for (let i = 0; i < a.count && ok; i++) for (let c = 0; c < w; c++) {
      const value = data.getFloat32((a.byteOffset ?? 0) + i * (v.byteStride ?? w * 4) + c * 4, true);
      if (!Number.isFinite(value) || value < (color ? 0 : -1) || value > 1) { ok = false; break; }
      out[i * 4 + c] = Math.round(value * extent) & 255;
    }
    if (!ok) continue;
    entries.push({ name, count: a.count, type: a.type, color, byteOffset: stored, byteLength: out.length });
    chunks.push(out); stored += out.length; original += w * 4 * a.count;
  }
  if (original - stored < 2048) return [];
  const bytes = Buffer.concat(chunks), buffer = json.buffers.push({ uri: await store(bytes), byteLength: bytes.length }) - 1;
  for (const { name, color, type, count, byteOffset, byteLength } of entries) {
    const bufferView = json.bufferViews.push({ buffer, byteOffset, byteLength, byteStride: 4, target: 34962 }) - 1;
    compact.attributes[name] = json.accessors.push({
      type,
      count,
      bufferView,
      componentType: color ? 5121 : 5120,
      normalized: true
    }) - 1;
  }
  // NORMAL and TANGENT as signed normalized bytes require this glTF extension.
  if (entries.some(e => !e.color)) for (const key of ["extensionsUsed", "extensionsRequired"]) {
    json[key] ??= [];
    if (!json[key].includes("KHR_mesh_quantization")) json[key].push("KHR_mesh_quantization");
  }
  const mesh = json.meshes.push({ primitives: [compact] }) - 1;
  return [{ mesh, shadingPrecision: 8, count: json.accessors[p.indices].count }];
}
