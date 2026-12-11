import { Matrix4, Matrix3, Vector3, Quaternion } from "three";

// Select editable draw owners from the compiler's embedded, uncompressed glTF output.
const json = new TextDecoder();
const encoder = new TextEncoder();
const aligned = n => Math.ceil(n / 4) * 4;

/** Unwrap the compiler's GLB including its binary buffer and node ancestry. */
export function openGlb(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2
      || view.getUint32(8, true) !== bytes.length) throw Error("Invalid compiler GLB.");
  const end = 20 + view.getUint32(12, true);
  const doc = JSON.parse(json.decode(bytes.subarray(20, end)));
  const parents = new Map();
  (doc.nodes ?? []).forEach((node, index) => {
    const children = [...node.children ?? [], ...node.extensions?.MSFT_lod?.ids ?? [],
      ...node.extras?.worldSpecReducedChildren ?? []];
    for (const child of children) {
      if (!parents.has(child)) parents.set(child, []);
      parents.get(child).push(index);
    }
  });
  return {doc, binary:bytes.subarray(end + 8), parents};
}

/** Compare source placements in local space before allowing them to share a prefab definition. */
export function equivalentDraws(input, left, right, first, second) {
  if (left.length !== right.length) return false;
  const {doc,binary} = input;
  const data = new DataView(binary.buffer,binary.byteOffset,binary.byteLength);
  function matrix(node, placement) {
    const transform = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(
      new Vector3(...node.translation ?? [0,0,0]),new Quaternion(...node.rotation ?? [0,0,0,1]),new Vector3(...node.scale ?? [1,1,1]));
    return new Matrix4().fromArray(placement.frame).invert().multiply(transform);
  }
  function stream(index) {
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
    const count = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[a.type];
    const size = {5120:1,5121:1,5122:2,5123:2,5125:4,5126:4}[a.componentType];
    const get = {5120:"getInt8",5121:"getUint8",5122:"getInt16",5123:"getUint16",5125:"getUint32",5126:"getFloat32"}[a.componentType];
    const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return {size:a.count,width:count,read(i,c) { return data[get](start + i*(view.byteStride ?? size*count) + c*size,true); }};
  }
  const a = new Vector3(), b = new Vector3();
  function sameStream(name, leftIndex, rightIndex, l, r) {
    if (leftIndex === rightIndex && (name !== "POSITION" && name !== "NORMAL" && name !== "TANGENT" || l.equals(r))) return true;
    const x = stream(leftIndex), y = stream(rightIndex);
    if (x.size !== y.size || x.width !== y.width) return false;
    const direction = name === "NORMAL" || name === "TANGENT";
    const normalL = direction && new Matrix3().getNormalMatrix(l), normalR = direction && new Matrix3().getNormalMatrix(r);
    for (let i=0; i<x.size; i++) {
      if (name === "POSITION" || direction) {
        a.set(x.read(i,0),x.read(i,1),x.read(i,2)); b.set(y.read(i,0),y.read(i,1),y.read(i,2));
        if (name === "NORMAL") { a.applyNormalMatrix(normalL); b.applyNormalMatrix(normalR); }
        else if (name === "TANGENT") { a.transformDirection(l); b.transformDirection(r); }
        else { a.applyMatrix4(l); b.applyMatrix4(r); }
        if (a.distanceToSquared(b) > 1e-10 || (x.width === 4 && x.read(i,3) !== y.read(i,3))) return false;
      } else for (let j=0; j<x.width; j++) if (x.read(i,j) !== y.read(i,j)) return false;
    }
    return true;
  }
  function usesCoordinates(index) {
    const m = doc.materials?.[index];
    return m?.pbrMetallicRoughness?.baseColorTexture || m?.pbrMetallicRoughness?.metallicRoughnessTexture ||
      m?.normalTexture || m?.emissiveTexture || m?.occlusionTexture || m?.extras?.materialSpec;
  }
  return left.every((index,i) => {
    const l = doc.nodes[index], r = doc.nodes[right[i]];
    if (l.extras.objectId.slice(first.id.length) !== r.extras.objectId.slice(second.id.length)) return false;
    // Instance IDs and source ranges describe authorship; remaining extras affect the draw.
    const ignored = ["objectId","source","meshId","meshArtifactId","batchId","instance"];
    const settings = n => Object.entries(n.extras).filter(([name]) => !ignored.includes(name));
    if (JSON.stringify(settings(l)) !== JSON.stringify(settings(r))) return false;
    const lm = matrix(l,first), rm = matrix(r,second);
    const lp = doc.meshes[l.mesh].primitives, rp = doc.meshes[r.mesh].primitives;
    return lp.length === rp.length && lp.every((p,j) => p.material === rp[j].material && p.mode === rp[j].mode &&
      sameStream("indices",p.indices,rp[j].indices,lm,rm) &&
      Object.keys(p.attributes).length === Object.keys(rp[j].attributes).length &&
      Object.entries(p.attributes).every(([name,a]) => Object.hasOwn(rp[j].attributes,name) &&
        ((name.startsWith("TEXCOORD_") && !usesCoordinates(p.material)) || sameStream(name,a,rp[j].attributes[name],lm,rm))));
  });
}

/** Write aligned glTF JSON and binary chunks. */
function encode(doc, chunks, byteLength) {
  const header = encoder.encode(JSON.stringify(doc));
  const padded = aligned(header.length);
  const jsonEnd = 20 + padded;
  const start = jsonEnd + 8;
  const result = new Uint8Array(jsonEnd + (byteLength ? 8 + aligned(byteLength) : 0));
  const view = new DataView(result.buffer);
  for (const [offset, value] of [[0,0x46546c67],[4,2],[8,result.length],[12,padded],[16,0x4e4f534a]]) view.setUint32(offset, value, true);
  if (byteLength) {
    view.setUint32(jsonEnd, aligned(byteLength), true);
    view.setUint32(jsonEnd + 4, 0x004e4942, true);
  }
  result.fill(32, 20, 20 + padded);
  result.set(header, 20);
  for (const [offset, bytes] of chunks) result.set(bytes, start + offset);
  return result;
}

/** Copy reachable glTF resources and rewrite all references used by the LevelSpec exporter. */
export function selectGlb(input, leaves, inverseFrame, materialIndex, boundMaterials = false) {
  const {doc, binary, parents} = input;
  const out = {asset:{version:"2.0",generator:"LevelSpec"}, scene:0, scenes:[{}]};
  const mappings = new Map(), chunks = [];
  let byteLength = 0;
  function copy(table, index, prepare) {
    if (!mappings.has(table)) mappings.set(table, new Map());
    const map = mappings.get(table);
    if (map.has(index)) return map.get(index);
    const source = doc[table]?.[index];
    if (!source) throw Error("Missing glTF " + table + "[" + index + "]");
    const target = structuredClone(source);
    const next = (out[table] ??= []).push(target) - 1;
    map.set(index, next);
    prepare?.(target);
    return next;
  }
  const bufferView = index => copy("bufferViews", index, view => {
    const bytes = binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    if (bytes.length !== view.byteLength || view.buffer !== 0) throw Error("Invalid embedded glTF buffer view.");
    view.byteOffset = aligned(byteLength);
    chunks.push([view.byteOffset, bytes]);
    byteLength = view.byteOffset + bytes.length;
  });
  const accessor = index => copy("accessors", index, a => { a.bufferView = bufferView(a.bufferView); });
  const image = index => copy("images", index, i => { i.bufferView = bufferView(i.bufferView); });
  const texture = index => copy("textures", index, t => {
    if (t.source !== undefined) t.source = image(t.source);
    if (t.sampler !== undefined) t.sampler = copy("samplers", t.sampler);
    if (t.extensions?.KHR_texture_basisu) t.extensions.KHR_texture_basisu.source = image(t.extensions.KHR_texture_basisu.source);
  });
  const material = index => copy("materials", index, m => {
    if (boundMaterials) {
      const {name,extras,extensions}=m;
      for (const key of Object.keys(m)) delete m[key];
      if (name!==undefined) m.name=name;
      if (extras?.MSFT_screencoverage) m.extras={MSFT_screencoverage:extras.MSFT_screencoverage};
      if (extensions?.MSFT_lod) m.extensions={MSFT_lod:{ids:extensions.MSFT_lod.ids.map(material)}};
      return;
    }
    for (const info of [m.pbrMetallicRoughness?.baseColorTexture, m.pbrMetallicRoughness?.metallicRoughnessTexture,
        m.normalTexture, m.occlusionTexture, m.emissiveTexture]) if (info) info.index = texture(info.index);
    const spec = m.extras?.materialSpec;
    for (const op of spec?.live ?? []) for (const argument of Object.values(op.arguments ?? {})) {
      if (Number.isInteger(argument.texture)) argument.texture = texture(argument.texture);
    }
    for (const [key, index] of Object.entries(spec?.wgslImageViews ?? {})) spec.wgslImageViews[key] = bufferView(index);
    if (m.extensions?.MSFT_lod) m.extensions.MSFT_lod.ids = m.extensions.MSFT_lod.ids.map(material);
  });
  const mesh = index => copy("meshes", index, m => {
    for (const part of m.primitives) {
      for (const key of Object.keys(part.attributes)) part.attributes[key] = accessor(part.attributes[key]);
      if (part.indices !== undefined) part.indices = accessor(part.indices);
      if (part.material !== undefined) part.material = material(part.material);
    }
  });
  const selected = new Set(leaves);
  for (const leaf of selected) for (const p of parents.get(leaf) ?? []) selected.add(p);
  // Keep empty levels when different authored objects own the near and far draws.
  for (const index of selected) for (const level of doc.nodes[index].extensions?.MSFT_lod?.ids ?? []) selected.add(level);
  const node = index => copy("nodes", index, n => {
    if (n.mesh !== undefined) n.mesh = mesh(n.mesh);
    if (n.children) {
      n.children = n.children.filter(child => selected.has(child)).map(node);
      if (!n.children.length) delete n.children;
    }
    if (n.extensions?.MSFT_lod) {
      const ids = n.extensions.MSFT_lod.ids.filter(child => selected.has(child)).map(node);
      if (ids.length) n.extensions.MSFT_lod.ids = ids;
      else delete n.extensions.MSFT_lod;
    }
    if (n.extras?.worldSpecReducedChildren) {
      n.extras.worldSpecReducedChildren = n.extras.worldSpecReducedChildren.filter(child => selected.has(child)).map(node);
    }
    if (n.extras) delete n.extras.source;
  });
  if (materialIndex !== undefined) for (const id of [materialIndex].flat()) material(id);
  else {
    const root = doc.scenes[doc.scene ?? 0].nodes[0];
    const index = node(root);
    out.scenes[0].nodes = [index];
    const groups = [];
    for (const group of doc.extras?.worldSpecAssemblyLods?.groups ?? []) {
      const covered = group.coveredNodes.filter(n => selected.has(n));
      const levels = group.levels.map(l => ({...l, nodes:l.nodes.filter(n => selected.has(n)).map(node)}));
      if (!covered.length && !levels.some(l => l.nodes.length)) continue;
      const coveredNodes = covered.map(node);
      if (!coveredNodes.length) {
        const anchor = out.nodes.push({name:group.id}) - 1;
        (out.nodes[index].children ??= []).push(anchor);
        coveredNodes.push(anchor);
      }
      groups.push({...group, coveredNodes, levels});
    }
    if (groups.length) out.extras = {worldSpecAssemblyLods:{version:1,groups}};
    // Every source and replacement anchor shares the same local frame beneath the axis conversion.
    if (inverseFrame && out.nodes[index].children?.length) {
      const children = out.nodes[index].children;
      out.nodes[index].children = [out.nodes.push({matrix:inverseFrame,children}) - 1];
    }
  }
  if (byteLength) out.buffers = [{byteLength}];
  const used = (doc.extensionsUsed ?? []).filter(name => name !== "KHR_lights_punctual" && name !== "EXT_mesh_gpu_instancing");
  if (used.length) out.extensionsUsed = used;
  const required = (doc.extensionsRequired ?? []).filter(name => used.includes(name));
  if (required.length) out.extensionsRequired = required;
  return {bytes:encode(out, chunks, byteLength), doc:out, materialIndices:mappings.get("materials") ?? new Map()};
}
