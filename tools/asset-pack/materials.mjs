import { selectGlb } from "./glb.mjs";

const utf8 = new TextEncoder();
/** Keep materials independently editable and store each texture/LOD family in one shared carrier. */
export function materialAssets(input, assets, prefix, segment) {
  const materials = input.doc.materials ?? [],
    parent = materials.map((_, i) => i),
    resourceOwner = new Map();
  const views = materials.map(() => new Set());
  function root(i) {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  function join(i, j) {
    parent[root(j)] = root(i);
  }
  function resource(i, id) {
    if (id === undefined) return;
    views[i].add(id);
    if (resourceOwner.has(id)) join(i, resourceOwner.get(id));
    else resourceOwner.set(id, i);
  }
  materials.forEach((m, i) => {
    const texture = (index) => {
      const t = input.doc.textures?.[index];
      for (const img of [t?.source, ...Object.values(t?.extensions ?? {}).map((e) => e.source)])
        resource(i, input.doc.images?.[img]?.bufferView);
    };
    for (const info of [
      m.pbrMetallicRoughness?.baseColorTexture,
      m.pbrMetallicRoughness?.metallicRoughnessTexture,
      m.occlusionTexture,
      m.normalTexture,
      m.emissiveTexture,
    ])
      if (info) texture(info.index);
    const spec = m.extras?.materialSpec;
    for (const op of spec?.live ?? [])
      for (const arg of Object.values(op.arguments ?? {})) if (Number.isInteger(arg.texture)) texture(arg.texture);
    for (const v of Object.values(spec?.wgslImageViews ?? {})) resource(i, v);
    for (const j of m.extensions?.MSFT_lod?.ids ?? []) join(i, j);
  });
  const groups = new Map();
  for (const i of materials.keys()) {
    const r = root(i);
    if (!groups.has(r)) groups.set(r, { members: [], views: new Set() });
    const group = groups.get(r);
    group.members.push(i);
    for (const v of views[i]) group.views.add(v);
  }
  const idFor = (i) => prefix + "/materials/" + segment(materials[i].name ?? String(i));
  const records = new Map(),
    usedIds = new Set();
  // Small independent families share a bounded page, keeping ZIP inventories small on city-scale projects.
  let page = [],
    size = 0,
    number = 0;
  function storePage() {
    if (!page.length) return;
    const selected = selectGlb(input, [], null, page);
    const library = prefix + "/material-libraries/page-" + number++;
    assets.push({
      id: library,
      kind: "resource",
      entry: "library.glb",
      files: { "library.glb": selected.bytes },
      bindings: {},
    });
    for (const [original, local] of selected.materialIndices)
      records.set(original, { material: selected.doc.materials[local], library, local });
    page = [];
    size = 0;
  }
  for (const group of groups.values()) {
    if (!group.views.size && group.members.length === 1) continue;
    const bytes = [...group.views].reduce((n, i) => n + input.doc.bufferViews[i].byteLength, 0);
    if (page.length && (size + bytes > 512 * 1024 || page.length + group.members.length > 64)) storePage();
    page.push(...group.members);
    size += bytes;
  }
  storePage();
  const shared = new Map();
  return (i) => {
    if (shared.has(i)) return shared.get(i);
    const original = idFor(i);
    let id = original,
      suffix = 1;
    while (usedIds.has(id)) id = original + "-" + ++suffix;
    shared.set(i, id);
    usedIds.add(id);
    const record = records.get(i),
      entry = "material.json";
    assets.push({
      id,
      kind: "material",
      entry,
      files: { [entry]: utf8.encode(JSON.stringify(record?.material ?? materials[i])) },
      bindings: record ? { ["material-library:" + record.local]: record.library } : {},
    });
    return id;
  };
}
