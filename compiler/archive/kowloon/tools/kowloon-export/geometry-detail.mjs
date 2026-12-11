import { readGeometryDetail } from "../../../../adapters/three/src/cityGeometryDetail.ts";

export function checkedGeometryDetail(extras, source) {
  const detail = readGeometryDetail(extras);
  if (detail === null) throw Error(`${source}: invalid extras.superspec.geometryDetail.`);
  return detail;
}

export function geometryDetailExtras(extras, detail) {
  return { ...extras, superspec: { ...extras?.superspec, geometryDetail: detail } };
}

/** A material bake projects one named receiver at a time. Its primitives must share the decision. */
export function bakedReceiverDetails(json, nativeMeshes, source) {
  const details = [];
  for (const node of json.nodes) {
    if (node.mesh === undefined || nativeMeshes.has(node.name)) continue;
    const label = `${source} / ${node.name}`;
    const inherited = checkedGeometryDetail(node.extras, label);
    const profiles = json.meshes[node.mesh].primitives.map((primitive, index) => {
      const part = `${label} primitive ${index}`;
      const local = checkedGeometryDetail(primitive.extras, part);
      const material = checkedGeometryDetail(json.materials?.[primitive.material]?.extras, `${part} material`);
      return local ?? inherited ?? material;
    });
    if (profiles.some(profile => profile?.profile !== profiles[0]?.profile))
      throw Error(`${label}: material-bake receiver contains multiple geometry detail profiles.`);
    if (profiles[0]) details.push([node.name, profiles[0]]);
  }
  return details;
}

/** glTF joins share a draw by material. Keep geometric policies distinct before joining. */
export function bindGeometryDetails(document, source) {
  const variants = new Map();
  for (const [index, node] of document.getRoot().listNodes().entries()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const label = `${source} / ${node.getName() || `node ${index}`}`;
    const inherited = checkedGeometryDetail(node.getExtras(), label);
    const replacements = new Map();
    const primitives = mesh.listPrimitives();
    for (const [part, primitive] of primitives.entries()) {
      const detail = checkedGeometryDetail(primitive.getExtras(), `${label} primitive ${part}`) ?? inherited;
      const material = primitive.getMaterial();
      const bound = checkedGeometryDetail(material?.getExtras(), `${label} primitive ${part} material`);
      if (!detail || detail.profile === bound?.profile) continue;
      const key = material ?? null;
      if (!variants.has(key)) variants.set(key, new Map());
      const bindings = variants.get(key);
      if (!bindings.has(detail.profile)) {
        const binding = material?.clone() ?? document.createMaterial();
        binding.setExtras(geometryDetailExtras(binding.getExtras(), detail));
        bindings.set(detail.profile, binding);
      }
      replacements.set(primitive, bindings.get(detail.profile));
    }
    if (!replacements.size) continue;
    const variant = mesh.clone();
    for (const primitive of primitives) variant.removePrimitive(primitive);
    for (const primitive of primitives) variant.addPrimitive(replacements.has(primitive)
      ? primitive.clone().setMaterial(replacements.get(primitive)) : primitive);
    node.setMesh(variant);
  }
}
